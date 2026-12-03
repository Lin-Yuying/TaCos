import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "tacos-project-copy-import-"));
async function main() {
  process.env.TACOS_DATA_DIR = dir;
  process.env.TACOS_SEED_DEMO = "1";
  const { getDb } = await import("../src/db/client");
  const { projects, users } = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const { createPage, duplicatePage, getPage, setPageShared } = await import("../src/lib/pages");
  const { importProjectMarkdown, listProjectResources } = await import("../src/lib/resources");
  const { setProjectCollaborator } = await import("../src/lib/issues");
  const db = getDb();
  try {
    const project = db.select().from(projects).where(eq(projects.name, "Core")).get()!;
    const owner = db.select().from(users).where(eq(users.username, "alex")).get()!;
    const other = db.select().from(users).where(eq(users.username, "sam")).get()!;
    const ws = project.workspaceId;
    const source = await createPage(ws, owner.id, { projectId: project.id, title: "Research notes", doc: "# Saved body", icon: "🐙" });
    await assert.rejects(duplicatePage(ws, source.id, other.id), { status: 404 });
    await setPageShared(ws, source.id, owner.id, true);
    const copy = await duplicatePage(ws, source.id, owner.id);
    assert.equal(copy.title, "Research notes (copy)");
    assert.equal(copy.doc, source.doc);
    assert.equal(copy.icon, "🐙");
    assert.equal(copy.projectId, source.projectId);
    assert.equal(copy.shared, false);
    assert.equal(await getPage(ws, copy.id, other.id), null);
    assert.equal((await getPage(ws, source.id, owner.id))?.shared, true);
    const again = await duplicatePage(ws, source.id, owner.id);
    assert.equal(again.title, "Research notes (copy 2)");
    await setProjectCollaborator(ws, project.id, owner.id, other.id, "view");
    await assert.rejects(importProjectMarkdown(ws, project.id, other.id, { title: "Protected import", doc: "text" }), { status: 403 });
    const imported = await importProjectMarkdown(ws, project.id, owner.id, { title: "Imported notes", doc: "Read from file." });
    assert.equal(imported.page.shared, false);
    assert.equal(imported.page.projectId, project.id);
    assert.equal(imported.page.doc, "Read from file.");
    assert.equal(imported.resource?.pageId, imported.page.id);
    assert.ok((await listProjectResources(ws, project.id, owner.id)).some((resource) => resource.pageId === imported.page.id));
    assert.equal((await listProjectResources(ws, project.id, other.id)).some((resource) => resource.pageId === imported.page.id), false);
    console.log("A private, independent project copy preserves saved content and icon. Import requires edit permission and attaches a private project document.");
  } finally { db.$client.close(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => rmSync(dir, { force: true, recursive: true }));
