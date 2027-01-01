import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "tacos-project-directory-"));
async function main() {
  process.env.TACOS_DATA_DIR = dir;
  process.env.TACOS_SEED_DEMO = "1";
  const { getDb } = await import("../src/db/client");
  const { projects, users, issues, pages } = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const { countVisibleTasksByProject, createIssue, createProject, getProject, listProjects, setMembersSeeAllTasks, setProjectCollaborator, updateProject } = await import("../src/lib/issues");
  const { countVisibleDocumentsByProject, createPage, setPageShared } = await import("../src/lib/pages");
  const { duplicateProjectSetup, listProjectDirectoryDates, patchProjectOverview, publishProjectOverviewUpdate, readOverviewCoverImage, readProjectOverviewDetails, saveOverviewCover } = await import("../src/lib/project-overview-store");
  const db = getDb();
  try {
    const { workspaceId } = db.select().from(projects).where(eq(projects.name, "Core")).get()!;
    const owner = db.select().from(users).where(eq(users.username, "alex")).get()!;
    const member = db.select().from(users).where(eq(users.username, "sam")).get()!;
    const project = await createProject({ workspaceId, name: "Directory fixture", createdBy: owner.id });
    const actor = { kind: "user" as const, userId: owner.id, displayName: owner.displayName };
    const createTask = (title: string) => createIssue(workspaceId, { project: project.id, title }, actor);
    await createTask("A visible task");
    const rejected = await createTask("A rejected task");
    const trashed = await createTask("A deleted task");
    db.update(issues).set({ reviewStatus: "rejected" }).where(eq(issues.id, rejected.issue.id)).run();
    db.update(issues).set({ deletedAt: new Date().toISOString() }).where(eq(issues.id, trashed.issue.id)).run();

    const createDoc = (title: string, shared?: boolean) => createPage(workspaceId, owner.id, { projectId: project.id, title, ...(shared !== undefined ? { shared } : {}) });
    await createDoc("A private document", false);
    const shared = await createDoc("A shared document");
    await setPageShared(workspaceId, shared.id, owner.id, true);
    const deletedDoc = await createDoc("A deleted document");
    db.update(pages).set({ deletedAt: new Date().toISOString() }).where(eq(pages.id, deletedDoc.id)).run();

    const visibleIds = new Set([project.id]);
    const publication = await publishProjectOverviewUpdate(workspaceId, project.id, owner.id, "on_track", "A private Overview update");
    assert.deepEqual((await listProjectDirectoryDates(workspaceId, owner.id, visibleIds)).get(project.id), {
      createdAt: db.select({ value: projects.createdAt }).from(projects).where(eq(projects.id, project.id)).get()!.value,
      updatedAt: publication.createdAt,
    });
    // With membersSeeAllTasks=1, members inherit project overview visibility; turning it off hides overview dates & cover.
    await setMembersSeeAllTasks(workspaceId, false);
    assert.equal((await listProjectDirectoryDates(workspaceId, member.id, visibleIds)).get(project.id)?.updatedAt, null);
    const preset = new FormData();
    preset.set("mode", "preset");
    preset.set("preset", "ocean");
    const image = new FormData();
    image.set("mode", "upload");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zr2sAAAAASUVORK5CYII=", "base64");
    image.set("image", new File([png], "cover.png"));
    assert.equal((await saveOverviewCover(workspaceId, project.id, owner.id, preset))?.preset, "ocean");
    assert.equal((await readProjectOverviewDetails(workspaceId, project.id, owner.id)).cover?.preset, "ocean");
    const uploaded = await saveOverviewCover(workspaceId, project.id, owner.id, image);
    assert.equal(uploaded?.preset, null);
    assert.equal((await readOverviewCoverImage(workspaceId, project.id, owner.id))?.contentType, "image/png");
    assert.equal(await readOverviewCoverImage(workspaceId, project.id, member.id), null);
    const invalid = new FormData();
    invalid.set("mode", "upload");
    invalid.set("image", new File(["not an image"], "cover.png", { type: "image/png" }));
    await assert.rejects(saveOverviewCover(workspaceId, project.id, owner.id, invalid), /has to be an image/);
    assert.equal((await listProjects(workspaceId, member.id)).some((row) => row.id === project.id), false);
    assert.equal((await countVisibleTasksByProject(workspaceId, member.id)).has(project.id), false);
    await setProjectCollaborator(workspaceId, project.id, owner.id, member.id, "view");
    assert.equal((await listProjects(workspaceId, member.id)).some((row) => row.id === project.id), true);
    assert.equal((await countVisibleTasksByProject(workspaceId, member.id)).get(project.id), 1);
    assert.equal((await countVisibleTasksByProject(workspaceId, owner.id)).get(project.id), 1);
    assert.equal((await countVisibleDocumentsByProject(workspaceId, member.id)).get(project.id), 1);
    assert.equal((await countVisibleDocumentsByProject(workspaceId, owner.id)).get(project.id), 2);
    assert.equal((await listProjectDirectoryDates(workspaceId, member.id, visibleIds)).get(project.id)?.updatedAt, publication.createdAt);
    assert.equal((await readOverviewCoverImage(workspaceId, project.id, member.id))?.contentType, "image/png");
    await assert.rejects(saveOverviewCover(workspaceId, project.id, member.id, preset), { status: 403 });
    await updateProject(workspaceId, project.id, { doc: "# Template overview", icon: "🐟" }, owner.id);
    await patchProjectOverview(workspaceId, project.id, owner.id, "status", "planned");
    await assert.rejects(duplicateProjectSetup(workspaceId, project.id, member.id), { status: 403 });
    const copy = await duplicateProjectSetup(workspaceId, project.id, owner.id);
    assert.equal(copy.name, "Directory fixture (copy)");
    assert.notEqual(copy.key, project.key);
    assert.equal(copy.icon, "🐟");
    assert.equal((await getProject(workspaceId, copy.id, owner.id))?.doc, "# Template overview");
    const copyDetails = await readProjectOverviewDetails(workspaceId, copy.id, owner.id);
    assert.equal(copyDetails.properties.status, "planned");
    assert.equal(copyDetails.latest, null);
    assert.equal((await readOverviewCoverImage(workspaceId, copy.id, owner.id))?.contentType, "image/png");
    assert.equal((await countVisibleTasksByProject(workspaceId, owner.id)).has(copy.id), false);
    assert.equal((await countVisibleDocumentsByProject(workspaceId, owner.id)).has(copy.id), false);
    assert.equal(await getProject(workspaceId, copy.id, member.id), null);
    const remove = new FormData();
    remove.set("mode", "remove");
    await saveOverviewCover(workspaceId, project.id, owner.id, remove);
    assert.equal((await readProjectOverviewDetails(workspaceId, project.id, owner.id)).cover, null);
    console.log("Project directory and cover: dates, visibility, preset, image upload, reader permissions, and removal passed.");
  } finally {
    db.$client.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => rmSync(dir, { force: true, recursive: true }));
