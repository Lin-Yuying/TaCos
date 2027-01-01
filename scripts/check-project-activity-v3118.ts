import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-v3118-"));
process.env.TACOS_DATA_DIR = tmp;

async function main() {
  const { getDb } = await import("../src/db/client");
  const { users, workspaces, workspaceMembers } = await import("../src/db/schema");
  const { createProject, getOverviewDocEditDiff, listOverviewDocEdits, setMembersSeeAllTasks, setProjectCollaborator, updateProject } = await import("../src/lib/issues");
  const { createPage, setPageShared, updatePage } = await import("../src/lib/pages");
  const { postBoardMessage } = await import("../src/lib/project-board");
  const { publishProjectOverviewUpdate, patchProjectOverview } = await import("../src/lib/project-overview-store");
  const { publishArtifact } = await import("../src/lib/artifacts");
  const { addProjectLink } = await import("../src/lib/resources");
  const { createMilestone } = await import("../src/lib/planning/milestones");
  const { listWorkspaceActivity } = await import("../src/lib/activity");
  const { personalAgentLabel } = await import("../src/lib/org/personal-agents");
  const { openOrCreatePeerThread } = await import("../src/lib/org/peer-messaging");

  const db = getDb();
  const now = new Date().toISOString();
  const wsId = "ws-v3118";
  db.insert(users).values([
    { id: "alice", username: "alice", displayName: "Alice", passwordHash: "x", kind: "person", createdAt: now },
    { id: "bob", username: "bob", displayName: "Bob", passwordHash: "x", kind: "person", createdAt: now },
    { id: "carol", username: "carol", displayName: "Carol", passwordHash: "x", kind: "person", createdAt: now },
  ] as never).run();
  db.insert(workspaces).values({
    id: wsId,
    key: "LAB",
    name: "Lab",
    createdBy: "alice",
    membersSeeAllTasks: 0,
    createdAt: now,
  } as never).run();
  db.insert(workspaceMembers).values([
    { workspaceId: wsId, userId: "alice", role: "admin", createdAt: now },
    { workspaceId: wsId, userId: "bob", role: "member", createdAt: now },
    { workspaceId: wsId, userId: "carol", role: "member", createdAt: now },
  ] as never).run();

  const proj = await createProject({ workspaceId: wsId, name: "Alpha", createdBy: "alice" });
  await setProjectCollaborator(wsId, proj.id, "alice", "bob", "edit");

  // 1. Bob creates a doc inside the project -> defaults to shared & visible to Alice in project/team activity.
  const projDoc = await createPage(wsId, "bob", { projectId: proj.id, title: "Bob Research" }, { via: "mcp", activityActor: { kind: "key", label: personalAgentLabel("bob") } });
  assert.equal(projDoc.shared, true, "project doc defaults to shared");
  await updatePage(wsId, projDoc.id, "bob", { doc: "# Findings\nKey insight" }, { via: "mcp", activityActor: { kind: "key", label: personalAgentLabel("bob") } });

  // 2. Bob creates a standalone private doc -> remains private & invisible to Alice.
  const privDoc = await createPage(wsId, "bob", { title: "Bob Private Notes", doc: "secret" });
  assert.equal(privDoc.shared, false, "standalone doc defaults to private");

  // 3. Project board, update, property, overview edit, artifact, link, milestone all write activity.
  await postBoardMessage({ workspaceId: wsId, projectId: proj.id, body: "Board broadcast from Bob", authorId: "bob" });
  await publishProjectOverviewUpdate(wsId, proj.id, "bob", "on_track", "Milestone 1 shipping smoothly");
  await patchProjectOverview(wsId, proj.id, "bob", "status", "active");
  await updateProject(wsId, proj.id, { doc: "# Alpha Plan\nUpdated scope by Bob" }, "bob");
  await publishArtifact({ workspaceId: wsId, projectId: proj.id, name: "results.csv", contentText: "a,b\n1,2", createdBy: "bob" });
  await addProjectLink(wsId, proj.id, "bob", { url: "https://example.com/spec", title: "Spec" });
  await createMilestone(wsId, proj.id, { name: "Beta Launch", targetDate: "2027-02-01" }, "bob");

  // 4. Alice sees ALL of Bob's & Bob's agent's project activity, and NONE of Bob's private doc!
  const aliceProjFeed = await listWorkspaceActivity(wsId, "alice", { projectId: proj.id, limit: 50 });
  const types = new Set(aliceProjFeed.items.map((i) => i.type));
  for (const expected of [
    "page_created",
    "page_edited",
    "board_posted",
    "project_update_posted",
    "project_property_changed",
    "overview_edited",
    "artifact_published",
    "resource_added",
    "milestone_created",
  ]) {
    assert.ok(types.has(expected), `Alice should see ${expected} in project activity (got: ${[...types].join(", ")})`);
  }
  const docCreatedEvent = aliceProjFeed.items.find((i) => i.type === "page_created" && i.objectId === projDoc.id);
  assert.ok(docCreatedEvent?.agentOwner === "Bob", `Agent attribution should identify Bob's agent, got ${docCreatedEvent?.agentOwner}`);

  const aliceGlobalFeed = await listWorkspaceActivity(wsId, "alice", { limit: 50 });
  assert.ok(!aliceGlobalFeed.items.some((i) => i.objectId === privDoc.id), "Bob's private doc must never appear in Alice's activity");

  // 5. Carol (not a member of Alpha while membersSeeAllTasks=0) sees ZERO Alpha activity!
  const carolFeed = await listWorkspaceActivity(wsId, "carol", { limit: 50 });
  assert.equal(carolFeed.items.filter((i) => i.projectId === proj.id).length, 0, "Outsider Carol must not see hidden project activity");

  // 6. Flipping projDoc to private hides its activity from Alice immediately.
  await setPageShared(wsId, projDoc.id, "bob", false);
  const aliceAfterPrivate = await listWorkspaceActivity(wsId, "alice", { projectId: proj.id, limit: 50 });
  assert.ok(!aliceAfterPrivate.items.some((i) => i.objectId === projDoc.id), "Flipped-to-private project doc must disappear from Alice's activity");

  // 7. Overview edit summary & lazy diff retrieval work cleanly.
  const edits = await listOverviewDocEdits(wsId, proj.id);
  assert.ok(edits.length >= 1, "Overview edit recorded");
  assert.ok(edits[0].summary.includes("Alpha Plan"), `Summary should be plain prose, got "${edits[0].summary}"`);
  const diff = await getOverviewDocEditDiff(wsId, proj.id, edits[0].id, "alice");
  assert.ok(diff.after.includes("Updated scope by Bob"), "Lazy diff returns before/after markdown");

  // 8. Peer thread helper creates & reuses thread cleanly.
  const peer1 = await openOrCreatePeerThread(wsId, "alice", "bob");
  const peer2 = await openOrCreatePeerThread(wsId, "bob", "alice");
  assert.equal(peer1.threadId, peer2.threadId, "Peer thread is shared symmetrically between Alice and Bob");

  // 9. When workspace opens membersSeeAllTasks=1, Carol sees Alpha's project activity too.
  await setMembersSeeAllTasks(wsId, true);
  const carolAfterOpen = await listWorkspaceActivity(wsId, "carol", { projectId: proj.id, limit: 50 });
  assert.ok(carolAfterOpen.items.some((i) => i.type === "board_posted"), "Once workspace is open, Carol sees Alpha activity");

  console.log("check-project-activity-v3118: PASS (all 9 assertions verified)");
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });
