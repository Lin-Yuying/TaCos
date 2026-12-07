// My agent page (design-final p04/01, p04/05). The sidebar lists only your own chats with your
// own agent, never a temporary chat or a shared agent's run; a chat started there is with your
// agent, so its rules apply; a temporary chat reads no memory and keeps none; each row carries
// how its latest run stands (running, waiting for review, failed, a proactive check's suggestions).
// Run: npx tsx scripts/check-my-agent-page.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-my-agent-page-check-"));
process.env.TACOS_SEED_DEMO = "0";

async function main() {
  const { getDb, closeDb } = await import("../src/db/client");
  const agents = await import("../src/lib/workspace-agents");
  const lib = await import("../src/lib/issues");
  const threads = await import("../src/lib/agent-threads");
  const memories = await import("../src/lib/org/memories");
  const { toolRulesForThread, setToolRule } = await import("../src/lib/org/tool-rules");
  const { myAgentRowStates } = await import("../src/lib/org/my-agent");
  const db = getDb().$client;
  const now = new Date().toISOString();
  for (const [id, name] of [["owner", "You"], ["sam", "Sam Rivera"]]) {
    db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)").run(id, id, name, "fixture", now);
  }
  db.prepare("INSERT INTO workspaces(id,name,key,created_by,created_at) VALUES(?,?,?,?,?)").run("ws", "Org", "ORG", "owner", now);
  for (const user of ["owner", "sam"]) db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws", user, "admin", now);
  const project = await lib.createProject({ workspaceId: "ws", name: "Core", createdBy: "owner" });
  const mine = await agents.ensurePersonalAgent("ws", "owner");
  const builder = await agents.createAgent({ workspaceId: "ws", userId: "owner", name: "Builder", source: "harness", engine: "codex" });
  const start = (input: Partial<Parameters<typeof threads.startAgentThread>[0]> = {}) =>
    threads.startAgentThread({ workspaceId: "ws", projectId: "", visibility: "private", engine: "codex", userId: "owner", ...input });

  // 1. The sidebar list.
  const chat = await start({ agentId: mine.id });
  const temporary = await start({ agentId: mine.id, temporary: true });
  const shared = await start({ agentId: builder.id });
  const samShared = await start({ userId: "sam", visibility: "shared" });
  const legacy = await start();
  const listed = (await threads.listAgentThreads("ws", "owner")).map((thread) => thread.id);
  assert.ok(listed.includes(chat.id) && listed.includes(legacy.id), "your chats with My agent are listed");
  assert.ok(!listed.includes(temporary.id), "a temporary chat is never listed");
  assert.ok(!listed.includes(shared.id), "a shared agent's thread lives on its own page");
  assert.ok(!listed.includes(samShared.id), "someone else's shared conversation is not in your My agent list");
  assert.equal(temporary.temporary, true);
  assert.equal(chat.agentId, mine.id);

  // 2. A chat with My agent follows its rules.
  setToolRule("ws", "owner", mine.id, "tasks", "deny");
  assert.equal(toolRulesForThread(chat.id).create_tasks, "deny", "the chat runs under My agent's rules");
  assert.equal(toolRulesForThread(temporary.id).create_tasks, "deny", "a temporary chat too");

  // 3. Memory: none in a temporary chat, in or out.
  await memories.addMemory({ workspaceId: "ws", userId: "owner", writtenBy: "person", kind: "preference", body: "Reply in short sentences." });
  assert.ok((await memories.memoryBrief({ workspaceId: "ws", userId: "owner", threadId: chat.id, query: "" })).length > 0, "a chat uses what My agent remembers");
  assert.deepEqual(await memories.memoryBrief({ workspaceId: "ws", userId: "owner", threadId: temporary.id, query: "" }), [], "a temporary chat reads no memory");
  await assert.rejects(memories.assertOwnAgentCall({ userId: "owner", threadId: temporary.id }), /temporary chat/, "and keeps none");
  await memories.assertOwnAgentCall({ userId: "owner", threadId: chat.id });

  // 4. Row states.
  const { issue } = await lib.createIssue("ws", { title: "Set up API key authentication", project: project.key }, { kind: "user", userId: "owner", displayName: "You" });
  const task = await start({ agentId: mine.id });
  db.prepare("UPDATE agent_threads SET focus_issue_id=? WHERE id=?").run(issue.id, task.id);
  const proactive = await start({ agentId: mine.id });
  const run = (threadId: string, status: string, review: string | null, payload: object = {}, error: string | null = null) =>
    db.prepare(`INSERT INTO agent_runs(id,user_id,workspace_id,thread_id,issue_id,payload,status,error,created_at,agent_id,review_status,proactive)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(crypto.randomUUID(), "owner", "ws", threadId, null, JSON.stringify(payload), status, error, new Date().toISOString(), mine.id, review,
      // Queued proactive runs carry the mark in their own column (the payload is compressed later).
      "proactive" in payload ? "check" : null);
  run(proactive.id, "done", null, { proactive: 1 });
  for (const status of ["open", "open", "dismissed"]) {
    db.prepare(`INSERT INTO agent_suggestions(id,workspace_id,user_id,agent_id,run_id,thread_id,issue_id,title,detail,because,status,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(crypto.randomUUID(), "ws", "owner", mine.id, "", proactive.id, issue.id, "t", "d", "", status, now);
  }
  const state = () => myAgentRowStates([task.id, proactive.id, chat.id]);
  assert.deepEqual(state()[chat.id], { kind: "chat" });
  assert.deepEqual(state()[proactive.id], { kind: "proactive", suggestions: 2 }, "open suggestions only");
  assert.equal((state()[task.id] as { state: string }).state, "done", "a task thread with no run yet");
  run(task.id, "running", null);
  assert.equal((state()[task.id] as { state: string; identifier: string }).state, "running");
  assert.equal((state()[task.id] as { identifier: string }).identifier, issue.identifier);
  await new Promise((resolve) => setTimeout(resolve, 5));
  run(task.id, "done", "pending");
  assert.equal((state()[task.id] as { state: string }).state, "review", "waiting for your review");
  await new Promise((resolve) => setTimeout(resolve, 5));
  run(task.id, "failed", null, {}, "test runner timed out");
  assert.deepEqual([(state()[task.id] as { state: string }).state, (state()[task.id] as { error: string }).error], ["failed", "test runner timed out"]);

  closeDb();
  console.log("check-my-agent-page: pass (only your own chats with My agent are listed, never temporary ones; chats follow My agent's rules; a temporary chat reads and keeps no memory; row states running / review / failed / proactive suggestions)");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
