// Agent org item 5 (decision 7): an agent member may move a task to todo or in progress but
// never to done or canceled; a human approving its run marks the task done. Plain keys keep
// their old rights.
// Run: npx tsx scripts/check-agent-done-rule.ts
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.TACOS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-agent-done-"));

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function statusOf(fn: () => Promise<unknown>): Promise<number> {
  try {
    const out = (await fn()) as { isError?: boolean; text?: string } | undefined;
    return out?.isError ? -1 : 200;
  } catch (error) {
    return (error as { status?: number }).status ?? -1;
  }
}

async function main() {
  const { getDb } = await import("../src/db/client");
  const { agentRuns, issues, projects, users, workspaceMembers } = await import("../src/db/schema");
  const { and, eq } = await import("drizzle-orm");
  const lib = await import("../src/lib/issues");
  const { executeAgentTool } = await import("../src/lib/agent-tools");
  const { reviewDelegation } = await import("../src/lib/agent-delegation");
  const agents = await import("../src/lib/workspace-agents");
  const db = getDb();

  const [project] = await db.select().from(projects).limit(1);
  const ws = project.workspaceId;
  const [adminRow] = await db
    .select({ id: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, ws), eq(workspaceMembers.role, "admin")))
    .limit(1);
  const [admin] = await db.select().from(users).where(eq(users.id, adminRow.id));
  const human = { kind: "user" as const, userId: admin.id, displayName: admin.displayName };
  const ctx = { workspaceId: ws, projectId: project.id, projectKey: project.key, userId: admin.id };
  const target = { workspace: ws, project: project.key };

  // 1. The person's agent (chat tools): in progress yes, done and canceled no.
  const { issue } = await lib.createIssue(ws, { title: "Agent status", project: project.key, assigneeIds: [admin.id] }, human);
  assert((await statusOf(() => executeAgentTool(ctx, "update_tasks", { ...target, updates: [{ id: issue.identifier, status: "in_progress" }] }))) === 200, "agent may start a task");
  for (const to of ["done", "canceled"]) {
    const code = await statusOf(() => lib.updateIssue(ws, issue.id, { status: to as "done" }, { kind: "key", label: "codex", via: "mcp", byAgent: true }));
    assert(code === 403, `agent setting ${to} must return 403, got ${code}`);
    const tool = await statusOf(() => executeAgentTool(ctx, "update_tasks", { ...target, updates: [{ id: issue.identifier, status: to }] }));
    assert(tool !== 200, `agent tool setting ${to} must fail`);
  }
  const [still] = await db.select({ status: issues.status }).from(issues).where(eq(issues.id, issue.id));
  assert(still.status === "in_progress", "status unchanged after refused attempts");

  // 2. A plain API key is not an agent member: old rule, unrestricted.
  assert((await statusOf(() => lib.updateIssue(ws, issue.id, { status: "done" }, { kind: "key", label: "api:ci", via: "api" }))) === 200, "plain key keeps its rights");

  // 3. Approving a finished delegated run marks the task done, by the reviewer.
  const shared = await agents.createAgent({ workspaceId: ws, userId: admin.id, name: "Reviewer test", source: "harness" });
  const { issue: delegated } = await lib.createIssue(ws, { title: "Delegated", project: project.key, assigneeIds: [admin.id] }, human);
  const runId = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.insert(agentRuns).values({
    id: runId,
    userId: admin.id,
    workspaceId: ws,
    issueId: delegated.id,
    payload: "{}",
    status: "done",
    agentId: shared.id,
    source: "runner",
    reviewStatus: "pending",
    createdAt: now,
  });
  await reviewDelegation({ workspaceId: ws, issueId: delegated.id, userId: admin.id, action: "approve" });
  const [after] = await db.select({ status: issues.status }).from(issues).where(eq(issues.id, delegated.id));
  assert(after.status === "done", `approval must mark the task done, got ${after.status}`);
  const detail = await lib.getIssueDetail(ws, delegated.id, admin.id);
  const change = detail!.events.find((e) => e.type === "status_changed" && e.data.to === "done");
  assert(change?.actor?.id === admin.id, "the done change is recorded as the reviewer's");

  // 4. The person who delegated may close the task without being an assignee.
  const otherId = crypto.randomUUID();
  await db.insert(users).values({ id: otherId, username: "delegator", displayName: "Delegator", passwordHash: "", createdAt: now });
  await db.insert(workspaceMembers).values({ workspaceId: ws, userId: otherId, role: "member", createdAt: now });
  await lib.setMembersSeeAllTasks(ws, true);
  const { issue: third } = await lib.createIssue(ws, { title: "Closed by delegator", project: project.key, assigneeIds: [admin.id] }, human);
  // The delegator is whoever started an agent run on the task.
  await db.insert(agentRuns).values({ id: crypto.randomUUID(), userId: otherId, workspaceId: ws, issueId: third.id, payload: "{}", status: "done", agentId: shared.id, source: "runner", createdAt: now });
  const code = await statusOf(() => lib.updateIssue(ws, third.id, { status: "done" }, { kind: "user", userId: otherId, displayName: "Delegator" }));
  assert(code === 200, `the delegator may close the task, got ${code}`);

  console.log("check-agent-done-rule: pass (agent 403 on done/canceled, in progress allowed, plain key unchanged, approve → done, delegator may close)");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
