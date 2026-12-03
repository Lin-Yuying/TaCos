import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { recentWorkHrefs, recentWorkTarget } from "../src/lib/ui/recent-work";

async function main() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-start-review-"));
  process.env.TACOS_DATA_DIR = temporary;
  process.env.TACOS_SEED_DEMO = "1";
  try {
    const { createWorkspace, normalizeKey } = await import("../src/lib/issues");
    const { getDb, closeDb } = await import("../src/db/client");
    const { users, workspaceMembers, joinCodes } = await import("../src/db/schema");
    const [owner] = getDb().select().from(users).limit(1).all();
    assert(owner, "demo fixture owner");
    const make = (name: string, key?: string) => createWorkspace({ name, key, adminUserId: owner.id });
    const a = await make("Coral Lab"), b = await make("Coral Lab");
    assert.equal(a.key, "CORALLAB");
    assert.equal(b.key, "CORALLAB2");
    const c = await make("珊瑚温度研究"), d = await make("鱼类研究");
    assert(normalizeKey(c.key) && normalizeKey(d.key) && c.key !== d.key);
    const keyed = await make("Custom name", "LAB26");
    assert.equal(keyed.key, "LAB26");
    await assert.rejects(make("Collision", "LAB26"), /already taken/);
    await assert.rejects(make("Invalid", "27"), /Invalid workspace key/);
    const db = getDb();
    assert(db.select().from(workspaceMembers).all().some((r) => r.workspaceId === a.id && r.userId === owner.id));
    assert(db.select().from(joinCodes).all().some((r) => r.workspaceId === a.id && r.code === a.joinCode));
    assert.deepEqual(recentWorkHrefs("team", [
      "/team/projects/lab?issue=task-5&comment=1", "/team?issue=task-5",
      "/team?doc=record", "/team/docs/record", "/team/docs?trash=true", "/another/docs/secret",
      "//another.app/team/docs/secret", "/team/docs/../agent",
    ]), ["/team?issue=task-5", "/team/docs/record"]);
    assert.equal(recentWorkTarget("team", "/team/docs/current")?.kind, "document");
    assert.equal(recentWorkTarget("team", "/team?issue=task-5")?.kind, "task");
    closeDb();
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  console.log("check-start-onboarding: pass");
}
main().catch((err) => { console.error(err); process.exitCode = 1; });
