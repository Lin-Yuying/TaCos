import { desc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { agentMessages } from "@/db/schema";
import { getContextState, loadThreadForTurn, saveContextSummary } from "@/lib/agent-threads";
import type { AgentApiEndpoint } from "@/lib/agent-api-config";
import { fetchChat, modelFor, type ApiChatMessage } from "@/lib/agent-api-client";
import { compactionThresholdChars } from "@/lib/agent-context.shared";

// #79: long API-agent threads compact instead of failing on the context limit. Older
// messages become one stored summary; the boundary message id means a later turn only
// summarizes what has not been summarized yet. A failed summary leaves the recent
// history alone — the turn still runs.

const RAW_LIMIT = 120;
const KEEP_RECENT = 14;
const COMPACT_AFTER_MESSAGES = 30;
const MIN_COMPACT_MESSAGES = 6;
const MIN_COMPACT_CHARS = 12_000;
const TRANSCRIPT_CHAR_LIMIT = 80_000;

export type ApiHistory = {
  history: { role: "user" | "assistant"; content: string }[];
  summary: string;
  compacted: number;
  summaryThrough: string | null;
  warning: string | null;
  /** Rough size of what the next request carries, for the context meter. */
  contextChars: number;
};

type RawMessage = { id: string; role: string; content: string; createdAt: string };

async function rawHistory(threadId: string): Promise<RawMessage[]> {
  const rows = await getDb()
    .select({
      id: agentMessages.id,
      role: agentMessages.role,
      content: agentMessages.content,
      createdAt: agentMessages.createdAt,
    })
    .from(agentMessages)
    .where(eq(agentMessages.threadId, threadId))
    .orderBy(desc(agentMessages.createdAt), desc(agentMessages.id))
    .limit(RAW_LIMIT);
  return rows.reverse().filter((row) => row.content.trim());
}

async function summarize(input: {
  endpoints: AgentApiEndpoint[];
  model: string;
  previous: string;
  messages: RawMessage[];
  signal?: AbortSignal;
}): Promise<{ summary: string; through: string } | null> {
  if (input.endpoints.length === 0) return null;
  const transcript = input.messages
    .map((message) => `${message.role === "user" ? "User" : "Assistant"}: ${message.content.slice(0, 4_000)}`)
    .join("\n\n")
    .slice(0, TRANSCRIPT_CHAR_LIMIT);
  const prompt: ApiChatMessage[] = [
    {
      role: "system",
      content:
        "Summarize this TaCos agent conversation so a later turn or another harness can continue seamlessly. Organize into concise sections: Goal, Decisions, Task/Doc IDs & Files, Key Findings/Tool Results, and Open Work. Drop small talk and duplicated text. Write compact prose, at most 650 words. Do not invent anything.",
    },
    {
      role: "user",
      content: [
        input.previous ? `Earlier summary:\n${input.previous}` : "",
        `Conversation to fold in:\n${transcript}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];
  for (const endpoint of input.endpoints) {
    try {
      const response = await fetchChat({
        endpoint,
        model: modelFor(endpoint, input.model),
        messages: prompt,
        stream: false,
        maxTokens: 1_200,
        temperature: 0.2,
        signal: input.signal
          ? AbortSignal.any([input.signal, AbortSignal.timeout(30_000)])
          : AbortSignal.timeout(30_000),
      });
      const payload = (await response.json()) as {
        choices?: { message?: { content?: unknown } }[];
      };
      const content = payload.choices?.[0]?.message?.content;
      const summary =
        typeof content === "string"
          ? content.trim()
          : Array.isArray(content)
            ? content
                .map((part) =>
                  typeof part === "string"
                    ? part
                    : typeof (part as { text?: unknown })?.text === "string"
                      ? (part as { text: string }).text
                      : ""
                )
                .join("")
                .trim()
            : "";
      if (summary) {
        return { summary: summary.slice(0, 12_000), through: input.messages.at(-1)!.id };
      }
    } catch {
      /* try the next endpoint */
    }
  }
  return null;
}

/**
 * The history an API-agent turn sends, with compaction applied when the thread is long.
 * Authorization happens through `loadThreadForTurn` before any message is read.
 */
export async function prepareApiHistory(input: {
  workspaceId: string;
  userId: string;
  threadId: string;
  endpoints: AgentApiEndpoint[];
  model: string;
  forceCompact?: boolean;
  signal?: AbortSignal;
}): Promise<ApiHistory> {
  const thread = await loadThreadForTurn(input.workspaceId, input.userId, input.threadId, RAW_LIMIT);
  const raw = await rawHistory(input.threadId);
  const state = await getContextState(input.threadId);
  let start = 0;
  if (state.through) {
    const index = raw.findIndex((row) => row.id === state.through);
    start = index >= 0 ? index + 1 : 0;
  }
  let context = raw.slice(start);
  let summary = state.summary;
  let summaryThrough = state.through;
  let warning: string | null = null;
  let compacted = 0;

  const chars = context.reduce((sum, row) => sum + row.content.length, 0);
  const compactAfterChars = compactionThresholdChars("api", input.model);
  const shouldCompact =
    Boolean(input.forceCompact) ||
    context.length > COMPACT_AFTER_MESSAGES ||
    (chars > compactAfterChars && context.length > KEEP_RECENT + MIN_COMPACT_MESSAGES);
  const keepTail = input.forceCompact ? (context.length > 4 ? 2 : 0) : KEEP_RECENT;
  const candidates = shouldCompact ? context.slice(0, Math.max(0, context.length - keepTail)) : [];
  const candidateChars = candidates.reduce((sum, row) => sum + row.content.length, 0);
  const eligible = input.forceCompact
    ? candidates.length >= 2
    : candidates.length >= MIN_COMPACT_MESSAGES && (candidateChars >= MIN_COMPACT_CHARS || context.length > COMPACT_AFTER_MESSAGES);
  if (eligible) {
    const folded = await summarize({
      endpoints: input.endpoints,
      model: input.model,
      previous: summary,
      messages: candidates,
      signal: input.signal,
    });
    if (folded) {
      await saveContextSummary(input.threadId, folded.summary, folded.through);
      summary = folded.summary;
      summaryThrough = folded.through;
      compacted = candidates.length;
      const rest = context.slice(candidates.length);
      context = rest;
    } else {
      warning = "Older history could not be summarized; this turn carries the most recent messages only.";
      context = context.slice(-RAW_LIMIT);
    }
  }

  const history = context
    .filter((row) => row.role === "user" || row.role === "assistant")
    .slice(-RAW_LIMIT)
    .map((row) => ({ role: row.role as "user" | "assistant", content: row.content }));

  const promptChars = history.reduce((sum, row) => sum + row.content.length, 0) + summary.length;
  // The thread binding is read for authorization; the caller already has it, but this
  // keeps a private thread from being summarized through someone else's request.
  void thread;
  return {
    history,
    summary,
    compacted,
    summaryThrough,
    warning,
    contextChars: promptChars,
  };
}

export type HarnessHistory<T extends { id: string }> = {
  history: T[];
  /** The stored summary of what came before `history`, or "" when there is none. */
  summary: string;
  /** Earlier messages neither in `history` nor in the summary. */
  omitted: number;
};

/**
 * History for a harness turn (H8). A harness that starts a new session gets the thread's
 * stored summary and the messages after it, like the built-in API agent. The summary is
 * written only when more than COMPACT_AFTER_MESSAGES messages follow it, folding all but the
 * last KEEP_RECENT, so its text stays the same for many turns. Without the person's model API,
 * or when the turn resumes a session (`summarize: false`), nothing is written: the turn keeps
 * the last messages and says how many earlier ones it left out.
 */
export async function prepareHarnessHistory<T extends { id: string }>(input: {
  threadId: string;
  /** The thread's recent messages before the new one (loadThreadForTurn's window). */
  history: T[];
  userId: string;
  summarize: boolean;
  signal?: AbortSignal;
}): Promise<HarnessHistory<T>> {
  const last = input.history.at(-1);
  if (!last) return { history: [], summary: "", omitted: 0 };
  const raw = await rawHistory(input.threadId);
  const upTo = raw.findIndex((row) => row.id === last.id);
  const before = upTo >= 0 ? raw.slice(0, upTo + 1) : raw;
  const state = await getContextState(input.threadId);
  const throughAt = state.through ? before.findIndex((row) => row.id === state.through) : -1;
  const summary = throughAt >= 0 ? state.summary : "";
  const tail = before.slice(throughAt + 1);
  const keep = (rows: RawMessage[]) => {
    const ids = new Set(rows.map((row) => row.id));
    return input.history.filter((message) => ids.has(message.id));
  };
  if (tail.length <= COMPACT_AFTER_MESSAGES) {
    const history = keep(tail);
    return { history, summary, omitted: tail.length - history.length };
  }
  if (input.summarize) {
    const { resolveAgentApiEndpoints } = await import("@/lib/agent-api-config");
    const fold = tail.slice(0, tail.length - KEEP_RECENT);
    const folded = await summarize({
      endpoints: await resolveAgentApiEndpoints(input.userId),
      model: "",
      previous: summary,
      messages: fold,
      signal: input.signal,
    });
    if (folded) {
      await saveContextSummary(input.threadId, folded.summary, folded.through);
      return { history: keep(tail.slice(fold.length)), summary: folded.summary, omitted: 0 };
    }
  }
  const history = keep(tail);
  return { history, summary, omitted: tail.length - history.length };
}

function deterministicCompactDigest(previous: string, rows: RawMessage[]): string {
  const lines: string[] = [];
  if (previous.trim()) lines.push(previous.trim().slice(0, 1_500));
  lines.push("Checkpoint digest (synced after CLI /compact):");
  for (const row of rows.slice(-16)) {
    const speaker = row.role === "user" ? "User" : "Assistant";
    const snippet = row.content.replace(/\s+/g, " ").trim().slice(0, 180);
    if (snippet) lines.push(`- ${speaker}: ${snippet}`);
  }
  return lines.join("\n").slice(0, 4_000);
}

/**
 * After a CLI harness completes `/compact`, sync a checkpoint summary into
 * `agent_threads.context_summary` so switching harnesses later retains compacted context.
 */
export async function syncCliCompactSummary(input: {
  threadId: string;
  userId: string;
  throughMessageId?: string;
}): Promise<boolean> {
  const raw = await rawHistory(input.threadId);
  if (raw.length < 2) return false;
  const cut = input.throughMessageId
    ? raw.findIndex((row) => row.id === input.throughMessageId)
    : raw.length - 1;
  // Fold everything before the `/compact` command pair itself.
  const end = cut >= 2 ? cut - 1 : raw.length - 1;
  const state = await getContextState(input.threadId);
  const start = state.through ? raw.findIndex((row) => row.id === state.through) + 1 : 0;
  const candidates = raw.slice(Math.max(0, start), Math.max(0, end));
  if (candidates.length < 2) return false;
  const { resolveAgentApiEndpoints } = await import("@/lib/agent-api-config");
  const endpoints = await resolveAgentApiEndpoints(input.userId).catch(() => []);
  const folded =
    endpoints.length > 0
      ? await summarize({
          endpoints,
          model: "",
          previous: state.summary,
          messages: candidates,
        }).catch(() => null)
      : null;
  if (folded) {
    await saveContextSummary(input.threadId, folded.summary, folded.through);
    return true;
  }
  const digest = deterministicCompactDigest(state.summary, candidates);
  await saveContextSummary(input.threadId, digest, candidates.at(-1)!.id);
  return true;
}
