import crypto from "node:crypto";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import { agentSteps, agentUsage, issues, users, workspaceAgents } from "@/db/schema";
import type { TurnUsage } from "@/lib/harness/types";

// #79: the token ledger. Observe-only — nothing here can stop a turn, and there is no
// USD/price table and no budget. Tokens are exactly what the provider or adapter reported;
// a turn that reports nothing leaves no row.

export type UsageTotals = {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  totalTokens: number;
};

export type UsageRow = UsageTotals & {
  id: string;
  runId: string | null;
  threadId: string | null;
  messageId: string | null;
  issueId: string | null;
  agentId: string | null;
  userId: string;
  engine: string;
  model: string;
  source: string;
  durationMs: number;
  createdAt: string;
};

function finiteNonNeg(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function totalsOf(rows: { inputTokens: number; outputTokens: number; cachedTokens: number; reasoningTokens: number }[]): UsageTotals {
  const totals = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, reasoningTokens: 0, totalTokens: 0 };
  for (const row of rows) {
    totals.inputTokens += finiteNonNeg(row.inputTokens);
    totals.outputTokens += finiteNonNeg(row.outputTokens);
    totals.cachedTokens += finiteNonNeg(row.cachedTokens);
    totals.reasoningTokens += finiteNonNeg(row.reasoningTokens);
  }
  totals.totalTokens = totals.inputTokens + totals.outputTokens;
  return totals;
}

export async function recordAgentUsage(input: {
  workspaceId: string;
  userId: string;
  engine: string;
  model: string;
  source: "runner" | "api";
  usage: TurnUsage;
  runId?: string | null;
  threadId?: string | null;
  messageId?: string | null;
  issueId?: string | null;
  agentId?: string | null;
  durationMs?: number;
}): Promise<void> {
  const usage = input.usage;
  if (!usage || (!usage.inputTokens && !usage.outputTokens)) return;
  await getDb().insert(agentUsage).values({
    id: crypto.randomUUID(),
    workspaceId: input.workspaceId,
    runId: input.runId ?? null,
    threadId: input.threadId ?? null,
    messageId: input.messageId ?? null,
    issueId: input.issueId ?? null,
    agentId: input.agentId ?? null,
    userId: input.userId,
    engine: input.engine,
    model: input.model ?? "",
    source: input.source,
    inputTokens: finiteNonNeg(usage.inputTokens),
    outputTokens: finiteNonNeg(usage.outputTokens),
    cachedTokens: finiteNonNeg(usage.cachedTokens),
    reasoningTokens: finiteNonNeg(usage.reasoningTokens),
    contextTokens: finiteNonNeg(usage.contextTokens),
    lastCachedTokens: finiteNonNeg(usage.lastCachedTokens),
    durationMs: finiteNonNeg(input.durationMs),
    createdAt: new Date().toISOString(),
  });
}

export async function usageForRun(runId: string): Promise<UsageTotals> {
  const rows = await getDb().select().from(agentUsage).where(eq(agentUsage.runId, runId));
  return totalsOf(rows);
}

export async function usageForThread(threadId: string): Promise<UsageTotals> {
  const rows = await getDb().select().from(agentUsage).where(eq(agentUsage.threadId, threadId));
  return totalsOf(rows);
}

export type LatestThreadUsage = {
  /** Cumulative input tokens billed across all LLM calls in the latest turn. */
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  /** Exact single-request context window fill of the final LLM call (0 for legacy pre-3.1.14 rows). */
  contextTokens: number;
  /** Cached input tokens of that final single request. */
  lastCachedTokens: number;
  /** Number of tool/thinking steps on the latest turn's assistant message (distinguishes single-call vs multi-call legacy rows). */
  latestTurnSteps: number;
  /** Most recent single-step turn's inputTokens on the same engine, for anchoring legacy multi-step threads. */
  baselineContextTokens: number;
  engine: string;
  model: string;
  createdAt: string;
};

/** Latest harness-reported token measurement for a thread's context window watermark. */
export async function latestUsageForThread(threadId: string): Promise<LatestThreadUsage | null> {
  const rows = await getDb()
    .select({
      messageId: agentUsage.messageId,
      inputTokens: agentUsage.inputTokens,
      outputTokens: agentUsage.outputTokens,
      cachedTokens: agentUsage.cachedTokens,
      contextTokens: agentUsage.contextTokens,
      lastCachedTokens: agentUsage.lastCachedTokens,
      engine: agentUsage.engine,
      model: agentUsage.model,
      createdAt: agentUsage.createdAt,
    })
    .from(agentUsage)
    .where(eq(agentUsage.threadId, threadId))
    .orderBy(desc(agentUsage.createdAt))
    .limit(12);
  const row = rows[0];
  if (!row || (!row.inputTokens && !row.outputTokens)) return null;

  const messageIds = [...new Set(rows.map((r) => r.messageId).filter((id): id is string => Boolean(id)))];
  const stepCounts = new Map<string, number>();
  if (messageIds.length > 0) {
    const steps = await getDb()
      .select({ messageId: agentSteps.messageId })
      .from(agentSteps)
      .where(inArray(agentSteps.messageId, messageIds));
    for (const step of steps) {
      stepCounts.set(step.messageId, (stepCounts.get(step.messageId) ?? 0) + 1);
    }
  }

  const latestTurnSteps = row.messageId ? (stepCounts.get(row.messageId) ?? 0) : 0;
  let baselineContextTokens = 0;
  if (finiteNonNeg(row.contextTokens) === 0 && latestTurnSteps > 1) {
    for (const candidate of rows.slice(1)) {
      if (candidate.engine !== row.engine) continue;
      if (finiteNonNeg(candidate.contextTokens) > 0) {
        baselineContextTokens = finiteNonNeg(candidate.contextTokens);
        break;
      }
      const steps = candidate.messageId ? (stepCounts.get(candidate.messageId) ?? 0) : 0;
      if (steps <= 1 && finiteNonNeg(candidate.inputTokens) > 0) {
        baselineContextTokens = finiteNonNeg(candidate.inputTokens);
        break;
      }
    }
  }

  return {
    inputTokens: finiteNonNeg(row.inputTokens),
    outputTokens: finiteNonNeg(row.outputTokens),
    cachedTokens: finiteNonNeg(row.cachedTokens),
    contextTokens: finiteNonNeg(row.contextTokens),
    lastCachedTokens: finiteNonNeg(row.lastCachedTokens),
    latestTurnSteps,
    baselineContextTokens,
    engine: row.engine,
    model: row.model,
    createdAt: row.createdAt,
  };
}

export async function usageForIssue(issueId: string): Promise<UsageTotals> {
  const rows = await getDb().select().from(agentUsage).where(eq(agentUsage.issueId, issueId));
  return totalsOf(rows);
}

export type AgentUsageSummary = {
  totals: UsageTotals;
  byAgent: { agentId: string | null; agentName: string; runs: number; usage: UsageTotals }[];
  byModel: { engine: string; model: string; runs: number; usage: UsageTotals }[];
  byDay: { date: string; usage: UsageTotals }[];
  byTask: { issueId: string; task: string; title: string; usage: UsageTotals }[];
  recent: UsageRow[];
};

/** Settings → Agent usage. Newest 30 days, grouped by agent and model (optionally scoped to viewer's visible tasks/agents). */
export async function agentUsageSummary(workspaceId: string, days = 30, viewerId?: string): Promise<AgentUsageSummary> {
  const since = new Date(Date.now() - Math.max(1, Math.min(365, Math.trunc(Number(days) || 30))) * 86_400_000).toISOString();
  const rawRows = await getDb()
    .select()
    .from(agentUsage)
    .where(and(eq(agentUsage.workspaceId, workspaceId), gte(agentUsage.createdAt, since)))
    .orderBy(desc(agentUsage.createdAt));
  let rows = rawRows;
  if (viewerId) {
    const db = getDb().$client;
    const ws = db.prepare("SELECT created_by, members_see_all_tasks FROM workspaces WHERE id = ?").get(workspaceId) as { created_by: string | null; members_see_all_tasks: number } | undefined;
    const member = db.prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?").get(workspaceId, viewerId) as { role: string } | undefined;
    const isAdmin = ws?.created_by === viewerId || member?.role === "admin";
    if (!isAdmin) {
      const sharedAgentRows = db
        .prepare("SELECT id FROM workspace_agents WHERE workspace_id = ? AND personal = 0")
        .all(workspaceId) as { id: string }[];
      const sharedAgents = new Set(sharedAgentRows.map((r) => r.id));
      const { seesAllTasks } = await import("./issues");
      const canSeeAll = await seesAllTasks(workspaceId, viewerId);
      const visibleIssues = canSeeAll
        ? null
        : new Set(
            (db
              .prepare(
                `SELECT i.id FROM issues i JOIN projects p ON p.id = i.project_id
                 WHERE i.workspace_id = ? AND i.deleted_at IS NULL AND p.deleted_at IS NULL AND (
                   p.created_by = ? OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ?)
                 )`
              )
              .all(workspaceId, viewerId, viewerId) as { id: string }[]
            ).map((r) => r.id)
          );
      rows = rawRows.filter((row) => {
        if (row.userId === viewerId) return true;
        // Plain members only see other users' usage for shared agents (never other users' personal agent/direct chats).
        if (!row.agentId || !sharedAgents.has(row.agentId)) return false;
        if (visibleIssues === null) return true;
        return row.issueId !== null && visibleIssues.has(row.issueId);
      });
    }
  }
  const agentIds = [...new Set(rows.map((row) => row.agentId).filter((id): id is string => Boolean(id)))];
  const names = new Map<string, string>();
  if (agentIds.length) {
    const found = await getDb()
      .select({ id: workspaceAgents.id, name: workspaceAgents.name })
      .from(workspaceAgents)
      .where(inArray(workspaceAgents.id, agentIds));
    for (const row of found) names.set(row.id, row.name);
  }
  if (!names.size) {
    const people = await getDb().select({ id: users.id, name: users.displayName }).from(users);
    for (const person of people) names.set(person.id, person.name);
  }
  const agentGroups = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = row.agentId ?? "";
    const list = agentGroups.get(key) ?? [];
    list.push(row);
    agentGroups.set(key, list);
  }
  const modelGroups = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = `${row.engine}|${row.model}`;
    const list = modelGroups.get(key) ?? [];
    list.push(row);
    modelGroups.set(key, list);
  }
  const dayGroups = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = row.createdAt.slice(0, 10);
    const list = dayGroups.get(key) ?? [];
    list.push(row);
    dayGroups.set(key, list);
  }
  const issueIds = [...new Set(rows.map((row) => row.issueId).filter((id): id is string => Boolean(id)))];
  const taskNames = new Map<string, { task: string; title: string }>();
  if (issueIds.length) {
    const found = await getDb()
      .select({ id: issues.id, identifier: issues.identifier, title: issues.title })
      .from(issues)
      .where(inArray(issues.id, issueIds));
    for (const row of found) taskNames.set(row.id, { task: row.identifier, title: row.title });
  }
  const taskGroups = new Map<string, typeof rows>();
  for (const row of rows) {
    if (!row.issueId) continue;
    const list = taskGroups.get(row.issueId) ?? [];
    list.push(row);
    taskGroups.set(row.issueId, list);
  }
  return {
    totals: totalsOf(rows),
    byAgent: [...agentGroups.entries()]
      .map(([agentId, list]) => ({
        agentId: agentId || null,
        agentName: agentId ? (names.get(agentId) ?? "Agent") : "Direct chat",
        runs: new Set(list.map((row) => row.runId ?? row.id)).size,
        usage: totalsOf(list),
      }))
      .sort((a, b) => b.usage.totalTokens - a.usage.totalTokens),
    byModel: [...modelGroups.entries()]
      .map(([key, list]) => {
        const [engine, ...rest] = key.split("|");
        return {
          engine,
          model: rest.join("|") || "default",
          runs: new Set(list.map((row) => row.runId ?? row.id)).size,
          usage: totalsOf(list),
        };
      })
      .sort((a, b) => b.usage.totalTokens - a.usage.totalTokens),
    byDay: [...dayGroups.entries()]
      .map(([date, list]) => ({ date, usage: totalsOf(list) }))
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 30),
    byTask: [...taskGroups.entries()]
      .map(([issueId, list]) => ({
        issueId,
        task: taskNames.get(issueId)?.task ?? "",
        title: taskNames.get(issueId)?.title ?? "Deleted task",
        usage: totalsOf(list),
      }))
      .sort((a, b) => b.usage.totalTokens - a.usage.totalTokens)
      .slice(0, 20),
    recent: rows.slice(0, 50).map((row) => ({
      ...row,
      ...totalsOf([row]),
    })),
  };
}

