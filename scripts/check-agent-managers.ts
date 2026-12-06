// Agent managers (design-final-20261204 p23/03, p23/09, p19/05; plan item 17): each shared
// agent has one manager; only the manager or a workspace admin changes it. When the manager
// leaves, the agent pauses (no runs) until the owner or a co-admin picks a new manager.
// Run: npx tsx scripts/check-agent-managers.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-managers-check-"));
process.env.TACOS_SEED_DEMO = "0";

async function main() {
  let { getDb, closeDb } = await import("../src/db/client");
  const agents = await import("../src/lib/workspace-agents");
  const managers = await import("../src/lib/org/managers");
  const { removeMember, leaveWorkspace } = await import("../src/lib/issues");
  const { deleteSiteMember } = await import("../src/lib/admin");
  let db = getDb().$client;
  const now = new Date().toISOString();
  const people = [["owner", "You"], ["sam", "Sam Rivera"], ["alex", "Alex Chen"], ["rain", "Rain Lam"], ["mia", "Mia Park"], ["site", "Site admin"]];
  for (const [id, name] of people) {
    db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at,role) VALUES(?,?,?,?,?,?)").run(id, id, name, "fixture", now, id === "site" ? "admin" : "member");
  }
  db.prepare("INSERT INTO workspaces(id,name,key,created_by,created_at) VALUES(?,?,?,?,?)").run("ws", "Org", "ORG", "owner", now);
  for (const [user, role] of [["owner", "admin"], ["sam", "admin"], ["alex", "member"], ["rain", "member"], ["mia", "member"]]) {
    db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws", user, role, now);
  }
  const code = async (fn: () => unknown) => {
    try { await fn(); return 200; } catch (error) { return (error as { status?: number }).status ?? 500; }
  };
  const view = async (id: string, as = "owner") => (await agents.getAgentView("ws", as, id))!;

  // 1. The creator manages a new shared agent; a personal agent's manager is its member.
  const builder = await agents.createAgent({ workspaceId: "ws", userId: "alex", name: "Builder", source: "api" });
  assert.equal(builder.managerId, "alex");
  assert.equal(builder.managerName, "Alex Chen");
  assert.equal(builder.paused, false);
  const personal = await agents.ensurePersonalAgent("ws", "rain");
  assert.equal(personal.managerId, "rain");

  // 2. Only the manager or a workspace admin changes it (p19/05); others get 403.
  assert.equal(await code(() => agents.updateAgent({ workspaceId: "ws", userId: "rain", agentId: builder.id, patch: { description: "x" } })), 403, "a member");
  assert.equal(await code(() => agents.deleteAgent("ws", "rain", builder.id)), 403, "a member cannot remove it");
  assert.equal(await code(() => agents.updateAgent({ workspaceId: "ws", userId: "alex", agentId: builder.id, patch: { description: "Codex on Alex’s Mac" } })), 200, "its manager");
  assert.equal(await code(() => agents.updateAgent({ workspaceId: "ws", userId: "sam", agentId: builder.id, patch: { model: "m" } })), 200, "a co-admin");
  assert.equal((await view(builder.id, "rain")).canManage, false);
  assert.equal((await view(builder.id, "sam")).canManage, true);

  // 3. The manager is removed: Builder pauses, keeps who left, refuses runs.
  await removeMember("ws", "alex", "owner");
  let b = await view(builder.id);
  assert.equal(b.paused, true, "paused");
  assert.equal(b.managerId, null);
  assert.equal(b.formerManagerName, "Alex Chen");
  assert.ok(b.managerLeftAt, "left at");
  assert.equal(b.available, false);
  assert.equal(await code(() => agents.resolveDelegationAgent({ workspaceId: "ws", userId: "owner", agentId: builder.id })), 409, "no runs while paused");

  // 4. Choose new manager (p23/09): a member cannot; only people in the workspace qualify.
  assert.equal(await code(() => managers.setAgentManager("ws", "rain", builder.id, "rain")), 403, "a member cannot pick");
  assert.equal(await code(() => managers.setAgentManager("ws", "sam", builder.id, "alex")), 400, "someone who left");
  const agentUser = (db.prepare("SELECT user_id FROM workspace_agents WHERE id=?").get(builder.id) as { user_id: string }).user_id;
  assert.equal(await code(() => managers.setAgentManager("ws", "sam", builder.id, agentUser)), 400, "an agent cannot manage");
  assert.equal(await code(() => managers.setAgentManager("ws", "sam", personal.id, "sam")), 400, "a personal agent keeps its member");
  managers.setAgentManager("ws", "sam", builder.id, "sam");
  b = await view(builder.id);
  assert.equal(b.paused, false, "resumes");
  assert.equal(b.managerName, "Sam Rivera");
  assert.equal(b.formerManagerName, null);
  assert.equal(await code(() => agents.resolveDelegationAgent({ workspaceId: "ws", userId: "owner", agentId: builder.id })), 200, "runs again");

  // 5. Leaving by yourself pauses too; the current manager may hand over before that.
  const scout = await agents.createAgent({ workspaceId: "ws", userId: "mia", name: "Scout", source: "api" });
  managers.setAgentManager("ws", "mia", scout.id, "rain");
  assert.equal((await view(scout.id)).managerName, "Rain Lam", "manager hands over");
  await leaveWorkspace("ws", "rain");
  assert.equal((await view(scout.id)).paused, true);
  assert.equal((await view(scout.id)).formerManagerName, "Rain Lam");

  // 6. A deleted account pauses what it managed, naming the person.
  managers.setAgentManager("ws", "owner", scout.id, "mia");
  await deleteSiteMember("site", "mia");
  assert.equal((await view(scout.id)).paused, true);
  assert.equal((await view(scout.id)).formerManagerName, "Mia Park");

  // 7. Upgrade: the creator becomes manager; a shared agent whose creator already left starts paused.
  db.exec("UPDATE workspace_agents SET manager_id=NULL, former_manager_id=NULL, former_manager_name=NULL, manager_left_at=NULL");
  db.exec("DELETE FROM schema_migrations WHERE name='agent_managers_v1'");
  db.prepare("UPDATE workspace_agents SET created_by='sam' WHERE id=?").run(builder.id);
  db.prepare("UPDATE workspace_agents SET created_by='alex' WHERE id=?").run(scout.id);
  closeDb();
  ({ getDb, closeDb } = await import("../src/db/client"));
  db = getDb().$client;
  const row = (id: string) => db.prepare("SELECT manager_id, former_manager_name FROM workspace_agents WHERE id=?").get(id) as { manager_id: string | null; former_manager_name: string | null };
  assert.equal(row(builder.id).manager_id, "sam", "creator in the workspace manages");
  assert.equal(row(scout.id).manager_id, null, "creator gone: paused");
  assert.equal(row(scout.id).former_manager_name, "Alex Chen");
  assert.equal(row(personal.id).manager_id, "rain", "personal agent keeps its member");

  closeDb();
  console.log("check-agent-managers: pass");
}

main().catch((error) => {
  console.error("check-agent-managers: fail -", error instanceof Error ? error.stack : error);
  process.exit(1);
});
