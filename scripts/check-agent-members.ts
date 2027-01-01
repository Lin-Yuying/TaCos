// Agent org item 2: every agent is a workspace member (users.kind = 'agent'), cannot sign in,
// and stays out of member lists, assignee resolution, member search and admin succession.
// Run: npx tsx scripts/check-agent-members.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.TACOS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-agent-members-"));

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function main() {
  const { getDb, closeDb } = await import("../src/db/client");
  const { projects, users, workspaceAgents, workspaceMembers } = await import("../src/db/schema");
  const { eq, and } = await import("drizzle-orm");

  // 1. An old database: no users.kind, no workspace_agents.user_id, one agent without a member row.
  let db = getDb();
  const [project] = await db.select().from(projects).limit(1);
  const ws = project.workspaceId;
  const [owner] = await db
    .select({ id: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, ws), eq(workspaceMembers.role, "admin")))
    .limit(1);
  const legacyId = "legacy-agent";
  const raw = db.$client;
  raw.exec("DELETE FROM workspace_agents");
  raw.exec("ALTER TABLE workspace_agents DROP COLUMN user_id");
  raw.exec("ALTER TABLE users DROP COLUMN kind");
  raw
    .prepare(
      `INSERT INTO workspace_agents (id, workspace_id, name, source, personal, created_by, created_at, updated_at)
       VALUES (?, ?, 'Legacy helper', 'harness', 0, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`
    )
    .run(legacyId, ws, owner.id);
  closeDb();

  // 2. Boot again: bootstrap adds the columns and the member rows.
  db = getDb();
  const [legacy] = await db.select().from(workspaceAgents).where(eq(workspaceAgents.id, legacyId));
  assert(legacy.userId, "old agent must get a user id on boot");
  const [legacyUser] = await db.select().from(users).where(eq(users.id, legacy.userId!));
  assert(legacyUser.kind === "agent" && legacyUser.displayName === "Legacy helper", "agent user row");
  const legacyMember = await db
    .select()
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, ws), eq(workspaceMembers.userId, legacy.userId!)));
  assert(legacyMember.length === 1 && legacyMember[0].role === "member", "old agent must be a member");
  const people = await db.select().from(users).where(eq(users.kind, "person"));
  assert(people.length > 0, "existing accounts default to person");
  closeDb();
  db = getDb();
  const agentUsers = await db.select().from(users).where(eq(users.kind, "agent"));
  assert(agentUsers.length === 1, "a second boot must not add rows again");

  // 3. New agents, personal and shared, become members when created; rename follows.
  const agents = await import("../src/lib/workspace-agents");
  const personal = await agents.ensurePersonalAgent(ws, owner.id);
  const shared = await agents.createAgent({ workspaceId: ws, userId: owner.id, name: "Literature", source: "harness" });
  const rows = await db.select().from(workspaceAgents);
  for (const row of rows) {
    assert(row.userId, `agent ${row.name} has no user id`);
    const m = await db
      .select()
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, ws), eq(workspaceMembers.userId, row.userId!)));
    assert(m.length === 1, `agent ${row.name} has no member row`);
  }
  await agents.updateAgent({ workspaceId: ws, userId: owner.id, agentId: shared.id, patch: { name: "Papers" } });
  const sharedRow = rows.find((r) => r.id === shared.id)!;
  const [renamed] = await db.select().from(users).where(eq(users.id, sharedRow.userId!));
  assert(renamed.displayName === "Papers", "rename must update the member name");

  // 4. Sign-in is refused with 403.
  const { signIn } = await import("../src/lib/auth");
  let status = 0;
  try {
    await signIn(renamed.username, "");
  } catch (error) {
    status = (error as { status?: number }).status ?? -1;
  }
  assert(status === 403, `agent sign-in must return 403, got ${status}`);

  // 5. Member lists, assignee resolution, invite, role change and search skip agents.
  const lib = await import("../src/lib/issues");
  const members = await lib.listMembers(ws);
  const agentIds = new Set((await db.select().from(users).where(eq(users.kind, "agent"))).map((u) => u.id));
  assert(agentIds.size === 3, "legacy, personal and shared agents");
  assert(!members.some((m) => agentIds.has(m.id)), "listMembers must not return agents");
  let refused = false;
  try {
    await lib.resolveAssigneeId(ws, renamed.username);
  } catch {
    refused = true;
  }
  assert(refused, "an agent cannot be resolved as assignee yet");
  for (const call of [
    () => lib.setMemberRole(ws, renamed.id, "admin", owner.id),
    () => lib.removeMember(ws, renamed.id, owner.id),
  ]) {
    let failed = false;
    try {
      await call();
    } catch {
      failed = true;
    }
    assert(failed, "role change and removal must refuse agent members");
  }
  const inviteRes = await lib.inviteTeammates(ws, [renamed.username], "member");
  assert(inviteRes.added.length === 0, "invite must refuse agent members");
  const { listSiteMembers } = await import("../src/lib/admin");
  assert(!(await listSiteMembers()).some((m) => agentIds.has(m.id)), "site member list must not return agents");
  const { searchWorkspace } = await import("../src/lib/search");
  const hits = await searchWorkspace(ws, owner.id, "Papers");
  assert(!hits.some((hit) => hit.id === renamed.id), "member search must not return agents");

  // 6. Deleting an agent ends its membership; the users row stays for history.
  await agents.deleteAgent(ws, owner.id, shared.id);
  const gone = await db
    .select()
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, ws), eq(workspaceMembers.userId, renamed.id)));
  assert(gone.length === 0, "deleted agent must leave the workspace");
  assert((await db.select().from(users).where(eq(users.id, renamed.id))).length === 1, "users row stays");

  void personal;
  console.log("check-agent-members: pass (old db boot, create, rename, 403 sign-in, lists, invite, role, search, delete)");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
