import { getDb } from "@/db/client";
import { listIssues, listPendingReview } from "@/lib/issues";
import { pendingApprovalsForThread, type ToolApprovalCard } from "@/lib/agent-sessions";
import { pendingRunApprovals } from "@/lib/runner/hub";
import { parseNotificationData } from "@/lib/notification-data";
import { personalAgentLabel } from "@/lib/org/personal-agents";

/**
 * Inbox (design-final-20261204 p01, p05/03–04): the review queue and the right-hand pane.
 * The list rows themselves are the 3.0 notifications (src/lib/issues.ts).
 */
const sqlite = () => getDb().$client;

export type InboxFace = { name: string; agent: boolean; avatar: string | null };

/** One row in Inbox › Review: a finished run waiting for a decision, or an agent-published task. */
export type InboxReview = {
  key: string;
  kind: "run" | "task";
  issueId: string;
  identifier: string;
  title: string;
  actor: InboxFace;
  /** Why it is the reader's to review: "assigned" (you gave it the task), "manage", "created". */
  reason: "assigned" | "manage" | "created" | "published";
  /** Manager's agent name for reason "manage". */
  agentName: string;
  since: string;
};

type RunRow = {
  runId: string;
  issueId: string;
  runUser: string;
  createdAt: string;
  finishedAt: string | null;
  agentId: string;
  agentName: string;
  personal: number;
  managerId: string | null;
  issueCreator: string | null;
};

/** Finished runs waiting for this member: they asked for the run, or they manage the shared agent. */
function pendingRuns(workspaceId: string, userId: string): RunRow[] {
  const rows = sqlite().prepare(`SELECT r.id AS runId, r.issue_id AS issueId, r.user_id AS runUser, r.created_at AS createdAt,
      r.finished_at AS finishedAt, a.id AS agentId, a.name AS agentName, a.personal AS personal, a.manager_id AS managerId,
      i.created_by AS issueCreator
    FROM agent_runs r JOIN issues i ON i.id = r.issue_id JOIN workspace_agents a ON a.id = r.agent_id
    WHERE r.workspace_id = ? AND r.review_status = 'pending' AND i.deleted_at IS NULL
      AND (r.user_id = ? OR (a.personal = 0 AND a.manager_id = ?))
      AND r.created_at = (SELECT MAX(n.created_at) FROM agent_runs n WHERE n.issue_id = r.issue_id AND n.agent_id IS NOT NULL)
    ORDER BY r.created_at DESC`).all(workspaceId, userId, userId) as RunRow[];
  // One row per task, and only while its latest run waits: a decision on the latest run settles
  // the task even if an older run was never decided.
  const seen = new Set<string>();
  return rows.filter((row) => !seen.has(row.issueId) && Boolean(seen.add(row.issueId)));
}

export async function inboxReviews(workspaceId: string, userId: string): Promise<InboxReview[]> {
  const runs = pendingRuns(workspaceId, userId);
  const visible = runs.length ? await listIssues(workspaceId, { ids: runs.map((row) => row.issueId), viewerId: userId }) : [];
  const byId = new Map(visible.map((issue) => [issue.id, issue]));
  const out: InboxReview[] = [];
  for (const row of runs) {
    const issue = byId.get(row.issueId);
    if (!issue) continue;
    const reason = row.runUser === userId ? "assigned" : row.managerId === userId ? "manage" : "created";
    out.push({
      key: `run:${row.runId}`,
      kind: "run",
      issueId: issue.id,
      identifier: issue.identifier,
      title: issue.title,
      actor: { name: row.agentName, agent: true, avatar: null },
      reason,
      agentName: row.agentName,
      since: row.finishedAt ?? row.createdAt,
    });
  }
  for (const task of await listPendingReview(workspaceId, userId)) {
    const publisher = task.publishedBy ? sqlite().prepare("SELECT avatar FROM users WHERE id = ?").get(task.publishedBy) as { avatar: string | null } | undefined : undefined;
    out.push({
      key: `task:${task.id}`,
      kind: "task",
      issueId: task.id,
      identifier: task.identifier,
      title: task.title,
      actor: { name: task.publisherName ?? "Agent", agent: !task.publisherName, avatar: publisher?.avatar ?? null },
      reason: "published",
      agentName: "",
      since: task.createdAt,
    });
  }
  // Waiting longest first.
  return out.sort((a, b) => a.since.localeCompare(b.since));
}

export async function inboxReviewCount(workspaceId: string, userId: string): Promise<number> {
  return (await inboxReviews(workspaceId, userId)).length;
}

// ---------------------------------------------------------------------------
// The pane on the right: the task's crumb and title, the events that explain the row, and one
// card the reader can act on.

export type PaneEvent =
  | { kind: "line"; id: string; face: InboxFace; actor: string; text: string; target?: string; at: string }
  | { kind: "comment"; id: string; face: InboxFace; actor: string; verb: string; leader?: boolean; body: string; at: string };

export type PaneCard =
  | { kind: "review"; runId: string; face: InboxFace; agentName: string; at: string; body: string; minutes: number; managerName: string | null; canReview: boolean }
  | { kind: "approval"; runId: string; face: InboxFace; agentName: string; at: string; cards: ToolApprovalCard[] }
  | { kind: "suggestion"; suggestionId: string; threadId: string | null; face: InboxFace; title: string; detail: string; because: string; status: "open" | "dismissed" | "started"; at: string }
  | { kind: "limit"; leader: string; a: string; b: string; rounds: number; detail: string; squadId: string; youManage: boolean }
  | { kind: "published"; publisherName: string; description: string }
  | { kind: "note"; text: string };

export type InboxPane = {
  issueId: string;
  identifier: string;
  title: string;
  projectId: string;
  projectName: string;
  events: PaneEvent[];
  card: PaneCard | null;
  /** What the composer does: a comment, or the note sent with Request changes. */
  composer: { mode: "comment" | "changes"; placeholder: string; replyTo: string | null };
};

type CommentRow = { id: string; authorId: string | null; agentAuthor: string | null; body: string; createdAt: string; parentId: string | null };

function userFace(userId: string | null, viewerId: string): { face: InboxFace; actor: string } {
  if (!userId) return { face: { name: "Someone", agent: false, avatar: null }, actor: "Someone" };
  const row = sqlite().prepare("SELECT display_name AS name, avatar, kind FROM users WHERE id = ?").get(userId) as { name: string; avatar: string | null; kind: string } | undefined;
  const agent = row?.kind === "agent";
  const name = userId === viewerId ? "You" : row?.name ?? "Someone";
  return { face: { name: row?.name ?? name, agent, avatar: agent ? null : row?.avatar ?? null }, actor: name };
}

function commentAuthor(row: CommentRow, viewerId: string) {
  if (row.agentAuthor) return { face: { name: row.agentAuthor, agent: true, avatar: null }, actor: row.agentAuthor };
  return userFace(row.authorId, viewerId);
}

function comments(issueId: string): CommentRow[] {
  return sqlite().prepare(`SELECT id, author_id AS authorId, agent_author AS agentAuthor, body, created_at AS createdAt, parent_id AS parentId
    FROM comments WHERE issue_id = ? AND deleted_at IS NULL ORDER BY created_at`).all(issueId) as CommentRow[];
}

const firstName = (name: string) => name.split(/\s+/)[0] || name;

/** The pane for a notification (by id) or for a row in Review (by task). */
export async function inboxPane(workspaceId: string, viewerId: string, target: { notificationId?: string; issueId?: string }): Promise<InboxPane | null> {
  let issueId = target.issueId ?? null;
  let type = target.issueId ? "review" : "";
  let data: ReturnType<typeof parseNotificationData> = null;
  let noticeAt = "";
  if (target.notificationId) {
    const notice = sqlite().prepare("SELECT issue_id AS issueId, type, data, created_at AS createdAt FROM notifications WHERE id = ? AND user_id = ? AND workspace_id = ?")
      .get(target.notificationId, viewerId, workspaceId) as { issueId: string | null; type: string; data: string | null; createdAt: string } | undefined;
    if (!notice?.issueId) return null;
    issueId = notice.issueId;
    type = notice.type;
    data = parseNotificationData(notice.data);
    noticeAt = notice.createdAt;
  }
  if (!issueId) return null;
  const [issue] = await listIssues(workspaceId, { ids: [issueId], viewerId });
  if (!issue) return null;
  const base = { issueId: issue.id, identifier: issue.identifier, title: issue.title, projectId: issue.projectId, projectName: issue.projectName };
  const all = comments(issue.id);
  const events: PaneEvent[] = [];
  let card: PaneCard | null = null;
  let composer: InboxPane["composer"] = { mode: "comment", placeholder: "Reply", replyTo: null };
  const pushComment = (row: CommentRow, verb: string, extra: { leader?: boolean } = {}) => {
    const who = commentAuthor(row, viewerId);
    events.push({ kind: "comment", id: row.id, face: who.face, actor: who.actor, verb, body: row.body, at: row.createdAt, ...extra });
  };

  if (type === "review" || type === "delegation_review") {
    const published = issue.reviewStatus === "pending" && issue.publishedBy;
    const run = pendingRuns(workspaceId, viewerId).find((row) => row.issueId === issue.id)
      ?? (sqlite().prepare(`SELECT r.id AS runId, r.issue_id AS issueId, r.user_id AS runUser, r.created_at AS createdAt, r.finished_at AS finishedAt,
          a.id AS agentId, a.name AS agentName, a.personal AS personal, a.manager_id AS managerId, NULL AS issueCreator
        FROM agent_runs r JOIN workspace_agents a ON a.id = r.agent_id WHERE r.issue_id = ? ORDER BY r.created_at DESC LIMIT 1`).get(issue.id) as RunRow | undefined);
    if (published && !run) {
      const who = userFace(issue.publishedBy, viewerId);
      card = { kind: "published", publisherName: who.actor, description: issue.description };
      composer = { mode: "comment", placeholder: "Ask for a change before approving", replyTo: null };
    } else if (run) {
      const assigner = userFace(run.runUser, viewerId);
      events.push({ kind: "line", id: `assigned:${run.runId}`, face: assigner.face, actor: assigner.actor, text: "assigned this to", target: run.agentName, at: run.createdAt });
      // A personal agent writes as "personal:<owner>", and only its owner runs it; a shared agent writes as its name.
      const author = run.personal ? personalAgentLabel(run.runUser) : run.agentName;
      const reply = [...all].reverse().find((row) => row.agentAuthor === author && row.createdAt >= run.createdAt);
      const finished = run.finishedAt ?? reply?.createdAt ?? run.createdAt;
      const manager = run.personal ? null : run.managerId === viewerId ? "you" : run.managerId ? userFace(run.managerId, viewerId).actor : null;
      const pending = sqlite().prepare("SELECT review_status AS s FROM agent_runs WHERE id = ?").get(run.runId) as { s: string | null };
      const reviewer = run.runUser === viewerId || run.managerId === viewerId || issue.assignees.some((person) => person.id === viewerId);
      card = {
        kind: "review",
        runId: run.runId,
        face: { name: run.agentName, agent: true, avatar: null },
        agentName: run.agentName,
        at: finished,
        body: reply?.body ?? "",
        minutes: Math.max(1, Math.round((Date.parse(finished) - Date.parse(run.createdAt)) / 60_000)),
        managerName: manager,
        canReview: reviewer && pending.s === "pending",
      };
      composer = { mode: "changes", placeholder: "Say what needs to change", replyTo: null };
    }
  } else if (type === "handoff_waiting") {
    const run = sqlite().prepare(`SELECT r.id, r.source, r.thread_id AS threadId, r.created_at AS createdAt, a.name AS agentName, a.personal AS personal
      FROM agent_runs r LEFT JOIN workspace_agents a ON a.id = r.agent_id
      WHERE r.issue_id = ? AND r.user_id = ? ORDER BY r.created_at DESC LIMIT 1`).get(issue.id, viewerId) as
      { id: string; source: string; threadId: string | null; createdAt: string; agentName: string | null; personal: number | null } | undefined;
    const name = !run?.agentName || run.personal ? "My agent" : run.agentName;
    const before = [...all].reverse().find((row) => row.createdAt <= (run?.createdAt ?? noticeAt) && !row.agentAuthor);
    if (before) pushComment(before, "commented");
    if (run) {
      events.push({ kind: "line", id: `started:${run.id}`, face: { name, agent: true, avatar: null }, actor: name, text: "started", at: run.createdAt });
      const cards = run.source === "runner" ? pendingRunApprovals(run.id) : pendingApprovalsForThread(run.threadId ?? "");
      card = { kind: "approval", runId: run.id, face: { name, agent: true, avatar: null }, agentName: name, at: noticeAt, cards };
    }
    composer = { mode: "comment", placeholder: `Reply to ${name}`, replyTo: null };
  } else if (type === "squad_handoff_limit") {
    const limit = sqlite().prepare("SELECT data, created_at AS at FROM events WHERE issue_id = ? AND type = 'squad_handoff_limit' ORDER BY created_at DESC LIMIT 1")
      .get(issue.id) as { data: string; at: string } | undefined;
    const info = limit ? JSON.parse(limit.data) as { squadId: string; leader: string; a?: string; b?: string; rounds?: number; detail?: string } : null;
    if (info) {
      const leaderSay = [...all].reverse().find((row) => row.agentAuthor === info.leader && row.createdAt <= limit!.at);
      if (leaderSay) pushComment(leaderSay, "commented", { leader: true });
      const member = [...all].reverse().find((row) => row.agentAuthor && row.agentAuthor !== info.leader && row.createdAt <= limit!.at);
      if (member) pushComment(member, "finished");
      const leader = sqlite().prepare("SELECT manager_id AS m FROM workspace_agents WHERE workspace_id = ? AND name = ? AND personal = 0").get(workspaceId, info.leader) as { m: string | null } | undefined;
      card = { kind: "limit", leader: info.leader, a: info.a ?? "", b: info.b ?? "", rounds: info.rounds ?? 3, detail: info.detail ?? "", squadId: info.squadId, youManage: leader?.m === viewerId };
      composer = { mode: "comment", placeholder: `Tell ${info.leader} what to do next`, replyTo: null };
    }
  } else if (type === "agent_suggestion") {
    const sug = (data?.suggestionId
      ? sqlite().prepare(`SELECT id, thread_id AS threadId, title, detail, because, status, created_at AS createdAt
          FROM agent_suggestions WHERE id = ? AND workspace_id = ? AND user_id = ?`).get(data.suggestionId, workspaceId, viewerId)
      : sqlite().prepare(`SELECT id, thread_id AS threadId, title, detail, because, status, created_at AS createdAt
          FROM agent_suggestions WHERE issue_id = ? AND workspace_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1`).get(issue.id, workspaceId, viewerId)) as
      { id: string; threadId: string | null; title: string; detail: string; because: string; status: string; createdAt: string } | undefined;
    if (sug) {
      card = {
        kind: "suggestion",
        suggestionId: sug.id,
        threadId: sug.threadId ?? data?.threadId ?? null,
        face: { name: "My agent", agent: true, avatar: null },
        title: sug.title,
        detail: sug.detail,
        because: sug.because ?? "",
        status: sug.status === "started" || sug.status === "dismissed" ? sug.status : "open",
        at: sug.createdAt || noticeAt,
      };
      composer = { mode: "comment", placeholder: "Comment on the task", replyTo: null };
    }
  } else {
    const row = data?.commentId ? all.find((item) => item.id === data!.commentId) : undefined;
    if (type === "mentioned" || type === "commented") {
      const target = row ?? [...all].reverse().find((item) => item.createdAt <= noticeAt);
      if (target) {
        const who = commentAuthor(target, viewerId);
        const verb = type === "mentioned" ? (data?.agentName ? `mentioned ${data.agentName === "My agent" ? "My agent" : data.agentName}` : "mentioned you")
          : data?.replyToName ? "replied to your comment" : "commented";
        pushComment(target, verb);
        composer = { mode: "comment", placeholder: data?.agentName ? `Reply to ${firstName(who.actor)}, or hand this to My agent` : `Reply to ${firstName(who.actor)}`, replyTo: target.parentId ?? target.id };
        if (data?.agentName) card = { kind: "note", text: "No run was started. Only you can give My agent work." };
      }
    } else if (type === "assigned") {
      const assigner = sqlite().prepare("SELECT actor_id AS a FROM events WHERE issue_id = ? AND type IN ('assigned', 'assignees_changed') AND created_at <= ? ORDER BY created_at DESC LIMIT 1")
        .get(issue.id, noticeAt || new Date().toISOString()) as { a: string | null } | undefined;
      const who = assigner?.a ? userFace(assigner.a, viewerId) : { face: { name: data?.actorName ?? "Someone", agent: false, avatar: null }, actor: data?.actorName ?? "Someone" };
      events.push({ kind: "line", id: "assigned", face: who.face, actor: who.actor, text: "assigned this to", target: "you", at: noticeAt });
      composer = { mode: "comment", placeholder: `Reply to ${firstName(who.actor)}`, replyTo: null };
    } else if (type === "delegation_failed" || type === "handoff_failed") {
      const run = sqlite().prepare("SELECT r.error, r.finished_at AS at, a.name AS agentName, a.personal AS personal FROM agent_runs r LEFT JOIN workspace_agents a ON a.id = r.agent_id WHERE r.issue_id = ? ORDER BY r.created_at DESC LIMIT 1")
        .get(issue.id) as { error: string | null; at: string | null; agentName: string | null; personal: number | null } | undefined;
      const name = !run?.agentName || run.personal ? "My agent" : run.agentName;
      events.push({ kind: "comment", id: "failed", face: { name, agent: true, avatar: null }, actor: name, verb: "run failed", body: run?.error ?? "The run stopped before it finished.", at: run?.at ?? noticeAt });
      composer = { mode: "comment", placeholder: "Comment on the task", replyTo: null };
    } else if (type === "agent_suggestion") {
    const sug = (data?.suggestionId
      ? sqlite().prepare(`SELECT id, thread_id AS threadId, title, detail, because, status, created_at AS createdAt
          FROM agent_suggestions WHERE id = ? AND workspace_id = ? AND user_id = ?`).get(data.suggestionId, workspaceId, viewerId)
      : sqlite().prepare(`SELECT id, thread_id AS threadId, title, detail, because, status, created_at AS createdAt
          FROM agent_suggestions WHERE issue_id = ? AND workspace_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1`).get(issue.id, workspaceId, viewerId)) as
      { id: string; threadId: string | null; title: string; detail: string; because: string; status: string; createdAt: string } | undefined;
    if (sug) {
      card = {
        kind: "suggestion",
        suggestionId: sug.id,
        threadId: sug.threadId ?? data?.threadId ?? null,
        face: { name: "My agent", agent: true, avatar: null },
        title: sug.title,
        detail: sug.detail,
        because: sug.because ?? "",
        status: sug.status === "started" || sug.status === "dismissed" ? sug.status : "open",
        at: sug.createdAt || noticeAt,
      };
      composer = { mode: "comment", placeholder: "Comment on the task", replyTo: null };
    }
  } else {
      if (row) pushComment(row, "commented");
      composer = { mode: "comment", placeholder: "Comment on the task", replyTo: null };
    }
  }
  return { ...base, events, card, composer };
}

/** Display name → avatar for the people in a workspace, so list rows show their faces. */
export function memberFaces(workspaceId: string): Record<string, string | null> {
  const rows = sqlite().prepare(`SELECT u.display_name AS name, u.avatar FROM workspace_members m JOIN users u ON u.id = m.user_id
    WHERE m.workspace_id = ? AND u.kind != 'agent'`).all(workspaceId) as { name: string; avatar: string | null }[];
  return Object.fromEntries(rows.map((row) => [row.name, row.avatar]));
}
