// Plugins (design-final-20261204 p24): Planning is a workspace plugin that only the owner or a
// co-admin switches, for everyone, without deleting data; Insights and Daily Papers are personal
// plugins each member installs, and removing one keeps the data unless delete is ticked.
// Run: npx tsx scripts/check-plugins.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-plugins-check-"));
process.env.TACOS_SEED_DEMO = "0";

async function main() {
  const { getDb, closeDb } = await import("../src/db/client");
  const plugins = await import("../src/lib/plugins");
  const { addDailyPaper, listDailyPapers, paperDay } = await import("../src/lib/daily-paper-store");
  const { createApiKey } = await import("../src/lib/issues");
  const { GET } = await import("../src/app/api/v1/daily-papers/route");
  const db = getDb().$client;
  const now = new Date().toISOString();
  for (const id of ["owner", "coadmin", "member", "outsider"]) {
    db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)").run(id, id, id, "fixture", now);
  }
  db.prepare("INSERT INTO workspaces(id,name,key,created_by,created_at) VALUES(?,?,?,?,?)").run("ws", "Plugins", "PLG", "owner", now);
  for (const [user, role] of [["owner", "admin"], ["coadmin", "admin"], ["member", "member"]]) {
    db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws", user, role, now);
  }
  const status = (fn: () => unknown) => {
    try { fn(); return 200; } catch (error) { return (error as { status?: number }).status ?? 500; }
  };

  // 1. Planning is on by default and only the owner or a co-admin can switch it.
  assert.equal(plugins.workspacePluginOn("ws", "planning"), true, "Planning starts on");
  assert.equal(status(() => plugins.setWorkspacePlugin("ws", "member", "planning", false)), 403, "a member gets 403");
  assert.equal(status(() => plugins.setWorkspacePlugin("ws", "outsider", "planning", false)), 404, "a non-member gets 404");
  assert.equal(status(() => plugins.setWorkspacePlugin("ws", "owner", "insights", false)), 400, "a personal plugin is not a workspace plugin");
  assert.equal(plugins.canManageWorkspacePlugins("ws", "coadmin"), true);
  assert.equal(plugins.canManageWorkspacePlugins("ws", "member"), false);

  // 2. Turning Planning off keeps its cycles and initiatives; turning it on brings them back.
  db.prepare("INSERT INTO cycles(id,workspace_id,number,name,starts_at,ends_at,status,created_at) VALUES(?,?,?,?,?,?,?,?)")
    .run("cycle-1", "ws", 1, "Cycle 1", "2026-12-01", "2026-12-14", "active", now);
  const before = plugins.pluginDataCounts("ws", "owner");
  assert.equal(before.cycles, 1);
  assert.equal(status(() => plugins.setWorkspacePlugin("ws", "coadmin", "planning", false)), 200, "a co-admin turns it off");
  assert.equal(plugins.pluginState("ws", "member").planning, false, "off for everyone");
  assert.deepEqual(plugins.pluginDataCounts("ws", "owner"), before, "turning off deletes nothing");
  plugins.setWorkspacePlugin("ws", "owner", "planning", true);
  assert.equal(plugins.pluginState("ws", "member").planning, true);

  // 3. Personal plugins: members who join after the upgrade start without them; each installs alone.
  assert.deepEqual(plugins.pluginState("ws", "member"), { planning: true, insights: false, "daily-papers": false });
  plugins.installPlugin("ws", "member", "insights");
  assert.equal(plugins.pluginState("ws", "member").insights, true);
  assert.equal(plugins.pluginState("ws", "owner").insights, false, "installing is only for yourself");
  assert.equal(status(() => plugins.installPlugin("ws", "outsider", "insights")), 404);
  assert.equal(status(() => plugins.installPlugin("ws", "member", "planning")), 400, "Planning is not installed per member");
  db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at,kind) VALUES(?,?,?,?,?,?)").run("bot", "agent.bot", "Bot", "", now, "agent");
  db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws", "bot", "member", now);
  assert.equal(status(() => plugins.installPlugin("ws", "bot", "insights")), 404, "an agent member has no plugins");

  // 4. Daily Papers: the API answers only once it is installed; remove keeps papers unless delete is ticked.
  const key = (await createApiKey("ws", "fixture", ["read", "write"], null, 90, "member")).key;
  const get = () => GET(new Request("http://tacos.test/api/v1/daily-papers", { headers: { authorization: `Bearer ${key}` } }));
  assert.equal((await get()).status, 404, "not installed: the API is closed");
  plugins.installPlugin("ws", "member", "daily-papers");
  assert.equal((await get()).status, 200);
  const owner = { workspaceId: "ws", userId: "member" };
  addDailyPaper(owner, { date: paperDay(), title: "Synthetic", body: "Notes.", source: "manual" });
  plugins.removePlugin("ws", "member", "daily-papers");
  assert.equal(plugins.pluginState("ws", "member")["daily-papers"], false);
  assert.equal(listDailyPapers(owner).length, 1, "removed without delete: the paper is kept");
  plugins.installPlugin("ws", "member", "daily-papers");
  assert.equal(listDailyPapers(owner).length, 1, "install again: it comes back");
  plugins.removePlugin("ws", "member", "daily-papers", { deleteData: true });
  assert.equal(listDailyPapers(owner).length, 0, "delete ticked: papers are gone");

  closeDb();
  console.log("check-plugins: pass");
}

main().catch((error) => {
  console.error("check-plugins: fail -", error instanceof Error ? error.message : error);
  process.exit(1);
});
