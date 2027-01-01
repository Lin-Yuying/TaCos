/**
 * Comprehensive regression suite for the v3.1.21 permission & access-control overhaul.
 * Run: npx tsx scripts/check-permissions-v3121.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-perm-v3121-"));
process.env.TACOS_DATA_DIR = tmpRoot;
process.env.TACOS_SEED_DEMO = "0";
process.env.TACOS_SECRET = "test-secret-v3121-permissions-check";

async function expectStatus(fn: () => Promise<unknown>, expected: number, label: string) {
  let err: unknown = null;
  try {
    await fn();
  } catch (e) {
    err = e;
  }
  assert.ok(err, `${label}: expected error with status ${expected}, but succeeded`);
  const actual = (err as { status?: number }).status;
  assert.equal(actual, expected, `${label}: expected status ${expected}, got ${String(actual)} (${String(err)})`);
}

async function main() {
  const { getDb } = await import("../src/db/client");
  const schema = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const sandbox = await import("../src/lib/harness/sandbox");
  const managers = await import("../src/lib/org/managers");
  const agentsLib = await import("../src/lib/workspace-agents");
  const issues = await import("../src/lib/issues");
  const pages = await import("../src/lib/pages");
  const pageComments = await import("../src/lib/page-comments");
  const pageLinks = await import("../src/lib/page-links");
  const board = await import("../src/lib/project-board");
  const overviewStore = await import("../src/lib/project-overview-store");
  const notes = await import("../src/lib/org/project-notes");
  const taskFields = await import("../src/lib/task-fields");
  const search = await import("../src/lib/search");
  const activity = await import("../src/lib/activity");
  const team = await import("../src/lib/org/team");
  const usage = await import("../src/lib/agent-usage");
  const peer = await import("../src/lib/org/peer-messaging");
  const threads = await import("../src/lib/agent-threads");
  const agentTools = await import("../src/lib/agent-tools");
  const artifacts = await import("../src/lib/artifacts");
  const { writeWorkspaceExport } = await import("../src/lib/export/workspace");
  const { ZipReader } = await import("../src/lib/transfer/zip");

  const db = getDb();
  const now = new Date().toISOString();

  // -------------------------------------------------------------------------
  // 1. Sandbox Seatbelt rule ordering + sensitive host path rejection
  // -------------------------------------------------------------------------
  const home = os.homedir();
  const filteredRo = sandbox.normalizeSandboxReadonlyPaths([
    path.join(home, ".ssh"),
    path.join(home, ".tacos"),
    path.join(home, ".aws"),
    path.join(home, ".codex"),
    path.join(home, "Library", "Keychains"),
    tmpRoot,
  ]);
  assert.ok(!filteredRo.some((p) => p.includes(".ssh") || p.includes(".tacos") || p.includes(".aws") || p.includes(".codex") || p.includes("Keychains")), "sensitive host paths stripped from readonly paths");
  assert.ok(filteredRo.includes(path.resolve(tmpRoot)), "safe temp path preserved");

  const safeRoDir = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-safe-ro-"));
  const seatbelt = sandbox.buildSeatbeltProfile({
    workdir: tmpRoot,
    readonlyPaths: [home, path.join(home, ".ssh"), safeRoDir],
  });
  const roAllowIdx = seatbelt.indexOf(`(subpath "${path.resolve(safeRoDir)}")`);
  const sshDenyIdx = seatbelt.indexOf(`(subpath "${path.join(home, ".ssh")}")`);
  const workdirFinalIdx = seatbelt.lastIndexOf(`(subpath "${path.resolve(tmpRoot)}")`);
  assert.ok(!seatbelt.includes(`(allow file-read*\n  (subpath "${home}")`), "home directory itself cannot be granted as readonlyPath");
  assert.ok(roAllowIdx > 0 && sshDenyIdx > roAllowIdx, "Seatbelt deny for sensitive dirs MUST appear after roDirs allow (last-match-wins)");
  assert.ok(workdirFinalIdx > sshDenyIdx, "workdir re-allowed after sensitive denies");
  fs.rmSync(safeRoDir, { recursive: true, force: true });

  // -------------------------------------------------------------------------
  // Seed workspace & users: owner, admin, lead, viewer, commenter, editor, outsider
  // -------------------------------------------------------------------------
  const wsId = "ws-perm-v3121";
  const usersList = [
    { id: "u-owner", username: "p_owner", displayName: "Owner", email: "owner@example.com", role: "admin" },
    { id: "u-admin", username: "p_admin", displayName: "Admin", email: "admin@example.com", role: "admin" },
    { id: "u-lead", username: "p_lead", displayName: "Lead", email: "lead@example.com", role: "member" },
    { id: "u-view", username: "p_viewer", displayName: "Viewer", email: "viewer@example.com", role: "member" },
    { id: "u-comment", username: "p_commenter", displayName: "Commenter", email: "commenter@example.com", role: "member" },
    { id: "u-edit", username: "p_editor", displayName: "Editor", email: "editor@example.com", role: "member" },
    { id: "u-out", username: "p_outsider", displayName: "Outsider", email: "outsider@example.com", role: "member" },
  ] as const;

  db.insert(schema.workspaces)
    .values({ id: wsId, name: "Perm WS", key: "PERM", createdBy: "u-owner", membersSeeAllTasks: 0, createdAt: now })
    .run();
  for (const u of usersList) {
    db.insert(schema.users)
      .values({ id: u.id, username: u.username, displayName: u.displayName, email: u.email, passwordHash: "x", kind: "person", createdAt: now })
      .run();
    db.insert(schema.workspaceMembers)
      .values({ workspaceId: wsId, userId: u.id, role: u.role, createdAt: now })
      .run();
  }

  // Create project A led by u-lead, project B led by u-owner (hidden from u-lead & u-out)
  const projA = await issues.createProject({ workspaceId: wsId, name: "Alpha", key: "ALP", createdBy: "u-lead" });
  const projB = await issues.createProject({ workspaceId: wsId, name: "Beta", key: "BET", createdBy: "u-owner" });

  // Assign unified roles on projA: u-view=view, u-comment=comment, u-edit=edit
  await issues.setProjectCollaborator(wsId, projA.id, "u-lead", "u-view", "view");
  await issues.setProjectCollaborator(wsId, projA.id, "u-lead", "u-comment", "comment");
  await issues.setProjectCollaborator(wsId, projA.id, "u-lead", "u-edit", "edit");

  // Admins cannot be downgraded or removed from a project
  await expectStatus(() => issues.setProjectCollaborator(wsId, projA.id, "u-lead", "u-admin", "view"), 400, "cannot downgrade workspace admin");
  await expectStatus(() => issues.removeProjectMember(wsId, projA.id, "u-lead", "u-admin"), 400, "cannot remove workspace admin");

  // -------------------------------------------------------------------------
  // 2. Host sovereignty & agent manager restrictions
  // -------------------------------------------------------------------------
  const sharedAgent = await agentsLib.createAgent({
    workspaceId: wsId,
    userId: "u-edit",
    name: "HostAgent",
    source: "harness",
    engine: "codex",
    projectIds: [projA.id],
    sandboxReadonlyPaths: [tmpRoot],
  });
  // Non-admin cannot reassign manager
  await expectStatus(
    () => Promise.resolve(managers.setAgentManager(wsId, "u-edit", sharedAgent.id, "u-admin")),
    403,
    "non-admin cannot reassign agent manager"
  );
  // Non-host admin cannot edit host's sandboxReadonlyPaths
  await expectStatus(
    () => agentsLib.updateAgent({ workspaceId: wsId, userId: "u-admin", agentId: sharedAgent.id, patch: { sandboxReadonlyPaths: ["/tmp"] } }),
    403,
    "non-host admin cannot change host sandboxReadonlyPaths"
  );
  // Admin reassigns manager -> sandbox_readonly_paths automatically reset to []
  managers.setAgentManager(wsId, "u-admin", sharedAgent.id, "u-admin");
  const afterTransfer = db.$client
    .prepare("SELECT manager_id AS managerId, sandbox_readonly_paths AS ro FROM workspace_agents WHERE id = ?")
    .get(sharedAgent.id) as { managerId: string; ro: string };
  assert.equal(afterTransfer.managerId, "u-admin", "admin reassigned manager");
  assert.equal(afterTransfer.ro, "[]", "manager reassignment resets sandbox_readonly_paths");

  // -------------------------------------------------------------------------
  // 3. Unified 4-level project role enforcement
  // -------------------------------------------------------------------------
  const leadActor = { kind: "user" as const, userId: "u-lead", displayName: "Lead" };
  const viewActor = { kind: "user" as const, userId: "u-view", displayName: "Viewer" };
  const commentActor = { kind: "user" as const, userId: "u-comment", displayName: "Commenter" };
  const editActor = { kind: "user" as const, userId: "u-edit", displayName: "Editor" };

  const taskA = await issues.createIssue(wsId, { title: "Alpha Task", project: projA.key }, leadActor);
  const taskB = await issues.createIssue(wsId, { title: "Secret Beta Task", project: projB.key }, { kind: "user", userId: "u-owner", displayName: "Owner" });

  // View role: blocked from all task writes, comments, board posts, notes, milestones, fields
  await expectStatus(() => issues.createIssue(wsId, { title: "No", project: projA.key }, viewActor), 403, "view cannot create task");
  await expectStatus(() => issues.updateIssue(wsId, taskA.issue.id, { title: "No" }, viewActor), 403, "view cannot update task");
  await expectStatus(() => issues.claimIssue(wsId, taskA.issue.id, "u-view"), 403, "view cannot claim task");
  await expectStatus(() => issues.deleteIssue(wsId, taskA.issue.id, viewActor), 403, "view cannot delete task");
  await expectStatus(() => issues.addComment(wsId, taskA.issue.id, "nope", viewActor), 403, "view cannot comment on task");
  await expectStatus(() => board.postBoardMessage({ workspaceId: wsId, projectId: projA.id, body: "nope", authorId: "u-view" }), 403, "view cannot post to board");
  await expectStatus(() => notes.recordProjectNote({ workspaceId: wsId, projectId: projA.id, viewerId: "u-view", kind: "excluded", title: "x", reason: "y", createdBy: "u-view" }), 403, "view cannot record project note");

  // Comment role: CAN comment & post to board, CANNOT edit tasks or pin board
  const commentedTask = await issues.addComment(wsId, taskA.issue.id, "good idea", commentActor);
  assert.equal(commentedTask.comments.length, 1, "comment role can add task comment");
  const commentId = commentedTask.comments[0].id;
  await expectStatus(() => issues.toggleCommentReaction(wsId, taskA.issue.id, commentId, "👍", "u-view"), 403, "view cannot react to task comment");
  await issues.toggleCommentReaction(wsId, taskA.issue.id, commentId, "👍", "u-comment");

  await expectStatus(() => issues.createIssue(wsId, { title: "No", project: projA.key }, commentActor), 403, "comment cannot create task");
  await expectStatus(() => issues.updateIssue(wsId, taskA.issue.id, { title: "No" }, commentActor), 403, "comment cannot update task");
  const postedBoard = await board.postBoardMessage({ workspaceId: wsId, projectId: projA.id, body: "Board hi @outsider", authorId: "u-comment" });
  const boardMsgId = postedBoard.id;
  await expectStatus(() => board.togglePinBoardMessage(wsId, projA.id, boardMsgId, "u-comment"), 403, "comment cannot pin board message");

  // Edit role: CAN edit tasks & fields, CANNOT pause project, toggle autoApprove, or pin board
  const editedTask = await issues.createIssue(wsId, { title: "Editor Task", project: projA.key }, editActor);
  assert.equal(editedTask.issue.title, "Editor Task", "edit role can create task");
  const field = await taskFields.createTaskField(wsId, "u-owner", { name: "Stage", type: "text" });
  await expectStatus(() => taskFields.setTaskFieldValue(wsId, taskA.issue.id, field.id, "v1", "u-comment", commentActor), 403, "comment cannot set task field");
  await taskFields.setTaskFieldValue(wsId, taskA.issue.id, field.id, "v1", "u-edit", editActor);
  await expectStatus(() => board.togglePinBoardMessage(wsId, projA.id, boardMsgId, "u-edit"), 403, "edit cannot pin board message");
  await expectStatus(() => overviewStore.patchProjectOverview(wsId, projA.id, "u-edit", "status", "paused"), 403, "edit cannot pause project");
  await expectStatus(() => overviewStore.patchProjectOverview(wsId, projA.id, "u-edit", "mcpAutoApproveIssues", "true"), 403, "edit cannot toggle autoApprove");

  // Manage role (lead & admin): CAN pause/resume, toggle autoApprove, pin & delete others' board messages
  await overviewStore.patchProjectOverview(wsId, projA.id, "u-lead", "mcpAutoApproveIssues", "true");
  await board.togglePinBoardMessage(wsId, projA.id, boardMsgId, "u-lead", true);
  await board.deleteBoardMessage(wsId, projA.id, boardMsgId, "u-admin");

  // Admin can trash and permanently purge another user's project (fixes 409!)
  const tempProj = await issues.createProject({ workspaceId: wsId, name: "TempProj", key: "TMP", createdBy: "u-lead" });
  await issues.trashProject(wsId, tempProj.id, "u-admin");
  await issues.purgeProject(wsId, tempProj.id, "u-admin");

  // -------------------------------------------------------------------------
  // 4. Documents, Project Lead visibility, Cross-project moves, Duplicate, Export, Orphaned docs
  // -------------------------------------------------------------------------
  // Teammate creates a shared project doc in projA; Project Lead (u-lead) MUST see it even with members_see_all_tasks=0
  const editDoc = await pages.createPage(wsId, "u-edit", { projectId: projA.id, title: "Alpha Shared Spec", doc: "shared alpha secret" });
  assert.equal(editDoc.shared, true, "new project doc defaults shared");
  assert.ok(await pages.getPage(wsId, editDoc.id, "u-lead"), "Project Lead sees teammate's shared project doc in restricted workspace");
  assert.equal(await pages.getPage(wsId, editDoc.id, "u-out"), null, "outsider cannot see restricted project doc");

  // Project role caps doc permission on shared project doc
  assert.equal(await pages.pageLevel(editDoc, "u-view"), "view", "view collaborator capped to view on project doc");
  assert.equal(await pages.pageLevel(editDoc, "u-comment"), "comment", "comment collaborator capped to comment on project doc");
  assert.equal(await pages.pageLevel(editDoc, "u-lead"), "edit", "project lead gets edit on shared project doc");
  await expectStatus(() => pages.updatePage(wsId, editDoc.id, "u-comment", { doc: "nope" }), 403, "comment collaborator cannot edit project doc");
  await expectStatus(() => pageComments.addPageComment(wsId, editDoc.id, "u-view", { body: "nope" }), 403, "view collaborator cannot comment on project doc");
  const docComments = await pageComments.addPageComment(wsId, editDoc.id, "u-comment", { body: "looks good" });
  await expectStatus(() => pageComments.togglePageCommentReaction(wsId, editDoc.id, "u-view", docComments[0].id, "👍"), 403, "view collaborator cannot react to doc comment");

  // Cross-project move blocked for non-owner editor (cannot drag restricted-project doc out to workspace root)
  const leadDoc = await pages.createPage(wsId, "u-lead", { projectId: projA.id, title: "Lead Spec", doc: "lead spec" });
  await expectStatus(
    () => pages.previewPageMove(wsId, leadDoc.id, "u-edit", { parentId: null, projectId: null }),
    403,
    "non-owner editor cannot move restricted project doc out to standalone"
  );

  // Private project doc: stays strictly private to author (even admin cannot read); duplicating stays private!
  const privProjDoc = await pages.createPage(wsId, "u-edit", { projectId: projA.id, title: "Editor Private Draft", doc: "my diary", shared: false });
  assert.equal(await pages.getPage(wsId, privProjDoc.id, "u-owner"), null, "owner cannot see member's private doc");
  assert.equal(await pages.getPage(wsId, privProjDoc.id, "u-admin"), null, "admin cannot see member's private doc");
  const dupPriv = await pages.duplicatePage(wsId, privProjDoc.id, "u-edit");
  assert.equal(dupPriv.shared, false, "duplicating private project doc MUST stay private");

  // Export must NEVER leak private subpage under shared parent!
  const sharedParent = await pages.createPage(wsId, "u-owner", { title: "Shared Root", doc: "root", shared: true });
  const privSub = await pages.createPage(wsId, "u-owner", { parentId: sharedParent.id, title: "Private Nested Note", doc: "top secret nested", shared: false });
  const exportZip = path.join(tmpRoot, "export-v3121.zip");
  await writeWorkspaceExport(wsId, exportZip, { includeAttachments: false });
  const zipReader = await ZipReader.open(exportZip);
  try {
    const wsJsonEntry = zipReader.list().find((e) => e.name === "workspace.json")!;
    const exported = JSON.parse((await zipReader.read(wsJsonEntry, 8 * 1024 * 1024)).toString("utf8")) as { pages: { id: string }[] };
    assert.ok(exported.pages.some((p) => p.id === sharedParent.id), "shared root is exported");
    assert.ok(!exported.pages.some((p) => p.id === privSub.id), "private subpage under shared parent MUST NOT be exported");
    assert.ok(!exported.pages.some((p) => p.id === privProjDoc.id), "private project doc MUST NOT be exported");
  } finally {
    await zipReader.close();
  }

  // Orphaned shared doc can be edited & deleted by workspace admin, while H-07 non-owned subpage survives
  const editChild = await pages.createPage(wsId, "u-lead", { parentId: editDoc.id, title: "Lead Child", doc: "keep me" });
  await pages.updatePage(wsId, editDoc.id, "u-admin", { doc: "admin maintained" });
  const delIds = await pages.deletePage(wsId, editDoc.id, "u-admin");
  assert.ok(delIds.includes(editDoc.id), "admin can delete another user's shared doc");
  assert.ok(!delIds.includes(editChild.id), "H-07 preserved when admin deletes parent");
  assert.ok(await pages.getPage(wsId, editChild.id, "u-lead"), "non-owned subpage reparented alive");

  // Unsharing parent detaches non-owned shared child and clears stale page_access
  const parent2 = await pages.createPage(wsId, "u-owner", { title: "Parent2", doc: "p2", shared: true });
  await pages.setPageMemberLevel(wsId, parent2.id, "u-owner", "u-edit", "edit");
  const child2 = await pages.createPage(wsId, "u-edit", { parentId: parent2.id, title: "Child2", doc: "c2" });
  await pages.setPageShared(wsId, parent2.id, "u-owner", false);
  const child2After = await pages.getPage(wsId, child2.id, "u-edit");
  assert.ok(child2After && child2After.parentId === null, "unsharing parent detaches non-owned child to top-level");
  const staleAccess = db.select().from(schema.pageAccess).where(eq(schema.pageAccess.pageId, parent2.id)).all();
  assert.equal(staleAccess.length, 0, "unsharing clears stale page_access rows");

  // -------------------------------------------------------------------------
  // 5. Search isolation for restricted project docs/comments/threads/attachments
  // -------------------------------------------------------------------------
  const betaDoc = await pages.createPage(wsId, "u-owner", { projectId: projB.id, title: "BetaLaunchSecretDoc", doc: "uniqueBetaDocToken991" });
  await pageComments.addPageComment(wsId, betaDoc.id, "u-owner", { body: "uniqueBetaCommentToken992" });
  const betaThread = await threads.startAgentThread({ workspaceId: wsId, projectId: projB.id, visibility: "shared", engine: "codex", userId: "u-owner" });
  await threads.appendAgentMessage({ threadId: betaThread.id, role: "user", content: "uniqueBetaThreadToken993", authorId: "u-owner" });
  assert.equal((await search.searchWorkspace(wsId, "u-out", "uniqueBetaDocToken991")).length, 0, "search hides restricted project doc");
  assert.equal((await search.searchWorkspace(wsId, "u-out", "uniqueBetaCommentToken992")).length, 0, "search hides restricted project doc comment");
  assert.equal((await search.searchWorkspace(wsId, "u-out", "uniqueBetaThreadToken993")).length, 0, "search hides restricted project shared thread");

  // -------------------------------------------------------------------------
  // 6. Peer-agent & scoped agent tool isolation
  // -------------------------------------------------------------------------
  await expectStatus(
    () => peer.openOrCreatePeerThread(wsId, "u-owner", "u-out", projB.id),
    403,
    "peer thread rejects project hidden from peer"
  );
  const peerOpened = await peer.openOrCreatePeerThread(wsId, "u-owner", "u-lead", "");
  await expectStatus(
    () => threads.setAgentThreadVisibility(wsId, "u-owner", peerOpened.threadId, "shared"),
    400,
    "peer_agent thread cannot be made shared"
  );
  // Scoped agent tool cannot read private docs, other projects, inbox, or create projects
  const scopedCtx: import("../src/lib/agent-tools").AgentToolContext = {
    workspaceId: wsId,
    projectId: projA.id,
    projectKey: projA.key,
    userId: "u-edit",
    threadId: peerOpened.threadId,
    allowCrossWorkspace: false,
    allowedProjectIds: [projA.id],
    allowPrivateDocs: false,
  };
  const listedDocs = JSON.parse((await agentTools.executeAgentTool(scopedCtx, "list_docs", {})).text) as { docs: { id: string }[] };
  assert.ok(!listedDocs.docs.some((d) => d.id === privProjDoc.id), "scoped agent list_docs excludes private docs");
  await expectStatus(() => agentTools.executeAgentTool(scopedCtx, "get_doc", { id: privProjDoc.id }), 404, "scoped agent get_doc hides private doc");
  await expectStatus(() => agentTools.executeAgentTool(scopedCtx, "create_project", { workspace: "PERM", name: "Rogue" }), 403, "scoped agent cannot create_project");
  await expectStatus(() => agentTools.executeAgentTool(scopedCtx, "list_inbox", {}), 403, "peer/shared context cannot call list_inbox");
  await expectStatus(() => agentTools.executeAgentTool({ ...scopedCtx, readOnly: true }, "create_tasks", { workspace: "PERM", project: projA.key, tasks: [{ title: "x" }] }), 403, "readOnly blocks write tools");

  // -------------------------------------------------------------------------
  // 7. Artifacts localPath jail, API key self-approval, Team email redaction, Usage & Activity
  // -------------------------------------------------------------------------
  await expectStatus(
    () => artifacts.publishArtifact({ workspaceId: wsId, projectId: projA.id, name: "passwd", localPath: "/etc/passwd", createdBy: "u-lead" }),
    403,
    "publishArtifact rejects arbitrary host file /etc/passwd"
  );
  const dbFilePath = path.join(tmpRoot, "tacos.db");
  await expectStatus(
    () => artifacts.publishArtifact({ workspaceId: wsId, projectId: projA.id, name: "db", localPath: dbFilePath, createdBy: "u-lead" }),
    403,
    "publishArtifact rejects tacos.db"
  );

  // API key self-approval blocked even when mcpAutoApproveIssues is enabled
  const pendingKeyTask = await issues.createIssue(
    wsId,
    { title: "Pending Key Draft", project: projB.key },
    { kind: "key", label: "api:bot", via: "api" }
  );
  await overviewStore.patchProjectOverview(wsId, projB.id, "u-owner", "mcpAutoApproveIssues", "true");
  await expectStatus(
    () => issues.reviewIssue(wsId, pendingKeyTask.issue.id, "u-owner", "approve", { kind: "key", label: "api:bot", via: "api" }),
    403,
    "API key cannot self-approve even with mcpAutoApproveIssues=true"
  );
  await expectStatus(
    () => issues.addComment(wsId, pendingKeyTask.issue.id, "ok", { kind: "key", label: "api:bot", via: "api" }, { reviewState: "approve" }),
    403,
    "API key cannot self-approve via addComment reviewState"
  );
  // Human owner CAN still approve!
  await issues.reviewIssue(wsId, pendingKeyTask.issue.id, "u-owner", "approve");

  // Team email redaction for non-admins
  const teamAsMember = team.teamOverview(wsId, new Date(), "u-out");
  const ownerRowForMember = teamAsMember.people.find((p) => p.id === "u-owner");
  const selfRowForMember = teamAsMember.people.find((p) => p.id === "u-out");
  assert.equal(ownerRowForMember?.email, null, "plain member does not see other members' emails");
  assert.equal(selfRowForMember?.email, "outsider@example.com", "member still sees own email");
  const teamAsAdmin = team.teamOverview(wsId, new Date(), "u-admin");
  assert.equal(teamAsAdmin.people.find((p) => p.id === "u-owner")?.email, "owner@example.com", "admin sees member emails");

  // Usage hides other users' personal agent direct chats from plain members
  await usage.recordAgentUsage({
    workspaceId: wsId,
    userId: "u-owner",
    engine: "codex",
    model: "gpt-5",
    source: "api",
    usage: { inputTokens: 100, outputTokens: 50, cachedTokens: 0, reasoningTokens: 0 },
  });
  const usageForMember = await usage.agentUsageSummary(wsId, 30, "u-out");
  assert.equal(usageForMember.totals.totalTokens, 0, "plain member does not see owner's personal agent token usage");

  // Activity hides deleted tasks & restricted project docs
  await issues.deleteIssue(wsId, taskB.issue.id, { kind: "user", userId: "u-owner", displayName: "Owner" });
  const feedForOut = await activity.listWorkspaceActivity(wsId, "u-out", { scope: "all", limit: 50 });
  assert.ok(!feedForOut.items.some((item) => item.issueId === taskB.issue.id), "deleted hidden task does not appear in activity");
  assert.ok(!feedForOut.items.some((item) => item.pageId === betaDoc.id), "hidden project doc does not appear in activity");

  // Backlinks hide restricted project pages
  assert.equal((await pageLinks.listPageBacklinks(wsId, betaDoc.id, "u-out")).length, 0, "backlinks hide restricted project page");

  console.log("check-permissions-v3121: ALL PASSED");
}

main()
  .catch((err) => {
    console.error("FAIL check-permissions-v3121:", err);
    process.exitCode = 1;
  })
  .finally(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });
