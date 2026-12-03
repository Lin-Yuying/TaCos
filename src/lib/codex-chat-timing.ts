import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export type CodexPhase =
  | "accepted" | "turn_claimed" | "context_ready" | "harness_ready"
  | "spawn" | "initialized" | "thread_open" | "turn_sent" | "turn_started"
  | "first_codex_item" | "first_tool" | "first_answer_delta" | "answer_final_only"
  | "codex_finished" | "stream_settled";

export function codexChatTiming(requestStart: number) {
  const phases: Partial<Record<CodexPhase, number>> = {};
  let flushed = false;
  return {
    mark(phase: CodexPhase) {
      phases[phase] ??= Math.round(performance.now() - requestStart);
    },
    flush() {
      if (flushed || process.env.TACOS_CODEX_TIMING !== "1") return;
      flushed = true;
      // Do not emit model inputs, IDs from the conversation, hostnames or credentials.
      console.info("[tacos-codex-timing]", JSON.stringify({ trace: randomUUID(), ms: phases }));
    },
  };
}
