/**
 * design-final p08/02: a new project's task prefix. The dialog suggests the first word, up to five
 * letters, and skips used ones; a chosen prefix must be 2–10 capital letters or digits starting with
 * a letter and unused in the workspace; tasks are numbered with it. Projects made without one (API,
 * MCP, import) keep the old derived key. The directory reads each project's status, target date and
 * latest health.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "tacos-project-prefix-"));
async function main() {
  process.env.TACOS_DATA_DIR = dir;
  process.env.TACOS_SEED_DEMO = "1";
  const { getDb } = await import("../src/db/client");
  const { projects, users } = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const { createIssue, createProject } = await import("../src/lib/issues");
  const { suggestProjectKey, projectKeyError } = await import("../src/lib/project-key");
  const { patchProjectOverview, projectDirectoryFacts, publishProjectOverviewUpdate } = await import("../src/lib/project-overview-store");
  const db = getDb();
  try {
    assert.equal(suggestProjectKey("Microbiome pilot", []), "MICRO");
    assert.equal(suggestProjectKey("Field Study", ["FIELD"]), "FIELD2");
    assert.equal(suggestProjectKey("a b c", []), "ABC");
    assert.equal(suggestProjectKey("—", []), "PRJ");
    assert.equal(projectKeyError("M"), "Use 2 to 10 capital letters or digits, starting with a letter");
    assert.equal(projectKeyError("1AB"), "Use 2 to 10 capital letters or digits, starting with a letter");
    assert.equal(projectKeyError("ABCDEFGHIJK"), "Use 2 to 10 capital letters or digits, starting with a letter");
    assert.equal(projectKeyError("MICRO2"), null);

    const { workspaceId } = db.select().from(projects).where(eq(projects.name, "Core")).get()!;
    const owner = db.select().from(users).where(eq(users.username, "alex")).get()!;
    const chosen = await createProject({ workspaceId, name: "Microbiome pilot", createdBy: owner.id, key: "micro" });
    assert.equal(chosen.key, "MICRO", "a chosen prefix is stored in capitals");
    const actor = { kind: "user" as const, userId: owner.id, displayName: owner.displayName };
    const task = await createIssue(workspaceId, { project: chosen.id, title: "First sample" }, actor);
    assert.equal(task.issue.identifier, "MICRO-1", "tasks are numbered with the prefix");
    await assert.rejects(createProject({ workspaceId, name: "Another", createdBy: owner.id, key: "MICRO" }), /already uses this prefix/);
    await assert.rejects(createProject({ workspaceId, name: "Bad", createdBy: owner.id, key: "M" }), /2 to 10/);
    await assert.rejects(createProject({ workspaceId, name: "Bad", createdBy: owner.id, key: "TOOLONGPREFIX" }), /2 to 10/);
    const derived = await createProject({ workspaceId, name: "Microbiome follow-up", createdBy: owner.id });
    assert.equal(derived.key, "MIC", "without a chosen prefix the old derived key stays");

    await patchProjectOverview(workspaceId, chosen.id, owner.id, "status", "active");
    await patchProjectOverview(workspaceId, chosen.id, owner.id, "targetDate", "2027-03-31");
    await publishProjectOverviewUpdate(workspaceId, chosen.id, owner.id, "off_track", "Late");
    await publishProjectOverviewUpdate(workspaceId, chosen.id, owner.id, "at_risk", "Better");
    const facts = await projectDirectoryFacts([chosen.id, derived.id]);
    assert.deepEqual(facts.get(chosen.id), { status: "active", targetDate: "2027-03-31", health: "at_risk" }, "latest update's health");
    assert.deepEqual(facts.get(derived.id), { status: null, targetDate: null, health: null });
    console.log("check-project-prefix: pass (suggestion, validation, uniqueness, numbering, old key kept, directory facts)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exit(1); });
