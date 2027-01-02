import { packText,unpackText } from "../compressed-text";
import crypto from "node:crypto";
import { and, asc, eq, gte, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { agentRuns, projects, runnerStatus, runnerTokens } from "@/db/schema";
import {
  answerAgentApproval,
  issueAgentToolGrant,
  resolveAgentToolGrant,
  revokeAgentToolGrant,
  revokeAgentToolGrantsForRun,
  subscribeToolApprovals,
  touchAgentToolGrant,
  waitForAgentApproval,
  type ToolApprovalCard,
} from "@/lib/agent-sessions";
import type { HarnessId, InstallResult, TurnEvent } from "@/lib/harness/types";
import { TacosError } from "@/lib/tacos-error";
import type { ClaimedRun, RunPayload, RunnerCapabilities } from "./protocol";

// A poll lasts 25 seconds, so a computer that has not asked for 70 seconds has missed two.
const OFFLINE_AFTER_MS = 70_000;
const POLL_MS = 25_000;
const SILENT_RUN_MS = Number(process.env.TACOS_RUNNER_SILENT_MS) || 75_000;
const TOKEN_TTL_MS = 30 * 86_400_000;

type LiveRun = {
  push: (event: TurnEvent) => Promise<void>;
  cancelled: boolean;
  toolToken?: string;
  lastContact: number;
  sequence?:number;
  receiving?: {sequence:number;body:string;promise:Promise<number|undefined>};
  pending: Map<string, ToolApprovalCard>;
  /** Plan item 12: the computer said the harness takes an instruction into this turn now. */
  steerable?: boolean;
  /** Instructions waiting for the computer's next check. */
  instructions?: string[];
};

type Hub = {
  live: Map<string, LiveRun>;
  waiters: Map<string, Set<() => void>>;
};

const globalHub = globalThis as unknown as { __tacosRunnerHub?: Hub };

function hub(): Hub {
  if (!globalHub.__tacosRunnerHub) globalHub.__tacosRunnerHub = { live: new Map(), waiters: new Map() };
  return globalHub.__tacosRunnerHub;
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export async function issueRunnerToken(userId: string): Promise<string> {
  const token = crypto.randomBytes(32).toString("base64url");
  const db = getDb();
  await db
    .delete(runnerTokens)
    .where(and(eq(runnerTokens.userId, userId), lt(runnerTokens.createdAt, new Date(Date.now() - TOKEN_TTL_MS).toISOString())));
  await db.insert(runnerTokens).values({ tokenHash: hashToken(token), userId, createdAt: new Date().toISOString() });
  return token;
}

export async function runnerUserFor(request: Request): Promise<string | null> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (!token) return null;
  const [row] = await getDb()
    .select({ userId: runnerTokens.userId })
    .from(runnerTokens)
    .where(
      and(
        eq(runnerTokens.tokenHash, hashToken(token)),
        gte(runnerTokens.createdAt, new Date(Date.now() - TOKEN_TTL_MS).toISOString())
      )
    )
    .limit(1);
  return row?.userId ?? null;
}

export async function recordRunnerStatus(userId: string, capabilities: RunnerCapabilities): Promise<void> {
  const lastSeenAt = new Date().toISOString();
  const value = JSON.stringify(capabilities);
  await getDb()
    .insert(runnerStatus)
    .values({ userId, capabilities: value, lastSeenAt })
    .onConflictDoUpdate({ target: runnerStatus.userId, set: { capabilities: value, lastSeenAt } });
}

export type RunnerView = { online: boolean; capabilities: RunnerCapabilities | null; lastSeenAt: string | null };

export async function runnerViewFor(userId: string): Promise<RunnerView> {
  const [row] = await getDb().select().from(runnerStatus).where(eq(runnerStatus.userId, userId)).limit(1);
  if (!row) return { online: false, capabilities: null, lastSeenAt: null };
  return {
    online: Date.now() - new Date(row.lastSeenAt).getTime() < OFFLINE_AFTER_MS,
    capabilities: JSON.parse(row.capabilities) as RunnerCapabilities,
    lastSeenAt: row.lastSeenAt,
  };
}

/** Agent work has nowhere to run while this person's computer is away. */
export async function requireRunnerOnline(userId: string): Promise<RunnerCapabilities> {
  const { online, capabilities } = await runnerViewFor(userId);
  if (!online || !capabilities) {
    throw new TacosError("Your computer is not connected", 409, "Open TaCos on your computer, then try again.");
  }
  return capabilities;
}

const RECIPE_VERSION_WAIT_MS = 10_000;

/** Install or Upgrade from Settings on a server: the member's own computer runs the recipe. */
export async function runHarnessRecipeOnRunner(
  workspaceId: string,
  userId: string,
  harness: HarnessId,
  mode: "install" | "upgrade"
): Promise<InstallResult> {
  const versionOf = (capabilities: RunnerCapabilities | null) =>
    capabilities?.harnesses.find((row) => row.id === harness)?.version ?? null;
  const before = versionOf(await requireRunnerOnline(userId));
  let message = "";
  let failure: string | null = null;
  for await (const event of await startRun({ userId, workspaceId, payload: { kind: "harness-recipe", harness, mode } })) {
    if (event.type === "delta") message += event.text;
    if (event.type === "error") failure = event.message;
    if (event.type === "done" || event.type === "error") break;
  }
  if (failure) return { ok: false, message: failure };
  // The computer reports its harnesses again right after the recipe; wait for that report
  // so the row shows the new version instead of the old one.
  const until = Date.now() + RECIPE_VERSION_WAIT_MS;
  let version = before;
  while (Date.now() < until) {
    version = versionOf((await runnerViewFor(userId)).capabilities);
    if (version !== before) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return { ok: true, message, version };
}

/**
 * Latest harness versions, read on the member's own computer: the harnesses and npm live there,
 * not on the server. Null when the computer is away or did not answer.
 */
export async function checkHarnessUpdatesOnRunner(
  workspaceId: string,
  userId: string,
  force: boolean
): Promise<import("@/lib/harness/update-check").HarnessUpdateInfo[] | null> {
  const { online } = await runnerViewFor(userId);
  if (!online) return null;
  let text = "";
  for await (const event of await startRun({ userId, workspaceId, payload: { kind: "harness-updates", force } })) {
    if (event.type === "delta") text += event.text;
    if (event.type === "error") return null;
    if (event.type === "done") break;
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    return Array.isArray(parsed) ? (parsed as import("@/lib/harness/update-check").HarnessUpdateInfo[]) : null;
  } catch {
    return null;
  }
}

/** Execute a local skill operation (refresh/read/write/install) on the member's connected computer. */
export async function runSkillOpOnRunner<T = unknown>(
  workspaceId: string,
  userId: string,
  payload: import("./protocol").SkillOpPayload
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const { online } = await runnerViewFor(userId);
  if (!online) {
    return { ok: false, error: "Your computer is offline. Open TaCos on your computer and try again." };
  }
  let text = "";
  let failure: string | null = null;
  for await (const event of await startRun({ userId, workspaceId, payload })) {
    if (event.type === "delta") text += event.text;
    if (event.type === "error") failure = event.message;
    if (event.type === "done" || event.type === "error") break;
  }
  if (failure) return { ok: false, error: failure };
  // Give the runner's immediate post-op refresh poll a brief moment to land updated capabilities.
  if (payload.op === "refresh" || payload.op === "write" || payload.op === "install") {
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  try {
    return { ok: true, data: (text ? JSON.parse(text) : null) as T };
  } catch {
    return { ok: false, error: "Invalid skill response from your computer." };
  }
}

function wake(userId: string): void {
  const set = hub().waiters.get(userId);
  if (!set) return;
  hub().waiters.delete(userId);
  for (const waiter of set) waiter();
}

function capacity(userId: string, slots: number) {
  return sql`(SELECT count(*) FROM agent_runs active WHERE coalesce(active.runner_user_id,active.user_id)=${userId} AND active.status='running') < ${slots} AND NOT EXISTS(SELECT 1 FROM agent_runs active WHERE coalesce(active.runner_user_id,active.user_id)=${userId} AND active.status='running' AND (active.thread_id=${agentRuns.threadId} OR (active.issue_id IS NOT NULL AND ${agentRuns.issueId} IS NOT NULL AND active.issue_id=${agentRuns.issueId} AND active.agent_id IS NOT NULL AND ${agentRuns.agentId} IS NOT NULL AND active.agent_id=${agentRuns.agentId})))`;
}
/** A paused agent's runs wait for a new manager (design-final p23/03); resumeWaitingRuns wakes them. */
export function wakeRunner(userId: string): void {
  wake(userId);
}

/**
 * The computer a queued run waits for: a shared agent's manager (design-final p23/01 "on Alex's
 * Mac"); anything else runs on the computer of the person who asked.
 */
function runsOnUser(userId: string) {
  return sql`coalesce((SELECT wa.manager_id FROM workspace_agents wa WHERE wa.id = ${agentRuns.agentId} AND wa.personal = 0), ${agentRuns.userId}) = ${userId}`;
}

/** The computer that has the run, or would take it: who may report on it. */
function heldBy(userId: string) {
  return sql`coalesce(${agentRuns.runnerUserId}, ${agentRuns.userId}) = ${userId}`;
}

async function nextQueued(userId: string, slots:number) {
  const [row] = await getDb()
    .select()
    .from(agentRuns)
    .where(and(runsOnUser(userId), eq(agentRuns.status, "queued"),capacity(userId,slots),
      sql`NOT EXISTS (SELECT 1 FROM workspace_agents wa WHERE wa.id = ${agentRuns.agentId} AND wa.personal = 0 AND wa.manager_id IS NULL)`))
    .orderBy(asc(agentRuns.createdAt))
    .limit(1);
  return row ?? null;
}

// Issued when the computer takes the run, so a run that waits in the queue does not hold a
// live token, and the token's 30 minutes start when the work starts.
async function grantFor(row: typeof agentRuns.$inferSelect, payload: RunPayload): Promise<string | undefined> {
  if (payload.kind !== "turn") return undefined;
  // A delegation payload is replaced with a TurnPayload by beginDelegation before this runs.
  const [project] = payload.projectId
    ? await getDb().select({ key: projects.key }).from(projects).where(eq(projects.id, payload.projectId)).limit(1)
    : [];
  const agentRow = row.agentId
    ? (getDb().$client
        .prepare("SELECT personal, project_ids AS projectIds FROM workspace_agents WHERE id = ?")
        .get(row.agentId) as { personal: number; projectIds: string | null } | undefined)
    : undefined;
  const threadMeta = payload.threadId
    ? (getDb().$client
        .prepare("SELECT thread_kind AS threadKind, created_by AS createdBy, peer_user_id AS peerUserId FROM agent_threads WHERE id = ?")
        .get(payload.threadId) as { threadKind: string | null; createdBy: string; peerUserId: string | null } | undefined)
    : undefined;
  const isSharedAgent = Boolean(agentRow && agentRow.personal === 0);
  const isPeerThread = Boolean(payload.peerReply || threadMeta?.threadKind === "peer_agent");
  let allowedProjectIds: string[] | null =
    payload.allowedProjectIds !== undefined ? payload.allowedProjectIds : null;
  if (allowedProjectIds === null && isSharedAgent) {
    let agentScopedProjects: string[] | null = null;
    try {
      const parsed = JSON.parse(agentRow?.projectIds || "[]") as unknown;
      if (Array.isArray(parsed) && parsed.length > 0) {
        agentScopedProjects = parsed.filter((id): id is string => typeof id === "string" && id.length > 0);
      }
    } catch {
      /* ignore malformed json */
    }
    if (payload.projectId) {
      allowedProjectIds =
        agentScopedProjects && !agentScopedProjects.includes(payload.projectId)
          ? []
          : [payload.projectId];
    } else if (row.issueId) {
      const issueRow = getDb().$client
        .prepare("SELECT project_id AS projectId FROM issues WHERE id = ? AND workspace_id = ?")
        .get(row.issueId, row.workspaceId) as { projectId: string } | undefined;
      allowedProjectIds =
        issueRow && (!agentScopedProjects || agentScopedProjects.includes(issueRow.projectId))
          ? [issueRow.projectId]
          : [];
    } else {
      const { listProjects } = await import("@/lib/issues");
      const visible = (await listProjects(row.workspaceId, row.userId)).map((p) => p.id);
      allowedProjectIds = agentScopedProjects
        ? visible.filter((id) => agentScopedProjects!.includes(id))
        : visible;
    }
  } else if (allowedProjectIds === null && isPeerThread && threadMeta) {
    const otherUserId = threadMeta.createdBy === row.userId ? threadMeta.peerUserId : threadMeta.createdBy;
    const { listProjects } = await import("@/lib/issues");
    const [mine, theirs] = await Promise.all([
      listProjects(row.workspaceId, row.userId),
      otherUserId ? listProjects(row.workspaceId, otherUserId) : Promise.resolve([]),
    ]);
    const otherSet = new Set(theirs.map((p) => p.id));
    allowedProjectIds = mine.filter((p) => otherSet.has(p.id)).map((p) => p.id);
  }
  const allowCrossWorkspace =
    isSharedAgent || isPeerThread || payload.allowCrossWorkspace === false ? false : undefined;
  const allowPrivateDocs =
    isSharedAgent || isPeerThread || payload.allowPrivateDocs === false ? false : undefined;
  const grant = issueAgentToolGrant({
    threadId: payload.threadId,
    workspaceId: row.workspaceId,
    projectId: payload.projectId,
    projectKey: project?.key ?? "",
    userId: row.userId,
    approval: payload.approval,
    autoApproveTools: payload.autoApproveTools,
    neverAutoApproveTools: payload.neverAutoApproveTools,
    approvalWaitMs: payload.approvalWaitMs,
    readOnly: payload.readOnly,
    agentId: row.agentId ?? null,
    runId: row.id,
    ...(allowCrossWorkspace === false ? { allowCrossWorkspace: false } : {}),
    ...(allowedProjectIds !== null ? { allowedProjectIds } : {}),
    ...(allowPrivateDocs === false ? { allowPrivateDocs: false } : {}),
  });
  return grant.token;
}

/** Hands the oldest queued run to the computer asking, waiting up to one poll for one to appear. */
export async function claimRun(userId: string, signal: AbortSignal, slots=4): Promise<ClaimedRun | null> {
  slots=Math.max(1,Math.min(12,Math.floor(Number(slots))||4));
  const deadline = Date.now() + POLL_MS;
  while (!signal.aborted) {
    const row = await nextQueued(userId,Math.max(1,Math.min(12,Math.floor(slots)||4)));
    if (row) {
      const now = new Date().toISOString();
      const taken = await getDb()
        .update(agentRuns)
        .set({ status: "running", runnerUserId: userId, updatedAt: now, lastProgressAt: now })
        .where(and(eq(agentRuns.id, row.id), eq(agentRuns.status, "queued"),capacity(userId,slots)));
      if (taken.changes === 0) continue;
      // A handed-off task has been waiting for this moment, so its prompt reads the task as it is now.
      try {
        let payload = JSON.parse(row.payload) as RunPayload;
        if (payload.kind === "delegation") {
          const { beginDelegation } = await import("@/lib/agent-delegation");
          const started = await beginDelegation(row);
          if (!started) continue;
          payload = started;
        } else if (payload.kind === "proactive") {
          const { beginProactive } = await import("@/lib/org/proactive");
          const started = await beginProactive(row);
          if (!started) continue;
          payload = started;
        }
        const toolToken = await grantFor(row, payload);
        const live = hub().live.get(row.id);
        if (live) {
          live.toolToken = toolToken;
          live.lastContact = Date.now();
        }
        return { id: row.id, workspaceId: row.workspaceId, payload, toolToken };
      } catch (err) {
        await finishRun(row.id, "failed", err instanceof Error ? err.message : "Failed to start run").catch(() => {});
        continue;
      }
    }
    const left = deadline - Date.now();
    if (left <= 0) return null;
    await new Promise<void>((resolve) => {
      const set = hub().waiters.get(userId) ?? new Set();
      const done = () => {
        clearTimeout(timer);
        set.delete(done);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, left);
      signal.addEventListener("abort", done, { once: true });
      set.add(done);
      hub().waiters.set(userId, set);
    });
  }
  return null;
}

export async function finishRun(runId: string, status: string, error?: string): Promise<void> {
  revokeAgentToolGrantsForRun(runId);
  const row=await getDb().select({userId:sql<string>`coalesce(${agentRuns.runnerUserId},${agentRuns.userId})`,payload:agentRuns.payload,payloadCompressed:agentRuns.payloadCompressed}).from(agentRuns).where(eq(agentRuns.id,runId)).get();
  const packed=row?await packText(await unpackText(row.payload,row.payloadCompressed)):null;
  const now = new Date().toISOString();
  await getDb()
    .update(agentRuns)
    .set({ status, error: error ?? null, updatedAt: now, finishedAt: now,...(packed?{payload:packed.text,payloadCompressed:packed.compressed}:{}) })
    .where(eq(agentRuns.id, runId));
  if(row)wake(row.userId);
  await compressRunArchives(10);
}

/**
 * Queues work for this person's computer and returns it as the events a harness adapter would
 * yield, so the route treats it like any other turn. Tool approval cards start in this process,
 * because the tools run here; everything else comes back from the computer.
 */
export async function startRun(input: {
  userId: string;
  workspaceId: string;
  threadId?: string | null;
  issueId?: string | null;
  agentId?: string | null;
  payload: RunPayload;
  signal?: AbortSignal;
}): Promise<AsyncGenerator<TurnEvent>> {
  const runId = crypto.randomUUID();
  const events = followRun(runId, input);
  await getDb().insert(agentRuns).values({
    id: runId,
    userId: input.userId,
    workspaceId: input.workspaceId,
    threadId: input.threadId ?? null,
    issueId: input.issueId ?? null,
    agentId: input.agentId ?? null,
    payload: JSON.stringify(input.payload),
    status: "queued",
    createdAt: new Date().toISOString(),
  });
  wake(input.userId);
  return events;
}

/** #79: a delegated run waits for the member's computer, carrying its agent identity. */
export async function queueDelegationRun(input: {
  userId: string;
  workspaceId: string;
  threadId: string;
  issueId: string;
  agentId: string;
  model: string;
  payload: string;
  subscription?: string | null;
  /** The computer it waits for, when that is not the asker's (a shared agent's manager). */
  runsOn?: string;
  originRuleId?: string | null;
  automationDepth?: number;
}): Promise<string> {
  const id = crypto.randomUUID();
  await getDb().insert(agentRuns).values({
    id,
    userId: input.userId,
    workspaceId: input.workspaceId,
    threadId: input.threadId,
    issueId: input.issueId,
    agentId: input.agentId,
    source: "runner",
    model: input.model,
    subscription: input.subscription ?? null,
    payload: input.payload,
    status: "queued",
    originRuleId: input.originRuleId ?? null,
    automationDepth: input.automationDepth ?? 0,
    createdAt: new Date().toISOString(),
  });
  wake(input.runsOn ?? input.userId);
  return id;
}

export function followRun(
  runId: string,
  input: { threadId?: string | null; signal?: AbortSignal; approvalWaitMs?: number }
): AsyncGenerator<TurnEvent> {
  const queue: TurnEvent[] = [];
  let queuedBytes=0,closed=false;
  const space=new Set<()=>void>();
  let notify: (() => void) | null = null;
  const push = async (event: TurnEvent) => {
    const size=Buffer.byteLength(JSON.stringify(event));
    const control=event.type==="done"||event.type==="error"||event.type==="approval"||event.type==="approval_done";
    while(!closed&&!control&&queue.length&&queuedBytes+size>1024*1024)await new Promise<void>(resolve=>space.add(resolve));
    if(closed)return;
    queue.push(event);queuedBytes+=size;notify?.();
  };
  const live: LiveRun = { push, cancelled: false, lastContact: Date.now(), pending: new Map() };
  hub().live.set(runId, live);

  const unsubscribe = input.threadId
    ? subscribeToolApprovals(input.threadId, (card) => {
        push({
          type: "approval",
          requestId: card.requestId,
          tool: card.tool,
          message: card.message,
          description: card.description,
          params: card.params,
        });
        void waitForAgentApproval(card.requestId, { signal: input.signal, timeoutMs: input.approvalWaitMs }).then((raw) => {
          push({ type: "approval_done", requestId: card.requestId, decision: raw === "accept" ? "allow" : "deny" });
        });
      })
    : () => {};

  const onAbort = () => {
    live.cancelled = true;
    push({ type: "done" });
  };
  input.signal?.addEventListener("abort", onAbort, { once: true });

  // A computer that goes to sleep sends nothing at all, and the person would wait forever.
  const watchdog = setInterval(() => {
    if (Date.now() - live.lastContact > SILENT_RUN_MS) {
      push({ type: "error", message: "Your computer stopped responding during this turn." });
    }
  }, 5_000);

  async function* events(): AsyncGenerator<TurnEvent> {
    let failure: string | undefined;
    try {
      while (true) {
        while (queue.length > 0) {
          const event = queue.shift()!;queuedBytes-=Buffer.byteLength(JSON.stringify(event));for(const resolve of space)resolve();space.clear();
          if (event.type === "error") failure = event.message;
          if (event.type === "approval") live.pending.set(event.requestId, event);
          if (event.type === "approval_done") live.pending.delete(event.requestId);
          yield event;
          if (event.type === "done" || event.type === "error") return;
        }
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
        notify = null;
      }
    } finally {
      closed=true;for(const resolve of space)resolve();space.clear();queue.length=0;
      clearInterval(watchdog);
      unsubscribe();
      input.signal?.removeEventListener("abort", onAbort);
      if (live.toolToken) revokeAgentToolGrant(live.toolToken);
      // Nothing can use the answer now, so no write stays waiting for one.
      for (const requestId of live.pending.keys()) answerAgentApproval(requestId, "decline");
      if (live.cancelled) {
        // Stays long enough for the computer to read the cancel on its next check.
        const cleanupTimer = setTimeout(() => hub().live.delete(runId), POLL_MS);
        cleanupTimer.unref?.();
        await finishRun(runId, "cancelled");
      } else {
        hub().live.delete(runId);
        await finishRun(runId, failure ? "failed" : "done", failure);
      }
    }
  }
  return events();
}

export async function ownsRun(userId: string, runId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(and(eq(agentRuns.id, runId), heldBy(userId)))
    .limit(1);
  return Boolean(row);
}

export async function pushRunEvents(runId: string, events: TurnEvent[], sequence?:number): Promise<number | undefined> {
 const live=hub().live.get(runId);if(!live)return;
 live.lastContact=Date.now();
 // Sliding heartbeat + grant TTL renewal so long-running turns (>30m) stay live without losing MCP tokens or thread locks.
 touchAgentToolGrant({ token: live.toolToken, runId });
 const heartbeatNow = new Date().toISOString();
 const hasProgress = events.some((event) => event.type === "delta" || event.type === "step" || event.type === "approval");
 try {
   if (hasProgress) {
     getDb().$client.prepare("UPDATE agent_runs SET updated_at = ?, last_progress_at = ? WHERE id = ? AND status = 'running'").run(heartbeatNow, heartbeatNow, runId);
   } else {
     getDb().$client.prepare("UPDATE agent_runs SET updated_at = ? WHERE id = ? AND status = 'running'").run(heartbeatNow, runId);
   }
 } catch { /* best effort */ }
 if(sequence===undefined){for(const event of events){if(live.cancelled)break;await live.push(event);}return;}
 if(!Number.isSafeInteger(sequence)||sequence<1)throw new TacosError("Invalid event sequence",400);
 const body=JSON.stringify(events),db=getDb().$client;
 if(live.receiving){const receiving=live.receiving;if(receiving.sequence===sequence){if(body!==receiving.body)throw new TacosError("Event sequence reused",409);return receiving.promise;}await receiving.promise;return pushRunEvents(runId,events,sequence);}
 const stored=db.prepare("SELECT body,body_compressed AS compressed,accepted FROM runner_event_batches WHERE run_id=? AND sequence=?").get(runId,sequence) as {body:string;compressed:string|null;accepted:number}|undefined;
 if(stored&&await unpackText(stored.body,stored.compressed)!==body)throw new TacosError("Event sequence reused",409);
 if(stored?.accepted)return sequence;
 if(sequence!==(live.sequence??0)+1)throw new TacosError("Event sequence gap",409);
 db.prepare("INSERT OR IGNORE INTO runner_event_batches(run_id,sequence,body,created_at) VALUES(?,?,?,?)").run(runId,sequence,body,new Date().toISOString());
 const promise=(async()=>{for(const event of events){if(live.cancelled)break;await live.push(event);}db.prepare("UPDATE runner_event_batches SET accepted=1 WHERE run_id=? AND sequence=?").run(runId,sequence);live.sequence=sequence;return sequence;})();
 live.receiving={sequence,body,promise};
 try{return await promise;}finally{if(live.receiving?.promise===promise)live.receiving=undefined;}
}
export async function touchRunnerStatus(userId:string){await getDb().update(runnerStatus).set({lastSeenAt:new Date().toISOString()}).where(eq(runnerStatus.userId,userId));}

/**
 * The computer's check on a running run (every two seconds): whether it was stopped, and the
 * instructions to add to the turn. `steerable` is the computer's word that the harness takes one now.
 */
export function runControl(runId: string, steerable: boolean): { cancelled: boolean; instructions: string[] } {
  const cancelled = runCancelled(runId);
  const live = hub().live.get(runId);
  if (!live) return { cancelled, instructions: [] };
  live.steerable = steerable && !cancelled;
  const instructions = live.steerable ? live.instructions ?? [] : [];
  live.instructions = live.steerable ? [] : live.instructions;
  return { cancelled, instructions };
}

/**
 * Plan item 12: an instruction for a running turn. Taken only once the harness said the turn
 * started; before that it is refused, never kept and dropped.
 */
export function addRunInstruction(runId: string, text: string): void {
  const live = hub().live.get(runId);
  if (!live || live.cancelled) throw new TacosError("This run is not running", 409);
  if (!live.steerable) throw new TacosError("It can’t take an instruction yet. Try again once the run has started.", 409);
  const list = (live.instructions ??= []);
  if (list.length >= 20) throw new TacosError("Too many queued instructions for this run.", 429);
  list.push(text.slice(0, 4000));
}

export function runCancelled(runId: string): boolean {
  const live = hub().live.get(runId);
  if (live) live.lastContact = Date.now();
  // Nobody is following this run any more, which means the same thing to the computer.
  return !live || live.cancelled;
}

/** True once the person chose "Allow for this turn", so Codex stops asking. */
export function runTurnApproved(runId: string): boolean {
  const token = hub().live.get(runId)?.toolToken;
  return Boolean(token && resolveAgentToolGrant(token)?.autoApproveTurn);
}

export function pendingRunApprovals(runId: string): ToolApprovalCard[] {
  return [...(hub().live.get(runId)?.pending.values() ?? [])];
}

/** Ends a running turn; the computer reads the cancel on its next check. */
export function cancelLiveRun(runId: string): boolean {
  const live = hub().live.get(runId);
  if (!live) return false;
  live.cancelled = true;
  live.push({ type: "done" });
  return true;
}

/**
 * A run still open when the server starts has lost the person following it. A handed-off task
 * that no computer has taken yet has lost nothing: it keeps waiting.
 */
export async function failInterruptedRuns(): Promise<void> {
  const db = getDb();
  const delegations = await db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.status, "running"), isNotNull(agentRuns.issueId), isNotNull(agentRuns.agentId)));
  await db
    .update(agentRuns)
    .set({ status: "failed", error: "The server restarted during this run", finishedAt: new Date().toISOString() })
    .where(or(eq(agentRuns.status, "running"), and(eq(agentRuns.status, "queued"), isNull(agentRuns.issueId))));
  if (delegations.length === 0) return;
  const { noticeInterruptedDelegation } = await import("@/lib/agent-delegation");
  for (const row of delegations) await noticeInterruptedDelegation(row);
}

export async function readRunPayload(userId:string,runId:string):Promise<unknown>{const row=await getDb().select().from(agentRuns).where(and(eq(agentRuns.id,runId),or(eq(agentRuns.userId,userId),heldBy(userId)))).get();if(!row)throw new TacosError("Run not found",404);return JSON.parse(await unpackText(row.payload,row.payloadCompressed));}

export async function compressRunArchives(limit=20){const db=getDb().$client;
 const rows=db.prepare("SELECT id,payload FROM agent_runs WHERE status NOT IN ('queued','running') AND payload_compressed IS NULL LIMIT ?").all(limit) as {id:string;payload:string}[];
 for(const row of rows){const packed=await packText(row.payload);db.prepare("UPDATE agent_runs SET payload=?,payload_compressed=? WHERE id=? AND payload=? AND status NOT IN ('queued','running') AND payload_compressed IS NULL").run(packed.text,packed.compressed??"",row.id,row.payload);}
 const batches=db.prepare("SELECT run_id AS runId,sequence,body FROM runner_event_batches WHERE body_compressed IS NULL AND run_id IN (SELECT id FROM agent_runs WHERE status NOT IN ('queued','running')) LIMIT ?").all(limit) as {runId:string;sequence:number;body:string}[];
 for(const row of batches){const packed=await packText(row.body);db.prepare("UPDATE runner_event_batches SET body=?,body_compressed=? WHERE run_id=? AND sequence=? AND body=? AND body_compressed IS NULL").run(packed.text,packed.compressed??"",row.runId,row.sequence,row.body);}
}
