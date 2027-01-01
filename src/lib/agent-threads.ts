import crypto from "node:crypto";
import { getTableColumns, sql, and, asc, desc, eq, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import { getDb } from "@/db/client";
import { splitAttachments } from "./agent-attachments.shared";
import { estimateTextTokens } from "./agent-context.shared";
import { extractStepPreview } from "./agent-step-format";
import { agentHarnessSessions, agentMessages, agentSteps, agentThreadFlags, agentThreads, projects, users } from "@/db/schema";
import { claimIssue, findVisibleIssueRow, getProject, listIssues, TacosError, type Status } from "./issues";

// Agent conversations are TaCos records, not browser state: a thread is bound to a
// project, carries its history and trajectory, and can be reopened from the Agent tab.
// Private threads stay with their author; shared ones are readable by every member.

export type AgentVisibility = "private" | "shared";
// ask: every write waits for a card; auto: only risky ones ask; full: nothing asks.
export type AgentApproval = "ask" | "auto" | "full";

export type AgentThread = {
  id: string;
  workspaceId: string;
  projectId: string;
  projectName: string;
  projectKey: string;
  projectColor: string;
  projectIcon: string | null;
  title: string;
  engine: string;
  model: string;
  effort: string;
  approval: AgentApproval;
  visibility: AgentVisibility;
  createdBy: string;
  createdByName: string;
  mine: boolean;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  // #79: total characters in the thread, for the context meter. Not a limit.
  contextChars: number;
  /** Approximate tokens in the stored compacted summary of earlier turns (0 when uncompacted). */
  contextSummaryTokens?: number;
  // Per viewer: a shared thread can be pinned by one member and not by another.
  pinnedAt: string | null;
  unread: boolean;
  // team-2.3: who is running an Agent turn on this shared chat, if anyone.
  turnUserId: string | null;
  turnUserName: string | null;
  /** design-final p04/05: no memory in or out. */
  temporary: boolean;
  /** The agent the chat is with: the person's own agent for a chat they start on My agent. */
  agentId: string | null;
  /** chat | peer_agent */
  threadKind: "chat" | "peer_agent";
  /** For peer_agent threads: the other human participant. */
  peerUserId: string | null;
  /** Display name of the other human participant in peer_agent threads. */
  peerName: string | null;
  /** Consecutive auto replies between peer agents without human intervention. */
  peerAutoRounds: number;
  /** Plain-text snippet of the most recent non-empty message for sidebar preview rows. */
  lastPreview?: string;
};

export type AgentStepRecord = {
  id: string;
  kind: "command" | "file" | "tool" | "info" | "thinking";
  title: string;
  target?: string;
  detail: string | null;
  detailAvailable?:boolean;
  status: "running" | "done" | "error" | "denied";
  contentOffset?: number | null;
  createdAt: string;
};

/**
 * The divider a conversation shows when a turn runs on another harness than the last reply:
 * who answers, which account it spends, and how much of the conversation it was sent.
 */
export type HarnessNote = {
  engine: string;
  label: string;
  /** api: the member's own API; sign-in: the harness's own login; own: the harness's own setup. */
  account: "api" | "sign-in" | "own";
  /** Earlier messages sent with this turn. */
  sent: number;
  /** The harness continued its own earlier session; sent counts what it missed. */
  resumed: boolean;
  /** A summary of older messages went along too. */
  summary: boolean;
};

export type AgentMessageRecord = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  // H-COLLAB-09: the author of a user message in a shared chat.
  authorId: string | null;
  authorName: string | null;
  // True when the viewer wrote this user message.
  fromViewer: boolean;
  /** The harness that wrote an assistant reply; null for user messages and older replies. */
  engine: string | null;
  harnessNote: HarnessNote | null;
  steps: AgentStepRecord[];
};

export type AgentThreadDetail = AgentThread & { messages: AgentMessageRecord[];historyCursor?:{createdAt:string;id:string}|null };

const MAX_TITLE = 80;
const STALE_SHARED_TURN_MS = 35 * 60_000;


function asVisibility(value: unknown): AgentVisibility {
  return value === "shared" ? "shared" : "private";
}

function asApproval(value: unknown): AgentApproval {
  return value === "auto" || value === "full" ? value : "ask";
}

function asStepKind(value: string): AgentStepRecord["kind"] {
  return value === "command" || value === "file" || value === "tool" || value === "thinking" ? value : "info";
}

function asStepStatus(value: string): AgentStepRecord["status"] {
  return value === "done" || value === "error" || value === "denied" ? value : "running";
}

function titleFrom(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_TITLE ? `${flat.slice(0, MAX_TITLE - 1)}…` : flat;
}

function previewFromMessage(content: string): string {
  const { text, files } = splitAttachments(content);
  const plain = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_~>#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (plain) return plain.length > 96 ? `${plain.slice(0, 95)}…` : plain;
  if (files.length > 0) return files.map((file) => file.name).join(", ").slice(0, 96);
  return "";
}

function asThreadKind(value: unknown): AgentThread["threadKind"] {
  if (value === "peer_agent") return value;
  return "chat";
}

function visibleTo(userId: string) {
  return or(
    eq(agentThreads.visibility, "shared"),
    eq(agentThreads.createdBy, userId),
    and(eq(agentThreads.threadKind, "peer_agent"), eq(agentThreads.peerUserId, userId))
  );
}

// A session is the agent_threads row and its messages. The id is the session identity.
// engine / model / effort / approval are last-used turn prefs for the composer restore.
// A change to those prefs keeps the same session. New chat calls this and gets a new id.
export async function startAgentThread(input: {
  workspaceId: string;
  projectId: string;
  visibility: AgentVisibility;
  engine: string;
  // Empty means "use whatever the CLI is configured with" — the honest default when the
  // browser never picked a model.
  model?: string;
  effort?: string;
  approval?: AgentApproval;
  userId: string;
  /** design-final p04/05. */
  temporary?: boolean;
  agentId?: string | null;
}): Promise<AgentThread> {
  const db = getDb();
  // An empty project id means "no project": a plain conversation over the whole workspace.
  const projectId = input.projectId.trim();
  if (projectId) {
    const project = await getProject(input.workspaceId, projectId, input.userId);
    if (!project) throw new TacosError("Project not found", 404);
  }
  if (input.agentId) {
    const agent = db.$client.prepare(
      `SELECT personal, created_by AS createdBy FROM workspace_agents WHERE id = ? AND workspace_id = ?`
    ).get(input.agentId, input.workspaceId) as { personal: number; createdBy: string } | undefined;
    if (!agent || (agent.personal && agent.createdBy !== input.userId)) {
      throw new TacosError("Agent not found", 404);
    }
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.insert(agentThreads).values({
    id,
    workspaceId: input.workspaceId,
    projectId,
    title: "",
    engine: input.engine || "codex",
    model: (input.model ?? "").trim(),
    effort: (input.effort ?? "").trim(),
    approval: asApproval(input.approval),
    visibility: asVisibility(input.visibility),
    temporary: input.temporary ? 1 : 0,
    agentId: input.agentId ?? null,
    createdBy: input.userId,
    createdAt: now,
    updatedAt: now,
  });
  const thread = await getAgentThread(input.workspaceId, input.userId, id);
  if (!thread) throw new TacosError("Could not open the conversation", 500);
  return thread;
}

export async function hasAgentThreads(workspaceId: string, userId: string): Promise<boolean> {
  const row = await getDb()
    .select({ id: agentThreads.id })
    .from(agentThreads)
    .where(and(eq(agentThreads.workspaceId, workspaceId), visibleTo(userId)))
    .limit(1)
    .get();
  return Boolean(row);
}

export async function listAgentThreads(
  workspaceId: string,
  userId: string,
  projectId?: string,
  page?:{query:string;offset:number}
): Promise<AgentThread[]> {
  const db = getDb();
  // design-final p04/01: the My agent page lists the person's own chats with their own agent,
  // plus their participant-only peer-agent threads; shared agents' runs live on their pages.
  const conditions = [
    eq(agentThreads.workspaceId, workspaceId),
    eq(agentThreads.temporary, 0),
    or(
      and(
        eq(agentThreads.createdBy, userId),
        sql`(${agentThreads.agentId} IS NULL OR ${agentThreads.agentId} IN (SELECT id FROM workspace_agents WHERE personal = 1 AND created_by = ${userId}))`
      ),
      and(
        eq(agentThreads.threadKind, "peer_agent"),
        or(eq(agentThreads.createdBy, userId), eq(agentThreads.peerUserId, userId))
      )
    ),
  ];
  if (projectId) conditions.push(eq(agentThreads.projectId, projectId));
  if(page?.query.trim())conditions.push(sql`(instr(lower(${agentThreads.title}),lower(${page.query.trim()})) > 0 OR EXISTS (SELECT 1 FROM agent_messages m WHERE m.thread_id=${agentThreads.id} AND instr(lower(m.content),lower(${page.query.trim()}))>0))`);
  const recent = db.select({id:agentThreads.id}).from(agentThreads).where(and(...conditions)).orderBy(desc(agentThreads.updatedAt)).limit(100);
  const rows = await db
    .select({
      thread: agentThreads,
      projectName: projects.name,
      projectKey: projects.key,
      projectColor: projects.color,
      projectIcon: projects.icon,
      authorName: users.displayName,
      pinnedAt: agentThreadFlags.pinnedAt,
      unread: agentThreadFlags.unread,
    })
    .from(agentThreads)
    .leftJoin(projects, eq(projects.id, agentThreads.projectId))
    .innerJoin(users, eq(users.id, agentThreads.createdBy))
    .leftJoin(
      agentThreadFlags,
      and(eq(agentThreadFlags.threadId, agentThreads.id), eq(agentThreadFlags.userId, userId))
    )
    .where(and(...conditions, page?undefined:or(inArray(agentThreads.id, recent), isNotNull(agentThreadFlags.pinnedAt))))
    .orderBy(desc(agentThreads.updatedAt),desc(agentThreads.id)).limit(page?41:-1).offset(page?.offset??0);
  if (rows.length === 0) return [];
  const turnIds = [
    ...new Set(rows.map((row) => row.thread.turnUserId).filter((id): id is string => Boolean(id))),
  ];
  const turnNames = new Map<string, string>();
  if (turnIds.length) {
    for (const u of await db
      .select({ id: users.id, name: users.displayName })
      .from(users)
      .where(inArray(users.id, turnIds))) {
      turnNames.set(u.id, u.name);
    }
  }
  const peerIds = [
    ...new Set(
      rows
        .filter((row) => row.thread.threadKind === "peer_agent")
        .map((row) => (row.thread.createdBy === userId ? row.thread.peerUserId : row.thread.createdBy))
        .filter((id): id is string => Boolean(id))
    ),
  ];
  const peerNames = new Map<string, string>();
  if (peerIds.length) {
    for (const u of await db
      .select({ id: users.id, name: users.displayName })
      .from(users)
      .where(inArray(users.id, peerIds))) {
      peerNames.set(u.id, u.name);
    }
  }
  const counts = await db
    .select({
      threadId: agentMessages.threadId,
      count: sql<number>`count(*)`,
      chars: sql<number>`coalesce(sum(length(${agentMessages.content})),0)`,
    })
    .from(agentMessages)
    .where(
      inArray(
        agentMessages.threadId,
        rows.map((row) => row.thread.id)
      )
    ).groupBy(agentMessages.threadId);
  const countByThread = new Map<string, number>();
  const charsByThread = new Map<string, number>();
  for (const row of counts) {
    countByThread.set(row.threadId, Number(row.count));
    charsByThread.set(row.threadId, Number(row.chars));
  }
  const threadIds = rows.map((row) => row.thread.id);
  const previewByThread = new Map<string, string>();
  if (threadIds.length > 0) {
    const marks = threadIds.map(() => "?").join(",");
    const latestRows = db.$client
      .prepare(
        `SELECT thread_id AS threadId, substr(content, 1, 320) AS content
         FROM (
           SELECT thread_id, content,
                  ROW_NUMBER() OVER (PARTITION BY thread_id ORDER BY created_at DESC, id DESC) AS rn
           FROM agent_messages
           WHERE thread_id IN (${marks}) AND length(trim(content)) > 0
         )
         WHERE rn = 1`
      )
      .all(...threadIds) as { threadId: string; content: string }[];
    for (const item of latestRows) {
      previewByThread.set(item.threadId, previewFromMessage(item.content));
    }
  }
  return rows.map(({ thread, ...rest }) => {
    const otherPeerId =
      thread.threadKind === "peer_agent"
        ? thread.createdBy === userId
          ? thread.peerUserId
          : thread.createdBy
        : null;
    return threadRow(
      thread,
      {
        ...rest,
        turnUserId: thread.turnUserId ?? null,
        turnUserName: thread.turnUserId ? (turnNames.get(thread.turnUserId) ?? null) : null,
        peerName: otherPeerId ? (peerNames.get(otherPeerId) ?? null) : null,
        contextChars: charsByThread.get(thread.id) ?? 0,
        lastPreview: previewByThread.get(thread.id) ?? "",
      },
      userId,
      countByThread.get(thread.id) ?? 0
    );
  });
}

function threadOnly(detail: AgentThreadDetail): AgentThread {
  const copy = { ...detail };
  delete (copy as Partial<AgentThreadDetail>).messages;
  return copy;
}

function threadRow(
  thread: typeof agentThreads.$inferSelect,
  meta: {
    projectName: string | null;
    projectKey: string | null;
    projectColor: string | null;
    projectIcon: string | null;
    authorName: string;
    pinnedAt: string | null;
    unread: number | null;
    turnUserId: string | null;
    turnUserName: string | null;
    peerName?: string | null;
    contextChars: number;
    lastPreview?: string;
  },
  userId: string,
  messageCount: number
): AgentThread {
  return {
    id: thread.id,
    workspaceId: thread.workspaceId,
    projectId: thread.projectId,
    projectName: meta.projectName ?? "",
    projectKey: meta.projectKey ?? "",
    projectColor: meta.projectColor ?? "",
    projectIcon: meta.projectIcon ?? null,
    title: thread.title,
    engine: thread.engine,
    model: thread.model,
    effort: thread.effort,
    approval: asApproval(thread.approval),
    visibility: asVisibility(thread.visibility),
    createdBy: thread.createdBy,
    createdByName: meta.authorName,
    mine: thread.createdBy === userId,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    messageCount,
    contextChars: meta.contextChars,
    contextSummaryTokens: estimateTextTokens(thread.contextSummary?.trim() ?? ""),
    pinnedAt: meta.pinnedAt ?? null,
    unread: Boolean(meta.unread),
    turnUserId: meta.turnUserId ?? null,
    turnUserName: meta.turnUserName ?? null,
    temporary: Boolean(thread.temporary),
    agentId: thread.agentId ?? null,
    threadKind: asThreadKind(thread.threadKind),
    peerUserId: thread.peerUserId ?? null,
    peerName: meta.peerName ?? null,
    peerAutoRounds: Number(thread.peerAutoRounds ?? 0),
    lastPreview: meta.lastPreview ?? "",
  };
}

// The viewer must still be able to read the thread; a private thread belongs to its author.
async function requireThreadRow(
  workspaceId: string,
  userId: string,
  threadId: string,
  history: "none" | "all" | number = "none",
  before?: {createdAt:string;id:string},
  includeEmpty=false,
  stepMode:"full"|"summary"|"none"="full"
): Promise<{ thread: AgentThread; messages: AgentMessageRecord[] }> {
  const db = getDb();
  const [row] = await db
    .select({
      thread: agentThreads,
      projectName: projects.name,
      projectKey: projects.key,
      projectColor: projects.color,
      projectIcon: projects.icon,
      authorName: users.displayName,
      pinnedAt: agentThreadFlags.pinnedAt,
      unread: agentThreadFlags.unread,
      turnUserId: agentThreads.turnUserId,
    })
    .from(agentThreads)
    .leftJoin(projects, and(eq(projects.id, agentThreads.projectId), eq(projects.workspaceId, workspaceId)))
    .innerJoin(users, eq(users.id, agentThreads.createdBy))
    .leftJoin(
      agentThreadFlags,
      and(eq(agentThreadFlags.threadId, agentThreads.id), eq(agentThreadFlags.userId, userId))
    )
    .where(
      and(
        eq(agentThreads.id, threadId),
        eq(agentThreads.workspaceId, workspaceId),
        visibleTo(userId)
      )
    )
    .limit(1);
  if (!row) throw new TacosError("Conversation not found", 404);
  let projectVisible = true;
  if (row.thread.projectId) {
    const project = await getProject(workspaceId, row.thread.projectId, userId);
    if (!project) {
      if (row.thread.createdBy !== userId) throw new TacosError("Conversation not found", 404);
      projectVisible = false;
    }
  }
  let turnUserName: string | null = null;
  if (row.turnUserId) {
    const [turnUser] = await db
      .select({ name: users.displayName })
      .from(users)
      .where(eq(users.id, row.turnUserId))
      .limit(1);
    turnUserName = turnUser?.name ?? null;
  }
  let peerName: string | null = null;
  if (row.thread.threadKind === "peer_agent") {
    const otherId = row.thread.createdBy === userId ? row.thread.peerUserId : row.thread.createdBy;
    if (otherId) {
      const [otherUser] = await db
        .select({ name: users.displayName })
        .from(users)
        .where(eq(users.id, otherId))
        .limit(1);
      peerName = otherUser?.name ?? null;
    }
  }

  const [total]=await db
    .select({
      count: sql<number>`count(*)`,
      chars: sql<number>`coalesce(sum(length(${agentMessages.content})),0)`,
    })
    .from(agentMessages)
    .where(eq(agentMessages.threadId,threadId));
  const messages = history === "none" ? [] : await db.select().from(agentMessages)
    .where(and(eq(agentMessages.threadId,threadId), typeof history === "number" && !includeEmpty ? sql`length(trim(${agentMessages.content}, char(9)||char(10)||char(11)||char(12)||char(13)||char(32)||char(160)||char(5760)||char(8192)||char(8193)||char(8194)||char(8195)||char(8196)||char(8197)||char(8198)||char(8199)||char(8200)||char(8201)||char(8202)||char(8232)||char(8233)||char(8239)||char(8287)||char(12288)||char(65279)))>0` : undefined,
      before?or(lt(agentMessages.createdAt,before.createdAt),and(eq(agentMessages.createdAt,before.createdAt),lt(agentMessages.id,before.id))):undefined))
    .orderBy(history === "all"?asc(agentMessages.createdAt):desc(agentMessages.createdAt),history === "all"?asc(agentMessages.id):desc(agentMessages.id))
    .limit(typeof history === "number"?history:-1);
  if(typeof history === "number")messages.reverse();
  const steps = [];
  if(history!=="none"&&stepMode!=="none")for(let at=0;at<messages.length;at+=500)steps.push(...await db.select({
    ...getTableColumns(agentSteps),
    detail: stepMode === "summary" ? sql<string|null>`NULL` : agentSteps.detail,
    detailPreview: stepMode === "summary" ? sql<string|null>`substr(${agentSteps.detail}, 1, 512)` : agentSteps.detail,
    detailAvailable: sql<number>`length(${agentSteps.detail})>0`,
  }).from(agentSteps)
    .where(inArray(agentSteps.messageId,messages.slice(at,at+500).map(message=>message.id)))
    .orderBy(asc(agentSteps.createdAt),sql`rowid ASC`));
  const stepsByMessage = new Map<string, AgentStepRecord[]>();
  for (const step of steps) {
    const kind = asStepKind(step.kind);
    const preview = extractStepPreview(kind, step.title, step.detailPreview);
    const list = stepsByMessage.get(step.messageId) ?? [];
    list.push({
      id: step.id,
      kind,
      title: preview.title,
      target: preview.target,
      detail: step.detail ?? null,
      detailAvailable:Boolean(step.detailAvailable),
      status: asStepStatus(step.status),
      contentOffset: typeof step.contentOffset === "number" ? step.contentOffset : null,
      createdAt: step.createdAt,
    });
    stepsByMessage.set(step.messageId, list);
  }
  const authorIds = [...new Set(messages.map((m) => m.authorId).filter((v): v is string => Boolean(v)))];
  const authors = new Map<string, string>();
  if (authorIds.length) {
    for (const u of await db
      .select({ id: users.id, name: users.displayName })
      .from(users)
      .where(inArray(users.id, authorIds))) {
      authors.set(u.id, u.name);
    }
  }
  return {
    thread: threadRow(
      projectVisible ? row.thread : { ...row.thread, projectId: "" },
      {
        projectName: projectVisible ? row.projectName : null,
        projectKey: projectVisible ? row.projectKey : null,
        projectColor: projectVisible ? row.projectColor : null,
        projectIcon: projectVisible ? row.projectIcon : null,
        authorName: row.authorName,
        pinnedAt: row.pinnedAt,
        unread: row.unread,
        turnUserId: row.turnUserId ?? null,
        turnUserName,
        peerName,
        contextChars: Number(total.chars),
      },
      userId,
      Number(total.count)
    ),
    messages: messages.map((message) => ({
      id: message.id,
      role: message.role === "assistant" ? "assistant" : "user",
      content: message.content,
      createdAt: message.createdAt,
      authorId: message.authorId ?? null,
      authorName: message.authorId ? (authors.get(message.authorId) ?? null) : null,
      fromViewer: (message.authorId ?? row.thread.createdBy) === userId,
      engine: message.engine ?? null,
      harnessNote: parseHarnessNote(message.harnessNote),
      steps: stepsByMessage.get(message.id) ?? [],
    })),
  };
}

export async function getAgentThread(
  workspaceId: string,
  userId: string,
  threadId: string
): Promise<AgentThreadDetail> {
  const { thread, messages } = await requireThreadRow(workspaceId, userId, threadId, "all");
  return { ...thread, messages };
}

/** Cheap per-thread polling token: appends, lock acquisition and settlement bump updatedAt. */
export async function getAgentThreadRevision(workspaceId: string, userId: string, threadId: string): Promise<string> {
  const row = getDb().select({
    updatedAt: agentThreads.updatedAt,
    turnUserId: agentThreads.turnUserId,
    createdBy: agentThreads.createdBy,
    projectId: agentThreads.projectId,
  }).from(agentThreads).where(and(
    eq(agentThreads.id, threadId), eq(agentThreads.workspaceId, workspaceId), visibleTo(userId)
  )).get();
  if (!row) throw new TacosError("Conversation not found", 404);
  if (row.createdBy !== userId && row.projectId) {
    const project = await getProject(workspaceId, row.projectId, userId);
    if (!project) throw new TacosError("Conversation not found", 404);
  }
  return JSON.stringify([row.updatedAt, row.turnUserId]);
}

export async function getAgentThreadPage(workspaceId:string,userId:string,threadId:string,before?:{createdAt:string;id:string}):Promise<AgentThreadDetail>{
 const {thread,messages}=await requireThreadRow(workspaceId,userId,threadId,41,before,true,"summary");
 const hasMore=messages.length>40;if(hasMore)messages.shift();const first=messages[0];
 return {...thread,messages,historyCursor:hasMore&&first?{createdAt:first.createdAt,id:first.id}:null};
}
export async function getAgentStepDetail(workspaceId:string,userId:string,threadId:string,stepId:string):Promise<string|null>{
 await requireThreadRow(workspaceId,userId,threadId);
 const row=await getDb().select({detail:agentSteps.detail}).from(agentSteps).where(and(eq(agentSteps.threadId,threadId),eq(agentSteps.id,stepId))).get();
 if(!row)throw new TacosError("Step not found",404);return row.detail;
}

export async function renameAgentThread(
  workspaceId: string,
  userId: string,
  threadId: string,
  title: string
): Promise<AgentThread> {
  const { thread } = await requireThreadRow(workspaceId, userId, threadId);
  if (!thread.mine) throw new TacosError("Only the author can rename this conversation", 403);
  const next = title.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
  if (!next) throw new TacosError("Title cannot be empty");
  await getDb()
    .update(agentThreads)
    .set({ title: next, updatedAt: new Date().toISOString() })
    .where(eq(agentThreads.id, threadId));
  return (await requireThreadRow(workspaceId,userId,threadId)).thread;
}

export async function setAgentThreadVisibility(
  workspaceId: string,
  userId: string,
  threadId: string,
  visibility: AgentVisibility
): Promise<AgentThread> {
  const { thread } = await requireThreadRow(workspaceId, userId, threadId);
  if (!thread.mine) throw new TacosError("Only the author can share this conversation", 403);
  if (thread.threadKind === "peer_agent") {
    throw new TacosError("Peer-agent conversations stay private between the two participants", 400);
  }
  await getDb()
    .update(agentThreads)
    .set({ visibility: asVisibility(visibility), updatedAt: new Date().toISOString() })
    .where(eq(agentThreads.id, threadId));
  return (await requireThreadRow(workspaceId,userId,threadId)).thread;
}


const MAX_MODEL = 200;

// Last-used model/effort for reopen UI. Does not create a session and does not lock the thread.
export async function setAgentThreadModel(
  workspaceId: string,
  userId: string,
  threadId: string,
  model: string,
  effort: string
): Promise<AgentThread> {
  const { thread } = await requireThreadRow(workspaceId, userId, threadId);
  if (!thread.mine) throw new TacosError("Only the author can change this conversation", 403);
  await getDb()
    .update(agentThreads)
    .set({
      model: model.trim().slice(0, MAX_MODEL),
      effort: effort.trim().slice(0, MAX_MODEL),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(agentThreads.id, threadId));
  return (await requireThreadRow(workspaceId,userId,threadId)).thread;
}

export async function setAgentThreadApproval(
  workspaceId: string,
  userId: string,
  threadId: string,
  approval: AgentApproval
): Promise<AgentThread> {
  const { thread } = await requireThreadRow(workspaceId, userId, threadId);
  if (!thread.mine) throw new TacosError("Only the author can change this conversation", 403);
  await getDb()
    .update(agentThreads)
    .set({ approval: asApproval(approval), updatedAt: new Date().toISOString() })
    .where(eq(agentThreads.id, threadId));
  return (await requireThreadRow(workspaceId,userId,threadId)).thread;
}

// Rebinding a conversation is how the composer's project chip works: the next turn reads
// and writes whatever project the chip shows, so the old project is never touched again.
export async function setAgentThreadProject(
  workspaceId: string,
  userId: string,
  threadId: string,
  projectId: string
): Promise<AgentThread> {
  const { thread } = await requireThreadRow(workspaceId, userId, threadId);
  if (!thread.mine) throw new TacosError("Only the author can change this conversation", 403);
  const next = projectId.trim();
  if (next) {
    const project = await getProject(workspaceId, next, userId);
    if (!project) throw new TacosError("Project not found", 404);
  }
  await getDb()
    .update(agentThreads)
    .set({
      projectId: next,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(agentThreads.id, threadId));
  // Cwd includes projectId, so rebinding project invalidates cwd-scoped native sessions.
  if (next !== thread.projectId) {
    await getDb().delete(agentHarnessSessions).where(eq(agentHarnessSessions.threadId, threadId));
  }
  return (await requireThreadRow(workspaceId,userId,threadId)).thread;
}

// Pinning is a viewer preference, so anyone who can read the thread may set it — including
// on someone else's shared conversation.
export async function setAgentThreadPinned(
  workspaceId: string,
  userId: string,
  threadId: string,
  pinned: boolean
): Promise<AgentThread> {
  await requireThreadRow(workspaceId, userId, threadId);
  await getDb()
    .insert(agentThreadFlags)
    .values({ threadId, userId, pinnedAt: pinned ? new Date().toISOString() : null, unread: 0 })
    .onConflictDoUpdate({
      target: [agentThreadFlags.threadId, agentThreadFlags.userId],
      set: { pinnedAt: pinned ? new Date().toISOString() : null },
    });
  return (await requireThreadRow(workspaceId,userId,threadId)).thread;
}

export async function setAgentThreadUnread(
  workspaceId: string,
  userId: string,
  threadId: string,
  unread: boolean
): Promise<AgentThread> {
  await requireThreadRow(workspaceId, userId, threadId);
  const flag = unread ? 1 : 0;
  await getDb()
    .insert(agentThreadFlags)
    .values({ threadId, userId, pinnedAt: null, unread: flag })
    .onConflictDoUpdate({
      target: [agentThreadFlags.threadId, agentThreadFlags.userId],
      set: { unread: flag },
    });
  return (await requireThreadRow(workspaceId,userId,threadId)).thread;
}

export async function canSeeThread(workspaceId: string, userId: string, threadId: string): Promise<boolean> {
  return requireThreadRow(workspaceId, userId, threadId).then(
    () => true,
    () => false
  );
}

export async function deleteAgentThread(
  workspaceId: string,
  userId: string,
  threadId: string
): Promise<void> {
  const { thread } = await requireThreadRow(workspaceId, userId, threadId);
  if (!thread.mine) throw new TacosError("Only the author can delete this conversation", 403);
  const {auditAttachmentReferences,attachmentReferenceRevision}=await import("./attachment-references");const checked=(await auditAttachmentReferences(workspaceId)).revision;
  const {deleteThreadRecords,processFileCleanup}=await import("./permanent-cleanup");
  getDb().$client.transaction(()=>{if(attachmentReferenceRevision(workspaceId)!==checked)throw new TacosError("Content changed during the scan. Retry.",409);deleteThreadRecords([threadId]);}).immediate();
  await processFileCleanup();
}

// --- turn accounting -------------------------------------------------------

export type TurnThread = {
  id: string;
  workspaceId: string;
  projectId: string;
  projectName: string;
  projectKey: string;
  engine: string;
  model: string;
  effort: string;
  approval: AgentApproval;
  visibility: AgentVisibility;
  createdBy: string;
  focusIssueId: string | null;
  historyThrough: string | null;
  messages: { id: string; role: "user" | "assistant"; content: string }[];
};

// What /api/ai/chat needs to run a turn: the binding and the history as it was stored.
// The browser does not get to rewrite its own past.
export async function loadThreadForTurn(
  workspaceId: string,
  userId: string,
  threadId: string,
  historyLimit = 30
): Promise<TurnThread> {
  const { thread, messages } = await requireThreadRow(workspaceId, userId, threadId, Math.max(1,historyLimit),undefined,false,"none");
  // H-COLLAB-09: in a chat with more than one writer, the model sees who wrote each message.
  const multi = Boolean(await getDb().select({id:agentMessages.id}).from(agentMessages).where(and(eq(agentMessages.threadId,threadId),sql`${agentMessages.authorId} IS NOT NULL AND ${agentMessages.authorId} <> ${thread.createdBy}`)).limit(1).get());
  const filtered = messages.filter((message) => message.content.trim()).slice(-historyLimit);
  // Cross-harness & cold-resume handoff: attach a compact 1-line tool-action ledger to assistant
  // messages so the next harness knows which tools/files/commands already ran without bloating context.
  const assistantIds = filtered.filter((m) => m.role === "assistant").map((m) => m.id);
  const actionsByMessage = new Map<string, string>();
  if (assistantIds.length > 0) {
    const marks = assistantIds.map(() => "?").join(",");
    const stepRows = getDb().$client
      .prepare(
        `SELECT message_id AS messageId, kind, title, status
         FROM agent_steps
         WHERE message_id IN (${marks}) AND kind IN ('tool', 'command', 'file')
         ORDER BY created_at ASC`
      )
      .all(...assistantIds) as Array<{ messageId: string; kind: string; title: string; status: string }>;
    const grouped = new Map<string, Array<{ label: string; count: number }>>();
    for (const step of stepRows) {
      const cleanTitle = (step.title || step.kind).replace(/\s+/g, " ").trim().slice(0, 64);
      const label = step.status === "error" || step.status === "denied" ? `${cleanTitle} (${step.status})` : cleanTitle;
      const list = grouped.get(step.messageId) ?? [];
      const prev = list.at(-1);
      if (prev && prev.label === label) prev.count += 1;
      else if (list.length < 10) list.push({ label, count: 1 });
      grouped.set(step.messageId, list);
    }
    for (const [msgId, list] of grouped) {
      const summary = list.map((item) => (item.count > 1 ? `${item.label} ×${item.count}` : item.label)).join(", ");
      if (summary) actionsByMessage.set(msgId, summary);
    }
  }
  const history = filtered.map((message) => {
    let content =
      multi && message.role === "user" && message.authorName
        ? `${message.authorName}: ${message.content}`
        : message.content;
    if (message.role === "user") {
      const { files } = splitAttachments(message.content);
      if (files.length > 0) {
        content += `\n[Earlier turn attachments: ${files.map((f) => `${f.name} (id=${f.id})`).join(", ")}]`;
      }
    } else {
      const ledger = actionsByMessage.get(message.id);
      if (ledger) content += `\n[Actions taken: ${ledger}]`;
    }
    return { id: message.id, role: message.role, content };
  });
  return {
    id: thread.id,
    workspaceId: thread.workspaceId,
    projectId: thread.projectId,
    projectName: thread.projectName,
    projectKey: thread.projectKey,
    engine: thread.engine,
    model: thread.model,
    effort: thread.effort,
    // A collaborator does not get the owner's auto or full mode. Every write asks.
    approval: thread.createdBy === userId ? thread.approval : "ask",
    visibility: thread.visibility,
    createdBy: thread.createdBy,
    focusIssueId: await focusIssueOf(thread.id),
    historyThrough: messages.findLast((message) => message.content.trim())?.id ?? null,
    messages: history,
  };
}

// One writer per conversation, including private chats that resume a native harness session.
export async function claimChatTurn(threadId: string, userId: string): Promise<void> {
  const db = getDb();
  const now = new Date().toISOString();
  const staleBefore = new Date(Date.now() - STALE_SHARED_TURN_MS).toISOString();
  const heartbeatFreshAfter = new Date(Date.now() - 10 * 60_000).toISOString();

  // Never steal a thread lock if an associated agent_run is still actively sending heartbeats/events.
  const activeRun = db.$client
    .prepare(
      `SELECT id FROM agent_runs
       WHERE thread_id = ? AND status = 'running'
         AND coalesce(updated_at, created_at) >= ?
       LIMIT 1`
    )
    .get(threadId, heartbeatFreshAfter) as { id: string } | undefined;

  if (!activeRun) {
    await db
      .update(agentThreads)
      .set({ turnUserId: null, turnStartedAt: null })
      .where(
        and(eq(agentThreads.id, threadId), lt(agentThreads.turnStartedAt, staleBefore))
      );
  }

  const claimed = await db
    .update(agentThreads)
    .set({ turnUserId: userId, turnStartedAt: now, updatedAt: now })
    .where(
      and(
        eq(agentThreads.id, threadId),
        activeRun
          ? isNull(agentThreads.turnUserId)
          : or(isNull(agentThreads.turnUserId), lt(agentThreads.turnStartedAt, staleBefore))
      )
    );
  if (claimed.changes > 0) return;

  const [busy] = await db
    .select({ turnUserId: agentThreads.turnUserId })
    .from(agentThreads)
    .where(eq(agentThreads.id, threadId))
    .limit(1);
  let holder = "Someone else";
  if (busy?.turnUserId) {
    const [user] = await db
      .select({ name: users.displayName })
      .from(users)
      .where(eq(users.id, busy.turnUserId))
      .limit(1);
    if (user?.name) holder = user.name;
  }
  throw new TacosError(`${holder} is using this conversation`, 409, "Wait for their turn to finish, or open a copy.");
}

export async function releaseChatTurn(threadId: string, userId: string): Promise<void> {
  const now = new Date().toISOString();
  await getDb()
    .update(agentThreads)
    .set({ turnUserId: null, turnStartedAt: null, updatedAt: now })
    .where(and(eq(agentThreads.id, threadId), eq(agentThreads.turnUserId, userId)));
}

/** Every turn ended with the process, so no conversation may stay locked after a restart. */
export async function clearChatTurns(): Promise<void> {
  await getDb()
    .update(agentThreads)
    .set({ turnUserId: null, turnStartedAt: null })
    .where(isNotNull(agentThreads.turnUserId));
}

// Copy everything up to and including one message into a new private chat; the source stays as it was.
export async function forkAgentThreadFromMessage(
  workspaceId: string,
  userId: string,
  threadId: string,
  messageId: string
): Promise<AgentThread> {
  const { thread, messages } = await requireThreadRow(workspaceId, userId, threadId, "all");
  const isPeerParticipant = thread.threadKind === "peer_agent" && thread.peerUserId === userId;
  if (thread.visibility !== "shared" && thread.createdBy !== userId && !isPeerParticipant) {
    throw new TacosError("Only a shared chat can be forked here", 400);
  }
  const end = messages.findIndex((message) => message.id === messageId);
  if (end < 0) throw new TacosError("Message not found", 404);
  const slice = messages.slice(0, end + 1);

  const visibleProject = thread.projectId
    ? await getProject(workspaceId, thread.projectId, userId)
    : null;
  const fork = await startAgentThread({
    workspaceId,
    projectId: visibleProject ? visibleProject.id : "",
    visibility: "private",
    engine: thread.engine,
    model: thread.model,
    effort: thread.effort,
    approval: thread.approval,
    userId,
    agentId: thread.createdBy === userId ? thread.agentId : null,
  });

  for (const message of slice) {
    const newMessageId = await appendAgentMessage({
      threadId: fork.id,
      role: message.role,
      content: message.content,
      authorId: message.role === "user" ? (message.authorId ?? userId) : undefined,
    });
    for (const step of message.steps) {
      await appendAgentStep({
        threadId: fork.id,
        messageId: newMessageId,
        kind: step.kind,
        title: step.title,
        detail: step.detail,
        status: step.status,
        contentOffset: step.contentOffset ?? null,
      });
    }
  }

  const titleBase = thread.title.trim() || "Shared chat";
  await getDb()
    .update(agentThreads)
    .set({ title: `Fork · ${titleBase}`.slice(0, MAX_TITLE), updatedAt: new Date().toISOString() })
    .where(eq(agentThreads.id, fork.id));

  const opened = await getAgentThread(workspaceId, userId, fork.id);
  if (!opened) throw new TacosError("Could not open the conversation", 500);
  return threadOnly(opened);
}

function parseHarnessNote(raw: string | null | undefined): HarnessNote | null {
  if (!raw) return null;
  try {
    const note = JSON.parse(raw) as HarnessNote;
    return typeof note.engine === "string" && typeof note.sent === "number" ? note : null;
  } catch {
    return null;
  }
}

/** The harness that wrote the latest reply in a conversation, if any reply recorded one. */
export async function lastReplyEngine(threadId: string): Promise<string | null> {
  const [row] = await getDb()
    .select({ engine: agentMessages.engine })
    .from(agentMessages)
    .where(and(eq(agentMessages.threadId, threadId), eq(agentMessages.role, "assistant"), sql`${agentMessages.engine} IS NOT NULL`))
    .orderBy(desc(agentMessages.createdAt))
    .limit(1);
  return row?.engine ?? null;
}

/**
 * Before the next turn on `engine`: whether it will continue the harness's own session in this
 * conversation and how many messages that session missed, or start a new one (continuity.ts).
 */
export async function previewHarnessSwitch(workspaceId: string, userId: string, threadId: string, engine: string) {
  const { planResume } = await import("@/lib/harness/continuity");
  const thread = await loadThreadForTurn(workspaceId, userId, threadId);
  // On a server whose runner is away, the chat route answers with the built-in API agent.
  const answering = engine !== "api" && (await runnerAwayWithApi(userId)) ? "api" : engine;
  if (answering === "api") return { answering, resumed: false, missed: 0, messages: thread.messages.length };
  const plan = planResume({ state: await getHarnessSession(threadId, engine), scope: userId, history: thread.messages, context: "", message: "" });
  return { answering, resumed: Boolean(plan.nativeSessionId), missed: plan.missed, messages: thread.messages.length };
}

/** The same test the chat route makes: server mode, runner offline, and an API to fall back on. */
async function runnerAwayWithApi(userId: string): Promise<boolean> {
  const { isServerMode } = await import("@/lib/server-mode");
  if (!isServerMode()) return false;
  const { requireRunnerOnline } = await import("@/lib/runner/hub");
  try {
    await requireRunnerOnline(userId);
    return false;
  } catch {
    const { resolveAgentApiEndpoints } = await import("@/lib/agent-api-config");
    return (await resolveAgentApiEndpoints(userId)).length > 0;
  }
}

/** Puts the divider on the user message that starts a turn on another harness. */
export async function setHarnessNote(messageId: string, note: HarnessNote): Promise<void> {
  await getDb().update(agentMessages).set({ harnessNote: JSON.stringify(note) }).where(eq(agentMessages.id, messageId));
}

export async function appendAgentMessage(input: {
  threadId: string;
  role: "user" | "assistant";
  content: string;
  authorId?: string;
  /** The harness answering, on an assistant reply. */
  engine?: string;
}): Promise<string> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const db = getDb();
  const [last] = await db
    .select({ createdAt: agentMessages.createdAt })
    .from(agentMessages)
    .where(eq(agentMessages.threadId, input.threadId))
    .orderBy(desc(agentMessages.createdAt))
    .limit(1);
  let createdAt = now;
  if (last?.createdAt && last.createdAt >= now) {
    createdAt = new Date(Date.parse(last.createdAt) + 1).toISOString();
  }
  await db.insert(agentMessages).values({
    id,
    threadId: input.threadId,
    role: input.role,
    content: input.content,
    authorId: input.role === "user" ? (input.authorId ?? null) : null,
    engine: input.role === "assistant" ? (input.engine ?? null) : null,
    createdAt,
  });
  // The first question names the thread; later turns only bump ordering.
  const [thread] = await db
    .select({ title: agentThreads.title })
    .from(agentThreads)
    .where(eq(agentThreads.id, input.threadId))
    .limit(1);
  if (thread && !thread.title && input.role === "user") {
    await db
      .update(agentThreads)
      .set({ title: titleFrom(input.content), updatedAt: now })
      .where(eq(agentThreads.id, input.threadId));
  } else {
    await db
      .update(agentThreads)
      .set({ updatedAt: now })
      .where(eq(agentThreads.id, input.threadId));
  }
  return id;
}

export async function updateAgentMessage(messageId: string, content: string): Promise<void> {
  const db = getDb();
  const [row] = await db
    .select({ threadId: agentMessages.threadId })
    .from(agentMessages)
    .where(eq(agentMessages.id, messageId))
    .limit(1);
  await db.update(agentMessages).set({ content }).where(eq(agentMessages.id, messageId));
  if (row?.threadId) {
    await db
      .update(agentThreads)
      .set({ updatedAt: new Date().toISOString() })
      .where(eq(agentThreads.id, row.threadId));
  }
}

// A turn that produced no text at all (provider error, immediate cancel) leaves no reply
// behind; an empty assistant bubble would just confuse the history.
export async function removeAgentMessage(messageId: string): Promise<void> {
  const db = getDb();
  const [row] = await db
    .select({ threadId: agentMessages.threadId })
    .from(agentMessages)
    .where(eq(agentMessages.id, messageId))
    .limit(1);
  await db.delete(agentSteps).where(eq(agentSteps.messageId, messageId));
  await db.delete(agentMessages).where(eq(agentMessages.id, messageId));
  if (row?.threadId) {
    await db
      .update(agentThreads)
      .set({ updatedAt: new Date().toISOString() })
      .where(eq(agentThreads.id, row.threadId));
  }
}

const MAX_STEP_DETAIL_CHARS = 8_192;

function capStepDetail(detail: string | null | undefined): string | null | undefined {
  if (detail === undefined || detail === null) return detail;
  if (detail.length <= MAX_STEP_DETAIL_CHARS) return detail;
  return `${detail.slice(0, MAX_STEP_DETAIL_CHARS)}…[truncated ${detail.length - MAX_STEP_DETAIL_CHARS} chars]`;
}

export async function appendAgentStep(input: {
  threadId: string;
  messageId: string;
  kind: AgentStepRecord["kind"];
  title: string;
  detail?: string | null;
  status?: AgentStepRecord["status"];
  contentOffset?: number | null;
}): Promise<string> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const db = getDb();
  await db.insert(agentSteps).values({
    id,
    threadId: input.threadId,
    messageId: input.messageId,
    kind: input.kind,
    title: input.title,
    detail: capStepDetail(input.detail) ?? null,
    status: input.status ?? "running",
    contentOffset: typeof input.contentOffset === "number" && input.contentOffset >= 0 ? Math.trunc(input.contentOffset) : null,
    createdAt: now,
  });
  await db.update(agentThreads).set({ updatedAt: now }).where(eq(agentThreads.id, input.threadId));
  return id;
}

export async function finishAgentStep(
  stepId: string,
  status: AgentStepRecord["status"],
  detail?: string | null,
  title?: string
): Promise<void> {
  const db = getDb();
  const [row] = await db
    .select({ threadId: agentSteps.threadId })
    .from(agentSteps)
    .where(eq(agentSteps.id, stepId))
    .limit(1);
  await db
    .update(agentSteps)
    .set({
      status,
      ...(detail !== undefined ? { detail: capStepDetail(detail) ?? null } : {}),
      ...(title && title.trim() ? { title } : {}),
    })
    .where(eq(agentSteps.id, stepId));
  if (row?.threadId) {
    await db
      .update(agentThreads)
      .set({ updatedAt: new Date().toISOString() })
      .where(eq(agentThreads.id, row.threadId));
  }
}

// Server turn path: store the harness the composer sent for this turn as last-used.
// Clears stale model/effort from the previous harness when engine actually changes.
export async function setThreadEngine(threadId: string, engine: string, actorId?: string): Promise<void> {
  const next = engine.trim();
  if (!next) return;
  const row = getDb().$client
    .prepare("SELECT created_by AS createdBy, engine FROM agent_threads WHERE id = ?")
    .get(threadId) as { createdBy: string; engine: string } | undefined;
  if (!row) return;
  if (actorId && row.createdBy !== actorId) {
    throw new TacosError("Only the author can change this conversation", 403);
  }
  const pref = next === row.engine ? {} : { model: "", effort: "" };
  await getDb()
    .update(agentThreads)
    .set({ engine: next, ...pref, updatedAt: new Date().toISOString() })
    .where(eq(agentThreads.id, threadId));
}

// Composer path: author updates last-used harness without a new session.
export async function setAgentThreadEngine(
  workspaceId: string,
  userId: string,
  threadId: string,
  engine: string
): Promise<AgentThread> {
  const { thread } = await requireThreadRow(workspaceId, userId, threadId);
  if (!thread.mine) throw new TacosError("Only the author can change this conversation", 403);
  const next = engine.trim();
  if (!next) throw new TacosError("Pick a harness in the composer", 400);
  // Model ids belong to one harness, so a new harness starts on its own default.
  const pref = next === thread.engine ? {} : { model: "", effort: "" };
  await getDb()
    .update(agentThreads)
    .set({ engine: next, ...pref, updatedAt: new Date().toISOString() })
    .where(eq(agentThreads.id, threadId));
  return (await requireThreadRow(workspaceId,userId,threadId)).thread;
}

// H-COLLAB-07: a task and the chat that published it link to each other.
export type SourceThread = { id: string; title: string };

// The source chat of a task, or null when the viewer cannot read it (private, not theirs).
export async function getSourceThread(
  workspaceId: string,
  threadId: string,
  viewerId: string
): Promise<SourceThread | null> {
  const [row] = await getDb()
    .select({
      id: agentThreads.id,
      title: agentThreads.title,
      createdBy: agentThreads.createdBy,
      projectId: agentThreads.projectId,
    })
    .from(agentThreads)
    .where(and(eq(agentThreads.workspaceId, workspaceId), eq(agentThreads.id, threadId), visibleTo(viewerId)))
    .limit(1);
  if (!row) return null;
  if (row.createdBy !== viewerId && row.projectId) {
    const project = await getProject(workspaceId, row.projectId, viewerId);
    if (!project) return null;
  }
  return { id: row.id, title: row.title };
}

export type ThreadTask = { id: string; ref: string; title: string; status: Status };

// Tasks that a chat published. Task visibility rules apply to the viewer.
export async function listThreadTasks(
  workspaceId: string,
  threadId: string,
  viewerId: string
): Promise<ThreadTask[]> {
  const thread = await getDb()
    .select({
      focus: agentThreads.focusIssueId,
      createdBy: agentThreads.createdBy,
      projectId: agentThreads.projectId,
    })
    .from(agentThreads)
    .where(and(eq(agentThreads.id, threadId), eq(agentThreads.workspaceId, workspaceId), visibleTo(viewerId)))
    .get();
  if (!thread) throw new TacosError("Conversation not found", 404);
  if (thread.createdBy !== viewerId && thread.projectId) {
    const project = await getProject(workspaceId, thread.projectId, viewerId);
    if (!project) throw new TacosError("Conversation not found", 404);
  }
  const rows = await listIssues(workspaceId, { sourceThreadId: threadId, viewerId, status: "all", summary: true });
  const toTask = (row: (typeof rows)[number]) => ({ id: row.id, ref: row.identifier, title: row.title, status: row.status });
  const out = rows.map(toTask);
  // H-COLLAB-08: a chat opened for a task also shows that task, if it is still visible.
  if (thread.focus && !out.some((row) => row.id === thread.focus)) {
    const [focus] = await listIssues(workspaceId, { ids: [thread.focus], viewerId, status: "all", summary: true });
    if (focus) out.unshift(toTask(focus));
  }
  return out;
}

async function focusIssueOf(threadId: string): Promise<string | null> {
  const [row] = await getDb()
    .select({ focus: agentThreads.focusIssueId })
    .from(agentThreads)
    .where(eq(agentThreads.id, threadId))
    .limit(1);
  return row?.focus ?? null;
}

export function taskChatOpeningMessage(identifier: string): string {
  return `Work on task ${identifier}. Do what it asks, then say what you did and what is left.`;
}

export type TaskChatStart = {
  thread: AgentThread;
  /** First user turn for a task chat with no messages yet; null when it already has some. */
  openingMessage: string | null;
};

// H-COLLAB-08 / team-2.3: "Work on it in chat". Claims the task when nobody has it, then
// opens the user's chat for this task. A second click reopens the same chat without a new opening turn.
export async function startTaskChat(
  workspaceId: string,
  issueId: string,
  userId: string
): Promise<TaskChatStart> {
  const db = getDb();
  const task = await findVisibleIssueRow(workspaceId, issueId, userId);
  if (!task) throw new TacosError("Task not found", 404);
  if (task.reviewStatus !== "approved") throw new TacosError("This task is waiting for review", 409);
  if (task.claimedBy && task.claimedBy !== userId) {
    throw new TacosError("Someone else already claimed this task", 409);
  }
  if (!task.claimedBy) await claimIssue(workspaceId, task.id, userId);

  const [existing] = await db
    .select({ id: agentThreads.id })
    .from(agentThreads)
    .where(
      and(
        eq(agentThreads.workspaceId, workspaceId),
        eq(agentThreads.focusIssueId, task.id),
        eq(agentThreads.createdBy, userId)
      )
    )
    .orderBy(desc(agentThreads.updatedAt))
    .limit(1);
  if (existing) {
    const thread = await getAgentThread(workspaceId, userId, existing.id);
    if (thread) {
      return {
        thread,
        openingMessage: thread.messages.length === 0 ? taskChatOpeningMessage(task.identifier) : null,
      };
    }
  }

  const { ensurePersonalAgent } = await import("./workspace-agents");
  const personal = await ensurePersonalAgent(workspaceId, userId).catch(() => null);
  const engine = personal ? (personal.source === "api" ? "api" : personal.engine || "codex") : "codex";
  const thread = await startAgentThread({
    workspaceId,
    projectId: task.projectId,
    visibility: "private",
    engine,
    model: personal?.model ?? "",
    effort: personal?.effort ?? "",
    approval: asApproval(personal?.approval),
    userId,
  });
  await db
    .update(agentThreads)
    .set({
      focusIssueId: task.id,
      title: `${task.identifier} ${task.title}`.slice(0, 120),
      ...(personal?.id ? { agentId: personal.id } : {}),
    })
    .where(eq(agentThreads.id, thread.id));
  const opened = await getAgentThread(workspaceId, userId, thread.id);
  if (!opened) throw new TacosError("Could not open the conversation", 500);
  return { thread: opened, openingMessage: taskChatOpeningMessage(task.identifier) };
}

// #79: a harness's own session id for this thread. Each harness only resumes its own, and a
// missing row means "replay the history" (Pi always does that).
export type HarnessSessionState = { sessionId: string; throughId: string | null; contextDigest: string; scope: string };

export async function getHarnessSession(threadId: string, engine: string): Promise<HarnessSessionState | null> {
  const [row] = await getDb()
    .select({
      sessionId: agentHarnessSessions.sessionId,
      throughId: agentHarnessSessions.throughId,
      contextDigest: agentHarnessSessions.contextDigest,
      scope: agentHarnessSessions.scope,
    })
    .from(agentHarnessSessions)
    .where(and(eq(agentHarnessSessions.threadId, threadId), eq(agentHarnessSessions.engine, engine)))
    .limit(1);
  return row ?? null;
}

/** A new native session id: what it has seen is unknown until its turn completes. */
export async function saveHarnessSession(threadId: string, engine: string, sessionId: string): Promise<void> {
  const id = sessionId.trim();
  if (!id || id.length > 500) return;
  const now = new Date().toISOString();
  await getDb()
    .insert(agentHarnessSessions)
    .values({ threadId, engine, sessionId: id, updatedAt: now })
    .onConflictDoUpdate({
      target: [agentHarnessSessions.threadId, agentHarnessSessions.engine],
      set: {
        sessionId: id,
        throughId: sql`CASE WHEN ${agentHarnessSessions.sessionId} = ${id} THEN ${agentHarnessSessions.throughId} ELSE NULL END`,
        contextDigest: sql`CASE WHEN ${agentHarnessSessions.sessionId} = ${id} THEN ${agentHarnessSessions.contextDigest} ELSE '' END`,
        updatedAt: now,
      },
    });
}

/** After a completed turn: this session has seen everything through `throughId`. */
export async function markHarnessSessionThrough(
  threadId: string,
  engine: string,
  mark: { sessionId: string; throughId: string; contextDigest: string; scope: string }
): Promise<void> {
  await getDb()
    .update(agentHarnessSessions)
    .set({ throughId: mark.throughId, contextDigest: mark.contextDigest, scope: mark.scope, updatedAt: new Date().toISOString() })
    .where(and(eq(agentHarnessSessions.threadId, threadId), eq(agentHarnessSessions.engine, engine), eq(agentHarnessSessions.sessionId, mark.sessionId)));
}

export async function getContextState(
  threadId: string
): Promise<{ summary: string; through: string | null }> {
  const [row] = await getDb()
    .select({ summary: agentThreads.contextSummary, through: agentThreads.contextSummaryThrough })
    .from(agentThreads)
    .where(eq(agentThreads.id, threadId))
    .limit(1);
  return { summary: row?.summary ?? "", through: row?.through ?? null };
}

export async function saveContextSummary(
  threadId: string,
  summary: string,
  through: string
): Promise<void> {
  await getDb()
    .update(agentThreads)
    .set({ contextSummary: summary, contextSummaryThrough: through, updatedAt: new Date().toISOString() })
    .where(eq(agentThreads.id, threadId));
}

export async function searchAgentThreads(workspaceId:string,userId:string,query:string,offset=0){
 if(query.length>500||!Number.isSafeInteger(offset)||offset<0)throw new TacosError("Invalid search",400);
 const rows=await listAgentThreads(workspaceId,userId,undefined,{query,offset});const threads=rows.slice(0,40);
 // design-final p04/01: older rows carry their run state like the first page.
 const {myAgentRowStates}=await import("@/lib/org/my-agent");
 return {threads,nextOffset:rows.length>40?offset+40:null,rowStates:myAgentRowStates(threads.map(thread=>thread.id))};
}
