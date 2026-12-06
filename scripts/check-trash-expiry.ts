/**
 * Trash keeps tasks, documents and projects for 30 days (design-final p17/01): the days-left
 * count, and the lazy sweep that opening the Trash runs.
 *   npx tsx scripts/check-trash-expiry.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.TACOS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-trash-expiry-"));

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function main() {
  const { trashDaysLeft, trashCutoff } = await import("../src/lib/trash-days");
  const day = 86_400_000;
  const noon = new Date(2026, 11, 4, 12).getTime();
  assert(trashDaysLeft(new Date(noon).toISOString(), noon) === 30, "deleted today: 30 days left");
  assert(trashDaysLeft(new Date(noon - 8 * day).toISOString(), noon) === 22, "deleted 8 days ago: 22 days left");
  assert(trashDaysLeft(new Date(noon - 30 * day).toISOString(), noon) === 0, "deleted 30 days ago: expires today");
  assert(new Date(noon - 30 * day).toISOString() >= trashCutoff(noon), "an item on its last day is kept");
  assert(new Date(noon - 31 * day).toISOString() < trashCutoff(noon), "an item past its last day is swept");

  const { getDb } = await import("../src/db/client");
  const { projects, workspaces } = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const issuesLib = await import("../src/lib/issues");
  const pagesLib = await import("../src/lib/pages");
  const { purgeExpiredTrash } = await import("../src/lib/trash");
  await import("../src/lib/auth");

  const db = getDb();
  const [project] = await db.select().from(projects).limit(1);
  const ws = project.workspaceId;
  const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, ws));
  const owner = workspace.createdBy!;
  const actor = { kind: "user" as const, userId: owner, displayName: "Owner" };

  const keptProject = await issuesLib.createProject({ workspaceId: ws, name: "Kept Trash", createdBy: owner });
  const oldProject = await issuesLib.createProject({ workspaceId: ws, name: "Old Trash", createdBy: owner });
  const keptTask = (await issuesLib.createIssue(ws, { title: "Kept task", project: project.key }, actor)).issue;
  const oldTask = (await issuesLib.createIssue(ws, { title: "Old task", project: project.key }, actor)).issue;
  const keptDoc = await pagesLib.createPage(ws, owner, { title: "Kept doc" });
  const oldDoc = await pagesLib.createPage(ws, owner, { title: "Old doc" });
  const oldChild = await pagesLib.createPage(ws, owner, { title: "Old child", parentId: oldDoc.id });
  for (const title of ["Kept one", "Kept two"]) await issuesLib.createIssue(ws, { title, project: keptProject.key }, actor);
  for (const id of [keptProject.id, oldProject.id]) await issuesLib.trashProject(ws, id, owner);
  const trashed = await issuesLib.listTrashedProjects(ws, owner);
  assert(trashed.find((row) => row.id === keptProject.id)?.issueCount === 2, "a trashed project counts its own tasks");
  for (const id of [keptTask.id, oldTask.id]) await issuesLib.deleteIssue(ws, id, actor);
  for (const id of [keptDoc.id, oldDoc.id]) await pagesLib.deletePage(ws, id, owner);

  const sqlite = db.$client;
  const old = new Date(Date.now() - 31 * day).toISOString();
  const recent = new Date(Date.now() - 29 * day).toISOString();
  sqlite.prepare("UPDATE projects SET deleted_at = ? WHERE id = ?").run(old, oldProject.id);
  sqlite.prepare("UPDATE projects SET deleted_at = ? WHERE id = ?").run(recent, keptProject.id);
  sqlite.prepare("UPDATE issues SET deleted_at = ? WHERE id = ?").run(old, oldTask.id);
  sqlite.prepare("UPDATE issues SET deleted_at = ? WHERE id = ?").run(recent, keptTask.id);
  sqlite.prepare("UPDATE pages SET deleted_at = ? WHERE trash_root = ?").run(old, oldDoc.id);
  sqlite.prepare("UPDATE pages SET deleted_at = ? WHERE trash_root = ?").run(recent, keptDoc.id);

  await purgeExpiredTrash(ws);
  const count = (table: string, id: string) => (sqlite.prepare(`SELECT count(*) AS n FROM ${table} WHERE id = ?`).get(id) as { n: number }).n;
  assert(count("projects", oldProject.id) === 0, "a project past 30 days is gone");
  assert(count("issues", oldTask.id) === 0, "a task past 30 days is gone");
  assert(count("pages", oldDoc.id) === 0 && count("pages", oldChild.id) === 0, "a document past 30 days goes with its subpages");
  assert(count("projects", keptProject.id) === 1 && count("issues", keptTask.id) === 1 && count("pages", keptDoc.id) === 1, "items inside 30 days stay");
  const listed = await issuesLib.listTrashedIssues(ws);
  assert(listed.some((row) => row.id === keptTask.id) && !listed.some((row) => row.id === oldTask.id), "the Trash lists only what is left");
  console.log("check-trash-expiry: ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
