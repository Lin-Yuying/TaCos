import { getDb } from "@/db/client";
import { listIssues } from "@/lib/issues";
import { canManageSquad, DAILY_LIMIT, getSquad, handoffsToday, listSquads, ROUNDS_LIMIT, roundsBetween, type Squad } from "@/lib/org/squads";

/**
 * Team › Squads (design-final-20261204 p22): the list, one squad's page with its tasks, its
 * Activity and the side card, and what Squad settings offers.
 */
const sqlite = () => getDb().$client;

export type SquadSummary = {
  id: string;
  name: string;
  description: string;
  leaderName: string;
  /** "Builder, Literature Scout, Sam": agents by name, people by first name. */
  memberNames: string;
  members: { kind: "person" | "agent"; name: string; avatar: string | null }[];
  openTasks: number;
  inProgress: number;
  lastActivityAt: string | null;
};

export function squadSummaries(workspaceId: string, viewerId?: string): SquadSummary[] {
  const db = sqlite();
  let restrict = false;
  if (viewerId) {
    const ws = db.prepare("SELECT created_by, members_see_all_tasks FROM workspaces WHERE id = ?").get(workspaceId) as { created_by: string | null; members_see_all_tasks: number } | undefined;
    const member = db.prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?").get(workspaceId, viewerId) as { role: string } | undefined;
    if (ws && ws.members_see_all_tasks === 0 && ws.created_by !== viewerId && member?.role !== "admin") {
      restrict = true;
    }
  }
  return listSquads(workspaceId).map((squad) => {
    const counts = (restrict
      ? db.prepare(`SELECT
          sum(CASE WHEN i.status NOT IN ('done', 'canceled') THEN 1 ELSE 0 END) AS open,
          sum(CASE WHEN i.status = 'in_progress' THEN 1 ELSE 0 END) AS progress
        FROM issues i JOIN projects p ON p.id = i.project_id
        WHERE i.squad_id = ? AND i.deleted_at IS NULL AND p.deleted_at IS NULL
          AND (p.created_by = ? OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ?))`).get(squad.id, viewerId, viewerId)
      : db.prepare(`SELECT
          sum(CASE WHEN i.status NOT IN ('done', 'canceled') THEN 1 ELSE 0 END) AS open,
          sum(CASE WHEN i.status = 'in_progress' THEN 1 ELSE 0 END) AS progress
        FROM issues i JOIN projects p ON p.id = i.project_id
        WHERE i.squad_id = ? AND i.deleted_at IS NULL AND p.deleted_at IS NULL`).get(squad.id)) as { open: number | null; progress: number | null };
    const last = (restrict
      ? db.prepare(`SELECT max(e.created_at) AS at FROM events e JOIN issues i ON i.id = e.issue_id JOIN projects p ON p.id = i.project_id
          WHERE i.squad_id = ? AND i.deleted_at IS NULL AND p.deleted_at IS NULL AND e.type LIKE 'squad_%'
            AND (p.created_by = ? OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ?))`).get(squad.id, viewerId, viewerId)
      : db.prepare(`SELECT max(e.created_at) AS at FROM events e JOIN issues i ON i.id = e.issue_id JOIN projects p ON p.id = i.project_id
          WHERE i.squad_id = ? AND i.deleted_at IS NULL AND p.deleted_at IS NULL AND e.type LIKE 'squad_%'`).get(squad.id)) as { at: string | null };
    return {
      id: squad.id,
      name: squad.name,
      description: squad.description,
      leaderName: squad.leader.name,
      memberNames: squad.members.map((member) => (member.kind === "person" ? member.name.split(/\s+/)[0] : member.name)).join(", "),
      members: squad.members.map((member) => ({ kind: member.kind, name: member.name, avatar: member.avatar })),
      openTasks: counts.open ?? 0,
      inProgress: counts.progress ?? 0,
      lastActivityAt: last.at ?? squad.updatedAt,
    };
  });
}

/** What the task row says about the squad's work on it (p22/01). */
export type SquadTaskState =
  | { kind: "routing" }
  | { kind: "working"; name: string }
  | { kind: "back"; leader: string }
  | { kind: "review" }
  | { kind: "approved"; by: string | null; byId: string | null }
  | { kind: "changes"; by: string | null; byId: string | null }
  | { kind: "none" };

export type SquadTask = {
  id: string;
  identifier: string;
  title: string;
  status: string;
  priority: number;
  state: SquadTaskState;
  /** When the squad got it, for "12 min"; when the state began, for "2h ago" and the date. */
  assignedAt: string | null;
  stateAt: string;
};

function taskState(issueId: string, squad: Squad): { state: SquadTaskState; at: string | null } {
  const open = sqlite().prepare(`SELECT agent_id, created_at FROM agent_runs WHERE issue_id = ? AND status IN ('queued', 'running') ORDER BY created_at DESC`).all(issueId) as { agent_id: string; created_at: string }[];
  if (open.some((run) => run.agent_id === squad.leader.agentId)) return { state: { kind: "routing" }, at: null };
  if (open.length) {
    const member = squad.members.find((entry) => entry.agentId === open[0].agent_id);
    return { state: { kind: "working", name: member?.name ?? "A member" }, at: null };
  }
  const run = sqlite().prepare(`SELECT r.review_status, r.reviewed_by, r.finished_at, u.display_name FROM agent_runs r LEFT JOIN users u ON u.id = r.reviewed_by
    WHERE r.issue_id = ? AND r.agent_id = ? AND r.review_status IS NOT NULL ORDER BY r.created_at DESC LIMIT 1`).get(issueId, squad.leader.agentId) as
    { review_status: string; reviewed_by: string | null; finished_at: string | null; display_name: string | null } | undefined;
  const limit = sqlite().prepare("SELECT created_at FROM events WHERE issue_id = ? AND type = 'squad_handoff_limit' ORDER BY created_at DESC LIMIT 1").get(issueId) as { created_at: string } | undefined;
  const lastRun = sqlite().prepare("SELECT max(created_at) AS at FROM agent_runs WHERE issue_id = ?").get(issueId) as { at: string | null };
  if (limit && (!lastRun.at || limit.created_at >= lastRun.at)) return { state: { kind: "back", leader: squad.leader.name }, at: limit.created_at };
  if (run?.review_status === "pending") return { state: { kind: "review" }, at: run.finished_at };
  if (run?.review_status === "approved") return { state: { kind: "approved", by: run.display_name, byId: run.reviewed_by }, at: run.finished_at };
  if (run?.review_status === "changes_requested") return { state: { kind: "changes", by: run.display_name, byId: run.reviewed_by }, at: run.finished_at };
  return { state: { kind: "none" }, at: null };
}

export type SquadEvent = {
  id: string;
  type: string;
  createdAt: string;
  data: Record<string, unknown>;
  actor: { kind: "person" | "agent"; name: string; avatar: string | null; isViewer: boolean };
  task: { identifier: string; title: string } | null;
};

export type SquadPageData = {
  squad: Squad;
  tasks: SquadTask[];
  activity: SquadEvent[];
  handoffsToday: number;
  dailyLimit: number;
  roundsLimit: number;
  canEdit: boolean;
  /** Who Squad settings can add (p22/04): shared agents, people, and the viewer's own agent, which can't join. */
  candidates: SquadCandidate[];
  leaders: { agentId: string; name: string }[];
};

export type SquadCandidate = { userId: string; kind: "agent" | "person" | "personal"; name: string; avatar: string | null; agentId: string | null; managerName: string | null };

export function squadCandidates(workspaceId: string, viewerId: string): { candidates: SquadCandidate[]; leaders: { agentId: string; name: string }[] } {
  const agents = sqlite().prepare(`SELECT a.id, a.user_id, a.name, a.personal, a.created_by, u.avatar, mu.display_name AS manager_name FROM workspace_agents a
    JOIN users u ON u.id = a.user_id LEFT JOIN users mu ON mu.id = a.manager_id
    WHERE a.workspace_id = ? ORDER BY a.created_at, a.rowid`).all(workspaceId) as
    { id: string; user_id: string; name: string; personal: number; created_by: string; avatar: string | null; manager_name: string | null }[];
  const people = sqlite().prepare(`SELECT u.id, u.display_name, u.avatar FROM workspace_members m JOIN users u ON u.id = m.user_id AND u.kind = 'person'
    WHERE m.workspace_id = ? ORDER BY m.created_at, m.rowid`).all(workspaceId) as { id: string; display_name: string; avatar: string | null }[];
  const shared = agents.filter((agent) => !agent.personal);
  const mine = agents.find((agent) => agent.personal && agent.created_by === viewerId);
  return {
    candidates: [
      ...shared.map((agent): SquadCandidate => ({ userId: agent.user_id, kind: "agent", name: agent.name, avatar: agent.avatar, agentId: agent.id, managerName: agent.manager_name })),
      ...people.map((person): SquadCandidate => ({ userId: person.id, kind: "person", name: person.display_name, avatar: person.avatar, agentId: null, managerName: null })),
      ...(mine ? [{ userId: mine.user_id, kind: "personal" as const, name: "My agent", avatar: mine.avatar, agentId: mine.id, managerName: null }] : []),
    ],
    leaders: shared.map((agent) => ({ agentId: agent.id, name: agent.name })),
  };
}

const SQUAD_EVENTS = ["squad_assigned", "squad_dispatched", "squad_part_done", "squad_handoff_limit", "squad_leader_woke", "squad_to_review", "squad_reply"];

function parse(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function squadPage(workspaceId: string, viewerId: string, squadId: string): Promise<SquadPageData> {
  const squad = getSquad(workspaceId, squadId);
  const ids = (sqlite().prepare("SELECT id FROM issues WHERE squad_id = ? AND deleted_at IS NULL").all(squadId) as { id: string }[]).map((row) => row.id);
  const issues = ids.length ? await listIssues(workspaceId, { ids, viewerId }) : [];
  const tasks = issues.map((issue): SquadTask => {
    const { state, at } = taskState(issue.id, squad);
    const assigned = sqlite().prepare("SELECT max(created_at) AS at FROM events WHERE issue_id = ? AND type = 'squad_assigned'").get(issue.id) as { at: string | null };
    return {
      id: issue.id,
      identifier: issue.identifier,
      title: issue.title,
      status: issue.status,
      priority: issue.priority,
      state,
      assignedAt: assigned.at,
      stateAt: at ?? issue.updatedAt,
    };
  });
  const visible = new Set(tasks.map((task) => task.id));

  // Activity (p22/06): the squad's events on tasks the viewer can see, and changes to its setup.
  const rows = ids.length ? sqlite().prepare(`SELECT e.id, e.issue_id, e.type, e.data, e.actor_id, e.agent_actor, e.created_at, i.identifier, i.title, u.display_name, u.avatar
      FROM events e JOIN issues i ON i.id = e.issue_id LEFT JOIN users u ON u.id = e.actor_id
      WHERE e.issue_id IN (${ids.map(() => "?").join(",")}) AND e.type IN (${SQUAD_EVENTS.map(() => "?").join(",")})
      ORDER BY e.created_at DESC LIMIT 200`).all(...ids, ...SQUAD_EVENTS) as {
      id: string; issue_id: string; type: string; data: string; actor_id: string | null; agent_actor: string | null; created_at: string; identifier: string; title: string;
      display_name: string | null; avatar: string | null;
    }[] : [];
  const taskEvents = rows.filter((row) => visible.has(row.issue_id) && row.type !== "squad_reply").map((row): SquadEvent => ({
    id: row.id,
    type: row.type,
    createdAt: row.created_at,
    data: parse(row.data),
    actor: row.actor_id
      ? { kind: "person", name: row.display_name ?? "Someone", avatar: row.avatar, isViewer: row.actor_id === viewerId }
      : { kind: "agent", name: row.agent_actor ?? "Agent", avatar: null, isViewer: false },
    task: { identifier: row.identifier, title: row.title },
  }));
  const history = sqlite().prepare(`SELECT h.id, h.kind, h.data, h.actor_id, h.created_at, u.display_name, u.avatar FROM squad_history h
    LEFT JOIN users u ON u.id = h.actor_id WHERE h.squad_id = ? ORDER BY h.created_at DESC LIMIT 100`).all(squadId) as
    { id: string; kind: string; data: string; actor_id: string | null; created_at: string; display_name: string | null; avatar: string | null }[];
  const setupEvents = history.map((row): SquadEvent => ({
    id: row.id,
    type: `setup_${row.kind}`,
    createdAt: row.created_at,
    data: parse(row.data),
    actor: { kind: "person", name: row.display_name ?? "Someone", avatar: row.avatar, isViewer: row.actor_id === viewerId },
    task: null,
  }));
  const activity = [...taskEvents, ...setupEvents].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return {
    squad,
    tasks,
    activity,
    handoffsToday: handoffsToday(squadId),
    dailyLimit: DAILY_LIMIT,
    roundsLimit: ROUNDS_LIMIT,
    canEdit: canManageSquad(workspaceId, viewerId, squad.leader.agentId),
    ...squadCandidates(workspaceId, viewerId),
  };
}

export function squadNames(workspaceId: string): { id: string; name: string }[] {
  return sqlite().prepare("SELECT id, name FROM squads WHERE workspace_id = ? ORDER BY created_at, rowid").all(workspaceId) as { id: string; name: string }[];
}

/** The squad an agent is in, for Team › Shared agents and the agent page (p23/01, p23/02). */
export function agentSquads(workspaceId: string): Map<string, { id: string; name: string; leader: boolean }> {
  const out = new Map<string, { id: string; name: string; leader: boolean }>();
  for (const squad of listSquads(workspaceId)) {
    out.set(squad.leader.agentId, { id: squad.id, name: squad.name, leader: true });
    for (const member of squad.members) if (member.agentId && !out.has(member.agentId)) out.set(member.agentId, { id: squad.id, name: squad.name, leader: false });
  }
  return out;
}

/** What a task's panel says about its squad (p22/02): the assignee line and, at a limit, the notice. */
export type SquadOfTask = {
  id: string;
  name: string;
  leaderName: string;
  /** The task is back with the leader after a hand-off limit. */
  limit: { detail: string; youManage: boolean; managerName: string | null } | null;
  /** "Handoffs: 2 today, limit 20 · Builder ↔ Literature Scout 0 of 3 rounds" (p02/01). */
  handoffs: { today: number; limit: number; pair: { a: string; b: string; rounds: number; limit: number } | null };
  /** Who gave the task to the squad; the leader's last reply goes to them for review. */
  reviewer: { id: string; name: string; avatar: string | null } | null;
};

export function squadOfTask(workspaceId: string, viewerId: string, issueId: string): SquadOfTask | null {
  const row = sqlite().prepare(
    `SELECT i.squad_id, i.project_id FROM issues i
     JOIN projects p ON p.id = i.project_id AND p.deleted_at IS NULL
     JOIN workspaces w ON w.id = i.workspace_id AND w.deleted_at IS NULL
     JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = ?
     WHERE i.workspace_id = ? AND i.id = ? AND i.deleted_at IS NULL
       AND (w.members_see_all_tasks = 1 OR w.created_by = ? OR m.role = 'admin'
            OR p.created_by = ? OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ?))`
  ).get(viewerId, workspaceId, issueId, viewerId, viewerId, viewerId) as { squad_id: string | null; project_id: string } | undefined;
  if (!row?.squad_id) return null;
  const squad = getSquad(workspaceId, row.squad_id);
  const { state } = taskState(issueId, squad);
  let limit: SquadOfTask["limit"] = null;
  if (state.kind === "back") {
    const event = sqlite().prepare("SELECT data FROM events WHERE issue_id = ? AND type = 'squad_handoff_limit' ORDER BY created_at DESC LIMIT 1").get(issueId) as { data: string };
    limit = { detail: String(parse(event.data).detail ?? ""), youManage: squad.leader.managerId === viewerId, managerName: squad.leader.managerName };
  }
  // The two members most recently handed work, and the rounds between them.
  const recent = sqlite().prepare("SELECT to_agent_id AS id FROM squad_handoffs WHERE issue_id = ? AND to_agent_id <> ? ORDER BY created_at DESC, rowid DESC")
    .all(issueId, squad.leader.agentId) as { id: string }[];
  const ids = [...new Set(recent.map((item) => item.id))].slice(0, 2);
  const nameOf = (agentId: string) => squad.members.find((member) => member.agentId === agentId)?.name ?? "";
  const pair = ids.length === 2
    ? { a: nameOf(ids[1]), b: nameOf(ids[0]), rounds: roundsBetween(issueId, ids[0], ids[1]), limit: ROUNDS_LIMIT }
    : null;
  const assigner = sqlite().prepare(`SELECT u.id, u.display_name AS name, u.avatar FROM events e JOIN users u ON u.id = e.actor_id
    WHERE e.issue_id = ? AND e.type = 'squad_assigned' ORDER BY e.created_at DESC LIMIT 1`).get(issueId) as { id: string; name: string; avatar: string | null } | undefined;
  return {
    id: squad.id, name: squad.name, leaderName: squad.leader.name, limit,
    handoffs: { today: handoffsToday(squad.id), limit: DAILY_LIMIT, pair },
    reviewer: assigner ? { id: assigner.id, name: assigner.id === viewerId ? "You" : assigner.name, avatar: assigner.avatar } : null,
  };
}
