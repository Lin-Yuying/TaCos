// Step 1 regression check: shared-agent delegation readability & project scoping,
// personal-agent privacy masking, shared-agent tool attribution, and structured project board / live brief.
// Run: npx tsx scripts/check-agent-collab-step1.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TACOS_DATA_DIR = mkdtempSync(join(tmpdir(), "tacos-agent-collab-step1-"));
process.env.TACOS_SEED_DEMO = "0";

async function main() {
  const { getDb, closeDb } = await import("../src/db/client");
  const agents = await import("../src/lib/workspace-agents");
  const issues = await import("../src/lib/issues");
  const threads = await import("../src/lib/agent-threads");
  const delegation = await import("../src/lib/agent-delegation");
  const { taskRuns } = await import("../src/lib/org/task-runs");
  const { executeAgentTool } = await import("../src/lib/agent-tools");
  const { postBoardMessage, listBoardMessages, toggleResolveBoardMessage } = await import("../src/lib/project-board");
  const { buildProjectBrief } = await import("../src/lib/project-brief");

  const db = getDb().$client;
  const now = new Date().toISOString();
  for (const [id, username, name] of [
    ["u-admin", "alice_admin", "Alice Admin"],
    ["u-mate", "bob_mate", "Bob Teammate"],
    ["u-out", "carol_outsider", "Carol Closed"],
  ]) {
    db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)").run(
      id,
      username,
      name,
      "fixture",
      now
    );
  }
  db.prepare("INSERT INTO workspaces(id,name,key,created_by,members_see_all_tasks,created_at) VALUES(?,?,?,?,?,?)").run(
    "ws-1",
    "Bio Lab",
    "BIO",
    "u-admin",
    0,
    now
  );
  db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws-1", "u-admin", "admin", now);
  db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws-1", "u-mate", "member", now);
  db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws-1", "u-out", "member", now);

  const project = await issues.createProject({ workspaceId: "ws-1", name: "Media DD", key: "MDD", createdBy: "u-admin" });
  await issues.addProjectMember("ws-1", project.id, "u-mate", "u-admin");

  const sharedAgent = await agents.createAgent({
    workspaceId: "ws-1",
    userId: "u-admin",
    name: "Literature Scout",
    source: "api",
    engine: "api",
  });
  const personalAgent = await agents.ensurePersonalAgent("ws-1", "u-admin");

  const created = await issues.createIssue(
    "ws-1",
    { title: "Verify CHO glycosylation patents", project: project.key },
    { kind: "user", userId: "u-admin", displayName: "Alice Admin" }
  );

  // 1. Shared agent tool attribution uses shared agent name (NOT "Alice Admin's agent"),
  //    while personal agent tool attribution uses "Alice Admin's agent".
  await executeAgentTool(
    { workspaceId: "ws-1", projectId: project.id, projectKey: project.key, userId: "u-admin", agentId: sharedAgent.id, allowCrossWorkspace: false },
    "add_comment",
    { workspace: "BIO", id: created.issue.identifier, body: "Found 5 patent families." }
  );
  await executeAgentTool(
    { workspaceId: "ws-1", projectId: project.id, projectKey: project.key, userId: "u-admin", agentId: personalAgent.id, allowCrossWorkspace: false },
    "add_comment",
    { workspace: "BIO", id: created.issue.identifier, body: "Personal note from Alice's agent." }
  );
  const afterComments = await issues.getIssueDetail("ws-1", created.issue.id, "u-mate");
  assert.ok(afterComments, "teammate sees project issue");
  const sharedComment = afterComments.comments.find((c) => c.body.includes("Found 5 patent families"));
  const personalComment = afterComments.comments.find((c) => c.body.includes("Personal note"));
  assert.equal(sharedComment?.agentAuthor, "Literature Scout", "shared agent comment keeps shared agent name");
  assert.equal(sharedComment?.agentOwner, null, "shared agent comment is not attributed as personal agent");
  assert.equal(personalComment?.agentOwner, "Alice Admin", "personal agent comment keeps owner attribution");

  // 2. Shared-agent thread is readable by project teammate (u-mate) but refused to closed-workspace non-member (u-out).
  const sharedThread = await threads.startAgentThread({
    workspaceId: "ws-1",
    projectId: project.id,
    visibility: "shared",
    engine: "api",
    userId: "u-admin",
    agentId: sharedAgent.id,
  });
  assert.equal(await threads.canSeeThread("ws-1", "u-mate", sharedThread.id), true, "project teammate reads shared thread");
  assert.equal(await threads.canSeeThread("ws-1", "u-out", sharedThread.id), false, "non-member in closed workspace cannot read project-scoped shared thread");

  // 3. Personal agent run privacy masking in taskRuns(issueId, viewerId) and delegationPanel.
  const privateThread = await threads.startAgentThread({
    workspaceId: "ws-1",
    projectId: project.id,
    visibility: "private",
    engine: "api",
    userId: "u-admin",
    agentId: personalAgent.id,
  });
  const personalRunId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO agent_runs(id,user_id,workspace_id,thread_id,issue_id,payload,status,source,agent_id,model,created_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`
  ).run(personalRunId, "u-admin", "ws-1", privateThread.id, created.issue.id, "{}", "running", "api", personalAgent.id, "gpt", now);

  const mateRuns = taskRuns(created.issue.id, "u-mate");
  assert.equal(mateRuns.length, 1);
  assert.equal(mateRuns[0].agentName, "Personal agent", "other member sees masked personal agent name");
  assert.equal(mateRuns[0].threadId, null, "other member does not see personal threadId");

  const matePanel = await delegation.delegationPanel("ws-1", created.issue.id, "u-mate");
  assert.equal(matePanel.run?.agentName, "Personal agent", "delegationPanel masks personal agent name");
  assert.equal(matePanel.run?.threadId, null, "delegationPanel hides personal threadId");
  assert.equal(matePanel.threadId, null, "delegationPanel top-level threadId is null");
  assert.deepEqual(matePanel.run?.pending, [], "delegationPanel hides personal pending approvals");

  // 4. Structured project board (directive auto-pin, help request, resolve lifecycle, live brief injection).
  const dirMsg = await postBoardMessage({
    workspaceId: "ws-1",
    projectId: project.id,
    kind: "directive",
    body: "Only include Chinese and English papers; exclude non-CN/EN articles.",
    authorId: "u-admin",
  });
  assert.equal(dirMsg.kind, "directive");
  assert.ok(dirMsg.pinnedAt, "directive auto-pins by default");

  const helpMsg = await postBoardMessage({
    workspaceId: "ws-1",
    projectId: project.id,
    kind: "help",
    body: "Need publisher PDF for DOI 10.1000/xyz (403 on OA curl).",
    authorId: "u-mate",
    agentLabel: "Media_DSH",
  });
  assert.equal(helpMsg.kind, "help");
  assert.equal(helpMsg.pinnedAt, null, "help request does not force-pin");

  const briefOpen = await buildProjectBrief({ workspaceId: "ws-1", projectId: project.id, viewerId: "u-mate" });
  assert.ok(briefOpen, "brief builds");
  assert.ok(briefOpen.text.includes("[DIRECTIVE id="), "brief renders active directive");
  assert.ok(briefOpen.text.includes("Open help / relay requests"), "brief surfaces open help requests");
  assert.ok(briefOpen.text.includes(`[HELP id=${helpMsg.id}]`), "brief includes the help message id");

  await toggleResolveBoardMessage("ws-1", project.id, dirMsg.id, "Alice Admin", true, "u-admin");
  await toggleResolveBoardMessage("ws-1", project.id, helpMsg.id, "Download_Sub", true, "u-mate");
  const boardAfter = await listBoardMessages("ws-1", project.id, "u-mate");
  assert.equal(boardAfter.pinned.length, 0, "resolved directive leaves active pinned list");
  const briefAfter = await buildProjectBrief({ workspaceId: "ws-1", projectId: project.id, viewerId: "u-mate" });
  assert.ok(briefAfter && !briefAfter.text.includes("Open help / relay requests"), "resolved help request leaves open section");
  assert.ok(briefAfter.text.includes("[resolved]"), "resolved status noted in recent history");

  closeDb();
  console.log("check-agent-collab-step1: pass");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
