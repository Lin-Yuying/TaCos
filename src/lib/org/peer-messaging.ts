import crypto from "node:crypto";
import { getDb } from "@/db/client";
import { getProject, listMembers, memberSeesProject, notify } from "@/lib/issues";
import { ensurePersonalAgent } from "@/lib/workspace-agents";
import { TacosError } from "@/lib/tacos-error";

/**
 * First-principles peer-agent conversations (`thread_kind = 'peer_agent'`).
 * - Visible ONLY to the two human participants (`created_by` and `peer_user_id`), never a 3rd party.
 * - Strictly public-to-public (`公对公`): personal memories are physically omitted by `isOwnAgentThread`.
 * - Auto back-and-forth without a human reply caps at PEER_MAX_AUTO_ROUNDS (3) to prevent loops;
 *   when either human replies directly in the thread, `peer_auto_rounds` resets to 0.
 */
export const PEER_MAX_AUTO_ROUNDS = 3;

export type PeerThreadSummary = {
  threadId: string;
  title: string;
  projectId: string;
  peerUserId: string;
  peerName: string;
  peerUsername: string;
  peerAutoRounds: number;
  updatedAt: string;
  lastPreview: string;
};

const sqlite = () => getDb().$client;

function findPeerThreadRow(workspaceId: string, userA: string, userB: string, projectId: string): {
  id: string;
  peerAutoRounds: number;
  createdBy: string;
  peerUserId: string;
} | undefined {
  return sqlite()
    .prepare(
      `SELECT id, peer_auto_rounds AS peerAutoRounds, created_by AS createdBy, peer_user_id AS peerUserId
       FROM agent_threads
       WHERE workspace_id = ? AND thread_kind = 'peer_agent'
         AND ((created_by = ? AND peer_user_id = ?) OR (created_by = ? AND peer_user_id = ?))
         AND project_id = ?
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(workspaceId, userA, userB, userB, userA, projectId) as
    | { id: string; peerAutoRounds: number; createdBy: string; peerUserId: string }
    | undefined;
}

export async function resolvePeerMember(workspaceId: string, toMember: string, senderUserId: string) {
  const wanted = toMember.trim().replace(/^@/, "").toLowerCase();
  if (!wanted) throw new TacosError("Specify the teammate's username or name", 400);
  const members = await listMembers(workspaceId);
  const match =
    members.find((m) => m.id === toMember.trim() || m.username.toLowerCase() === wanted) ??
    members.find((m) => m.displayName.toLowerCase() === wanted);
  if (!match) throw new TacosError(`Member "${toMember}" not found in this workspace`, 404);
  if (match.id === senderUserId) throw new TacosError("You cannot send a peer-agent message to yourself", 400);
  return match;
}

export async function sendPeerAgentMessage(input: {
  workspaceId: string;
  fromUserId: string;
  toMember: string;
  body: string;
  projectId?: string;
  fromHuman?: boolean;
  wakeRecipient?: boolean;
}): Promise<{
  threadId: string;
  messageId: string;
  peerUserId: string;
  peerName: string;
  autoRounds: number;
  loopCapped: boolean;
  wokeRunId: string | null;
}> {
  const body = input.body.trim();
  if (!body) throw new TacosError("Message body is required", 400);
  if (body.length > 16_000) throw new TacosError("Message is too long (16,000 characters max)", 400);

  const peer = await resolvePeerMember(input.workspaceId, input.toMember, input.fromUserId);
  let projectId = (input.projectId ?? "").trim();
  if (projectId) {
    const project = await getProject(input.workspaceId, projectId, input.fromUserId);
    if (!project) throw new TacosError("Project not found", 404);
    if (!(await memberSeesProject(input.workspaceId, project.id, peer.id))) {
      throw new TacosError("That teammate does not have access to this project", 403);
    }
    projectId = project.id;
  }
  const sender = sqlite()
    .prepare("SELECT display_name AS displayName, username FROM users WHERE id = ?")
    .get(input.fromUserId) as { displayName: string; username: string } | undefined;
  const senderName = sender?.displayName?.trim() || sender?.username || "Member";

  const senderAgent = await ensurePersonalAgent(input.workspaceId, input.fromUserId);
  let row = findPeerThreadRow(input.workspaceId, input.fromUserId, peer.id, projectId);
  const now = new Date().toISOString();

  if (!row) {
    const id = crypto.randomUUID();
    const title = `${senderName} ↔ ${peer.displayName}`;
    sqlite()
      .prepare(
        `INSERT INTO agent_threads(id, workspace_id, project_id, title, engine, model, effort, approval, visibility, agent_id, temporary, thread_kind, peer_user_id, peer_auto_rounds, created_by, created_at, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, 'ask', 'private', ?, 0, 'peer_agent', ?, 0, ?, ?, ?)`
      )
      .run(
        id,
        input.workspaceId,
        projectId,
        title,
        senderAgent.engine || "codex",
        senderAgent.model || "",
        senderAgent.effort || "",
        senderAgent.id,
        peer.id,
        input.fromUserId,
        now,
        now
      );
    row = { id, peerAutoRounds: 0, createdBy: input.fromUserId, peerUserId: peer.id };
  }

  const nextAutoRounds = input.fromHuman ? 0 : row.peerAutoRounds + 1;
  const loopCapped = !input.fromHuman && nextAutoRounds > PEER_MAX_AUTO_ROUNDS;

  const messageId = crypto.randomUUID();
  const displayContent = input.fromHuman ? body : `【${senderName}的智能体】\n${body}`;
  sqlite()
    .prepare(
      `INSERT INTO agent_messages(id, thread_id, role, author_id, content, engine, created_at)
       VALUES(?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      messageId,
      row.id,
      input.fromHuman ? "user" : "assistant",
      input.fromUserId,
      displayContent,
      input.fromHuman ? null : senderAgent.engine || "codex",
      now
    );

  sqlite()
    .prepare("UPDATE agent_threads SET peer_auto_rounds = ?, updated_at = ? WHERE id = ?")
    .run(input.fromHuman ? 0 : Math.min(nextAutoRounds, PEER_MAX_AUTO_ROUNDS), now, row.id);

  // Mark unread for the recipient human so it surfaces immediately in their sidebar.
  sqlite()
    .prepare(
      `INSERT INTO agent_thread_flags(thread_id, user_id, pinned_at, unread) VALUES(?, ?, NULL, 1)
       ON CONFLICT(thread_id, user_id) DO UPDATE SET unread = 1`
    )
    .run(row.id, peer.id);

  // Notify recipient in Inbox; if auto rounds hit the cap, also alert sender to step in.
  await notify({
    workspaceId: input.workspaceId,
    userId: peer.id,
    issueId: "",
    type: "mentioned",
    body: loopCapped
      ? `${senderName}的智能体已连续沟通 ${PEER_MAX_AUTO_ROUNDS} 轮，等待你确认：${body.slice(0, 120)}`
      : input.fromHuman
        ? `${senderName}：${body.slice(0, 140)}`
        : `${senderName}的智能体发来消息：${body.slice(0, 140)}`,
    data: { actorName: input.fromHuman ? senderName : `${senderName}的智能体`, projectId: projectId || undefined, threadId: row.id } as never,
  }).catch(() => {});

  if (loopCapped) {
    await notify({
      workspaceId: input.workspaceId,
      userId: input.fromUserId,
      issueId: "",
      type: "mentioned",
      body: `与 ${peer.displayName} 的跨智能体会话已达 ${PEER_MAX_AUTO_ROUNDS} 轮自动往返，已暂停等待双方成员介入。`,
      data: { actorName: "My agent", projectId: projectId || undefined, threadId: row.id } as never,
    }).catch(() => {});
  }

  let wokeRunId: string | null = null;
  if (input.wakeRecipient !== false && !loopCapped) {
    const { wakePeerAgentReply } = await import("@/lib/org/proactive");
    wokeRunId = await wakePeerAgentReply({
      workspaceId: input.workspaceId,
      recipientUserId: peer.id,
      senderName,
      threadId: row.id,
      projectId,
      latestMessage: body,
    }).catch(() => null);
  }

  return {
    threadId: row.id,
    messageId,
    peerUserId: peer.id,
    peerName: peer.displayName,
    autoRounds: input.fromHuman ? 0 : Math.min(nextAutoRounds, PEER_MAX_AUTO_ROUNDS),
    loopCapped,
    wokeRunId,
  };
}

export function listPeerThreads(workspaceId: string, userId: string): PeerThreadSummary[] {
  const rows = sqlite()
    .prepare(
      `SELECT t.id, t.title, t.project_id AS projectId, t.created_by AS createdBy, t.peer_user_id AS peerUserId,
              t.peer_auto_rounds AS peerAutoRounds, t.updated_at AS updatedAt,
              u.display_name AS peerName, u.username AS peerUsername,
              (SELECT m.content FROM agent_messages m WHERE m.thread_id = t.id ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) AS lastContent
       FROM agent_threads t
       JOIN users u ON u.id = CASE WHEN t.created_by = ? THEN t.peer_user_id ELSE t.created_by END
       WHERE t.workspace_id = ? AND t.thread_kind = 'peer_agent'
         AND (t.created_by = ? OR t.peer_user_id = ?)
       ORDER BY t.updated_at DESC
       LIMIT 30`
    )
    .all(userId, workspaceId, userId, userId) as Array<{
    id: string;
    title: string;
    projectId: string;
    createdBy: string;
    peerUserId: string;
    peerAutoRounds: number;
    updatedAt: string;
    peerName: string;
    peerUsername: string;
    lastContent: string | null;
  }>;

  return rows.map((row) => ({
    threadId: row.id,
    title: row.title,
    projectId: row.projectId,
    peerUserId: row.createdBy === userId ? row.peerUserId : row.createdBy,
    peerName: row.peerName,
    peerUsername: row.peerUsername,
    peerAutoRounds: row.peerAutoRounds,
    updatedAt: row.updatedAt,
    lastPreview: (row.lastContent ?? "").replace(/\s+/g, " ").trim().slice(0, 120),
  }));
}

/** Called when either human owner posts directly into a peer_agent thread: resets loop cap & notifies peer. */
export async function recordPeerHumanIntervention(workspaceId: string, threadId: string, speakerUserId: string, body: string): Promise<void> {
  const row = sqlite()
    .prepare(
      `SELECT created_by AS createdBy, peer_user_id AS peerUserId, project_id AS projectId
       FROM agent_threads
       WHERE id = ? AND workspace_id = ? AND thread_kind = 'peer_agent'`
    )
    .get(threadId, workspaceId) as { createdBy: string; peerUserId: string | null; projectId: string } | undefined;
  if (!row || !row.peerUserId) return;
  const otherUserId = row.createdBy === speakerUserId ? row.peerUserId : row.createdBy;
  const now = new Date().toISOString();
  sqlite()
    .prepare("UPDATE agent_threads SET peer_auto_rounds = 0, updated_at = ? WHERE id = ?")
    .run(now, threadId);
  sqlite()
    .prepare(
      `INSERT INTO agent_thread_flags(thread_id, user_id, pinned_at, unread) VALUES(?, ?, NULL, 1)
       ON CONFLICT(thread_id, user_id) DO UPDATE SET unread = 1`
    )
    .run(threadId, otherUserId);
  const speaker = sqlite()
    .prepare("SELECT display_name AS displayName, username FROM users WHERE id = ?")
    .get(speakerUserId) as { displayName: string; username: string } | undefined;
  const name = speaker?.displayName?.trim() || speaker?.username || "Member";
  await notify({
    workspaceId,
    userId: otherUserId,
    issueId: "",
    type: "mentioned",
    body: `${name} 在跨智能体会话中直接回复：${body.trim().slice(0, 140)}`,
    data: { actorName: name, projectId: row.projectId || undefined, threadId } as never,
  }).catch(() => {});
}

/** Find or create a direct peer-agent conversation between two workspace members so the UI can open it directly. */
export async function openOrCreatePeerThread(
  workspaceId: string,
  fromUserId: string,
  toUserId: string,
  projectId = ""
): Promise<{ threadId: string }> {
  const peer = await resolvePeerMember(workspaceId, toUserId, fromUserId);
  let canonicalProjectId = projectId.trim();
  if (canonicalProjectId) {
    const project = await getProject(workspaceId, canonicalProjectId, fromUserId);
    if (!project) throw new TacosError("Project not found", 404);
    if (!(await memberSeesProject(workspaceId, project.id, peer.id))) {
      throw new TacosError("That teammate does not have access to this project", 403);
    }
    canonicalProjectId = project.id;
  }
  const existing = findPeerThreadRow(workspaceId, fromUserId, peer.id, canonicalProjectId);
  if (existing) return { threadId: existing.id };
  const sender = sqlite()
    .prepare("SELECT display_name AS displayName, username FROM users WHERE id = ?")
    .get(fromUserId) as { displayName: string; username: string } | undefined;
  const senderName = sender?.displayName?.trim() || sender?.username || "Member";
  const senderAgent = await ensurePersonalAgent(workspaceId, fromUserId);
  const id = crypto.randomUUID();
  const title = `${senderName} ↔ ${peer.displayName}`;
  const now = new Date().toISOString();
  sqlite()
    .prepare(
      `INSERT INTO agent_threads(id, workspace_id, project_id, title, engine, model, effort, approval, visibility, agent_id, temporary, thread_kind, peer_user_id, peer_auto_rounds, created_by, created_at, updated_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, 'ask', 'private', ?, 0, 'peer_agent', ?, 0, ?, ?, ?)`
    )
    .run(
      id,
      workspaceId,
      canonicalProjectId,
      title,
      senderAgent.engine || "codex",
      senderAgent.model || "",
      senderAgent.effort || "",
      senderAgent.id,
      peer.id,
      fromUserId,
      now,
      now
    );
  return { threadId: id };
}
