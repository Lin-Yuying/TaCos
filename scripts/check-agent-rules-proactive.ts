// Plan items 10–12 (design-final p16/04–05, p04/02–03, p01/01), on a real database and the real
// tool route:
// 10. Rules: Deny refuses the tool; deleting asks even when set to Allow; Ask asks in Full; a
//     comment asks by default; only the person sets their agent's rules.
// 11. Proactive mode: off by default; a wake-up queues one read-only run; in it every write but
//     memory and suggestions is refused; a second wake-up within the hour starts nothing; a
//     suggestion lands in the Inbox; "Let it do it" starts one ordinary run; the watchdog keeps a
//     run that keeps sending events and stops a silent one.
// 12. Stop ends a run as cancelled; an instruction before the turn started is refused; once the
//     computer says the turn takes one it goes out on the next check, once.
// Run: npx tsx scripts/check-agent-rules-proactive.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-rules-proactive-check-"));
process.env.TACOS_SEED_DEMO = "0";
process.env.TACOS_SERVER_MODE = "1";

async function main() {
  const { getDb, closeDb } = await import("../src/db/client");
  const agents = await import("../src/lib/workspace-agents");
  const lib = await import("../src/lib/issues");
  const hub = await import("../src/lib/runner/hub");
  const rules = await import("../src/lib/org/tool-rules");
  const proactive = await import("../src/lib/org/proactive");
  const control = await import("../src/lib/org/run-control");
  const { decideToolApproval } = await import("../src/lib/agent-tool-policy");
  const { AGENT_TOOLS } = await import("../src/lib/agent-tools");
  const { POST } = await import("../src/app/api/agent/tools/route");
  const { issueAgentToolGrant } = await import("../src/lib/agent-sessions");
  const { guardTurn } = await import("../src/lib/harness/watchdog");
  const db = getDb().$client;
  const now = new Date().toISOString();
  for (const [id, name] of [["owner", "You"], ["sam", "Sam Rivera"]]) {
    db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)").run(id, id, name, "fixture", now);
  }
  db.prepare("INSERT INTO workspaces(id,name,key,created_by,created_at) VALUES(?,?,?,?,?)").run("ws", "Org", "ORG", "owner", now);
  for (const [user, role] of [["owner", "admin"], ["sam", "admin"]]) {
    db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws", user, role, now);
  }
  const project = await lib.createProject({ workspaceId: "ws", name: "Core", createdBy: "owner" });
  const codex = { id: "codex", label: "Codex", installed: true, binary: "codex", version: "1", ready: true, error: null, hint: null };
  await hub.recordRunnerStatus("owner", { harnesses: [codex], models: {}, skills: [], keyed: [], editModel: null } as never);
  const you = { kind: "user" as const, userId: "owner", displayName: "You" };
  const sam = { kind: "user" as const, userId: "sam", displayName: "Sam Rivera" };
  const mine = await agents.ensurePersonalAgent("ws", "owner");
  const tool = (name: string) => AGENT_TOOLS.find((one) => one.name === name)!;
  const grant = (approval: "ask" | "auto" | "full", readOnly = false) => ({ approval, autoApproveTurn: false, autoApproveTools: [], neverAutoApproveTools: ["delete_task", "forget_memory"], readOnly });

  // --- 10. Rules ---------------------------------------------------------------------------
  const thread = db.prepare("INSERT INTO agent_threads(id,workspace_id,project_id,title,engine,model,effort,approval,visibility,agent_id,created_by,created_at,updated_at) VALUES('t-chat','ws',?,'','codex','','','full','private',?,'owner',?,?)");
  thread.run(project.id, mine.id, now, now);
  assert.deepEqual(rules.toolRulesForThread("t-chat").add_comment, "ask", "a comment asks by default: it reaches other people");
  assert.equal(rules.toolRulesForThread("t-chat").create_tasks, undefined, "a group with no rule follows the approval mode");
  rules.setToolRule("ws", "owner", mine.id, "tasks", "deny");
  rules.setToolRule("ws", "owner", mine.id, "docs", "ask");
  assert.throws(() => rules.setToolRule("ws", "sam", mine.id, "tasks", "allow"), /Only you set the rules/, "Sam cannot set my agent's rules");
  const ruleMap = rules.toolRulesForThread("t-chat");
  assert.equal(decideToolApproval(tool("create_tasks"), grant("full"), ruleMap), "deny", "Deny refuses, even in Full");
  assert.equal(decideToolApproval(tool("edit_doc"), grant("full"), ruleMap), "confirm", "Ask asks, even in Full");
  assert.equal(decideToolApproval(tool("add_comment"), grant("full"), ruleMap), "confirm", "comment asks by default in Full");
  assert.equal(decideToolApproval(tool("delete_task"), grant("full"), { ...ruleMap, delete_task: "allow" }), "confirm", "deleting asks even when allowed");
  rules.setToolRule("ws", "owner", mine.id, "comments", "allow");
  assert.equal(decideToolApproval(tool("add_comment"), grant("ask"), rules.toolRulesForThread("t-chat")), "run", "Allow runs in Ask");
  assert.equal(decideToolApproval(tool("get_task"), grant("ask"), ruleMap), "run", "reading always runs");
  // Through the route: Deny comes back as an error the agent reads, and nothing is created.
  const chatGrant = issueAgentToolGrant({ threadId: "t-chat", workspaceId: "ws", projectId: project.id, projectKey: project.key, userId: "owner", approval: "full", autoApproveTools: [], neverAutoApproveTools: ["delete_task", "forget_memory"] });
  const call = (token: string, name: string, args: Record<string, unknown>) => POST(new Request("http://x/api/agent/tools", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ name, arguments: args }) }));
  const refused = await (await call(chatGrant.token, "create_tasks", { workspace: "ORG", project: project.key, tasks: [{ title: "Should not exist" }] })).json() as { isError?: boolean; content: { text: string }[] };
  assert.ok(refused.isError && /rules do not allow/.test(refused.content[0].text), JSON.stringify(refused));
  assert.equal(db.prepare("SELECT count(*) FROM issues WHERE title='Should not exist'").pluck().get(), 0);
  // A shared agent's thread has no rules.
  const shared = await agents.createAgent({ workspaceId: "ws", userId: "owner", name: "Triage", source: "harness", engine: "codex" });
  db.prepare("INSERT INTO agent_threads(id,workspace_id,project_id,title,engine,model,effort,approval,visibility,agent_id,created_by,created_at,updated_at) VALUES('t-shared','ws',?,'','codex','','','full','private',?,'owner',?,?)").run(project.id, shared.id, now, now);
  assert.deepEqual(rules.toolRulesForThread("t-shared"), {}, "rules are only for a personal agent");

  // --- 11. Proactive mode --------------------------------------------------------------------
  const { issue: task } = await lib.createIssue("ws", { title: "Clean up the permit tracker", project: project.key, assigneeIds: ["owner"] }, you);
  const proactiveRuns = () => db.prepare("SELECT id, status, payload FROM agent_runs WHERE agent_id=? AND proactive='check' ORDER BY rowid").all(mine.id) as { id: string; status: string; payload: string }[];
  assert.equal(proactive.proactiveSettings("ws", "owner").on, false, "off by default");
  await lib.addComment("ws", task.id, "Did the site C permit come through?", sam);
  assert.equal(proactiveRuns().length, 0, "off: Sam's comment wakes nothing");
  await proactive.setProactiveSettings("ws", "owner", { on: true, perHour: 1 });
  await assert.rejects(proactive.setProactiveSettings("ws", "owner", { perHour: 7 }), /At most/);
  // Two notices at the same moment (a comment notifies and records a change at once) queue one run.
  await Promise.all([
    proactive.wakeProactive({ workspaceId: "ws", userId: "owner", reason: "inbox" }),
    proactive.wakeProactive({ workspaceId: "ws", userId: "owner", reason: "task" }),
  ]);
  const woke = proactiveRuns();
  assert.equal(woke.length, 1, "on: two wake-ups at once queue one proactive run");
  await lib.addComment("ws", task.id, "I need it before Monday.", sam);
  await lib.addComment("ws", task.id, "Any news?", sam);
  assert.equal(proactiveRuns().length, 1, "a second wake-up while one is open starts nothing");

  // The computer takes it: a read-only turn with a grant that only reads.
  const claimed = await hub.claimRun("owner", new AbortController().signal);
  assert.ok(claimed && claimed.payload.kind === "turn" && claimed.payload.readOnly && claimed.payload.watchdog, "a read-only turn under the watchdog");
  const token = claimed.toolToken!;
  const write = await (await call(token, "update_tasks", { workspace: "ORG", project: project.key, updates: [{ id: task.identifier, title: "Renamed" }] })).json() as { isError?: boolean; content: { text: string }[] };
  assert.ok(write.isError && /only reads/.test(write.content[0].text), "a write is refused in a proactive run");
  const remembered = await (await call(token, "remember", { kind: "commitment", body: "Reply to Rain, due today" })).json() as { isError?: boolean };
  assert.ok(!remembered.isError, "its notes about you are allowed");
  const suggested = await (await call(token, "suggest", { task: task.identifier, title: "Reply to Rain about the site C permit", detail: "You said you would reply today. I can draft it for you to check.", because: "remembered: “Reply to Rain, due today”" })).json() as { isError?: boolean; content: { text: string }[] };
  assert.ok(!suggested.isError, JSON.stringify(suggested));
  const notice = db.prepare("SELECT body, issue_id FROM notifications WHERE user_id='owner' AND type='agent_suggestion'").get() as { body: string; issue_id: string };
  assert.deepEqual(notice, { body: "Reply to Rain about the site C permit", issue_id: task.id }, "the suggestion is in the Inbox");
  assert.equal(decideToolApproval(tool("suggest"), grant("full")), "deny", "outside a proactive run there is nothing to suggest");
  // End the proactive run; within the hour a new wake-up starts nothing.
  await control.stopRun("ws", "owner", woke[0].id);
  await new Promise((resolve) => setTimeout(resolve, 50));
  // A finished run's payload is compressed; the hour's count must still see the run.
  await hub.compressRunArchives(50);
  assert.equal((db.prepare("SELECT payload_compressed IS NOT NULL AS packed FROM agent_runs WHERE id=?").get(woke[0].id) as { packed: number }).packed, 1, "the stopped run is compressed");
  await lib.addComment("ws", task.id, "Ping", sam);
  assert.equal(proactiveRuns().length, 1, "one run an hour");
  // An hour later it wakes again.
  db.prepare("UPDATE agent_runs SET created_at=?, status='cancelled' WHERE id=?").run(new Date(Date.now() - 3_700_000).toISOString(), woke[0].id);
  await lib.addComment("ws", task.id, "Ping again", sam);
  assert.equal(proactiveRuns().length, 2, "after the hour it wakes again");
  const second = proactiveRuns()[1];
  await control.stopRun("ws", "owner", second.id);
  // Your own change does not wake your own agent.
  db.prepare("UPDATE agent_runs SET created_at=? WHERE id=?").run(new Date(Date.now() - 3_700_000).toISOString(), second.id);
  await lib.updateIssue("ws", task.identifier, { priority: 3 }, you);
  assert.equal(proactiveRuns().length, 2, "a change you made does not wake your agent");

  // "Let it do it": one ordinary run on that task, not read-only; pressing again adds nothing.
  const [suggestion] = proactive.listSuggestions("ws", "owner");
  const started = await proactive.letItDoIt("ws", "owner", suggestion.id);
  assert.equal(started.status, "started");
  const ordinary = db.prepare("SELECT payload, status FROM agent_runs WHERE id=?").get(started.startedRunId) as { payload: string; status: string };
  assert.equal(JSON.parse(ordinary.payload).kind, "delegation", "an ordinary run");
  assert.ok(!JSON.parse(ordinary.payload).readOnly && !JSON.parse(ordinary.payload).proactive);
  assert.equal((await proactive.letItDoIt("ws", "owner", suggestion.id)).startedRunId, started.startedRunId, "a second press starts nothing new");
  assert.equal(db.prepare("SELECT state FROM notifications WHERE type='agent_suggestion'").pluck().get(), "read");
  await assert.rejects(proactive.letItDoIt("ws", "sam", suggestion.id), /not found/, "only you act on your suggestions");

  // The watchdog: events every 30 ms keep a run going past a 100 ms idle limit; silence stops it.
  const limits = { startMs: 200, idleMs: 100, toolMs: 400 };
  async function* chatty() { for (let i = 0; i < 12; i += 1) { await new Promise((r) => setTimeout(r, 30)); yield { type: "delta" as const, text: "." }; } yield { type: "done" as const }; }
  const seen: string[] = [];
  for await (const event of guardTurn(chatty(), new AbortController(), limits)) seen.push(event.type);
  assert.equal(seen.at(-1), "done", "a run that keeps talking is not stopped (360 ms > 100 ms idle)");
  async function* silent() { yield { type: "delta" as const, text: "hi" }; await new Promise((r) => setTimeout(r, 1000)); yield { type: "done" as const }; }
  const abort = new AbortController();
  const stopped: string[] = [];
  for await (const event of guardTurn(silent(), abort, limits)) stopped.push(event.type === "error" ? event.message : event.type);
  assert.ok(abort.signal.aborted && /Nothing happened/.test(stopped.at(-1)!), stopped.join(","));
  async function* tooling() { yield { type: "step" as const, id: "s", kind: "command" as const, title: "npm test", status: "running" as const }; await new Promise((r) => setTimeout(r, 250)); yield { type: "step" as const, id: "s", kind: "command" as const, title: "npm test", status: "done" as const }; yield { type: "done" as const }; }
  const tooled: string[] = [];
  for await (const event of guardTurn(tooling(), new AbortController(), limits)) tooled.push(event.type);
  assert.equal(tooled.at(-1), "done", "a running tool is not idle (250 ms > 100 ms idle, < 400 ms tool limit)");
  async function* mute() { await new Promise((r) => setTimeout(r, 1000)); yield { type: "done" as const }; }
  const never: string[] = [];
  for await (const event of guardTurn(mute(), new AbortController(), limits)) never.push(event.type === "error" ? event.message : event.type);
  assert.match(never.at(-1)!, /did not start/, "no first event within the start limit");

  // --- 12. Stop and add an instruction -------------------------------------------------------
  const runRow = db.prepare("SELECT id, status FROM agent_runs WHERE id=?");
  // The "Let it do it" run is queued: an instruction is refused, never kept.
  await assert.rejects(control.addInstruction("ws", "owner", started.startedRunId!, "Also link the document"), /can’t take an instruction yet/);
  const taken = await hub.claimRun("owner", new AbortController().signal);
  assert.equal(taken?.id, started.startedRunId, "the computer takes the run");
  await assert.rejects(control.addInstruction("ws", "owner", taken!.id, "Also link the document"), /can’t take an instruction yet/, "running, but the harness has not said the turn started");
  assert.deepEqual(hub.runControl(taken!.id, true).instructions, [], "the computer says the turn takes instructions now");
  await control.addInstruction("ws", "owner", taken!.id, "Also link the document");
  await assert.rejects(control.addInstruction("ws", "sam", taken!.id, "x"), /Only the person/);
  assert.deepEqual(hub.runControl(taken!.id, true).instructions, ["Also link the document"], "it goes out on the next check");
  assert.deepEqual(hub.runControl(taken!.id, true).instructions, [], "once");
  assert.equal(await control.stopRun("ws", "owner", taken!.id), "cancelled");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal((runRow.get(taken!.id) as { status: string }).status, "cancelled", "Stop ends it as cancelled");
  assert.equal(hub.runControl(taken!.id, true).cancelled, true, "the computer reads the stop");

  closeDb();
  console.log("check-agent-rules-proactive: pass (rules Deny / Ask / Allow before the approval mode, delete always asks, comments ask by default; proactive off by default, read-only run, suggestions in the Inbox, one run an hour, Let it do it starts one ordinary run; watchdog start / idle / tool clocks; Stop and instructions only after the turn started)");
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
