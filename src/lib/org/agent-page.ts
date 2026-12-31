import { getDb } from "@/db/client";
import { agentSquads } from "@/lib/org/squad-page";
import { listIssues } from "@/lib/issues";
import { runnerViewFor } from "@/lib/runner/hub";
import type { RunnerCapabilities } from "@/lib/runner/protocol";

/**
 * A shared agent's page (design-final-20261204 p23/02, p23/03): its runs, newest first, with
 * the task, how the run ended, how long it took and the tokens it used; and where it runs.
 * Runs on tasks the viewer cannot see are left out.
 */
export type AgentRunRow = {
  id: string;
  issueId: string;
  identifier: string;
  title: string;
  status: string;
  reviewStatus: string | null;
  reviewer: { id: string; displayName: string } | null;
  error: string | null;
  durationMs: number | null;
  tokens: number | null;
  createdAt: string;
};

export type RunnerPlace = {
  /** Whose computer: the agent's manager. */
  userId: string;
  online: boolean;
  /** "Mac", "PC" or "Linux computer"; null when the computer never said. */
  device: string | null;
  /** The harness on that computer, e.g. "Codex 0.166.0". */
  harness: string | null;
};

const DEVICE: Record<string, string> = { darwin: "Mac", win32: "PC", linux: "Linux computer" };

export async function agentRuns(workspaceId: string, viewerId: string, agentId: string, limit = 100): Promise<{ total: number; runs: AgentRunRow[] }> {
  const db = getDb().$client;
  const rows = db.prepare(`SELECT r.id, r.issue_id, r.status, r.review_status, r.reviewed_by, r.error, r.created_at, r.finished_at,
      i.identifier, i.title, u.display_name AS reviewer_name,
      (SELECT sum(input_tokens + output_tokens) FROM agent_usage g WHERE g.run_id = r.id) AS tokens,
      (SELECT sum(duration_ms) FROM agent_usage g WHERE g.run_id = r.id) AS usage_ms
    FROM agent_runs r JOIN issues i ON i.id = r.issue_id AND i.deleted_at IS NULL
    LEFT JOIN users u ON u.id = r.reviewed_by
    WHERE r.agent_id = ? AND r.workspace_id = ? AND r.issue_id IS NOT NULL
    ORDER BY r.created_at DESC, r.rowid DESC`).all(agentId, workspaceId) as {
    id: string; issue_id: string; status: string; review_status: string | null; reviewed_by: string | null; error: string | null;
    created_at: string; finished_at: string | null; identifier: string; title: string; reviewer_name: string | null;
    tokens: number | null; usage_ms: number | null;
  }[];
  if (!rows.length) return { total: 0, runs: [] };
  const visible = new Set((await listIssues(workspaceId, { ids: [...new Set(rows.map((row) => row.issue_id))], viewerId })).map((issue) => issue.id));
  const seen = rows.filter((row) => visible.has(row.issue_id));
  const now = Date.now();
  return {
    total: seen.length,
    runs: seen.slice(0, limit).map((row) => {
      const end = row.finished_at ? new Date(row.finished_at).getTime() : row.status === "running" ? now : null;
      return {
        id: row.id,
        issueId: row.issue_id,
        identifier: row.identifier,
        title: row.title,
        status: row.status,
        reviewStatus: row.review_status,
        reviewer: row.reviewed_by ? { id: row.reviewed_by, displayName: row.reviewer_name ?? "Member" } : null,
        error: row.error,
        durationMs: row.status === "queued" ? null : row.usage_ms ?? (end !== null ? Math.max(0, end - new Date(row.created_at).getTime()) : null),
        tokens: row.tokens,
        createdAt: row.created_at,
      };
    }),
  };
}

/** The computer a manager's harness agent runs on, as their runner last reported it. */
export async function runnerPlace(userId: string, engine: string): Promise<RunnerPlace> {
  const view = await runnerViewFor(userId);
  const capabilities: RunnerCapabilities | null = view.capabilities;
  const harness = capabilities?.harnesses.find((entry) => entry.id === engine);
  return {
    userId,
    online: view.online,
    device: capabilities?.platform ? DEVICE[capabilities.platform] ?? "computer" : null,
    harness: harness?.installed ? `${harness.label}${harness.version ? ` ${harness.version}` : ""}` : null,
  };
}

// --- the page and its dialogs -------------------------------------------------

export { HARNESS_LABEL } from "@/lib/org/harness-labels";

export type SetupPerson = {
  id: string;
  displayName: string;
  avatar: string | null;
  /** Shared agents they manage now, for "Manages Literature Scout". */
  manages: string[];
  /** Their computer, for this agent's harness. */
  place: RunnerPlace;
};

export type AgentSetup = {
  agent: import("@/lib/workspace-agents").AgentView;
  formerManagerId: string | null;
  /** Where its runs go: the manager's computer, or the one that left with the former manager. */
  place: RunnerPlace | null;
  mounts: { id: string; slug: string; name: string; description: string; enabled: boolean }[];
  skills: { id: string; name: string; description: string }[];
  people: SetupPerson[];
  /** Models the manager's computer offers for this harness. */
  models: { slug: string; label: string }[];
  /** Runs waiting for a manager. */
  waiting: number;
  isAdmin: boolean;
  /** The squad it leads or is in (p23/02 side card). */
  squad: { id: string; name: string; leader: boolean } | null;
  /** Harness ids whose CLI is installed and healthy on the target computer. */
  installedHarnesses: string[];
};

function blankAgent(viewerId: string, installedHarnesses: string[]): import("@/lib/workspace-agents").AgentView {
  const defaultHarness = installedHarnesses.includes("codex") ? "codex" : installedHarnesses[0];
  return {
    id: "", name: "", description: "", source: defaultHarness ? "harness" : "api", engine: defaultHarness ?? "api", model: "", effort: "", approval: "ask", instructions: "",
    sandboxReadonlyPaths: [], projectIds: [], enabled: true, personal: false, createdBy: viewerId, createdByName: "", mine: true,
    managerId: viewerId, managerName: null, paused: false, formerManagerName: null, managerLeftAt: null,
    canManage: true, available: true, availabilityHint: null,
  };
}

export async function agentSetup(workspaceId: string, viewerId: string, agentId: string): Promise<AgentSetup | null> {
  const { getAgentView } = await import("@/lib/workspace-agents");
  const { agentSkills, listSkills } = await import("@/lib/org/skills");
  const { listMembers } = await import("@/lib/issues");
  const { isWorkspaceAdmin, workspaceRole } = await import("@/lib/org/roles");
  const { isServerMode } = await import("@/lib/server-mode");
  const { listHarnessDetect } = await import("@/lib/harness/registry");
  const viewerCaps = isServerMode() ? (await runnerViewFor(viewerId)).capabilities : null;
  const viewerInstalled = (isServerMode() ? (viewerCaps?.harnesses ?? []) : listHarnessDetect())
    .filter((d) => d.installed && Boolean(d.version))
    .map((d) => d.id);
  // "" is New agent: defaults to a working local harness or built-in API agent.
  const agent = agentId ? await getAgentView(workspaceId, viewerId, agentId) : blankAgent(viewerId, viewerInstalled);
  if (!agent) return null;
  const db = getDb().$client;
  const extra = db.prepare("SELECT former_manager_id FROM workspace_agents WHERE id = ?").get(agentId) as { former_manager_id: string | null } | undefined;
  const formerManagerId = extra?.former_manager_id ?? null;
  const engine = agent.source === "api" ? "api" : agent.engine;
  const placeOwner = agent.managerId ?? formerManagerId;
  const place = agent.source === "api" || !placeOwner ? null : await runnerPlace(placeOwner, engine);
  const managed = db.prepare("SELECT manager_id, name FROM workspace_agents WHERE workspace_id = ? AND personal = 0 AND manager_id IS NOT NULL ORDER BY created_at, rowid")
    .all(workspaceId) as { manager_id: string; name: string }[];
  // In the order they joined, as the Choose new manager list shows them (p23/09).
  const joined = new Map((db.prepare("SELECT user_id FROM workspace_members WHERE workspace_id = ? ORDER BY created_at, rowid").all(workspaceId) as { user_id: string }[])
    .map((row, index) => [row.user_id, index]));
  const members = (await listMembers(workspaceId)).sort((a, b) => (joined.get(a.id) ?? 1e9) - (joined.get(b.id) ?? 1e9));
  const people: SetupPerson[] = [];
  for (const member of members) {
    people.push({
      id: member.id,
      displayName: member.displayName,
      avatar: member.avatar,
      manages: managed.filter((row) => row.manager_id === member.id).map((row) => row.name),
      place: await runnerPlace(member.id, engine),
    });
  }
  // A paused agent keeps the model it had on its former manager's computer.
  const managerCaps = placeOwner ? (await runnerViewFor(placeOwner)).capabilities : null;
  const models = (managerCaps?.models?.[engine as keyof NonNullable<RunnerCapabilities["models"]>] ?? []).map((model) => ({ slug: model.slug, label: model.label }));
  const ws = db.prepare(`SELECT m.role, w.created_by FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.workspace_id = ? AND m.user_id = ?`)
    .get(workspaceId, viewerId) as { role: string; created_by: string | null } | undefined;
  const waiting = (db.prepare("SELECT count(*) AS n FROM agent_runs WHERE agent_id = ? AND status = 'queued'").get(agentId) as { n: number }).n;
  const installedHarnesses = isServerMode()
    ? (managerCaps?.harnesses ?? viewerCaps?.harnesses ?? []).filter((d) => d.installed && Boolean(d.version)).map((d) => d.id)
    : viewerInstalled;
  return {
    agent,
    formerManagerId,
    place,
    mounts: agentId ? agentSkills(agentId) : [],
    skills: listSkills(workspaceId).map((skill) => ({ id: skill.id, name: skill.name, description: skill.description })),
    people,
    models,
    waiting,
    squad: agentId ? agentSquads(workspaceId).get(agentId) ?? null : null,
    isAdmin: ws ? isWorkspaceAdmin(workspaceRole(viewerId, ws.role, ws.created_by)) : false,
    installedHarnesses,
  };
}
