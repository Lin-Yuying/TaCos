// Inbox (design-final-20261204 p01, p05/03): Inbox › Review lists one row per task, waiting
// longest first, for the member who asked for the run and for the shared agent's manager; the
// manager may decide; the pane shows the run's reply with "Ran N min · managed by …", the
// handoff-limit card for the leader's manager, and the note on a mention of My agent.
// Run: npx tsx scripts/check-inbox-pane.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.TACOS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-inbox-pane-"));

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function main() {
  const { getDb, closeDb } = await import("../src/db/client");
  const { issues, users, workspaceMembers } = await import("../src/db/schema");
  const { eq, and } = await import("drizzle-orm");
  const { createAgent } = await import("../src/lib/workspace-agents");
  const { inboxReviews, inboxPane } = await import("../src/lib/org/inbox");
  const { reviewRequestCount } = await import("../src/lib/org/sidebar-counts");
  const { reviewDelegation } = await import("../src/lib/agent-delegation");
  const { listNotificationPage } = await import("../src/lib/issues");

  const db = getDb();
  const sqlite = db.$client;
  const [alex] = await db.select().from(users).where(eq(users.username, "alex"));
  const [sam] = await db.select().from(users).where(eq(users.username, "sam"));
  const [membership] = await db.select().from(workspaceMembers).where(and(eq(workspaceMembers.userId, alex.id), eq(workspaceMembers.role, "admin")));
  const ws = membership.workspaceId;
  const tasks = await db.select().from(issues).where(eq(issues.workspaceId, ws)).limit(4);
  const helper = await createAgent({ workspaceId: ws, userId: alex.id, name: "Helper", source: "api" });
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const run = (id: string, issueId: string, created: number, finished: number) =>
    sqlite.prepare(`INSERT INTO agent_runs (id, user_id, workspace_id, thread_id, issue_id, payload, status, agent_id, source, review_status, model, created_at, finished_at)
      VALUES (?, ?, ?, NULL, ?, '{}', 'done', ?, 'api', 'pending', '', ?, ?)`).run(id, sam.id, ws, issueId, helper.id, ago(created), ago(finished));
  const comment = (issueId: string, body: string, at: number, agent: string | null, author: string | null = null) =>
    sqlite.prepare("INSERT INTO comments (id, issue_id, author_id, agent_author, body, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(crypto.randomUUID(), issueId, author, agent, body, ago(at));
  const published = (await inboxReviews(ws, sam.id)).length;

  // 1. Review: one row per task, waiting longest first; the requester and the manager see it.
  run("r-old", tasks[0].id, 600, 591);
  comment(tasks[0].id, "Every response now carries three headers.", 591, "Helper");
  run("r-new", tasks[1].id, 200, 180);
  run("r-newer", tasks[1].id, 100, 95);
  const forSam = await inboxReviews(ws, sam.id);
  const runs = forSam.filter((row) => row.kind === "run");
  assert(runs.length === 2, `one row per task: ${runs.map((row) => row.key).join(", ")}`);
  assert(runs[0].issueId === tasks[0].id && runs[1].key === "run:r-newer", "waiting longest first, latest run of a task");
  assert(runs[0].reason === "assigned", "Sam asked for the run");
  const forAlex = (await inboxReviews(ws, alex.id)).filter((row) => row.kind === "run");
  assert(forAlex.length === 2 && forAlex[0].reason === "manage" && forAlex[0].agentName === "Helper", "Alex manages Helper");
  assert(await reviewRequestCount(ws, sam.id) === published + 2, "the sidebar counts the same list");

  // 2. The pane: assigned line, the run's reply, how long it ran and who manages the agent.
  const pane = await inboxPane(ws, alex.id, { issueId: tasks[0].id });
  assert(pane?.card?.kind === "review", "a run waiting for review shows the review card");
  assert(pane.card.body.includes("three headers") && pane.card.minutes === 9, `reply and minutes: ${pane.card.minutes}`);
  assert(pane.card.managerName === "you" && pane.card.canReview, "Alex reads 'managed by you' and may decide");
  assert(pane.events[0]?.kind === "line" && pane.events[0].text === "assigned this to" && pane.events[0].target === "Helper", "Sam assigned this to Helper");
  assert(pane.composer.mode === "changes", "the composer carries the note for Request changes");

  // 3. The manager may approve, even when not an assignee; approving sets the task Done.
  sqlite.prepare("DELETE FROM issue_assignees WHERE issue_id = ?").run(tasks[0].id);
  await reviewDelegation({ workspaceId: ws, issueId: tasks[0].id, userId: alex.id, action: "approve" });
  const after = sqlite.prepare("SELECT review_status AS s FROM agent_runs WHERE id = 'r-old'").get() as { s: string };
  const status = sqlite.prepare("SELECT status FROM issues WHERE id = ?").get(tasks[0].id) as { status: string };
  assert(after.s === "approved" && status.status === "done", "approved by the manager, task Done");
  assert((await inboxReviews(ws, sam.id)).filter((row) => row.kind === "run").length === 1, "a decided run leaves Review");
  sqlite.prepare("UPDATE agent_runs SET review_status = 'approved' WHERE id = 'r-newer'").run();
  assert((await inboxReviews(ws, sam.id)).filter((row) => row.kind === "run").length === 0, "an older run left pending does not bring the task back");

  // 4. Handoff limit: the leader's manager gets the card with both members and the rounds.
  sqlite.prepare("INSERT INTO squads (id, workspace_id, name, description, leader_agent_id, instructions, created_by, created_at, updated_at) VALUES ('sq', ?, 'Core Squad', '', ?, '', ?, ?, ?)")
    .run(ws, helper.id, alex.id, ago(1000), ago(1000));
  comment(tasks[2].id, "@Builder rename the tokens. @[Literature Scout] check the names.", 40, "Helper");
  comment(tasks[2].id, "Two names still disagree with the notes.", 5, "Literature Scout");
  sqlite.prepare("INSERT INTO events (id, issue_id, type, data, created_at, workspace_id) VALUES ('ev-limit', ?, 'squad_handoff_limit', ?, ?, ?)")
    .run(tasks[2].id, JSON.stringify({ squadId: "sq", leader: "Helper", kind: "rounds", a: "Builder", b: "Literature Scout", rounds: 3 }), ago(4), ws);
  sqlite.prepare("INSERT INTO notifications (id, workspace_id, user_id, issue_id, type, body, data, state, created_at) VALUES ('n-limit', ?, ?, ?, 'squad_handoff_limit', '', ?, 'unread', ?)")
    .run(ws, alex.id, tasks[2].id, JSON.stringify({ actorName: "Helper" }), ago(4));
  const limit = await inboxPane(ws, alex.id, { notificationId: "n-limit" });
  assert(limit?.card?.kind === "limit" && limit.card.a === "Builder" && limit.card.b === "Literature Scout" && limit.card.youManage, "limit card for the manager");
  assert(limit.events.length === 2 && limit.events[0].kind === "comment" && limit.events[0].leader, "the leader's comment, then the member's");
  assert(limit.composer.placeholder === "Tell Helper what to do next", limit.composer.placeholder);
  assert(!(await inboxPane(ws, sam.id, { notificationId: "n-limit" })), "someone else's notice has no pane");

  // 5. A mention of My agent: the comment, and the note that no run started.
  comment(tasks[3].id, "Can your agent bisect this?", 30, null, sam.id);
  const mentionComment = (sqlite.prepare("SELECT id FROM comments WHERE issue_id = ? ORDER BY created_at DESC LIMIT 1").get(tasks[3].id) as { id: string }).id;
  sqlite.prepare("INSERT INTO notifications (id, workspace_id, user_id, issue_id, type, body, data, state, created_at) VALUES ('n-mention', ?, ?, ?, 'mentioned', '', ?, 'unread', ?)")
    .run(ws, alex.id, tasks[3].id, JSON.stringify({ actorName: "Sam Rivera", agentName: "My agent", commentId: mentionComment }), ago(29));
  const mention = await inboxPane(ws, alex.id, { notificationId: "n-mention" });
  assert(mention?.events[0]?.kind === "comment" && mention.events[0].verb === "mentioned My agent", "the mentioning comment");
  assert(mention.card?.kind === "note" && mention.composer.placeholder === "Reply to Sam, or hand this to My agent", "note and reply placeholder");

  // 6. Show: narrows the list to one kind.
  const mentions = await listNotificationPage(ws, alex.id, { tab: "all", show: "mentions" });
  assert(mentions.rows.length > 0 && mentions.rows.every((row) => row.type === "mentioned" || row.type === "doc_mentioned"), "Show › Mentions");
  const decisions = await listNotificationPage(ws, alex.id, { tab: "all", show: "decision" });
  assert(decisions.rows.some((row) => row.id === "n-limit") && !decisions.rows.some((row) => row.id === "n-mention"), "Show › Needs your decision");

  closeDb();
  console.log("check-inbox-pane: pass");
}

main().catch((error) => {
  console.error("check-inbox-pane: fail -", error instanceof Error ? error.message : error);
  process.exit(1);
});
