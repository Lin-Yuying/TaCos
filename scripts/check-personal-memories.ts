// Agent org item 7 (decisions 15, 16): personal_memories and the agent tools that read and
// write it. Only the person's own agent gets in; a shared agent's run and another person's
// personal agent are refused with 403. Adding or changing a memory needs no card; forgetting asks.
// Run: npx tsx scripts/check-personal-memories.ts
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.TACOS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-memories-"));

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function statusOf(fn: () => Promise<unknown>): Promise<number> {
  try {
    await fn();
    return 200;
  } catch (error) {
    return (error as { status?: number }).status ?? -1;
  }
}

async function main() {
  const { getDb } = await import("../src/db/client");
  const { agentRuns, agentThreads, personalMemories, projects, users, workspaceMembers } = await import("../src/db/schema");
  const { and, eq } = await import("drizzle-orm");
  const { AGENT_TOOLS, executeAgentTool } = await import("../src/lib/agent-tools");
  const { decideToolApproval } = await import("../src/lib/agent-tool-policy");
  const agents = await import("../src/lib/workspace-agents");
  const memories = await import("../src/lib/org/memories");
  const db = getDb();

  const [project] = await db.select().from(projects).limit(1);
  const ws = project.workspaceId;
  const [adminRow] = await db
    .select({ id: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, ws), eq(workspaceMembers.role, "admin")))
    .limit(1);
  const me = adminRow.id;
  const now = new Date().toISOString();
  const otherId = crypto.randomUUID();
  await db.insert(users).values({ id: otherId, username: "memory-other", displayName: "Other", passwordHash: "", createdAt: now });
  await db.insert(workspaceMembers).values({ workspaceId: ws, userId: otherId, role: "member", createdAt: now });
  const base = { workspaceId: ws, projectId: project.id, projectKey: project.key };
  const mine = { ...base, userId: me, threadId: "t-chat" };
  // Seed real private thread rows because isOwnAgentThread fails closed on unknown thread IDs.
  for (const [id, creator] of [
    ["t-chat", me],
    ["t-shared", me],
    ["t-other", me],
    ["t-mine", me],
    ["t-sam-chat", otherId],
  ] as const) {
    await db.insert(agentThreads).values({
      id,
      workspaceId: ws,
      projectId: project.id,
      title: id,
      visibility: "private",
      temporary: 0,
      createdBy: creator,
      createdAt: now,
      updatedAt: now,
    });
  }

  // 1. The person's own agent (a chat thread) writes and reads without naming a target.
  const added = await executeAgentTool(mine, "remember", {
    kind: "commitment",
    body: "Reply to the client about sample size by Friday",
    due_at: "2026-12-05",
    source_type: "message",
    source_id: "m-1",
  });
  assert(!added.isError && /id /.test(added.text), `remember works: ${added.text}`);
  await executeAgentTool(mine, "remember", { kind: "preference", body: "Lead reports with the conclusion" });
  const listed = JSON.parse((await executeAgentTool(mine, "list_memories", {})).text) as {
    id: string;
    kind: string;
    status: string | null;
    writtenBy: string;
    dueAt: string | null;
  }[];
  assert(listed.length === 2, `two memories, got ${listed.length}`);
  const commitment = listed.find((m) => m.kind === "commitment")!;
  assert(commitment.status === "open" && commitment.dueAt?.startsWith("2026-12-05") && commitment.writtenBy === "agent", "commitment shape");
  assert(listed.find((m) => m.kind === "preference")!.status === null, "a preference has no status");
  await executeAgentTool(mine, "remember", { id: commitment.id, status: "done" });
  const open = JSON.parse((await executeAgentTool(mine, "list_memories", { kind: "commitment", status: "open" })).text) as unknown[];
  assert(open.length === 0, "status filter and update work");
  assert((await statusOf(() => executeAgentTool(mine, "remember", { kind: "mood", body: "x" }))) === 400, "kind is checked");

  // 2. Approval: add and change run without a card even on Ask; forget always asks.
  const grant = { approval: "ask" as const, autoApproveTurn: false, autoApproveTools: [], neverAutoApproveTools: [] };
  const spec = (name: string) => AGENT_TOOLS.find((tool) => tool.name === name)!;
  assert(decideToolApproval(spec("remember"), grant) === "run", "remember needs no card");
  assert(decideToolApproval(spec("forget_memory"), { ...grant, approval: "full" }) === "confirm", "forget always asks");
  assert(!("workspace" in (spec("remember").inputSchema.properties ?? {})), "memory tools name no write target");

  // 3. A shared agent's run is refused, even under the person's own login.
  const shared = await agents.createAgent({ workspaceId: ws, userId: me, name: "Shared helper", source: "harness" });
  await db.insert(agentRuns).values({
    id: crypto.randomUUID(), userId: me, workspaceId: ws, threadId: "t-shared", payload: "{}",
    status: "running", agentId: shared.id, source: "runner", createdAt: now,
  });
  for (const name of ["list_memories", "remember", "forget_memory"]) {
    const code = await statusOf(() =>
      executeAgentTool({ ...mine, threadId: "t-shared" }, name, { id: commitment.id, kind: "fact", body: "x" })
    );
    assert(code === 403, `shared agent calling ${name} must get 403, got ${code}`);
  }

  // 4. Someone else's personal agent is refused too.
  const samsAgent = await agents.ensurePersonalAgent(ws, otherId);
  await db.insert(agentRuns).values({
    id: crypto.randomUUID(), userId: me, workspaceId: ws, threadId: "t-other", payload: "{}",
    status: "running", agentId: samsAgent.id, source: "runner", createdAt: now,
  });
  assert((await statusOf(() => executeAgentTool({ ...mine, threadId: "t-other" }, "list_memories", {}))) === 403, "another person's agent gets 403");

  // 5. My own personal agent's delegated run is let in.
  const myAgent = await agents.ensurePersonalAgent(ws, me);
  await db.insert(agentRuns).values({
    id: crypto.randomUUID(), userId: me, workspaceId: ws, threadId: "t-mine", payload: "{}",
    status: "running", agentId: myAgent.id, source: "runner", createdAt: now,
  });
  assert((await statusOf(() => executeAgentTool({ ...mine, threadId: "t-mine" }, "list_memories", {}))) === 200, "my agent's run reads my memories");

  // 6. Sam's own agent sees none of mine and cannot touch them by id.
  const sams = { ...base, userId: otherId, threadId: "t-sam-chat" };
  assert(JSON.parse((await executeAgentTool(sams, "list_memories", {})).text).length === 0, "Sam sees no memories of mine");
  assert((await statusOf(() => executeAgentTool(sams, "remember", { id: commitment.id, body: "changed" }))) === 403, "Sam cannot edit mine");
  assert((await statusOf(() => memories.deleteMemory(ws, otherId, commitment.id))) === 403, "Sam cannot delete mine");

  // 7. A non-member gets 403 from the store.
  assert((await statusOf(() => memories.listMemories(ws, "nobody"))) === 403, "non-member refused");

  // 8. Forget removes the row.
  await executeAgentTool(mine, "forget_memory", { id: commitment.id });
  const left = await db.select().from(personalMemories).where(eq(personalMemories.userId, me));
  assert(left.length === 1, "forget deletes one memory");

  console.log("check-personal-memories: pass (own agent read/write, kinds, approval, shared 403, other person's agent 403, own run, isolation, forget)");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
