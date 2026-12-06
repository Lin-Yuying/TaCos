// My agent settings (design-final p16/01–05). What the dialog saves lands on the person's own
// agent and nobody else's; a workspace admin cannot read, change or forget someone else's
// memory; each memory says where it came from; a handed-off task starts with the agent's model
// and effort; the diagnostics bundle carries no memory.
// Run: npx tsx scripts/check-my-agent-settings.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-my-agent-settings-check-"));
process.env.TACOS_SEED_DEMO = "0";
// Server mode: My agent runs on the person's computer, which reports Codex (no harness needed here).
process.env.TACOS_SERVER_MODE = "1";

async function statusOf(fn: () => Promise<unknown>): Promise<number> {
  try { await fn(); return 200; } catch (error) { return (error as { status?: number }).status ?? -1; }
}

async function main() {
  const { getDb, closeDb } = await import("../src/db/client");
  const agents = await import("../src/lib/workspace-agents");
  const lib = await import("../src/lib/issues");
  const threads = await import("../src/lib/agent-threads");
  const memories = await import("../src/lib/org/memories");
  const { memoryRows, myAgentHeader } = await import("../src/lib/org/my-agent");
  const { buildDiagnosticsBundle } = await import("../src/lib/ops/diagnostics");
  const db = getDb().$client;
  const now = new Date().toISOString();
  for (const [id, name] of [["owner", "You"], ["sam", "Sam Rivera"]]) {
    db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)").run(id, id, name, "fixture", now);
  }
  db.prepare("INSERT INTO workspaces(id,name,key,created_by,created_at) VALUES(?,?,?,?,?)").run("ws", "Org", "ORG", "owner", now);
  db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws", "owner", "member", now);
  // Sam is a workspace admin: admins still do not reach a member's memory or personal agent.
  db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws", "sam", "admin", now);
  const project = await lib.createProject({ workspaceId: "ws", name: "Core", createdBy: "owner" });
  const hub = await import("../src/lib/runner/hub");
  const codex = { id: "codex", label: "Codex", installed: true, binary: "codex", version: "1", ready: true, error: null, hint: null };
  await hub.recordRunnerStatus("owner", { harnesses: [codex], models: {}, skills: [], keyed: [], editModel: null } as never);
  const mine = await agents.ensurePersonalAgent("ws", "owner");

  // 1. General and Instructions save on the person's own agent; the page header reads them back.
  await agents.updateAgent({ workspaceId: "ws", userId: "owner", agentId: mine.id,
    patch: { name: "My agent", engine: "codex", model: "gpt-6-luna", effort: "low", approval: "auto", instructions: "Write task comments in English." } });
  const header = await myAgentHeader("ws", "owner");
  assert.equal(header.model, "gpt-6-luna");
  assert.equal(header.effort, "low");
  const saved = (await agents.getAgentView("ws", "owner", mine.id))!;
  assert.equal(saved.approval, "auto");
  assert.equal(saved.instructions, "Write task comments in English.");
  // An admin cannot change it: to them it does not exist (404).
  assert.equal(await statusOf(() => agents.updateAgent({ workspaceId: "ws", userId: "sam", agentId: mine.id, patch: { approval: "full" } })), 404, "an admin cannot change my agent");
  assert.equal((await agents.getAgentView("ws", "owner", mine.id))!.approval, "auto");

  // 2. A task handed to My agent starts with its model and effort.
  const { issue } = await lib.createIssue("ws", { title: "Retry policy for webhooks", project: project.key }, { kind: "user", userId: "owner", displayName: "You" });
  const { delegateTask } = await import("../src/lib/agent-delegation");
  await delegateTask({ workspaceId: "ws", userId: "owner", issueId: issue.id, agentId: mine.id });
  const thread = db.prepare("SELECT model, effort FROM agent_threads WHERE focus_issue_id = ? AND agent_id = ?").get(issue.id, mine.id) as { model: string; effort: string } | undefined;
  assert.ok(thread, "the hand-off opened a thread");
  assert.equal(thread.model, "gpt-6-luna");
  assert.equal(thread.effort, "low", "a handed-off task starts with the agent's effort");

  // 3. Each memory says where it came from.
  await lib.addComment("ws", issue.identifier, "Could you confirm the permit today?", { kind: "user", userId: "sam", displayName: "Sam Rivera" });
  const commentId = (db.prepare("SELECT id FROM comments WHERE issue_id = ? AND author_id = 'sam'").get(issue.id) as { id: string }).id;
  const chat = await threads.startAgentThread({ workspaceId: "ws", projectId: "", visibility: "private", engine: "codex", userId: "owner", agentId: mine.id });
  db.prepare("UPDATE agent_threads SET title = 'Weekly progress summary' WHERE id = ?").run(chat.id);
  db.prepare("INSERT INTO agent_messages(id, thread_id, role, content, created_at) VALUES('m-1', ?, 'user', 'Put the conclusion first', ?)").run(chat.id, now);
  const add = (input: Record<string, unknown>) => memories.addMemory({ workspaceId: "ws", userId: "owner", writtenBy: "agent", ...input } as Parameters<typeof memories.addMemory>[0]);
  await add({ kind: "commitment", body: "SECRET-MEMORY-BODY reply to Rain", sourceType: "comment", sourceId: commentId });
  await add({ kind: "preference", body: "Lead reports with the conclusion.", sourceType: "message", sourceId: "m-1" });
  await add({ kind: "preference", body: "Keep each pull request to one task.", sourceType: "task", sourceId: issue.id });
  await memories.addMemory({ workspaceId: "ws", userId: "owner", writtenBy: "person", kind: "fact", body: "Leads the permits." });
  const rows = memoryRows("ws", await memories.listMemories("ws", "owner"));
  const label = (body: string) => rows.find((row) => row.body.startsWith(body))?.source.label;
  assert.equal(label("SECRET"), `From ${issue.identifier} comment`);
  assert.equal(label("Lead reports"), "From chat · Weekly progress summary");
  assert.equal(label("Keep each"), `From ${issue.identifier}`);
  assert.equal(label("Leads the"), "Added by you");

  // 4. An admin reads none of it and cannot change or forget it.
  assert.equal((await memories.listMemories("ws", "sam")).length, 0, "an admin's own list does not include mine");
  const one = rows[0];
  assert.equal(await statusOf(() => memories.updateMemory({ workspaceId: "ws", userId: "sam", id: one.id, writtenBy: "person", patch: { body: "x" } })), 403);
  assert.equal(await statusOf(() => memories.deleteMemory("ws", "sam", one.id)), 403);
  // The owner forgets one: it is gone.
  await memories.deleteMemory("ws", "owner", one.id);
  assert.equal((await memories.listMemories("ws", "owner")).some((row) => row.id === one.id), false);

  // 5. The diagnostics bundle (what an admin can download) carries no memory.
  await add({ kind: "fact", body: "SECRET-MEMORY-FACT works from Singapore" });
  const bundle = await buildDiagnosticsBundle();
  assert.ok(!bundle.body.includes("SECRET-MEMORY"), "the diagnostics bundle contains no memory");

  closeDb?.();
  console.log("my agent settings: ok");
}

main().catch((error) => { console.error(error); process.exit(1); });
