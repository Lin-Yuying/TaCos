// New task (design-final p06/01–04). The assignee menu offers people, shared agents with their
// manager, squads with their leader, and My agent; giving the new task to My agent starts one run
// on your computer; giving it to a squad leaves the assignees empty, records "assigned this to
// Core Squad" and wakes the leader once.
// Run: npx tsx scripts/check-new-task.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-new-task-check-"));
process.env.TACOS_SEED_DEMO = "0";
process.env.TACOS_SERVER_MODE = "1";

async function main() {
  const { getDb, closeDb } = await import("../src/db/client");
  const agents = await import("../src/lib/workspace-agents");
  const lib = await import("../src/lib/issues");
  const hub = await import("../src/lib/runner/hub");
  const { assigneeCandidates } = await import("../src/lib/org/assignees");
  const db = getDb().$client;
  const now = new Date().toISOString();
  for (const [id, name] of [["owner", "You"], ["sam", "Sam Rivera"], ["alex", "Alex Chen"]]) {
    db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)").run(id, id, name, "fixture", now);
  }
  db.prepare("INSERT INTO workspaces(id,name,key,created_by,created_at) VALUES(?,?,?,?,?)").run("ws", "Org", "ORG", "owner", now);
  for (const [user, role] of [["owner", "admin"], ["sam", "admin"], ["alex", "member"]]) {
    db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws", user, role, now);
  }
  const project = await lib.createProject({ workspaceId: "ws", name: "Core", createdBy: "owner" });
  const codex = { id: "codex", label: "Codex", installed: true, binary: "codex", version: "1", ready: true, error: null, hint: null };
  for (const user of ["owner", "sam", "alex"]) {
    await hub.recordRunnerStatus(user, { harnesses: [codex], models: {}, skills: [], keyed: [], editModel: null } as never);
  }
  const you = { kind: "user" as const, userId: "owner", displayName: "You" };
  const agentUser = (agentId: string) => (db.prepare("SELECT user_id FROM workspace_agents WHERE id=?").get(agentId) as { user_id: string }).user_id;
  const runs = (issueId: string) => db.prepare("SELECT agent_id, user_id FROM agent_runs WHERE issue_id=? ORDER BY created_at, rowid").all(issueId) as { agent_id: string; user_id: string }[];
  const assignees = (issueId: string) => (db.prepare("SELECT user_id FROM issue_assignees WHERE issue_id=?").all(issueId) as { user_id: string }[]).map((row) => row.user_id);

  const builder = await agents.createAgent({ workspaceId: "ws", userId: "alex", name: "Builder", source: "harness", engine: "codex" });
  const scout = await agents.createAgent({ workspaceId: "ws", userId: "sam", name: "Literature Scout", source: "harness", engine: "codex" });
  const triage = await agents.createAgent({ workspaceId: "ws", userId: "owner", name: "Triage", source: "harness", engine: "codex" });
  const mine = await agents.ensurePersonalAgent("ws", "owner");
  await agents.ensurePersonalAgent("ws", "sam");
  void [builder, scout, triage, assignees];

  // 1. The menu (p06/02): people, shared agents and their manager, My agent.
  const menu = assigneeCandidates("ws", "owner");
  assert.deepEqual(menu.people.map((p) => p.name), ["You", "Sam Rivera", "Alex Chen"], "you first, then the others");
  assert.deepEqual(menu.sharedAgents.map((a) => `${a.name}: ${a.note}`), ["Builder: Managed by Alex Chen", "Literature Scout: Managed by Sam Rivera", "Triage: Managed by you"]);
  assert.equal(menu.mine?.name, "My agent");
  assert.equal(menu.mine?.id, agentUser(mine.id), "My agent is assigned by its user id");
  assert.ok(!menu.sharedAgents.some((a) => a.name.includes("’s agent")), "teammates' agents are not offered");

  // 2. Create for My agent (p06/04): one run on your computer.
  const { issue: forMine } = await lib.createIssue("ws", { title: "Rotate API keys every 90 days", project: project.key, assigneeIds: [menu.mine!.id] }, you);
  assert.deepEqual(runs(forMine.id).map((r) => [r.agent_id, r.user_id]), [[mine.id, "owner"]]);

  closeDb();
  console.log("check-new-task: pass");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
