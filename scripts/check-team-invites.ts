// Invite teammates and a teammate's page (design-final-20261204 p14/02, p14/03): join codes
// look like K4R-9TX and expire after 7 days; an admin invites by email or user name with one
// role; a person's page lists the tasks they created and the shared agents they manage.
// Run: npx tsx scripts/check-team-invites.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-team-invites-check-"));
process.env.TACOS_SEED_DEMO = "0";

async function main() {
  const { getDb } = await import("../src/db/client");
  const lib = await import("../src/lib/issues");
  const agents = await import("../src/lib/workspace-agents");
  const { personProfile } = await import("../src/lib/org/team");
  const db = getDb().$client;
  const now = new Date().toISOString();
  const person = (id: string, email: string | null) =>
    db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at,email) VALUES(?,?,?,?,?,?)").run(id, id, id.toUpperCase(), "x", now, email);
  person("owner", "owner@example.com");
  person("noor", "Noor@Example.org");
  person("leo", null);
  person("mia", "mia@example.com");
  const ws = await lib.createWorkspace({ name: "Org", adminUserId: "owner" });

  // 1. A new workspace's code: three letters or digits, a dash, three more; expires in 7 days.
  const first = (await lib.getJoinInvite(ws.id))!;
  assert.match(first.code, /^[A-HJ-KM-NP-Z2-9]{3}-[A-HJ-KM-NP-Z2-9]{3}$/, first.code);
  const days = (new Date(first.expiresAt!).getTime() - Date.now()) / 86_400_000;
  assert.ok(days > 6.99 && days <= 7, `expires in 7 days, got ${days}`);
  assert.equal((await lib.describeInvite(first.code.toLowerCase()))?.id, ws.id, "the link works, any case");

  // 2. An expired code neither shows nor joins; a new code replaces it.
  db.prepare("UPDATE join_codes SET expires_at = ? WHERE code = ?").run(new Date(Date.now() - 1000).toISOString(), first.code);
  assert.equal(await lib.getJoinInvite(ws.id), null);
  assert.equal(await lib.describeInvite(first.code), null);
  await assert.rejects(lib.joinWorkspace({ code: first.code, userId: "mia" }), /Invalid join code/);
  const fresh = await lib.rotateJoinInvite(ws.id, "owner");
  assert.notEqual(fresh.code, first.code);
  assert.equal((await lib.getJoinInvite(ws.id))?.code, fresh.code);
  // A code from before codes expired keeps working.
  db.prepare("UPDATE join_codes SET expires_at = NULL WHERE code = ?").run(fresh.code);
  assert.equal((await lib.getJoinInvite(ws.id))?.expiresAt, null);

  // 3. Invite by email (any case) or user name, with one role.
  const outcome = await lib.inviteTeammates(ws.id, ["noor@example.org", "leo", "nobody@example.org", "owner"], "admin", "owner");
  assert.deepEqual(outcome.added.map((user) => user.id), ["noor", "leo"]);
  assert.deepEqual(outcome.noAccount, ["nobody@example.org"], "no mail is sent: the dialog points to the link");
  assert.deepEqual(outcome.already, ["OWNER"]);
  const role = (id: string) => (db.prepare("SELECT role FROM workspace_members WHERE workspace_id=? AND user_id=?").get(ws.id, id) as { role: string }).role;
  assert.equal(role("noor"), "admin", "Co-admin as chosen");
  await assert.rejects(lib.inviteTeammates(ws.id, [" , "], "member", "owner"), /Enter an email/);

  // 4. A person's page: Created lists what they opened; Manages lists their shared agents.
  const project = await lib.createProject({ workspaceId: ws.id, name: "Core", createdBy: "owner" });
  const actor = (id: string) => ({ kind: "user" as const, userId: id, displayName: id });
  await lib.createIssue(ws.id, { title: "By Noor", project: project.key }, actor("noor"));
  await lib.createIssue(ws.id, { title: "By owner", project: project.key, assigneeIds: ["noor"] }, actor("owner"));
  const created = await lib.listIssues(ws.id, { createdByUserId: "noor", viewerId: "owner" });
  assert.deepEqual(created.map((issue) => issue.title), ["By Noor"]);
  const assigned = await lib.listIssues(ws.id, { assigneeId: "noor", viewerId: "owner" });
  assert.deepEqual(assigned.map((issue) => issue.title), ["By owner"]);
  const scout = await agents.createAgent({ workspaceId: ws.id, userId: "noor", name: "Scout", source: "api" });
  await agents.ensurePersonalAgent(ws.id, "noor");
  const profile = personProfile(ws.id, "noor");
  assert.deepEqual(profile.manages, [{ id: scout.id, name: "Scout" }], "shared agents only");
  assert.ok(profile.joinedAt);
  assert.equal(profile.cycleTasks, null, "no active cycle");

  console.log("check-team-invites: pass (code format and 7-day expiry, expired code refused, invite by email or name with role, created filter, person profile)");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
