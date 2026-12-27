// Agent org item 9 (decision 17): a personal agent's brief carries the person's preferences,
// open commitments and the facts that bear on the task; a shared agent's brief carries none.
// Run: npx tsx scripts/check-run-memory.ts
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-run-memory-"));
process.env.TACOS_DATA_DIR = path.join(temp, "data");

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function main() {
  const { getDb } = await import("../src/db/client");
  const { agentRuns, agentThreads, projects, users, workspaceMembers, workspaces } = await import("../src/db/schema");
  const { and, eq } = await import("drizzle-orm");
  const lib = await import("../src/lib/issues");
  const { agentContext } = await import("../src/lib/ai");
  const { addMemory, rankFacts, MAX_MEMORY_BRIEF, MAX_RELEVANT_FACTS } = await import("../src/lib/org/memories");
  const { ensurePersonalAgent, createAgent } = await import("../src/lib/workspace-agents");
  const db = getDb();
  const [project] = await db.select().from(projects).limit(1);
  const ws = project.workspaceId;
  const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, ws));
  const [adminRow] = await db
    .select({ id: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, ws), eq(workspaceMembers.role, "admin")))
    .limit(1);
  const [admin] = await db.select().from(users).where(eq(users.id, adminRow.id));
  const human = { kind: "user" as const, userId: admin.id, displayName: admin.displayName };
  const { issue } = await lib.createIssue(
    ws,
    { title: "Rotate the billing service keys", description: "The billing service needs new signing keys.", project: project.key, assigneeIds: [admin.id] },
    human
  );

  const remember = (kind: string, body: string, extra: Record<string, unknown> = {}) =>
    addMemory({ workspaceId: ws, userId: admin.id, writtenBy: "person", kind, body, ...extra });
  await remember("preference", "PREF-ONE: lead every report with the conclusion");
  await remember("commitment", "OPEN-COMMIT: reply to the client about sample size", { status: "open", dueAt: "2026-12-05" });
  await remember("commitment", "DONE-COMMIT: send the November invoice", { status: "done" });
  await remember("fact", "FACT-REL: Sam Rivera owns the billing service");
  await remember("fact", "FACT-OFF: the mobile app ships through TestFlight");

  const brief = (threadId: string, message = "please start") =>
    agentContext({
      workspaceId: ws,
      userId: admin.id,
      workspaceName: workspace.name,
      workspaceKey: workspace.key,
      userName: admin.displayName,
      project: { id: project.id, name: project.name, key: project.key },
      focusIssueId: issue.id,
      threadId,
      message,
    });
  const addRun = (threadId: string, agentId: string) =>
    db.insert(agentRuns).values({
      id: crypto.randomUUID(),
      userId: admin.id,
      workspaceId: ws,
      threadId,
      issueId: issue.id,
      payload: "{}",
      status: "done",
      agentId,
      createdAt: new Date().toISOString(),
    });

  // 1. The person's own agent: a chat thread, and a task run by their personal agent.
  const personal = await ensurePersonalAgent(ws, admin.id);
  const chatThread = crypto.randomUUID();
  const runThread = crypto.randomUUID();
  const sharedThread = crypto.randomUUID();
  const now = new Date().toISOString();
  for (const id of [chatThread, runThread, sharedThread]) {
    await db.insert(agentThreads).values({
      id,
      workspaceId: ws,
      projectId: project.id,
      title: id,
      visibility: "private",
      temporary: 0,
      createdBy: admin.id,
      createdAt: now,
      updatedAt: now,
    });
  }
  await addRun(runThread, personal.id);
  for (const threadId of [chatThread, runThread]) {
    const text = await brief(threadId);
    assert(text.includes("PREF-ONE"), "the brief has the preference");
    assert(text.includes("OPEN-COMMIT") && text.includes("due 2026-12-05"), "the brief has the open commitment and its due date");
    assert(!text.includes("DONE-COMMIT"), "the brief leaves out a done commitment");
    assert(text.includes("FACT-REL"), "the brief has the fact that bears on the task");
    assert(!text.includes("FACT-OFF"), "the brief leaves out an unrelated fact");
  }
  assert((await brief(chatThread, "When does the mobile app ship?")).includes("FACT-OFF"), "the message also picks facts");

  // 2. A shared agent's run gets no memory, even though it runs under the person's login.
  const shared = await createAgent({ workspaceId: ws, userId: admin.id, name: "Shared helper", source: "harness", engine: "codex" });
  await addRun(sharedThread, shared.id);
  const sharedText = await brief(sharedThread);
  assert(!sharedText.includes("PREF-ONE") && !sharedText.includes("OPEN-COMMIT"), "a shared agent's brief has no memory");
  assert(!(await brief(undefined as never)).includes("PREF-ONE"), "a brief with no thread has no memory");

  // 3. Limits: at most MAX_RELEVANT_FACTS facts, and the section stops at MAX_MEMORY_BRIEF characters.
  for (let i = 0; i < MAX_RELEVANT_FACTS + 3; i += 1) await remember("fact", `billing note ${i}`);
  const facts = (await brief(chatThread)).split("Facts that bear on this work:")[1] ?? "";
  assert(facts.split("\n").filter((line) => line.startsWith("- ") && !line.includes("left out")).length === MAX_RELEVANT_FACTS, "facts are capped");
  for (let i = 0; i < 12; i += 1) await remember("preference", `LONG-${i} ${"x".repeat(900)}`);
  const long = await brief(chatThread);
  const section = long.slice(long.indexOf("What you remember"));
  assert(section.length < MAX_MEMORY_BRIEF + 1000, "the memory section stays near its limit");
  assert(/\(\d+ more left out for length; call list_memories/.test(section), "the brief says what was left out");
  assert(rankFacts([], "anything").length === 0 && rankFacts([{ body: "x" } as never], "the and for").length === 0, "stopwords alone pick nothing");

  console.log("check-run-memory: pass (preferences, open commitments and related facts reach the person's own agent; shared agents get none; facts and length capped)");
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
