import { getDb } from "@/db/client";
import { trashCutoff } from "./trash-days";

// The sweep is lazy, like deleted workspaces: opening the Trash finally removes tasks,
// documents and projects whose 30 days are up, so no background job runs on the SQLite file.
export async function purgeExpiredTrash(workspaceId: string): Promise<void> {
  const db = getDb().$client;
  const cutoff = trashCutoff();
  const ids = (query: string) => (db.prepare(query).all(workspaceId, cutoff) as { id: string }[]).map((row) => row.id);
  const tasks = ids("SELECT id FROM issues WHERE workspace_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?");
  const docs = ids("SELECT id FROM pages WHERE workspace_id = ? AND deleted_at IS NOT NULL AND deleted_at < ? AND id = trash_root");
  const projects = ids("SELECT id FROM projects WHERE workspace_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?");
  if (!tasks.length && !docs.length && !projects.length) return;
  const { deleteTaskRecords, purgePageRecords, purgeProjectRecords } = await import("./permanent-cleanup");
  if (tasks.length) db.transaction(() => deleteTaskRecords(tasks)).immediate();
  for (const id of docs) await purgePageRecords(workspaceId, id);
  for (const id of projects) await purgeProjectRecords(workspaceId, id);
}
