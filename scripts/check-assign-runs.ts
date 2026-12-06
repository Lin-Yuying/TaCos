// Assigning is delegating (design-final-20261204 p02/01–03, p05; plan items 18, 19).
// An agent is an assignee like a person. Adding one starts a run (queued on the member's
// computer); taking it off cancels that run. @-mentioning a shared agent in a comment runs it
// once, and a second @ while it works adds nothing. Someone else's personal agent cannot be
// given work (403). The old issues.delegated_* columns are backfilled into the assignees.
// Run: npx tsx scripts/check-assign-runs.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-assign-runs-check-"));
process.env.TACOS_SEED_DEMO = "0";
process.env.TACOS_SERVER_MODE = "1";

async function main() {
  const { getDb, closeDb } = await import("../src/db/client");
  const agents = await import("../src/lib/workspace-agents");
  const lib = await import("../src/lib/issues");
  const hub = await import("../src/lib/runner/hub");
  const managers = await import("../src/lib/org/managers");
  let db = getDb().$client;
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
  // Each person's computer is online with Codex ready, so a harness agent's run queues there.
  const codex = { id: "codex", label: "Codex", installed: true, binary: "codex", version: "1", ready: true, error: null, hint: null };
  for (const user of ["owner", "sam", "alex"]) {
    await hub.recordRunnerStatus(user, { harnesses: [codex], models: {}, skills: [], keyed: [], editModel: null } as never);
  }
  const you = { kind: "user" as const, userId: "owner", displayName: "You" };
  const sam = { kind: "user" as const, userId: "sam", displayName: "Sam Rivera" };
  const code = async (fn: () => unknown) => {
    try { await fn(); return 200; } catch (error) { return (error as { status?: number }).status ?? 500; }
  };
  const agentUser = (agentId: string) => (db.prepare("SELECT user_id FROM workspace_agents WHERE id=?").get(agentId) as { user_id: string }).user_id;
  const runs = (issueId: string) => db.prepare("SELECT agent_id, user_id, status FROM agent_runs WHERE issue_id=? ORDER BY created_at, rowid").all(issueId) as { agent_id: string; user_id: string; status: string }[];
  const assignees = (issueId: string) => (db.prepare("SELECT user_id FROM issue_assignees WHERE issue_id=?").all(issueId) as { user_id: string }[]).map((row) => row.user_id);

  const builder = await agents.createAgent({ workspaceId: "ws", userId: "alex", name: "Builder", source: "harness", engine: "codex" });
  const builderUser = agentUser(builder.id);
  const mine = await agents.ensurePersonalAgent("ws", "owner");
  const samsAgent = await agents.ensurePersonalAgent("ws", "sam");

  // 1. Assigning a shared agent at creation: one queued run, asked by you, for its manager's computer.
  const { issue: one } = await lib.createIssue("ws", { title: "Write the brief", project: project.key, assigneeIds: ["owner", builderUser] }, you);
  const list = runs(one.id);
  assert.equal(list.length, 1, "one run");
  assert.deepEqual([list[0].agent_id, list[0].user_id, list[0].status], [builder.id, "owner", "queued"]);
  const [listed] = await lib.listIssues("ws", { ids: [one.id] });
  assert.equal(listed.delegatedAgentId, builder.id, "the task names its agent");
  assert.equal(listed.delegationStatus, "queued");
  assert.equal(listed.assignees.find((a) => a.id === builderUser)?.kind, "agent", "the agent shows among the assignees");
  assert.ok((await lib.listIssues("ws", { delegatedAgentId: builder.id })).some((row) => row.id === one.id), "per-agent filter");
  assert.equal((db.prepare("SELECT count(*) AS n FROM notifications WHERE user_id=?").get(builderUser) as { n: number }).n, 0, "an agent gets no notice");
  assert.equal(await hub.claimRun("owner", AbortSignal.timeout(300)), null, "your computer does not take a shared agent's run");
  const oneRun = (db.prepare("SELECT id FROM agent_runs WHERE issue_id=?").get(one.id) as { id: string }).id;
  const onAlex = await hub.claimRun("alex", AbortSignal.timeout(3000));
  assert.equal(onAlex?.id, oneRun, "the manager's computer takes it (design-final p23/01)");
  const held = db.prepare("SELECT user_id, runner_user_id FROM agent_runs WHERE id=?").get(oneRun) as { user_id: string; runner_user_id: string };
  assert.deepEqual([held.user_id, held.runner_user_id], ["owner", "alex"], "asked by you, running on Alex's computer");
  assert.ok(await hub.ownsRun("alex", oneRun), "Alex's computer reports on it");
  assert.ok(!(await hub.ownsRun("owner", oneRun)), "your computer does not");

  // 2. Taking the agent off cancels its run; the task no longer names it.
  await lib.updateIssue("ws", one.id, { assigneeIds: ["owner"] }, you);
  assert.deepEqual(runs(one.id).map((row) => row.status), ["cancelled"]);
  assert.equal((await lib.listIssues("ws", { ids: [one.id] }))[0].delegatedAgentId, null);

  // 3. Assigning through the panel checkbox starts a run again.
  await lib.changeIssueCollection("ws", one.id, { kind: "assignee", value: builderUser, selected: true }, you);
  assert.deepEqual(runs(one.id).map((row) => row.status), ["cancelled", "queued"]);
  assert.ok(await hub.claimRun("alex", AbortSignal.timeout(3000)), "that run goes to Alex's computer too");

  // 4. Someone else's personal agent: 403 on create, update, bulk and the checkbox. Your own: a run.
  const samsUser = agentUser(samsAgent.id);
  assert.equal(await code(() => lib.createIssue("ws", { title: "x", project: project.key, assigneeIds: [samsUser] }, you)), 403);
  assert.equal(await code(() => lib.updateIssue("ws", one.id, { assigneeIds: ["owner", samsUser] }, you)), 403);
  assert.equal(await code(() => lib.bulkUpdateIssues("ws", [one.id], { assigneeIds: [samsUser] }, you)), 403);
  assert.equal(await code(() => lib.changeIssueCollection("ws", one.id, { kind: "assignee", value: samsUser, selected: true }, you)), 403);
  assert.equal(await code(() => lib.createIssue("ws", { title: "x", project: project.key, assigneeIds: ["not-a-member"] }, you)), 400);
  const { issue: two } = await lib.createIssue("ws", { title: "Sort the notes", project: project.key, assigneeIds: [agentUser(mine.id)] }, you);
  assert.deepEqual(runs(two.id).map((row) => [row.agent_id, row.user_id, row.status]), [[mine.id, "owner", "queued"]], "your own agent runs for you");
  assert.equal(await hub.claimRun("alex", AbortSignal.timeout(300)), null, "a personal agent's run stays on its member's computer");
  assert.equal(await code(() => lib.createIssue("ws", { title: "Sam's", project: project.key, assigneeIds: [samsUser] }, sam)), 200, "Sam may assign his own");

  // 5. @ a shared agent in a comment: one run, no assignment; a second @ while it works adds nothing.
  const { issue: three } = await lib.createIssue("ws", { title: "Check the sources", project: project.key, assigneeIds: ["sam"] }, you);
  await lib.addComment("ws", three.id, `@agent.${builder.id} please look`, sam);
  assert.equal(runs(three.id).length, 1, "the @ started one run");
  assert.equal(runs(three.id)[0].user_id, "sam", "asked by the commenter");
  assert.ok(!assignees(three.id).includes(builderUser), "the @ does not assign");
  await lib.addComment("ws", three.id, `@agent.${builder.id} and again`, you);
  assert.equal(runs(three.id).length, 1, "a second @ while it works adds nothing");
  // @ someone's personal agent notifies that person and starts nothing.
  await lib.addComment("ws", three.id, `@agent.${samsAgent.id} fyi`, you);
  assert.equal(runs(three.id).length, 1);

  // 6. A paused shared agent (its manager left) still takes the assignment; the run waits queued.
  await lib.removeMember("ws", "alex", "owner");
  const { issue: four } = await lib.createIssue("ws", { title: "Wait for a manager", project: project.key, assigneeIds: [builderUser] }, you);
  assert.deepEqual(runs(four.id).map((row) => row.status), ["queued"], "queued while paused");
  // Only that run is left in your computer's queue: the computer does not take it while paused.
  db.prepare("UPDATE agent_runs SET status='cancelled' WHERE issue_id<>? AND status IN ('queued','running')").run(four.id);
  assert.equal(await hub.claimRun("owner", AbortSignal.timeout(300)), null, "a paused agent's run is not taken");
  managers.setAgentManager("ws", "owner", builder.id, "owner");
  const claimed = await hub.claimRun("owner", AbortSignal.timeout(3000));
  assert.equal(claimed?.id, (db.prepare("SELECT id FROM agent_runs WHERE issue_id=?").get(four.id) as { id: string }).id, "with a manager again, the computer takes it");

  // 7. The old columns: a database from before keeps its delegated agent as an assignee.
  const { issue: five } = await lib.createIssue("ws", { title: "Old delegation", project: project.key, assigneeIds: ["owner"] }, you);
  db.exec("ALTER TABLE issues ADD COLUMN delegated_agent_id TEXT; ALTER TABLE issues ADD COLUMN delegated_by TEXT; ALTER TABLE issues ADD COLUMN delegated_at TEXT; ALTER TABLE issues ADD COLUMN delegation_status TEXT; ALTER TABLE issues ADD COLUMN delegation_run_id TEXT");
  db.prepare("UPDATE issues SET delegated_agent_id=?, delegation_status='review' WHERE id=?").run(builder.id, five.id);
  closeDb();
  db = getDb().$client;
  assert.ok(assignees(five.id).includes(builderUser), "backfilled into the assignees");
  const columns = (db.prepare("PRAGMA table_info(issues)").all() as { name: string }[]).map((row) => row.name);
  assert.ok(!columns.some((name) => name.startsWith("delegat")), "the old columns are gone");

  console.log("check-assign-runs: pass (assign → one queued run on the manager's computer, unassign cancels, checkbox, personal agent 403, @ runs once without assigning, paused queues, backfill)");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
