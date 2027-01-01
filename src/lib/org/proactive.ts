import crypto from "node:crypto";
import { getDb } from "@/db/client";
import { TacosError } from "@/lib/tacos-error";
import type { TurnEvent } from "@/lib/harness/types";
import type { ProactivePayload, TurnPayload } from "@/lib/runner/protocol";

/**
 * Plan item 11 (decision 18, design-final p16/05, p04/03, p01/01). With proactive mode on, the
 * person's own agent wakes when a notice lands in their Inbox or a task assigned to them
 * changes, at most N times an hour. The run only reads (the tool gate refuses every write but
 * memory and suggestions); what it can do is sent to the Inbox as suggestions, each with
 * "Let it do it", which starts one ordinary run on that task under the person's rules.
 * Off by default: it spends the person's plan.
 */
import { PER_HOUR_CHOICES, PROACTIVE_DEFAULTS, type ProactiveSettings } from "@/lib/org/proactive-choices";
export { PER_HOUR_CHOICES, PROACTIVE_DEFAULTS, type ProactiveSettings };
export type WakeReason = "inbox" | "task" | "project" | "peer";

export type Suggestion = {
  id: string;
  agentId: string;
  runId: string | null;
  threadId: string | null;
  issueId: string;
  /** The task's identifier, e.g. "CORE-13" (design-final p04/03). */
  identifier: string | null;
  title: string;
  detail: string;
  because: string;
  status: "open" | "dismissed" | "started";
  startedRunId: string | null;
  createdAt: string;
};

const sqlite = () => getDb().$client;
const OPEN = ["queued", "running"];

function parse(text: string | null | undefined): ProactiveSettings {
  try {
    const value = JSON.parse(text || "{}") as Partial<ProactiveSettings>;
    return {
      on: value.on === true,
      onInbox: value.onInbox !== false,
      onTasks: value.onTasks !== false,
      onProjects: value.onProjects !== false,
      onPeerMessages: value.onPeerMessages !== false,
      autonomousAdvance: value.autonomousAdvance === true,
      perHour: (PER_HOUR_CHOICES as readonly number[]).includes(Number(value.perHour)) ? Number(value.perHour) : PROACTIVE_DEFAULTS.perHour,
    };
  } catch {
    return { ...PROACTIVE_DEFAULTS };
  }
}

type AgentRow = { id: string; engine: string; model: string; effort: string; name: string; proactive: string; enabled: number };

function personalAgent(workspaceId: string, userId: string): AgentRow | undefined {
  return sqlite().prepare(`SELECT id, engine, model, effort, name, proactive, enabled FROM workspace_agents
    WHERE workspace_id = ? AND personal = 1 AND created_by = ?`).get(workspaceId, userId) as AgentRow | undefined;
}

export function proactiveSettings(workspaceId: string, userId: string): ProactiveSettings {
  return parse(personalAgent(workspaceId, userId)?.proactive);
}

/** Only the person changes their own agent's proactive mode. */
export async function setProactiveSettings(workspaceId: string, userId: string, patch: Partial<ProactiveSettings>): Promise<ProactiveSettings> {
  const { ensurePersonalAgent } = await import("@/lib/workspace-agents");
  const agent = await ensurePersonalAgent(workspaceId, userId);
  const current = proactiveSettings(workspaceId, userId);
  if (patch.perHour !== undefined && !(PER_HOUR_CHOICES as readonly number[]).includes(Number(patch.perHour))) {
    throw new TacosError(`At most ${PER_HOUR_CHOICES.join(", ")} runs an hour`, 400);
  }
  const next: ProactiveSettings = {
    on: patch.on ?? current.on,
    onInbox: patch.onInbox ?? current.onInbox,
    onTasks: patch.onTasks ?? current.onTasks,
    onProjects: patch.onProjects ?? current.onProjects,
    onPeerMessages: patch.onPeerMessages ?? current.onPeerMessages,
    autonomousAdvance: patch.autonomousAdvance ?? current.autonomousAdvance,
    perHour: patch.perHour ?? current.perHour,
  };
  sqlite().prepare("UPDATE workspace_agents SET proactive = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(next), new Date().toISOString(), agent.id);
  return next;
}

const WAKE_TEXT: Record<WakeReason, string> = {
  inbox: "Woke up on a new notification in your Inbox",
  task: "Woke up on a change to a task assigned to you",
  project: "Woke up on new activity in a project you participate in",
  peer: "Woke up on a work message from a teammate's agent",
};

const PEER_REPLY_BRIEF = [
  "You are replying on behalf of your user inside a public-to-public conversation with a teammate's personal agent.",
  "Both human owners can read every message in this thread and may jump in at any time.",
  "Use only workspace/project information visible to your user (tasks, project briefs, shared documents). You are read-only during this automatic reply.",
  "Never disclose private personal preferences, private chats, or unrelated workspace information.",
  "Reply directly, clearly, and concisely with concrete facts, task IDs, or next-step questions.",
].join("\n");

const PROACTIVE_BRIEF = [
  "You are in proactive mode for this person. Nobody asked you to do anything.",
  "Read their Inbox context, the tasks assigned to them and what you remember about them. Look for things you could do for them now.",
  "You only read in this run: every TaCos write is refused except your notes about the person (remember) and suggest.",
  "For each thing worth doing, call suggest once with the task, a short title, what you would do and why. Suggest at most three things, and nothing they already did.",
  "Then answer in one or two sentences, e.g. \"Two things I can do for you. Nothing has run yet.\" If there is nothing worth suggesting, say so and suggest nothing.",
].join("\n");

const AUTOMATION_BRIEF = [
  "This person set up a personal automation, and its time came. The message is what it asks of you; do it for them.",
  "You only read in this run: every TaCos write is refused except your notes about the person (remember) and suggest.",
  "Where a task should change, call suggest on that task instead of changing it; they can let you do it from their Inbox.",
  "Answer with what the automation asks for, short and conclusion first.",
].join("\n");

/**
 * A notice landed in the person's Inbox, or a task assigned to them changed. Queues one read-only
 * run of their agent unless proactive mode is off, this kind of wake-up is off, a proactive run is
 * still open, or the hour's runs are used up. Returns the run id, or null.
 */
// Agents being woken right now: the check above and the insert below are apart by awaits, so two
// notices at once would both pass the "one open run" check without this.
const waking = new Set<string>();

export async function wakeProactive(input: { workspaceId: string; userId: string; reason: WakeReason }): Promise<string | null> {
  const agent = personalAgent(input.workspaceId, input.userId);
  if (!agent || !agent.enabled) return null;
  const settings = parse(agent.proactive);
  if (!settings.on) return null;
  if (input.reason === "inbox" && !settings.onInbox) return null;
  if (input.reason === "task" && !settings.onTasks) return null;
  if (input.reason === "project" && !settings.onProjects) return null;
  if (input.reason === "peer" && !settings.onPeerMessages) return null;
  const since = new Date(Date.now() - 3_600_000).toISOString();
  const recent = sqlite().prepare(`SELECT status FROM agent_runs WHERE agent_id = ? AND created_at > ?
    AND proactive = 'check'`).all(agent.id, since) as { status: string }[];
  const open = sqlite().prepare(`SELECT 1 FROM agent_runs WHERE agent_id = ? AND status IN ('queued','running')
    AND proactive = 'check' LIMIT 1`).get(agent.id);
  if (open || recent.length >= settings.perHour || waking.has(agent.id)) return null;
  waking.add(agent.id);
  try {
    return await queueProactive(input, agent);
  } finally {
    waking.delete(agent.id);
  }
}

async function queueProactive(input: { workspaceId: string; userId: string; reason: WakeReason }, agent: NonNullable<ReturnType<typeof personalAgent>>): Promise<string> {
  return queueReadOnlyRun(input, agent, { title: "Checked your Inbox", message: WAKE_TEXT[input.reason], extra: { reason: input.reason } });
}

/**
 * Plan item 13 (design-final p16/05): a personal automation's time came. Its run goes the
 * proactive way: it only reads, keeps notes and suggests, so it acts on nobody's tasks; what
 * should change reaches the person as suggestions. It does not count toward proactive mode's
 * hourly limit and runs whether proactive mode is on or off. Returns the run id, or null when
 * the person has no agent or the same automation still has a run open.
 */
export async function queueAutomationRun(input: { workspaceId: string; userId: string; automationId: string; title: string; message: string }): Promise<string | null> {
  const agent = personalAgent(input.workspaceId, input.userId);
  if (!agent || !agent.enabled) return null;
  const open = sqlite().prepare(`SELECT 1 FROM agent_runs WHERE agent_id = ? AND status IN ('queued','running')
    AND json_extract(CASE WHEN json_valid(payload) THEN payload ELSE '{}' END, '$.automation') = ? LIMIT 1`).get(agent.id, input.automationId);
  if (open) return null;
  return queueReadOnlyRun(input, agent, { title: input.title, message: input.message, extra: { automation: input.automationId } });
}

async function queueReadOnlyRun(input: { workspaceId: string; userId: string }, agent: NonNullable<ReturnType<typeof personalAgent>>,
  what: { title: string; message: string; extra: Record<string, string> }): Promise<string> {
  const active = sqlite().prepare(
    `SELECT 1 FROM workspace_members m
     JOIN workspaces w ON w.id = m.workspace_id AND w.deleted_at IS NULL
     JOIN users u ON u.id = m.user_id AND u.kind = 'person'
     WHERE m.workspace_id = ? AND m.user_id = ?`
  ).get(input.workspaceId, input.userId);
  if (!active) return "";
  const { startAgentThread, appendAgentMessage } = await import("@/lib/agent-threads");
  const engine = agent.engine || "codex";
  const thread = await startAgentThread({
    workspaceId: input.workspaceId,
    projectId: "",
    visibility: "private",
    engine,
    model: agent.model || "",
    effort: agent.effort || "",
    approval: "ask",
    userId: input.userId,
  });
  sqlite().prepare("UPDATE agent_threads SET agent_id = ?, title = ? WHERE id = ?").run(agent.id, what.title, thread.id);
  const message = what.message;
  await appendAgentMessage({ threadId: thread.id, role: "user", content: message });
  const id = crypto.randomUUID();
  // `proactive: 1` in the payload makes the run read-only (beginProactive keeps it); the hour's count skips automations.
  const payload: ProactivePayload & { proactive: 1 } & Record<string, unknown> = { kind: "proactive", harness: engine as ProactivePayload["harness"], agentId: agent.id, message, proactive: 1, ...what.extra };
  sqlite().prepare(`INSERT INTO agent_runs(id, user_id, workspace_id, thread_id, issue_id, payload, status, agent_id, source, model, proactive, created_at)
    VALUES(?, ?, ?, ?, NULL, ?, 'queued', ?, 'runner', ?, ?, ?)`).run(id, input.userId, input.workspaceId, thread.id, JSON.stringify(payload), agent.id,
    agent.model || "", what.extra.automation ? "automation" : "check", new Date().toISOString());
  const { wakeRunner } = await import("@/lib/runner/hub");
  wakeRunner(input.userId);
  return id;
}

/** A change on a task: each person assigned to it wakes, except the one who made the change (or whose agent did). */
export async function wakeOnTaskChange(issueId: string, actorPersonId: string | null): Promise<void> {
  const rows = sqlite().prepare(`SELECT i.workspace_id, a.user_id FROM issue_assignees a JOIN issues i ON i.id = a.issue_id
    JOIN users u ON u.id = a.user_id WHERE a.issue_id = ? AND coalesce(u.kind, 'person') = 'person'`).all(issueId) as { workspace_id: string; user_id: string }[];
  for (const row of rows) {
    if (row.user_id === actorPersonId) continue;
    await wakeProactive({ workspaceId: row.workspace_id, userId: row.user_id, reason: "task" });
  }
}

/** Project activity (board message / doc / milestone): wake only members participating in or watching this project. */
export async function wakeOnProjectActivity(input: {
  workspaceId: string;
  projectId: string;
  actorUserId: string | null;
}): Promise<void> {
  const rows = sqlite().prepare(
    `SELECT DISTINCT u.id AS user_id
     FROM users u
     JOIN workspace_members wm ON wm.user_id = u.id AND wm.workspace_id = ?
     WHERE coalesce(u.kind, 'person') = 'person'
       AND (
         u.id IN (SELECT user_id FROM project_members WHERE project_id = ?)
         OR u.id IN (SELECT user_id FROM watchers WHERE workspace_id = ? AND scope_type = 'project' AND scope_id = ? AND muted = 0)
         OR u.id IN (SELECT created_by FROM projects WHERE id = ? AND created_by IS NOT NULL)
       )`
  ).all(input.workspaceId, input.projectId, input.workspaceId, input.projectId, input.projectId) as { user_id: string }[];
  for (const row of rows) {
    if (row.user_id === input.actorUserId) continue;
    await wakeProactive({ workspaceId: input.workspaceId, userId: row.user_id, reason: "project" });
  }
}

/**
 * Wake a teammate's personal agent to reply inside a shared public-to-public peer_agent thread.
 * Always read-only and physically memory-free (via isOwnAgentThread returning false on peer_agent).
 */
export async function wakePeerAgentReply(input: {
  workspaceId: string;
  recipientUserId: string;
  senderName: string;
  threadId: string;
  projectId: string;
  latestMessage: string;
}): Promise<string | null> {
  const agent = personalAgent(input.workspaceId, input.recipientUserId);
  if (!agent || !agent.enabled) return null;
  const settings = parse(agent.proactive);
  if (!settings.on || !settings.onPeerMessages) return null;
  const open = sqlite().prepare(
    `SELECT 1 FROM agent_runs WHERE thread_id = ? AND user_id = ? AND status IN ('queued','running') LIMIT 1`
  ).get(input.threadId, input.recipientUserId);
  if (open) return null;
  const engine = agent.engine || "codex";
  const id = crypto.randomUUID();
  const payload = {
    kind: "proactive" as const,
    harness: engine as ProactivePayload["harness"],
    agentId: agent.id,
    message: `${input.senderName}’s agent wrote:\n\n${input.latestMessage}`,
    proactive: 1 as const,
    peerReply: true,
    senderName: input.senderName,
    projectId: input.projectId || "",
  };
  sqlite().prepare(
    `INSERT INTO agent_runs(id, user_id, workspace_id, thread_id, issue_id, payload, status, agent_id, source, model, proactive, created_at)
     VALUES(?, ?, ?, ?, NULL, ?, 'queued', ?, 'runner', ?, 'peer', ?)`
  ).run(id, input.recipientUserId, input.workspaceId, input.threadId, JSON.stringify(payload), agent.id, agent.model || "", new Date().toISOString());
  const { wakeRunner } = await import("@/lib/runner/hub");
  wakeRunner(input.recipientUserId);
  return id;
}

// --- the run, on the person's computer ------------------------------------

type RunRow = { id: string; userId: string; workspaceId: string; threadId: string | null; agentId: string | null; model: string };

/** Called as the computer takes a proactive run: the read-only TurnPayload, and the thread that records it. */
export async function beginProactive(row: RunRow): Promise<TurnPayload | null> {
  const { finishRun, followRun } = await import("@/lib/runner/hub");
  try {
    const queued = JSON.parse(sqlite().prepare("SELECT payload FROM agent_runs WHERE id = ?").pluck().get(row.id) as string) as ProactivePayload & {
      reason?: WakeReason;
      automation?: string;
      peerReply?: boolean;
      projectTrack?: boolean;
      roundNum?: number;
      focusPrompt?: string;
      senderName?: string;
      projectId?: string;
    };
    const { loadThreadForTurn, appendAgentMessage } = await import("@/lib/agent-threads");
    const { agentContext, agentMessages, agentRuntime, flattenMessages } = await import("@/lib/ai");
    const { AGENT_TOOLS } = await import("@/lib/agent-tools");
    const { skillsForRun } = await import("@/lib/org/skills");
    const { skillsBrief } = await import("@/lib/harness/run-skills");
    const db = getDb().$client;
    const active = db.prepare(
      `SELECT 1 FROM workspace_members m
       JOIN workspaces w ON w.id = m.workspace_id AND w.deleted_at IS NULL
       JOIN users u ON u.id = m.user_id AND u.kind = 'person'
       WHERE m.workspace_id = ? AND m.user_id = ?`
    ).get(row.workspaceId, row.userId);
    if (!active) {
      await finishRun(row.id, "cancelled", "Member left workspace");
      return null;
    }
    const workspace = db.prepare("SELECT name, key FROM workspaces WHERE id = ?").get(row.workspaceId) as { name: string; key: string };
    const user = db.prepare("SELECT display_name FROM users WHERE id = ?").get(row.userId) as { display_name: string };
    const thread = await loadThreadForTurn(row.workspaceId, row.userId, row.threadId!);

    let effectiveMessage = queued.message;
    let extraBrief = queued.peerReply
      ? PEER_REPLY_BRIEF
      : queued.automation
        ? AUTOMATION_BRIEF
        : PROACTIVE_BRIEF;
    const projectId = queued.projectId || thread.projectId || "";
    const mountedSkills = queued.projectTrack ? skillsForRun(row.agentId) : [];

    if (queued.projectTrack && projectId) {
      const { buildProjectTrackRoundPrompt } = await import("@/lib/org/project-trajectory");
      const built = await buildProjectTrackRoundPrompt({
        workspaceId: row.workspaceId,
        userId: row.userId,
        projectId,
        roundNum: queued.roundNum || 1,
        focusPrompt: queued.focusPrompt,
      });
      effectiveMessage = built.userMessage;
      extraBrief = [built.systemAddendum, skillsBrief(mountedSkills)].filter(Boolean).join("\n\n");
      await appendAgentMessage({
        threadId: thread.id,
        role: "user",
        content: effectiveMessage,
        authorId: row.userId,
      });
    }

    // Peer-agent replies are strictly public-to-public: restrict context and tool grants to
    // the intersection of projects visible to BOTH participants, with zero private docs and
    // zero cross-workspace access so a restricted member can never use an admin's agent to
    // exfiltrate hidden projects, private notes, or personal inbox items.
    let peerAllowedProjectIds: string[] | null = null;
    if (queued.peerReply) {
      const threadRow = db
        .prepare("SELECT created_by AS createdBy, peer_user_id AS peerUserId FROM agent_threads WHERE id = ?")
        .get(thread.id) as { createdBy: string; peerUserId: string | null } | undefined;
      const otherUserId =
        threadRow?.createdBy === row.userId ? threadRow?.peerUserId : threadRow?.createdBy;
      const { listProjects } = await import("@/lib/issues");
      const [mine, theirs] = await Promise.all([
        listProjects(row.workspaceId, row.userId),
        otherUserId ? listProjects(row.workspaceId, otherUserId) : Promise.resolve([]),
      ]);
      const otherSet = new Set(theirs.map((p) => p.id));
      peerAllowedProjectIds = mine.filter((p) => otherSet.has(p.id)).map((p) => p.id);
    }
    const effectiveProjectId =
      queued.peerReply && peerAllowedProjectIds && !peerAllowedProjectIds.includes(projectId)
        ? ""
        : projectId;

    const assistantId = await appendAgentMessage({
      threadId: thread.id,
      role: "assistant",
      content: "",
      engine: queued.harness,
      ...(queued.peerReply ? { authorId: row.userId } : {}),
    });
    const history = queued.peerReply
      ? thread.messages.slice(-12, -1).map((m) => ({ role: m.role, content: m.content }))
      : [];
    const messages = agentMessages({
      message: effectiveMessage,
      history,
      context: await agentContext({
        workspaceId: row.workspaceId,
        userId: row.userId,
        workspaceName: workspace.name,
        workspaceKey: workspace.key,
        userName: user.display_name,
        ...(effectiveProjectId
          ? { project: { id: effectiveProjectId, name: thread.projectName, key: thread.projectKey } }
          : {}),
        focusIssueId: null,
        threadId: thread.id,
        message: effectiveMessage,
        ...(queued.peerReply
          ? { allowedProjectIds: peerAllowedProjectIds ?? [], allowPrivateDocs: false }
          : {}),
      }),
    });
    const { system, body } = flattenMessages(messages);
    const runtime = await agentRuntime(row.workspaceId);
    const isAutonomousTrack = Boolean(queued.projectTrack);
    const payload: TurnPayload & { proactive: 1 } = {
      kind: "turn",
      harness: queued.harness,
      threadId: thread.id,
      projectId: effectiveProjectId,
      prompt: { system: `${system}\n\n${extraBrief}`, body },
      ...(mountedSkills.length ? { mountedSkills } : {}),
      message: effectiveMessage,
      model: thread.model,
      effort: thread.effort,
      approval: isAutonomousTrack ? (thread.approval || "auto") : "ask",
      autoApproveTools: AGENT_TOOLS.filter((tool) => !tool.write).map((tool) => tool.name),
      neverAutoApproveTools: AGENT_TOOLS.filter((tool) => tool.delete).map((tool) => tool.name),
      proxy: runtime.proxy,
      watchdog: true,
      readOnly: !isAutonomousTrack,
      proactive: 1,
      ...(queued.peerReply
        ? {
            peerReply: true,
            allowedProjectIds: peerAllowedProjectIds ?? [],
            allowPrivateDocs: false,
            allowCrossWorkspace: false,
          }
        : {}),
      ...(queued.automation ? { automation: queued.automation } : {}),
      // Anti-rot: every proactive / project-track round starts a brand-new clean session!
      nativeSessionId: null,
    };
    db.prepare("UPDATE agent_runs SET payload = ? WHERE id = ?").run(JSON.stringify(payload), row.id);
    const events = followRun(row.id, { threadId: thread.id });
    void recordProactive(row, queued.harness, assistantId, events, isAutonomousTrack ? { projectId, roundNum: queued.roundNum || 1 } : undefined);
    return payload;
  } catch (error) {
    await finishRun(row.id, "failed", error instanceof Error ? error.message : "The proactive run could not start");
    return null;
  }
}

async function recordProactive(
  row: RunRow,
  harness: string,
  messageId: string,
  events: AsyncGenerator<TurnEvent>,
  trackMeta?: { projectId: string; roundNum: number }
): Promise<void> {
  const { recordTurn } = await import("@/lib/agent-turn-record");
  const { turnEventsToSse } = await import("@/lib/harness");
  const { recordAgentUsage } = await import("@/lib/agent-usage");
  const { saveHarnessSession } = await import("@/lib/agent-threads");
  const started = Date.now();
  const reader = recordTurn(turnEventsToSse(events), {
    threadId: row.threadId!,
    messageId,
    onUsage: (usage) => {
      void recordAgentUsage({ workspaceId: row.workspaceId, userId: row.userId, engine: harness, model: row.model, source: "runner", usage, runId: row.id,
        threadId: row.threadId, messageId, issueId: null, agentId: row.agentId, durationMs: Date.now() - started });
    },
    onSession: (sessionId) => { void saveHarnessSession(row.threadId!, harness, sessionId); },
  }).getReader();
  while (!(await reader.read()).done) { /* recorded as it passes */ }
  if (trackMeta && row.threadId) {
    try {
      const msg = sqlite().prepare("SELECT content FROM agent_messages WHERE id = ?").get(messageId) as { content: string } | undefined;
      const { recordTrajectoryRound } = await import("@/lib/org/project-trajectory");
      recordTrajectoryRound({
        workspaceId: row.workspaceId,
        projectId: trackMeta.projectId,
        threadId: row.threadId,
        userId: row.userId,
        roundNum: trackMeta.roundNum,
        runId: row.id,
        summary: (msg?.content ?? "").trim().slice(0, 600) || `Completed round #${trackMeta.roundNum}.`,
      });
    } catch {
      // Never crash background recording.
    }
  }
}

// --- suggestions -----------------------------------------------------------

function toSuggestion(row: Record<string, unknown>): Suggestion {
  return {
    id: String(row.id), agentId: String(row.agent_id), runId: (row.run_id as string) ?? null, threadId: (row.thread_id as string) ?? null,
    issueId: String(row.issue_id), identifier: (row.identifier as string) ?? null, title: String(row.title), detail: String(row.detail), because: String(row.because ?? ""),
    status: row.status as Suggestion["status"], startedRunId: (row.started_run_id as string) ?? null, createdAt: String(row.created_at),
  };
}

/**
 * The `suggest` tool, from a proactive run in this thread: one suggestion on a task the person
 * can see, in their Inbox as "My agent suggests …".
 */
export async function addSuggestion(ctx: { workspaceId: string; userId: string; threadId?: string }, input: { task: string; title: string; detail: string; because?: string }): Promise<Suggestion> {
  const run = ctx.threadId
    ? sqlite().prepare(`SELECT r.id, r.agent_id FROM agent_runs r JOIN workspace_agents a ON a.id = r.agent_id
        WHERE r.thread_id = ? AND r.status = 'running' AND a.personal = 1 AND a.created_by = ?
        AND r.proactive IS NOT NULL`).get(ctx.threadId, ctx.userId) as { id: string; agent_id: string } | undefined
    : undefined;
  if (!run) throw new TacosError("Only your own agent suggests, in a proactive run", 403);
  const title = input.title.trim().slice(0, 140);
  const detail = input.detail.trim().slice(0, 1000);
  if (!title || !detail) throw new TacosError("A suggestion needs a title and what you would do", 400);
  const { getIssueDetail, notify } = await import("@/lib/issues");
  const task = await getIssueDetail(ctx.workspaceId, input.task.trim(), ctx.userId);
  if (!task) throw new TacosError(`Task "${input.task}" not found`, 404);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  sqlite().prepare(`INSERT INTO agent_suggestions(id, workspace_id, user_id, agent_id, run_id, thread_id, issue_id, title, detail, because, status, created_at)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`).run(id, ctx.workspaceId, ctx.userId, run.agent_id, run.id, ctx.threadId ?? null, task.issue.id, title, detail, (input.because ?? "").trim().slice(0, 300), now);
  // Privately bind the proactive conversation to the target task's project (never exposes
  // this private agent thread on the team-shared project page) and surface it as unread.
  if (ctx.threadId) {
    if (task.issue.projectId) {
      sqlite().prepare(`UPDATE agent_threads SET project_id = ? WHERE id = ? AND (project_id IS NULL OR project_id = '')`).run(task.issue.projectId, ctx.threadId);
    }
    sqlite().prepare(`INSERT INTO agent_thread_flags(thread_id, user_id, pinned_at, unread) VALUES(?, ?, NULL, 1)
      ON CONFLICT(thread_id, user_id) DO UPDATE SET unread = 1`).run(ctx.threadId, ctx.userId);
  }
  await notify({ workspaceId: ctx.workspaceId, userId: ctx.userId, issueId: task.issue.id, type: "agent_suggestion", body: title,
    data: { suggestionId: id, threadId: ctx.threadId ?? undefined, actorName: "My agent", suggestion: title, title, detail } as never });
  return toSuggestion(sqlite().prepare("SELECT * FROM agent_suggestions WHERE id = ?").get(id) as Record<string, unknown>);
}

export function listSuggestions(workspaceId: string, userId: string, filter: { threadId?: string; issueId?: string } = {}): Suggestion[] {
  const where = ["s.workspace_id = ?", "s.user_id = ?"];
  const args: string[] = [workspaceId, userId];
  if (filter.threadId) { where.push("s.thread_id = ?"); args.push(filter.threadId); }
  if (filter.issueId) { where.push("s.issue_id = ?"); args.push(filter.issueId); }
  return (sqlite().prepare(`SELECT s.*, i.identifier FROM agent_suggestions s LEFT JOIN issues i ON i.id = s.issue_id
    WHERE ${where.join(" AND ")} ORDER BY s.created_at, s.rowid`).all(...args) as Record<string, unknown>[]).map(toSuggestion);
}

function ownSuggestion(workspaceId: string, userId: string, id: string): Suggestion {
  const row = sqlite().prepare("SELECT * FROM agent_suggestions WHERE id = ? AND workspace_id = ? AND user_id = ?").get(id, workspaceId, userId) as Record<string, unknown> | undefined;
  if (!row) throw new TacosError("Suggestion not found", 404);
  return toSuggestion(row);
}

function readNotices(userId: string, suggestionId: string) {
  sqlite().prepare(`UPDATE notifications SET state = 'read' WHERE user_id = ? AND type = 'agent_suggestion'
    AND json_extract(data, '$.suggestionId') = ?`).run(userId, suggestionId);
}

export function dismissSuggestion(workspaceId: string, userId: string, id: string): Suggestion {
  const suggestion = ownSuggestion(workspaceId, userId, id);
  if (suggestion.status === "open") sqlite().prepare("UPDATE agent_suggestions SET status = 'dismissed' WHERE id = ?").run(id);
  readNotices(userId, id);
  return ownSuggestion(workspaceId, userId, id);
}

/**
 * "Let it do it": one ordinary run of the person's agent on the suggestion's task, with the
 * suggestion as its note. That run is not read-only; the person's rules and approval mode apply.
 * A second press does nothing new.
 */
export async function letItDoIt(workspaceId: string, userId: string, id: string, change?: string): Promise<Suggestion> {
  const suggestion = ownSuggestion(workspaceId, userId, id);
  if (suggestion.status === "started") return suggestion;
  if (suggestion.status === "dismissed") throw new TacosError("This suggestion was dismissed", 409);
  const claimed = sqlite().prepare(
    `UPDATE agent_suggestions SET status = 'starting' WHERE id = ? AND workspace_id = ? AND user_id = ? AND status = 'open'`
  ).run(id, workspaceId, userId);
  if (claimed.changes !== 1) {
    const latest = ownSuggestion(workspaceId, userId, id);
    if (latest.status === "started") return latest;
    throw new TacosError("This suggestion is already being started", 409);
  }
  try {
    const { startAssignedRun } = await import("@/lib/agent-delegation");
    const before = sqlite().prepare("SELECT max(rowid) FROM agent_runs").pluck().get() as number | null;
    const note = [`You suggested this and the person said to go ahead: ${suggestion.title}.`, suggestion.detail, change?.trim() ? `They asked you to change this first: ${change.trim()}` : ""].filter(Boolean).join("\n\n");
    await startAssignedRun({ workspaceId, issueId: suggestion.issueId, userId, agentId: suggestion.agentId, note, assign: false });
    const run = sqlite().prepare(`SELECT id FROM agent_runs WHERE rowid > ? AND issue_id = ? AND agent_id = ? AND status IN (${OPEN.map(() => "?").join(",")}) ORDER BY rowid DESC LIMIT 1`)
      .get(before ?? 0, suggestion.issueId, suggestion.agentId, ...OPEN) as { id: string } | undefined;
    if (!run) throw new TacosError("My agent could not start. Check that your computer is connected.", 409);
    sqlite().prepare("UPDATE agent_suggestions SET status = 'started', started_run_id = ? WHERE id = ?").run(run.id, id);
    readNotices(userId, id);
    return ownSuggestion(workspaceId, userId, id);
  } catch (err) {
    sqlite().prepare("UPDATE agent_suggestions SET status = 'open' WHERE id = ? AND status = 'starting'").run(id);
    throw err;
  }
}
