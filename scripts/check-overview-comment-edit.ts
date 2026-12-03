import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function main() {
  process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-overview-comment-edit-"));
  process.env.TACOS_SEED_DEMO = "1";
  const { getDb } = await import("../src/db/client");
  const { overviewComments, projects, users } = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const { editOverviewComment, TacosError } = await import("../src/lib/issues");
  const db = getDb();
  const project = db.select().from(projects).where(eq(projects.name, "Core")).get()!;
  const owner = db.select().from(users).where(eq(users.username, "alex")).get()!;
  const other = db.select().from(users).where(eq(users.username, "sam")).get()!;
  const createdAt = "2026-11-28T15:23:00.000Z";
  db.insert(overviewComments).values([
    { id: "owner-note", projectId: project.id, authorId: owner.id, body: "Old", quote: "passage", occurrence: 2, createdAt },
    { id: "other-note", projectId: project.id, authorId: other.id, body: "Not yours", quote: "passage", occurrence: 2, createdAt },
  ]).run();
  await assert.rejects(editOverviewComment(project.workspaceId, project.id, owner.id, "other-note", "Changed"),
    (error) => error instanceof TacosError && error.status === 403);
  const edited = await editOverviewComment(project.workspaceId, project.id, owner.id, "owner-note", "  Revised  ");
  assert.equal(edited.find(row => row.id === "owner-note")?.body, "Revised");
  assert.equal(edited.find(row => row.id === "owner-note")?.createdAt, createdAt);
  assert.equal(edited.find(row => row.id === "owner-note")?.occurrence, 2);
  assert.equal(edited.find(row => row.id === "other-note")?.body, "Not yours");
  console.log("check-overview-comment-edit: author-only edits and preserved time/anchor verified");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
