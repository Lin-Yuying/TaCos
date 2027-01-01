import crypto from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { projectBoardMessages, projects, users } from "@/db/schema";
import { recordActivity, type ActivityActor } from "@/lib/activity";
import {
  assertProjectAccess,
  getProject,
  listMembers,
  memberSeesProject,
  notify,
  nowIso,
} from "@/lib/issues";
import { parseMentions } from "@/lib/mentions";
import { listEntityReactionsMap, toggleEntityReaction } from "@/lib/reactions";
import type { ReactionSummary } from "@/lib/emojis";
import { TacosError } from "@/lib/tacos-error";

export const BOARD_MESSAGE_KINDS = ["note", "directive", "help", "handoff"] as const;
export type BoardMessageKind = (typeof BOARD_MESSAGE_KINDS)[number];

export function asBoardMessageKind(value: unknown): BoardMessageKind {
  return value === "directive" || value === "help" || value === "handoff" ? value : "note";
}

export type BoardAttachment = {
  id: string;
  name: string;
  url: string;
  size?: number;
  mime?: string;
  artifactId?: string;
};

export type BoardMessage = {
  id: string;
  projectId: string;
  parentId: string | null;
  alsoToMain: boolean;
  kind: BoardMessageKind;
  author: {
    id: string | null;
    name: string;
    avatar: string | null;
    isAgent: boolean;
    agentId?: string | null;
  };
  body: string;
  attachments: BoardAttachment[];
  pinnedAt: string | null;
  pinnedBy: string | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
  editedAt: string | null;
  createdAt: string;
  reactions: ReactionSummary[];
  replyCount: number;
  lastReplyAt: string | null;
  parentPreview?: { id: string; authorName: string; body: string } | null;
};

export type ProjectBoardView = {
  pinned: BoardMessage[];
  messages: BoardMessage[];
  repliesByParent: Record<string, BoardMessage[]>;
};

function parseAttachments(raw: string): BoardAttachment[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as BoardAttachment[]) : [];
  } catch {
    return [];
  }
}

export async function listBoardMessages(
  workspaceId: string,
  projectId: string,
  viewerId?: string | null
): Promise<ProjectBoardView> {
  if (viewerId) {
    const project = await getProject(workspaceId, projectId, viewerId);
    if (!project) throw new TacosError("Project not found", 404);
  }
  const rows = getDb()
    .select({
      id: projectBoardMessages.id,
      projectId: projectBoardMessages.projectId,
      parentId: projectBoardMessages.parentId,
      alsoToMain: projectBoardMessages.alsoToMain,
      authorId: projectBoardMessages.authorId,
      agentId: projectBoardMessages.agentId,
      agentLabel: projectBoardMessages.agentLabel,
      body: projectBoardMessages.body,
      kind: projectBoardMessages.kind,
      attachmentsJson: projectBoardMessages.attachmentsJson,
      pinnedAt: projectBoardMessages.pinnedAt,
      pinnedBy: projectBoardMessages.pinnedBy,
      resolvedAt: projectBoardMessages.resolvedAt,
      resolvedBy: projectBoardMessages.resolvedBy,
      editedAt: projectBoardMessages.editedAt,
      createdAt: projectBoardMessages.createdAt,
      displayName: users.displayName,
      username: users.username,
      avatar: users.avatar,
    })
    .from(projectBoardMessages)
    .leftJoin(users, eq(users.id, projectBoardMessages.authorId))
    .where(
      and(
        eq(projectBoardMessages.workspaceId, workspaceId),
        eq(projectBoardMessages.projectId, projectId),
        isNull(projectBoardMessages.deletedAt)
      )
    )
    .orderBy(asc(projectBoardMessages.createdAt))
    .all();

  const reactionsMap = listEntityReactionsMap(
    "board_message",
    rows.map((r) => r.id),
    viewerId
  );

  const byId = new Map<string, BoardMessage>();
  const all: BoardMessage[] = rows.map((row) => {
    const isAgent = Boolean(row.agentId || row.agentLabel);
    const name = isAgent
      ? (row.agentLabel?.trim() || row.displayName?.trim() || "Agent")
      : (row.displayName?.trim() || row.username || "Member");
    const msg: BoardMessage = {
      id: row.id,
      projectId: row.projectId,
      parentId: row.parentId ?? null,
      alsoToMain: row.alsoToMain === 1,
      kind: asBoardMessageKind(row.kind),
      author: {
        id: row.authorId ?? null,
        name,
        avatar: isAgent ? null : (row.avatar ?? null),
        isAgent,
        agentId: row.agentId ?? null,
      },
      body: row.body,
      attachments: parseAttachments(row.attachmentsJson),
      pinnedAt: row.pinnedAt ?? null,
      pinnedBy: row.pinnedBy ?? null,
      resolvedAt: row.resolvedAt ?? null,
      resolvedBy: row.resolvedBy ?? null,
      editedAt: row.editedAt ?? null,
      createdAt: row.createdAt,
      reactions: reactionsMap.get(row.id) ?? [],
      replyCount: 0,
      lastReplyAt: null,
    };
    byId.set(msg.id, msg);
    return msg;
  });

  const repliesByParent: Record<string, BoardMessage[]> = {};
  for (const msg of all) {
    if (msg.parentId) {
      const parent = byId.get(msg.parentId);
      if (parent) {
        parent.replyCount += 1;
        parent.lastReplyAt = msg.createdAt;
        msg.parentPreview = {
          id: parent.id,
          authorName: parent.author.name,
          body: parent.body.slice(0, 120),
        };
      }
      (repliesByParent[msg.parentId] ??= []).push(msg);
    }
  }

  const messages = all.filter((m) => !m.parentId || m.alsoToMain);
  const pinned = all
    .filter((m) => Boolean(m.pinnedAt) && !m.resolvedAt)
    .sort((a, b) => (b.pinnedAt ?? "").localeCompare(a.pinnedAt ?? ""));

  return { pinned, messages, repliesByParent };
}

export async function postBoardMessage(input: {
  workspaceId: string;
  projectId: string;
  body: string;
  kind?: BoardMessageKind | string;
  parentId?: string | null;
  alsoToMain?: boolean;
  pin?: boolean;
  attachments?: BoardAttachment[];
  authorId?: string | null;
  agentId?: string | null;
  agentLabel?: string | null;
  activityActor?: ActivityActor;
}): Promise<BoardMessage> {
  const body = input.body.trim();
  const attachments = input.attachments ?? [];
  if (!body && attachments.length === 0) {
    throw new TacosError("Message cannot be empty", 400);
  }
  if (body.length > 20_000) {
    throw new TacosError("Message is too long (20k characters max)", 400);
  }
  let canManage = false;
  if (input.authorId) {
    const access = await assertProjectAccess(input.workspaceId, input.projectId, input.authorId, "comment");
    canManage = access.manage;
  }
  let parentId = input.parentId?.trim() || null;
  if (parentId) {
    const parent = getDb()
      .select({ id: projectBoardMessages.id, parentId: projectBoardMessages.parentId })
      .from(projectBoardMessages)
      .where(
        and(
          eq(projectBoardMessages.id, parentId),
          eq(projectBoardMessages.projectId, input.projectId),
          isNull(projectBoardMessages.deletedAt)
        )
      )
      .get();
    if (!parent) throw new TacosError("Parent message not found", 404);
    // Keep threads single-level like Slack/Discord: replying to a reply attaches to the root thread.
    if (parent.parentId) parentId = parent.parentId;
  }

  const id = crypto.randomUUID();
  const now = nowIso();
  const kind = asBoardMessageKind(input.kind);
  // Pinned messages are injected into every project agent's prompt as directives, so only
  // project managers (lead/admin) or non-human system callers may pin messages.
  const wantsPin = input.pin === true || (!parentId && kind === "directive" && input.pin !== false);
  if (input.pin === true && input.authorId && !canManage) {
    throw new TacosError("Only the project lead or a workspace admin can pin directives", 403);
  }
  const shouldPin = wantsPin && (!input.authorId || canManage);
  getDb()
    .insert(projectBoardMessages)
    .values({
      id,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      parentId,
      alsoToMain: parentId && input.alsoToMain ? 1 : 0,
      authorId: input.authorId ?? null,
      agentId: input.agentId ?? null,
      agentLabel: input.agentLabel ?? null,
      body,
      kind,
      attachmentsJson: JSON.stringify(attachments),
      pinnedAt: shouldPin ? now : null,
      pinnedBy: shouldPin ? (input.authorId ?? input.agentLabel ?? null) : null,
      createdAt: now,
    })
    .run();

  // Notify mentioned workspace members (best effort).
  if (body && input.authorId) {
    try {
      const mentions = parseMentions(body);
      if (mentions.length > 0) {
        const members = await listMembers(input.workspaceId);
        const sender = members.find((m) => m.id === input.authorId);
        const actorName = input.agentLabel || sender?.displayName || "Someone";
        for (const member of members) {
          if (member.id === input.authorId) continue;
          if (!mentions.includes(member.username.toLowerCase())) continue;
          if (!(await memberSeesProject(input.workspaceId, input.projectId, member.id))) continue;
          await notify({
            workspaceId: input.workspaceId,
            userId: member.id,
            issueId: "",
            type: "mentioned",
            body: `${actorName}: ${body.slice(0, 140)}`,
            data: { actorName, projectId: input.projectId, commentId: id },
          }).catch(() => {});
        }
      }
    } catch {
      // Notification errors never block posting.
    }
  }

  // Record project-scoped activity so teammates see board discussions in Project & Team Activity.
  try {
    const projectRow = getDb()
      .select({ name: projects.name, createdBy: projects.createdBy })
      .from(projects)
      .where(eq(projects.id, input.projectId))
      .get();
    let actor: ActivityActor | null = input.activityActor ?? null;
    if (!actor && (input.agentId || input.agentLabel)) {
      actor = { kind: "key", label: input.agentLabel?.trim() || "Agent" };
    } else if (!actor && input.authorId) {
      const sender = getDb()
        .select({ displayName: users.displayName })
        .from(users)
        .where(eq(users.id, input.authorId))
        .get();
      actor = { kind: "user", userId: input.authorId, displayName: sender?.displayName ?? "A member" };
    }
    if (actor) {
      await recordActivity({
        workspaceId: input.workspaceId,
        objectType: "project",
        objectId: input.projectId,
        type: parentId ? "board_replied" : "board_posted",
        data: {
          title: projectRow?.name ?? "",
          messageId: id,
          parentId,
          preview: body.slice(0, 160),
          pinned: shouldPin,
        },
        actor,
        projectId: input.projectId,
        ownerId: projectRow?.createdBy ?? null,
        visibility: "project",
      });
    }
  } catch {
    // Activity errors never block posting.
  }

  // Wake personal agents of project participants (strictly scoped to this project).
  try {
    const { wakeOnProjectActivity } = await import("@/lib/org/proactive");
    void wakeOnProjectActivity({
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      actorUserId: input.authorId ?? null,
    }).catch(() => {});
  } catch {
    // Wake-up errors never block posting.
  }

  const view = await listBoardMessages(input.workspaceId, input.projectId, input.authorId ?? null);
  const found =
    view.messages.find((m) => m.id === id) ??
    Object.values(view.repliesByParent).flat().find((m) => m.id === id);
  if (!found) throw new TacosError("Could not load posted message", 500);
  return found;
}

export async function editBoardMessage(
  workspaceId: string,
  projectId: string,
  messageId: string,
  viewerId: string,
  body: string
): Promise<ProjectBoardView> {
  const access = await assertProjectAccess(workspaceId, projectId, viewerId, "comment");
  const canonicalProjectId = access.projectId!;
  const text = body.trim();
  if (!text || text.length > 20_000) throw new TacosError("Enter between 1 and 20000 characters", 400);
  const row = getDb()
    .select({ authorId: projectBoardMessages.authorId })
    .from(projectBoardMessages)
    .where(
      and(
        eq(projectBoardMessages.id, messageId),
        eq(projectBoardMessages.workspaceId, workspaceId),
        eq(projectBoardMessages.projectId, canonicalProjectId),
        isNull(projectBoardMessages.deletedAt)
      )
    )
    .get();
  if (!row) throw new TacosError("Message not found", 404);
  if (row.authorId !== viewerId) throw new TacosError("Only the author can edit this message", 403);
  getDb()
    .update(projectBoardMessages)
    .set({ body: text, editedAt: nowIso() })
    .where(eq(projectBoardMessages.id, messageId))
    .run();
  return listBoardMessages(workspaceId, canonicalProjectId, viewerId);
}

export async function deleteBoardMessage(
  workspaceId: string,
  projectId: string,
  messageId: string,
  viewerId: string,
  isAdmin = false
): Promise<ProjectBoardView> {
  const access = await assertProjectAccess(workspaceId, projectId, viewerId, "view");
  const canonicalProjectId = access.projectId!;
  const row = getDb()
    .select({ authorId: projectBoardMessages.authorId })
    .from(projectBoardMessages)
    .where(
      and(
        eq(projectBoardMessages.id, messageId),
        eq(projectBoardMessages.workspaceId, workspaceId),
        eq(projectBoardMessages.projectId, canonicalProjectId),
        isNull(projectBoardMessages.deletedAt)
      )
    )
    .get();
  if (!row) throw new TacosError("Message not found", 404);
  if (row.authorId !== viewerId && !isAdmin && !access.manage) {
    throw new TacosError("You cannot delete this message", 403);
  }
  getDb()
    .update(projectBoardMessages)
    .set({ deletedAt: nowIso(), pinnedAt: null, pinnedBy: null })
    .where(eq(projectBoardMessages.id, messageId))
    .run();
  return listBoardMessages(workspaceId, canonicalProjectId, viewerId);
}

export async function togglePinBoardMessage(
  workspaceId: string,
  projectId: string,
  messageId: string,
  actorId: string,
  pinned?: boolean
): Promise<ProjectBoardView> {
  const access = await assertProjectAccess(workspaceId, projectId, actorId, "manage");
  const canonicalProjectId = access.projectId!;
  const row = getDb()
    .select({ pinnedAt: projectBoardMessages.pinnedAt, body: projectBoardMessages.body })
    .from(projectBoardMessages)
    .where(
      and(
        eq(projectBoardMessages.id, messageId),
        eq(projectBoardMessages.workspaceId, workspaceId),
        eq(projectBoardMessages.projectId, canonicalProjectId),
        isNull(projectBoardMessages.deletedAt)
      )
    )
    .get();
  if (!row) throw new TacosError("Message not found", 404);
  const nextPinned = pinned !== undefined ? pinned : !row.pinnedAt;
  getDb()
    .update(projectBoardMessages)
    .set({
      pinnedAt: nextPinned ? nowIso() : null,
      pinnedBy: nextPinned ? actorId : null,
    })
    .where(eq(projectBoardMessages.id, messageId))
    .run();
  if (nextPinned && actorId) {
    try {
      const projectRow = getDb()
        .select({ name: projects.name, createdBy: projects.createdBy })
        .from(projects)
        .where(eq(projects.id, canonicalProjectId))
        .get();
      const userRow = getDb()
        .select({ displayName: users.displayName })
        .from(users)
        .where(eq(users.id, actorId))
        .get();
      await recordActivity({
        workspaceId,
        objectType: "project",
        objectId: canonicalProjectId,
        type: "board_pinned",
        data: { title: projectRow?.name ?? "", messageId, preview: row.body.slice(0, 160) },
        actor: userRow
          ? { kind: "user", userId: actorId, displayName: userRow.displayName }
          : { kind: "key", label: actorId },
        projectId: canonicalProjectId,
        ownerId: projectRow?.createdBy ?? null,
        visibility: "project",
      });
    } catch {
      // Best effort.
    }
  }
  return listBoardMessages(workspaceId, canonicalProjectId, actorId);
}

export async function toggleResolveBoardMessage(
  workspaceId: string,
  projectId: string,
  messageId: string,
  actorLabel: string,
  resolved?: boolean,
  viewerId?: string | null
): Promise<ProjectBoardView> {
  let canonicalProjectId = projectId;
  let canEditWork = true;
  if (viewerId) {
    const access = await assertProjectAccess(workspaceId, projectId, viewerId, "comment");
    canonicalProjectId = access.projectId!;
    canEditWork = access.canEditWork;
  }
  const row = getDb()
    .select({ resolvedAt: projectBoardMessages.resolvedAt, authorId: projectBoardMessages.authorId })
    .from(projectBoardMessages)
    .where(
      and(
        eq(projectBoardMessages.id, messageId),
        eq(projectBoardMessages.workspaceId, workspaceId),
        eq(projectBoardMessages.projectId, canonicalProjectId),
        isNull(projectBoardMessages.deletedAt)
      )
    )
    .get();
  if (!row) throw new TacosError("Message not found", 404);
  if (viewerId && row.authorId !== viewerId && !canEditWork) {
    throw new TacosError("You need edit access on this project to resolve others' messages", 403);
  }
  const nextResolved = resolved !== undefined ? resolved : !row.resolvedAt;
  getDb()
    .update(projectBoardMessages)
    .set({
      resolvedAt: nextResolved ? nowIso() : null,
      resolvedBy: nextResolved ? actorLabel.slice(0, 120) : null,
    })
    .where(eq(projectBoardMessages.id, messageId))
    .run();
  return listBoardMessages(workspaceId, canonicalProjectId, viewerId ?? null);
}

export async function toggleBoardMessageReaction(input: {
  workspaceId: string;
  projectId: string;
  messageId: string;
  emoji: string;
  userId?: string | null;
  agentLabel?: string | null;
}): Promise<ProjectBoardView> {
  let canonicalProjectId = input.projectId;
  if (input.userId) {
    const access = await assertProjectAccess(input.workspaceId, input.projectId, input.userId, "comment");
    canonicalProjectId = access.projectId!;
  }
  const row = getDb()
    .select({ id: projectBoardMessages.id })
    .from(projectBoardMessages)
    .where(
      and(
        eq(projectBoardMessages.id, input.messageId),
        eq(projectBoardMessages.workspaceId, input.workspaceId),
        eq(projectBoardMessages.projectId, canonicalProjectId),
        isNull(projectBoardMessages.deletedAt)
      )
    )
    .get();
  if (!row) throw new TacosError("Message not found", 404);
  toggleEntityReaction({
    workspaceId: input.workspaceId,
    targetType: "board_message",
    targetId: input.messageId,
    emoji: input.emoji,
    actor: input.agentLabel
      ? { userId: input.userId ?? null, actorName: input.agentLabel, isAgent: true }
      : { userId: input.userId ?? null },
  });
  return listBoardMessages(input.workspaceId, canonicalProjectId, input.userId ?? null);
}
