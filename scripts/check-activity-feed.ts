// U-11 workspace activity: one permission-aware feed over tasks, documents and
// projects, with All / My / Following scopes, object/project/person filters and keyset
// pagination.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.TACOS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-activity-"));

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function main() {
  const { getDb } = await import("../src/db/client");
  const { eq } = await import("drizzle-orm");
  const { projects, users, workspaces } = await import("../src/db/schema");
  const lib = (await import("../src/lib/issues")) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  const pagesLib = (await import("../src/lib/pages")) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  const watch = (await import("../src/lib/watchers")) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  const activity = (await import("../src/lib/activity")) as unknown as {
    listWorkspaceActivity: (
      workspaceId: string,
      viewerId: string,
      query?: Record<string, unknown>
    ) => Promise<{
      items: Array<{
        id: string;
        type: string;
        objectType: string;
        objectId: string;
        title: string;
        identifier: string | null;
        projectId: string | null;
        projectName: string | null;
        actor: { id: string } | null;
        createdAt: string;
      }>;
      nextCursor: string | null;
    }>;
  };
  const db = getDb();
  const [project] = await db.select().from(projects).limit(1);
  const people = await db.select().from(users).limit(2);
  const alex = people[0];
  const sam = people[1];
  assert(project && alex && sam, "seeded workspace with two members required");
  const ws = project.workspaceId;
  const actor = { kind: "user" as const, userId: alex.id, displayName: alex.displayName };
  const other = { kind: "user" as const, userId: sam.id, displayName: sam.displayName };

  // 1. Seeded history is already in the feed.
  const seeded = await activity.listWorkspaceActivity(ws, alex.id, { limit: 50 });
  assert(seeded.items.length > 0, "seeded task history appears in Activity");
  assert(
    seeded.items.every((item) => item.objectType === "task" && item.title && item.identifier),
    "task activity carries its object title and identifier"
  );

  // 2. New task changes appear chronologically, newest first.
  const created = (await lib.createIssue(
    ws,
    { title: "Activity target", project: project.key, assigneeIds: [sam.id] },
    actor
  )) as { issue: { id: string; identifier: string } };
  const issueId = created.issue.id;
  await lib.updateIssue(ws, issueId, { status: "in_progress" }, other);
  await lib.addComment(ws, issueId, "Activity comment", actor);
  const feed = await activity.listWorkspaceActivity(ws, alex.id, { limit: 50 });
  const mineTask = feed.items.filter((item) => item.objectId === issueId);
  assert(mineTask.length >= 3, "create, status and comment each add activity");
  assert(mineTask[0].createdAt >= mineTask[1].createdAt, "activity is newest first");
  assert(mineTask.some((item) => item.type === "status_changed"), "status change is activity");
  assert(mineTask.some((item) => item.type === "commented"), "comment is activity");

  // 3. Filters: My, person, object type, project.
  const my = await activity.listWorkspaceActivity(ws, alex.id, { scope: "mine", limit: 50 });
  assert(my.items.every((item) => item.actor?.id === alex.id), "My activity is only the viewer's actions");
  const byPerson = await activity.listWorkspaceActivity(ws, alex.id, { personId: sam.id, limit: 50 });
  // With "Agents and people" a person brings their agents along; nothing here was written by one.
  assert(byPerson.items.length > 0 && byPerson.items.every((item) => item.actor?.id === sam.id), "person filter");
  const tasksOnly = await activity.listWorkspaceActivity(ws, alex.id, { objectType: "task", limit: 50 });
  assert(tasksOnly.items.every((item) => item.objectType === "task"), "object type filter");
  const projectOnly = await activity.listWorkspaceActivity(ws, alex.id, { projectId: project.id, limit: 50 });
  assert(projectOnly.items.length > 0 && projectOnly.items.every((item) => item.projectId === project.id), "project filter");

  // 4. Following scope: watched task and project appear; unfollowed object does not.
  await watch.followScope(ws, sam.id, "issue", issueId, "manual");
  const following = await activity.listWorkspaceActivity(ws, sam.id, { scope: "following", limit: 50 });
  assert(following.items.some((item) => item.objectId === issueId), "following scope includes the watched task");
  await watch.unfollowScope(ws, sam.id, "issue", issueId);
  const unfollowed = await activity.listWorkspaceActivity(ws, sam.id, { scope: "following", limit: 50 });
  assert(!unfollowed.items.some((item) => item.objectId === issueId), "unfollowed task leaves Following");

  // 5. Documents: private creation stays out of another member's feed; sharing adds it.
  const page = (await pagesLib.createPage(ws, alex.id, { title: "Private activity page" })) as { id: string };
  const afterCreate = await activity.listWorkspaceActivity(ws, sam.id, { limit: 50 });
  assert(!afterCreate.items.some((item) => item.objectId === page.id), "a private page is not in Activity for others");
  await pagesLib.setPageShared(ws, page.id, alex.id, true);
  const afterShare = await activity.listWorkspaceActivity(ws, sam.id, { limit: 50 });
  assert(afterShare.items.some((item) => item.objectId === page.id && item.type === "page_shared"), "a shared page appears");
  const pageComments = (await import("../src/lib/page-comments")) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  await pageComments.addPageComment(ws, page.id, sam.id, { body: "Document activity" });
  const afterPageComment = await activity.listWorkspaceActivity(ws, alex.id, { limit: 50 });
  assert(
    afterPageComment.items.some((item) => item.objectId === page.id && item.type === "page_commented"),
    "document comments appear in Activity"
  );

  // 6. Permission: with workspace-wide task visibility off, a project outsider sees
  // neither the project's activity nor its tasks. Project and document filters comply.
  await db.update(workspaces).set({ membersSeeAllTasks: 0 }).where(eq(workspaces.id, ws));
  const privateProject = (await lib.createProject({
    workspaceId: ws,
    name: "Restricted activity project",
    createdBy: alex.id,
  })) as { id: string };
  const privateTask = (await lib.createIssue(
    ws,
    { title: "Restricted activity task", project: privateProject.id },
    actor
  )) as { issue: { id: string } };
  const outsider = await activity.listWorkspaceActivity(ws, sam.id, { limit: 100 });
  assert(
    !outsider.items.some((item) => item.objectId === privateProject.id || item.objectId === privateTask.issue.id),
    "a project outsider must not see its activity"
  );
  const insider = await activity.listWorkspaceActivity(ws, alex.id, { limit: 100 });
  assert(
    insider.items.some((item) => item.objectId === privateProject.id),
    "the project creator still sees its activity"
  );
  await db.update(workspaces).set({ membersSeeAllTasks: 1 }).where(eq(workspaces.id, ws));

  // 7. Keyset pagination: small pages resume without duplicates or gaps.
  for (let index = 0; index < 5; index += 1) {
    await lib.addComment(ws, issueId, `Paging ${index}`, actor);
  }
  const seen: string[] = [];
  let cursor: string | null = null;
  let pagesRead = 0;
  let lastAt = "9999";
  do {
    const pageResult = await activity.listWorkspaceActivity(ws, alex.id, { limit: 3, cursor });
    if (pageResult.items.length === 0) break;
    for (const item of pageResult.items) {
      assert(!seen.includes(item.id), "pagination must not repeat an event");
      seen.push(item.id);
      assert(item.createdAt <= lastAt, "pagination stays chronological");
      lastAt = item.createdAt;
    }
    cursor = pageResult.nextCursor;
    pagesRead += 1;
    if (pagesRead > 40) break;
  } while (cursor);
  assert(pagesRead > 1, "pagination reads more than one page");
  const onePage = await activity.listWorkspaceActivity(ws, alex.id, { limit: 50 });
  assert(
    onePage.items.every((item, index) => seen[index] === item.id),
    "paginated activity matches the single-page order without gaps or repeats"
  );
  assert(seen.length >= 8, "pagination returns the full recent feed");

  // 7. Team › Activity (design-final p11): "Agents and people", a person's agents, edits, reviews.
  const now = new Date().toISOString();
  db.$client.prepare(`INSERT INTO workspace_agents (id, workspace_id, name, source, personal, created_by, manager_id, created_at, updated_at)
    VALUES ('agent-scout', ?, 'Scout Check', 'harness', 0, ?, ?, ?, ?)`).run(ws, sam.id, sam.id, now, now);
  const { recordActivity } = await import("../src/lib/activity");
  const { personalAgentLabel } = await import("../src/lib/org/personal-agents");
  const taskEvent = (label: string, type: string, data: Record<string, unknown> = {}) => recordActivity({
    workspaceId: ws, objectType: "task", objectId: issueId, type, data,
    actor: { kind: "key", label }, projectId: project.id, visibility: "project",
  });
  await taskEvent(personalAgentLabel(sam.id), "commented");
  await taskEvent("Scout Check", "agent_review_requested", { agent: "Scout Check", reviewerId: alex.id, minutes: 7 });
  await taskEvent(personalAgentLabel(alex.id), "commented");
  const agentsOnly = await activity.listWorkspaceActivity(ws, alex.id, { kind: "agents", limit: 50 });
  assert(agentsOnly.items.length >= 3 && agentsOnly.items.every((item) => !item.actor), "Agents lists only what agents did");
  const peopleOnly = await activity.listWorkspaceActivity(ws, alex.id, { kind: "people", limit: 50 });
  assert(peopleOnly.items.length > 0 && peopleOnly.items.every((item) => item.actor), "People leaves agents out");
  const samsAgents = (await activity.listWorkspaceActivity(ws, alex.id, { kind: "agents", personId: sam.id, limit: 50 })).items as unknown as Array<{
    type: string; agentActor: string | null; agentOwnerId: string | null; reviewer: { id: string } | null; data: Record<string, unknown>;
  }>;
  assert(samsAgents.length === 2, "a person's agents are their personal agent and the shared agents they manage");
  assert(samsAgents.some((item) => item.agentOwnerId === sam.id), "the personal agent says whose it is");
  const review = samsAgents.find((item) => item.type === "agent_review_requested");
  assert(review?.reviewer?.id === alex.id && review.data.minutes === 7, "a finished run names its reviewer and how long it took");
  const samAndAgents = await activity.listWorkspaceActivity(ws, alex.id, { personId: sam.id, limit: 50 });
  assert(samAndAgents.items.some((item) => item.actor?.id === sam.id) && samAndAgents.items.some((item) => !item.actor), "Agents and people lists the person and their agents");
  const samPeople = await activity.listWorkspaceActivity(ws, alex.id, { kind: "people", personId: sam.id, limit: 50 });
  assert(samPeople.items.every((item) => item.actor?.id === sam.id), "People with a person is only that person");
  const commented = (await activity.listWorkspaceActivity(ws, alex.id, { personId: alex.id, kind: "people", limit: 50 })).items as unknown as Array<{ type: string; quote: string | null }>;
  assert(commented.some((item) => item.type === "commented" && item.quote === "Activity comment"), "a comment row carries what was said");

  const editPage = (await pagesLib.createPage(ws, alex.id, { title: "Edited page" })) as { id: string };
  await pagesLib.setPageShared(ws, editPage.id, alex.id, true);
  for (const text of ["first", "second", "third"]) {
    await pagesLib.updatePage(ws, editPage.id, alex.id, { doc: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] }) });
  }
  const edits = (await activity.listWorkspaceActivity(ws, sam.id, { objectType: "document", limit: 50 })).items.filter((item) => item.objectId === editPage.id && item.type === "page_edited");
  assert(edits.length === 1, `three edits in an hour are one "edited" row (got ${edits.length})`);

  console.log("check-activity-feed: pass");
}

main().catch((err) => {
  console.error("check-activity-feed: fail -", err instanceof Error ? err.message : err);
  process.exit(1);
});
