// Squads (agent org decision 6, plan items 23-25; design-final p22, p01/04).
// The leader must be a shared agent; a personal agent can't join. Assigning a task to a squad
// starts one run, the leader's. The leader's reply @mentions a member, whose run starts; the
// member finishes and the leader wakes. The 4th round between the same two members starts no run,
// the task is back with the leader and its manager is notified. A person's reply wakes the leader;
// its reply without a mention moves the task to review. 20 hand-offs in 24 hours stop the squad.
// Each agent keeps its own thread on a task, so work coming back resumes its own harness session.
// Runs the real API loop against a fake OpenAI-compatible server.
// Run: npx tsx scripts/check-squads.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-squads-check-"));
process.env.TACOS_SEED_DEMO = "0";
delete process.env.TACOS_SERVER_MODE;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: string, test: () => boolean, ms = 15_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (test()) return;
    await sleep(60);
  }
  assert.fail(`timed out waiting for ${what}`);
}

/** What each agent says. The leader's replies come from a queue the script fills. */
const leaderReplies: string[] = [];
const systems: { who: string; system: string }[] = [];
const server = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (req.url?.endsWith("/models")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "fake-model" }] }));
    return;
  }
  // An OpenAI-style service: adding the API asks /messages for Anthropic's format and gets nothing.
  if (req.url?.endsWith("/messages")) {
    res.writeHead(404).end();
    return;
  }
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { messages: { role: string; content: string }[] };
  const system = body.messages.filter((message) => message.role === "system").map((message) => message.content).join("\n");
  const who = system.includes("I am Triage") ? "Triage" : system.includes("I am Builder") ? "Builder" : "Scout";
  systems.push({ who, system });
  const text = who === "Triage" ? (leaderReplies.shift() ?? "Nothing to add.") : `${who} did its part.`;
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`
    + `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } })}\n\n`
    + "data: [DONE]\n\n");
  res.end();
});

async function main() {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const { getDb } = await import("../src/db/client");
  const agents = await import("../src/lib/workspace-agents");
  const lib = await import("../src/lib/issues");
  const hub = await import("../src/lib/runner/hub");
  const squads = await import("../src/lib/org/squads");
  const delegation = await import("../src/lib/agent-delegation");
  const threads = await import("../src/lib/agent-threads");
  const { ensurePersonalAgent } = await import("../src/lib/workspace-agents");
  const { saveModelEndpoint } = await import("../src/lib/model-keys");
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
  await saveModelEndpoint("owner", { label: "Fake", baseUrl, key: "fake-key", models: "" });

  const make = async (name: string, manager: string) => {
    const agent = await agents.createAgent({ workspaceId: "ws", userId: manager, name, source: "api", approval: "auto" });
    await agents.updateAgent({ workspaceId: "ws", userId: manager, agentId: agent.id, patch: { instructions: `I am ${name}.` } });
    return agent;
  };
  const triage = await make("Triage", "owner");
  const builder = await make("Builder", "alex");
  const scout = await make("Literature Scout", "sam");
  const scoutUser = (db.prepare("SELECT user_id FROM workspace_agents WHERE id=?").get(scout.id) as { user_id: string }).user_id;
  const builderUser = (db.prepare("SELECT user_id FROM workspace_agents WHERE id=?").get(builder.id) as { user_id: string }).user_id;
  const rainsAgent = await ensurePersonalAgent("ws", "rain");
  const rainsAgentUser = (db.prepare("SELECT user_id FROM workspace_agents WHERE id=?").get(rainsAgent.id) as { user_id: string }).user_id;

  // 1. Who leads and who can join.
  const members = [{ userId: builderUser, roleNote: "Code changes" }, { userId: scoutUser, roleNote: "Papers and changelog notes" }, { userId: "sam", roleNote: "Answers science questions" }];
  assert.throws(() => squads.createSquad("ws", "owner", { name: "Bad", leaderAgentId: rainsAgent.id, members }), (e: { status?: number }) => e.status === 400, "a personal agent can't lead");
  assert.throws(() => squads.createSquad("ws", "owner", { name: "Bad", leaderAgentId: triage.id, members: [...members, { userId: rainsAgentUser }] }),
    (e: { status?: number; message?: string }) => e.status === 400 && /Personal agents can’t join/.test(e.message ?? ""), "a personal agent can't join: 400");
  assert.throws(() => squads.createSquad("ws", "rain", { name: "Mine", leaderAgentId: triage.id, members }), (e: { status?: number }) => e.status === 403, "only an admin or the leader's manager");
  const squad = squads.createSquad("ws", "owner", {
    name: "Core Squad", description: "Release work for Core", leaderAgentId: triage.id, members,
    instructions: "Split release work by kind: code to Builder, reading and notes to Literature Scout.",
  });
  assert.deepEqual(squad.members.map((member) => [member.name, member.kind]), [["Builder", "agent"], ["Literature Scout", "agent"], ["Sam Rivera", "person"]]);

  // 2. Settings: one Activity row per real change; the same values again leave none.
  const input = {
    name: "Core Squad", description: "Release work for Core", leaderAgentId: triage.id, members,
    instructions: "Split release work by kind: code to Builder, reading and notes to Literature Scout. Ask Sam when a task needs a judgement about the science.",
  };
  squads.updateSquad("ws", "owner", squad.id, input);
  squads.updateSquad("ws", "owner", squad.id, input);
  const history = db.prepare("SELECT kind, data FROM squad_history WHERE squad_id=? ORDER BY rowid").all(squad.id) as { kind: string; data: string }[];
  assert.deepEqual(history.map((row) => row.kind), ["created", "instructions"]);
  assert.equal(JSON.parse(history[1].data).note, "Added: ask Sam when a task needs a judgement about the science");
  assert.throws(() => squads.updateSquad("ws", "alex", squad.id, input), (e: { status?: number }) => e.status === 403, "Builder's manager can't change Triage's squad");

  // 3. Assigning wakes only the leader; its reply hands the first part to Builder.
  const made = await lib.createIssue("ws", { title: "Reconcile token names", project: core.key }, { kind: "user", userId: "owner", displayName: "You" });
  const issueId = made.issue.id;
  const runs = () => db.prepare("SELECT a.name, r.status, r.review_status, r.thread_id FROM agent_runs r JOIN workspace_agents a ON a.id = r.agent_id WHERE r.issue_id = ? ORDER BY r.created_at, r.rowid").all(issueId) as
    { name: string; status: string; review_status: string | null; thread_id: string }[];
  leaderReplies.push(`@agent.${builder.id} rename the desktop tokens to match web.`);
  await squads.assignIssueToSquad("ws", "owner", issueId, squad.id);
  assert.equal(runs().length, 1, "one run on assignment");
  assert.equal(runs()[0].name, "Triage", "the leader's");
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM issue_assignees WHERE issue_id=?").get(issueId) as { n: number }).n, 0, "the squad is not an assignee");
  // Leader 1 -> Builder; Builder done -> leader 2 -> Scout (round 1); Scout done -> leader 3 -> Builder (2);
  // Builder done -> leader 4 -> Scout (3); Scout done -> leader 5 mentions Builder: the 4th round.
  leaderReplies.push(`@[Literature Scout] check the names against the design notes.`);
  leaderReplies.push(`@agent.${builder.id} two names still disagree; fix them.`);
  leaderReplies.push(`@[Literature Scout] check again.`);
  leaderReplies.push(`@Builder they still disagree.`);
  await until("the 4th round and its limit", () => !!db.prepare("SELECT 1 FROM events WHERE issue_id=? AND type='squad_handoff_limit'").get(issueId), 20_000);
  await until("every run finished", () => runs().every((run) => run.status === "done"));
  await sleep(300);
  assert.deepEqual(runs().map((run) => run.name), ["Triage", "Builder", "Triage", "Literature Scout", "Triage", "Builder", "Triage", "Literature Scout", "Triage"],
    "the 4th round starts no run for Builder");
  const limit = JSON.parse((db.prepare("SELECT data FROM events WHERE issue_id=? AND type='squad_handoff_limit'").get(issueId) as { data: string }).data);
  assert.equal(limit.detail, "Literature Scout and Builder went back and forth 3 times.");
  const notice = db.prepare("SELECT user_id, data FROM notifications WHERE type='squad_handoff_limit'").all() as { user_id: string; data: string }[];
  assert.deepEqual(notice.map((row) => row.user_id), ["owner"], "the leader's manager is notified");
  assert.ok(runs().every((run) => run.review_status === null), "hand-offs ask no one for review");
  assert.equal(squads.handoffsToday(squad.id), 4, "leader->Builder, then 3 rounds");

  // 4. The brief: the leader learns the members and their handles; members learn whose squad.
  const leaderSystem = systems.find((entry) => entry.who === "Triage")!.system;
  assert.ok(leaderSystem.includes("You lead Core Squad on this task. You route work and never do it yourself."));
  assert.ok(leaderSystem.includes("- Builder (@Builder): Code changes"));
  assert.ok(leaderSystem.includes("- Literature Scout (@[Literature Scout]): Papers and changelog notes"));
  assert.ok(leaderSystem.includes("- Sam Rivera (@sam): Answers science questions (a person; mentioning notifies them)"));
  assert.ok(leaderSystem.includes("Ask Sam when a task needs a judgement about the science."));
  const memberSystem = systems.find((entry) => entry.who === "Builder")!.system;
  assert.ok(memberSystem.includes("This task belongs to Core Squad; Triage leads it."));

  // 5. Each agent has its own thread on the task: work coming back resumes its own session.
  const threadOf = (name: string) => [...new Set(runs().filter((run) => run.name === name).map((run) => run.thread_id))];
  assert.equal(threadOf("Builder").length, 1, "Builder's two runs share one thread");
  assert.equal(threadOf("Triage").length, 1);
  assert.notEqual(threadOf("Builder")[0], threadOf("Literature Scout")[0], "Builder and Literature Scout do not share one");

  // 6. A person's reply wakes the leader; its reply without a mention moves the task to review.
  leaderReplies.push("Both names now follow the web tokens. Ready for review.");
  // Sam replies, but the run stays on the assigner's computer and thread.
  await lib.addComment("ws", issueId, "Keep the web names.", { kind: "user", userId: "sam", displayName: "Sam Rivera" });
  await until("the leader's closing run", () => runs().length === 10 && runs()[9].status === "done" && runs()[9].review_status === "pending");
  assert.equal((db.prepare("SELECT user_id FROM agent_runs WHERE issue_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(issueId) as { user_id: string }).user_id, "owner", "the woken run belongs to the assigner");
  assert.ok(db.prepare("SELECT 1 FROM events WHERE issue_id=? AND type='squad_to_review'").get(issueId), "moved to review");

  // 7. 20 hand-offs in 24 hours: the next one starts no run.
  const insert = db.prepare("INSERT INTO squad_handoffs (id, squad_id, issue_id, from_agent_id, to_agent_id, created_at) VALUES (?, ?, 'other', ?, ?, ?)");
  for (let i = squads.handoffsToday(squad.id); i < squads.DAILY_LIMIT; i++) insert.run(`h${i}`, squad.id, triage.id, builder.id, new Date().toISOString());
  const second = await lib.createIssue("ws", { title: "Collect changelog notes", project: core.key }, { kind: "user", userId: "owner", displayName: "You" });
  leaderReplies.push(`@agent.${builder.id} collect the notes.`);
  await squads.assignIssueToSquad("ws", "owner", second.issue.id, squad.id);
  await until("the daily limit", () => !!db.prepare("SELECT 1 FROM events WHERE issue_id=? AND type='squad_handoff_limit'").get(second.issue.id));
  await sleep(200);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE issue_id=?").get(second.issue.id) as { n: number }).n, 1, "only the leader ran");

  // 8. A harness agent picks up its own session when work comes back to it; another agent on the same task does not.
  // On a server: the run goes to the assigner's computer.
  process.env.TACOS_SERVER_MODE = "1";
  const codex = { id: "codex", label: "Codex", installed: true, binary: "codex", version: "0.166.0", ready: true, error: null, hint: null };
  await hub.recordRunnerStatus("owner", { harnesses: [codex], models: {}, skills: [], keyed: [], editModel: null, platform: "darwin" } as never);
  const coder = await agents.createAgent({ workspaceId: "ws", userId: "owner", name: "Coder", source: "harness", engine: "codex" });
  const helper = await agents.createAgent({ workspaceId: "ws", userId: "owner", name: "Helper", source: "harness", engine: "codex" });
  const third = await lib.createIssue("ws", { title: "Rename tokens", project: core.key }, { kind: "user", userId: "owner", displayName: "You" });
  const claim = async (agentId: string) => {
    await delegation.startAssignedRun({ workspaceId: "ws", issueId: third.issue.id, userId: "owner", agentId, assign: false });
    const claimed = await hub.claimRun("owner", AbortSignal.timeout(3000));
    assert.ok(claimed && claimed.payload.kind === "turn");
    db.prepare("UPDATE agent_runs SET status='done', finished_at=? WHERE id=?").run(new Date().toISOString(), claimed.id);
    return claimed.payload as import("../src/lib/runner/protocol").TurnPayload;
  };
  const first = await claim(coder.id);
  assert.equal(first.nativeSessionId, null);
  await threads.saveHarnessSession(first.threadId, "codex", "codex-session-1");
  // Only a completed turn marks what the session saw; an unmarked session is not resumed.
  const seen = (db.prepare("SELECT id FROM agent_messages WHERE thread_id=? AND content<>'' ORDER BY created_at, rowid LIMIT 1").get(first.threadId) as { id: string }).id;
  await threads.markHarnessSessionThrough(first.threadId, "codex", { sessionId: "codex-session-1", throughId: seen, contextDigest: "", scope: "owner" });
  const again = await claim(coder.id);
  assert.equal(again.nativeSessionId, "codex-session-1", "Coder resumes its session");
  assert.ok(again.prompt.resumeBody && !again.prompt.resumeBody.includes("Conversation so far:") && again.prompt.body.includes("Conversation so far:"),
    "the resumed run sends only what the session missed; the full history stays as the fallback body");
  assert.equal((await claim(helper.id)).nativeSessionId, null, "Helper starts its own");

  // 9. A leader can't be deleted while it leads; a person who leaves drops out; deleting keeps the tasks.
  await assert.rejects(agents.deleteAgent("ws", "owner", triage.id), (e: { status?: number }) => e.status === 409);
  await lib.removeMember("ws", "sam", "owner");
  assert.deepEqual(squads.getSquad("ws", squad.id).members.map((member) => member.name), ["Builder", "Literature Scout"]);
  squads.deleteSquad("ws", "owner", squad.id);
  assert.equal((db.prepare("SELECT squad_id FROM issues WHERE id=?").get(issueId) as { squad_id: string | null }).squad_id, null);
  assert.equal(squads.listSquads("ws").length, 0);

  server.close();
  console.log("check-squads: ok");
}

main().catch((error) => {
  console.error(error);
  server.close();
  process.exit(1);
});
