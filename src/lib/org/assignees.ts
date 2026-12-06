import { getDb } from "@/db/client";
import { personalAgentMentionName } from "@/lib/org/mention-targets";

/**
 * Who can be picked as an assignee or @-mentioned (design-final p06/02, p02/02; plan item 16).
 * People and shared agents are workspace members; a shared agent shows its manager. A personal
 * agent is never offered to anyone else as an assignee: the viewer sees only their own, under
 * "Only you see this". In @, a teammate's personal agent is listed but only notifies its person
 * (plan decision 13). Squads join once their tables exist (progress item 20).
 * Every candidate carries `kind`, so callers never mistake an agent for a person.
 */
export type CandidateKind = "person" | "agent" | "squad";
export type Candidate = {
  /** users.id for people and agents (what issue_assignees stores); squads.id for a squad. */
  id: string;
  kind: CandidateKind;
  name: string;
  avatar: string | null;
  /** The grey note on the right: "Managed by Alex Chen", "Leader Triage", "Codex · on your Mac". */
  note: string | null;
  /** workspace_agents.id of an agent. */
  agentId?: string;
  /** A shared agent whose manager left; it starts no runs until a new one is picked. */
  paused?: boolean;
  /** For a personal agent: the person it works for. */
  personalOf?: string;
};
export type AssigneeCandidates = { people: Candidate[]; sharedAgents: Candidate[]; squads: Candidate[]; mine: Candidate | null };
export type MentionCandidates = { sharedAgents: Candidate[]; squads: Candidate[]; people: Candidate[]; personalAgents: Candidate[] };

const sqlite = () => getDb().$client;

type AgentRow = {
  user_id: string; agent_id: string; name: string; avatar: string | null; personal: number; source: string; engine: string;
  manager_id: string | null; manager_name: string | null; created_by: string; owner_name: string | null;
};

function people(workspaceId: string, viewerId: string): Candidate[] {
  const rows = sqlite().prepare(`SELECT u.id, u.display_name AS name, u.avatar FROM workspace_members m
    JOIN users u ON u.id = m.user_id AND u.kind = 'person' WHERE m.workspace_id = ? ORDER BY m.created_at, m.rowid`)
    .all(workspaceId) as { id: string; name: string; avatar: string | null }[];
  // You first, as in the design; then the order people joined (rowid breaks same-moment joins).
  rows.sort((a, b) => Number(b.id === viewerId) - Number(a.id === viewerId));
  return rows.map((row) => ({ id: row.id, kind: "person", name: row.id === viewerId ? "You" : row.name, avatar: row.avatar, note: null }));
}

function agents(workspaceId: string): AgentRow[] {
  return sqlite().prepare(`SELECT a.user_id, a.id AS agent_id, a.name, u.avatar, a.personal, a.source, a.engine, a.manager_id,
      mu.display_name AS manager_name, a.created_by, ou.display_name AS owner_name
    FROM workspace_agents a
    JOIN users u ON u.id = a.user_id AND u.kind = 'agent'
    JOIN workspace_members m ON m.workspace_id = a.workspace_id AND m.user_id = a.user_id
    LEFT JOIN users mu ON mu.id = a.manager_id
    LEFT JOIN users ou ON ou.id = a.created_by
    WHERE a.workspace_id = ? AND a.enabled = 1 ORDER BY a.created_at, a.name`).all(workspaceId) as AgentRow[];
}

function shared(row: AgentRow, viewerId: string): Candidate {
  const note = !row.manager_id ? "Paused · no manager" : row.manager_id === viewerId ? "Managed by you" : `Managed by ${row.manager_name ?? "a member"}`;
  return { id: row.user_id, kind: "agent", agentId: row.agent_id, name: row.name, avatar: row.avatar, note, paused: !row.manager_id };
}

function engineLabel(row: AgentRow): string {
  if (row.source === "api") return "Model API";
  const name = row.engine ? row.engine[0].toUpperCase() + row.engine.slice(1) : "Harness";
  // The desktop app runs the server on the member's own machine (design-final: "on your Mac").
  return `${name} · on your ${process.platform === "darwin" ? "Mac" : "computer"}`;
}

export function assigneeCandidates(workspaceId: string, viewerId: string): AssigneeCandidates {
  const all = agents(workspaceId);
  const own = all.find((row) => row.personal && row.created_by === viewerId);
  return {
    people: people(workspaceId, viewerId),
    sharedAgents: all.filter((row) => !row.personal).map((row) => shared(row, viewerId)),
    squads: squadCandidates(workspaceId),
    mine: own
      ? { id: own.user_id, kind: "agent", agentId: own.agent_id, name: "My agent", avatar: own.avatar, note: engineLabel(own), personalOf: viewerId }
      : null,
  };
}

function squadCandidates(workspaceId: string): Candidate[] {
  const rows = sqlite().prepare(`SELECT s.id, s.name, a.name AS leader FROM squads s JOIN workspace_agents a ON a.id = s.leader_agent_id
    WHERE s.workspace_id = ? ORDER BY s.created_at, s.rowid`).all(workspaceId) as { id: string; name: string; leader: string }[];
  return rows.map((row) => ({ id: row.id, kind: "squad", name: row.name, avatar: null, note: `Leader ${row.leader}` }));
}

export function mentionCandidates(workspaceId: string, viewerId: string): MentionCandidates {
  const all = agents(workspaceId);
  return {
    sharedAgents: all.filter((row) => !row.personal).map((row) => shared(row, viewerId)),
    squads: squadCandidates(workspaceId),
    // You do not @ yourself.
    people: people(workspaceId, viewerId).filter((person) => person.id !== viewerId),
    personalAgents: all
      .filter((row) => row.personal && row.created_by !== viewerId)
      .map((row) => {
        const first = (row.owner_name ?? "Member").split(" ")[0];
        return { id: row.user_id, kind: "agent", agentId: row.agent_id, name: personalAgentMentionName(row.owner_name), avatar: row.avatar,
          note: `Notifies ${first}, no run`, personalOf: row.created_by };
      }),
  };
}
