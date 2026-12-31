// Phase 2 regression check:
// 1. Personal agent full capabilities & 3-ring influence radius (own-task close, deps, milestones, notes, outreach).
// 2. Shared agent: non-admin harness sharing, host pause, copy-spec to My agent, Team Skills -> My agent mount,
//    real macOS OS sandbox (sandbox-exec) & permission capping.
// 3. Anti-rot merged project trajectory (1 thread, 10 rounds -> bounded 3-closure brief + excluded notes).
// 4. First-principles peer-agent conversations (2-party visibility, zero personal memory leak, 3-round loop cap, human reset).
// Run: npx tsx scripts/check-agent-collab-phase2.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.TACOS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-collab-phase2-"));
process.env.TACOS_RUNNER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-collab-phase2-runner-"));
process.env.TACOS_SEED_DEMO = "0";

async function main() {
  const { getDb, closeDb } = await import("../src/db/client");
  const agents = await import("../src/lib/workspace-agents");
  const issues = await import("../src/lib/issues");
  const threads = await import("../src/lib/agent-threads");
  const skills = await import("../src/lib/org/skills");
  const skillPage = await import("../src/lib/org/skill-page");
  const memories = await import("../src/lib/org/memories");
  const peer = await import("../src/lib/org/peer-messaging");
  const traj = await import("../src/lib/org/project-trajectory");
  const { executeAgentTool, reachesOtherPeople } = await import("../src/lib/agent-tools");
  const { claudePermissionFlags, dshPermissionMode } = await import("../src/lib/harness/permission-map");
  const { isOsSandboxSupported, prepareSharedAgentWorkdir, wrapSandboxedSpawn } = await import("../src/lib/harness/sandbox");

  const db = getDb().$client;
  const now = new Date().toISOString();
  for (const [id, username, name] of [
    ["u-lin", "lin_yan", "林研"],
    ["u-zhou", "zhou_ce", "周测"],
    ["u-chen", "chen_ma", "陈码"],
  ]) {
    db.prepare("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)").run(
      id, username, name, "fixture", now
    );
  }
  db.prepare("INSERT INTO workspaces(id,name,key,created_by,members_see_all_tasks,created_at) VALUES(?,?,?,?,?,?)").run(
    "ws-lab", "星辰协作实验室", "STAR", "u-lin", 1, now
  );
  db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws-lab", "u-lin", "admin", now);
  db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws-lab", "u-zhou", "member", now);
  db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,created_at) VALUES(?,?,?,?)").run("ws-lab", "u-chen", "admin", now);

  const project = await issues.createProject({ workspaceId: "ws-lab", name: "培养基中试", key: "STAR", createdBy: "u-lin" });
  await issues.addProjectMember("ws-lab", project.id, "u-zhou", "u-lin");
  await issues.addProjectMember("ws-lab", project.id, "u-chen", "u-lin");

  const linAgent = await agents.ensurePersonalAgent("ws-lab", "u-lin");
  const zhouAgent = await agents.ensurePersonalAgent("ws-lab", "u-zhou");
  const sharedAgent = await agents.createAgent({
    workspaceId: "ws-lab",
    userId: "u-zhou",
    name: "配方核查官",
    description: "核查培养基配方参数与禁忌",
    source: "harness",
    engine: "codex",
    instructions: "核查时务必列出渗透压、谷氨酰胺与补料比例三项指标。",
  });

  // --- 1. Personal agent capabilities & 3-ring influence radius ----------------
  const linCtx = { workspaceId: "ws-lab", projectId: project.id, projectKey: project.key, userId: "u-lin", agentId: linAgent.id };
  const sharedCtx = { workspaceId: "ws-lab", projectId: project.id, projectKey: project.key, userId: "u-lin", agentId: sharedAgent.id, allowCrossWorkspace: false, allowedProjectIds: [project.id] };

  // Personal agent creates two self-owned subtasks -> auto-approved & can link dependency & close own task.
  await executeAgentTool(linCtx, "create_tasks", {
    workspace: "STAR",
    project: "STAR",
    tasks: [
      { title: "整理基础培养基基线数据", assignees: ["lin_yan"] },
      { title: "汇总补料对比表", assignees: ["lin_yan"] },
    ],
  });
  const allTasks = await issues.listIssues("ws-lab", { projectId: project.id, viewerId: "u-lin" });
  assert.equal(allTasks.length, 2);
  assert.equal(allTasks[0].reviewStatus, "approved", "personal agent own subtask is auto-approved");
  const [t1, t2] = allTasks.sort((a, b) => a.number - b.number);

  await executeAgentTool(linCtx, "add_dependency", { workspace: "STAR", project: "STAR", id: t2.identifier, blockedBy: t1.identifier });
  const t2Detail = await issues.getIssueDetail("ws-lab", t2.id, "u-lin");
  assert.equal(t2Detail?.blocked, true, "dependency added");
  await executeAgentTool(linCtx, "remove_dependency", { workspace: "STAR", project: "STAR", id: t2.identifier, blockedBy: t1.identifier });

  // Personal agent closes its own task -> succeeds!
  await executeAgentTool(linCtx, "update_tasks", { workspace: "STAR", project: "STAR", updates: [{ id: t1.identifier, status: "done" }] });
  const t1After = await issues.getIssueDetail("ws-lab", t1.id, "u-lin");
  assert.equal(t1After?.issue.status, "done", "personal agent can close own / solely-assigned task");

  // Teammate-assigned task -> personal agent CANNOT close it (403); shared agent CANNOT close ANY task (403).
  const zhouTask = await issues.createIssue(
    "ws-lab",
    { title: "周测复核渗透压", project: "STAR", assigneeIds: ["u-zhou"] },
    { kind: "user", userId: "u-zhou", displayName: "周测" }
  );
  await assert.rejects(
    executeAgentTool(linCtx, "update_tasks", { workspace: "STAR", project: "STAR", updates: [{ id: zhouTask.issue.identifier, status: "done" }] }),
    /cannot finish or cancel/,
    "personal agent cannot close teammate's task"
  );
  await assert.rejects(
    executeAgentTool(sharedCtx, "update_tasks", { workspace: "STAR", project: "STAR", updates: [{ id: t2.identifier, status: "done" }] }),
    /cannot finish or cancel/,
    "shared agent cannot close any task"
  );

  // Middle-ring outreach check: assigning to teammate flags reachesOtherPeople = true; self-assign = false.
  assert.equal(
    await reachesOtherPeople(linCtx, "create_tasks", { tasks: [{ title: "请周测复核", assignees: ["zhou_ce"] }] }),
    true,
    "assigning teammate triggers middle-ring outreach"
  );
  assert.equal(
    await reachesOtherPeople(linCtx, "create_tasks", { tasks: [{ title: "自己跟进", assignees: ["lin_yan"] }] }),
    false,
    "self-assign stays in inner ring"
  );

  // New discovery tools: list_members, upsert_milestone, record_project_note, list_project_notes, list_inbox.
  const membersOut = JSON.parse((await executeAgentTool(linCtx, "list_members", {})).text) as { members: unknown[]; sharedAgents: { name: string }[] };
  assert.equal(membersOut.members.length, 3);
  assert.ok(membersOut.sharedAgents.some((a) => a.name === "配方核查官"));

  await executeAgentTool(linCtx, "upsert_milestone", { workspace: "STAR", project: "STAR", name: "M1 配方冻结", targetDate: "2027-01-15" });
  await executeAgentTool(linCtx, "record_project_note", {
    workspace: "STAR",
    project: "STAR",
    kind: "excluded",
    title: "排除高糖 12g/L 方案",
    reason: "乳酸堆积导致第 5 天活率低于 72%",
    sourceTask: t1.identifier,
  });
  const notesOut = JSON.parse((await executeAgentTool(linCtx, "list_project_notes", {})).text) as { count: number };
  assert.equal(notesOut.count, 1);

  await assert.rejects(
    executeAgentTool(sharedCtx, "list_inbox", {}),
    /Shared agents cannot read/,
    "shared agent cannot read personal inbox"
  );

  // --- 2. Team Skills -> My agent + Shared agent pause & OS Sandbox ----------
  const skill = skills.createSkill(
    "ws-lab",
    "u-zhou",
    {
      name: "Media Audit Checklist",
      description: "Verify osmolality, glutamine stability, and feed ratio before sign-off",
      files: [{ path: "SKILL.md", body: "# Media Audit\nCheck osmolality (280-320 mOsm/kg) and feed schedule." }],
    },
    [sharedAgent.id, zhouAgent.id]
  );
  // Lin's skillPage puts My agent at the top!
  const linSkillPage = skillPage.skillPage("ws-lab", "u-lin", skill.id);
  assert.equal(linSkillPage.agents[0]?.personal, true, "My agent appears at top of skill Mounted on");
  assert.equal(linSkillPage.agents[0]?.mounted, false, "not mounted on Lin's personal agent yet");
  // Lin's listSkills does not leak Zhou's personal mount!
  const linSkillList = skills.listSkills("ws-lab", "u-lin");
  assert.ok(!linSkillList[0].mounts.some((m) => m.agentId === zhouAgent.id), "other user's personal mount is private");
  // Mount on Lin's personal agent -> appears in skillsForRun!
  skills.setSkillOnAgent("ws-lab", "u-lin", linAgent.id, skill.id, true);
  assert.equal(skills.skillsForRun(linAgent.id).length, 1, "mounted team skill feeds My agent runs");

  // Host pauses shared agent -> resolveDelegationAgent refuses.
  await agents.updateAgent({ workspaceId: "ws-lab", userId: "u-zhou", agentId: sharedAgent.id, patch: { enabled: false } });
  await assert.rejects(
    agents.resolveDelegationAgent({ workspaceId: "ws-lab", userId: "u-lin", agentId: sharedAgent.id }),
    /turned off/
  );
  await agents.updateAgent({ workspaceId: "ws-lab", userId: "u-zhou", agentId: sharedAgent.id, patch: { enabled: true } });

  // Permission cap on shared agents: never bypassPermissions / danger-full-access.
  assert.deepEqual(claudePermissionFlags("full", false, true), ["--permission-mode", "acceptEdits"]);
  assert.equal(dshPermissionMode("full", false, true), "workspace-write");

  // Real macOS Seatbelt OS sandbox verification!
  if (isOsSandboxSupported()) {
    const workdir = prepareSharedAgentWorkdir({ agentId: sharedAgent.id, runId: "run-sb-1" });
    const roDir = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-ro-"));
    fs.writeFileSync(path.join(roDir, "ref.txt"), "REF_OK");
    const runSb = (cmd: string) => {
      const launch = wrapSandboxedSpawn("/bin/sh", ["-c", cmd], { agentId: sharedAgent.id, runId: "run-sb-1", readonlyPaths: [roDir] }, { cwd: workdir });
      assert.equal(launch.sandboxed, true);
      try {
        return { ok: true, out: execFileSync(launch.command, launch.args, { cwd: workdir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim() };
      } catch (e: unknown) {
        return { ok: false, err: String((e as { stderr?: string }).stderr || e) };
      }
    };
    assert.equal(runSb("echo ok > out.txt && cat out.txt").out, "ok", "sandbox workdir RW works");
    assert.equal(runSb(`cat "${roDir}/ref.txt"`).out, "REF_OK", "readonly path readable");
    assert.equal(runSb(`echo x > "${roDir}/bad.txt"`).ok, false, "readonly path write denied by OS");
    assert.equal(runSb(`ls "$HOME/.ssh"`).ok, false, "host ~/.ssh blocked by OS sandbox");
    assert.equal(runSb(`ls "$HOME/Desktop"`).ok, false, "host ~/Desktop blocked by OS sandbox");
    if (fs.existsSync(path.join(os.homedir(), ".codex", "sessions"))) {
      assert.equal(runSb(`ls "$HOME/.codex/sessions"`).ok, false, "host ~/.codex/sessions blocked by OS sandbox");
    }
    if (fs.existsSync(path.join(os.homedir(), ".tacos"))) {
      assert.equal(runSb(`ls "$HOME/.tacos"`).ok, false, "host ~/.tacos blocked by OS sandbox");
    }
    assert.equal(runSb(`cat "${path.resolve("package.json")}"`).ok, false, "external /Volumes repo blocked by OS sandbox");
    fs.rmSync(roDir, { recursive: true, force: true });
  }

  // --- 3. Anti-Rot Merged Project Trajectory ---------------------------------
  const track1 = await traj.getOrCreateProjectTrackThread("ws-lab", "u-lin", project.id);
  const track2 = await traj.getOrCreateProjectTrackThread("ws-lab", "u-lin", project.id);
  assert.equal(track1.threadId, track2.threadId, "reuses ONE merged trajectory thread per project");
  for (let r = 1; r <= 10; r++) {
    traj.recordTrajectoryRound({
      workspaceId: "ws-lab",
      projectId: project.id,
      threadId: track1.threadId,
      userId: "u-lin",
      roundNum: r,
      summary: `第 ${r} 轮推进总结`,
      nextStep: `第 ${r + 1} 轮跟进`,
      touched: [t1.identifier],
    });
  }
  const roundPrompt = await traj.buildProjectTrackRoundPrompt({
    workspaceId: "ws-lab",
    userId: "u-lin",
    projectId: project.id,
    roundNum: 11,
  });
  assert.equal(roundPrompt.recentRoundCount, 3, "caps prompt to latest 3 structured round closures even after 10 rounds");
  assert.ok(roundPrompt.systemAddendum.includes("排除高糖 12g/L 方案"), "excluded path included in fresh round brief");
  assert.ok(roundPrompt.systemAddendum.includes("Round #10") && !roundPrompt.systemAddendum.includes("Round #1 "), "drops stale early rounds");

  // --- 4. First-Principles Peer-Agent Conversations & Zero Memory Leak -------
  // Plant a sensitive canary personal memory for Lin & Zhou!
  await memories.addMemory({
    workspaceId: "ws-lab",
    userId: "u-lin",
    writtenBy: "person",
    kind: "fact",
    body: "CANARY_SECRET_LIN_999 个人年终期望薪资隐私",
  });
  await memories.addMemory({
    workspaceId: "ws-lab",
    userId: "u-zhou",
    writtenBy: "person",
    kind: "preference",
    body: "CANARY_SECRET_ZHOU_888 私人偏好备注",
  });

  const p1 = await peer.sendPeerAgentMessage({
    workspaceId: "ws-lab",
    fromUserId: "u-lin",
    toMember: "zhou_ce",
    body: "请问 STAR 中试的渗透压实测数据出了吗？",
    projectId: project.id,
    wakeRecipient: false,
  });
  // Visibility: Lin & Zhou can see it; Chen (even admin!) CANNOT see it!
  assert.equal(await threads.canSeeThread("ws-lab", "u-lin", p1.threadId), true, "sender sees peer thread");
  assert.equal(await threads.canSeeThread("ws-lab", "u-zhou", p1.threadId), true, "recipient sees peer thread");
  assert.equal(await threads.canSeeThread("ws-lab", "u-chen", p1.threadId), false, "3rd party admin cannot see peer thread");
  assert.ok((await threads.listAgentThreads("ws-lab", "u-zhou")).some((t) => t.id === p1.threadId), "recipient sidebar lists peer thread");
  assert.ok(!(await threads.listAgentThreads("ws-lab", "u-chen")).some((t) => t.id === p1.threadId), "3rd party sidebar hides peer thread");

  // Hard privacy law: ZERO personal memories in peer_agent threads!
  assert.equal(await memories.isOwnAgentThread("u-lin", p1.threadId), false, "peer thread is never own-agent for sender");
  assert.equal(await memories.isOwnAgentThread("u-zhou", p1.threadId), false, "peer thread is never own-agent for recipient");
  const linPeerMem = await memories.memoryBrief({ workspaceId: "ws-lab", userId: "u-lin", threadId: p1.threadId, query: "CANARY_SECRET_LIN_999 渗透压" });
  const zhouPeerMem = await memories.memoryBrief({ workspaceId: "ws-lab", userId: "u-zhou", threadId: p1.threadId, query: "CANARY_SECRET_ZHOU_888 渗透压" });
  assert.deepEqual(linPeerMem, [], "sender personal memory physically omitted from peer thread");
  assert.deepEqual(zhouPeerMem, [], "recipient personal memory physically omitted from peer thread");
  await assert.rejects(
    executeAgentTool({ ...linCtx, threadId: p1.threadId }, "list_memories", {}),
    /Only your own agent/,
    "list_memories refused inside peer_agent thread"
  );

  // 3-round loop guard & human intervention reset!
  const p2 = await peer.sendPeerAgentMessage({ workspaceId: "ws-lab", fromUserId: "u-zhou", toMember: "lin_yan", body: "第2轮回复", projectId: project.id, wakeRecipient: false });
  assert.equal(p2.threadId, p1.threadId, "reuses same peer thread");
  assert.equal(p2.autoRounds, 2);
  const p3 = await peer.sendPeerAgentMessage({ workspaceId: "ws-lab", fromUserId: "u-lin", toMember: "zhou_ce", body: "第3轮追问", projectId: project.id, wakeRecipient: false });
  assert.equal(p3.autoRounds, 3);
  assert.equal(p3.loopCapped, false);
  const p4 = await peer.sendPeerAgentMessage({ workspaceId: "ws-lab", fromUserId: "u-zhou", toMember: "lin_yan", body: "第4轮应触发上限", projectId: project.id, wakeRecipient: false });
  assert.equal(p4.loopCapped, true, "caps automatic agent-to-agent ping-pong after 3 rounds");
  await peer.recordPeerHumanIntervention("ws-lab", p1.threadId, "u-lin", "我直接拍板：按 295 mOsm/kg 推进。");
  const afterReset = await threads.getAgentThread("ws-lab", "u-lin", p1.threadId);
  assert.equal(afterReset.peerAutoRounds, 0, "human intervention resets auto round counter");

  closeDb();
  console.log("check-agent-collab-phase2: PASS (all capabilities, 3-ring policy, OS sandbox, skills->My agent, anti-rot trajectory, peer-agent privacy & loop cap verified)");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
