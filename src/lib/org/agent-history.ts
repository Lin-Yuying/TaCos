import { getDb } from "@/db/client";

/**
 * A shared agent's Activity (design-final-20261204 p23/10): changes to its setup. Each row is
 * one change by one person; `data` carries what the row says ("Was: Every write asks").
 */
export type AgentHistoryKind =
  | "created"
  | "renamed"
  | "purpose"
  | "harness"
  | "model"
  | "approval"
  | "instructions"
  | "manager"
  | "skill_mounted"
  | "skill_unmounted"
  | "skill_on"
  | "skill_off";

export type AgentHistoryEntry = {
  id: string;
  kind: AgentHistoryKind;
  actor: { id: string; displayName: string; avatar: string | null } | null;
  data: Record<string, string>;
  createdAt: string;
};

const sqlite = () => getDb().$client;

export function recordAgentHistory(agentId: string, actorId: string | null, kind: AgentHistoryKind, data: Record<string, string> = {}): void {
  sqlite().prepare("INSERT INTO agent_history (id, agent_id, actor_id, kind, data, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(crypto.randomUUID(), agentId, actorId, kind, JSON.stringify(data), new Date().toISOString());
}

export function agentHistory(agentId: string, limit = 100): AgentHistoryEntry[] {
  const rows = sqlite().prepare(`SELECT h.id, h.kind, h.data, h.created_at, h.actor_id, u.display_name, u.avatar FROM agent_history h
    LEFT JOIN users u ON u.id = h.actor_id WHERE h.agent_id = ? ORDER BY h.created_at DESC, h.rowid DESC LIMIT ?`).all(agentId, limit) as {
    id: string; kind: AgentHistoryKind; data: string; created_at: string; actor_id: string | null; display_name: string | null; avatar: string | null;
  }[];
  return rows.map((row) => {
    let data: Record<string, string> = {};
    try {
      data = JSON.parse(row.data) as Record<string, string>;
    } catch {
      // An unreadable row still shows who changed what kind of thing.
    }
    return {
      id: row.id,
      kind: row.kind,
      actor: row.actor_id && row.display_name !== null ? { id: row.actor_id, displayName: row.display_name, avatar: row.avatar } : null,
      data,
      createdAt: row.created_at,
    };
  });
}

/** "Added: never touch the database migrations": the sentences the new text has and the old lacks. */
export function instructionsChange(before: string, after: string): string {
  const sentences = (text: string) => text.split(/(?<=[.!?。])\s+|\n+/).map((part) => part.trim()).filter(Boolean);
  const old = new Set(sentences(before).map((part) => part.toLowerCase()));
  const added = sentences(after).filter((part) => !old.has(part.toLowerCase()));
  if (!before.trim()) return after.trim() ? "Added instructions" : "";
  if (!after.trim()) return "Removed the instructions";
  if (added.length === 1) {
    const text = added[0].replace(/[.!?。]$/, "");
    return `Added: ${text.charAt(0).toLowerCase()}${text.slice(1)}`.slice(0, 160);
  }
  return "";
}
