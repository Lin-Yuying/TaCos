// Sidebar rows (design-final-20261204 p25/05): pin and star are one action; each section shows
// at most 5 rows, pinned first, then recently opened; hidden ones never show; "All" carries the total.
// Run: npx tsx scripts/check-sidebar-rows.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-sidebar-rows-check-"));
process.env.TACOS_SEED_DEMO = "0";

async function main() {
  const { getDb, closeDb } = await import("../src/db/client");
  const rows = await import("../src/lib/org/sidebar-rows");
  const { isFavoriteProject, toggleFavoriteProject } = await import("../src/lib/issues");
  const { setPersonalPin, listPersonalPins } = await import("../src/lib/personal-entities");
  const db = getDb().$client;
  const now = new Date().toISOString();
  db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)").run("me", "me", "Me", "fixture", now);
  db.prepare("INSERT INTO workspaces(id,name,key,created_by,created_at) VALUES(?,?,?,?,?)").run("ws", "Rows", "ROW", "me", now);
  db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws", "me", "admin", now);
  for (let i = 1; i <= 12; i++) {
    db.prepare("INSERT INTO projects(id,workspace_id,name,key,created_by,created_at) VALUES(?,?,?,?,?,?)")
      .run(`p${i}`, "ws", `Project ${i}`, `P${i}`, "me", new Date(Date.UTC(2026, 0, i)).toISOString());
  }
  const ids = async () => (await rows.sidebarSections("ws", "me")).projects;

  // 1. A short section lists everything (p25/01); a long one only what is pinned or opened (p25/05).
  assert.deepEqual(rows.pickSidebarRows([{ id: "a" }, { id: "b" }, { id: "c" }], [], new Map(), new Set()).rows.map((r) => r.id), ["a", "b", "c"]);
  let section = await ids();
  assert.equal(section.rows.length, 0, "12 projects, nothing pinned or opened: only the All row");
  assert.equal(section.total, 12, "All projects 12");

  // 2. Pinned come first (newest pin first, the 3.0 favorites order), then the most recently opened; nothing else.
  rows.setSidebarPin("ws", "me", "project", "p9", true);
  await new Promise((resolve) => setTimeout(resolve, 5)); // pins in the same millisecond tie on created_at
  rows.setSidebarPin("ws", "me", "project", "p12", true);
  rows.recordOpened("ws", "me", "project", "p7");
  await new Promise((resolve) => setTimeout(resolve, 5));
  rows.recordOpened("ws", "me", "project", "p3");
  section = await ids();
  assert.deepEqual(section.rows.map((r) => r.id), ["p12", "p9", "p3", "p7"], JSON.stringify(section.rows.map((r) => r.id)));
  assert.deepEqual(section.rows.map((r) => r.pinned), [true, true, false, false]);

  // 3. Pin and star are one action, from every entry point.
  assert.equal(await isFavoriteProject("ws", "me", "p9"), true, "pinning stars");
  assert.equal(await toggleFavoriteProject("ws", "me", "p5"), true);
  assert.equal((await ids()).rows.filter((r) => r.pinned).length, 3, "starring pins");
  await setPersonalPin("ws", "me", "project", "p6", true);
  assert.equal(await isFavoriteProject("ws", "me", "p6"), true, "the entity menu's Pin stars");
  assert.equal((await listPersonalPins("ws", "me")).some((pin) => pin.id === "p6"), false, "no second pin record");

  // 4. Hide from sidebar: never shows and loses its pin; pinning again shows it.
  rows.setSidebarHidden("ws", "me", "project", "p9", true);
  section = await ids();
  assert.equal(section.rows.some((r) => r.id === "p9"), false);
  assert.equal(await isFavoriteProject("ws", "me", "p9"), false, "hiding unpins");
  assert.equal(section.total, 12, "the All row still counts hidden ones");
  rows.setSidebarPin("ws", "me", "project", "p9", true);
  assert.equal((await ids()).rows.some((r) => r.id === "p9"), true, "pin shows it again");

  // 5. More than 5 pinned: still 5 rows.
  for (const id of ["p1", "p2", "p3"]) rows.setSidebarPin("ws", "me", "project", id, true);
  section = await ids();
  assert.equal(section.rows.length, 5);
  assert.equal(section.rows.every((r) => r.pinned), true);

  closeDb();
  console.log("check-sidebar-rows: pass");
}

main().catch((error) => {
  console.error("check-sidebar-rows: fail -", error instanceof Error ? error.message : error);
  process.exit(1);
});
