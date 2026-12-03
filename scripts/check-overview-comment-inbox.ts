import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "tacos-overview-notice-"));
process.env.TACOS_DATA_DIR = dir;
process.env.TACOS_SEED_DEMO = "1";

async function main() {
  const { getDb } = await import("../src/db/client");
  const { notifications, projects, users } = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const {
    addOverviewComment, addNotificationMute, removeNotificationMute, listNotificationPage,
    notificationCounts, removeOverviewGrant, saveNotificationPrefs,
    setMembersSeeAllTasks, setProjectCollaborator,
  } = await import("../src/lib/issues");
  const { followScope, setWatchMuted, unfollowScope } = await import("../src/lib/watchers");
  const db = getDb();
  const project = db.select().from(projects).where(eq(projects.name, "Core")).get()!;
  const alex = db.select().from(users).where(eq(users.username, "alex")).get()!;
  const sam = db.select().from(users).where(eq(users.username, "sam")).get()!;
  const ws = project.workspaceId;
  const anchor = { quote: "passage", occurrence: 2 };
  const rows = async (userId: string) => (await listNotificationPage(ws, userId, { tab: "unread" })).rows
    .filter((row) => row.type === "project_commented");
  await setProjectCollaborator(ws, project.id, alex.id, sam.id, "comment");
  await followScope(ws, alex.id, "project", project.id);
  await addOverviewComment(ws, project.id, alex.id, "An anchored note", anchor);
  const result = await addOverviewComment(ws, project.id, sam.id, "A reply", anchor, true);
  const id = result.find((comment) => comment.body === "A reply")?.id;
  assert.ok(id);
  const items = await rows(alex.id);
  assert.equal(items.length, 1, "watcher and reply participant receive one notice total");
  assert.deepEqual(items[0].data, { actorName: sam.displayName, title: project.name, projectId: project.id, commentId: id });
  assert.equal((await rows(sam.id)).length, 0, "no self-notice");
  assert.equal((await notificationCounts(ws, alex.id)).unread, 1);
  assert.equal((await notificationCounts(ws, alex.id)).mentions, 0);

  await unfollowScope(ws, alex.id, "project", project.id);
  await addOverviewComment(ws, project.id, sam.id, "Another occurrence", { ...anchor, occurrence: 1 }, true);
  assert.equal((await rows(alex.id)).length, 1, "other occurrence does not reach the old thread");
  await addOverviewComment(ws, project.id, sam.id, "Direct thread reply", anchor, true);
  assert.equal((await rows(alex.id)).length, 2, "reply reaches an unfollowed participant");
  await addOverviewComment(ws, project.id, sam.id, "New post, not a reply", anchor);
  assert.equal((await rows(alex.id)).length, 2, "new post respects Unfollow even with the same quote");

  await followScope(ws, alex.id, "project", project.id);
  await setWatchMuted(ws, alex.id, "project", project.id, true);
  await addOverviewComment(ws, project.id, sam.id, "Muted follow", anchor, true);
  await setWatchMuted(ws, alex.id, "project", project.id, false);
  await addNotificationMute(ws, alex.id, "project", project.id, project.name);
  await addOverviewComment(ws, project.id, sam.id, "Muted in Inbox", anchor, true);
  await removeNotificationMute(ws, alex.id, "project", project.id);
  await saveNotificationPrefs(ws, alex.id, { comments: false });
  await addOverviewComment(ws, project.id, sam.id, "Comments off", anchor, true);
  assert.equal((await rows(alex.id)).length, 2, "all three mute controls work");

  await addOverviewComment(ws, project.id, alex.id, "General Overview comment");
  assert.equal((await rows(sam.id)).length, 1, "general Overview comment reaches a follower");
  await setMembersSeeAllTasks(ws, false);
  assert.equal((await rows(sam.id)).length, 1, "roster and grant preserve visibility");
  await removeOverviewGrant(ws, project.id, alex.id, sam.id);
  await addOverviewComment(ws, project.id, alex.id, "Now private");
  assert.equal((await rows(sam.id)).length, 0);
  assert.equal((await notificationCounts(ws, sam.id)).unread, 0);
  assert.equal((await listNotificationPage(ws, sam.id, { tab: "all", q: project.name })).rows.length, 0);
  assert.equal(db.select().from(notifications).where(eq(notifications.userId, sam.id)).all().length, 1, "revoked user got no new row");
  console.log("check-overview-comment-inbox: forwarding, exact anchor, dedupe, unread, mute, preferences and access passed");
}
main().catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => rmSync(dir, { recursive: true, force: true }));
