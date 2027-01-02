import { getDb } from "@/db/client";
import { ONLINE_WINDOW_MS } from "@/lib/org/presence";
import { workspaceRole, type WorkspaceRole } from "@/lib/org/roles";
import { isServerMode } from "@/lib/server-mode";

/**
 * Team › All: the people of the workspace and its shared agents in one table.
 * Personal agents are not listed; each one works only for its member.
 */
export type TeamPerson = {
  id: string;
  displayName: string;
  avatar: string | null;
  email: string | null;
  role: WorkspaceRole;
  online: boolean;
  /** When their window last polled; null when never seen. */
  lastSeenAt: string | null;
};

/** Where a shared agent runs, as the Status column says it. */
export type AgentRunPlace = "server" | "runner-online" | "runner-offline" | "this-computer" | "paused";

export type TeamAgent = {
  id: string;
  name: string;
  description: string;
  managerId: string | null;
  managerName: string | null;
  managerAvatar: string | null;
  place: AgentRunPlace;
  /** Its latest run on any task. */
  lastRunAt: string | null;
  source: "harness" | "api";
  engine: string;
  /** False when the host temporarily paused accepting new runs. */
  enabled: boolean;
  /** Skills mounted on it, on or off ("3 skills", p23/01). */
  skills: number;
  /** Enabled skills mounted on this shared agent for inline chip display. */
  skillItems: { id: string; name: string; slug: string }[];
  /** Runs going now ("Running 1"). */
  running: number;
  /** The manager's computer as their runner reported it: "Mac", "PC"; null when unknown. */
  device: string | null;
};

export type TeamOverview = { people: TeamPerson[]; agents: TeamAgent[]; /** Skills in the workspace library. */ skills: number };

/** A desktop runner counts as online while it polled in the last 70 s (src/lib/runner/hub.ts). */
const RUNNER_ONLINE_MS = 70_000;

const DEVICE: Record<string, string> = { darwin: "Mac", win32: "PC", linux: "Linux computer" };

/** "Mac" from the platform a runner sent with its capabilities. */
export function deviceOf(capabilities: string | null): string | null {
  if (!capabilities) return null;
  try {
    const platform = (JSON.parse(capabilities) as { platform?: string }).platform;
    return platform ? DEVICE[platform] ?? "computer" : null;
  } catch {
    return null;
  }
}

export function teamOverview(workspaceId: string, now = new Date(), viewerId?: string): TeamOverview {
  const db = getDb().$client;
  const createdBy = (db.prepare("SELECT created_by FROM workspaces WHERE id = ?").get(workspaceId) as { created_by: string | null } | undefined)?.created_by ?? null;
  let viewerIsAdmin = !viewerId;
  if (viewerId) {
    const member = db.prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?").get(workspaceId, viewerId) as { role: string } | undefined;
    viewerIsAdmin = member?.role === "admin" || createdBy === viewerId;
  }
  const onlineSince = now.getTime() - ONLINE_WINDOW_MS;
  const people = (db.prepare(`SELECT u.id, u.display_name, u.avatar, u.email, m.role, p.seen_at
    FROM workspace_members m JOIN users u ON u.id = m.user_id AND u.kind = 'person'
    LEFT JOIN member_presence p ON p.workspace_id = m.workspace_id AND p.user_id = m.user_id
    WHERE m.workspace_id = ? ORDER BY m.created_at, m.rowid`).all(workspaceId) as {
    id: string; display_name: string; avatar: string | null; email: string | null; role: string; seen_at: string | null;
  }[]).map((row): TeamPerson => ({
    id: row.id,
    displayName: row.display_name,
    avatar: row.avatar,
    email: viewerIsAdmin || row.id === viewerId ? row.email : null,
    role: workspaceRole(row.id, row.role, createdBy),
    online: Boolean(row.seen_at && new Date(row.seen_at).getTime() >= onlineSince),
    lastSeenAt: row.seen_at,
  }));
  const server = isServerMode();
  const runnerSince = now.getTime() - RUNNER_ONLINE_MS;
  const agentSkillRows = db
    .prepare(
      `SELECT m.agent_id, s.id, s.name, s.slug
       FROM agent_skills m
       JOIN skills s ON s.id = m.skill_id
       JOIN workspace_agents a ON a.id = m.agent_id
       WHERE a.workspace_id = ? AND a.personal = 0 AND m.enabled = 1
       ORDER BY m.created_at, m.rowid`
    )
    .all(workspaceId) as { agent_id: string; id: string; name: string; slug: string }[];
  const skillsByAgent = new Map<string, { id: string; name: string; slug: string }[]>();
  for (const row of agentSkillRows) {
    const list = skillsByAgent.get(row.agent_id) ?? [];
    list.push({ id: row.id, name: row.name, slug: row.slug });
    skillsByAgent.set(row.agent_id, list);
  }
  const agents = (db.prepare(`SELECT a.id, a.name, a.description, a.source, a.enabled, a.manager_id, u.display_name AS manager_name, u.avatar AS manager_avatar,
      r.last_seen_at AS runner_seen, r.capabilities AS runner_caps, a.engine,
      (SELECT max(created_at) FROM agent_runs WHERE agent_id = a.id) AS last_run,
      (SELECT count(*) FROM agent_runs WHERE agent_id = a.id AND status = 'running') AS running,
      (SELECT count(*) FROM agent_skills WHERE agent_id = a.id) AS skills
    FROM workspace_agents a
    LEFT JOIN users u ON u.id = a.manager_id
    LEFT JOIN runner_status r ON r.user_id = a.manager_id
    WHERE a.workspace_id = ? AND a.personal = 0 ORDER BY a.created_at, a.rowid`).all(workspaceId) as {
    id: string; name: string; description: string; source: string; enabled: number; manager_id: string | null; manager_name: string | null;
    manager_avatar: string | null; runner_seen: string | null; runner_caps: string | null; engine: string; last_run: string | null;
    running: number; skills: number;
  }[]).map((row): TeamAgent => {
    let place: AgentRunPlace;
    if (!row.manager_id || !row.enabled) place = "paused";
    else if (row.source === "api") place = "server";
    else if (!server) place = "this-computer";
    else place = row.runner_seen && new Date(row.runner_seen).getTime() >= runnerSince ? "runner-online" : "runner-offline";
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      managerId: row.manager_id,
      managerName: row.manager_name,
      managerAvatar: row.manager_avatar,
      place,
      lastRunAt: row.last_run,
      source: row.source === "api" ? "api" : "harness",
      engine: row.engine,
      enabled: Boolean(row.enabled),
      skills: row.skills,
      skillItems: skillsByAgent.get(row.id) ?? [],
      running: row.running,
      device: deviceOf(row.runner_caps),
    };
  });
  const skills = (db.prepare("SELECT count(*) AS n FROM skills WHERE workspace_id = ?").get(workspaceId) as { n: number }).n;
  return { people, agents, skills };
}

export function sharedAgentNames(workspaceId: string): { id: string; name: string }[] {
  return getDb().$client.prepare("SELECT id, name FROM workspace_agents WHERE workspace_id = ? AND personal = 0 ORDER BY created_at, rowid")
    .all(workspaceId) as { id: string; name: string }[];
}

/** A teammate's page, side column (design-final p14/02). */
export type PersonProfile = {
  joinedAt: string | null;
  online: boolean;
  /** Shared agents this person manages. */
  manages: { id: string; name: string }[];
  /** Tasks assigned to them in the active cycle; null when no cycle is active. */
  cycleTasks: number | null;
};

export function personProfile(workspaceId: string, personId: string, now = new Date(), viewerId?: string): PersonProfile {
  const db = getDb().$client;
  const member = db.prepare(`SELECT m.created_at, p.seen_at FROM workspace_members m
    LEFT JOIN member_presence p ON p.workspace_id = m.workspace_id AND p.user_id = m.user_id
    WHERE m.workspace_id = ? AND m.user_id = ?`).get(workspaceId, personId) as { created_at: string; seen_at: string | null } | undefined;
  const manages = db.prepare("SELECT id, name FROM workspace_agents WHERE workspace_id = ? AND personal = 0 AND manager_id = ? ORDER BY created_at, rowid")
    .all(workspaceId, personId) as { id: string; name: string }[];
  const cycle = db.prepare("SELECT id FROM cycles WHERE workspace_id = ? AND status = 'active' ORDER BY starts_at DESC LIMIT 1").get(workspaceId) as { id: string } | undefined;
  let restrictProjects = false;
  if (viewerId) {
    const ws = db.prepare("SELECT created_by, members_see_all_tasks FROM workspaces WHERE id = ?").get(workspaceId) as { created_by: string | null; members_see_all_tasks: number } | undefined;
    const viewer = db.prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?").get(workspaceId, viewerId) as { role: string } | undefined;
    if (ws && ws.members_see_all_tasks === 0 && ws.created_by !== viewerId && viewer?.role !== "admin") {
      restrictProjects = true;
    }
  }
  const cycleTasks = cycle
    ? (restrictProjects
        ? (db.prepare(`SELECT count(*) AS n FROM issues i JOIN projects p ON p.id = i.project_id
            WHERE i.cycle_id = ? AND i.deleted_at IS NULL AND p.deleted_at IS NULL
              AND i.status <> 'canceled' AND i.review_status <> 'rejected'
              AND EXISTS (SELECT 1 FROM issue_assignees a WHERE a.issue_id = i.id AND a.user_id = ?)
              AND (p.created_by = ? OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = i.project_id AND pm.user_id = ?))`).get(cycle.id, personId, viewerId, viewerId) as { n: number }).n
        : (db.prepare(`SELECT count(*) AS n FROM issues i JOIN projects p ON p.id = i.project_id
            WHERE i.cycle_id = ? AND i.deleted_at IS NULL AND p.deleted_at IS NULL
              AND i.status <> 'canceled' AND i.review_status <> 'rejected'
              AND EXISTS (SELECT 1 FROM issue_assignees a WHERE a.issue_id = i.id AND a.user_id = ?)`).get(cycle.id, personId) as { n: number }).n)
    : null;
  return {
    joinedAt: member?.created_at ?? null,
    online: Boolean(member?.seen_at && new Date(member.seen_at).getTime() >= now.getTime() - ONLINE_WINDOW_MS),
    manages,
    cycleTasks,
  };
}
