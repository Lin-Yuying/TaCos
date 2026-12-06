import { getDb } from "@/db/client";

/** A member counts as online when their window polled within this many milliseconds. */
export const ONLINE_WINDOW_MS = 90_000;

export type OnlineMember = { id: string; displayName: string; avatar: string | null };

export function markSeen(workspaceId: string, userId: string, now = new Date()) {
  getDb().$client.prepare(`INSERT INTO member_presence(workspace_id,user_id,seen_at) VALUES(?,?,?)
    ON CONFLICT(workspace_id,user_id) DO UPDATE SET seen_at=excluded.seen_at`).run(workspaceId, userId, now.toISOString());
}

/** People (not agents) of the workspace seen within the online window, most recent first, then by join order. */
export function onlineMembers(workspaceId: string, now = new Date()): OnlineMember[] {
  const since = new Date(now.getTime() - ONLINE_WINDOW_MS).toISOString();
  return getDb().$client.prepare(`SELECT u.id AS id, u.display_name AS displayName, u.avatar AS avatar
    FROM member_presence p
    JOIN workspace_members m ON m.workspace_id = p.workspace_id AND m.user_id = p.user_id
    JOIN users u ON u.id = p.user_id AND u.kind = 'person'
    WHERE p.workspace_id = ? AND p.seen_at >= ? ORDER BY p.seen_at DESC, m.created_at`).all(workspaceId, since) as OnlineMember[];
}
