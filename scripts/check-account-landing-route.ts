// Run with: node --import tsx scripts/check-account-landing-route.ts
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function main() {
  const dataDir = mkdtempSync(join(tmpdir(), "tacos-account-route-check-"));
  process.env.TACOS_DATA_DIR = dataDir;
  process.env.TACOS_SEED_DEMO = "1";
  try {
    // Set the isolated location before importing any database module.
    const { accountRouteCookie, authorizedAccountRoute, parseAccountRoute } = await import("../src/lib/account-landing-route");
    const { listUserWorkspaces } = await import("../src/lib/auth");
    const { listSiteMembers } = await import("../src/lib/admin");
    const { getDb } = await import("../src/db/client");
    const db = getDb().$client;
    try {
      const people = await listSiteMembers();
      const alex = people.find((person) => person.username === "alex")!;
      const sam = people.find((person) => person.username === "sam")!;
      const [workspace] = await listUserWorkspaces(alex.id);
      const [samWorkspace] = await listUserWorkspaces(sam.id);
      assert.equal(workspace.id, samWorkspace.id);
      assert.notEqual(accountRouteCookie(alex.id), accountRouteCookie(sam.id));

      const root = "/" + workspace.id;
      for (const rejected of [
        "/admin", "/api", "/join/invite", "/login", "/onboarding", "/register",
        "//example.invalid", "https://example.invalid", "/\\example.invalid",
        root + "/unknown", root + "/../login", root + "/docs/%2e%2e/%2e%2e/login",
      ]) assert.equal(parseAccountRoute(rejected), null, rejected);
      assert.equal(await authorizedAccountRoute(sam, samWorkspace, "/other/agent"), null);
      assert.equal(await authorizedAccountRoute(sam, samWorkspace, root + "/settings/system"), null);
      assert.equal(await authorizedAccountRoute(sam, samWorkspace, root + "/agent?thread=missing"), root + "/agent");
      assert.equal(
        await authorizedAccountRoute(alex, workspace, root + "/search?q=coral&kind=task&token=ignored&next=//example.invalid"),
        root + "/search?q=coral&kind=task",
      );

      const project = db.prepare("SELECT id FROM projects WHERE name='Core'").get() as { id: string };
      const tasks = root + "/projects/" + project.id + "?tab=issues";
      assert.equal(await authorizedAccountRoute(alex, workspace, tasks + "&issue=CORE-2"), tasks + "&issue=CORE-2");
      assert.equal(await authorizedAccountRoute(alex, workspace, tasks + "&issue=missing"), tasks);
      assert.equal(await authorizedAccountRoute(alex, workspace, root + "/projects/missing"), null);

      const document = root + "/docs/test-alex-doc";
      const now = new Date().toISOString();
      db.prepare("INSERT INTO pages(id, workspace_id, title, created_by, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?)")
        .run("test-alex-doc", workspace.id, "Synthetic Alex document", alex.id, now, now);
      assert.equal(await authorizedAccountRoute(alex, workspace, document), document);
      assert.equal(await authorizedAccountRoute(sam, samWorkspace, document), null);
      assert.equal(await authorizedAccountRoute(sam, samWorkspace, root + "?doc=test-alex-doc"), root);
      db.prepare("UPDATE pages SET deleted_at=? WHERE id=?").run(now, "test-alex-doc");
      assert.equal(await authorizedAccountRoute(alex, workspace, document), null);
    } finally {
      db.close();
    }
    console.log("PASS account landing route isolation, permissions and supported route persistence");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}

void main();
