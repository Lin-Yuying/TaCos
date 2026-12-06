// A shared agent's page (design-final-20261204 p23/02, p23/03, p23/08-10). Edits to an agent
// leave one Activity row per real change ("Was: Every write asks", "Added: never touch the
// database migrations"); saving the same values again leaves none. The manager's standing
// instructions open the run brief. Approving a run records who approved it. The Runs list
// counts tokens and leaves out runs on tasks the viewer cannot see. Choose new manager resumes
// the runs that waited.
// Run: npx tsx scripts/check-agent-page.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-agent-page-check-"));
process.env.TACOS_SEED_DEMO = "0";
process.env.TACOS_SERVER_MODE = "1";

async function main() {
  const { getDb } = await import("../src/db/client");
  const agents = await import("../src/lib/workspace-agents");
  const lib = await import("../src/lib/issues");
  const hub = await import("../src/lib/runner/hub");
  const skills = await import("../src/lib/org/skills");
  const managers = await import("../src/lib/org/managers");
  const delegation = await import("../src/lib/agent-delegation");
  const page = await import("../src/lib/org/agent-page");
  const { agentHistory } = await import("../src/lib/org/agent-history");
  const { teamOverview } = await import("../src/lib/org/team");
  const db = getDb().$client;
  const now = new Date().toISOString();
  for (const [id, name] of [["owner", "You"], ["sam", "Sam Rivera"], ["alex", "Alex Chen"], ["rain", "Rain Lam"]]) {
    db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)").run(id, id, name, "fixture", now);
  }
  db.prepare("INSERT INTO workspaces(id,name,key,created_by,created_at) VALUES(?,?,?,?,?)").run("ws", "Org", "ORG", "owner", now);
  for (const [user, role] of [["owner", "admin"], ["sam", "admin"], ["alex", "member"], ["rain", "member"]]) {
    db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws", user, role, now);
  }
  const core = await lib.createProject({ workspaceId: "ws", name: "Core", createdBy: "owner" });
  await lib.setMembersSeeAllTasks("ws", true);
  const codex = { id: "codex", label: "Codex", installed: true, binary: "codex", version: "0.166.0", ready: true, error: null, hint: null };
  const models = { codex: [{ slug: "gpt-6-luna", label: "GPT-6 Luna", description: "", defaultEffort: "medium", efforts: [], priority: 0 }] };
  for (const user of ["alex", "sam"]) {
    await hub.recordRunnerStatus(user, { harnesses: [codex], models, skills: [], keyed: [], editModel: null, platform: "darwin" } as never);
  }

  // 1. Creating, then editing, leaves one row per change; saving the same values leaves none.
  const builder = await agents.createAgent({ workspaceId: "ws", userId: "alex", name: "Builder", source: "harness", engine: "codex" });
  const builderUser = (db.prepare("SELECT user_id FROM workspace_agents WHERE id=?").get(builder.id) as { user_id: string }).user_id;
  await agents.updateAgent({ workspaceId: "ws", userId: "alex", agentId: builder.id, patch: { approval: "auto", model: "gpt-6-luna", instructions: "Work in the TaCos repo." } });
  await agents.updateAgent({ workspaceId: "ws", userId: "alex", agentId: builder.id, patch: { instructions: "Work in the TaCos repo. Never touch the database migrations." } });
  await agents.updateAgent({ workspaceId: "ws", userId: "alex", agentId: builder.id, patch: { approval: "auto", model: "gpt-6-luna" } });
  const history = agentHistory(builder.id);
  assert.deepEqual(history.map((entry) => entry.kind), ["instructions", "instructions", "approval", "model", "created"], "one row per real change, newest first");
  assert.deepEqual(history.find((entry) => entry.kind === "approval")?.data, { from: "ask", to: "auto" }, "Was: Every write asks");
  assert.equal(history[0].data.note, "Added: never touch the database migrations");
  assert.equal(history[1].data.note, "Added instructions");
  assert.equal(history.at(-1)?.actor?.displayName, "Alex Chen");

  // 2. Skills: a mount, a switch turned off, the same switch again (no row), a skill taken off.
  skills.createSkill("ws", "alex", { name: "Run the test suite", description: "Runs npm test", files: [{ path: "SKILL.md", body: "Run npm test." }] }, [builder.id]);
  const licenses = skills.createSkill("ws", "alex", { name: "Check dependency licenses", description: "Flags GPL", files: [{ path: "SKILL.md", body: "Check." }] }, [builder.id]);
  skills.setSkillMountEnabled("ws", "alex", builder.id, licenses.id, false);
  skills.setSkillMountEnabled("ws", "alex", builder.id, licenses.id, false);
  const kinds = agentHistory(builder.id).map((entry) => entry.kind);
  assert.deepEqual(kinds.slice(0, 3), ["skill_off", "skill_mounted", "skill_mounted"], "the second off is not a change");
  assert.deepEqual((await page.agentSetup("ws", "alex", builder.id))?.mounts.map((mount) => [mount.name, mount.enabled]),
    [["Run the test suite", true], ["Check dependency licenses", false]], "mounts in the order they were mounted");

  // 3. The Team list says how it runs; the setup says where and with which model.
  const listed = teamOverview("ws").agents.find((agent) => agent.id === builder.id);
  assert.equal(listed?.skills, 2);
  assert.equal(listed?.device, "Mac");
  assert.equal(listed?.place, "runner-online");
  const setup = await page.agentSetup("ws", "owner", builder.id);
  assert.equal(setup?.place?.device, "Mac");
  assert.equal(setup?.place?.harness, "Codex 0.166.0");
  assert.deepEqual(setup?.models.map((model) => model.label), ["GPT-6 Luna"]);
  assert.equal(setup?.isAdmin, true);
  assert.equal((await page.agentSetup("ws", "rain", builder.id))?.isAdmin, false);
  assert.equal((await page.agentSetup("ws", "owner", ""))?.agent.managerId, "owner", "New agent starts managed by the viewer");

  // 4. A run starts with the manager's instructions at the top of its brief.
  const claim = async (title: string, projectKey = core.key) => {
    db.prepare("UPDATE agent_runs SET status='cancelled' WHERE status IN ('queued','running')").run();
    const made = await lib.createIssue("ws", { title, project: projectKey, assigneeIds: [builderUser] }, { kind: "user", userId: "alex", displayName: "Alex Chen" });
    const claimed = await hub.claimRun("alex", AbortSignal.timeout(3000));
    assert.ok(claimed && claimed.payload.kind === "turn", `the computer takes "${title}"`);
    return { issue: made.issue, run: claimed.id, payload: claimed.payload as import("../src/lib/runner/protocol").TurnPayload };
  };
  const first = await claim("Add rate limit headers");
  assert.ok(first.payload.prompt.system.includes("Instructions from your manager:\nWork in the TaCos repo. Never touch the database migrations."), "instructions in the brief");

  // 5. Approving the run records who approved it; the Runs list shows tokens and the reviewer.
  db.prepare("UPDATE agent_runs SET status='done', review_status='pending', finished_at=? WHERE id=?").run(new Date(Date.now() + 9 * 60_000).toISOString(), first.run);
  db.prepare(`INSERT INTO agent_usage(id,workspace_id,run_id,issue_id,agent_id,user_id,engine,input_tokens,output_tokens,duration_ms,created_at)
    VALUES('u1','ws',?,?,?,'alex','codex',80000,8000,540000,?)`).run(first.run, first.issue.id, builder.id, now);
  await delegation.reviewDelegation({ workspaceId: "ws", issueId: first.issue.id, userId: "alex", action: "approve" });
  assert.equal((db.prepare("SELECT reviewed_by FROM agent_runs WHERE id=?").get(first.run) as { reviewed_by: string }).reviewed_by, "alex");
  let runs = await page.agentRuns("ws", "owner", builder.id);
  assert.equal(runs.total, 1);
  assert.equal(runs.runs[0].tokens, 88000);
  assert.equal(runs.runs[0].durationMs, 540000);
  assert.equal(runs.runs[0].reviewer?.displayName, "Alex Chen");

  // 6. A run on a task in a project the viewer is not in is left out for them.
  await lib.setMembersSeeAllTasks("ws", false);
  const field = await lib.createProject({ workspaceId: "ws", name: "Field Study", createdBy: "alex" });
  await claim("Retry flaky MCP calls", field.key);
  runs = await page.agentRuns("ws", "rain", builder.id);
  assert.ok(!runs.runs.some((run) => run.title === "Retry flaky MCP calls"), "rain cannot see the Field Study task");
  assert.ok((await page.agentRuns("ws", "alex", builder.id)).runs.some((run) => run.title === "Retry flaky MCP calls"), "alex, in Field Study, can");

  // 7. The manager leaves: the agent pauses, a new task waits; Choose new manager starts it.
  db.prepare("UPDATE agent_runs SET status='cancelled' WHERE status IN ('queued','running')").run();
  await lib.setMembersSeeAllTasks("ws", true);
  db.prepare("UPDATE workspace_agents SET manager_id=NULL, former_manager_id='alex', former_manager_name='Alex Chen', manager_left_at=? WHERE id=?").run(now, builder.id);
  await lib.createIssue("ws", { title: "Draft the API changelog", project: core.key, assigneeIds: [builderUser] }, { kind: "user", userId: "owner", displayName: "You" });
  const paused = await page.agentSetup("ws", "owner", builder.id);
  assert.equal(paused?.agent.managerId, null);
  assert.equal(paused?.waiting, 1, "1 waiting task starts after you confirm");
  assert.equal(paused?.place?.userId, "alex", "Runs on: the computer that left with Alex");
  assert.equal(teamOverview("ws").agents.find((agent) => agent.id === builder.id)?.place, "paused");
  managers.setAgentManager("ws", "owner", builder.id, "sam");
  assert.equal(await delegation.resumeWaitingRuns(builder.id), 1, "the waiting task starts");
  const after = agentHistory(builder.id)[0];
  assert.equal(after.kind, "manager");
  assert.equal(after.data.to, "sam");
  managers.setAgentManager("ws", "owner", builder.id, "sam");
  assert.equal(agentHistory(builder.id)[0].id, after.id, "the same manager again is not a change");

  console.log("check-agent-page: ok");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
