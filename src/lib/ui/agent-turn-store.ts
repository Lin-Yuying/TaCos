"use client";

import { useSyncExternalStore } from "react";
import { streamAiEdit, type AgentApprovalCard, type AgentStepFrame } from "@/lib/ai-client";
import { messageWithAttachments, type AgentAttachment } from "@/lib/agent-attachments.shared";
import type { AgentEngineId } from "@/lib/ai-constants";
import type { HarnessNote } from "@/lib/agent-threads";
import { mergeDiscoveredHarnessCommands } from "@/lib/ui/agent-model-choices";
import { LIVE_EVENT } from "@/components/live-refresh";

export type LiveTurnUiMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt?: string;
  startedAt?: number;
  steps: AgentStepFrame[];
  author?: string | null;
  engine?: string | null;
  harnessNote?: HarnessNote | null;
};

export type ActiveThreadTurn = {
  threadId: string;
  workspaceId: string;
  engine: AgentEngineId;
  startedAt: number;
  baselineLastMessageId: string | null;
  userMessage: LiveTurnUiMessage;
  liveMessage: LiveTurnUiMessage;
  approvals: AgentApprovalCard[];
  version: number;
};

export type CompletedThreadTurn = {
  threadId: string;
  workspaceId: string;
  startedAt: number;
  finishedAt: number;
  baselineLastMessageId: string | null;
  status: "done" | "error" | "cancelled";
  userMessage: LiveTurnUiMessage;
  assistantMessage: LiveTurnUiMessage | null;
  error: string | null;
};

type InternalTurn = {
  threadId: string;
  workspaceId: string;
  engine: AgentEngineId;
  startedAt: number;
  baselineLastMessageId: string | null;
  controller: AbortController;
  userCancelled: boolean;
  userMessage: LiveTurnUiMessage;
  liveMessage: LiveTurnUiMessage;
  stepIndexes: Map<string, number>;
  approvals: AgentApprovalCard[];
  version: number;
  notifyTimer: number | ReturnType<typeof setTimeout> | null;
  notifyTimerKind: "raf" | "timeout" | null;
};

const COMPLETED_TTL_MS = 120_000;
const EMPTY_RUNNING_IDS: ReadonlySet<string> = new Set();

const activeTurns = new Map<string, InternalTurn>();
const completedTurns = new Map<string, CompletedThreadTurn>();
const threadListeners = new Map<string, Set<() => void>>();
const globalListeners = new Set<() => void>();

let runningIdsSnapshot: ReadonlySet<string> = EMPTY_RUNNING_IDS;
let legacyPurged = false;

function rebuildRunningSnapshot() {
  if (activeTurns.size === 0) {
    runningIdsSnapshot = EMPTY_RUNNING_IDS;
  } else {
    runningIdsSnapshot = new Set(activeTurns.keys());
  }
}

function emitGlobal() {
  rebuildRunningSnapshot();
  for (const listener of globalListeners) listener();
}

function emitThreadNow(threadId: string) {
  const listeners = threadListeners.get(threadId);
  if (!listeners || listeners.size === 0) return;
  for (const listener of listeners) listener();
}

function cancelScheduledNotify(turn: InternalTurn) {
  if (turn.notifyTimer === null) return;
  if (turn.notifyTimerKind === "raf" && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(turn.notifyTimer as number);
  } else if (turn.notifyTimerKind === "timeout") {
    clearTimeout(turn.notifyTimer as ReturnType<typeof setTimeout>);
  }
  turn.notifyTimer = null;
  turn.notifyTimerKind = null;
}

function scheduleThreadNotify(turn: InternalTurn) {
  if (turn.notifyTimer !== null) return;
  const listeners = threadListeners.get(turn.threadId);
  if (!listeners || listeners.size === 0) return;
  const flush = () => {
    turn.notifyTimer = null;
    turn.notifyTimerKind = null;
    emitThreadNow(turn.threadId);
  };
  if (typeof requestAnimationFrame === "function" && typeof document !== "undefined" && !document.hidden) {
    turn.notifyTimerKind = "raf";
    turn.notifyTimer = requestAnimationFrame(flush);
  } else {
    turn.notifyTimerKind = "timeout";
    turn.notifyTimer = setTimeout(flush, 16);
  }
}

function pruneExpiredCompletions() {
  const cutoff = Date.now() - COMPLETED_TTL_MS;
  for (const [id, entry] of completedTurns) {
    if (entry.finishedAt < cutoff) completedTurns.delete(id);
  }
}

function dispatchThreadsLiveEvent() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(LIVE_EVENT, { detail: { domains: ["threads"] } }));
}

export function purgeLegacyFailedDrafts() {
  if (legacyPurged || typeof window === "undefined") return;
  legacyPurged = true;
  try {
    const toRemove: string[] = [];
    for (let index = 0; index < window.localStorage.length; index++) {
      const key = window.localStorage.key(index);
      if (!key) continue;
      if (
        key.includes(".agent-failed-turn.") ||
        key.includes(".agent-failed-accepted.") ||
        key.includes(".agent-failed-attachments.")
      ) {
        toRemove.push(key);
      }
    }
    for (const key of toRemove) window.localStorage.removeItem(key);
  } catch {
    /* ignore restricted storage */
  }
}

export function getActiveThreadTurn(threadId: string): ActiveThreadTurn | null {
  const turn = activeTurns.get(threadId);
  if (!turn) return null;
  return {
    threadId: turn.threadId,
    workspaceId: turn.workspaceId,
    engine: turn.engine,
    startedAt: turn.startedAt,
    baselineLastMessageId: turn.baselineLastMessageId,
    userMessage: turn.userMessage,
    liveMessage: turn.liveMessage,
    approvals: turn.approvals,
    version: turn.version,
  };
}

export function peekCompletedThreadTurn(threadId: string): CompletedThreadTurn | null {
  pruneExpiredCompletions();
  return completedTurns.get(threadId) ?? null;
}

export function consumeCompletedThreadTurn(threadId: string): CompletedThreadTurn | null {
  pruneExpiredCompletions();
  const entry = completedTurns.get(threadId) ?? null;
  if (entry) completedTurns.delete(threadId);
  return entry;
}

export function subscribeThreadTurn(threadId: string, listener: () => void): () => void {
  let set = threadListeners.get(threadId);
  if (!set) {
    set = new Set();
    threadListeners.set(threadId, set);
  }
  set.add(listener);
  return () => {
    const current = threadListeners.get(threadId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) threadListeners.delete(threadId);
  };
}

function subscribeGlobal(listener: () => void): () => void {
  globalListeners.add(listener);
  return () => {
    globalListeners.delete(listener);
  };
}

export function useRunningThreadIds(): ReadonlySet<string> {
  return useSyncExternalStore(
    subscribeGlobal,
    () => runningIdsSnapshot,
    () => EMPTY_RUNNING_IDS
  );
}

export function useRunningTurnCount(workspaceId: string): number {
  return useSyncExternalStore(
    subscribeGlobal,
    () => {
      let count = 0;
      for (const turn of activeTurns.values()) {
        if (turn.workspaceId === workspaceId) count += 1;
      }
      return count;
    },
    () => 0
  );
}

export function stopThreadTurn(threadId: string): boolean {
  const turn = activeTurns.get(threadId);
  if (!turn) return false;
  turn.userCancelled = true;
  turn.controller.abort();
  return true;
}

export function dismissThreadApproval(threadId: string, requestId: string) {
  const turn = activeTurns.get(threadId);
  if (!turn) return;
  const next = turn.approvals.filter((item) => item.requestId !== requestId);
  if (next.length === turn.approvals.length) return;
  turn.approvals = next;
  turn.version += 1;
  emitThreadNow(threadId);
}

export type StartThreadTurnInput = {
  workspaceId: string;
  scope: string;
  threadId: string;
  engine: AgentEngineId;
  model: string;
  effort: string;
  text: string;
  attachments?: AgentAttachment[];
  startedAt?: number;
  baselineLastMessageId?: string | null;
  stream?: typeof streamAiEdit;
};

/**
 * Starts a chat turn owned by the client module rather than any React component instance.
 * Switching top-level workspace tabs or switching conversations in the sidebar only
 * unsubscribes the UI listener and NEVER aborts the in-flight request; only explicit user
 * stop (`stopThreadTurn`) aborts it.
 */
export function startThreadTurn(input: StartThreadTurnInput): ActiveThreadTurn | null {
  const existing = activeTurns.get(input.threadId);
  if (existing) return null;

  const startedAt = input.startedAt ?? Date.now();
  const attachments = input.attachments ?? [];
  const message = input.text.trim();
  const userMessage: LiveTurnUiMessage = {
    id: `local-${startedAt}`,
    role: "user",
    content: messageWithAttachments(message, attachments),
    createdAt: new Date(startedAt).toISOString(),
    steps: [],
  };
  const liveMessage: LiveTurnUiMessage = {
    id: `streaming-${startedAt}`,
    role: "assistant",
    content: "",
    startedAt,
    engine: input.engine,
    steps: [],
  };
  const controller = new AbortController();
  const turn: InternalTurn = {
    threadId: input.threadId,
    workspaceId: input.workspaceId,
    engine: input.engine,
    startedAt,
    baselineLastMessageId: input.baselineLastMessageId ?? null,
    controller,
    userCancelled: false,
    userMessage,
    liveMessage,
    stepIndexes: new Map(),
    approvals: [],
    version: 1,
    notifyTimer: null,
    notifyTimerKind: null,
  };

  completedTurns.delete(input.threadId);
  activeTurns.set(input.threadId, turn);
  emitGlobal();
  emitThreadNow(input.threadId);

  const runner = input.stream ?? streamAiEdit;
  void (async () => {
    let status: CompletedThreadTurn["status"] = "done";
    let error: string | null = null;
    try {
      await runner(
        {
          workspaceId: input.workspaceId,
          action: "agent",
          threadId: input.threadId,
          engine: input.engine,
          model: input.model,
          effort: input.effort,
          text: message,
          attachments: attachments.length ? attachments.map((file) => file.id) : undefined,
        },
        (delta) => {
          turn.liveMessage = {
            ...turn.liveMessage,
            content: turn.liveMessage.content + delta,
          };
          turn.version += 1;
          scheduleThreadNotify(turn);
        },
        controller.signal,
        (frame) => {
          if (frame.type === "step") {
            const key = frame.step.key || `${frame.step.kind}|${frame.step.title}`;
            const existingIndex = turn.stepIndexes.get(key) ?? -1;
            let nextSteps: AgentStepFrame[];
            if (existingIndex < 0) {
              const stepWithOffset: AgentStepFrame = {
                ...frame.step,
                contentOffset: turn.liveMessage.content.length,
              };
              nextSteps = [...turn.liveMessage.steps, stepWithOffset];
              turn.stepIndexes.set(key, nextSteps.length - 1);
            } else {
              nextSteps = [...turn.liveMessage.steps];
              nextSteps[existingIndex] = {
                ...nextSteps[existingIndex],
                ...frame.step,
                contentOffset: nextSteps[existingIndex].contentOffset,
              };
            }
            turn.liveMessage = { ...turn.liveMessage, steps: nextSteps };
            turn.version += 1;
            cancelScheduledNotify(turn);
            emitThreadNow(turn.threadId);
          } else if (frame.type === "approval") {
            if (!turn.approvals.some((item) => item.requestId === frame.request.requestId)) {
              turn.approvals = [...turn.approvals, frame.request];
              turn.version += 1;
              cancelScheduledNotify(turn);
              emitThreadNow(turn.threadId);
            }
          } else if (frame.type === "approval_done") {
            const next = turn.approvals.filter((item) => item.requestId !== frame.requestId);
            if (next.length !== turn.approvals.length) {
              turn.approvals = next;
              turn.version += 1;
              cancelScheduledNotify(turn);
              emitThreadNow(turn.threadId);
            }
          } else if (frame.type === "commands" && frame.commands.length > 0) {
            mergeDiscoveredHarnessCommands(input.workspaceId, input.scope, input.engine, frame.commands);
          }
        }
      );
    } catch (err) {
      const aborted = turn.userCancelled || (err instanceof Error && err.name === "AbortError");
      if (aborted) {
        status = "cancelled";
        error = null;
      } else {
        status = "error";
        error = err instanceof Error ? err.message : "The agent could not answer";
      }
    } finally {
      cancelScheduledNotify(turn);
      const failed = status !== "done";
      const settledSteps = turn.liveMessage.steps.map((step) =>
        step.status === "running"
          ? { ...step, status: failed ? ("error" as const) : ("done" as const) }
          : step
      );
      const settled: LiveTurnUiMessage = {
        ...turn.liveMessage,
        steps: settledSteps,
      };
      const assistantMessage =
        settled.content.trim() || settled.steps.length > 0 ? settled : null;

      if (activeTurns.get(input.threadId) === turn) {
        activeTurns.delete(input.threadId);
      }
      completedTurns.set(input.threadId, {
        threadId: input.threadId,
        workspaceId: input.workspaceId,
        startedAt: turn.startedAt,
        finishedAt: Date.now(),
        baselineLastMessageId: turn.baselineLastMessageId,
        status,
        userMessage: turn.userMessage,
        assistantMessage,
        error,
      });
      pruneExpiredCompletions();
      emitGlobal();
      emitThreadNow(input.threadId);
      dispatchThreadsLiveEvent();
    }
  })();

  return getActiveThreadTurn(input.threadId);
}

function findPostBaselineStart<T extends LiveTurnUiMessage>(
  messages: T[],
  baselineLastMessageId: string | null
): number | null {
  if (!baselineLastMessageId) return 0;
  const idx = messages.findIndex((item) => item.id === baselineLastMessageId);
  return idx >= 0 ? idx + 1 : null;
}

/**
 * Reconciles persisted/SSR thread messages with a currently-running client turn so
 * switching threads or revealing an `<Activity>`-cached tab never duplicates the
 * in-flight user message or its partially-flushed DB assistant row.
 * Uses `baselineLastMessageId` (with tail-content fallback) instead of wall-clock
 * timestamps so client/server clock skew never causes false matches or misses.
 */
export function reconcileMessagesForRunningTurn<T extends LiveTurnUiMessage>(
  base: T[],
  turn: Pick<ActiveThreadTurn, "startedAt" | "baselineLastMessageId" | "userMessage" | "liveMessage">
): LiveTurnUiMessage[] {
  const list: LiveTurnUiMessage[] = [...base];
  const expectedUserText = turn.userMessage.content.trim();
  const tailStart = findPostBaselineStart(list, turn.baselineLastMessageId);

  if (tailStart !== null) {
    // Strip any in-flight assistant row inserted after the baseline (server creates an
    // assistant placeholder row at turn start and flushes chunks into it while streaming).
    for (let index = list.length - 1; index >= tailStart; index--) {
      const item = list[index];
      if (item.role === "assistant" || item.id === turn.liveMessage.id) {
        list.splice(index, 1);
      }
    }
    const hasUser = list
      .slice(tailStart)
      .some(
        (item) =>
          item.role === "user" &&
          (item.id === turn.userMessage.id || item.content.trim() === expectedUserText)
      );
    if (!hasUser) {
      list.push(turn.userMessage);
    }
    return list;
  }

  // Fallback when baseline ID was synthetic (rapid back-to-back turn before /sync) or trimmed.
  const last = list.at(-1);
  if (last?.id === turn.liveMessage.id) {
    list.pop();
  }
  const tail = list.at(-1);
  const prev = list.at(-2);
  if (
    tail?.role === "assistant" &&
    prev?.role === "user" &&
    (prev.id === turn.userMessage.id || prev.content.trim() === expectedUserText)
  ) {
    list.pop();
    return list;
  }
  if (
    tail?.role === "user" &&
    (tail.id === turn.userMessage.id || tail.content.trim() === expectedUserText)
  ) {
    return list;
  }
  list.push(turn.userMessage);
  return list;
}

/**
 * Appends a settled assistant message once (for Frame-0 display before `/sync` hydrates
 * the persisted DB row), guarding against duplicates by ID or already-synced DB reply.
 */
export function appendSettledAssistantOnce<T extends LiveTurnUiMessage>(
  messages: T[],
  settled: LiveTurnUiMessage | null,
  baselineLastMessageId: string | null,
  userText?: string
): LiveTurnUiMessage[] {
  if (!settled) return messages;
  if (messages.some((item) => item.id === settled.id)) return messages;
  const tailStart = findPostBaselineStart(messages, baselineLastMessageId);
  if (tailStart !== null) {
    if (messages.slice(tailStart).some((item) => item.role === "assistant")) {
      return messages;
    }
    return [...messages, settled];
  }
  const last = messages.at(-1);
  const prev = messages.at(-2);
  if (
    last?.role === "assistant" &&
    prev?.role === "user" &&
    userText !== undefined &&
    prev.content.trim() === userText.trim()
  ) {
    return messages;
  }
  return [...messages, settled];
}
