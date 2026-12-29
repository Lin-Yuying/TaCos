import crypto from "node:crypto";

// Ephemeral, in-process state for a running Agent turn. Two things live here:
//  - tool grants: the bearer token the Codex MCP shim uses to call back into TaCos, so
//    the tool endpoint never trusts a client-supplied thread id;
//  - approval waits: the bridge pauses a write until the person in the Agent tab says
//    Allow or Deny, then resumes it.
// Both are per-turn and die with the server process, which is the intent.

export type ToolGrant = {
  token: string;
  threadId: string;
  workspaceId: string;
  projectId: string;
  projectKey: string;
  userId: string;
  expiresAt: number;
  // Set by "Allow for this turn": later writes in the same turn skip their card.
  autoApproveTurn: boolean;
  /** Ask / auto / full for this turn (H-P4-21 Pi mediation). */
  approval: "ask" | "auto" | "full";
  autoApproveTools: string[];
  neverAutoApproveTools: string[];
  /** How long a card waits for an answer; a person may be away from a handed-off task. */
  approvalWaitMs?: number;
  /** Plan item 11: a proactive run; every write is refused except memory and suggestions. */
  readOnly?: boolean;
  /** Shared-agent grants disallow cross-workspace writes and private docs by default. */
  allowCrossWorkspace?: boolean;
  allowedProjectIds?: string[] | null;
  allowPrivateDocs?: boolean;
  agentId?: string | null;
  /** Associated agent_runs.id for sliding heartbeat renewal and exact finish revocation. */
  runId?: string | null;
};

export type ToolApprovalCard = {
  requestId: string;
  tool: string;
  message: string;
  description?: string;
  params?: unknown;
};

export type ApprovalDecision = "accept" | "decline";

const GRANT_TTL_MS = 30 * 60_000;
export const APPROVAL_TTL_MS = 5 * 60_000;

export type ApprovalOwner = {
  workspaceId?: string;
  threadId?: string;
  runId?: string;
  userId?: string;
};

type Waiter = {
  resolve: (decision: ApprovalDecision) => void;
  owner?: ApprovalOwner;
};

type Store = {
  grants: Map<string, ToolGrant>;
  approvals: Map<string, Set<Waiter>>;
  approvalOwners: Map<string, ApprovalOwner>;
  approvalListeners: Map<string, Set<ApprovalListener>>;
  approvalQueues: Map<string, ToolApprovalCard[]>;
  queueTimers: Map<string, ReturnType<typeof setTimeout>>;
};

const globalStore = globalThis as unknown as { __tacosAgentRuntime?: Store };

function store(): Store {
  if (!globalStore.__tacosAgentRuntime) {
    globalStore.__tacosAgentRuntime = {
      grants: new Map(),
      approvals: new Map(),
      approvalOwners: new Map(),
      approvalListeners: new Map(),
      approvalQueues: new Map(),
      queueTimers: new Map(),
    };
  }
  if (!globalStore.__tacosAgentRuntime.approvalOwners) {
    globalStore.__tacosAgentRuntime.approvalOwners = new Map();
  }
  if (!globalStore.__tacosAgentRuntime.approvalListeners) {
    globalStore.__tacosAgentRuntime.approvalListeners = new Map();
  }
  if (!globalStore.__tacosAgentRuntime.approvalQueues) {
    globalStore.__tacosAgentRuntime.approvalQueues = new Map();
  }
  if (!globalStore.__tacosAgentRuntime.queueTimers) {
    globalStore.__tacosAgentRuntime.queueTimers = new Map();
  }
  return globalStore.__tacosAgentRuntime;
}

export function issueAgentToolGrant(
  input: Omit<ToolGrant, "token" | "expiresAt" | "autoApproveTurn"> & {
    approval?: ToolGrant["approval"];
    autoApproveTools?: string[];
    neverAutoApproveTools?: string[];
  }
): ToolGrant {
  const now = Date.now();
  const grants = store().grants;
  for (const [token, grant] of grants) {
    if (grant.expiresAt <= now) grants.delete(token);
  }
  const grant: ToolGrant = {
    ...input,
    approval: input.approval ?? "ask",
    autoApproveTools: input.autoApproveTools ?? [],
    neverAutoApproveTools: input.neverAutoApproveTools ?? [],
    token: crypto.randomBytes(32).toString("base64url"),
    expiresAt: now + GRANT_TTL_MS,
    autoApproveTurn: false,
  };
  grants.set(grant.token, grant);
  return grant;
}

export function resolveAgentToolGrant(token: string): ToolGrant | null {
  if (!token) return null;
  const grant = store().grants.get(token) ?? null;
  if (!grant) return null;
  const now = Date.now();
  if (grant.expiresAt <= now) {
    store().grants.delete(token);
    return null;
  }
  // Sliding TTL: active tool calls keep long-running harness turns alive past 30 minutes.
  grant.expiresAt = Math.max(grant.expiresAt, now + GRANT_TTL_MS);
  return grant;
}

/** Slides a live grant's expiry forward when its run reports heartbeat/events. */
export function touchAgentToolGrant(match: { token?: string | null; runId?: string | null; threadId?: string | null }): void {
  const now = Date.now();
  const nextExpiry = now + GRANT_TTL_MS;
  const grants = store().grants;
  if (match.token) {
    const g = grants.get(match.token);
    if (g && g.expiresAt > now) g.expiresAt = Math.max(g.expiresAt, nextExpiry);
    return;
  }
  for (const g of grants.values()) {
    if (g.expiresAt <= now) continue;
    if ((match.runId && g.runId === match.runId) || (match.threadId && g.threadId === match.threadId)) {
      g.expiresAt = Math.max(g.expiresAt, nextExpiry);
    }
  }
}

export function revokeAgentToolGrantsForRun(runId: string): void {
  if (!runId) return;
  for (const [token, grant] of [...store().grants.entries()]) {
    if (grant.runId === runId) revokeAgentToolGrant(token);
  }
}

/** A turn running in this server's own process for this person. */
export function hasLiveAgentTurn(userId: string): boolean {
  const now = Date.now();
  for (const grant of store().grants.values()) {
    if (grant.userId === userId && grant.expiresAt > now) return true;
  }
  return false;
}

export function revokeAgentToolGrant(token: string): void {
  const runtime = store();
  const grant = runtime.grants.get(token);
  runtime.grants.delete(token);
  if (grant && ![...runtime.grants.values()].some((other) => other.threadId === grant.threadId && other.expiresAt > Date.now())) {
    for (const card of [...(runtime.approvalQueues.get(grant.threadId) ?? [])]) {
      answerAgentApproval(card.requestId, "decline", { workspaceId: grant.workspaceId, threadId: grant.threadId, userId: grant.userId });
      clearQueuedApproval(card.requestId);
    }
    const queue = runtime.approvalQueues.get(grant.threadId);
    if (queue && queue.length === 0) runtime.approvalQueues.delete(grant.threadId);
  }
}

// "Allow for this turn": the person trusts the rest of this turn's writes, so the
// bridge stops asking for each one. A new turn issues a new grant, which starts closed.
export function markTurnAutoApprove(threadId: string, userId: string): boolean {
  let marked = false;
  const now = Date.now();
  for (const grant of store().grants.values()) {
    if (grant.threadId === threadId && grant.userId === userId && grant.expiresAt > now) {
      grant.autoApproveTurn = true;
      marked = true;
    }
  }
  return marked;
}

export function newApprovalRequestId(): string {
  return `approval-${crypto.randomBytes(16).toString("hex")}`;
}

export function requestIdFor(_toolCallId?: string): string {
  return newApprovalRequestId();
}

function ownerMatches(stored: ApprovalOwner | undefined, caller: ApprovalOwner | undefined): boolean {
  if (!caller) return true;
  if (!stored) return false;
  if (caller.workspaceId !== undefined && stored.workspaceId !== caller.workspaceId) return false;
  if (caller.threadId !== undefined && stored.threadId !== caller.threadId) return false;
  if (caller.runId !== undefined && stored.runId !== caller.runId) return false;
  if (caller.userId !== undefined && stored.userId !== caller.userId) return false;
  return true;
}

export function hasApprovalWaiter(requestId: string, owner?: ApprovalOwner): boolean {
  const set = store().approvals.get(requestId);
  if (!set || set.size === 0) return false;
  return ownerMatches(store().approvalOwners.get(requestId), owner);
}

// Resolves with the person's answer. A closed tab, an aborted turn or five minutes of
// silence all mean "no": the write never happens without a deliberate Allow.
export function waitForAgentApproval(
  requestId: string,
  options: { signal?: AbortSignal; timeoutMs?: number; owner?: ApprovalOwner } = {}
): Promise<ApprovalDecision> {
  const { approvals, approvalOwners } = store();
  if (options.owner) {
    approvalOwners.set(requestId, options.owner);
  }
  return new Promise<ApprovalDecision>((resolve) => {
    let settled = false;
    const waiter: Waiter = { resolve: finish, owner: options.owner };
    function finish(decision: ApprovalDecision) {
      if (settled) return;
      settled = true;
      clearQueuedApproval(requestId);
      const set = approvals.get(requestId);
      if (set) {
        set.delete(waiter);
        if (set.size === 0) {
          approvals.delete(requestId);
          approvalOwners.delete(requestId);
        }
      }
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve(decision);
    }
    const onAbort = () => finish("decline");
    const timer = setTimeout(() => finish("decline"), options.timeoutMs ?? APPROVAL_TTL_MS);
    if (options.signal?.aborted) return finish("decline");
    options.signal?.addEventListener("abort", onAbort, { once: true });
    let set = approvals.get(requestId);
    if (!set) {
      set = new Set();
      approvals.set(requestId, set);
    }
    set.add(waiter);
  });
}

export function answerAgentApproval(
  requestId: string,
  decision: ApprovalDecision,
  owner?: ApprovalOwner
): boolean {
  const { approvals, approvalOwners } = store();
  const set = approvals.get(requestId);
  if (!set || set.size === 0) return false;
  if (!ownerMatches(approvalOwners.get(requestId), owner)) return false;
  // Notify EVERY waiter for this requestId (authoritative tool waiter + UI approval_done observers).
  for (const waiter of [...set]) {
    waiter.resolve(decision);
  }
  return true;
}


type ApprovalListener = (card: ToolApprovalCard) => void;

function clearQueuedApproval(requestId: string) {
  const { queueTimers, approvalQueues } = store();
  clearTimeout(queueTimers.get(requestId));
  queueTimers.delete(requestId);
  for (const [threadId, queue] of approvalQueues) {
    const next = queue.filter((card) => card.requestId !== requestId);
    if (next.length) approvalQueues.set(threadId, next);
    else approvalQueues.delete(threadId);
  }
}

/** Publish a tool approval card for a running turn (Pi / non-elicitation harnesses). */
export function publishToolApproval(
  threadId: string,
  card: ToolApprovalCard,
  options: { ttlMs?: number; owner?: ApprovalOwner } = {}
): void {
  const runtime = store();
  if (options.owner) {
    runtime.approvalOwners.set(card.requestId, options.owner);
  }
  const listeners = runtime.approvalListeners.get(threadId);
  if (listeners && listeners.size > 0) {
    for (const listener of listeners) listener(card);
    return;
  }
  clearQueuedApproval(card.requestId);
  const queue = runtime.approvalQueues.get(threadId) ?? [];
  queue.push(card);
  const ttlMs = options.ttlMs ?? APPROVAL_TTL_MS;
  const timer = setTimeout(() => {
    answerAgentApproval(card.requestId, "decline");
    clearQueuedApproval(card.requestId);
  }, ttlMs);
  timer.unref?.();
  runtime.queueTimers.set(card.requestId, timer);
  runtime.approvalQueues.set(threadId, queue);
}

/** Subscribe to tool approval cards for this thread. Returns an unsubscribe function. */
export function subscribeToolApprovals(
  threadId: string,
  listener: ApprovalListener
): () => void {
  const { approvalQueues, approvalListeners } = store();
  const queued = approvalQueues.get(threadId) ?? [];
  approvalQueues.delete(threadId);
  for (const card of queued) {
    clearQueuedApproval(card.requestId);
    listener(card);
  }
  let set = approvalListeners.get(threadId);
  if (!set) {
    set = new Set();
    approvalListeners.set(threadId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) approvalListeners.delete(threadId);
  };
}

/**
 * #79: cards queued for a background run (no browser stream attached). The task panel
 * reads these for a delegated run and answers through `answerAgentApproval`.
 */
export function pendingApprovalsForThread(threadId: string): ToolApprovalCard[] {
  return [...(store().approvalQueues.get(threadId) ?? [])];
}
