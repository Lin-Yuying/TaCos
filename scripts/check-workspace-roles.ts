// Workspace roles and contact email (design-final-20261204 page 14, p15/01): the workspace's
// creator is the Owner, a stored `admin` is a Co-admin, everyone else a Member; only the Owner
// or a Co-admin acts as workspace admin. Each person can set or clear a contact email.
// Run: npx tsx scripts/check-workspace-roles.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-roles-check-"));
process.env.TACOS_SEED_DEMO = "0";

async function main() {
  const { getDb, closeDb } = await import("../src/db/client");
  const { workspaceRole, ROLE_LABEL, isWorkspaceAdmin } = await import("../src/lib/org/roles");
  const plugins = await import("../src/lib/plugins");
  const { setMemberEmail } = await import("../src/lib/admin");
  const { listMembers } = await import("../src/lib/issues");
  const db = getDb().$client;
  const now = new Date().toISOString();
  for (const id of ["owner", "coadmin", "member"]) {
    db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)").run(id, id, id, "fixture", now);
  }
  db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at,kind) VALUES(?,?,?,?,?,?)").run("bot", "agent.bot", "Bot", "", now, "agent");
  db.prepare("INSERT INTO workspaces(id,name,key,created_by,created_at) VALUES(?,?,?,?,?)").run("ws", "Roles", "ROL", "owner", now);
  // The owner's stored role is "member" here on purpose: owning the workspace is what counts.
  for (const [user, role] of [["owner", "member"], ["coadmin", "admin"], ["member", "member"], ["bot", "admin"]]) {
    db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws", user, role, now);
  }

  // 1. Three roles with the design's names.
  assert.equal(workspaceRole("owner", "member", "owner"), "owner");
  assert.equal(workspaceRole("coadmin", "admin", "owner"), "co-admin");
  assert.equal(workspaceRole("member", "member", "owner"), "member");
  assert.equal(workspaceRole("member", null, null), "member");
  assert.deepEqual(Object.values(ROLE_LABEL), ["Owner", "Co-admin", "Member"]);
  assert.equal(isWorkspaceAdmin("owner") && isWorkspaceAdmin("co-admin") && !isWorkspaceAdmin("member"), true);

  // 2. Workspace admin powers: the Owner and a Co-admin switch workspace plugins, a Member cannot,
  //    and an agent member with a stored admin role is not a workspace admin.
  assert.equal(plugins.canManageWorkspacePlugins("ws", "owner"), true, "owner");
  assert.equal(plugins.canManageWorkspacePlugins("ws", "coadmin"), true, "co-admin");
  assert.equal(plugins.canManageWorkspacePlugins("ws", "member"), false, "member");
  assert.equal(plugins.canManageWorkspacePlugins("ws", "bot"), false, "agent member");

  // 3. Email: stored trimmed and lower-case, cleared with an empty string, bad input rejected.
  await setMemberEmail("coadmin", "  Sam@Example.COM ");
  assert.equal((db.prepare("SELECT email FROM users WHERE id='coadmin'").get() as { email: string }).email, "sam@example.com");
  await assert.rejects(setMemberEmail("coadmin", "not an email"), /name@example\.com/);
  await assert.rejects(setMemberEmail("coadmin", "a@b"), /name@example\.com/);
  assert.equal((db.prepare("SELECT email FROM users WHERE id='coadmin'").get() as { email: string }).email, "sam@example.com", "a rejected value leaves the old one");
  const members = await listMembers("ws");
  assert.equal(members.find((m) => m.id === "coadmin")?.email, "sam@example.com", "member list carries the email");
  assert.equal(members.find((m) => m.id === "member")?.email, null);
  assert.equal(members.some((m) => m.id === "bot"), false, "agent members stay out of the person list");
  await setMemberEmail("coadmin", "");
  assert.equal((db.prepare("SELECT email FROM users WHERE id='coadmin'").get() as { email: string | null }).email, null, "empty clears");
  const columns = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
  assert.ok(columns.some((c) => c.name === "email"), "users.email exists");

  closeDb();
  console.log("check-workspace-roles: pass");
}

main().catch((error) => {
  console.error("check-workspace-roles: fail -", error instanceof Error ? error.message : error);
  process.exit(1);
});
