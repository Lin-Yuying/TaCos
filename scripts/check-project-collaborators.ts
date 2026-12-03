import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "tacos-project-collaborators-"));
async function main() {
  process.env.TACOS_DATA_DIR = dir;
  process.env.TACOS_SEED_DEMO = "1";
  const { getDb } = await import("../src/db/client");
  const { projects, users } = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const { getProject, getOverviewAccess, setMembersSeeAllTasks, setProjectCollaborator } = await import("../src/lib/issues");
  const { patchProjectOverview } = await import("../src/lib/project-overview-store");
  const db = getDb();
  try {
    const project = db.select().from(projects).where(eq(projects.name, "Core")).get()!;
    const owner = db.select().from(users).where(eq(users.username, "alex")).get()!;
    const member = db.select().from(users).where(eq(users.username, "sam")).get()!;
    const args = [project.workspaceId, project.id] as const;
    await setMembersSeeAllTasks(project.workspaceId, false);
    assert.equal(await getProject(...args, member.id), null);
    await assert.rejects(setProjectCollaborator(...args, member.id, member.id, "edit"), { status: 403 });
    await assert.rejects(setProjectCollaborator(...args, owner.id, "non-workspace-user", "edit"));
    await setProjectCollaborator(...args, owner.id, member.id, "view");
    assert.ok(await getProject(...args, member.id));
    assert.deepEqual(await getOverviewAccess(...args, member.id), {
      canView: true, canComment: false, canEdit: false, manage: false, role: "view",
    });
    await assert.rejects(patchProjectOverview(...args, member.id, "status", "active"), { status: 403 });
    await setProjectCollaborator(...args, owner.id, member.id, "edit");
    assert.equal((await getOverviewAccess(...args, member.id)).canEdit, true);
    assert.equal(await patchProjectOverview(...args, member.id, "status", "active"), "active");
    await setProjectCollaborator(...args, owner.id, member.id, null);
    assert.equal(await getProject(...args, member.id), null);
    assert.equal((await getOverviewAccess(...args, member.id)).canView, false);
    await assert.rejects(setProjectCollaborator(...args, owner.id, owner.id, null));
    console.log("Project memberships and Overview grants stay in sync, including view/edit, revocation, and manager-only changes.");
  } finally {
    db.$client.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => rmSync(dir, { force: true, recursive: true }));
