import { getDb } from "@/db/client";
import { asAgentApproval, ensurePersonalAgent } from "@/lib/workspace-agents";
import type { AgentApproval } from "@/lib/agent-threads";
import { estimateTextTokens } from "@/lib/agent-context.shared";
import { listSuggestions, proactiveSettings, type Suggestion } from "@/lib/org/proactive";
import { runnerPlace } from "@/lib/org/agent-page";
import { isServerMode } from "@/lib/server-mode";
import type { PersonalMemory } from "@/lib/org/memories";

/**
 * The My agent page (design-final-20261204 p04/01): who the person's own agent is and where it
 * runs, and what each conversation in its sidebar is doing. A task run shows its task and how
 * the latest run stands; a proactive check shows its suggestions; a chat shows its project.
 */
export type MyAgentHeader = {
  agentId: string;
  name: string;
  engine: string;
  /** The model and reasoning effort new chats start with (design-final p16/01); empty is the harness default. */
  model: string;
  effort: string;
  /** Default write approval posture from My agent settings. */
  approval: AgentApproval;
  /** "Mac", "PC", "Linux computer" or null when no computer has reported. */
  device: string | null;
  online: boolean;
  proactive: boolean;
  /** Approximate token size of the personal agent's standing instructions (0 if unset). */
  instructionsTokens?: number;
};

export type MyAgentRowState =
  | {
      kind: "task";
      identifier: string;
      /** "running", "queued", "review" (waiting for the person), "failed", "cancelled" or "done". */
      state: "running" | "queued" | "review" | "failed" | "cancelled" | "done";
      startedAt: string;
      error: string | null;
    }
  | { kind: "proactive"; suggestions: number }
  | { kind: "project_track"; roundCount: number; running: boolean }
  | { kind: "peer_agent"; autoRounds: number }
  | { kind: "briefing" }
  | { kind: "chat" };

const DEVICE: Record<string, string> = { darwin: "Mac", win32: "PC", linux: "Linux computer" };

export async function myAgentHeader(workspaceId: string, userId: string): Promise<MyAgentHeader> {
  const agent = await ensurePersonalAgent(workspaceId, userId);
  const engine = agent.engine || "codex";
  // On a server the agent runs on the person's computer through the desktop runner; locally it is this computer.
  const place = isServerMode() ? await runnerPlace(userId, engine) : { device: DEVICE[process.platform] ?? "computer", online: true };
  return {
    agentId: agent.id,
    name: "My agent",
    engine,
    model: agent.model,
    effort: agent.effort,
    approval: asAgentApproval(agent.approval),
    device: place.device,
    online: place.online,
    proactive: proactiveSettings(workspaceId, userId).on,
    instructionsTokens: estimateTextTokens(agent.instructions?.trim() ?? ""),
  };
}

export function myAgentRowStates(threadIds: string[]): Record<string, MyAgentRowState> {
  if (!threadIds.length) return {};
  const sqlite = getDb().$client;
  const marks = threadIds.map(() => "?").join(",");
  const threads = sqlite.prepare(`SELECT t.id, t.thread_kind AS threadKind, t.peer_auto_rounds AS peerAutoRounds, i.identifier
    FROM agent_threads t LEFT JOIN issues i ON i.id = t.focus_issue_id AND i.deleted_at IS NULL
    WHERE t.id IN (${marks})`).all(...threadIds) as {
    id: string;
    threadKind: string | null;
    peerAutoRounds: number | null;
    identifier: string | null;
  }[];
  const latest = sqlite.prepare(`SELECT status, review_status, error, created_at,
      proactive IS NOT NULL AS proactive
    FROM agent_runs WHERE thread_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`);
  const open = sqlite.prepare("SELECT count(*) AS n FROM agent_suggestions WHERE thread_id = ? AND status = 'open'");
  const rounds = sqlite.prepare("SELECT count(*) AS n FROM project_trajectory_rounds WHERE thread_id = ?");
  const out: Record<string, MyAgentRowState> = {};
  for (const thread of threads) {
    const run = latest.get(thread.id) as { status: string; review_status: string | null; error: string | null; created_at: string; proactive: number | null } | undefined;
    if (thread.threadKind === "project_track") {
      out[thread.id] = {
        kind: "project_track",
        roundCount: Number((rounds.get(thread.id) as { n: number } | undefined)?.n ?? 0),
        running: run?.status === "running" || run?.status === "queued",
      };
    } else if (thread.threadKind === "peer_agent") {
      out[thread.id] = { kind: "peer_agent", autoRounds: Number(thread.peerAutoRounds ?? 0) };
    } else if (thread.threadKind === "briefing") {
      out[thread.id] = { kind: "briefing" };
    } else if (run?.proactive === 1) {
      out[thread.id] = { kind: "proactive", suggestions: (open.get(thread.id) as { n: number }).n };
    } else if (thread.identifier) {
      const state = !run ? "done"
        : run.status === "running" || run.status === "queued" ? run.status
        : run.status === "failed" ? "failed"
        : run.status === "cancelled" ? "cancelled"
        : run.review_status === "pending" ? "review"
        : "done";
      out[thread.id] = { kind: "task", identifier: thread.identifier, state, startedAt: run?.created_at ?? "", error: run?.error ?? null };
    } else out[thread.id] = { kind: "chat" };
  }
  return out;
}

/**
 * The open conversation on the My agent page (p04/02–04): for a task run, the task and its latest
 * run (Stop, add an instruction); for a proactive check, what woke it and its suggestions.
 */
export type MyAgentThreadView = {
  kind: "task" | "proactive" | "project_track" | "peer_agent" | "briefing" | "chat";
  identifier: string | null;
  taskTitle: string | null;
  taskStatus: string | null;
  run: { id: string; status: string; startedAt: string; review: string | null } | null;
  suggestions: Suggestion[];
  roundCount?: number;
  peerName?: string | null;
  peerAutoRounds?: number;
};

export function myAgentThreadView(workspaceId: string, userId: string, threadId: string): MyAgentThreadView {
  const sqlite = getDb().$client;
  const thread = sqlite.prepare(
    `SELECT id, created_by, visibility, project_id AS projectId, thread_kind AS threadKind, peer_user_id AS peerUserId, peer_auto_rounds AS peerAutoRounds
     FROM agent_threads WHERE id = ? AND workspace_id = ?`
  ).get(threadId, workspaceId) as {
    id: string;
    created_by: string;
    visibility: string;
    projectId: string | null;
    threadKind: string | null;
    peerUserId: string | null;
    peerAutoRounds: number | null;
  } | undefined;
  const isPeerParticipant = Boolean(thread && thread.threadKind === "peer_agent" && (thread.created_by === userId || thread.peerUserId === userId));
  if (!thread || (thread.visibility !== "shared" && thread.created_by !== userId && !isPeerParticipant)) {
    return { kind: "chat", identifier: null, taskTitle: null, taskStatus: null, run: null, suggestions: [] };
  }
  if (thread.created_by !== userId && thread.projectId) {
    const canSeeProj = sqlite.prepare(`SELECT 1 FROM projects p
      JOIN workspaces w ON w.id = p.workspace_id
      JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = ?
      WHERE p.id = ? AND p.workspace_id = ? AND p.deleted_at IS NULL AND w.deleted_at IS NULL
        AND (w.members_see_all_tasks = 1 OR w.created_by = ? OR m.role = 'admin' OR p.created_by = ?
          OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ?))`)
      .get(userId, thread.projectId, workspaceId, userId, userId, userId);
    if (!canSeeProj) {
      return { kind: "chat", identifier: null, taskTitle: null, taskStatus: null, run: null, suggestions: [] };
    }
  }
  const task = sqlite.prepare(`SELECT i.identifier, i.title, i.status FROM agent_threads t JOIN issues i ON i.id = t.focus_issue_id AND i.deleted_at IS NULL
    WHERE t.id = ? AND t.workspace_id = ?`).get(threadId, workspaceId) as { identifier: string; title: string; status: string } | undefined;
  const run = sqlite.prepare(`SELECT id, status, review_status, created_at,
      proactive IS NOT NULL AS proactive
    FROM agent_runs WHERE thread_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(threadId) as
    { id: string; status: string; review_status: string | null; created_at: string; proactive: number | null } | undefined;
  if (thread.threadKind === "peer_agent") {
    const otherId = thread.created_by === userId ? thread.peerUserId : thread.created_by;
    const other = otherId
      ? (sqlite.prepare("SELECT display_name FROM users WHERE id = ?").get(otherId) as { display_name: string } | undefined)
      : undefined;
    return {
      kind: "peer_agent",
      identifier: null,
      taskTitle: null,
      taskStatus: null,
      run: run ? { id: run.id, status: run.status, startedAt: run.created_at, review: run.review_status } : null,
      suggestions: [],
      peerName: other?.display_name ?? null,
      peerAutoRounds: Number(thread.peerAutoRounds ?? 0),
    };
  }
  if (thread.threadKind === "project_track") {
    const rc = sqlite.prepare("SELECT count(*) AS n FROM project_trajectory_rounds WHERE thread_id = ?").get(threadId) as { n: number } | undefined;
    return {
      kind: "project_track",
      identifier: null,
      taskTitle: null,
      taskStatus: null,
      run: run ? { id: run.id, status: run.status, startedAt: run.created_at, review: run.review_status } : null,
      suggestions: [],
      roundCount: Number(rc?.n ?? 0),
    };
  }
  if (thread.threadKind === "briefing") {
    return {
      kind: "briefing",
      identifier: null,
      taskTitle: null,
      taskStatus: null,
      run: run ? { id: run.id, status: run.status, startedAt: run.created_at, review: run.review_status } : null,
      suggestions: [],
    };
  }
  const kind = run?.proactive === 1 ? "proactive" : task ? "task" : "chat";
  return {
    kind,
    identifier: task?.identifier ?? null,
    taskTitle: task?.title ?? null,
    taskStatus: task?.status ?? null,
    run: run ? { id: run.id, status: run.status, startedAt: run.created_at, review: run.review_status } : null,
    suggestions: kind === "proactive" ? listSuggestions(workspaceId, userId, { threadId }) : [],
  };
}

/**
 * design-final p16/03: one memory as the Memory section lists it, with where it came from:
 * "From FIELD-6 comment", "From chat · Weekly progress summary", "From CORE-4" or "Added by you".
 */
export type MemoryRowView = PersonalMemory & {
  source: { kind: "comment" | "task" | "chat" | "you" | "agent"; label: string };
};

export function memoryRows(workspaceId: string, memories: PersonalMemory[]): MemoryRowView[] {
  const sqlite = getDb().$client;
  const comment = sqlite.prepare(`SELECT i.identifier FROM comments c JOIN issues i ON i.id = c.issue_id
    WHERE c.id = ? AND i.workspace_id = ?`);
  const task = sqlite.prepare("SELECT identifier FROM issues WHERE id = ? AND workspace_id = ?");
  const chat = sqlite.prepare(`SELECT t.title FROM agent_messages m JOIN agent_threads t ON t.id = m.thread_id
    WHERE m.id = ? AND t.workspace_id = ?`);
  return memories.map((memory) => {
    const id = memory.sourceId;
    if (memory.sourceType === "comment" && id) {
      const row = comment.get(id, workspaceId) as { identifier: string } | undefined;
      if (row) return { ...memory, source: { kind: "comment", label: `From ${row.identifier} comment` } };
    }
    if (memory.sourceType === "task" && id) {
      const row = task.get(id, workspaceId) as { identifier: string } | undefined;
      if (row) return { ...memory, source: { kind: "task", label: `From ${row.identifier}` } };
    }
    if (memory.sourceType === "message") {
      const row = id ? chat.get(id, workspaceId) as { title: string } | undefined : undefined;
      return { ...memory, source: { kind: "chat", label: row?.title ? `From chat · ${row.title}` : "From chat" } };
    }
    return { ...memory, source: memory.writtenBy === "person" ? { kind: "you", label: "Added by you" } : { kind: "agent", label: "Noted by My agent" } };
  });
}
