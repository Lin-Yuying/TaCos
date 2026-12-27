import { getDb } from "@/db/client";

/**
 * The agent runs on one task, oldest first, for the task panel's Activity (design-final p02/01,
 * p02/03): who ran, who asked, the agent's manager, and how long it has been going.
 */
export type TaskRun = {
  id: string;
  agentId: string | null;
  agentName: string;
  personal: boolean;
  managerName: string | null;
  managerId: string | null;
  requesterId: string;
  requesterName: string;
  status: string;
  reviewStatus: string | null;
  threadId: string | null;
  createdAt: string;
  finishedAt: string | null;
};

export function taskRuns(issueId: string, viewerId?: string): TaskRun[] {
  const rows = getDb().$client.prepare(`SELECT r.id, r.agent_id, a.name AS agent_name, a.personal, a.manager_id, mu.display_name AS manager_name,
      r.user_id, ru.display_name AS requester_name, r.status, r.review_status, r.thread_id, r.created_at, r.finished_at
    FROM agent_runs r
    LEFT JOIN workspace_agents a ON a.id = r.agent_id
    LEFT JOIN users mu ON mu.id = a.manager_id
    LEFT JOIN users ru ON ru.id = r.user_id
    WHERE r.issue_id = ? ORDER BY r.created_at, r.rowid`).all(issueId) as {
    id: string; agent_id: string | null; agent_name: string | null; personal: number | null; manager_id: string | null; manager_name: string | null;
    user_id: string; requester_name: string | null; status: string; review_status: string | null; thread_id: string | null; created_at: string; finished_at: string | null;
  }[];
  return rows.map((row) => {
    const hidePrivate = Boolean(viewerId && row.personal && row.user_id !== viewerId);
    return {
      id: row.id,
      agentId: hidePrivate ? null : row.agent_id,
      agentName: hidePrivate ? "Personal agent" : (row.agent_name ?? "Agent"),
      personal: Boolean(row.personal),
      managerName: row.manager_name,
      managerId: row.manager_id,
      requesterId: row.user_id,
      requesterName: row.requester_name ?? "",
      status: row.status,
      reviewStatus: row.review_status,
      threadId: hidePrivate ? null : row.thread_id,
      createdAt: row.created_at,
      finishedAt: row.finished_at,
    };
  });
}
