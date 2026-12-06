// The task panel's @ (design-final-20261204 p02/02–03). The @ menu lists shared agents (with
// their manager), squads (with their leader), people, and teammates' personal agents; it writes
// agents and squads by name. "@Builder" in a person's comment starts one Builder run without
// assigning it; "@[Core Squad]" wakes the leader; "@[Sam’s agent]" only notifies Sam. The panel's
// Activity reads each run on the task with its requester and the agent's manager.
// Run: npx tsx scripts/check-task-mentions.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-task-mentions-check-"));
process.env.TACOS_SEED_DEMO = "0";
process.env.TACOS_SERVER_MODE = "1";

async function main() {
  const { getDb, closeDb } = await import("../src/db/client");
  const agents = await import("../src/lib/workspace-agents");
  const lib = await import("../src/lib/issues");
  const hub = await import("../src/lib/runner/hub");
  const squads = await import("../src/lib/org/squads");
  const { mentionCandidates } = await import("../src/lib/org/assignees");
  const { taskRuns } = await import("../src/lib/org/task-runs");
  const { mentionText } = await import("../src/lib/mentions");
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
  await lib.setMembersSeeAllTasks("ws", true);
  const codex = { id: "codex", label: "Codex", installed: true, binary: "codex", version: "1", ready: true, error: null, hint: null };
  for (const user of ["owner", "sam", "alex"]) {
    await hub.recordRunnerStatus(user, { harnesses: [codex], models: {}, skills: [], keyed: [], editModel: null } as never);
  }
  const you = { kind: "user" as const, userId: "owner", displayName: "You" };
  const agentUser = (agentId: string) => (db.prepare("SELECT user_id FROM workspace_agents WHERE id=?").get(agentId) as { user_id: string }).user_id;
  const runs = (issueId: string) => db.prepare("SELECT agent_id, user_id, status FROM agent_runs WHERE issue_id=? ORDER BY created_at, rowid").all(issueId) as { agent_id: string; user_id: string; status: string }[];
  const assignees = (issueId: string) => (db.prepare("SELECT user_id FROM issue_assignees WHERE issue_id=?").all(issueId) as { user_id: string }[]).map((row) => row.user_id);

  const builder = await agents.createAgent({ workspaceId: "ws", userId: "alex", name: "Builder", source: "harness", engine: "codex" });
  const scout = await agents.createAgent({ workspaceId: "ws", userId: "sam", name: "Literature Scout", source: "harness", engine: "codex" });
  const triage = await agents.createAgent({ workspaceId: "ws", userId: "owner", name: "Triage", source: "harness", engine: "codex" });
  await agents.ensurePersonalAgent("ws", "owner");
  await agents.ensurePersonalAgent("ws", "sam");
  squads.createSquad("ws", "owner", { name: "Core Squad", leaderAgentId: triage.id, members: [{ userId: agentUser(builder.id) }, { userId: agentUser(scout.id) }] });

  // 1. The @ menu: shared agents with their manager, the squad with its leader, people, teammates' agents.
  const menu = mentionCandidates("ws", "owner");
  assert.deepEqual(menu.sharedAgents.map((a) => `${a.name}: ${a.note}`), ["Builder: Managed by Alex Chen", "Literature Scout: Managed by Sam Rivera", "Triage: Managed by you"]);
  assert.deepEqual(menu.squads.map((s) => `${s.name}: ${s.note}`), ["Core Squad: Leader Triage"]);
  assert.deepEqual(menu.people.map((p) => p.name), ["Sam Rivera", "Alex Chen"], "people, without you");
  assert.deepEqual(menu.personalAgents.map((a) => `${a.name}: ${a.note}`), ["Sam’s agent: Notifies Sam, no run"]);
  assert.equal(mentionText("Literature Scout"), "@[Literature Scout]", "a name with a space is written in brackets");

  // 2. "@Builder" by name: one run on the commenter's computer, the assignee stays.
  const { issue: task } = await lib.createIssue("ws", { title: "Fix issue list scroll jitter", project: project.key, assigneeIds: ["sam"] }, you);
  await lib.addComment("ws", task.id, "@Builder find what shifts the list when a task arrives and propose a fix.", you);
  assert.deepEqual(runs(task.id).map((r) => [r.agent_id, r.user_id, r.status]), [[builder.id, "owner", "queued"]], "the @ started one Builder run");
  assert.deepEqual(assignees(task.id), ["sam"], "Sam stays the assignee");
  await lib.addComment("ws", task.id, "@Builder and the second list too", you);
  assert.equal(runs(task.id).length, 1, "a second @ while it works adds nothing");
  // "@[Literature Scout]" works the same way.
  await lib.addComment("ws", task.id, "@[Literature Scout] find the paper on virtual lists", you);
  assert.deepEqual(runs(task.id).map((r) => r.agent_id), [builder.id, scout.id]);

  // 3. The panel reads the runs with the requester and the manager.
  const panel = taskRuns(task.id);
  assert.deepEqual(panel.map((r) => [r.agentName, r.requesterName, r.managerName, r.personal]), [["Builder", "You", "Alex Chen", false], ["Literature Scout", "You", "Sam Rivera", false]]);

  // 4. "@[Sam’s agent]": Sam gets the notice, no run starts.
  const before = runs(task.id).length;
  db.prepare("DELETE FROM notifications").run();
  await lib.addComment("ws", task.id, "@[Sam’s agent] can you look at this?", you);
  assert.equal(runs(task.id).length, before, "a teammate's agent does not run");
  const notice = db.prepare("SELECT data FROM notifications WHERE user_id='sam' AND type='mentioned'").get() as { data: string } | undefined;
  assert.ok(notice && JSON.parse(notice.data).agentName, "Sam hears that someone mentioned his agent");

  // 5. "@[Core Squad]": the leader wakes, once, without joining the assignees.
  const { issue: other } = await lib.createIssue("ws", { title: "Route the release checklist", project: project.key, assigneeIds: ["owner"] }, you);
  await lib.addComment("ws", other.id, "@[Core Squad] who can take this?", you);
  assert.deepEqual(runs(other.id).map((r) => r.agent_id), [triage.id], "the leader runs");
  assert.ok(!assignees(other.id).includes(agentUser(triage.id)), "the leader is not assigned");
  await lib.addComment("ws", other.id, "@[Core Squad] again", you);
  assert.equal(runs(other.id).length, 1, "not twice while it works");

  closeDb();
  console.log("check-task-mentions: pass (@ menu groups and notes, @Builder by name runs once without assigning, @[Literature Scout], runs for Activity, @[Sam’s agent] notifies only, @[Core Squad] wakes the leader)");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
