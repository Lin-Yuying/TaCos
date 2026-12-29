// Sidebar counts (design-final-20261204 p25): Inbox shows unread notices plus review requests;
// My agent shows its queued or running runs, or "N needs you" when a run waits on an approval.
// Run: npx tsx scripts/check-sidebar-counts.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.TACOS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-sidebar-counts-"));

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function main() {
  const { getDb, closeDb } = await import("../src/db/client");
  const { agentRuns, issues, notifications, users, workspaceMembers } = await import("../src/db/schema");
  const { eq, and } = await import("drizzle-orm");
  const { countPendingReview } = await import("../src/lib/issues");
  const { createAgent, ensurePersonalAgent } = await import("../src/lib/workspace-agents");
  const { reviewRequestCount, inboxBadgeCounts, myAgentState } = await import("../src/lib/org/sidebar-counts");
  const { publishToolApproval, answerAgentApproval } = await import("../src/lib/agent-sessions");

  const db = getDb();
  const [alex] = await db.select().from(users).where(eq(users.username, "alex"));
  const [sam] = await db.select().from(users).where(eq(users.username, "sam"));
  const [membership] = await db.select().from(workspaceMembers)
    .where(and(eq(workspaceMembers.userId, alex.id), eq(workspaceMembers.role, "admin")));
  const ws = membership.workspaceId;
  const tasks = await db.select().from(issues).where(eq(issues.workspaceId, ws)).limit(4);
  const published = await countPendingReview(ws);

  // Alex manages a shared agent; Sam has a personal agent.
  const helper = await createAgent({ workspaceId: ws, userId: alex.id, name: "Helper", source: "api" });
  const mine = await ensurePersonalAgent(ws, sam.id);
  const now = new Date().toISOString();
  const run = (issueId: string, agentId: string, userId: string, status: string, reviewStatus: string | null, threadId: string | null = null) =>
    db.insert(agentRuns).values({
      id: crypto.randomUUID(), userId, workspaceId: ws, threadId, issueId, payload: "{}", status,
      agentId, source: "api", reviewStatus, model: "", createdAt: now,
    }).run();

  // 1. Review requests: the requester and the agent's manager both see a run waiting for review.
  run(tasks[0].id, helper.id, sam.id, "done", "pending");
  assert(await reviewRequestCount(ws, sam.id) === published + 1, "the member who asked sees the review request");
  assert(await reviewRequestCount(ws, alex.id) === published + 1, "the agent's manager sees the review request");
  run(tasks[1].id, helper.id, sam.id, "done", "approved");
  assert(await reviewRequestCount(ws, alex.id) === published + 1, "a decided run is not a request");
  run(tasks[2].id, mine.id, sam.id, "done", "pending");
  assert(await reviewRequestCount(ws, alex.id) === published + 1, "someone else's personal agent run is not Alex's to review");
  assert(await reviewRequestCount(ws, sam.id) === published + 2, "Sam's own personal agent run is Sam's to review");

  // 2. Deduplicated Inbox badge count: a pending review run plus an unread delegation_review notice
  // on the same task counts once instead of twice, while unrelated unread notices still add cleanly.
  db.insert(notifications).values({
    id: crypto.randomUUID(), workspaceId: ws, userId: alex.id, issueId: tasks[0].id,
    type: "delegation_review", body: "Needs review", state: "unread", createdAt: now,
  }).run();
  const dedupOne = await inboxBadgeCounts(ws, alex.id);
  assert(
    dedupOne.reviews === published + 1 && dedupOne.total === dedupOne.unread + dedupOne.reviews - 1,
    `overlapping delegation_review must not double-count: ${JSON.stringify(dedupOne)}`
  );
  db.insert(notifications).values({
    id: crypto.randomUUID(), workspaceId: ws, userId: alex.id, issueId: tasks[1].id,
    type: "commented", body: "Comment", state: "unread", createdAt: now,
  }).run();
  const dedupTwo = await inboxBadgeCounts(ws, alex.id);
  assert(
    dedupTwo.total === dedupOne.total + 1,
    `non-overlapping unread notice adds +1: ${JSON.stringify(dedupTwo)}`
  );

  // 3. My agent: queued and running runs count; one waiting on an approval reads "needs you".
  assert((await myAgentState(ws, sam.id)).running === 0, "nothing running yet");
  run(tasks[3].id, mine.id, sam.id, "queued", null);
  run(tasks[0].id, mine.id, sam.id, "running", null, "thread-ask");
  let state = await myAgentState(ws, sam.id);
  assert(state.running === 2 && state.needsYou === 0, `two runs in progress: ${JSON.stringify(state)}`);
  publishToolApproval("thread-ask", { requestId: "req-1", tool: "tacos.add_comment", message: "Post a comment?" });
  state = await myAgentState(ws, sam.id);
  assert(state.running === 1 && state.needsYou === 1, `one run waits on you: ${JSON.stringify(state)}`);
  answerAgentApproval("req-1", "decline");
  assert((await myAgentState(ws, alex.id)).running === 0, "Sam's runs never show on Alex's My agent");

  closeDb();
  console.log("check-sidebar-counts: pass");
}

main().catch((error) => {
  console.error("check-sidebar-counts: fail -", error instanceof Error ? error.message : error);
  process.exit(1);
});
