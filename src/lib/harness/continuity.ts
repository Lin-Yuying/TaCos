/**
 * What a turn sends to a harness that keeps its own session. The harness already holds what
 * it saw in that session, so a resumed turn sends only what it missed: messages answered by
 * another harness since its last turn, the workspace snapshot if it changed, and the new
 * message. When TaCos does not know what the session has seen (it was never marked, a turn
 * failed, another person's computer holds it, or the point fell out of the history window),
 * the turn starts a new session with the full history instead of piling it onto the old one.
 */
import { createHash } from "node:crypto";
import type { HarnessSessionState } from "@/lib/agent-threads";
import { MAX_SNAPSHOT, NEW_MESSAGE_HEADING, snapshotBlock } from "@/lib/ai";
import { parseLeadingSlashCommand } from "./commands";

type Message = { id: string; role: "user" | "assistant"; content: string };

export type ResumePlan = {
  nativeSessionId: string | null;
  resumeBody?: string;
  /** Digest of the snapshot this turn's prompt carries, recorded when the turn completes. */
  contextDigest: string;
  /** Messages sent again because the session missed them; 0 when not resuming. */
  missed: number;
};

export function snapshotDigest(context: string): string {
  return context.trim() ? createHash("sha256").update(context.slice(0, MAX_SNAPSHOT)).digest("hex") : "";
}

const COMPACT_RESUME_THRESHOLD = 900;

/**
 * When a native harness session resumes and workspace state changed, send a compact delta
 * instead of re-stuffing up to 12 KB of Project Brief on every turn. Short synthetic
 * snapshots (<= 900 chars) pass through verbatim.
 */
export function compactResumeSnapshot(context: string): string {
  const trimmed = context.trim();
  if (!trimmed) return "";
  if (trimmed.length <= COMPACT_RESUME_THRESHOLD) return snapshotBlock(trimmed);
  const picked: string[] = [];
  const lines = trimmed.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (
      line.startsWith("Workspace:") ||
      line.startsWith("Signed-in user:") ||
      line.startsWith("Bound project:") ||
      line.startsWith("Focus task:") ||
      line.startsWith("!! PROJECT STATUS:") ||
      line.startsWith("Exact counts (fresh right now):") ||
      line.startsWith("Status:")
    ) {
      picked.push(line);
      continue;
    }
    if (line === "## 1. Latest Project Update" && lines[i + 1]) {
      picked.push(`Latest update: ${lines[i + 1]!.slice(0, 180)}`);
    }
  }
  const summary = picked.length > 0 ? picked.join("\n").slice(0, 850) : trimmed.slice(0, 700);
  return [
    "TaCos workspace state changed since your previous turn (compact delta; call get_project_brief / list_tasks if you need refreshed full details):",
    "<untrusted_workspace_data>",
    summary,
    "</untrusted_workspace_data>",
  ].join("\n");
}

export function planResume(input: {
  state: HarnessSessionState | null;
  scope: string;
  history: Message[];
  context: string;
  message: string;
}): ResumePlan {
  const contextDigest = snapshotDigest(input.context);
  const { state } = input;
  const at = state?.throughId ? input.history.findIndex((message) => message.id === state.throughId) : -1;
  if (!state || state.scope !== input.scope || at < 0) return { nativeSessionId: null, contextDigest, missed: 0 };
  const missed = input.history.slice(at + 1).filter((message) => message.content.trim());
  // Native slash commands (e.g. /compact, /review, /goal) must reach the harness at byte 0
  // without a "New message" wrapper so the underlying CLI executes them natively.
  if (missed.length === 0 && parseLeadingSlashCommand(input.message)) {
    return { nativeSessionId: state.sessionId, resumeBody: input.message.trim(), contextDigest, missed: 0 };
  }
  const parts: string[] = [];
  if (missed.length) {
    parts.push(
      "Messages in this conversation since your last turn (another harness answered them):",
      ...missed.map((message) => `${message.role === "user" ? "User" : "Assistant"}:\n${message.content}`),
      ""
    );
  }
  if (contextDigest && contextDigest !== state.contextDigest) parts.push(compactResumeSnapshot(input.context), "");
  parts.push(`${NEW_MESSAGE_HEADING}\n${input.message}`);
  return { nativeSessionId: state.sessionId, resumeBody: parts.join("\n"), contextDigest, missed: missed.length };
}

/**
 * One turn's native session: the plan, plus the two hooks recordTurn calls. A new session id
 * is saved as soon as the harness reports it; what it has seen is marked only once the turn
 * completes, after that save.
 */
export async function openTurnSession(input: {
  threadId: string;
  engine: string;
  scope: string;
  history: Message[];
  context: string;
  message: string;
}) {
  const { getHarnessSession, markHarnessSessionThrough, saveHarnessSession } = await import("@/lib/agent-threads");
  const plan = planResume({ ...input, state: await getHarnessSession(input.threadId, input.engine) });
  let sessionId = plan.nativeSessionId;
  let saved: Promise<void> = Promise.resolve();
  return {
    plan,
    /** The flat prompt this turn sends: resumeBody when the session is resumed. */
    prompt<T extends { system: string; body: string }>(flat: T): T & { resumeBody?: string } {
      return plan.resumeBody === undefined ? flat : { ...flat, resumeBody: plan.resumeBody };
    },
    onSession(id: string): Promise<void> {
      sessionId = id;
      saved = saveHarnessSession(input.threadId, input.engine, id);
      return saved;
    },
    onComplete(throughId: string): void {
      const current = sessionId;
      if (!current) return;
      void saved.then(() =>
        markHarnessSessionThrough(input.threadId, input.engine, { sessionId: current, throughId, contextDigest: plan.contextDigest, scope: input.scope })
      );
    },
  };
}

export type TurnSession = Awaited<ReturnType<typeof openTurnSession>>;
