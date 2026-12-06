import { getDb } from "@/db/client";
import { normalizeUsername } from "@/lib/mentions";

/**
 * Who an @ in a comment reaches besides people (design-final p02/02): a shared agent starts a
 * run, a squad wakes its leader, a teammate's personal agent only notifies its person.
 * The @ menu writes agents and squads by name ("@Builder", "@[Core Squad]", "@[Sam’s agent]"), so
 * the timeline reads like the design; the older handle "@agent.<id>" still works.
 */
export type MentionTargets = {
  sharedAgents: { agentId: string; userId: string; name: string }[];
  squads: { id: string; name: string; leaderAgentId: string }[];
  personalAgents: { agentId: string; ownerId: string; agentName: string }[];
};

type AgentRow = { agent_id: string; user_id: string; name: string; personal: number; created_by: string; owner_name: string | null };

/** The name a teammate's personal agent goes by in @: "Sam’s agent" (first name). */
export function personalAgentMentionName(ownerName: string | null): string {
  return `${(ownerName ?? "Member").split(" ")[0]}’s agent`;
}

export function mentionTargets(workspaceId: string, names: string[]): MentionTargets {
  const empty: MentionTargets = { sharedAgents: [], squads: [], personalAgents: [] };
  if (!names.length) return empty;
  const wanted = new Set(names.map(normalizeUsername));
  const db = getDb().$client;
  const agents = db.prepare(`SELECT a.id AS agent_id, a.user_id, a.name, a.personal, a.created_by, ou.display_name AS owner_name
    FROM workspace_agents a LEFT JOIN users ou ON ou.id = a.created_by
    WHERE a.workspace_id = ? AND a.enabled = 1`).all(workspaceId) as AgentRow[];
  const byHandle = (row: AgentRow) => wanted.has(`agent.${row.agent_id}`.toLowerCase());
  for (const row of agents) {
    if (row.personal) {
      const name = personalAgentMentionName(row.owner_name);
      if (byHandle(row) || wanted.has(normalizeUsername(name)) || wanted.has(normalizeUsername(name.replace("’", "'"))))
        empty.personalAgents.push({ agentId: row.agent_id, ownerId: row.created_by, agentName: row.name });
    } else if (byHandle(row) || wanted.has(normalizeUsername(row.name))) {
      empty.sharedAgents.push({ agentId: row.agent_id, userId: row.user_id, name: row.name });
    }
  }
  const squads = db.prepare("SELECT id, name, leader_agent_id FROM squads WHERE workspace_id = ?").all(workspaceId) as { id: string; name: string; leader_agent_id: string }[];
  for (const squad of squads) {
    if (wanted.has(normalizeUsername(squad.name))) empty.squads.push({ id: squad.id, name: squad.name, leaderAgentId: squad.leader_agent_id });
  }
  return empty;
}
