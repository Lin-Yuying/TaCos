import crypto from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { projectTrajectoryRounds } from "@/db/schema";
import { getProject } from "@/lib/issues";
import { buildProjectBrief } from "@/lib/project-brief";
import { ensurePersonalAgent } from "@/lib/workspace-agents";
import { TacosError } from "@/lib/tacos-error";

/**
 * Anti-rot Project-Merged Trajectory Engine.
 *
 * UI shows ONE continuous merged thread per active project (`thread_kind = 'project_track'`)
 * so autonomous background work never spams 10 fragmented notification chats.
 * Under the hood, each advance round executes in a fresh clean session (`nativeSessionId: null`,
 * `history: []`) fed ONLY:
 *   1. Compact Project Truth Index (`buildProjectBrief`: goals/overview, milestones, active tasks,
 *      board directives, active agents, docs/artifacts, settled decisions & ruled-out paths), AND
 *   2. The latest 3 structured round closures from `project_trajectory_rounds`.
 * Even at round 100, prompt context stays crisp (~2–3K tokens) with zero cumulative drift.
 */

export type TrajectoryRound = {
  id: string;
  workspaceId: string;
  projectId: string;
  threadId: string;
  userId: string;
  roundNum: number;
  runId: string | null;
  summary: string;
  nextStep: string;
  touched: string[];
  createdAt: string;
};

const sqlite = () => getDb().$client;
const RECENT_CLOSURES_FOR_PROMPT = 3;

export async function getOrCreateProjectTrackThread(
  workspaceId: string,
  userId: string,
  projectId: string
): Promise<{ threadId: string; projectKey: string; projectName: string; agentId: string; created: boolean }> {
  const project = await getProject(workspaceId, projectId, userId);
  if (!project) throw new TacosError("Project not found", 404);
  const personal = await ensurePersonalAgent(workspaceId, userId);
  const existing = sqlite()
    .prepare(
      `SELECT id FROM agent_threads
       WHERE workspace_id = ? AND project_id = ? AND created_by = ? AND thread_kind = 'project_track'
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(workspaceId, project.id, userId) as { id: string } | undefined;
  if (existing) {
    return {
      threadId: existing.id,
      projectKey: project.key,
      projectName: project.name,
      agentId: personal.id,
      created: false,
    };
  }
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  sqlite()
    .prepare(
      `INSERT INTO agent_threads(id, workspace_id, project_id, title, engine, model, effort, approval, visibility, agent_id, temporary, thread_kind, peer_user_id, peer_auto_rounds, created_by, created_at, updated_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, 'private', ?, 0, 'project_track', NULL, 0, ?, ?, ?)`
    )
    .run(
      id,
      workspaceId,
      project.id,
      project.name,
      personal.engine || "codex",
      personal.model || "",
      personal.effort || "",
      personal.approval || "auto",
      personal.id,
      userId,
      now,
      now
    );
  // Pin ongoing project track by default so it stays visible in Ongoing.
  sqlite()
    .prepare(
      `INSERT INTO agent_thread_flags(thread_id, user_id, pinned_at, unread) VALUES(?, ?, ?, 0)
       ON CONFLICT(thread_id, user_id) DO NOTHING`
    )
    .run(id, userId, now);
  return {
    threadId: id,
    projectKey: project.key,
    projectName: project.name,
    agentId: personal.id,
    created: true,
  };
}

export async function getOrCreateDailyBriefingThread(
  workspaceId: string,
  userId: string
): Promise<{ threadId: string; agentId: string; created: boolean }> {
  const personal = await ensurePersonalAgent(workspaceId, userId);
  const existing = sqlite()
    .prepare(
      `SELECT id FROM agent_threads
       WHERE workspace_id = ? AND created_by = ? AND thread_kind = 'briefing'
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(workspaceId, userId) as { id: string } | undefined;
  if (existing) return { threadId: existing.id, agentId: personal.id, created: false };
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  sqlite()
    .prepare(
      `INSERT INTO agent_threads(id, workspace_id, project_id, title, engine, model, effort, approval, visibility, agent_id, temporary, thread_kind, peer_user_id, peer_auto_rounds, created_by, created_at, updated_at)
       VALUES(?, ?, '', 'Daily briefing', ?, ?, ?, 'ask', 'private', ?, 0, 'briefing', NULL, 0, ?, ?, ?)`
    )
    .run(id, workspaceId, personal.engine || "codex", personal.model || "", personal.effort || "", personal.id, userId, now, now);
  return { threadId: id, agentId: personal.id, created: true };
}

export function listProjectTrajectoryRounds(
  workspaceId: string,
  userId: string,
  projectId: string,
  limit = 20
): TrajectoryRound[] {
  const rows = getDb()
    .select()
    .from(projectTrajectoryRounds)
    .where(
      and(
        eq(projectTrajectoryRounds.workspaceId, workspaceId),
        eq(projectTrajectoryRounds.projectId, projectId),
        eq(projectTrajectoryRounds.userId, userId)
      )
    )
    .orderBy(desc(projectTrajectoryRounds.roundNum))
    .limit(Math.min(100, Math.max(1, limit)))
    .all();
  return rows.map((row) => {
    let touched: string[] = [];
    try {
      const parsed = JSON.parse(row.touchedJson) as unknown;
      if (Array.isArray(parsed)) touched = parsed.filter((x): x is string => typeof x === "string");
    } catch {
      touched = [];
    }
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      projectId: row.projectId,
      threadId: row.threadId,
      userId: row.userId,
      roundNum: row.roundNum,
      runId: row.runId ?? null,
      summary: row.summary,
      nextStep: row.nextStep,
      touched,
      createdAt: row.createdAt,
    };
  });
}

export function nextProjectRoundNum(threadId: string): number {
  const row = sqlite()
    .prepare("SELECT COALESCE(MAX(round_num), 0) AS n FROM project_trajectory_rounds WHERE thread_id = ?")
    .get(threadId) as { n: number } | undefined;
  return Number(row?.n ?? 0) + 1;
}

export function recordTrajectoryRound(input: {
  workspaceId: string;
  projectId: string;
  threadId: string;
  userId: string;
  roundNum: number;
  runId?: string | null;
  summary: string;
  nextStep?: string;
  touched?: string[];
}): TrajectoryRound {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const summary = input.summary.trim().slice(0, 2000) || "Completed round.";
  const nextStep = (input.nextStep ?? "").trim().slice(0, 600);
  const touched = (input.touched ?? []).slice(0, 20);
  getDb()
    .insert(projectTrajectoryRounds)
    .values({
      id,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      threadId: input.threadId,
      userId: input.userId,
      roundNum: input.roundNum,
      runId: input.runId ?? null,
      summary,
      nextStep,
      touchedJson: JSON.stringify(touched),
      createdAt: now,
    })
    .run();
  sqlite()
    .prepare("UPDATE agent_threads SET updated_at = ? WHERE id = ?")
    .run(now, input.threadId);
  sqlite()
    .prepare(
      `INSERT INTO agent_thread_flags(thread_id, user_id, pinned_at, unread) VALUES(?, ?, ?, 1)
       ON CONFLICT(thread_id, user_id) DO UPDATE SET unread = 1`
    )
    .run(input.threadId, input.userId, now);
  return {
    id,
    workspaceId: input.workspaceId,
    projectId: input.projectId,
    threadId: input.threadId,
    userId: input.userId,
    roundNum: input.roundNum,
    runId: input.runId ?? null,
    summary,
    nextStep,
    touched,
    createdAt: now,
  };
}

/**
 * Builds the fresh-session prompt for Round N of a merged project trajectory thread.
 * Intentionally omits raw history from earlier rounds to prevent context rot across 100+ rounds.
 */
export async function buildProjectTrackRoundPrompt(input: {
  workspaceId: string;
  userId: string;
  projectId: string;
  roundNum: number;
  focusPrompt?: string;
}): Promise<{ systemAddendum: string; userMessage: string; briefChars: number; recentRoundCount: number }> {
  const brief = await buildProjectBrief({
    workspaceId: input.workspaceId,
    projectId: input.projectId,
    viewerId: input.userId,
  });
  if (!brief) throw new TacosError("Project not found", 404);
  const recentRounds = listProjectTrajectoryRounds(
    input.workspaceId,
    input.userId,
    input.projectId,
    RECENT_CLOSURES_FOR_PROMPT
  ).reverse();

  const lines: string[] = [
    `This is autonomous advance Round #${input.roundNum} on project ${brief.projectName} (${brief.projectKey}).`,
    "You are starting from a fresh clean session anchored directly to current workspace truth — do NOT assume anything outside the brief below.",
    "",
    brief.text,
  ];
  if (recentRounds.length > 0) {
    lines.push("", "## Recent Round Closures");
    for (const r of recentRounds) {
      const touched = r.touched.length ? ` [touched: ${r.touched.join(", ")}]` : "";
      lines.push(`- Round #${r.roundNum} (${r.createdAt.slice(0, 16)})${touched}: ${r.summary}`);
      if (r.nextStep) lines.push(`  Next step noted: ${r.nextStep}`);
    }
  }
  lines.push(
    "",
    "## Round Instructions",
    "1. Pick the highest-priority open task assigned to your user (or break down an unclear project goal into subtasks).",
    "2. Make concrete verifiable progress (update tasks, link dependencies, write/update docs, or close your user's own completed subtasks).",
    "3. If an approach fails or is ruled out, call record_project_note(kind='excluded', ...) so later rounds never repeat it.",
    "4. End with a crisp 3–5 line round summary and a concrete Next Step."
  );

  const systemAddendum = lines.join("\n");
  const focus = input.focusPrompt?.trim();
  const userMessage = focus
    ? `【第 ${input.roundNum} 轮项目推进】${focus}`
    : `【第 ${input.roundNum} 轮项目推进】请基于当前项目最新状态推进下一步关键工作，并在收尾给出本轮结论与下一步建议。`;

  return {
    systemAddendum,
    userMessage,
    briefChars: systemAddendum.length,
    recentRoundCount: recentRounds.length,
  };
}

/**
 * Queues one anti-rot fresh-session project advance round onto the user's runner.
 * Executed cleanly inside `beginProactive` (projectTrack: true) and recorded into
 * the single merged `project_track` thread + `project_trajectory_rounds`.
 */
export async function queueProjectTrackRound(input: {
  workspaceId: string;
  userId: string;
  projectId: string;
  focusPrompt?: string;
}): Promise<{ runId: string; threadId: string; roundNum: number }> {
  const track = await getOrCreateProjectTrackThread(input.workspaceId, input.userId, input.projectId);
  const personal = await ensurePersonalAgent(input.workspaceId, input.userId);
  const roundNum = nextProjectRoundNum(track.threadId);
  const runId = crypto.randomUUID();
  const engine = personal.engine || "codex";
  const payload = {
    kind: "proactive" as const,
    harness: engine,
    agentId: personal.id,
    message: input.focusPrompt?.trim() || `第 ${roundNum} 轮项目推进`,
    proactive: 1 as const,
    projectTrack: true,
    projectId: input.projectId,
    roundNum,
    focusPrompt: input.focusPrompt?.trim() || "",
  };
  sqlite()
    .prepare(
      `INSERT INTO agent_runs(id, user_id, workspace_id, thread_id, issue_id, payload, status, agent_id, source, model, proactive, created_at)
       VALUES(?, ?, ?, ?, NULL, ?, 'queued', ?, 'runner', ?, 'project_track', ?)`
    )
    .run(runId, input.userId, input.workspaceId, track.threadId, JSON.stringify(payload), personal.id, personal.model || "", new Date().toISOString());
  const { wakeRunner } = await import("@/lib/runner/hub");
  wakeRunner(input.userId);
  return { runId, threadId: track.threadId, roundNum };
}
