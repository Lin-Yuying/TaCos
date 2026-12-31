import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "tacos-overview-details-"));
async function main() {
  process.env.TACOS_DATA_DIR = dir;
  process.env.TACOS_SEED_DEMO = "1";
  const { getDb } = await import("../src/db/client");
  const { projects, users } = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const { getOverviewAccess, setMembersSeeAllTasks, setOverviewGrant, setProjectCollaborator } = await import("../src/lib/issues");
  const { readProjectOverviewDetails, patchProjectOverview, publishProjectOverviewUpdate, editProjectOverviewUpdate, deleteProjectOverviewUpdate } = await import("../src/lib/project-overview-store");
  const db = getDb();
  try {
    const project = db.select().from(projects).where(eq(projects.name, "Core")).get()!;
    const owner = db.select().from(users).where(eq(users.username, "alex")).get()!;
    const reader = db.select().from(users).where(eq(users.username, "sam")).get()!;
    const args = [project.workspaceId, project.id] as const;
    assert.equal((await readProjectOverviewDetails(...args, owner.id)).latest, null);
    await patchProjectOverview(...args, owner.id, "status", "planned");
    await patchProjectOverview(...args, owner.id, "priority", "medium");
    await assert.rejects(patchProjectOverview(...args, owner.id, "targetDate", "2026-02-30"));
    await patchProjectOverview(...args, owner.id, "targetDate", "2026-12-04");
    const first = await publishProjectOverviewUpdate(...args, owner.id, "at_risk", "First");
    const second = await publishProjectOverviewUpdate(...args, owner.id, "on_track", "Latest");
    assert.notEqual(first.id, second.id);
    // In an open team workspace (membersSeeAllTasks = true), workspace members inherit view+comment access to Overview & updates.
    const inherited = await readProjectOverviewDetails(...args, reader.id);
    assert.deepEqual(inherited.properties, { status: "planned", priority: "medium", targetDate: "2026-12-04" });
    assert.equal(inherited.latest?.id, second.id);
    assert.equal(inherited.latest?.name, owner.displayName);
    assert.deepEqual(await getOverviewAccess(...args, reader.id), {
      canView: true, canComment: true, canEdit: false, manage: false, role: "comment",
    });
    await assert.rejects(patchProjectOverview(...args, reader.id, "priority", "high"), { status: 403 });
    await assert.rejects(publishProjectOverviewUpdate(...args, reader.id, "off_track", "Not mine"), { status: 403 });
    // Explicit "view" grant still narrows a member to read-only.
    await setOverviewGrant(...args, owner.id, reader.id, "view");
    assert.deepEqual(await getOverviewAccess(...args, reader.id), {
      canView: true, canComment: false, canEdit: false, manage: false, role: "view",
    });
    // When workspace-wide visibility is off, a non-member loses access until added as a collaborator.
    await setProjectCollaborator(...args, owner.id, reader.id, null);
    await setMembersSeeAllTasks(project.workspaceId, false);
    assert.equal((await readProjectOverviewDetails(...args, reader.id)).latest, null);
    await setProjectCollaborator(...args, owner.id, reader.id, "view");
    const seen = await readProjectOverviewDetails(...args, reader.id);
    assert.deepEqual(seen.properties, { status: "planned", priority: "medium", targetDate: "2026-12-04" });
    assert.equal(seen.latest?.id, second.id);
    assert.equal(seen.latest?.name, owner.displayName);
    await assert.rejects(patchProjectOverview(...args, reader.id, "priority", "high"), { status: 403 });
    await assert.rejects(publishProjectOverviewUpdate(...args, reader.id, "off_track", "Not mine"), { status: 403 });
    const olderCount = db.$client.prepare("SELECT count(*) AS n FROM project_overview_updates WHERE project_id=?").get(project.id);
    assert.deepEqual(olderCount, { n: 2 });
    await setProjectCollaborator(...args, owner.id, reader.id, "edit");
    await assert.rejects(editProjectOverviewUpdate(...args, reader.id, second.id, "at_risk", "Not the author"), { status: 403 });
    await assert.rejects(deleteProjectOverviewUpdate(...args, reader.id, second.id), { status: 403 });
    const edited = await editProjectOverviewUpdate(...args, owner.id, second.id, "at_risk", "Revised");
    assert.equal(edited?.createdAt, second.createdAt);
    assert.equal(edited?.body, "Revised");
    assert.equal(edited?.authorId, owner.id);
    const previous = await deleteProjectOverviewUpdate(...args, owner.id, second.id);
    assert.equal(previous?.id, first.id);
    console.log("Project properties, dates, latest update, retained history, and author/view permissions verified.");
  } finally {
    db.$client.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => rmSync(dir, { force: true, recursive: true }));
