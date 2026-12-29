/**
 * End-to-end verification of the TaCos Multi-Agent Collaboration, Runtime & Unified Reactions Upgrade.
 * Uses an isolated temp TACOS_DATA_DIR and never touches data/tacos.db.
 * Run: npx tsx scripts/check-collab-upgrade.ts
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-collab-upgrade-"));
process.env.TACOS_DATA_DIR = tempDataDir;
process.env.TACOS_SEED_DEMO = "1";

async function main() {
  const { getDb } = await import("../src/db/client");
  const { users, workspaces, projects, issues, workspaceAgents } = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const hub = await import("../src/lib/runner/hub");
  const {
    issueAgentToolGrant,
    resolveAgentToolGrant,
    touchAgentToolGrant,
    revokeAgentToolGrantsForRun,
  } = await import("../src/lib/agent-sessions");
  const { FIRST_CLASS_HARNESS_IDS } = await import("../src/lib/harness/registry");
  const { HARNESS_META } = await import("../src/lib/harness/meta");
  const permMap = await import("../src/lib/harness/permission-map");
  const { planResume } = await import("../src/lib/harness/continuity");
  const { buildProjectBrief } = await import("../src/lib/project-brief");
  const { recordMcpPresence } = await import("../src/lib/mcp-presence");
  const { agentContext } = await import("../src/lib/ai");
  const {
    listBoardMessages,
    postBoardMessage,
    togglePinBoardMessage,
    toggleBoardMessageReaction,
  } = await import("../src/lib/project-board");
  const {
    addComment,
    addOverviewComment,
    claimIssue,
    createIssue,
    createProject,
    reviewIssue,
    toggleCommentReaction,
    toggleOverviewCommentReaction,
  } = await import("../src/lib/issues");
  const { createPage, addPageComment, togglePageCommentReaction } = await import("../src/lib/page-comments").then(
    async (pc) => ({ ...(await import("../src/lib/pages")), ...pc })
  );
  const { patchProjectOverview } = await import("../src/lib/project-overview-store");
  const { assertProjectNotPaused } = await import("../src/lib/project-pause-guard");
  const { executeAgentTool } = await import("../src/lib/agent-tools");
  const { createSquad, updateSquad } = await import("../src/lib/org/squads");
  const { publishArtifact, fetchArtifact, presignS3Url } = await import("../src/lib/artifacts");
  const { listProjectResources } = await import("../src/lib/resources");
  const { createMcpServer } = await import("../mcp/create-server");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");

  const db = getDb();
  const [ws] = await db.select().from(workspaces).limit(1);
  assert(ws, "seeded demo workspace exists");
  const allUsers = await db.select().from(users);
  const alex = allUsers.find((u) => u.username === "alex");
  const sam = allUsers.find((u) => u.username === "sam");
  assert(alex && sam, "seeded demo users alex and sam exist");
  const allProjects = await db.select().from(projects).where(eq(projects.workspaceId, ws.id));
  const core = allProjects.find((p) => p.key === "CORE") ?? allProjects[0];
  assert(core, "seeded CORE project exists");
  const otherProject = await createProject({
    workspaceId: ws.id,
    name: "Isolated Beta",
    description: "Secondary project for isolation check",
    createdBy: alex.id,
  });

  // 1. Same-project multi-thread concurrency & slot release.
  {
    const sqlite = db.$client;
    const insertRun = sqlite.prepare(
      "INSERT INTO agent_runs(id,user_id,workspace_id,thread_id,payload,status,created_at) VALUES(?,?,?,?,?,'queued',?)"
    );
    const makePayload = (threadId: string) =>
      JSON.stringify({
        kind: "turn",
        harness: "codex",
        threadId,
        projectId: core.id,
        prompt: { system: "", body: "hi" },
        message: "hi",
        model: "",
        effort: "",
        approval: "ask",
        autoApproveTools: [],
        neverAutoApproveTools: [],
        proxy: "",
      });
    insertRun.run("cu-run-1", alex.id, ws.id, "cu-t1", makePayload("cu-t1"), "2026-01-01T00:00:01Z");
    insertRun.run("cu-run-2", alex.id, ws.id, "cu-t2", makePayload("cu-t2"), "2026-01-01T00:00:02Z");
    insertRun.run("cu-run-1b", alex.id, ws.id, "cu-t1", makePayload("cu-t1"), "2026-01-01T00:00:03Z");

    const c1 = await hub.claimRun(alex.id, new AbortController().signal, 4);
    const c2 = await hub.claimRun(alex.id, new AbortController().signal, 4);
    assert.equal(c1?.id, "cu-run-1");
    assert.equal(c2?.id, "cu-run-2", "same project different threads must claim concurrently");

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 30);
    const c3 = await hub.claimRun(alex.id, ac.signal, 4);
    assert.equal(c3, null, "second run on same thread must wait");

    await hub.finishRun("cu-run-1", "done");
    const c1b = await hub.claimRun(alex.id, new AbortController().signal, 4);
    assert.equal(c1b?.id, "cu-run-1b", "same-thread run starts once prior finishes");
    await hub.finishRun("cu-run-2", "done");
    await hub.finishRun("cu-run-1b", "done");
  }

  // 2. Sliding Tool Grant renewal & run-scoped revocation.
  {
    const g1 = issueAgentToolGrant({
      threadId: "grant-t1",
      workspaceId: ws.id,
      projectId: core.id,
      projectKey: core.key,
      userId: alex.id,
      approval: "ask",
      autoApproveTools: [],
      neverAutoApproveTools: [],
      runId: "grant-run-1",
    });
    const g2 = issueAgentToolGrant({
      threadId: "grant-t2",
      workspaceId: ws.id,
      projectId: core.id,
      projectKey: core.key,
      userId: alex.id,
      approval: "ask",
      autoApproveTools: [],
      neverAutoApproveTools: [],
      runId: "grant-run-2",
    });
    touchAgentToolGrant({ token: g1.token, runId: "grant-run-1" });
    assert(resolveAgentToolGrant(g1.token), "active grant resolves");
    revokeAgentToolGrantsForRun("grant-run-1");
    assert.equal(resolveAgentToolGrant(g1.token), null, "revoked run grant is gone");
    assert(resolveAgentToolGrant(g2.token), "other run grant remains valid");
    revokeAgentToolGrantsForRun("grant-run-2");
  }

  // 3. All Harnesses Mode 2 + dsh + Native Permission Mapping + Slash Passthrough.
  {
    assert((FIRST_CLASS_HARNESS_IDS as readonly string[]).includes("dsh"), "dsh in FIRST_CLASS_HARNESS_IDS");
    assert.equal(HARNESS_META.dsh.label, "DeepSeek Harness");
    assert(permMap.claudePermissionFlags("full").includes("bypassPermissions"));
    assert(permMap.claudePermissionFlags("ask", true).includes("plan"));
    assert.equal(permMap.opencodePermissionMap("full").bash, "allow");
    assert.equal(permMap.opencodePermissionMap("ask", true).bash, "deny");
    assert(permMap.codebuddyPermissionFlags("auto").includes("acceptEdits"));
    assert.equal(typeof permMap.dshPermissionMode("full"), "string");

    const resumedSlash = planResume({
      state: { sessionId: "sess-123", throughId: "m1", contextDigest: "old", scope: "s1" },
      scope: "s1",
      history: [{ id: "m1", role: "assistant", content: "ready" }],
      context: "ctx changed",
      message: "/compact keep decisions",
    });
    assert.equal(resumedSlash.nativeSessionId, "sess-123");
    assert.equal(resumedSlash.resumeBody, "/compact keep decisions", "slash command passes raw at byte 0");
  }

  // 4. Project Board + Pinned Directives + Unified Feishu Inline-Names Reactions across all 4 comment/message surfaces.
  let rootBoardMsgId = "";
  {
    const root = await postBoardMessage({
      workspaceId: ws.id,
      projectId: core.id,
      body: "Pinned rule: always include checksums for dataset exports.",
      pin: true,
      authorId: alex.id,
    });
    rootBoardMsgId = root.id;
    const reply = await postBoardMessage({
      workspaceId: ws.id,
      projectId: core.id,
      parentId: root.id,
      alsoToMain: true,
      body: "Understood, echoing back to main stream.",
      authorId: sam.id,
    });
    assert.equal(reply.parentId, root.id);
    assert.equal(reply.alsoToMain, true);

    const reactedBoard = await toggleBoardMessageReaction({
      workspaceId: ws.id,
      projectId: core.id,
      messageId: root.id,
      emoji: "👍",
      userId: alex.id,
    });
    const pinnedMsg = reactedBoard.pinned.find((m) => m.id === root.id);
    assert(pinnedMsg, "pinned directive present");
    const thumbs = pinnedMsg.reactions.find((r) => r.emoji === "👍");
    assert(thumbs && thumbs.users.some((u) => u.name === alex.displayName), "board reaction carries real reactor name");

    await togglePinBoardMessage(ws.id, core.id, root.id, alex.id, false);
    const afterUnpin = await listBoardMessages(ws.id, core.id, alex.id);
    assert(!afterUnpin.pinned.some((m) => m.id === root.id), "unpin works");
    await togglePinBoardMessage(ws.id, core.id, root.id, alex.id, true);

    // Task comment reaction with real names + agent label.
    const taskDetail = await createIssue(
      ws.id,
      { title: "Reaction & Lease Target", project: core.key, status: "todo", priority: 2 },
      { kind: "user", userId: alex.id, displayName: alex.displayName }
    );
    const withComment = await addComment(ws.id, taskDetail.issue.id, "Checking reaction attribution", {
      kind: "user",
      userId: alex.id,
      displayName: alex.displayName,
    });
    const commentId = withComment.comments.at(-1)!.id;
    await toggleCommentReaction(ws.id, taskDetail.issue.id, commentId, "🚀", alex.id);
    const afterAgentReact = await toggleCommentReaction(ws.id, taskDetail.issue.id, commentId, "🚀", alex.id, {
      actorLabel: "Codex Worker",
    });
    const targetComment = afterAgentReact.comments.find((c) => c.id === commentId);
    const rocket = targetComment?.reactions.find((r) => r.emoji === "🚀");
    assert(rocket && rocket.count === 2, `expected 2 rocket reactions, got ${JSON.stringify(rocket)}`);
    assert(
      rocket.users.some((u) => u.name === alex.displayName) && rocket.users.some((u) => u.name === "Codex Worker"),
      "task comment reactions include human display name and agent label"
    );

    // Document comment reaction.
    const page = await createPage(ws.id, alex.id, { projectId: core.id, title: "Collab Spec" });
    const [docComment] = await addPageComment(ws.id, page.id, alex.id, { body: "Reviewing section 1" });
    const docComments = await togglePageCommentReaction(ws.id, page.id, alex.id, docComment.id, "✅");
    const docCheck = docComments.find((c) => c.id === docComment.id)?.reactions.find((r) => r.emoji === "✅");
    assert(docCheck && docCheck.users[0]?.name === alex.displayName, "doc comment reaction has real name");

    // Project Overview comment reaction.
    const ovComments = await addOverviewComment(ws.id, core.id, alex.id, "Overview looks good");
    const ovId = ovComments.at(-1)!.id;
    const ovAfter = await toggleOverviewCommentReaction(ws.id, core.id, alex.id, ovId, "🔥");
    const ovFire = ovAfter.find((c) => c.id === ovId)?.reactions.find((r) => r.emoji === "🔥");
    assert(ovFire && ovFire.users[0]?.name === alex.displayName, "overview comment reaction has real name");
  }

  // 5. Panoramic Project Brief + Active MCP Presence + Cross-Project Context Scoping.
  {
    recordMcpPresence({
      workspaceId: ws.id,
      actorKey: "mcp:check:codex-external",
      projectId: core.id,
      agentName: "codex-external",
    });
    const otherTask = await createIssue(
      ws.id,
      { title: "Secret Beta Only Task", project: otherProject.key },
      { kind: "user", userId: alex.id, displayName: alex.displayName }
    );
    const brief = await buildProjectBrief({ workspaceId: ws.id, projectId: core.id, viewerId: alex.id });
    assert(brief && brief.pinnedCount >= 1 && brief.activeAgentCount >= 1, "brief captures pinned directives and MCP presence");
    assert(brief.text.includes("Pinned rule: always include checksums"), "brief embeds pinned directive");
    assert(brief.text.includes("codex-external"), "brief lists active MCP worker");

    const scopedContext = await agentContext({
      workspaceId: ws.id,
      userId: alex.id,
      workspaceName: ws.name,
      workspaceKey: ws.key,
      userName: alex.displayName,
      project: { id: core.id, name: core.name, key: core.key },
      allowedProjectIds: [core.id],
    });
    assert(scopedContext.includes("Pinned rule: always include checksums"), "agentContext embeds Project Brief");
    assert(!scopedContext.includes(otherTask.issue.title), "agentContext excludes out-of-scope projects");
  }

  // 6. Guardrails: Paused write-freeze, Claim TTL lazy expiry, dedupKey, mcpAutoApproveIssues & anti-self-approve, Squad dailyLimit.
  {
    // Paused write-freeze on internal agent tools & MCP.
    await patchProjectOverview(ws.id, core.id, alex.id, "status", "paused");
    assert.throws(() => assertProjectNotPaused(ws.id, core.id), /paused/i);
    await assert.rejects(
      () =>
        executeAgentTool(
          { workspaceId: ws.id, projectId: core.id, projectKey: core.key, userId: alex.id },
          "post_board_message",
          { workspace: ws.key, body: "Should be blocked while paused" }
        ),
      /paused/i,
      "agent tool write is blocked while project is paused"
    );
    const briefWhilePaused = await executeAgentTool(
      { workspaceId: ws.id, projectId: core.id, projectKey: core.key, userId: alex.id },
      "get_project_brief",
      {}
    );
    assert(briefWhilePaused.text.includes("PAUSED"), "reads still work while paused and report PAUSED");
    await patchProjectOverview(ws.id, core.id, alex.id, "status", "active");

    // Claim TTL + lazy lease expiry.
    const leaseTask = await createIssue(
      ws.id,
      { title: "Lease Expiry Test", project: core.key },
      { kind: "user", userId: alex.id, displayName: alex.displayName }
    );
    const c1 = await claimIssue(ws.id, leaseTask.issue.id, alex.id, undefined, {
      ttlMinutes: 5,
      agentName: "codex-worker-1",
    });
    assert(c1.claimExpiresAt && c1.claimedAgentName === "codex-worker-1");
    await assert.rejects(
      () => claimIssue(ws.id, leaseTask.issue.id, sam.id),
      /already claimed/i,
      "unexpired lease blocks competing claim"
    );
    await db
      .update(issues)
      .set({ claimExpiresAt: new Date(Date.now() - 60_000).toISOString() })
      .where(eq(issues.id, leaseTask.issue.id));
    const c2 = await claimIssue(ws.id, leaseTask.issue.id, sam.id, undefined, {
      ttlMinutes: 10,
      agentName: "codex-worker-2",
    });
    assert.equal(c2.claimedBy, sam.id, "expired lease allows lazy takeover");
    assert.equal(c2.claimedAgentName, "codex-worker-2");

    // dedupKey idempotent creation + label merge.
    const d1 = await createIssue(
      ws.id,
      { title: "Dedup Candidate", project: core.key, labelNames: ["Alpha"], dedupKey: "dup-key-1" },
      { kind: "user", userId: alex.id, displayName: alex.displayName }
    );
    const d2 = await createIssue(
      ws.id,
      { title: "Dedup Candidate Repeat", project: core.key, labelNames: ["Beta"], dedupKey: "dup-key-1" },
      { kind: "user", userId: alex.id, displayName: alex.displayName }
    );
    assert.equal(d2.issue.id, d1.issue.id, "dedupKey returns existing open task");
    const mergedLabels = d2.issue.labels.map((l) => l.name).sort();
    assert(mergedLabels.includes("Alpha") && mergedLabels.includes("Beta"), "dedupKey merges labels");

    // mcpAutoApproveIssues direct approve & anti-self-approve on pending API-key tasks.
    const pendingByKey = await createIssue(
      ws.id,
      { title: "Pending Before Toggle", project: core.key },
      { kind: "key", label: "ext-bot", via: "mcp" }
    );
    assert.equal(pendingByKey.issue.reviewStatus, "pending");

    await patchProjectOverview(ws.id, core.id, alex.id, "mcpAutoApproveIssues", "1");
    const directApproved = await createIssue(
      ws.id,
      { title: "Direct Approved By Key", project: core.key },
      { kind: "key", label: "ext-bot", via: "mcp" }
    );
    assert.equal(directApproved.issue.reviewStatus, "approved", "trusted key creates approved task when toggle is on");
    await assert.rejects(
      () =>
        reviewIssue(ws.id, pendingByKey.issue.id, alex.id, "approve", {
          kind: "key",
          label: "ext-bot",
          via: "mcp",
        }),
      /self-approve|human/i,
      "API key cannot self-approve a pending task when mcpAutoApproveIssues is enabled"
    );
    await patchProjectOverview(ws.id, core.id, alex.id, "mcpAutoApproveIssues", "0");

    // Configurable Squad dailyLimit.
    const leaderId = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.insert(workspaceAgents).values({
      id: leaderId,
      workspaceId: ws.id,
      name: "Collab Leader",
      source: "harness",
      engine: "codex",
      personal: 0,
      userId: null,
      createdBy: alex.id,
      managerId: alex.id,
      createdAt: now,
      updatedAt: now,
    } as never);
    const squad = createSquad(ws.id, alex.id, {
      name: "Research Squad",
      leaderAgentId: leaderId,
      dailyLimit: 75,
      members: [],
    });
    assert.equal(squad.dailyLimit, 75, "createSquad persists dailyLimit");
    const updatedSquad = updateSquad(ws.id, alex.id, squad.id, {
      name: "Research Squad",
      leaderAgentId: leaderId,
      dailyLimit: 120,
      members: [],
    });
    assert.equal(updatedSquad.dailyLimit, 120, "updateSquad persists updated dailyLimit");
  }

  // 7. Dual-Mode Large Artifacts + Overview Resources + AWS SigV4 Presigner + In-Process MCP Parity.
  {
    const art1 = await publishArtifact({
      workspaceId: ws.id,
      projectId: core.id,
      name: "experiment-metrics.csv",
      mime: "text/csv",
      contentText: "gene,score\nTP53,0.98\n",
      createdBy: alex.id,
      agentLabel: "codex-external",
    });
    assert(!art1.deduplicated);
    const art2 = await publishArtifact({
      workspaceId: ws.id,
      projectId: core.id,
      name: "experiment-metrics.csv",
      mime: "text/csv",
      contentText: "gene,score\nTP53,0.98\n",
      createdBy: alex.id,
      agentLabel: "codex-external",
    });
    assert.equal(art2.id, art1.id, "SHA256 dedup returns existing artifact");
    assert.equal(art2.deduplicated, true);

    const fetched = await fetchArtifact({ workspaceId: ws.id, artifactId: art1.id, viewerId: alex.id });
    assert(fetched.previewText?.includes("TP53,0.98"), "fetchArtifact includes text preview");
    assert(fetched.localPath && fs.existsSync(fetched.localPath), "local mode provides direct disk path");

    const resources = await listProjectResources(ws.id, core.id, alex.id);
    assert(
      resources.some((r) => r.kind === "artifact" && r.artifactId === art1.id),
      "Overview › Resources surfaces published artifacts"
    );

    const signed = presignS3Url({
      config: {
        provider: "s3",
        endpoint: "https://obs.cn-north-4.myhuaweicloud.com",
        region: "cn-north-4",
        bucket: "tacos-artifacts",
        accessKeyId: "AKIAEXAMPLE",
        secretAccessKey: "SECRETEXAMPLEKEY",
        publicBaseUrl: "",
        pathStyle: true,
      },
      method: "GET",
      key: "ws/proj/abc/report.csv",
      expiresSeconds: 600,
    });
    assert(signed.includes("X-Amz-Algorithm=AWS4-HMAC-SHA256"), "SigV4 algorithm present");
    assert(/X-Amz-Signature=[0-9a-f]{64}/.test(signed), "SigV4 64-hex signature present");

    // In-process MCP Server parity check.
    const server = createMcpServer({
      workspaceId: ws.id,
      actor: { kind: "key", label: "collab-mcp", via: "mcp" },
      readOnly: false,
      allowedProjectIds: [core.id],
      viewerId: alex.id,
      toolFilter: null,
      userId: alex.id,
      agentName: "mcp-parity-bot",
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "collab-check-client", version: "0.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const mcpBrief = await client.callTool({ name: "get_project_brief", arguments: { project: core.key } });
    assert(!mcpBrief.isError, "MCP get_project_brief succeeds");

    const mcpPost = await client.callTool({
      name: "post_board_message",
      arguments: { project: core.key, body: "Posted via MCP parity test", parentId: rootBoardMsgId },
    });
    assert(!mcpPost.isError, "MCP post_board_message succeeds");

    const mcpArt = await client.callTool({
      name: "publish_artifact",
      arguments: { project: core.key, name: "mcp-summary.md", mime: "text/markdown", contentText: "# Summary\nOK\n" },
    });
    assert(!mcpArt.isError, "MCP publish_artifact succeeds");

    const resList = await client.listResources();
    assert(
      resList.resources.some((r) => r.uri === `tacos://projects/${core.key}/brief`),
      "MCP resource list exposes project brief URI"
    );
    const resRead = await client.readResource({ uri: `tacos://projects/${core.key}/brief` });
    const firstContent = resRead.contents[0] as { text?: string } | undefined;
    assert(firstContent?.text?.includes("Pinned rule: always include checksums"), "MCP brief resource returns markdown brief");

    await client.close();
  }

  console.log("check-collab-upgrade: pass (concurrency, grants, dsh+slash, brief, board+feishu reactions, guardrails, artifacts, MCP parity)");
}

main()
  .catch((err) => {
    console.error("FAIL check-collab-upgrade:", err);
    process.exitCode = 1;
  })
  .finally(() => {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  });
