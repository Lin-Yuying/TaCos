import type { AgentStepEvent } from "@/lib/cli-agents";
import type { HarnessCommand, HarnessId } from "@/lib/harness/types";
import { rememberDiscoveredCommands } from "@/lib/harness/discover-commands";
import {
  appendAgentStep,
  finishAgentStep,
  removeAgentMessage,
  updateAgentMessage,
} from "@/lib/agent-threads";

type StepFrame = {
  type: "step";
  step: { key: string; kind: AgentStepEvent["kind"]; title: string; detail?: string; status: AgentStepEvent["status"] };
};

type TacosFrame =
  | StepFrame
  | { type: "approval"; request: unknown }
  | { type: "approval_done"; requestId: string; decision: string }
  | { type: "usage"; usage: { inputTokens?: number; outputTokens?: number; cachedTokens?: number; reasoningTokens?: number; contextTokens?: number; lastCachedTokens?: number } }
  | { type: "session"; id: string }
  | { type: "commands"; commands: HarnessCommand[] };

// The turn is already part of TaCos by the time the bytes reach the browser: this tap
// keeps the assistant text and every tool/command step in the database, so a reopened
// conversation shows the same trajectory that scrolled past live.
export function recordTurn(
  upstream: ReadableStream<Uint8Array>,
  turn: {
    threadId: string;
    messageId: string;
    engine?: HarnessId;
    onEnd?: () => void | Promise<void>;
    /** Runs only after an uncancelled reply has persisted and before releasing the lock. */
    onComplete?: () => void;
    /** #79: called once with the last usage frame this turn reported. Never stops the turn. */
    onUsage?: (usage: { inputTokens: number; outputTokens: number; cachedTokens: number; reasoningTokens: number; contextTokens?: number; lastCachedTokens?: number }) => void;
    /** #79: called when the adapter names its own session id. */
    onSession?: (id: string) => void | Promise<void>;
  }
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const reader = upstream.getReader();
  const stepIds = new Map<string, string>();
  const runningSteps = new Map<string, string>();
  const lastStepWriteAt = new Map<string, number>();
  let buffer = "";
  let text = "";
  let queue: Promise<unknown> = Promise.resolve();
  let settled = false;
  let failure: string | null = null;
  let cancellation: Error | null = null;
  let usage: { inputTokens: number; outputTokens: number; cachedTokens: number; reasoningTokens: number; contextTokens?: number; lastCachedTokens?: number } | null = null;

  const recordStep = async (step: StepFrame["step"], contentOffset: number) => {
    // A step's codex item id is stable across started/completed, but not every item has
    // one; falling back to kind+title still keeps running and done on the same row.
    const key = step.key || `${step.kind}|${step.title}`;
    const known = stepIds.get(key);
    if (known) {
      // Live thinking streams every ~80ms to the browser; throttle intermediate SQLite writes
      // while always persisting the final completed state with full title & detail.
      if (step.kind === "thinking" && step.status === "running") {
        const now = Date.now();
        if (now - (lastStepWriteAt.get(key) ?? 0) < 1500) return;
        lastStepWriteAt.set(key, now);
      }
      await finishAgentStep(known, step.status, step.detail ?? undefined, step.title);
      if (step.status !== "running") {
        runningSteps.delete(key);
        lastStepWriteAt.delete(key);
      }
      return;
    }
    const id = await appendAgentStep({
      threadId: turn.threadId,
      messageId: turn.messageId,
      kind: step.kind,
      title: step.title,
      detail: step.detail ?? null,
      status: step.status,
      contentOffset,
    });
    stepIds.set(key, id);
    if (step.status === "running") {
      runningSteps.set(key, id);
      lastStepWriteAt.set(key, Date.now());
    }
  };

  const consume = (block: string) => {
    for (const line of block.split("\n")) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      let frame: { choices?: { delta?: { content?: unknown } }[]; tacos?: TacosFrame; error?: { message?: unknown } };
      try {
        frame = JSON.parse(payload) as typeof frame;
      } catch {
        continue;
      }
      const error = frame.error?.message;
      if (typeof error === "string" && error.trim()) failure = error;
      if (frame.tacos?.type === "step") {
        const step = frame.tacos.step;
        // Capture current text length synchronously in stream order so persisted steps align with live interleaving.
        const contentOffset = text.length;
        queue = queue.then(() => recordStep(step, contentOffset)).catch(() => {});
      }
      if (frame.tacos?.type === "usage") {
        const raw = frame.tacos.usage;
        const contextTokens = Number(raw?.contextTokens ?? 0) || 0;
        const lastCachedTokens = Number(raw?.lastCachedTokens ?? 0) || 0;
        usage = {
          inputTokens: Number(raw?.inputTokens ?? 0) || 0,
          outputTokens: Number(raw?.outputTokens ?? 0) || 0,
          cachedTokens: Number(raw?.cachedTokens ?? 0) || 0,
          reasoningTokens: Number(raw?.reasoningTokens ?? 0) || 0,
          ...(contextTokens > 0 ? { contextTokens, lastCachedTokens } : {}),
        };
      }
      if (frame.tacos?.type === "session" && typeof frame.tacos.id === "string") {
        const id = frame.tacos.id;
        queue = queue.then(() => turn.onSession?.(id)).catch(() => {});
      }
      if (frame.tacos?.type === "commands" && Array.isArray(frame.tacos.commands) && turn.engine) {
        rememberDiscoveredCommands(turn.engine, frame.tacos.commands);
      }
      const delta = frame.choices?.[0]?.delta?.content;
      if (typeof delta === "string") text += delta;
    }
  };

  const settle = async (error?: unknown) => {
    if (settled) return;
    settled = true;
    if (!failure && error) {
      failure = error instanceof Error && error.message.trim() ? error.message : "The agent turn failed.";
    }
    try {
      await queue;
      const status = failure ? "error" as const : "done" as const;
      for (const id of runningSteps.values()) await finishAgentStep(id, status);
      runningSteps.clear();
      if (text.trim()) await updateAgentMessage(turn.messageId, text);
      else if (!failure && stepIds.size === 0) await removeAgentMessage(turn.messageId);
      if (failure) {
        await appendAgentStep({
          threadId: turn.threadId,
          messageId: turn.messageId,
          kind: "info",
          title: "Agent turn failed",
          detail: failure,
          status: "error",
          contentOffset: text.length,
        });
      }
      if (!failure && !cancellation && text.trim()) turn.onComplete?.();
      if (usage) turn.onUsage?.(usage);
    } finally {
      // The conversation lock and per-turn MCP grant are released here. A failed
      // database write must still let them go, otherwise the next sender is stuck.
      await turn.onEnd?.();
    }
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (done) {
          if (buffer.trim()) consume(buffer);
          await settle(cancellation ?? undefined);
          controller.close();
          return;
        }
        controller.enqueue(value);
        buffer += decoder.decode(value, { stream: true });
        let index = buffer.indexOf("\n\n");
        while (index >= 0) {
          consume(buffer.slice(0, index));
          buffer = buffer.slice(index + 2);
          index = buffer.indexOf("\n\n");
        }
      } catch (err) {
        // An upstream error never reaches the done branch, so settle here as well
        // to release the lock and grant before the failure propagates downstream.
        await settle(cancellation ?? err);
        throw err;
      }
    },
    async cancel() {
      cancellation = new Error("The turn was cancelled.");
      try {
        await reader.cancel();
      } catch {
        /* the upstream already ended */
      }
      await settle(cancellation);
    },
  });
}
