/**
 * DeepSeek Harness (dsh) Mode 2 turn adapter.
 * Runs `dsh --profile headless --json [--session-id <id>]` with a TaCos patch overlay.
 * - Mode 2: native dsh tools stay enabled for normal turns; readOnly proactive runs keep
 *   builtin write tools disabled and DSH_PERMISSION_MODE="read-only".
 * - Mounts TaCos MCP via @deepseek-ai/dsh-mcp-client; write cards are mediated in /api/agent/tools.
 */
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { subscribeToolApprovals, waitForAgentApproval } from "@/lib/agent-sessions";
import { writeBriefFile } from "../brief-file";
import { expandPromptSlashCommand, extractTurnSlashCommand, replaceTurnUserMessage } from "../commands";
import { findHarnessBinary } from "../detect-bin";
import { ownEndpoint } from "../own-endpoint";
import { dshPermissionMode } from "../permission-map";
import { wrapSandboxedSpawn } from "../sandbox";
import { killProcessTree, mkdirNoFollow, sanitizedHarnessEnv, writeFileNoFollow } from "../safe-fs";
import { thinkingStep } from "../thinking";
import type { TurnEvent, TurnInput } from "../types";
import type { TurnLog } from "../turn-log";
import { usageTotal } from "../usage";

const TURN_TIMEOUT_MS = 300_000;
const PROXY_KEYS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];

export const DSH_WRITE_TOOL_IDS = [
  "tool-bash",
  "tool-pwsh",
  "tool-fs",
  "tool-jobs",
  "tool-subagent",
  "tool-subagent-fork",
  "tool-workflow",
] as const;

function buildEnv(input: TurnInput, mcpEnv: Record<string, string>): NodeJS.ProcessEnv {
  const own = ownEndpoint(input);
  const extra: Record<string, string> = { ...mcpEnv, ...(input.keys?.env ?? {}) };
  if (own) {
    extra.DEEPSEEK_API_KEY = own.key;
    if (own.endpoint.baseUrl) extra.DEEPSEEK_BASE_URL = own.endpoint.baseUrl;
  }
  const env: NodeJS.ProcessEnv = sanitizedHarnessEnv(process.env, extra);
  if (input.proxy) {
    for (const key of PROXY_KEYS) env[key] = input.proxy;
  }
  env.DSH_PERMISSION_MODE = dshPermissionMode(input.approval, input.readOnly, Boolean(input.sharedSandbox));
  return env;
}

const q = (value: string) => JSON.stringify(value);

export function buildDshPatch(
  mcp: TurnInput["mcp"],
  selection?: { model: string | null; effort?: string | null; readOnly?: boolean },
  emptyStore?: string
): string {
  const lines: string[] = [];
  if (emptyStore) lines.push("- id: credentials", "  config:", `    path: ${q(emptyStore)}`);
  if (selection?.model) {
    const slash = selection.model.indexOf("/");
    const modelName = slash >= 0 ? selection.model.slice(slash + 1) : selection.model;
    lines.push(
      "- id: agent-default-model",
      "  config:",
      "    provider: deepseek-official",
      `    model: ${q(modelName)}`
    );
    // Only pass reasoningEffort for native DeepSeek models; OpenAI-compatible models reject it.
    if (selection.effort && /deepseek/i.test(modelName)) {
      lines.push(`    reasoningEffort: ${q(selection.effort)}`);
    }
  }
  // Mode 2: keep native tools enabled on normal turns; disable write tools only for proactive readOnly runs.
  if (selection?.readOnly) {
    for (const id of DSH_WRITE_TOOL_IDS) {
      lines.push(`- id: ${id}`, "  disabled: true");
    }
  }
  if (mcp) {
    lines.push(
      "- insert:",
      "    - id: mcp-tacos",
      "      name: '@deepseek-ai/dsh-mcp-client'",
      "      config:",
      "        serverName: tacos",
      "        transport: stdio",
      `        command: ${q(mcp.command)}`,
      `        args: [${mcp.args.map(q).join(", ")}]`,
      "        toolCallTimeoutMs: 300000",
      "        env:"
    );
    const env = mcp.env ?? {};
    const keys = Object.keys(env);
    if (keys.length === 0) lines[lines.length - 1] = "        env: {}";
    for (const key of keys) lines.push(`          ${key}: ${q(env[key])}`);
  }
  return `${lines.join("\n")}\n`;
}

function writePatch(cwd: string, input: TurnInput): string {
  // Keep TaCos's temporary dsh patch outside input.cwd so git status / git clean never sees or deletes it.
  const base = path.join(os.tmpdir(), "tacos-dsh-cfg");
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const key = crypto.createHash("sha256").update(`${cwd}:${input.sessionId}`).digest("hex").slice(0, 16);
  const dir = mkdirNoFollow(base, path.join(base, key), 0o700);
  const file = path.join(dir, "patch.yml");
  writeFileNoFollow(
    base,
    file,
    buildDshPatch(
      input.mcp ?? null,
      { model: input.model, effort: input.effort, readOnly: input.readOnly },
      input.keys ? path.join(dir, "no-stored-keys.yaml") : undefined
    ),
    { mode: 0o600 }
  );
  return file;
}

function messageText(input: TurnInput, resuming: boolean): string {
  const raw = (resuming && input.prompt.resumeBody !== undefined ? input.prompt.resumeBody : input.prompt.body)?.trim() || "Hello";
  const parsed = extractTurnSlashCommand(raw);
  const expanded = parsed ? expandPromptSlashCommand(parsed, ["plan", "review", "diff"]) : null;
  return expanded ? replaceTurnUserMessage(raw, expanded) : raw;
}

function errorText(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === "string") return value;
  if (typeof value === "object") {
    const v = value as { message?: unknown; error?: unknown };
    return errorText(v.message) ?? errorText(v.error);
  }
  return null;
}

const keyMissingAt = globalThis as unknown as { __tacosDshKeyMissingAt?: number };

function credentialsChangedAt(): number {
  try {
    return fs.statSync(path.join(os.homedir(), ".dsh", ".credentials.yaml")).mtimeMs;
  } catch {
    return 0;
  }
}

function noteDshKeyMissing(): void {
  keyMissingAt.__tacosDshKeyMissingAt = credentialsChangedAt();
}

export function dshKeyMissing(): boolean {
  if (process.env.DEEPSEEK_API_KEY) return false;
  return keyMissingAt.__tacosDshKeyMissingAt === credentialsChangedAt();
}

export function explainDshError(message: string): string {
  if (/MISSING_CREDENTIAL|no API key/i.test(message)) {
    noteDshKeyMissing();
    return "DeepSeek Harness has no API key. Add your DeepSeek key in Settings → Model API.";
  }
  if (/\bAUTH\b|authentication fails|invalid.*api key|unauthorized/i.test(message)) {
    return "DeepSeek rejected this API key. Replace it in Settings → Model API.";
  }
  if (/TRANSPORT/.test(message)) {
    return "DeepSeek Harness could not get an answer from DeepSeek. Check your key in Settings → Model API, and this machine's network.";
  }
  return message;
}

export async function* openDshTurn(input: TurnInput, log?: TurnLog): AsyncGenerator<TurnEvent> {
  const binary = findHarnessBinary("dsh");
  if (!binary) {
    yield { type: "error", message: "DeepSeek Harness (dsh) is not installed on this machine." };
    yield { type: "done" };
    return;
  }

  const patchFile = writePatch(input.cwd, input);
  writeBriefFile(input.cwd, "dsh", input.prompt.system);
  const nativeSession = input.nativeSessionId ?? (/^session-/.test(input.sessionId) ? input.sessionId : null);
  const args = ["--profile", "headless", "--patch", patchFile, "--json"];
  if (nativeSession) {
    args.push("--session-id", nativeSession);
  }
  args.push("-");
  const promptText = messageText(input, Boolean(nativeSession));

  const queue: TurnEvent[] = [];
  let queuedBytes = 0;
  let wake: (() => void) | null = null;
  const push = (event: TurnEvent) => {
    queue.push(event);
    queuedBytes += Buffer.byteLength(JSON.stringify(event));
    if (queuedBytes >= 1024 * 1024) child?.stdout?.pause();
    wake?.();
  };

  const unsubscribe = subscribeToolApprovals(input.sessionId, (card) => {
    push({
      type: "approval",
      requestId: card.requestId,
      tool: card.tool,
      message: card.message,
      description: card.description,
      params: card.params,
    });
    void waitForAgentApproval(card.requestId, { signal: input.signal }).then((raw) => {
      const decision = raw === "accept" ? "allow" : "deny";
      push({ type: "approval_done", requestId: card.requestId, decision });
    });
  });

  let child: ChildProcess | null = null;
  let finished = false;
  let stderr = "";
  let announcedSession = input.nativeSessionId ?? "";
  let thought = "";
  let thoughtSeq = 0;
  let activeThoughtId = "";
  let lastThoughtPushAt = 0;
  const activeTools = new Map<string, { name: string; args?: unknown }>();
  const totalUsage = usageTotal();

  const flushThought = () => {
    if (!thought.trim()) {
      thought = "";
      activeThoughtId = "";
      lastThoughtPushAt = 0;
      return;
    }
    const id = activeThoughtId || `dsh-thought-${++thoughtSeq}`;
    const step = thinkingStep(id, thought, "done");
    thought = "";
    activeThoughtId = "";
    lastThoughtPushAt = 0;
    if (step) push(step);
  };

  const finish = (error?: string) => {
    if (finished) return;
    finished = true;
    flushThought();
    unsubscribe();
    if (error) push({ type: "error", message: error });
    push({ type: "done" });
    killProcessTree(child);
    wake?.();
  };

  try {
    const launch = wrapSandboxedSpawn(binary, args, input.sharedSandbox, {
      cwd: input.cwd,
      extraReadFiles: input.mcp?.args[0] ? [input.mcp.args[0]] : [],
    });
    child = spawn(launch.command, launch.args, {
      cwd: input.cwd,
      env: buildEnv(input, input.mcp?.env ?? {}),
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (err) {
    finish(err instanceof Error ? err.message : "Could not start DeepSeek Harness.");
  }

  child?.stdin?.end(promptText);

  const timer = setTimeout(() => finish("DeepSeek Harness took longer than its time limit."), input.timeoutMs ?? TURN_TIMEOUT_MS);
  timer.unref?.();
  const onAbort = () => finish();
  input.signal?.addEventListener("abort", onAbort, { once: true });

  if (child?.stdout) {
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line) handleLine(line);
        if (finished) return;
        index = buffer.indexOf("\n");
      }
    });
  } else if (child) {
    finish("DeepSeek Harness did not provide a stream.");
  }

  if (child?.stderr) {
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-4_000);
      if (log) {
        child?.stderr?.pause();
        void log.write(chunk).finally(() => child?.stderr?.resume());
      }
    });
  }

  child?.on("error", (err) => finish(`Could not start DeepSeek Harness: ${err.message}`));
  child?.on("exit", (code) => {
    if (!finished) {
      const detail = stderr.trim()
        ? stderr.trim().split("\n").slice(-3).join(" ")
        : `DeepSeek Harness exited with code ${code ?? "unknown"}.`;
      const silentFailure =
        code === 0 && !sawText && /(?:UNSUPPORTED_|ValidationError|SERVER:|AUTH:|TRANSPORT:|Error:)/i.test(stderr);
      finish(code === 0 && !silentFailure ? undefined : explainDshError(detail));
    }
  });

  let sawText = false;

  function handleLine(line: string) {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const type = String(message.type ?? "");
    const sessionCandidate =
      (typeof message.session_id === "string" && message.session_id) ||
      (typeof message.sessionId === "string" && message.sessionId) ||
      (typeof (message.session as { id?: unknown } | undefined)?.id === "string"
        ? (message.session as { id: string }).id
        : "");
    if (sessionCandidate && sessionCandidate !== announcedSession) {
      announcedSession = sessionCandidate;
      push({ type: "session", id: sessionCandidate });
    }

    if (type === "thinking" || type === "thinking_delta" || type === "reasoning_delta") {
      const piece = typeof message.text === "string" ? message.text : typeof message.delta === "string" ? message.delta : "";
      if (piece) {
        if (!activeThoughtId) activeThoughtId = `dsh-thought-${++thoughtSeq}`;
        thought += piece;
        const now = Date.now();
        if (thought.trim() && (lastThoughtPushAt === 0 || now - lastThoughtPushAt >= 80 || piece.includes("\n"))) {
          lastThoughtPushAt = now;
          const step = thinkingStep(activeThoughtId, thought, "running");
          if (step) push(step);
        }
      }
      return;
    }

    if (type === "delta" || type === "text" || type === "text_delta" || type === "assistant_delta") {
      flushThought();
      const text = typeof message.text === "string" ? message.text : typeof message.delta === "string" ? message.delta : "";
      if (text) {
        sawText = true;
        push({ type: "delta", text });
      }
      return;
    }

    if (type === "tool_call" || type === "tool_start" || type === "tool_use") {
      flushThought();
      const id = String(message.id ?? message.callId ?? message.toolCallId ?? message.name ?? "tool");
      const name = String(message.name ?? message.tool ?? "tool");
      const args = message.arguments ?? message.args ?? message.input;
      activeTools.set(id, { name, args });
      const detail = args !== undefined ? JSON.stringify({ arguments: args }).slice(0, 4_000) : undefined;
      push({
        type: "step",
        id,
        kind: "tool",
        title: name,
        ...(detail ? { detail } : {}),
        status: "running",
      });
      return;
    }

    if (type === "tool_result" || type === "tool_end") {
      const id = String(message.id ?? message.callId ?? message.toolCallId ?? message.name ?? "tool");
      const remembered = activeTools.get(id);
      activeTools.delete(id);
      const rawOut = message.output ?? message.result ?? message.content ?? message.error;
      const output =
        typeof rawOut === "string"
          ? rawOut.slice(0, 8_000)
          : rawOut !== undefined
            ? JSON.stringify(rawOut).slice(0, 8_000)
            : undefined;
      const detailObj: Record<string, unknown> = {};
      if (remembered?.args !== undefined) detailObj.arguments = remembered.args;
      if (output) detailObj.output = output;
      const detail = Object.keys(detailObj).length > 0 ? JSON.stringify(detailObj).slice(0, 8_000) : undefined;
      push({
        type: "step",
        id,
        kind: "tool",
        title: remembered?.name ?? String(message.name ?? message.tool ?? "tool"),
        ...(detail ? { detail } : {}),
        status: message.is_error || message.error ? "error" : "done",
      });
      return;
    }

    if (message.usage && typeof message.usage === "object") {
      const u = message.usage as Record<string, unknown>;
      const usage = totalUsage.add({
        input: u.input_tokens ?? u.prompt_tokens ?? u.input,
        output: u.output_tokens ?? u.completion_tokens ?? u.output,
        cacheRead: u.cached_tokens ?? u.cache_read_input_tokens ?? u.cacheRead,
        cacheWrite: u.cache_creation_input_tokens ?? u.cacheWrite,
        reasoning: u.reasoning_tokens ?? u.reasoning,
      });
      push({ type: "usage", usage });
    }

    if (type === "error") {
      const detail = errorText(message) ?? "DeepSeek Harness returned an error.";
      finish(explainDshError(detail));
      return;
    }

    if (type === "result" || type === "final" || type === "done") {
      flushThought();
      if (!sawText) {
        const finalText = typeof message.text === "string" ? message.text : typeof message.result === "string" ? message.result : "";
        if (finalText) {
          sawText = true;
          push({ type: "delta", text: finalText });
        }
      }
      if (message.is_error || message.error) {
        finish(explainDshError(errorText(message) ?? "DeepSeek Harness failed."));
      } else {
        finish();
      }
    }
  }

  try {
    while (true) {
      while (queue.length > 0) {
        const next = queue.shift()!;
        queuedBytes = Math.max(0, queuedBytes - Buffer.byteLength(JSON.stringify(next)));
        if (queuedBytes < 512 * 1024) child?.stdout?.resume();
        yield next;
        if (next.type === "done") return;
      }
      if (finished) return;
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
      wake = null;
    }
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onAbort);
    unsubscribe();
    killProcessTree(child);
  }
}
