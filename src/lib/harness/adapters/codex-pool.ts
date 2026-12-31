/**
 * Warm `codex app-server` session pool.
 * Keeps recently active Codex app-server processes (and their local loopback gateway + MCP shim)
 * alive across turns of the same conversation so Turn 2+ dispatches `turn/start` in < 2ms instead
 * of paying ~2.5s of cold Rust + MCP process startup on every user message.
 */
import type { ChildProcess } from "node:child_process";
import type { CodexGateway } from "../codex-gateway";
import { killProcessTree } from "../safe-fs";

const MAX_WARM_SESSIONS = 6;
const IDLE_TTL_MS = 15 * 60_000;

export type WarmCodexCallbacks = {
  onLine: (line: string) => void;
  onStderr: (chunk: string) => void;
  onExit: (code: number | null) => void;
  onError: (err: Error) => void;
};

export type WarmCodexEntry = {
  sessionId: string;
  fingerprint: string;
  proc: ChildProcess;
  gateway: CodexGateway | null;
  nativeThreadId: string;
  nextRpcId: number;
  busy: boolean;
  lastUsedAt: number;
  idleTimer: NodeJS.Timeout | null;
  callbacks: WarmCodexCallbacks | null;
  closed: boolean;
};

type PoolState = {
  entries: Map<string, WarmCodexEntry>;
  exitHookRegistered: boolean;
};

const globalPool = globalThis as unknown as { __tacosWarmCodexPool?: PoolState };

function state(): PoolState {
  if (!globalPool.__tacosWarmCodexPool) {
    globalPool.__tacosWarmCodexPool = {
      entries: new Map(),
      exitHookRegistered: false,
    };
  }
  if (!globalPool.__tacosWarmCodexPool.exitHookRegistered) {
    globalPool.__tacosWarmCodexPool.exitHookRegistered = true;
    process.once("exit", () => closeAllWarmCodex());
  }
  return globalPool.__tacosWarmCodexPool;
}

export function isCodexPoolEnabled(): boolean {
  return !process.env.TACOS_CODEX_FIXTURE && process.env.TACOS_CODEX_POOL !== "0";
}

function unrefStream(stream: unknown): void {
  if (stream && typeof (stream as { unref?: () => void }).unref === "function") {
    try {
      (stream as { unref: () => void }).unref();
    } catch {
      /* ignore */
    }
  }
}

function refStream(stream: unknown): void {
  if (stream && typeof (stream as { ref?: () => void }).ref === "function") {
    try {
      (stream as { ref: () => void }).ref();
    } catch {
      /* ignore */
    }
  }
}

function teardownEntry(entry: WarmCodexEntry): void {
  if (entry.closed) return;
  entry.closed = true;
  entry.busy = false;
  entry.callbacks = null;
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
  try {
    entry.gateway?.close();
  } catch {
    /* ignore */
  }
  killProcessTree(entry.proc);
}

export function evictWarmCodex(sessionId: string): void {
  const map = state().entries;
  const entry = map.get(sessionId);
  if (!entry) return;
  map.delete(sessionId);
  teardownEntry(entry);
}

export function disposeWarmCodexEntry(entry: WarmCodexEntry): void {
  const map = state().entries;
  if (map.get(entry.sessionId) === entry) map.delete(entry.sessionId);
  teardownEntry(entry);
}

export function closeAllWarmCodex(): void {
  const map = state().entries;
  for (const entry of [...map.values()]) {
    map.delete(entry.sessionId);
    teardownEntry(entry);
  }
}

function pruneOverflow(): void {
  const map = state().entries;
  while (map.size > MAX_WARM_SESSIONS) {
    let oldest: WarmCodexEntry | null = null;
    for (const candidate of map.values()) {
      if (candidate.busy) continue;
      if (!oldest || candidate.lastUsedAt < oldest.lastUsedAt) oldest = candidate;
    }
    if (!oldest) break;
    map.delete(oldest.sessionId);
    teardownEntry(oldest);
  }
}

export function registerWarmCodex(opts: {
  sessionId: string;
  fingerprint: string;
  proc: ChildProcess;
  gateway: CodexGateway | null;
  callbacks: WarmCodexCallbacks;
  ephemeral?: boolean;
}): WarmCodexEntry {
  const map = state().entries;
  if (!opts.ephemeral) evictWarmCodex(opts.sessionId);
  const entry: WarmCodexEntry = {
    sessionId: opts.sessionId,
    fingerprint: opts.fingerprint,
    proc: opts.proc,
    gateway: opts.gateway,
    nativeThreadId: "",
    nextRpcId: 10,
    busy: true,
    lastUsedAt: Date.now(),
    idleTimer: null,
    callbacks: opts.callbacks,
    closed: false,
  };

  let buffer = "";
  opts.proc.stdout?.setEncoding("utf8");
  opts.proc.stdout?.on("data", (chunk: string) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line) entry.callbacks?.onLine(line);
      index = buffer.indexOf("\n");
    }
  });
  opts.proc.stderr?.setEncoding("utf8");
  opts.proc.stderr?.on("data", (chunk: string) => {
    entry.callbacks?.onStderr(chunk);
  });
  opts.proc.on("error", (err) => {
    const cb = entry.callbacks;
    if (map.get(entry.sessionId) === entry) map.delete(entry.sessionId);
    teardownEntry(entry);
    cb?.onError(err);
  });
  opts.proc.on("exit", (code) => {
    const cb = entry.callbacks;
    if (map.get(entry.sessionId) === entry) map.delete(entry.sessionId);
    teardownEntry(entry);
    cb?.onExit(code);
  });

  if (!opts.ephemeral && isCodexPoolEnabled() && opts.sessionId) {
    map.set(opts.sessionId, entry);
    pruneOverflow();
  }
  return entry;
}

export function acquireWarmCodex(
  sessionId: string,
  fingerprint: string,
  nativeSessionId: string | null | undefined,
  callbacks: WarmCodexCallbacks
): WarmCodexEntry | null {
  if (!isCodexPoolEnabled() || !sessionId || !nativeSessionId) return null;
  const map = state().entries;
  const existing = map.get(sessionId);
  if (!existing) return null;
  if (
    existing.closed ||
    existing.busy ||
    existing.proc.exitCode !== null ||
    existing.proc.killed ||
    !existing.proc.stdin?.writable ||
    existing.fingerprint !== fingerprint ||
    existing.nativeThreadId !== nativeSessionId
  ) {
    if (!existing.busy) {
      map.delete(sessionId);
      teardownEntry(existing);
    }
    return null;
  }
  if (existing.idleTimer) {
    clearTimeout(existing.idleTimer);
    existing.idleTimer = null;
  }
  existing.busy = true;
  existing.lastUsedAt = Date.now();
  existing.callbacks = callbacks;
  try {
    existing.proc.ref();
  } catch {
    /* ignore */
  }
  refStream(existing.proc.stdout);
  refStream(existing.proc.stderr);
  refStream(existing.proc.stdin);
  existing.gateway?.ref();
  return existing;
}

export function parkWarmCodex(entry: WarmCodexEntry): boolean {
  if (
    !isCodexPoolEnabled() ||
    !entry.sessionId ||
    entry.closed ||
    !entry.nativeThreadId ||
    entry.proc.exitCode !== null ||
    entry.proc.killed ||
    !entry.proc.stdin?.writable
  ) {
    if (state().entries.get(entry.sessionId) === entry) state().entries.delete(entry.sessionId);
    teardownEntry(entry);
    return false;
  }
  entry.callbacks = null;
  entry.busy = false;
  entry.lastUsedAt = Date.now();
  try {
    entry.proc.stdout?.resume();
  } catch {
    /* ignore */
  }
  try {
    entry.proc.unref();
  } catch {
    /* ignore */
  }
  unrefStream(entry.proc.stdout);
  unrefStream(entry.proc.stderr);
  unrefStream(entry.proc.stdin);
  entry.gateway?.unref();
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => {
    if (state().entries.get(entry.sessionId) === entry && !entry.busy) {
      state().entries.delete(entry.sessionId);
      teardownEntry(entry);
    }
  }, IDLE_TTL_MS);
  entry.idleTimer.unref();
  pruneOverflow();
  return true;
}

export function warmCodexPoolSize(): number {
  return state().entries.size;
}
