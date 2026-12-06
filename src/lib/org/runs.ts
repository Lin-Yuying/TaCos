import { getDb } from "@/db/client";

/**
 * Assigning is delegating (plan decision 4, item 18; design-final p02/01–03, p05).
 * An agent is an assignee like a person: its users row goes in issue_assignees. Adding one starts
 * a run; removing one cancels its open run. A shared agent anyone may assign; a personal agent
 * only its own member (decision 13). @-mentioning a shared agent in a comment also starts a run;
 * @-mentioning a teammate's personal agent only notifies that teammate.
 */
export type AgentMember = {
  userId: string;
  agentId: string;
  name: string;
  personal: boolean;
  /** The member a personal agent works for. */
  personalOf: string | null;
  /** A shared agent without a manager: runs wait until one is picked. */
  paused: boolean;
  avatar: string | null;
};

const sqlite = () => getDb().$client;

export function agentMembers(workspaceId: string): Map<string, AgentMember> {
  const rows = sqlite().prepare(`SELECT a.user_id, a.id, a.name, a.personal, a.created_by, a.manager_id, u.avatar FROM workspace_agents a
    JOIN workspace_members m ON m.workspace_id = a.workspace_id AND m.user_id = a.user_id
    JOIN users u ON u.id = a.user_id
    WHERE a.workspace_id = ? AND a.user_id IS NOT NULL`).all(workspaceId) as {
    user_id: string; id: string; name: string; personal: number; created_by: string; manager_id: string | null; avatar: string | null;
  }[];
  return new Map(rows.map((row) => [row.user_id, {
    userId: row.user_id,
    agentId: row.id,
    name: row.name,
    personal: Boolean(row.personal),
    personalOf: row.personal ? row.created_by : null,
    paused: !row.personal && !row.manager_id,
    avatar: row.avatar,
  }]));
}

/** After the assignee list changed: start a run for each agent added, cancel the open run of each removed. */
export async function syncAgentRuns(input: {
  workspaceId: string;
  issueId: string;
  actorUserId: string | undefined;
  added: string[];
  removed: string[];
}) {
  const agents = agentMembers(input.workspaceId);
  const added = input.added.map((id) => agents.get(id)).filter((agent): agent is AgentMember => !!agent);
  const removed = input.removed.map((id) => agents.get(id)).filter((agent): agent is AgentMember => !!agent);
  if (!added.length && !removed.length) return;
  const { startAssignedRun, cancelAgentRun } = await import("@/lib/agent-delegation");
  for (const agent of removed) await cancelAgentRun(input.workspaceId, input.issueId, agent.agentId);
  // A run needs a person whose computer or model API carries it: the one assigning, or for a
  // personal agent its member.
  for (const agent of added) {
    const requester = agent.personalOf ?? input.actorUserId;
    if (!requester) continue;
    await startAssignedRun({ workspaceId: input.workspaceId, issueId: input.issueId, userId: requester, agentId: agent.agentId });
  }
}

/**
 * A comment @-mentioned these usernames: each shared agent among them without an open run on the
 * task starts one, without joining the assignees. One run per agent at a time, so a second @ while
 * it works adds nothing. A personal agent's @ only notifies its member (issues.ts notifyMentions).
 */
export async function runMentionedAgents(input: { workspaceId: string; issueId: string; actorUserId: string | null; usernames: string[] }) {
  if (!input.actorUserId) return;
  const { mentionTargets } = await import("@/lib/org/mention-targets");
  const targets = mentionTargets(input.workspaceId, input.usernames);
  const members = agentMembers(input.workspaceId);
  const shared = targets.sharedAgents.map((agent) => members.get(agent.userId)).filter((agent): agent is AgentMember => !!agent && !agent.personal);
  const { startAssignedRun, hasOpenRun } = await import("@/lib/agent-delegation");
  for (const agent of shared) {
    if (await hasOpenRun(input.issueId, agent.agentId)) continue;
    await startAssignedRun({ workspaceId: input.workspaceId, issueId: input.issueId, userId: input.actorUserId, agentId: agent.agentId, assign: false });
  }
  // @ a squad: its leader wakes to route the comment (design-final p02/02 "wakes the leader").
  for (const squad of targets.squads) {
    if (shared.some((agent) => agent.agentId === squad.leaderAgentId)) continue;
    if (await hasOpenRun(input.issueId, squad.leaderAgentId)) continue;
    await startAssignedRun({ workspaceId: input.workspaceId, issueId: input.issueId, userId: input.actorUserId, agentId: squad.leaderAgentId, assign: false,
      note: `You were mentioned as the leader of ${squad.name}. Read the latest comment and hand the work to the right member.` });
  }
}
