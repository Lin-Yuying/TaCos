import type Database from "better-sqlite3";
import { getDb } from "@/db/client";
import { isWorkspaceAdmin, workspaceRole } from "@/lib/org/roles";
import { TacosError } from "@/lib/tacos-error";
import { recordAgentHistory } from "@/lib/org/agent-history";

/**
 * Agent managers (design-final p23/03, p23/09, p19/05; plan decision 3 and item 17).
 * Every shared agent has one manager, a person in the workspace. Only the manager or a
 * workspace admin (Owner, Co-admin) changes the agent. When the manager leaves, the agent is
 * paused: manager_id is cleared and who left, and when, is kept for the banner. It starts no
 * runs until the Owner or a Co-admin picks a new manager. A personal agent's manager is its
 * member and never changes.
 */
const sqlite = () => getDb().$client;

type AgentRow = { id: string; workspace_id: string; personal: number; manager_id: string | null; created_by: string };

function agentRow(workspaceId: string, agentId: string): AgentRow | undefined {
  return sqlite().prepare("SELECT id, workspace_id, personal, manager_id, created_by FROM workspace_agents WHERE workspace_id = ? AND id = ?")
    .get(workspaceId, agentId) as AgentRow | undefined;
}

function roleIn(workspaceId: string, userId: string) {
  const row = sqlite().prepare(`SELECT m.role AS role, w.created_by AS ownerId FROM workspace_members m
    JOIN workspaces w ON w.id = m.workspace_id JOIN users u ON u.id = m.user_id AND u.kind = 'person'
    WHERE m.workspace_id = ? AND m.user_id = ?`).get(workspaceId, userId) as { role: string; ownerId: string | null } | undefined;
  return row ? workspaceRole(userId, row.role, row.ownerId) : null;
}

/** Manager of the agent, or a workspace admin for a shared one. A personal agent: only its member. */
export function canManageAgent(workspaceId: string, userId: string, agentId: string): boolean {
  const agent = agentRow(workspaceId, agentId);
  if (!agent) return false;
  if (agent.personal) return agent.created_by === userId;
  if (agent.manager_id === userId) return true;
  const role = roleIn(workspaceId, userId);
  return !!role && isWorkspaceAdmin(role);
}

export function assertCanManageAgent(workspaceId: string, userId: string, agentId: string) {
  if (!agentRow(workspaceId, agentId)) throw new TacosError("Agent not found", 404);
  if (!canManageAgent(workspaceId, userId, agentId)) {
    throw new TacosError("Only its manager or a workspace admin can change this agent", 403);
  }
}

/**
 * A member left (workspaceId) or their account was deleted (null = every workspace): pause each
 * shared agent they managed. Runs on the caller's connection so it joins their transaction.
 */
export function pauseAgentsManagedBy(db: Database.Database, userId: string, workspaceId: string | null) {
  const name = (db.prepare("SELECT display_name AS name FROM users WHERE id = ?").get(userId) as { name: string } | undefined)?.name ?? "Their manager";
  const now = new Date().toISOString();
  db.prepare(`UPDATE workspace_agents SET manager_id = NULL, former_manager_id = ?, former_manager_name = ?, manager_left_at = ?, updated_at = ?
    WHERE personal = 0 AND manager_id = ? ${workspaceId ? "AND workspace_id = ?" : ""}`)
    .run(...[userId, name, now, now, userId, ...(workspaceId ? [workspaceId] : [])]);
}

/** Owner or Co-admin picks a person in the workspace to host a shared agent.
 *  Non-admins cannot reassign a shared agent onto another member's computer, and
 *  changing the host always clears sandboxReadonlyPaths so host paths never transfer. */
export function setAgentManager(workspaceId: string, actorId: string, agentId: string, managerId: string) {
  const agent = agentRow(workspaceId, agentId);
  if (!agent) throw new TacosError("Agent not found", 404);
  if (agent.personal) throw new TacosError("A personal agent always belongs to its member", 400);
  const actor = roleIn(workspaceId, actorId);
  if (!actor) throw new TacosError("Agent not found", 404);
  if (!isWorkspaceAdmin(actor)) {
    throw new TacosError("Only the workspace owner or a co-admin can pick a new manager", 403);
  }
  if (!roleIn(workspaceId, managerId)) throw new TacosError("Only people in this workspace can manage an agent", 400);
  if (agent.manager_id === managerId) return;
  sqlite().prepare(`UPDATE workspace_agents SET manager_id = ?, former_manager_id = NULL, former_manager_name = NULL,
    manager_left_at = NULL, sandbox_readonly_paths = '[]', updated_at = ? WHERE id = ?`).run(managerId, new Date().toISOString(), agentId);
  recordAgentHistory(agentId, actorId, "manager", { to: managerId });
}
