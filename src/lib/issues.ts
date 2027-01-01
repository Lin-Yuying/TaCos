import { recordApiKeyUsage, pendingApiKeyUsage } from "./api-key-usage";
import { projectKeyError } from "@/lib/project-key";
import { emitAutomationEvent } from "./automations/dispatch";
import { applyView, normalizeFieldValue, type FieldValues, type TaskField } from "./task-view";
import { parseStoredDefinition } from "./task-views";
import { TacosError } from "./tacos-error";
import { removeWorkspaceAttachments } from "./attachments";
import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import { mentionText, parseMentions } from "./mentions";
import { parseNotificationData, type NotificationData } from "./notification-data";
import { NOTIFICATION_EVENT_GROUPS, REVIEW_NOTIFICATION_TYPES, prefGroupForType } from "./notification-constants";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  getTableColumns,
  isNotNull,
  isNull,
  lt,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { personalAgentLabel, personalAgentOwnerNames } from "@/lib/org/personal-agents";
import { getDb } from "../db/client";
import {
  apiKeys,
  blockers,
  commentReactions,
  comments,
  cycles,
  events,
  favorites,
  issueAssignees,
  issueDependencies,
  issueLabels,
  taskFieldValues,
  taskFields,
  taskViewSubscriptions,
  taskViews,
  issues,
  joinCodes,
  labels,
  notifications,
  notificationMutes,
  notificationPrefs,
  overviewComments,
  overviewDocEditViews,
  overviewDocEdits,
  projectGrants,
  projectMembers,
  projectMilestones,
  projects,
  users,
  workspaceMembers,
  workspaces,
  pageAccess,
  pageCollab,
  pageComments,
  pageFavorites,
  pageVersions,
  pages,
} from "../db/schema";
import {
  LABEL_COLORS,
  PROJECT_COLORS,
  DEFAULT_PROJECT_COLOR,
  REMINDER_META,
  REMINDER_PRESETS,
  RECURRENCES,
  RECURRENCE_META,
  STATUS_ORDER,
  COMMENT_REACTIONS,
  type CommentReaction,
  type Priority,
  type Recurrence,
  type ReminderPreset,
  type Status,
  type Via,
} from "./constants";
import {
  autoFollow,
  followIssueAssigneesByIds,
  followIssueCreator,
  followObjectCreator,
  watcherIds,
  watchState,
} from "./watchers";
import { recordActivity, type ActivityActor } from "./activity";
import { isAllowedReactionEmoji, type ReactionReactor, type ReactionSummary } from "./emojis";
import { listEntityReactionsMap, toggleEntityReaction } from "./reactions";
import { projectMcpAutoApprove } from "./project-pause-guard";
import { pauseAgentsManagedBy } from "@/lib/org/managers";
import { dropFromSquads } from "@/lib/org/squads";
import { agentMembers, runMentionedAgents, syncAgentRuns } from "@/lib/org/runs";

export { LABEL_COLORS, PRIORITY_NAMES, REMINDER_PRESETS, REMINDER_META, STATUS_ORDER, STATUS_META } from "./constants";
export type { Priority, ReminderPreset, Status, Via } from "./constants";

export { TacosError };

export type Label = { id: string; name: string; color: string };
export type Member = {
  id: string;
  username: string;
  displayName: string;
  avatar: string | null;
  email: string | null;
  role: string;
  /** Always "person" here; agents come from src/lib/org/assignees.ts with kind "agent". */
  kind: "person";
};
export type Project = {
  id: string;
  workspaceId: string;
  name: string;
  key: string;
  color: string;
  icon: string | null;
  description: string;
  createdBy: string | null;
};
export type Assignee = {
  id: string;
  username: string;
  displayName: string;
  avatar: string | null;
  /** Agents are assignees too (assigning is delegating). Absent means a person. */
  kind?: "person" | "agent";
  agentId?: string;
  /** For a personal agent, the member it works for. */
  personalOf?: string | null;
};

export type Issue = {
  id: string;
  number: number;
  identifier: string;
  title: string;
  description: string;
  status: Status;
  priority: Priority;
  projectId: string;
  parentId: string | null;
  projectKey: string;
  projectName: string;
  projectColor: string;
  projectIcon: string | null;
  assignees: Assignee[];
  // YYYY-MM-DD, chosen from the calendar in the task panel
  dueDate: string | null;
  // Numeric planning estimate, or null when unsized (U-03 planning reads it).
  estimate: number | null;
  // U-03: the workspace cycle this task is planned into, and its project milestone.
  cycleId: string | null;
  milestoneId: string | null;
  reminder: ReminderPreset | null;
  recurrence: Recurrence | null;
  // the person who opened it, or who ran the agent that published it
  createdBy: string | null;
  createdVia: Via;
  // H-COLLAB: claim, publisher, source chat and review gate
  claimedBy: string | null;
  claimedAt: string | null;
  claimExpiresAt?: string | null;
  claimedAgentName?: string | null;
  publishedBy: string | null;
  sourceThreadId: string | null;
  reviewStatus: ReviewStatus;
  reviewedBy: string | null;
  reviewedAt: string | null;
  /** The squad the task is assigned to (agent org decision 6); null when none. */
  squadId: string | null;
  /** The squad's name and its leader agent's id, for the task list's assignee face and run line. */
  squadName: string | null;
  squadLeaderId: string | null;
  // Read from the task's latest agent run (assigning is delegating): the agent, who started
  // it, and how far it got (queued | running | review | changes_requested | approved | failed | done).
  delegatedAgentId: string | null;
  delegatedBy: string | null;
  delegatedAt: string | null;
  delegationStatus: string | null;
  delegationRunId: string | null;
  delegatedAgentName: string | null;
  /** The latest run's agent is someone's My agent. */
  delegatedAgentPersonal: boolean;
  /** Owner display name when another teammate's personal agent is running this task. */
  delegatedAgentOwnerName?: string | null;
  /** True when a running agent has had no progress for >10m (soft reminder, never auto-killed). */
  delegationIdle?: boolean;
  createdAt: string;
  updatedAt: string;
};
export type ReviewStatus = "approved" | "pending" | "rejected";
export type IssueWithLabels = Issue & { labels: Label[] };
export type CommentReviewState = "approve" | "changes_requested";
export type CommentReactionCount = ReactionSummary;
export type Comment = {
  id: string;
  issueId: string;
  body: string;
  author: Assignee | null;
  agentAuthor: string | null;
  // Set when a personal agent wrote it: its owner's display name.
  agentOwner: string | null;
  parentId: string | null;
  editedAt: string | null;
  deletedAt: string | null;
  resolvedAt: string | null;
  reviewState: CommentReviewState | null;
  via: string;
  reactions: CommentReactionCount[];
  createdAt: string;
};
export type ActivityEvent = {
  id: string;
  issueId: string;
  type: string;
  data: Record<string, unknown>;
  actor: Assignee | null;
  agentActor: string | null;
  agentOwner?: string | null;
  createdAt: string;
};
export type IssueChild = { id: string; identifier: string; title: string; status: Status };
export type TaskDependency = { id: string; identifier: string; title: string; status: Status };
export type IssueDetail = {
  issue: IssueWithLabels;
  comments: Comment[];
  events: ActivityEvent[];
  children: IssueChild[];
  dependencies: TaskDependency[];
  blocked: boolean;
};

type IssueRow = typeof issues.$inferSelect;

const STATUS_ALIASES: Record<string, Status> = {
  todo: "todo",
  "to do": "todo",
  backlog: "todo",
  open: "todo",
  in_progress: "in_progress",
  "in progress": "in_progress",
  inprogress: "in_progress",
  "in-progress": "in_progress",
  doing: "in_progress",
  started: "in_progress",
  done: "done",
  completed: "done",
  complete: "done",
  finished: "done",
  closed: "done",
  canceled: "canceled",
  cancelled: "canceled",
  cancel: "canceled",
};

const PRIORITY_ALIASES: Record<string, Priority> = {
  none: 0,
  no: 0,
  "no priority": 0,
  "0": 0,
  low: 1,
  "1": 1,
  medium: 2,
  normal: 2,
  "2": 2,
  high: 3,
  "3": 3,
  urgent: 4,
  critical: 4,
  "4": 4,
};

export function normalizeStatus(input: unknown): Status | null {
  if (typeof input !== "string") return null;
  return STATUS_ALIASES[input.trim().toLowerCase()] ?? null;
}

export function normalizePriority(input: unknown): Priority | null {
  if (typeof input === "number" && Number.isInteger(input) && input >= 0 && input <= 4) {
    return input as Priority;
  }
  if (typeof input === "string") {
    return PRIORITY_ALIASES[input.trim().toLowerCase()] ?? null;
  }
  return null;
}

export function nowIso() {
  return new Date().toISOString();
}

// --- workspaces / projects / members ---

export function normalizeKey(input: string): string | null {
  const key = input.trim().toUpperCase();
  return /^[A-Z][A-Z0-9]{1,9}$/.test(key) ? key : null;
}

export async function createWorkspace(input: {
  name: string;
  key?: string;
  adminUserId: string;
}): Promise<{ id: string; name: string; key: string; joinCode: string }> {
  const name = input.name.trim();
  if (!name) throw new TacosError("Workspace name is required");
  const custom = input.key?.trim();
  const explicit = custom ? normalizeKey(custom) : null;
  if (custom && !explicit) {
    throw new TacosError(
      `Invalid workspace key "${input.key}"`,
      400,
      "Use 2-10 letters/digits, e.g. ACME — issues will be numbered ACME-1"
    );
  }
  const id = crypto.randomUUID();
  const now = nowIso();
  return getDb().transaction((tx) => {
    const taken = (key: string) => Boolean(tx.select({ id: workspaces.id }).from(workspaces)
      .where(eq(workspaces.key, key)).limit(1).get());
    const nameKey = name.normalize("NFKD").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^[0-9]+/, "").slice(0, 10);
    const base = nameKey.length >= 2 ? nameKey : "WS";
    let key = explicit ?? base;
    if (explicit && taken(explicit)) throw new TacosError(`Workspace key "${explicit}" is already taken`, 409);
    if (!explicit) {
      for (let suffix = 2; taken(key); suffix += 1) {
        const tail = String(suffix);
        key = base.slice(0, Math.max(1, 10 - tail.length)) + tail;
      }
    }
    tx.insert(workspaces).values({ id, name, key, createdBy: input.adminUserId, createdAt: now }).run();
    tx.insert(workspaceMembers).values({
      workspaceId: id, userId: input.adminUserId, role: "admin", createdAt: now,
    }).run();
    const joinCode = generateJoinCode();
    tx.insert(joinCodes).values({
      id: crypto.randomUUID(), workspaceId: id, code: joinCode, createdBy: input.adminUserId, createdAt: now, expiresAt: joinCodeExpiry(),
    }).run();
    return { id, name, key, joinCode };
  }, { behavior: "immediate" });
}

// design-final p14/03: "K4R-9TX". Letters and digits that cannot be misread (no 0/O, 1/I/L).
const JOIN_CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const JOIN_CODE_DAYS = 7;

export function generateJoinCode(): string {
  const chars = Array.from({ length: 6 }, () => JOIN_CODE_LETTERS[crypto.randomInt(JOIN_CODE_LETTERS.length)]);
  return `${chars.slice(0, 3).join("")}-${chars.slice(3).join("")}`;
}

function joinCodeExpiry(from = new Date()): string {
  return new Date(from.getTime() + JOIN_CODE_DAYS * 86_400_000).toISOString();
}

function joinCodeExpired(expiresAt: string | null | undefined, now = new Date()): boolean {
  return Boolean(expiresAt && new Date(expiresAt).getTime() <= now.getTime());
}

export async function joinWorkspace(input: {
  code: string;
  userId: string;
}): Promise<{ id: string; name: string; key: string }> {
  const code = input.code.trim().toUpperCase();
  const db = getDb();
  const [row] = await db
    .select({
      id: joinCodes.id,
      workspaceId: joinCodes.workspaceId,
      revokedAt: joinCodes.revokedAt,
      expiresAt: joinCodes.expiresAt,
      deletedAt: workspaces.deletedAt,
    })
    .from(joinCodes)
    .innerJoin(workspaces, eq(workspaces.id, joinCodes.workspaceId))
    .where(eq(joinCodes.code, code))
    .limit(1);
  if (!row || row.revokedAt || row.deletedAt || joinCodeExpired(row.expiresAt)) {
    throw new TacosError("Invalid join code", 404, "Ask a workspace admin for a fresh code");
  }
  const existing = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, row.workspaceId), eq(workspaceMembers.userId, input.userId)))
    .limit(1);
  if (existing.length > 0) {
    throw new TacosError("You are already a member of this workspace", 409);
  }
  await db.insert(workspaceMembers).values({
    workspaceId: row.workspaceId,
    userId: input.userId,
    role: "member",
    createdAt: nowIso(),
  });
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, row.workspaceId)).limit(1);
  return { id: ws.id, name: ws.name, key: ws.key };
}

// H-COLLAB-12: the invite link is /join/<active join code>. Null when the code is
// unknown, revoked, or its workspace is deleted.
export type InviteSummary = {
  id: string;
  name: string;
  icon: string | null;
  /** People in the workspace and its shared agents: "5 members · 3 agents" (design-final p18/06). */
  members: number;
  agents: number;
  /** The first three people, for the small avatar stack. */
  faces: { id: string; displayName: string; avatar: string | null }[];
};

export async function describeInvite(code: string): Promise<InviteSummary | null> {
  const [row] = await getDb()
    .select({ id: workspaces.id, name: workspaces.name, icon: workspaces.icon, revokedAt: joinCodes.revokedAt, expiresAt: joinCodes.expiresAt, deletedAt: workspaces.deletedAt })
    .from(joinCodes)
    .innerJoin(workspaces, eq(workspaces.id, joinCodes.workspaceId))
    .where(eq(joinCodes.code, code.trim().toUpperCase()))
    .limit(1);
  if (!row || row.revokedAt || row.deletedAt || joinCodeExpired(row.expiresAt)) return null;
  const db = getDb().$client;
  const people = db.prepare(`SELECT u.id, u.display_name AS displayName, u.avatar FROM workspace_members m JOIN users u ON u.id = m.user_id
    WHERE m.workspace_id = ? AND u.kind = 'person' ORDER BY m.created_at`).all(row.id) as InviteSummary["faces"];
  const agents = (db.prepare("SELECT count(*) AS n FROM workspace_agents WHERE workspace_id = ? AND personal = 0").get(row.id) as { n: number }).n;
  return { id: row.id, name: row.name, icon: row.icon ?? null, members: people.length, agents, faces: people.slice(0, 3) };
}

// H-COLLAB-12: an admin adds an existing account by user name ("@name" also works).
// The caller checks the admin role.
export async function inviteMember(
  workspaceId: string,
  who: string
): Promise<{ id: string; username: string; displayName: string }> {
  const username = who.trim().replace(/^@/, "").toLowerCase();
  if (!username) throw new TacosError("Enter a user name");
  const db = getDb();
  const [user] = await db
    .select({ id: users.id, username: users.username, displayName: users.displayName })
    .from(users)
    .where(and(sql`lower(${users.username}) = ${username}`, eq(users.kind, "person")))
    .limit(1);
  if (!user) throw new TacosError("No account with that user name", 404);
  const existing = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, user.id)))
    .limit(1);
  if (existing.length > 0) throw new TacosError("That person is already a member", 409);
  await db.insert(workspaceMembers).values({ workspaceId, userId: user.id, role: "member", createdAt: nowIso() });
  return user;
}

export type InviteOutcome = {
  added: { id: string; displayName: string }[];
  /** Already in the workspace. */
  already: string[];
  /** No account with that email or user name yet: they join with the invite link. */
  noAccount: string[];
};

/**
 * Invite teammates (design-final p14/03): each entry is an email or a user name. An existing
 * account joins now with the chosen role; for an address without an account TaCos sends no mail,
 * so the caller tells the admin to share the invite link. The caller checks the admin role.
 */
export async function inviteTeammates(
  workspaceId: string,
  entries: string[],
  role: "member" | "admin",
  actorId?: string
): Promise<InviteOutcome> {
  const outcome: InviteOutcome = { added: [], already: [], noAccount: [] };
  if (role !== "member" && role !== "admin") throw new TacosError("Unknown permission", 400);
  const wanted = [...new Set(entries.flatMap((entry) => entry.split(/[\s,;]+/)).map((entry) => entry.trim().replace(/^@/, "")).filter(Boolean))];
  if (wanted.length === 0) throw new TacosError("Enter an email or a user name");
  if (wanted.length > 50) throw new TacosError("Invite at most 50 people at a time");
  const db = getDb();
  const [ws] = await db
    .select({ createdBy: workspaces.createdBy, deletedAt: workspaces.deletedAt })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!ws || ws.deletedAt) throw new TacosError("Workspace not found", 404);
  if (actorId !== undefined) {
    const [actorMember] = await db
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, actorId)))
      .limit(1);
    if (actorMember?.role !== "admin") {
      throw new TacosError("Only workspace admins can invite teammates", 403);
    }
    if (role === "admin" && ws.createdBy !== actorId) {
      throw new TacosError("Only the workspace owner can invite co-admins", 403);
    }
  } else if (role === "admin") {
    throw new TacosError("Only the workspace owner can invite co-admins", 403);
  }
  for (const entry of wanted) {
    const lower = entry.toLowerCase();
    const [user] = await db
      .select({ id: users.id, displayName: users.displayName })
      .from(users)
      .where(and(eq(users.kind, "person"), entry.includes("@") ? sql`lower(${users.email}) = ${lower}` : sql`lower(${users.username}) = ${lower}`))
      .limit(1);
    if (!user) {
      outcome.noAccount.push(entry);
      continue;
    }
    const [existing] = await db
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, user.id)))
      .limit(1);
    if (existing) {
      outcome.already.push(user.displayName);
      continue;
    }
    await db.insert(workspaceMembers).values({ workspaceId, userId: user.id, role, createdAt: nowIso() }).onConflictDoNothing();
    outcome.added.push(user);
  }
  return outcome;
}

// null resets the workspace to the built-in otter mark.
export async function setWorkspaceIcon(workspaceId: string, icon: string | null) {
  await getDb().update(workspaces).set({ icon }).where(eq(workspaces.id, workspaceId));
}

export async function setWorkspaceName(workspaceId: string, name: string) {
  await getDb().update(workspaces).set({ name }).where(eq(workspaces.id, workspaceId));
}

export async function listMembers(workspaceId: string, viewerId?: string): Promise<Member[]> {
  const db = getDb();
  let includeAllEmails = true;
  if (viewerId) {
    const [membership] = await db
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, viewerId)))
      .limit(1);
    includeAllEmails = membership?.role === "admin";
  }
  const rows = await db
    .select({
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      avatar: users.avatar,
      email: users.email,
      role: workspaceMembers.role,
    })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    // People only: reviewers, insights, page comments and other callers count people. Pickers
    // and @ add shared agents through assigneeCandidates / mentionCandidates.
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(users.kind, "person")))
    .orderBy(workspaceMembers.createdAt);
  return rows.map((row) => ({
    ...row,
    email: includeAllEmails || row.id === viewerId ? row.email : null,
    kind: "person" as const,
  }));
}

export async function resolveAssigneeId(workspaceId: string, value: string): Promise<string> {
  const members = await listMembers(workspaceId);
  const v = value.trim();
  const member = members.find(
    (m) => m.id === v || m.username === v.toLowerCase() || m.displayName === v
  );
  if (!member) {
    throw new TacosError(
      `No member "${value}". Members: ${members.map((m) => m.username).join(", ")}`,
      400,
      'Use a username from GET /api/v1/me (e.g. "sam"), a display name, or the member id'
    );
  }
  return member.id;
}

export async function resolveAssigneeIds(workspaceId: string, values: string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const value of values) ids.push(await resolveAssigneeId(workspaceId, value));
  return ids;
}

async function assertPersonMember(userId: string) {
  const [row] = await getDb().select({ kind: users.kind }).from(users).where(eq(users.id, userId)).limit(1);
  if (row?.kind === "agent") {
    throw new TacosError("Agents are managed in Settings → Agent", 400);
  }
}

export async function setMemberRole(
  workspaceId: string, userId: string, role: "admin" | "member", actorId: string
) {
  await assertPersonMember(userId);
  const db = getDb();
  if (role !== "admin" && role !== "member") throw new TacosError("Unknown permission");
  db.transaction((tx) => {
    const workspace = tx.select({ createdBy: workspaces.createdBy })
      .from(workspaces).where(and(eq(workspaces.id, workspaceId), isNull(workspaces.deletedAt))).get();
    const actor = tx.select({ role: workspaceMembers.role }).from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, actorId))).get();
    if (!workspace || workspace.createdBy !== actorId || actor?.role !== "admin") {
      throw new TacosError("Only the workspace owner can change member roles", 403);
    }
    if (workspace.createdBy === userId && role !== "admin") {
      throw new TacosError("The workspace owner cannot be demoted", 403);
    }
    tx.update(workspaceMembers).set({ role }).where(and(
      eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)
    )).run();
  });
}

async function clearAssignmentsInWorkspace(
  db: ReturnType<typeof getDb>,
  workspaceId: string,
  userId: string
) {
  await db.delete(issueAssignees).where(
    and(
      eq(issueAssignees.userId, userId),
      sql`EXISTS (SELECT 1 FROM issues WHERE issues.id = ${issueAssignees.issueId} AND issues.workspace_id = ${workspaceId})`
    )
  );
}

function cleanupUserWorkspaceDeparture(
  raw: ReturnType<typeof getDb>["$client"],
  workspaceId: string,
  userId: string
) {
  const now = nowIso();
  raw.prepare(`DELETE FROM issue_assignees WHERE user_id = ? AND EXISTS (
    SELECT 1 FROM issues WHERE issues.id = issue_assignees.issue_id AND issues.workspace_id = ?
  )`).run(userId, workspaceId);
  raw.prepare(`UPDATE issues SET claimed_by = NULL, claimed_at = NULL WHERE workspace_id = ? AND claimed_by = ?`).run(workspaceId, userId);
  raw.prepare(`DELETE FROM project_members WHERE user_id = ? AND project_id IN (SELECT id FROM projects WHERE workspace_id = ?)`).run(userId, workspaceId);
  raw.prepare(`DELETE FROM project_grants WHERE user_id = ? AND project_id IN (SELECT id FROM projects WHERE workspace_id = ?)`).run(userId, workspaceId);
  raw.prepare(`DELETE FROM favorites WHERE user_id = ? AND project_id IN (SELECT id FROM projects WHERE workspace_id = ?)`).run(userId, workspaceId);
  raw.prepare(`DELETE FROM page_access WHERE user_id = ? AND page_id IN (SELECT id FROM pages WHERE workspace_id = ?)`).run(userId, workspaceId);
  raw.prepare(`DELETE FROM page_favorites WHERE user_id = ? AND page_id IN (SELECT id FROM pages WHERE workspace_id = ?)`).run(userId, workspaceId);
  raw.prepare(`DELETE FROM watchers WHERE workspace_id = ? AND user_id = ?`).run(workspaceId, userId);
  raw.prepare(`DELETE FROM task_view_subscriptions WHERE workspace_id = ? AND user_id = ?`).run(workspaceId, userId);
  raw.prepare(`DELETE FROM notifications WHERE workspace_id = ? AND user_id = ?`).run(workspaceId, userId);
  raw.prepare(`DELETE FROM notification_mutes WHERE workspace_id = ? AND user_id = ?`).run(workspaceId, userId);
  raw.prepare(`DELETE FROM personal_entity_state WHERE workspace_id = ? AND user_id = ?`).run(workspaceId, userId);
  raw.prepare(`DELETE FROM automation_rules WHERE workspace_id = ? AND owner_user_id = ?`).run(workspaceId, userId);
  raw.prepare(`UPDATE workspace_agents SET enabled = 0, updated_at = ? WHERE workspace_id = ? AND personal = 1 AND created_by = ?`).run(now, workspaceId, userId);
  raw.prepare(`UPDATE agent_runs SET status = 'cancelled', error = 'Member left workspace', finished_at = ? WHERE workspace_id = ? AND user_id = ? AND status IN ('queued','running')`).run(now, workspaceId, userId);
  raw.prepare(`DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?`).run(workspaceId, userId);
  // Shared agents they managed pause until the owner or a co-admin picks a new manager.
  pauseAgentsManagedBy(raw, userId, workspaceId);
  dropFromSquads(raw, workspaceId, userId);
}

export async function removeMember(workspaceId: string, userId: string, actorId: string) {
  await assertPersonMember(userId);
  const db = getDb();
  // Check the actor's current workspace role in the same transaction that
  // changes membership and assignments. Site-level roles are not workspace grants.
  db.transaction((tx) => {
    const workspace = tx.select({ createdBy: workspaces.createdBy })
      .from(workspaces).where(and(eq(workspaces.id, workspaceId), isNull(workspaces.deletedAt))).get();
    const admins = tx.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, "admin"))).all();
    if (!workspace || !admins.some((admin) => admin.userId === actorId)) {
      throw new TacosError("Only workspace admins can do that", 403);
    }
    if (userId === actorId) {
      throw new TacosError("You cannot remove yourself from the workspace", 400);
    }
    if (workspace.createdBy === userId) {
      throw new TacosError("The workspace owner cannot be removed", 403);
    }
    if (admins.some((admin) => admin.userId === userId) && workspace.createdBy !== actorId) {
      throw new TacosError("Only the workspace owner can remove a co-admin", 403);
    }
    cleanupUserWorkspaceDeparture(db.$client, workspaceId, userId);
  }, { behavior: "immediate" });
  const { collabUserRemoved } = await import("./collab/live");
  collabUserRemoved(workspaceId, userId);
}

// Walking away is the member's own decision: it drops their project rows and inbox
// entries in this workspace but leaves the board and the other members untouched.
export async function leaveWorkspace(workspaceId: string, userId: string) {
  const db = getDb();
  db.transaction((tx) => {
    const workspace = tx.select({ createdBy: workspaces.createdBy, deletedAt: workspaces.deletedAt })
      .from(workspaces).where(eq(workspaces.id, workspaceId)).get();
    if (!workspace || workspace.deletedAt) throw new TacosError("Workspace not found", 404);
    if (workspace.createdBy === userId) {
      throw new TacosError("The workspace owner cannot leave — delete it from Settings instead", 400);
    }
    const admins = tx.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, "admin"))).all();
    if (admins.length <= 1 && admins.some((admin) => admin.userId === userId)) {
      throw new TacosError("A workspace needs at least one admin", 400);
    }
    cleanupUserWorkspaceDeparture(db.$client, workspaceId, userId);
  }, { behavior: "immediate" });
  const { collabUserRemoved } = await import("./collab/live");
  collabUserRemoved(workspaceId, userId);
}

const WORKSPACE_TRASH_DAYS = 30;

// Hard delete: only the 30-day sweep and an expired restore call this.
async function purgeWorkspaceData(_db:ReturnType<typeof getDb>,workspaceId:string){const {purgeWorkspaceRecords}=await import("./permanent-cleanup");await purgeWorkspaceRecords(workspaceId);}

// Deleting is the owner's call, so it is deliberately two-step: typing the word
// "confirmed" moves the team to their recycle bin, where it stays restorable for
// 30 days. Every other member is told that it happened.
export async function deleteWorkspace(workspaceId: string, userId: string, confirmation: string) {
  if (confirmation.trim() !== "confirmed") {
    throw new TacosError('Type "confirmed" to delete a workspace', 400);
  }
  const db = getDb();
  const [workspace] = await db
    .select({ name: workspaces.name, createdBy: workspaces.createdBy, deletedAt: workspaces.deletedAt })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!workspace) throw new TacosError("Workspace not found", 404);
  if (workspace.createdBy !== userId) {
    throw new TacosError("Only the workspace owner can delete this workspace", 403);
  }
  if (workspace.deletedAt) throw new TacosError("This workspace is already in the recycle bin", 409);

  const [owner] = await db
    .select({ displayName: users.displayName })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const members = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(users.kind, "person")));
  const notifiedAt = nowIso();
  for (const member of members) {
    if (member.userId === userId) continue;
    await db.insert(notifications).values({
      id: crypto.randomUUID(),
      workspaceId,
      userId: member.userId,
      // Workspace notices have no issue; the empty id keeps the column shape.
      issueId: "",
      type: "workspace_deleted",
      body: "",
      data: JSON.stringify({
        ownerName: owner?.displayName ?? "The owner",
        workspaceName: workspace.name,
      }),
      state: "unread",
      createdAt: notifiedAt,
    });
  }

  await db
    .update(workspaces)
    .set({ deletedAt: notifiedAt, deletedBy: userId })
    .where(eq(workspaces.id, workspaceId));
  const { collabWorkspaceClosed } = await import("./collab/live");
  collabWorkspaceClosed(workspaceId);
}

export type DeletedWorkspace = {
  id: string;
  name: string;
  key: string;
  icon: string | null;
  deletedAt: string;
  daysLeft: number;
};

function workspaceDaysLeft(deletedAt: string): number {
  const elapsed = Date.now() - new Date(deletedAt).getTime();
  return Math.max(0, Math.ceil((WORKSPACE_TRASH_DAYS * 86_400_000 - elapsed) / 86_400_000));
}

// The sweep is lazy: opening the recycle bin is what finally drops workspaces whose
// 30 days are up, so no background job has to run against the SQLite file.
export async function purgeExpiredWorkspaces(ownerId: string): Promise<void> {
  const db = getDb();
  const cutoff = new Date(Date.now() - WORKSPACE_TRASH_DAYS * 86_400_000).toISOString();
  const expired = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.createdBy, ownerId),
        isNotNull(workspaces.deletedAt),
        lt(workspaces.deletedAt, cutoff)
      )
    );
  for (const row of expired) {
    await purgeWorkspaceData(db, row.id);
  }
}

export async function listDeletedWorkspaces(ownerId: string): Promise<DeletedWorkspace[]> {
  await purgeExpiredWorkspaces(ownerId);
  const rows = await getDb()
    .select({
      id: workspaces.id,
      name: workspaces.name,
      key: workspaces.key,
      icon: workspaces.icon,
      deletedAt: workspaces.deletedAt,
    })
    .from(workspaces)
    .where(and(eq(workspaces.createdBy, ownerId), isNotNull(workspaces.deletedAt)))
    .orderBy(sql`${workspaces.deletedAt} DESC`);
  return rows.flatMap((row) =>
    row.deletedAt
      ? [{ ...row, icon: row.icon ?? null, deletedAt: row.deletedAt, daysLeft: workspaceDaysLeft(row.deletedAt) }]
      : []
  );
}

export async function restoreWorkspace(workspaceId: string, userId: string): Promise<{ id: string }> {
  const db = getDb();
  const [workspace] = await db
    .select({ createdBy: workspaces.createdBy, deletedAt: workspaces.deletedAt })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!workspace || !workspace.deletedAt) throw new TacosError("Workspace is not in the recycle bin", 404);
  if (workspace.createdBy !== userId) {
    throw new TacosError("Only the workspace owner can restore this workspace", 403);
  }
  if (workspaceDaysLeft(workspace.deletedAt) === 0) {
    await purgeWorkspaceData(db, workspaceId);
    throw new TacosError("The 30-day restore window for this workspace has passed", 410);
  }
  await db
    .update(workspaces)
    .set({ deletedAt: null, deletedBy: null })
    .where(eq(workspaces.id, workspaceId));
  // The deletion notices described a state that no longer applies.
  await db
    .delete(notifications)
    .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.type, "workspace_deleted")));
  return { id: workspaceId };
}

async function assertNotLastAdmin(
  db: ReturnType<typeof getDb>,
  workspaceId: string,
  userId: string
) {
  const admins = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(
      and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, "admin"))
    );
  if (admins.length <= 1 && admins.some((admin) => admin.userId === userId)) {
    throw new TacosError("A workspace needs at least one admin", 400);
  }
}

export type JoinInvite = { code: string; expiresAt: string | null };

/** The active join code and when it expires; null when there is none or it has expired. */
export async function getJoinInvite(workspaceId: string): Promise<JoinInvite | null> {
  const [row] = await getDb()
    .select({ code: joinCodes.code, expiresAt: joinCodes.expiresAt })
    .from(joinCodes)
    .where(and(eq(joinCodes.workspaceId, workspaceId), isNull(joinCodes.revokedAt)))
    .limit(1);
  if (!row || joinCodeExpired(row.expiresAt)) return null;
  return { code: row.code, expiresAt: row.expiresAt ?? null };
}

export async function getJoinCode(workspaceId: string): Promise<string | null> {
  return (await getJoinInvite(workspaceId))?.code ?? null;
}

export async function rotateJoinCode(workspaceId: string, actorUserId: string): Promise<string> {
  return (await rotateJoinInvite(workspaceId, actorUserId)).code;
}

export async function rotateJoinInvite(workspaceId: string, actorUserId: string): Promise<JoinInvite> {
  const db = getDb();
  await db
    .update(joinCodes)
    .set({ revokedAt: nowIso() })
    .where(and(eq(joinCodes.workspaceId, workspaceId), isNull(joinCodes.revokedAt)));
  const code = generateJoinCode();
  const expiresAt = joinCodeExpiry();
  await db.insert(joinCodes).values({
    id: crypto.randomUUID(),
    workspaceId,
    code,
    createdBy: actorUserId,
    createdAt: nowIso(),
    expiresAt,
  });
  return { code, expiresAt };
}

const projectColumns = {
  id: projects.id,
  workspaceId: projects.workspaceId,
  name: projects.name,
  key: projects.key,
  color: projects.color,
  icon: projects.icon,
  description: projects.description,
  createdBy: projects.createdBy,
};

const stagedImportWorkspace = new AsyncLocalStorage<string>();

/** Allows workspaceFacts inside a single in-progress import while deleted_at hides it externally. */
export function withStagedImportWorkspace<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
  return stagedImportWorkspace.run(workspaceId, fn);
}

type WorkspaceFacts = { ownerId: string | null; seeAll: boolean; role: string | null };

async function workspaceFacts(
  workspaceId: string,
  viewerId?: string | null
): Promise<WorkspaceFacts> {
  const db = getDb();
  const [ws] = await db
    .select({
      ownerId: workspaces.createdBy,
      seeAll: workspaces.membersSeeAllTasks,
      deletedAt: workspaces.deletedAt,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!ws || (ws.deletedAt && stagedImportWorkspace.getStore() !== workspaceId)) {
    throw new TacosError("Workspace not found", 404);
  }
  let role: string | null = null;
  if (viewerId) {
    const [membership] = await db
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, viewerId)
        )
      )
      .limit(1);
    role = membership?.role ?? null;
  }
  return { ownerId: ws.ownerId ?? null, seeAll: ws.seeAll === 1, role };
}

export async function getMembersSeeAllTasks(workspaceId: string): Promise<boolean> {
  return (await workspaceFacts(workspaceId)).seeAll;
}

async function notifyProjectCollabChanged(workspaceId: string, projectId?: string) {
  try {
    const db = getDb();
    const rows = projectId
      ? db
          .select({ id: pages.id })
          .from(pages)
          .where(and(eq(pages.workspaceId, workspaceId), eq(pages.projectId, projectId), isNull(pages.deletedAt)))
          .all()
      : db
          .select({ id: pages.id })
          .from(pages)
          .where(and(eq(pages.workspaceId, workspaceId), isNotNull(pages.projectId), isNull(pages.deletedAt)))
          .all();
    if (rows.length > 0) {
      const { collabAccessChanged } = await import("./collab/live");
      collabAccessChanged(rows.map((r) => r.id));
    }
  } catch {
    /* ignore when collab server is not active */
  }
}

export async function setMembersSeeAllTasks(workspaceId: string, enabled: boolean) {
  await getDb()
    .update(workspaces)
    .set({ membersSeeAllTasks: enabled ? 1 : 0 })
    .where(eq(workspaces.id, workspaceId));
  if (!enabled) await notifyProjectCollabChanged(workspaceId);
}

/**
 * Single source of truth for restricted project visibility:
 * - returns `null` when unrestricted (owner, workspace admin, or membersSeeAllTasks = 1)
 * - returns an empty Set when the user is not an active workspace member
 * - otherwise returns live project IDs the viewer leads (`created_by`) or joined (`project_members`).
 */
export async function visibleProjectIds(
  workspaceId: string,
  viewerId: string
): Promise<Set<string> | null> {
  const facts = await workspaceFacts(workspaceId, viewerId);
  if (!facts.role) return new Set();
  if (facts.seeAll || facts.ownerId === viewerId || facts.role === "admin") return null;
  const rows = getDb().$client
    .prepare(
      `SELECT p.id FROM projects p
       WHERE p.workspace_id = ? AND p.deleted_at IS NULL AND (
         p.created_by = ? OR EXISTS (
           SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ?
         )
       )`
    )
    .all(workspaceId, viewerId, viewerId) as { id: string }[];
  return new Set(rows.map((r) => r.id));
}

// Agents (API keys/MCP) and workspace admins always see everything; when the owner
// closes the workspace-wide switch, a plain member is limited to projects they own
// or were added to.
export async function seesAllTasks(
  workspaceId: string,
  viewerId?: string | null
): Promise<boolean> {
  if (!viewerId) return true;
  const facts = await workspaceFacts(workspaceId, viewerId);
  if (!facts.role) return false;
  return facts.seeAll || facts.ownerId === viewerId || facts.role === "admin";
}

/** Project visibility for a notification recipient; watchers must not leak task titles. */
export async function memberSeesProject(
  workspaceId: string,
  projectId: string,
  userId: string
): Promise<boolean> {
  const facts = await workspaceFacts(workspaceId, userId);
  if (!facts.role) return false;
  if (facts.seeAll || facts.ownerId === userId || facts.role === "admin") return true;
  return Boolean(await getProject(workspaceId, projectId, userId));
}

function ownProjectCondition(viewerId: string) {
  return sql`EXISTS (
    SELECT 1 FROM projects visible
    WHERE visible.id = ${projects.id} AND visible.deleted_at IS NULL AND (
      visible.created_by = ${viewerId} OR EXISTS (
        SELECT 1 FROM project_members visible_member
        WHERE visible_member.project_id = visible.id AND visible_member.user_id = ${viewerId}
      )
    )
  )`;
}

// Trash lists deleted projects, so ownProjectCondition's `deleted_at IS NULL`
// can never match here. Keep its ownership rule without that clause, so a
// member still sees and can restore projects they deleted themselves.
function ownTrashedProjectCondition(viewerId: string) {
  return sql`EXISTS (
    SELECT 1 FROM projects trashed
    WHERE trashed.id = ${projects.id} AND (
      trashed.created_by = ${viewerId} OR EXISTS (
        SELECT 1 FROM project_members trashed_member
        WHERE trashed_member.project_id = trashed.id AND trashed_member.user_id = ${viewerId}
      )
    )
  )`;
}

function ownIssueProjectCondition(viewerId: string) {
  return sql`EXISTS (
    SELECT 1 FROM projects visible
    WHERE visible.id = ${issues.projectId} AND visible.deleted_at IS NULL AND (
      visible.created_by = ${viewerId} OR EXISTS (
        SELECT 1 FROM project_members visible_member
        WHERE visible_member.project_id = visible.id AND visible_member.user_id = ${viewerId}
      )
    )
  )`;
}

export async function listProjects(workspaceId: string, viewerId?: string): Promise<Project[]> {
  if (viewerId) {
    const facts = await workspaceFacts(workspaceId, viewerId);
    if (!facts.role) return [];
  }
  const conditions = [eq(projects.workspaceId, workspaceId), isNull(projects.deletedAt)];
  if (viewerId && !(await seesAllTasks(workspaceId, viewerId))) {
    conditions.push(ownProjectCondition(viewerId));
  }
  return getDb()
    .select(projectColumns)
    .from(projects)
    .where(and(...conditions))
    .orderBy(projects.createdAt);
}

/** Writes obey the same rule as reads: a member outside a project cannot reach it by id (live or trashed). */
export async function assertSeesProject(workspaceId: string, idOrKey: string, viewerId: string): Promise<void> {
  const facts = await workspaceFacts(workspaceId, viewerId);
  if (!facts.role) throw new TacosError(`Project "${idOrKey}" not found`, 404);
  if (facts.seeAll || facts.ownerId === viewerId || facts.role === "admin") return;
  const raw = idOrKey.trim();
  const row = getDb()
    .select({ id: projects.id, createdBy: projects.createdBy, deletedAt: projects.deletedAt })
    .from(projects)
    .where(
      and(
        eq(projects.workspaceId, workspaceId),
        or(eq(projects.id, raw), sql`${projects.key} = ${raw.toUpperCase()} COLLATE NOCASE`)
      )
    )
    .get();
  if (!row) return;
  if (row.deletedAt) {
    if (row.createdBy === viewerId) return;
    const isMember = getDb()
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, row.id), eq(projectMembers.userId, viewerId)))
      .get();
    if (!isMember) throw new TacosError(`Project "${idOrKey}" not found`, 404);
    return;
  }
  if (!(await getProject(workspaceId, row.id, viewerId))) {
    throw new TacosError(`Project "${idOrKey}" not found`, 404);
  }
}

export async function assertSeesIssue(
  workspaceId: string,
  idOrIdentifier: string,
  viewerId?: string
): Promise<void> {
  if (!viewerId) return;
  const facts = await workspaceFacts(workspaceId, viewerId);
  if (!facts.role) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  if (facts.seeAll || facts.ownerId === viewerId || facts.role === "admin") return;
  const raw = idOrIdentifier.trim();
  const row = getDb()
    .select({ id: issues.id, projectId: issues.projectId })
    .from(issues)
    .where(
      and(
        eq(issues.workspaceId, workspaceId),
        or(eq(issues.id, raw), sql`${issues.identifier} = ${raw.toUpperCase()} COLLATE NOCASE`)
      )
    )
    .get();
  if (!row) return;
  try {
    await assertSeesProject(workspaceId, row.projectId, viewerId);
  } catch {
    throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  }
}

export type TrashedProject = Project & { deletedAt: string; issueCount: number };

export async function listTrashedProjects(workspaceId: string, viewerId?: string): Promise<TrashedProject[]> {
  const conditions = [eq(projects.workspaceId, workspaceId), isNotNull(projects.deletedAt)];
  if (viewerId && !(await seesAllTasks(workspaceId, viewerId))) {
    conditions.push(ownTrashedProjectCondition(viewerId));
  }
  const rows = await getDb()
    .select({
      ...projectColumns,
      deletedAt: projects.deletedAt,
      // Spelled out: inside a subquery drizzle prints ${projects.id} as a bare "id", which
      // SQLite resolves to issues.id, so every trashed project counted 0 tasks.
      issueCount: sql<number>`(SELECT COUNT(*) FROM issues WHERE issues.project_id = "projects"."id")`,
    })
    .from(projects)
    .where(and(...conditions))
    .orderBy(sql`${projects.deletedAt} DESC`);
  return rows.map((row) => ({ ...row, deletedAt: row.deletedAt!, issueCount: Number(row.issueCount) }));
}

export type TeamProject = Project & { role: "lead" | "member" };

// Projects the user created, plus projects holding an issue assigned to them or
// a comment they wrote — the "my projects" scope behind the sidebar's Projects list.
export async function listTeamProjects(workspaceId: string, userId: string): Promise<TeamProject[]> {
  const db = getDb();
  const [all, assigned, commented] = await Promise.all([
    db
      .select(projectColumns)
      .from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), isNull(projects.deletedAt)))
      .orderBy(projects.createdAt),
    db
      .select({ projectId: issues.projectId })
      .from(issues)
      .innerJoin(issueAssignees, eq(issueAssignees.issueId, issues.id))
      .where(
        and(
          eq(issues.workspaceId, workspaceId),
          eq(issueAssignees.userId, userId),
          isNull(issues.deletedAt)
        )
      ),
    db
      .select({ projectId: issues.projectId })
      .from(comments)
      .innerJoin(issues, eq(issues.id, comments.issueId))
      .where(and(eq(issues.workspaceId, workspaceId), eq(comments.authorId, userId))),
  ]);

  const involved = new Set([...assigned, ...commented].map((row) => row.projectId));
  const mine = all
    .filter((p) => p.createdBy === userId || involved.has(p.id))
    .map((p) => ({
      ...p,
      role: (p.createdBy === userId ? "lead" : "member") as TeamProject["role"],
    }));
  // Lead-first, otherwise creation order.
  return [...mine.filter((p) => p.role === "lead"), ...mine.filter((p) => p.role === "member")];
}

export type PersonProject = Project & { role: "owner" | "member" };

// A person's page shows the projects they created and the ones they were added to.
// A task or comment in a project they never joined is not the same thing as belonging
// to it, so unlike listTeamProjects this one asks project_members directly.
export async function listPersonProjects(
  workspaceId: string,
  userId: string
): Promise<PersonProject[]> {
  const rows = await getDb()
    .select({
      ...projectColumns,
      joined: sql<number>`EXISTS (
        SELECT 1 FROM project_members pm
        WHERE pm.project_id = ${projects.id} AND pm.user_id = ${userId}
      )`,
    })
    .from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), isNull(projects.deletedAt)))
    .orderBy(projects.createdAt);
  return rows
    .filter((row) => row.createdBy === userId || Number(row.joined) === 1)
    .map((row) => ({
      id: row.id,
      workspaceId: row.workspaceId,
      name: row.name,
      key: row.key,
      color: row.color,
      icon: row.icon,
      description: row.description,
      createdBy: row.createdBy,
      role: (row.createdBy === userId ? "owner" : "member") as PersonProject["role"],
    }))
    .sort((a, b) => (a.role === b.role ? 0 : a.role === "owner" ? -1 : 1));
}

// The sidebar's Favorites group: projects this user starred, newest star first.
// Trashed projects drop out of the list but keep their row, so un-trashing brings the
// star back.
export async function listFavoriteProjects(workspaceId: string, userId: string): Promise<Project[]> {
  const conditions = [
    eq(favorites.userId, userId),
    eq(projects.workspaceId, workspaceId),
    isNull(projects.deletedAt),
  ];
  // A star outlives access: unstar-raising still works, but the project stays hidden
  // while the owner keeps this member out of it.
  if (!(await seesAllTasks(workspaceId, userId))) {
    conditions.push(ownProjectCondition(userId));
  }
  return getDb()
    .select(projectColumns)
    .from(favorites)
    .innerJoin(projects, eq(projects.id, favorites.projectId))
    .where(and(...conditions))
    .orderBy(favorites.position,sql`${favorites.createdAt} DESC`);
}

export async function isFavoriteProject(workspaceId: string, userId: string, projectId: string) {
  const [row] = await getDb()
    .select({ projectId: favorites.projectId })
    .from(favorites)
    .where(and(eq(favorites.userId, userId), eq(favorites.projectId, projectId)))
    .limit(1);
  return Boolean(row);
}

// Starring is one control, so the caller never has to know the current state: it
// returns what the star ended up on.
export async function toggleFavoriteProject(
  workspaceId: string,
  userId: string,
  projectId: string
): Promise<boolean> {
  const db = getDb();
  const [project] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        eq(projects.id, projectId),
        eq(projects.workspaceId, workspaceId),
        isNull(projects.deletedAt)
      )
    )
    .limit(1);
  if (!project) throw new TacosError("Project not found", 404);

  const [existing] = await db
    .select({ projectId: favorites.projectId })
    .from(favorites)
    .where(and(eq(favorites.userId, userId), eq(favorites.projectId, projectId)))
    .limit(1);

  if (existing) {
    await db
      .delete(favorites)
      .where(and(eq(favorites.userId, userId), eq(favorites.projectId, projectId)));
    return false;
  }
  await db.insert(favorites).values({ userId, projectId, createdAt: nowIso() });
  return true;
}

// Issue identifiers still need a short uppercase prefix, but the UI no longer asks for
// one: take up to three letters of the first word ("Mobile App" → MOB) and de-duplicate.
export function deriveProjectKey(name: string, taken: Iterable<string>): string {
  const words = name
    .toUpperCase()
    .replace(/[^A-Z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((word) => /^[A-Z]/.test(word));
  const first = words[0] ?? "";
  const letters = (first.length >= 2 ? first : words.map((word) => word[0]).join("")).slice(0, 3);
  const base = /^[A-Z][A-Z0-9]$/.test(letters.slice(0, 2)) ? letters : "PRJ";
  const used = new Set(taken);
  let key = base;
  for (let n = 2; used.has(key); n++) key = `${base}${n}`;
  return key;
}

function chosenProjectKey(key: string | undefined, taken: string[]): string | null {
  if (key === undefined || key === "") return null;
  const value = key.trim().toUpperCase();
  const problem = projectKeyError(value);
  if (problem) throw new TacosError(problem);
  if (taken.some((other) => other.toUpperCase() === value)) throw new TacosError("Another project already uses this prefix");
  return value;
}

// `createdBy` is null when an agent creates a project with no signed-in person behind
// it (the local stdio MCP server). Such a project has no lead; the workspace owner can
// still trash it.
export async function createProject(input: {
  workspaceId: string;
  name: string;
  description?: string;
  createdBy: string | null;
  /** The task prefix the person chose (design-final p08/02); derived from the name when absent. */
  key?: string;
}, setup?: { doc: string; icon: string | null; color: string; initialize: (id: string) => void }): Promise<Project> {
  const name = input.name.trim();
  if (!name) throw new TacosError("Project name is required");
  const db = getDb();
  const record = db.transaction((tx) => {
    const siblings = tx
      .select({ key: projects.key, color: projects.color })
      .from(projects)
      .where(eq(projects.workspaceId, input.workspaceId))
      .all();

    // Least-used palette entry wins, so a workspace of many projects stays colourful
    // rather than repeating one hue.
    let color = PROJECT_COLORS[0];
    let colorCount = Number.MAX_SAFE_INTEGER;
    const counts = new Map<string, number>();
    for (const sibling of siblings) {
      counts.set(sibling.color, (counts.get(sibling.color) ?? 0) + 1);
    }
    for (const option of PROJECT_COLORS) {
      const used = counts.get(option) ?? 0;
      if (used < colorCount) {
        color = option;
        colorCount = used;
      }
    }

    const row = {
      id: crypto.randomUUID(),
      workspaceId: input.workspaceId,
      name,
      key: chosenProjectKey(input.key, siblings.map((sibling) => sibling.key)) ?? deriveProjectKey(name, siblings.map((sibling) => sibling.key)),
      color: setup?.color ?? color,
      icon: setup?.icon ?? null,
      description: (input.description ?? "").trim().slice(0, 500),
      createdBy: input.createdBy,
      createdAt: nowIso(),
    };
    if (setup) {
      tx.insert(projects).values({ ...row, doc: setup.doc }).run();
      setup.initialize(row.id);
    } else {
      tx.insert(projects).values(row).run();
    }
    return row;
  }, { behavior: "immediate" });
  // U-11: the project's creator follows it and its creation lands in Activity.
  if (input.createdBy) {
    await followObjectCreator(input.workspaceId, "project", record.id, input.createdBy);
    await recordActivity({
      workspaceId: input.workspaceId,
      objectType: "project",
      objectId: record.id,
      type: "project_created",
      data: { title: record.name },
      actor: await userActor(input.createdBy),
      projectId: record.id,
      ownerId: input.createdBy,
      visibility: "project",
    });
  }
  return record;
}

// Deleting is reversible: the project (and with it its issues) leaves every list
// until it is restored or purged from the trash. Only the person who made the
// project gets to decide that — everyone else can still work in it.
// The project's creator, or the workspace owner, may delete it. The owner already
// answers for the whole team, so a project left behind by a member must not become a
// row in Trash that nobody can ever clear.
async function assertProjectOwner(workspaceId: string, projectId: string, userId: string) {
  const project = await findProjectById(workspaceId, projectId);
  if (!project) throw new TacosError("Project not found", 404);
  const facts = await workspaceFacts(workspaceId, userId);
  if (!facts.role) throw new TacosError("Project not found", 404);
  if (project.createdBy === userId || facts.ownerId === userId || facts.role === "admin") return;
  throw new TacosError("Only the project lead or a workspace admin can delete or restore this project", 403);
}

export async function trashProject(workspaceId: string, projectId: string, userId: string) {
  await assertProjectOwner(workspaceId, projectId, userId);
  await getDb()
    .update(projects)
    .set({ deletedAt: nowIso() })
    .where(
      and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId), isNull(projects.deletedAt))
    );
}

export async function restoreProject(workspaceId: string, projectId: string, userId: string) {
  await assertProjectOwner(workspaceId, projectId, userId);
  const db=getDb();
  db.transaction(()=>{
  const cleanup=db.$client.prepare("SELECT id FROM maintenance_jobs WHERE id=? AND (state='running' OR completed>0)").get(`project:${projectId}`);
  if(cleanup)throw new TacosError("Permanent cleanup has started. This project can no longer be restored.",409);
  db.update(projects).set({deletedAt:null}).where(and(eq(projects.workspaceId,workspaceId),eq(projects.id,projectId))).run();
  });

}

// The identifier prefix stays put, so "TEST-3" keeps its number across a rename.
export async function updateProject(
  workspaceId: string,
  projectId: string,
  patch: { name?: string; description?: string; doc?: string; color?: string; icon?: string | null },
  viewerId?: string,
  opts?: { forceNewHistory?: boolean; activityActor?: ActivityActor }
): Promise<Project> {
  if (viewerId) {
    const access = await getOverviewAccess(workspaceId, projectId, viewerId);
    if (!access.canEdit) {
      throw new TacosError(patch.doc !== undefined ? "You cannot edit this project overview" : "You cannot edit this project", 403);
    }
  }
  const next: Partial<typeof projects.$inferInsert> = {};
  let docEdit: { before: string; after: string } | null = null;
  if (patch.name != null) {
    const trimmed = patch.name.trim();
    if (!trimmed) throw new TacosError("Project name is required");
    if (trimmed.length > 50) throw new TacosError("Project name must be at most 50 characters");
    next.name = trimmed;
  }
  if (patch.description != null) {
    next.description = patch.description.trim().slice(0, 500);
  }
  if (patch.doc != null) {
    if (patch.doc.length > 50_000) throw new TacosError("Document is too long (50k characters max)");
    const [current] = await getDb()
      .select({ doc: projects.doc })
      .from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId)))
      .limit(1);
    const before = current?.doc ?? "";
    if (patch.doc !== before) {
      next.doc = patch.doc;
      docEdit = { before, after: patch.doc };
    }
  }
  if (patch.color != null) {
    if (!PROJECT_COLORS.includes(patch.color)) throw new TacosError("Unknown project color");
    next.color = patch.color;
  }
  if (patch.icon !== undefined) {
    // Same rule as a document's page icon: one emoji, or null to fall back to the cube.
    const icon = patch.icon?.trim() ?? "";
    if (icon.length > 8) throw new TacosError("Pick a single emoji as the project icon");
    next.icon = icon || null;
  }
  if (Object.keys(next).length === 0) {
    const unchanged = await findProjectById(workspaceId, projectId);
    if (!unchanged) throw new TacosError("Project not found", 404);
    return unchanged;
  }
  const db = getDb();
  await db
    .update(projects)
    .set(next)
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId)));
  if (docEdit && viewerId) {
    try {
      await recordDocEdit(projectId, viewerId, docEdit.before, docEdit.after, opts?.forceNewHistory);
    } catch (err) {
      // History must never block the document save itself.
      console.error("[updateProject] failed to record doc edit:", err);
    }
  }
  const updated = await findProjectById(workspaceId, projectId);
  if (!updated) throw new TacosError("Project not found", 404);
  if (viewerId && (next.name !== undefined || next.description !== undefined || next.icon !== undefined)) {
    await recordActivity({
      workspaceId,
      objectType: "project",
      objectId: projectId,
      type: next.name !== undefined ? "project_renamed" : "project_updated",
      data: { title: updated.name },
      actor: opts?.activityActor ?? (await userActor(viewerId)),
      projectId,
      ownerId: updated.createdBy,
      visibility: "project",
    });
  } else if (docEdit && viewerId) {
    // Debounce overview body edits in the project activity stream (one entry per actor per 10 min).
    try {
      const actor = opts?.activityActor ?? (await userActor(viewerId));
      const since = new Date(Date.now() - 10 * 60_000).toISOString();
      const actorMatch = actor.kind === "key" ? eq(events.agentActor, actor.label) : eq(events.actorId, viewerId);
      const [recent] = await getDb()
        .select({ id: events.id })
        .from(events)
        .where(
          and(
            eq(events.objectType, "project"),
            eq(events.objectId, projectId),
            eq(events.type, "overview_edited"),
            actorMatch,
            gte(events.createdAt, since)
          )
        )
        .limit(1);
      if (!recent) {
        await recordActivity({
          workspaceId,
          objectType: "project",
          objectId: projectId,
          type: "overview_edited",
          data: { title: updated.name },
          actor,
          projectId,
          ownerId: updated.createdBy,
          visibility: "project",
        });
      }
    } catch {
      // Activity errors never block overview edits.
    }
  }
  return updated;
}

async function findProjectById(workspaceId: string, projectId: string): Promise<Project | null> {
  const [row] = await getDb()
    .select(projectColumns)
    .from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId)))
    .limit(1);
  return row ?? null;
}

// --- project Overview access ---

export type OverviewRole = "view" | "comment" | "edit";

export type OverviewAccess = {
  canView: boolean;
  canComment: boolean;
  canEdit: boolean;
  // Who may hand the Overview to somebody else: the project creator and workspace admins.
  manage: boolean;
  role: OverviewRole | null;
};

const NO_OVERVIEW_ACCESS: OverviewAccess = {
  canView: false,
  canComment: false,
  canEdit: false,
  manage: false,
  role: null,
};

export type ProjectAccess = OverviewAccess & {
  projectId: string | null;
  /** True when the user can create/edit/delete tasks, project docs, artifacts, milestones, and project notes. */
  canEditWork: boolean;
  /** True when a specific project_grants row explicitly set the user's role. */
  explicitGrant: boolean;
};

const NO_PROJECT_ACCESS: ProjectAccess = {
  ...NO_OVERVIEW_ACCESS,
  projectId: null,
  canEditWork: false,
  explicitGrant: false,
};

/**
 * Single source of truth for all project permissions (Overview, Tasks, Project Docs,
 * Artifacts, Message Board, Milestones, Project Notes). Always canonicalizes `idOrKey`
 * to `project.id` before consulting `project_grants` and `project_members`.
 */
export async function getProjectAccess(
  workspaceId: string,
  idOrKey: string,
  viewerId: string
): Promise<ProjectAccess> {
  const project = await findProjectRow(workspaceId, idOrKey);
  if (!project) return NO_PROJECT_ACCESS;
  const facts = await workspaceFacts(workspaceId, viewerId);
  if (!facts.role) return NO_PROJECT_ACCESS;
  if (
    project.createdBy === viewerId ||
    facts.ownerId === viewerId ||
    facts.role === "admin"
  ) {
    return {
      projectId: project.id,
      canView: true,
      canComment: true,
      canEdit: true,
      canEditWork: true,
      manage: true,
      role: "edit",
      explicitGrant: false,
    };
  }
  const [grant] = await getDb()
    .select({ role: projectGrants.role })
    .from(projectGrants)
    .where(and(eq(projectGrants.projectId, project.id), eq(projectGrants.userId, viewerId)))
    .limit(1);
  if (grant) {
    const role = normalizeOverviewRole(grant.role);
    return {
      projectId: project.id,
      canView: true,
      canComment: role !== "view",
      canEdit: role === "edit",
      canEditWork: role === "edit",
      manage: false,
      role,
      explicitGrant: true,
    };
  }
  if (facts.seeAll) {
    return {
      projectId: project.id,
      canView: true,
      canComment: true,
      canEdit: false,
      canEditWork: true,
      manage: false,
      role: "comment",
      explicitGrant: false,
    };
  }
  const [membership] = await getDb()
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, project.id), eq(projectMembers.userId, viewerId)))
    .limit(1);
  if (membership) {
    return {
      projectId: project.id,
      canView: true,
      canComment: true,
      canEdit: false,
      canEditWork: true,
      manage: false,
      role: "comment",
      explicitGrant: false,
    };
  }
  return NO_PROJECT_ACCESS;
}

export async function assertProjectAccess(
  workspaceId: string,
  idOrKey: string,
  viewerId: string,
  level: "view" | "comment" | "edit" | "overview_edit" | "manage"
): Promise<ProjectAccess> {
  const access = await getProjectAccess(workspaceId, idOrKey, viewerId);
  if (!access.canView || !access.projectId) {
    throw new TacosError(`Project "${idOrKey}" not found`, 404);
  }
  if (level === "comment" && !access.canComment) {
    throw new TacosError("You only have read-only access to this project", 403);
  }
  if (level === "edit" && !access.canEditWork) {
    throw new TacosError("You need edit access on this project to make changes", 403);
  }
  if (level === "overview_edit" && !access.canEdit) {
    throw new TacosError("You cannot edit this project overview", 403);
  }
  if (level === "manage" && !access.manage) {
    throw new TacosError("Only the project lead or a workspace admin can do that", 403);
  }
  return access;
}

export async function getOverviewAccess(
  workspaceId: string,
  projectId: string,
  viewerId: string
): Promise<OverviewAccess> {
  const { canView, canComment, canEdit, manage, role } = await getProjectAccess(
    workspaceId,
    projectId,
    viewerId
  );
  return { canView, canComment, canEdit, manage, role };
}

function normalizeOverviewRole(stored: string): OverviewRole {
  return stored === "edit" ? "edit" : stored === "view" ? "view" : "comment";
}

export type OverviewGrant = {
  userId: string;
  displayName: string;
  avatar: string | null;
  role: OverviewRole;
};

export async function listOverviewGrants(
  workspaceId: string,
  projectId: string
): Promise<OverviewGrant[]> {
  const rows = await getDb()
    .select({
      userId: projectGrants.userId,
      displayName: users.displayName,
      avatar: users.avatar,
      role: projectGrants.role,
    })
    .from(projectGrants)
    .innerJoin(projects, and(eq(projects.id, projectGrants.projectId), eq(projects.workspaceId, workspaceId), isNull(projects.deletedAt)))
    .innerJoin(users, eq(users.id, projectGrants.userId))
    .where(eq(projectGrants.projectId, projectId))
    .orderBy(projectGrants.createdAt);
  return rows.map((row) => ({
    ...row,
    role: normalizeOverviewRole(row.role),
  }));
}

export async function setOverviewGrant(
  workspaceId: string,
  projectId: string,
  actorId: string,
  userId: string,
  role: OverviewRole
) {
  const access = await getProjectAccess(workspaceId, projectId, actorId);
  if (!access.manage || !access.projectId) throw new TacosError("Only the project owner can share the overview", 403);
  if (role !== "view" && role !== "comment" && role !== "edit") {
    throw new TacosError("Unknown permission");
  }
  const project = await findProjectRow(workspaceId, access.projectId);
  if (!project) throw new TacosError("Project not found", 404);
  if (project.createdBy === userId) return;
  const targetFacts = await workspaceFacts(workspaceId, userId);
  if (!targetFacts.role) throw new TacosError("Only workspace members can be invited to the overview");
  if (targetFacts.ownerId === userId || targetFacts.role === "admin") {
    throw new TacosError("Workspace admins always have full access to every project", 400);
  }
  const createdAt = nowIso();
  getDb().transaction((tx) => {
    tx.insert(projectMembers).values({ projectId: project.id, userId, createdAt }).onConflictDoNothing().run();
    tx.insert(projectGrants)
      .values({ projectId: project.id, userId, role, createdAt })
      .onConflictDoUpdate({ target: [projectGrants.projectId, projectGrants.userId], set: { role } })
      .run();
  });
  await notifyProjectCollabChanged(workspaceId, project.id);
}

// Membership makes the project discoverable when workspace-wide task visibility
// is off. The grant controls view/comment/edit across the whole project. Commit both together.
export async function setProjectCollaborator(
  workspaceId: string, projectId: string, actorId: string, userId: string, role: OverviewRole | null
) {
  const access = await getProjectAccess(workspaceId, projectId, actorId);
  if (!access.manage || !access.projectId) throw new TacosError("Only the project owner can change access", 403);
  const project = await findProjectRow(workspaceId, access.projectId);
  if (!project) throw new TacosError("Project not found", 404);
  if (project.createdBy === userId) throw new TacosError("The project lead cannot be removed");
  if (role !== null && role !== "view" && role !== "comment" && role !== "edit") {
    throw new TacosError("Unknown permission");
  }
  const targetFacts = await workspaceFacts(workspaceId, userId);
  if (role !== null && !targetFacts.role) throw new TacosError("Only workspace members can join a project");
  if (targetFacts.role && (targetFacts.ownerId === userId || targetFacts.role === "admin")) {
    throw new TacosError("Workspace admins always have full access to every project", 400);
  }
  const db = getDb();
  db.transaction((tx) => {
    if (role === null) {
      tx.delete(projectGrants).where(and(eq(projectGrants.projectId, project.id), eq(projectGrants.userId, userId))).run();
      tx.delete(projectMembers).where(and(eq(projectMembers.projectId, project.id), eq(projectMembers.userId, userId))).run();
      return;
    }
    const createdAt = nowIso();
    tx.insert(projectMembers).values({ projectId: project.id, userId, createdAt }).onConflictDoNothing().run();
    tx.insert(projectGrants).values({ projectId: project.id, userId, createdAt, role })
      .onConflictDoUpdate({ target: [projectGrants.projectId, projectGrants.userId], set: { role } }).run();
  });
  await notifyProjectCollabChanged(workspaceId, project.id);
}

export async function removeOverviewGrant(
  workspaceId: string,
  projectId: string,
  actorId: string,
  userId: string
) {
  const access = await getProjectAccess(workspaceId, projectId, actorId);
  if (!access.manage || !access.projectId) throw new TacosError("Only the project owner can change access", 403);
  const db = getDb();
  db.transaction((tx) => {
    tx.delete(projectGrants)
      .where(and(eq(projectGrants.projectId, access.projectId!), eq(projectGrants.userId, userId)))
      .run();
    tx.delete(projectMembers)
      .where(and(eq(projectMembers.projectId, access.projectId!), eq(projectMembers.userId, userId)))
      .run();
  });
  await notifyProjectCollabChanged(workspaceId, access.projectId);
}

export type OverviewComment = {
  id: string;
  body: string;
  createdAt: string;
  quote: string | null;
  occurrence: number;
  author: Assignee | null;
  reactions: ReactionSummary[];
};

export async function listOverviewComments(
  workspaceId: string,
  projectId: string,
  viewerId?: string
): Promise<OverviewComment[]> {
  const rows = await getDb()
    .select({
      id: overviewComments.id,
      body: overviewComments.body,
      createdAt: overviewComments.createdAt,
      quote: overviewComments.quote,
      occurrence: overviewComments.occurrence,
      authorId: users.id,
      username: users.username,
      displayName: users.displayName,
      avatar: users.avatar,
    })
    .from(overviewComments)
    .innerJoin(projects, and(eq(projects.id, overviewComments.projectId), eq(projects.workspaceId, workspaceId), isNull(projects.deletedAt)))
    .leftJoin(users, eq(users.id, overviewComments.authorId))
    .where(eq(overviewComments.projectId, projectId))
    .orderBy(overviewComments.createdAt);
  const reactionsMap = listEntityReactionsMap(
    "overview_comment",
    rows.map((r) => r.id),
    viewerId
  );
  return rows.map((row) => ({
    id: row.id,
    body: row.body,
    createdAt: row.createdAt,
    quote: row.quote ?? null,
    occurrence: row.occurrence ?? 1,
    author: row.authorId
      ? {
          id: row.authorId,
          username: row.username ?? "",
          displayName: row.displayName ?? "",
          avatar: row.avatar ?? null,
        }
      : null,
    reactions: reactionsMap.get(row.id) ?? [],
  }));
}

export async function addOverviewComment(
  workspaceId: string,
  projectId: string,
  viewerId: string,
  body: string,
  anchor?: { quote: string; occurrence: number },
  reply = false
): Promise<OverviewComment[]> {
  const access = await getOverviewAccess(workspaceId, projectId, viewerId);
  if (!access.canComment) throw new TacosError("You cannot comment on this overview", 403);
  const text = body.trim();
  if (!text) throw new TacosError("Comment cannot be empty");
  if (text.length > 5_000) throw new TacosError("Comment is too long (5k characters max)");
  const quote = (anchor?.quote.trim() ?? "").slice(0, 1_000);
  const occurrence = quote ? Math.max(1, Math.floor(anchor?.occurrence ?? 1)) : 1;
  const participants = reply === true && quote
    ? await getDb().selectDistinct({ id: overviewComments.authorId }).from(overviewComments)
      .where(and(eq(overviewComments.projectId, projectId), eq(overviewComments.quote, quote), eq(overviewComments.occurrence, occurrence)))
    : [];
  const commentId = crypto.randomUUID();
  await getDb().insert(overviewComments).values({
    id: commentId,
    projectId,
    authorId: viewerId,
    body: text,
    quote: quote || null,
    occurrence,
    createdAt: nowIso(),
  });
  // U-11: commenting on the Overview follows the project and shows in Activity.
  await autoFollow(workspaceId, viewerId, "project", projectId, "comment");
  const [projectRow] = await getDb()
    .select({ name: projects.name, createdBy: projects.createdBy })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  const actor = await userActor(viewerId);
  if (projectRow) {
    const targets = new Set(await watcherIds(workspaceId, "project", projectId));
    for (const { id } of participants) {
      if (id !== viewerId && !targets.has(id) &&
          !(await watchState(workspaceId, id, "project", projectId)).muted) targets.add(id);
    }
    targets.delete(viewerId);
    for (const userId of targets) {
      if (!(await workspaceFacts(workspaceId, userId)).role ||
          !(await memberSeesProject(workspaceId, projectId, userId)) ||
          !(await getOverviewAccess(workspaceId, projectId, userId)).canView) continue;
      await notify({
        workspaceId, userId, issueId: "", type: "project_commented", body: "",
        data: { actorName: actor.displayName, title: projectRow.name, projectId, commentId },
      });
    }
  }
  await recordActivity({
    workspaceId,
    objectType: "project",
    objectId: projectId,
    type: "project_commented",
    data: { title: projectRow?.name ?? "", commentId, preview: text.slice(0, 160) },
    actor,
    projectId,
    ownerId: projectRow?.createdBy ?? null,
    visibility: "project",
  });
  return listOverviewComments(workspaceId, projectId, viewerId);
}

export async function editOverviewComment(
  workspaceId: string,
  projectId: string,
  viewerId: string,
  commentId: string,
  body: string,
): Promise<OverviewComment[]> {
  const access = await getOverviewAccess(workspaceId, projectId, viewerId);
  if (!access.canComment) throw new TacosError("You cannot comment on this overview", 403);
  const db = getDb();
  const text = body.trim();
  if (!text || text.length > 5_000) throw new TacosError("Enter between 1 and 5000 characters", 400);
  const match = and(eq(overviewComments.projectId, projectId), eq(overviewComments.id, commentId));
  const row = db.select({ author: overviewComments.authorId }).from(overviewComments).where(match).get();
  if (!row) throw new TacosError("Comment not found", 404);
  if (row.author !== viewerId) throw new TacosError("Only the author can edit this comment", 403);
  // Keep the original time and anchor. This is an edit, not another post.
  db.update(overviewComments).set({ body: text })
    .where(and(match, eq(overviewComments.authorId, viewerId))).run();
  return listOverviewComments(workspaceId, projectId, viewerId);
}

export async function removeOverviewComment(
  workspaceId: string,
  projectId: string,
  viewerId: string,
  commentId: string
): Promise<OverviewComment[]> {
  const access = await getOverviewAccess(workspaceId, projectId, viewerId);
  if (!access.canView) throw new TacosError("You cannot access this overview", 403);
  const [row] = await getDb()
    .select({ projectId: overviewComments.projectId, authorId: overviewComments.authorId })
    .from(overviewComments)
    .where(eq(overviewComments.id, commentId))
    .limit(1);
  if (!row || row.projectId !== projectId) throw new TacosError("Comment not found", 404);
  // The author can take back their own words; managing the overview covers everyone else's.
  if (row.authorId !== viewerId && !access.manage) {
    throw new TacosError("You cannot delete this comment", 403);
  }
  await getDb().delete(overviewComments).where(eq(overviewComments.id, commentId));
  return listOverviewComments(workspaceId, projectId, viewerId);
}

export async function toggleOverviewCommentReaction(
  workspaceId: string,
  projectId: string,
  viewerId: string,
  commentId: string,
  emoji: string,
  options: { actorName?: string; isAgent?: boolean } = {}
): Promise<OverviewComment[]> {
  const access = await getProjectAccess(workspaceId, projectId, viewerId);
  if (!access.canView || !access.projectId) throw new TacosError("You cannot access this overview", 403);
  if (!access.canComment) throw new TacosError("You only have read-only access to this project", 403);
  const [row] = await getDb()
    .select({ id: overviewComments.id, projectId: overviewComments.projectId })
    .from(overviewComments)
    .where(eq(overviewComments.id, commentId))
    .limit(1);
  if (!row || row.projectId !== access.projectId) throw new TacosError("Comment not found", 404);
  toggleEntityReaction({
    workspaceId,
    targetType: "overview_comment",
    targetId: commentId,
    emoji,
    actor: options.isAgent
      ? { userId: viewerId, actorName: options.actorName ?? "Agent", isAgent: true }
      : { userId: viewerId },
  });
  return listOverviewComments(workspaceId, access.projectId, viewerId);
}

// --- Overview edit history ---

export type OverviewDocEdit = {
  id: string;
  createdAt: string;
  added: number;
  removed: number;
  // Concrete lines for the History panel, clipped so a giant rewrite does not ship the
  // whole document to the browser. `added`/`removed` keep the real totals.
  addedLines: string[];
  removedLines: string[];
  /** Human-readable plain-text summary of the primary changed heading or paragraph. */
  summary: string;
  author: Assignee | null;
};

// Edits by the same author within a few minutes are folded into one row so a typing
// session reads as a single History entry instead of one per debounce save.
async function recordDocEdit(
  projectId: string,
  userId: string,
  before: string,
  after: string,
  forceNew = false
) {
  const db = getDb();
  const now = nowIso();
  const [latest] = await db
    .select({ id: overviewDocEdits.id, userId: overviewDocEdits.userId, createdAt: overviewDocEdits.createdAt })
    .from(overviewDocEdits)
    .where(eq(overviewDocEdits.projectId, projectId))
    .orderBy(desc(overviewDocEdits.createdAt))
    .limit(1);
  const isSameSession =
    !forceNew &&
    latest &&
    latest.userId === userId &&
    Date.parse(now) - Date.parse(latest.createdAt) < 5 * 60_000;
  if (isSameSession) {
    await db
      .update(overviewDocEdits)
      .set({ docAfter: after, createdAt: now })
      .where(eq(overviewDocEdits.id, latest.id));
  } else {
    await db.insert(overviewDocEdits).values({
      id: crypto.randomUUID(),
      projectId,
      userId,
      docBefore: before,
      docAfter: after,
      createdAt: now,
    });
  }
  // Keep only the newest 100 rows per project. (Bare `OFFSET` is not valid SQLite —
  // it needs a LIMIT — so pick the keepers and delete the rest.)
  const keep = await db
    .select({ id: overviewDocEdits.id })
    .from(overviewDocEdits)
    .where(eq(overviewDocEdits.projectId, projectId))
    .orderBy(desc(overviewDocEdits.createdAt))
    .limit(100);
  if (keep.length >= 100) {
    await db
      .delete(overviewDocEdits)
      .where(
        and(
          eq(overviewDocEdits.projectId, projectId),
          notInArray(overviewDocEdits.id, keep.map((row) => row.id))
        )
      );
  }
}

// Multiset line compare: good enough for a "±N lines" history badge, and it doesn't
// care about reordering the way a sequential diff would.
const MAX_DIFF_LINES = 8;
const MAX_DIFF_LINE_CHARS = 160;

function lineDiff(before: string, after: string): {
  added: number;
  removed: number;
  addedLines: string[];
  removedLines: string[];
} {
  const tally = (doc: string) => {
    const counts = new Map<string, number>();
    for (const line of doc.split("\n")) counts.set(line, (counts.get(line) ?? 0) + 1);
    return counts;
  };
  const a = tally(before);
  const b = tally(after);
  // Lines that occur more often on one side than the other are the changed ones. Walking
  // in document order keeps the panel's diff readable.
  const extra = (lines: string[], other: Map<string, number>) => {
    const seen = new Map<string, number>();
    const out: string[] = [];
    for (const line of lines) {
      const n = (seen.get(line) ?? 0) + 1;
      seen.set(line, n);
      if (n > (other.get(line) ?? 0)) out.push(line);
    }
    return out;
  };
  const clip = (lines: string[]) =>
    lines
      .slice(0, MAX_DIFF_LINES)
      .map((line) => (line.length > MAX_DIFF_LINE_CHARS ? `${line.slice(0, MAX_DIFF_LINE_CHARS - 1)}…` : line));
  const addedLines = extra(after.split("\n"), a);
  const removedLines = extra(before.split("\n"), b);
  return {
    added: addedLines.length,
    removed: removedLines.length,
    addedLines: clip(addedLines),
    removedLines: clip(removedLines),
  };
}

function summarizeDiffLines(addedLines: string[], removedLines: string[]): string {
  const clean = (line: string) =>
    line
      .replace(/^\s*#{1,6}\s+/, "")
      .replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/, "")
      .replace(/^\s*\d+\.\s+/, "")
      .replace(/^\s*>\s+/, "")
      .replace(/[*_`~]/g, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .trim();
  const preferred = [...addedLines, ...removedLines].map(clean).find((line) => line.length >= 2);
  if (!preferred) return "";
  return preferred.length > 90 ? `${preferred.slice(0, 89)}…` : preferred;
}

export async function listOverviewDocEdits(
  workspaceId: string,
  projectId: string
): Promise<OverviewDocEdit[]> {
  const rows = await getDb()
    .select({
      id: overviewDocEdits.id,
      docBefore: overviewDocEdits.docBefore,
      docAfter: overviewDocEdits.docAfter,
      createdAt: overviewDocEdits.createdAt,
      authorId: users.id,
      username: users.username,
      displayName: users.displayName,
      avatar: users.avatar,
    })
    .from(overviewDocEdits)
    .innerJoin(projects, and(eq(projects.id, overviewDocEdits.projectId), eq(projects.workspaceId, workspaceId), isNull(projects.deletedAt)))
    .leftJoin(users, eq(users.id, overviewDocEdits.userId))
    .where(eq(overviewDocEdits.projectId, projectId))
    .orderBy(desc(overviewDocEdits.createdAt))
    .limit(100);
  return rows.map((row) => {
    const diff = lineDiff(row.docBefore, row.docAfter);
    return {
      id: row.id,
      createdAt: row.createdAt,
      ...diff,
      summary: summarizeDiffLines(diff.addedLines, diff.removedLines),
      author: row.authorId
        ? {
            id: row.authorId,
            username: row.username ?? "",
            displayName: row.displayName ?? "",
            avatar: row.avatar ?? null,
          }
        : null,
    };
  });
}

export async function getOverviewDocEditDiff(
  workspaceId: string,
  projectId: string,
  editId: string,
  viewerId: string
): Promise<{ before: string; after: string }> {
  const access = await getOverviewAccess(workspaceId, projectId, viewerId);
  if (!access.canView) throw new TacosError("You cannot view this overview", 403);
  const [row] = await getDb()
    .select({ docBefore: overviewDocEdits.docBefore, docAfter: overviewDocEdits.docAfter })
    .from(overviewDocEdits)
    .innerJoin(
      projects,
      and(eq(projects.id, overviewDocEdits.projectId), eq(projects.workspaceId, workspaceId), isNull(projects.deletedAt))
    )
    .where(and(eq(overviewDocEdits.projectId, projectId), eq(overviewDocEdits.id, editId)))
    .limit(1);
  if (!row) throw new TacosError("History entry not found", 404);
  return { before: row.docBefore, after: row.docAfter };
}

// Undo an entry by writing its "before" text back as a new edit. It goes through the
// normal update path, so the same canEdit check and history recording apply.
export async function restoreOverviewDocEdit(
  workspaceId: string,
  projectId: string,
  editId: string,
  viewerId: string
): Promise<string> {
  const access = await getOverviewAccess(workspaceId, projectId, viewerId);
  if (!access.canEdit) throw new TacosError("You cannot edit this overview", 403);
  const [row] = await getDb()
    .select({ docBefore: overviewDocEdits.docBefore })
    .from(overviewDocEdits)
    .where(and(eq(overviewDocEdits.projectId, projectId), eq(overviewDocEdits.id, editId)))
    .limit(1);
  if (!row) throw new TacosError("History entry not found", 404);
  await updateProject(workspaceId, projectId, { doc: row.docBefore }, viewerId, {
    // A restore is its own act, not more typing: keep it visible in the list even when
    // the same person edited a moment ago.
    forceNewHistory: true,
  });
  return row.docBefore;
}

export async function markDocEditsSeen(workspaceId: string, projectId: string, userId: string): Promise<void> {
  const access = await getOverviewAccess(workspaceId, projectId, userId);
  if (!access.canView) throw new TacosError("You cannot access this overview", 403);
  const now = nowIso();
  await getDb()
    .insert(overviewDocEditViews)
    .values({ projectId, userId, seenAt: now })
    .onConflictDoUpdate({
      target: [overviewDocEditViews.projectId, overviewDocEditViews.userId],
      set: { seenAt: now },
    });
}

// Others' edits made since this viewer last opened History; no row yet means they have
// never looked, so everything by other people is new to them.
export async function countUnseenDocEdits(workspaceId: string, projectId: string, userId: string): Promise<number> {
  const access = await getOverviewAccess(workspaceId, projectId, userId);
  if (!access.canView) return 0;
  const db = getDb();
  const [view] = await db
    .select({ seenAt: overviewDocEditViews.seenAt })
    .from(overviewDocEditViews)
    .where(and(eq(overviewDocEditViews.projectId, projectId), eq(overviewDocEditViews.userId, userId)))
    .limit(1);
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(overviewDocEdits)
    .where(
      and(
        eq(overviewDocEdits.projectId, projectId),
        ne(overviewDocEdits.userId, userId),
        view ? gt(overviewDocEdits.createdAt, view.seenAt) : undefined
      )
    );
  const [comments] = await db.select({ n: sql<number>`count(*)` }).from(overviewComments)
    .where(and(eq(overviewComments.projectId, projectId), ne(overviewComments.authorId, userId),
      isNotNull(overviewComments.quote), view ? gt(overviewComments.createdAt, view.seenAt) : undefined));
  return Number(row?.n ?? 0) + Number(comments?.n ?? 0);
}

export type ProjectMember = {
  id: string;
  username: string;
  displayName: string;
  avatar: string | null;
  role: "lead" | "member";
};

// Call with projects already resolved in the viewer's workspace and visibility scope.
export async function listProjectMemberRosters(visibleProjects: readonly Pick<Project, "id" | "createdBy">[]) {
  const rosters = new Map<string, ProjectMember[]>();
  if (visibleProjects.length === 0) return rosters;
  const db = getDb();
  const profile = { id: users.id, username: users.username, displayName: users.displayName, avatar: users.avatar };
  const leadIds = [...new Set(visibleProjects.flatMap(({ createdBy }) => createdBy ? [createdBy] : []))];
  const leads = new Map<string, Omit<ProjectMember, "role">>();
  for (let start = 0; start < leadIds.length; start += 500) {
    const rows = await db.select(profile).from(users).where(inArray(users.id, leadIds.slice(start, start + 500)));
    for (const row of rows) leads.set(row.id, row);
  }
  const leadByProject = new Map(visibleProjects.map(({ id, createdBy }) => [id, createdBy]));
  for (const { id, createdBy } of visibleProjects) {
    const lead = createdBy ? leads.get(createdBy) : undefined;
    rosters.set(id, lead ? [{ ...lead, role: "lead" }] : []);
  }
  const ids = [...rosters.keys()];
  for (let start = 0; start < ids.length; start += 500) {
    const rows = await db.select({ projectId: projectMembers.projectId, ...profile })
      .from(projectMembers).innerJoin(users, eq(users.id, projectMembers.userId))
      .where(inArray(projectMembers.projectId, ids.slice(start, start + 500)))
      .orderBy(projectMembers.createdAt, users.id);
    for (const { projectId, ...person } of rows) {
      if (person.id !== leadByProject.get(projectId)) rosters.get(projectId)?.push({ ...person, role: "member" });
    }
  }
  return rosters;
}

// The creator is always the lead and is listed first.
export async function listProjectMembers(workspaceId: string, projectId: string): Promise<ProjectMember[]> {
  const project = await getProject(workspaceId, projectId);
  if (!project) return [];
  return (await listProjectMemberRosters([project])).get(projectId) ?? [];
}

async function requireProjectMembershipManager(workspaceId: string, projectId: string, actorId: string) {
  const project = await getProject(workspaceId, projectId);
  if (!project) throw new TacosError("Project not found", 404);
  const facts = await workspaceFacts(workspaceId, actorId);
  if (!facts.role || (project.createdBy !== actorId && facts.role !== "admin" && facts.ownerId !== actorId)) {
    throw new TacosError("Only the project lead or a workspace admin can manage project members", 403);
  }
  return project;
}

export async function addProjectMember(workspaceId: string, projectId: string, userId: string, actorId: string) {
  const db = getDb();
  const project = await requireProjectMembershipManager(workspaceId, projectId, actorId);
  const membership = await db.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId))).get();
  if (!membership) throw new TacosError("Only workspace members can join a project");
  if (project.createdBy === userId) return;
  await db.insert(projectMembers).values({ projectId: project.id, userId, createdAt: nowIso() }).onConflictDoNothing();
}

export async function removeProjectMember(workspaceId: string, projectId: string, userId: string, actorId: string) {
  const project = await requireProjectMembershipManager(workspaceId, projectId, actorId);
  if (project.createdBy === userId) throw new TacosError("The project lead cannot be removed");
  const targetFacts = await workspaceFacts(workspaceId, userId);
  if (targetFacts.role && (targetFacts.ownerId === userId || targetFacts.role === "admin")) {
    throw new TacosError("Workspace admins always have full access to every project", 400);
  }
  const db = getDb();
  db.transaction((tx) => {
    tx.delete(projectGrants).where(and(eq(projectGrants.projectId, project.id), eq(projectGrants.userId, userId))).run();
    tx.delete(projectMembers).where(and(eq(projectMembers.projectId, project.id), eq(projectMembers.userId, userId))).run();
  });
  await notifyProjectCollabChanged(workspaceId, project.id);
}

export async function purgeProject(workspaceId: string, projectId: string, userId: string) {
  await assertProjectOwner(workspaceId, projectId, userId);
  const [project] = await getDb()
    .select({ id: projects.id, deletedAt: projects.deletedAt })
    .from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId)))
    .limit(1);
  if (!project || !project.deletedAt) {
    throw new TacosError("Move the project to Trash before deleting it permanently", 409);
  }
  const { purgeProjectRecords } = await import("./permanent-cleanup");
  await purgeProjectRecords(workspaceId, project.id);
}

type ProjectRow = typeof projects.$inferSelect;

async function findProjectRow(workspaceId: string, idOrKey: string): Promise<ProjectRow | null> {
  const raw = idOrKey.trim();
  const db = getDb();
  const [row] = await db
    .select()
    .from(projects)
    .where(
      and(
        eq(projects.workspaceId, workspaceId),
        isNull(projects.deletedAt),
        or(eq(projects.id, raw), sql`${projects.key} = ${raw.toUpperCase()} COLLATE NOCASE`)
      )
    )
    .limit(1);
  return row ?? null;
}

// Accepts either the project id or its identifier prefix, same as the issue lookups.
export async function getProject(
  workspaceId: string,
  idOrKey: string,
  viewerId?: string
): Promise<(Project & { doc: string }) | null> {
  const row = await findProjectRow(workspaceId, idOrKey);
  if (!row) return null;
  if (viewerId && !(await seesAllTasks(workspaceId, viewerId))) {
    const visible = await listProjects(workspaceId, viewerId);
    if (!visible.some((project) => project.id === row.id)) return null;
  }
  const { id, workspaceId: ws, name, key, color, icon, description, doc, createdBy } = row;
  return {
    id,
    workspaceId: ws,
    name,
    key,
    color,
    icon,
    description,
    doc,
    createdBy: createdBy ?? null,
  };
}

// --- labels ---

export async function listLabels(workspaceId: string): Promise<Label[]> {
  return getDb()
    .select({ id: labels.id, name: labels.name, color: labels.color })
    .from(labels)
    .where(eq(labels.workspaceId, workspaceId))
    .orderBy(labels.name);
}

export async function listLabelsWithCounts(workspaceId: string): Promise<Array<Label & { issueCount: number }>> {
  const rows = await getDb()
    .select({
      id: labels.id,
      name: labels.name,
      color: labels.color,
      issueCount: sql<number>`(SELECT COUNT(*) FROM issue_labels INNER JOIN issues ON issues.id = issue_labels.issue_id WHERE issue_labels.label_id = ${labels.id})`,
    })
    .from(labels)
    .where(eq(labels.workspaceId, workspaceId))
    .orderBy(labels.name);
  return rows.map((row) => ({ ...row, issueCount: Number(row.issueCount) }));
}

export async function createLabel(workspaceId: string, input: { name: string; color?: string }): Promise<Label> {
  const name = input.name.trim();
  if (!name) throw new TacosError("Label name is required");
  if (name.length > 50) throw new TacosError("Label name must be at most 50 characters");
  const color = input.color?.trim();
  if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) {
    throw new TacosError(`Invalid color "${color}"`, 400, "Use a hex color like #5e6ad2");
  }
  const db = getDb();
  return db.transaction((tx) => {
    const existing = tx
      .select({ id: labels.id, name: labels.name, color: labels.color })
      .from(labels)
      .where(and(eq(labels.workspaceId, workspaceId), sql`${labels.name} = ${name} COLLATE NOCASE`))
      .limit(1)
      .all();
    if (existing.length > 0) {
      throw new TacosError(`Label "${name}" already exists`, 409);
    }
    let chosenColor = color;
    if (!chosenColor) {
      const count = tx
        .select({ n: sql<number>`COUNT(*)` })
        .from(labels)
        .where(eq(labels.workspaceId, workspaceId))
        .all();
      chosenColor = LABEL_COLORS[(count[0]?.n ?? 0) % LABEL_COLORS.length];
    }
    const record = { id: crypto.randomUUID(), workspaceId, name, color: chosenColor, createdAt: nowIso() };
    tx.insert(labels).values(record).run();
    return { id: record.id, name, color: chosenColor };
  }, { behavior: "immediate" });
}

export async function deleteLabel(workspaceId: string, id: string) {
  const db = getDb();
  const [row] = await db
    .select({ id: labels.id })
    .from(labels)
    .where(and(eq(labels.id, id), eq(labels.workspaceId, workspaceId)))
    .limit(1);
  if (!row) throw new TacosError("Label not found", 404);
  await db.delete(issueLabels).where(eq(issueLabels.labelId, id));
  await db.delete(labels).where(eq(labels.id, id));
}

async function getOrCreateLabels(workspaceId: string, names: string[]): Promise<Label[]> {
  const unique: string[] = [];
  for (const name of names) {
    const trimmed = name.trim();
    if (!trimmed) continue;
    if (!unique.some((u) => u.toLowerCase() === trimmed.toLowerCase())) unique.push(trimmed);
  }
  const result: Label[] = [];
  for (const name of unique) {
    const [existing] = await getDb()
      .select({ id: labels.id, name: labels.name, color: labels.color })
      .from(labels)
      .where(and(eq(labels.workspaceId, workspaceId), sql`${labels.name} = ${name} COLLATE NOCASE`))
      .limit(1);
    if (existing) {
      result.push(existing);
      continue;
    }
    result.push(await createLabel(workspaceId, { name }));
  }
  return result;
}

// --- issues ---

function likePattern(q: string) {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

async function projectsById(workspaceId: string): Promise<Map<string, Project>> {
  const rows = await listProjects(workspaceId);
  return new Map(rows.map((row) => [row.id, row]));
}

async function membersById(workspaceId: string): Promise<Map<string, Assignee>> {
  const rows = await listMembers(workspaceId);
  const map = new Map<string, Assignee>(
    rows.map((row) => [
      row.id,
      {
        id: row.id,
        username: row.username,
        displayName: row.displayName,
        avatar: row.avatar,
        kind: "person",
      },
    ])
  );
  for (const agent of agentMembers(workspaceId).values()) {
    const first = agent.personalOf ? (map.get(agent.personalOf)?.displayName.split(" ")[0] ?? "Member") : "";
    map.set(agent.userId, {
      id: agent.userId,
      username: `agent.${agent.agentId}`,
      displayName: agent.personal ? `${first}’s agent` : agent.name,
      avatar: agent.avatar,
      kind: "agent",
      agentId: agent.agentId,
      personalOf: agent.personalOf,
    });
  }
  return map;
}

/** Someone else's personal agent cannot be given work (decision 13): 403. */
function assertAgentAssignees(memberMap: Map<string, Assignee>, actor: MutationActor, ids: string[]) {
  const actorUserId = actorViewerId(actor);
  for (const id of ids) {
    const member = memberMap.get(id);
    if (member?.kind === "agent" && member.personalOf && member.personalOf !== actorUserId) {
      throw new TacosError("Only its member can give work to a personal agent", 403);
    }
  }
}

const IDLE_RUN_MS = 10 * 60_000;

type Delegation = Pick<Issue, "delegatedAgentId" | "delegatedBy" | "delegatedAt" | "delegationStatus" | "delegationRunId" | "delegatedAgentName" | "delegatedAgentPersonal" | "delegatedAgentOwnerName" | "delegationIdle">;
const NO_DELEGATION: Delegation = {
  delegatedAgentId: null, delegatedBy: null, delegatedAt: null, delegationStatus: null, delegationRunId: null, delegatedAgentName: null, delegatedAgentPersonal: false, delegatedAgentOwnerName: null, delegationIdle: false,
};

/** Each task's latest agent run, as the delegation fields. A cancelled latest run means none. */
function delegationsOf(issueIds: string[]): Map<string, Delegation> {
  const out = new Map<string, Delegation>();
  if (issueIds.length === 0) return out;
  const rows = getDb().$client.prepare(`SELECT r.issue_id, r.id, r.agent_id, r.user_id, r.status, r.review_status, r.created_at, r.last_progress_at, a.name, a.personal, u.display_name AS owner_name
    FROM agent_runs r
    LEFT JOIN workspace_agents a ON a.id = r.agent_id
    LEFT JOIN users u ON u.id = a.created_by
    WHERE r.agent_id IS NOT NULL AND r.issue_id IN (${issueIds.map(() => "?").join(",")})
    ORDER BY r.created_at, r.rowid`).all(...issueIds) as {
    issue_id: string; id: string; agent_id: string; user_id: string; status: string; review_status: string | null; created_at: string; last_progress_at: string | null; name: string | null; personal: number | null; owner_name: string | null;
  }[];
  const now = Date.now();
  for (const row of rows) {
    if (row.status === "cancelled") {
      out.delete(row.issue_id);
      continue;
    }
    const status = row.review_status === "pending" ? "review"
      : row.review_status === "approved" || row.review_status === "changes_requested" ? row.review_status
      : row.status;
    const progressTs = Date.parse(row.last_progress_at ?? row.created_at);
    const idle = status === "running" && Number.isFinite(progressTs) && now - progressTs > IDLE_RUN_MS;
    out.set(row.issue_id, {
      delegatedAgentId: row.agent_id,
      delegatedBy: row.user_id,
      delegatedAt: row.created_at,
      delegationStatus: status,
      delegationRunId: row.id,
      delegatedAgentName: row.name,
      delegatedAgentPersonal: row.personal === 1,
      delegatedAgentOwnerName: row.personal === 1 ? row.owner_name : null,
      delegationIdle: idle,
    });
  }
  return out;
}

async function toIssueRows(workspaceId: string, rows: IssueRow[]): Promise<IssueWithLabels[]> {
  if (rows.length === 0) return [];
  if(rows.length>500){const out:IssueWithLabels[]=[];for(let at=0;at<rows.length;at+=500)out.push(...await toIssueRows(workspaceId,rows.slice(at,at+500)));return out;}
  const db = getDb();
  const [projectMap, memberMap] = await Promise.all([
    projectsById(workspaceId),
    membersById(workspaceId),
  ]);
  const ids = rows.map((r) => r.id);
  const [joins, assignmentRows] = await Promise.all([
    db
      .select({
        issueId: issueLabels.issueId,
        id: labels.id,
        name: labels.name,
        color: labels.color,
      })
      .from(issueLabels)
      .innerJoin(labels, eq(labels.id, issueLabels.labelId))
      .where(inArray(issueLabels.issueId, ids)),
    db
      .select({ issueId: issueAssignees.issueId, userId: issueAssignees.userId })
      .from(issueAssignees)
      .where(inArray(issueAssignees.issueId, ids)),
  ]);
  const byIssue = new Map<string, Label[]>();
  for (const j of joins) {
    const list = byIssue.get(j.issueId) ?? [];
    list.push({ id: j.id, name: j.name, color: j.color });
    byIssue.set(j.issueId, list);
  }
  const assigneesByIssue = new Map<string, Assignee[]>();
  for (const assignment of assignmentRows) {
    const member = memberMap.get(assignment.userId);
    if (!member) continue;
    const list = assigneesByIssue.get(assignment.issueId) ?? [];
    list.push(member);
    assigneesByIssue.set(assignment.issueId, list);
  }
  for (const list of assigneesByIssue.values()) {
    list.sort((a, b) => a.displayName.localeCompare(b.displayName));
  }
  const delegations = delegationsOf(rows.map((row) => row.id));
  const squadIds = [...new Set(rows.flatMap((row) => row.squadId ? [row.squadId] : []))];
  const squads = new Map(squadIds.length ? (getDb().$client.prepare(`SELECT id, name, leader_agent_id AS leader FROM squads WHERE id IN (${squadIds.map(() => "?").join(",")})`)
    .all(...squadIds) as { id: string; name: string; leader: string }[]).map((squad) => [squad.id, squad]) : []);
  return rows.map((row) => {
    const project = projectMap.get(row.projectId);
    return {
      id: row.id,
      number: row.number,
      identifier: row.identifier,
      title: row.title,
      description: row.description,
      status: row.status as Status,
      priority: row.priority as Priority,
      projectId: row.projectId,
      parentId: row.parentId ?? null,
      projectKey: project?.key ?? "?",
      projectName: project?.name ?? "Unknown",
      projectColor: project?.color ?? DEFAULT_PROJECT_COLOR,
      projectIcon: project?.icon ?? null,
      assignees: assigneesByIssue.get(row.id) ?? [],
      dueDate: row.dueDate ?? null,
      estimate: row.estimate ?? null,
      cycleId: row.cycleId ?? null,
      milestoneId: row.milestoneId ?? null,
      reminder: (row.reminder as ReminderPreset | null) ?? null,
      recurrence: (row.recurrence as Recurrence | null) ?? null,
      createdBy: row.createdBy,
      createdVia: row.createdVia as Via,
      claimedBy: row.claimedBy && (!row.claimExpiresAt || row.claimExpiresAt > nowIso()) ? row.claimedBy : null,
      claimedAt: row.claimedBy && (!row.claimExpiresAt || row.claimExpiresAt > nowIso()) ? (row.claimedAt ?? null) : null,
      claimExpiresAt: row.claimExpiresAt ?? null,
      claimedAgentName: row.claimedBy && (!row.claimExpiresAt || row.claimExpiresAt > nowIso()) ? (row.claimedAgentName ?? null) : null,
      publishedBy: row.publishedBy ?? null,
      sourceThreadId: row.sourceThreadId ?? null,
      reviewStatus: row.reviewStatus as ReviewStatus,
      reviewedBy: row.reviewedBy ?? null,
      reviewedAt: row.reviewedAt ?? null,
      squadId: row.squadId ?? null,
      squadName: row.squadId ? squads.get(row.squadId)?.name ?? null : null,
      squadLeaderId: row.squadId ? squads.get(row.squadId)?.leader ?? null : null,
      ...(delegations.get(row.id) ?? NO_DELEGATION),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      labels: (byIssue.get(row.id) ?? []).sort((a, b) => a.name.localeCompare(b.name)),
    };
  });
}

export type ListFilters = {
  summary?: boolean;
  offset?: number;
  ids?:string[];
  status?: Status | "active" | "open" | "all";
  priority?: Priority;
  projectId?: string;
  // A project-scoped API key passes its allowlist here so lists never include another
  // project. An empty list matches nothing.
  projectIds?: string[];
  assigneeId?: string | null; // null = unassigned
  createdByUserId?: string; // "My tasks" (assigned or created) handled by caller
  /** Tasks › Assigned (design-final p05/01): assigned to or claimed by this member, or given to
   * their own My agent. */
  assignedTo?: string;
  /** Tasks › Subscribed: tasks this member follows and has not muted. */
  watcherId?: string;
  q?: string;
  label?: string;
  limit?: number;
  cursor?: string;
  // The signed-in user. Omitted by agents, which are unrestricted; when present it
  // applies the workspace's task-visibility setting.
  viewerId?: string;
  // Tasks that one agent chat published (H-COLLAB-07).
  sourceThreadId?: string;
  // Tasks an agent created (API or MCP), not ones a person opened in the app.
  agent?: boolean;
  // #79: tasks delegated to any agent, or to one named agent.
  delegated?: boolean;
  delegatedAgentId?: string;
  // U-03: planning membership. null means "not in any cycle / milestone".
  cycleId?: string | null;
  milestoneId?: string | null;
};

// Totals for a project's Overview page; grouped in SQL so the count stays right
// however large the backlog gets.
export async function countIssuesByStatus(
  workspaceId: string,
  projectId: string,
  viewerId?: string
): Promise<Record<Status, number> & { total: number }> {
  const conditions = [
    eq(issues.workspaceId, workspaceId),
    eq(issues.projectId, projectId),
    isNull(issues.deletedAt),
  ];
  if (viewerId && !(await seesAllTasks(workspaceId, viewerId))) {
    conditions.push(ownIssueProjectCondition(viewerId));
  }
  const rows = await getDb()
    .select({ status: issues.status, n: sql<number>`COUNT(*)` })
    .from(issues)
    .where(and(...conditions))
    .groupBy(issues.status);
  const counts = { total: 0 } as Record<Status, number> & { total: number };
  for (const status of STATUS_ORDER) counts[status] = 0;
  for (const row of rows) {
    counts[row.status as Status] = Number(row.n);
    counts.total += Number(row.n);
  }
  return counts;
}

async function issueConditions(workspaceId: string, filters: ListFilters) {
  const db = getDb();
  // Issues under a trashed project disappear with it, and come back on restore.
  const conditions = [
    eq(issues.workspaceId, workspaceId),
    isNull(issues.deletedAt),
    ne(issues.reviewStatus, "rejected"),
    sql`EXISTS (SELECT 1 FROM projects WHERE projects.id = ${issues.projectId} AND projects.deleted_at IS NULL)`,
  ];
  if (filters.viewerId && !(await seesAllTasks(workspaceId, filters.viewerId))) {
    conditions.push(ownIssueProjectCondition(filters.viewerId));
  }

  if(filters.ids){if(!filters.ids.length)return null;conditions.push(inArray(issues.id,filters.ids));}
  if (filters.sourceThreadId) {
    conditions.push(eq(issues.sourceThreadId, filters.sourceThreadId));
  }
  if (filters.agent) {
    conditions.push(inArray(issues.createdVia, ["api", "mcp"]));
  }
  if (filters.delegated) {
    conditions.push(sql`EXISTS (SELECT 1 FROM issue_assignees ia JOIN workspace_agents a ON a.user_id = ia.user_id WHERE ia.issue_id = ${issues.id})`);
  }
  if (filters.delegatedAgentId) {
    conditions.push(sql`EXISTS (SELECT 1 FROM issue_assignees ia JOIN workspace_agents a ON a.user_id = ia.user_id WHERE ia.issue_id = ${issues.id} AND a.id = ${filters.delegatedAgentId})`);
  }
  if (filters.status === "active") {
    conditions.push(inArray(issues.status, ["todo", "in_progress"]));
  } else if (filters.status === "open") {
    // Open tasks: approved, not claimed, and not done or canceled. Anyone can claim them.
    conditions.push(inArray(issues.status, ["todo", "in_progress"]));
    conditions.push(eq(issues.reviewStatus, "approved"));
    conditions.push(isNull(issues.claimedBy));
  } else if (filters.status && filters.status !== "all") {
    conditions.push(eq(issues.status, filters.status));
  }
  if (filters.priority !== undefined) {
    conditions.push(eq(issues.priority, filters.priority));
  }
  if (filters.projectId) {
    conditions.push(eq(issues.projectId, filters.projectId));
  }
  if (filters.cycleId === null) {
    conditions.push(isNull(issues.cycleId));
  } else if (filters.cycleId) {
    conditions.push(eq(issues.cycleId, filters.cycleId));
  }
  if (filters.milestoneId === null) {
    conditions.push(isNull(issues.milestoneId));
  } else if (filters.milestoneId) {
    conditions.push(eq(issues.milestoneId, filters.milestoneId));
  }
  if (filters.projectIds) {
    if (filters.projectIds.length === 0) return null;
    conditions.push(inArray(issues.projectId, filters.projectIds));
  }
  if (filters.assigneeId === null) {
    conditions.push(
      sql`NOT EXISTS (SELECT 1 FROM issue_assignees WHERE issue_assignees.issue_id = ${issues.id})`
    );
  } else if (filters.assigneeId) {
    // A person's tasks are the ones assigned to them and the ones they claimed.
    // Claiming leaves assignees as they are, so match claimed_by as well.
    conditions.push(
      sql`(${issues.claimedBy} = ${filters.assigneeId} OR EXISTS (SELECT 1 FROM issue_assignees WHERE issue_assignees.issue_id = ${issues.id} AND issue_assignees.user_id = ${filters.assigneeId}))`
    );
    // A task waiting for review is nobody's task yet; it joins the pool once approved.
    conditions.push(eq(issues.reviewStatus, "approved"));
  }
  // A person's page, Created tab (design-final p14/02): tasks they opened.
  if (filters.createdByUserId) conditions.push(eq(issues.createdBy, filters.createdByUserId));
  if (filters.assignedTo) {
    conditions.push(sql`(${issues.claimedBy} = ${filters.assignedTo} OR EXISTS (SELECT 1 FROM issue_assignees ia WHERE ia.issue_id = ${issues.id}
      AND (ia.user_id = ${filters.assignedTo} OR ia.user_id IN (SELECT a.user_id FROM workspace_agents a WHERE a.workspace_id = ${workspaceId} AND a.personal = 1 AND a.created_by = ${filters.assignedTo}))))`);
    conditions.push(eq(issues.reviewStatus, "approved"));
  }
  if (filters.watcherId) {
    conditions.push(sql`EXISTS (SELECT 1 FROM watchers w WHERE w.workspace_id = ${workspaceId} AND w.user_id = ${filters.watcherId} AND w.scope_type = 'issue' AND w.scope_id = ${issues.id} AND w.muted = 0)`);
  }
  if (filters.q) {
    const pattern = likePattern(filters.q);
    // Match the "<project name>-<number>" label the UI shows as well as the stored
    // identifier, so what people see is what they can search for.
    const ref = sql`(SELECT p.name FROM projects p WHERE p.id = ${issues.projectId}) || '-' || ${issues.number}`;
    const textMatch = or(
      sql`${issues.title} LIKE ${pattern} ESCAPE '\\'`,
      sql`${issues.description} LIKE ${pattern} ESCAPE '\\'`,
      sql`${issues.identifier} LIKE ${pattern} ESCAPE '\\'`,
      sql`${ref} LIKE ${pattern} ESCAPE '\\'`
    );
    conditions.push(textMatch!);
  }
  if (filters.label) {
    const [labelRow] = await db
      .select({ id: labels.id })
      .from(labels)
      .where(and(eq(labels.workspaceId, workspaceId), sql`${labels.name} = ${filters.label} COLLATE NOCASE`))
      .limit(1);
    if (!labelRow) return null;
    conditions.push(sql`EXISTS (SELECT 1 FROM issue_labels WHERE issue_id=${issues.id} AND label_id=${labelRow.id})`);
  }
  return and(...conditions);
}

/** Counts for the projects directory, using the same visibility as the task list. */
export async function countVisibleTasksByProject(workspaceId: string, viewerId: string) {
  const where = await issueConditions(workspaceId, { viewerId, status: "all" });
  if (!where) return new Map<string, number>();
  const rows = await getDb()
    .select({ projectId: issues.projectId, count: sql<number>`COUNT(*)` })
    .from(issues)
    .where(where)
    .groupBy(issues.projectId);
  return new Map(rows.map((row) => [row.projectId, Number(row.count)]));
}

const issueRank = sql<number>`CASE ${issues.status} WHEN 'in_progress' THEN 0 WHEN 'todo' THEN 1 WHEN 'done' THEN 2 WHEN 'canceled' THEN 3 ELSE -1 END`;
type IssueCursor = { rank: number; position: number; createdAt: string; id: string };
function decodeIssueCursor(value: string): IssueCursor {
  try {
    const row = JSON.parse(Buffer.from(value,"base64url").toString("utf8")) as IssueCursor;
    if (!Number.isInteger(row.rank) || !Number.isFinite(row.position) || typeof row.createdAt!=="string" || typeof row.id!=="string") throw new Error();
    return row;
  } catch { throw new TacosError("Invalid task cursor",400); }
}
async function issueRows(workspaceId: string, filters: ListFilters, extra = 0) {
  const where = await issueConditions(workspaceId,filters);
  if (!where) return [];
  const after = filters.cursor ? decodeIssueCursor(filters.cursor) : null;
  const cursorWhere = after ? or(gt(issueRank,after.rank),and(eq(issueRank,after.rank),or(
    lt(issues.position,after.position),and(eq(issues.position,after.position),or(
      lt(issues.createdAt,after.createdAt),and(eq(issues.createdAt,after.createdAt),gt(issues.id,after.id))))))) : undefined;
  return getDb().select({...getTableColumns(issues),...(filters.summary?{description:sql<string>`''`}:{})}).from(issues).where(and(where,cursorWhere))
    .orderBy(asc(issueRank),desc(issues.position),desc(issues.createdAt),asc(issues.id))
    .limit(filters.limit ? Math.max(1,Math.trunc(filters.limit))+extra : -1).offset(Math.max(0,filters.offset??0));
}
export async function listIssues(workspaceId: string, filters: ListFilters = {}): Promise<IssueWithLabels[]> {
  return toIssueRows(workspaceId,await issueRows(workspaceId,filters));
}
export async function listIssuesPage(workspaceId: string, filters: ListFilters = {}) {
  const limit = Math.min(200,Math.max(1,Math.trunc(filters.limit ?? 100)));
  const rows = await issueRows(workspaceId,{...filters,limit},1);
  const hasMore = rows.length>limit;
  const current = rows.slice(0,limit);
  const last = current.at(-1);
  const where = await issueConditions(workspaceId,filters);
  const count = where ? getDb().select({n:sql<number>`count(*)`}).from(issues).where(where).get()?.n ?? 0 : 0;
  return { items: await toIssueRows(workspaceId,current), total: Number(count), nextCursor: hasMore&&last
    ? Buffer.from(JSON.stringify({rank:STATUS_ORDER.indexOf(last.status as Status),position:last.position,createdAt:last.createdAt,id:last.id})).toString("base64url") : null };
}

/** Sidebar badge for the claim queue; same conditions as `status: "open"`. */
export async function countOpenTasks(workspaceId: string, viewerId?: string): Promise<number> {
  const where = await issueConditions(workspaceId, { status: "open", viewerId });
  if (!where) return 0;
  return Number(
    getDb().select({ n: sql<number>`count(*)` }).from(issues).where(where).get()?.n ?? 0,
  );
}

/** Sidebar badge for the review queue; same conditions as `listPendingReview`. */
export async function countPendingReview(workspaceId: string, viewerId?: string): Promise<number> {
  const conditions = [
    eq(issues.workspaceId, workspaceId),
    isNull(issues.deletedAt),
    isNull(projects.deletedAt),
    eq(issues.reviewStatus, "pending"),
  ];
  if (viewerId && !(await seesAllTasks(workspaceId, viewerId))) {
    conditions.push(ownIssueProjectCondition(viewerId));
  }
  const row = getDb()
    .select({ n: sql<number>`count(*)` })
    .from(issues)
    .leftJoin(projects, eq(projects.id, issues.projectId))
    .where(and(...conditions))
    .get();
  return Number(row?.n ?? 0);
}

export async function findIssueRow(workspaceId: string, idOrIdentifier: string): Promise<IssueRow | null> {
  const raw = idOrIdentifier.trim();
  const db = getDb();
  const scope = [eq(issues.workspaceId, workspaceId), isNull(issues.deletedAt),
    sql`EXISTS (SELECT 1 FROM projects WHERE projects.id = ${issues.projectId} AND projects.deleted_at IS NULL)`];
  // Most internal calls already have an id; do not mix the primary-key path with aliases.
  const exact = await db.select().from(issues).where(and(...scope,eq(issues.id,raw))).limit(1);
  if (exact[0]) return exact[0];
  const numbered = await db.select().from(issues).where(and(...scope,
    sql`${issues.identifier} = ${raw} COLLATE NOCASE`)).limit(1);
  if (numbered[0]) return numbered[0];
  const [legacy] = await db.select().from(issues).where(and(...scope,
    sql`(SELECT p.name FROM projects p WHERE p.id = ${issues.projectId}) || '-' || ${issues.number} = ${raw} COLLATE NOCASE`)).limit(1);
  return legacy ?? null;
}

/** Shared lightweight visibility check; never reads comment or activity bodies. */
export async function findVisibleIssueRow(workspaceId: string, id: string, viewerId?: string): Promise<IssueRow | null> {
  const row = await findIssueRow(workspaceId,id);
  if (!row) return null;
  if (viewerId && !(await seesAllTasks(workspaceId,viewerId))) {
    const visible = await getDb().select({ id: projects.id }).from(projects)
      .where(and(eq(projects.id,row.projectId),isNull(projects.deletedAt),ownProjectCondition(viewerId))).limit(1);
    if (!visible[0]) return null;
  }
  return row;
}

export async function getIssueDetail(
  workspaceId: string,
  idOrIdentifier: string,
  viewerId?: string
): Promise<IssueDetail | null> {
  const row = await findVisibleIssueRow(workspaceId,idOrIdentifier,viewerId);
  if (!row) return null;
  const db = getDb();
  const [withLabels] = await toIssueRows(workspaceId, [row]);
  const memberMap = await membersById(workspaceId);
  const commentRows = await db
    .select()
    .from(comments)
    .where(eq(comments.issueId, row.id))
    .orderBy(comments.createdAt);
  const commentIds = commentRows.map((comment) => comment.id);
  const reactionRows = commentIds.length
    ? await db
        .select({
          commentId: commentReactions.commentId,
          userId: commentReactions.userId,
          actorLabel: commentReactions.actorLabel,
          emoji: commentReactions.emoji,
          createdAt: commentReactions.createdAt,
          displayName: users.displayName,
          username: users.username,
        })
        .from(commentReactions)
        .leftJoin(users, eq(users.id, commentReactions.userId))
        .where(inArray(commentReactions.commentId, commentIds))
        .orderBy(commentReactions.createdAt)
    : [];
  const entityReactionMap = listEntityReactionsMap("issue_comment", commentIds, viewerId);
  const reactionsByComment = new Map<string, Map<string, { count: number; mine: boolean; users: ReactionReactor[] }>>();
  for (const reaction of reactionRows) {
    const byEmoji = reactionsByComment.get(reaction.commentId) ?? new Map();
    const current = byEmoji.get(reaction.emoji) ?? { count: 0, mine: false, users: [] };
    const isAgent = Boolean(reaction.actorLabel);
    const name = reaction.actorLabel?.trim() || reaction.displayName?.trim() || memberMap.get(reaction.userId)?.displayName || reaction.username || "Member";
    current.count += 1;
    if (viewerId && !isAgent && reaction.userId === viewerId) current.mine = true;
    current.users.push({ id: isAgent ? `agent:${reaction.actorLabel}` : `user:${reaction.userId}`, name, ...(isAgent ? { isAgent: true } : {}) });
    byEmoji.set(reaction.emoji, current);
    reactionsByComment.set(reaction.commentId, byEmoji);
  }
  for (const [commentId, extraList] of entityReactionMap) {
    const byEmoji = reactionsByComment.get(commentId) ?? new Map();
    for (const extra of extraList) {
      const current = byEmoji.get(extra.emoji) ?? { count: 0, mine: false, users: [] as ReactionReactor[] };
      for (const u of extra.users) {
        if (!current.users.some((e: ReactionReactor) => e.id === u.id)) {
          current.users.push(u);
          current.count += 1;
        }
      }
      if (extra.mine) current.mine = true;
      byEmoji.set(extra.emoji, current);
    }
    reactionsByComment.set(commentId, byEmoji);
  }
  const eventRows = await db
    .select()
    .from(events)
    .where(eq(events.issueId, row.id))
    .orderBy(events.createdAt);
  const childRows = await db
    .select({
      id: issues.id,
      identifier: issues.identifier,
      title: issues.title,
      status: issues.status,
    })
    .from(issues)
    .where(
      and(
        eq(issues.parentId, row.id),
        isNull(issues.deletedAt),
        ne(issues.reviewStatus, "rejected")
      )
    )
    .orderBy(issues.createdAt);
  const dependencyRows = await db
    .select({
      id: issues.id,
      identifier: issues.identifier,
      title: issues.title,
      status: issues.status,
      projectId: issues.projectId,
    })
    .from(issueDependencies)
    .innerJoin(issues, eq(issues.id, issueDependencies.blockedById))
    .where(
      and(
        eq(issueDependencies.issueId, row.id),
        isNull(issues.deletedAt),
        ne(issues.reviewStatus, "rejected")
      )
    );
  const restrictDependencies = viewerId ? !(await seesAllTasks(workspaceId, viewerId)) : false;
  const dependencies: TaskDependency[] = [];
  for (const item of dependencyRows) {
    if (restrictDependencies && !(await getProject(workspaceId, item.projectId, viewerId))) continue;
    dependencies.push({
      id: item.id,
      identifier: item.identifier,
      title: item.title,
      status: item.status as Status,
    });
  }
  const agentOwners = await personalAgentOwnerNames([
    ...commentRows.map((c) => c.agentAuthor),
    ...eventRows.map((e) => e.agentActor),
  ]);
  return {
    issue: withLabels,
    comments: commentRows.map((c) => ({
      id: c.id,
      issueId: c.issueId,
      // A deleted comment stays in the thread as a tombstone, without its words.
      body: c.deletedAt ? "" : c.body,
      author: c.authorId ? memberMap.get(c.authorId) ?? null : null,
      agentAuthor: c.agentAuthor,
      agentOwner: c.agentAuthor ? agentOwners.get(c.agentAuthor) ?? null : null,
      parentId: c.parentId,
      editedAt: c.editedAt,
      deletedAt: c.deletedAt,
      resolvedAt: c.resolvedAt,
      reviewState:
        c.reviewState === "approve" || c.reviewState === "changes_requested"
          ? c.reviewState
          : null,
      via: c.via,
      reactions: [...(reactionsByComment.get(c.id) ?? new Map()).entries()]
        .map(([emoji, value]) => ({
          emoji,
          count: value.count,
          mine: value.mine,
          users: value.users,
        })),
      createdAt: c.createdAt,
    })),
    events: eventRows.map((e) => ({
      id: e.id,
      issueId: e.issueId,
      type: e.type,
      data: JSON.parse(e.data) as Record<string, unknown>,
      actor: e.actorId ? memberMap.get(e.actorId) ?? null : null,
      agentActor: e.agentActor,
      agentOwner: e.agentActor ? agentOwners.get(e.agentActor) ?? null : null,
      createdAt: e.createdAt,
    })),
    children: childRows.map((child) => ({
      id: child.id,
      identifier: child.identifier,
      title: child.title,
      status: child.status as Status,
    })),
    dependencies,
    blocked: dependencies.some((item) => item.status !== "done" && item.status !== "canceled"),
  };
}

export type NotificationInput = {
  workspaceId: string;
  userId: string;
  issueId: string;
  pageId?: string;
  type:
    | "assigned"
    | "commented"
    | "mentioned"
    | "review_request"
    | "review_decision"
    | "doc_mentioned"
    | "doc_commented"
    | "project_commented"
    | "due_soon"
    | "handoff_done"
    | "handoff_failed"
    | "handoff_waiting"
    | "delegation_started"
    | "delegation_review"
    | "delegation_failed"
    | "delegation_changes_requested"
    | "squad_handoff_limit"
    | "agent_suggestion"
    | "blocker"
    | "view_added"
    | "view_completed"
    | "automation"
    | ClaimNotice;
  body: string;
  data?: NotificationData;
};

/** Whether this person wants this notice at all (preferences + mutes). */
async function notificationAllowed(input: NotificationInput): Promise<boolean> {
  const group = prefGroupForType(input.type);
  if (group) {
    const types = await getNotificationPrefs(input.workspaceId, input.userId);
    if (types[group] === false) return false;
  }
  const scopes: { type: string; id: string }[] = [];
  if (input.type === "project_commented" && input.data?.projectId) {
    scopes.push({ type: "project", id: input.data.projectId });
  }
  if (input.pageId) {
    scopes.push({ type: "page", id: input.pageId });
    const [page] = await getDb()
      .select({ projectId: pages.projectId })
      .from(pages)
      .where(eq(pages.id, input.pageId))
      .limit(1);
    if (page?.projectId) scopes.push({ type: "project", id: page.projectId });
  }
  if (input.issueId) {
    scopes.push({ type: "issue", id: input.issueId });
    const [issue] = await getDb()
      .select({ projectId: issues.projectId })
      .from(issues)
      .where(eq(issues.id, input.issueId))
      .limit(1);
    if (issue?.projectId) scopes.push({ type: "project", id: issue.projectId });
  }
  if (scopes.length === 0) return true;
  const [mute] = await getDb()
    .select({ scopeId: notificationMutes.scopeId })
    .from(notificationMutes)
    .where(
      and(
        eq(notificationMutes.workspaceId, input.workspaceId),
        eq(notificationMutes.userId, input.userId),
        or(
          ...scopes.map((scope) =>
            and(
              eq(notificationMutes.scopeType, scope.type),
              eq(notificationMutes.scopeId, scope.id)
            )
          )
        )
      )
    )
    .limit(1);
  return !mute;
}

export async function notify(input: NotificationInput) {
  if (!(await notificationAllowed(input))) return;
  await getDb().insert(notifications).values({
    id: crypto.randomUUID(),
    workspaceId: input.workspaceId,
    userId: input.userId,
    issueId: input.issueId,
    pageId: input.pageId ?? null,
    type: input.type,
    body: input.body,
    data: input.data ? JSON.stringify(input.data) : null,
    state: "unread",
    createdAt: nowIso(),
  });
  // Plan item 11: a new notice may wake the person's agent in proactive mode; its own suggestions do not.
  if (input.type !== "agent_suggestion") await wakeProactiveQuietly(() => import("@/lib/org/proactive").then((m) => m.wakeProactive({ workspaceId: input.workspaceId, userId: input.userId, reason: "inbox" })));
}

/** A wake-up never fails the change that caused it. */
async function wakeProactiveQuietly(wake: () => Promise<unknown>) {
  try { await wake(); } catch (error) { console.error("proactive wake-up failed", error); }
}

/** The view definition matches this one task; used when a subscription fires. */
async function taskMatchesView(
  issue: IssueWithLabels,
  definition: ReturnType<typeof parseStoredDefinition>,
  fields: TaskField[],
  values: FieldValues
): Promise<boolean> {
  return (
    applyView(
      [issue],
      { filters: definition.filters, sort: [], display: definition.display },
      fields,
      values
    ).length > 0
  );
}

/**
 * A task entering a saved view (added) or becoming done/canceled inside it
 * (completed) notifies the members watching that view through the Inbox. The
 * person who caused the change is never notified about their own action.
 */
async function notifyViewSubscribers(
  workspaceId: string,
  detail: IssueDetail,
  kind: "added" | "completed",
  actor: MutationActor
) {
  const db = getDb();
  const subscriptions = db
    .select({
      userId: taskViewSubscriptions.userId,
      events: taskViewSubscriptions.events,
      muted: taskViewSubscriptions.muted,
      viewId: taskViews.id,
      viewName: taskViews.name,
      definition: taskViews.definition,
      scope: taskViews.scope,
      projectId: taskViews.projectId,
      shared: taskViews.shared,
      ownerId: taskViews.ownerId,
    })
    .from(taskViewSubscriptions)
    .innerJoin(taskViews, eq(taskViews.id, taskViewSubscriptions.viewId))
    .where(eq(taskViewSubscriptions.workspaceId, workspaceId))
    .all();
  const issue = detail.issue;
  const watchers = subscriptions.filter((row) => {
    if (row.muted) return false;
    if (!row.shared && row.ownerId !== row.userId) return false;
    if (row.scope === "project" && row.projectId !== issue.projectId) return false;
    return row.events.includes(kind);
  });
  if (watchers.length === 0) return;
  const activeMembers = new Set(
    db
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.workspaceId, workspaceId))
      .all()
      .map((entry) => entry.userId)
  );
  const liveWatchers = watchers.filter((row) => activeMembers.has(row.userId));
  if (liveWatchers.length === 0) return;

  const fieldRows = db
    .select()
    .from(taskFields)
    .where(and(eq(taskFields.workspaceId, workspaceId), isNull(taskFields.disabledAt)))
    .all();
  const fields: TaskField[] = fieldRows.map((row) => ({
    id: row.id,
    name: row.name,
    type: row.type as TaskField["type"],
    options: JSON.parse(row.options) as string[],
    createdBy: row.createdBy,
    disabledAt: row.disabledAt,
  }));
  const valueRows = db
    .select()
    .from(taskFieldValues)
    .where(eq(taskFieldValues.issueId, issue.id))
    .all();
  const values: FieldValues = {
    [issue.id]: Object.fromEntries(valueRows.map((row) => [row.fieldId, row.value])),
  };
  // An agent-published task was still triggered by the person who ran the agent.
  const actorUserId =
    actor.kind === "user" ? actor.userId : (actor.publishedBy ?? null);
  const who = actor.kind === "user" ? actor.displayName : `Agent (${actor.label})`;
  // A project view must not notify someone who cannot open that project.
  const projectAccess = new Map<string, boolean>();
  const statusLabel =
    issue.status === "done"
      ? "Done"
      : issue.status === "canceled"
        ? "Canceled"
        : issue.status === "in_progress"
          ? "In Progress"
          : "Todo";
  for (const row of liveWatchers) {
    // Exclude self-triggered actions: the person who moved the task already knows.
    if (row.userId === actorUserId) continue;
    // A workspace view can match a task in a project the subscriber cannot open, so
    // project visibility is checked for every subscriber, not only project views.
    let allowed = projectAccess.get(row.userId);
    if (allowed === undefined) {
      allowed = (await seesAllTasks(workspaceId, row.userId))
        ? true
        : Boolean(issue.projectId && (await getProject(workspaceId, issue.projectId, row.userId)));
      projectAccess.set(row.userId, allowed);
    }
    if (!allowed) continue;
    const definition = parseStoredDefinition(row.definition);
    if (!(await taskMatchesView(issue, definition, fields, values))) continue;
    await notify({
      workspaceId,
      userId: row.userId,
      issueId: issue.id,
      type: kind === "added" ? "view_added" : "view_completed",
      body: "",
      data: {
        actorName: who,
        title: issue.title,
        viewName: row.viewName,
        ...(kind === "completed" ? { statusLabel } : {}),
      },
    });
  }
}

export type MutationActor =
  | { kind: "user"; userId: string; displayName: string }
  // publishedBy is the person who ran the agent. An agent task waits for human review.
  // onBehalfOf: the owner when the key is a personal agent; timelines show "<owner>'s agent".
  // byAgent: the key is an agent member at work (decision 7: it cannot finish or cancel a task).
  | {
      kind: "key";
      label: string;
      via: Via;
      publishedBy?: string;
      sourceThreadId?: string;
      onBehalfOf?: string;
      byAgent?: boolean;
      allowAgentClose?: boolean;
      autoApprove?: boolean;
    };

function actorViewerId(actor: MutationActor): string | undefined {
  return actor.kind === "user" ? actor.userId : actor.publishedBy ?? undefined;
}

function actorFields(actor: MutationActor) {
  return actor.kind === "user"
    ? { actorId: actor.userId, agentActor: null }
    : { actorId: null, agentActor: actor.onBehalfOf ? personalAgentLabel(actor.onBehalfOf) : actor.label };
}

function commentAuthorFields(actor: MutationActor) {
  return actor.kind === "user"
    ? { authorId: actor.userId, agentAuthor: null }
    : { authorId: null, agentAuthor: actor.onBehalfOf ? personalAgentLabel(actor.onBehalfOf) : actor.label };
}

/** Who /api / MCP / UI callers are, for an automation event and the run log. */
function automationActorFields(actor: MutationActor) {
  return actor.kind === "user"
    ? { actorUserId: actor.userId, actorName: actor.displayName }
    : { actorUserId: actor.publishedBy, actorName: `Agent (${actor.label})` };
}

async function emitTaskEvent(
  workspaceId: string,
  issue: { id: string; identifier: string },
  type: Parameters<typeof emitAutomationEvent>[0]["type"],
  actor: MutationActor,
  data: Record<string, unknown> = {}
) {
  await emitAutomationEvent({
    type,
    workspaceId,
    issueId: issue.id,
    issueIdentifier: issue.identifier,
    ...automationActorFields(actor),
    data,
  });
}

export async function recordEvent(
  issueId: string,
  type: string,
  data: Record<string, unknown>,
  actor: MutationActor
) {
  // The activity feed keys every row by workspace/project/visibility. Read them once
  // here instead of relying on a backfill that never runs for later rows.
  const [row] = await getDb()
    .select({
      workspaceId: issues.workspaceId,
      projectId: issues.projectId,
      createdBy: issues.createdBy,
      title: issues.title,
    })
    .from(issues)
    .where(eq(issues.id, issueId))
    .limit(1);
  await getDb().insert(events).values({
    id: crypto.randomUUID(),
    issueId,
    type,
    data: JSON.stringify({ title: row?.title, ...data }),
    createdAt: nowIso(),
    workspaceId: row?.workspaceId ?? null,
    objectType: "task",
    objectId: issueId,
    projectId: row?.projectId ?? null,
    ownerId: row?.createdBy ?? null,
    visibility: "project",
    ...actorFields(actor),
  });
  // Plan item 11: the people assigned to the task may have their agent in proactive mode. The one
  // who made the change, or whose own agent did, is not woken by it.
  const by = actor.kind === "user" ? actor.userId : actor.onBehalfOf ?? null;
  await wakeProactiveQuietly(() => import("@/lib/org/proactive").then((m) => m.wakeOnTaskChange(issueId, by)));
}

export type CreateIssueInput = {
  title: string;
  fieldValues?: Record<string,string>;
  description?: string;
  status?: Status;
  priority?: Priority;
  assigneeIds?: string[];
  labelNames?: string[];
  dueDate?: string | null;
  estimate?: number | null;
  // U-03 planning links. A cycle is workspace-level; a milestone must belong to the
  // task's project.
  cycleId?: string | null;
  milestoneId?: string | null;
  reminder?: ReminderPreset | null;
  recurrence?: Recurrence | null;
  project: string;
  // Identifier or id of the task this one belongs to.
  parent?: string | null;
  /** Optional idempotency key per project: matching open task merges labels instead of duplicating. */
  dedupKey?: string | null;
};
export type UpdateIssueInput = {
  title?: string;
  description?: string;
  status?: Status;
  priority?: Priority;
  assigneeIds?: string[];
  labelNames?: string[];
  dueDate?: string | null;
  estimate?: number | null;
  // U-03 planning links. Null detaches; a cycle is workspace-level and a milestone
  // must belong to the task's project.
  cycleId?: string | null;
  milestoneId?: string | null;
  reminder?: ReminderPreset | null;
  recurrence?: Recurrence | null;
  // Identifier or id of the parent task. Null or "" detaches this task.
  parent?: string | null;
};

function normalizeDueDate(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const text = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !Number.isFinite(Date.parse(text)) || new Date(text).toISOString().slice(0,10)!==text) {
    throw new TacosError("Due date must be a calendar date (YYYY-MM-DD)");
  }
  return text;
}

function normalizeEstimate(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 10_000) {
    throw new TacosError("Effort must be a number between 0 and 10000");
  }
  return Math.round(number * 100) / 100;
}

/**
 * U-03: the planning links are validated in the business layer, not the UI. A cycle
 * must live in the same workspace; a milestone must belong to the task's own project,
 * because milestones are project-level (plan decision 2).
 */
async function resolveCycleLink(
  workspaceId: string,
  value: unknown
): Promise<{ id: string | null; name: string | null }> {
  if (value === null || value === undefined || value === "") return { id: null, name: null };
  const id = String(value);
  const [row] = await getDb()
    .select({ id: cycles.id, name: cycles.name })
    .from(cycles)
    .where(and(eq(cycles.id, id), eq(cycles.workspaceId, workspaceId)))
    .limit(1);
  if (!row) throw new TacosError("Cycle not found in this workspace", 404);
  return { id: row.id, name: row.name };
}

async function resolveMilestoneLink(
  workspaceId: string,
  value: unknown,
  projectId: string
): Promise<{ id: string | null; name: string | null }> {
  if (value === null || value === undefined || value === "") return { id: null, name: null };
  const id = String(value);
  const [row] = await getDb()
    .select({ id: projectMilestones.id, name: projectMilestones.name, projectId: projectMilestones.projectId })
    .from(projectMilestones)
    .where(and(eq(projectMilestones.id, id), eq(projectMilestones.workspaceId, workspaceId)))
    .limit(1);
  if (!row) throw new TacosError("Milestone not found in this workspace", 404);
  if (row.projectId !== projectId) {
    throw new TacosError("A milestone belongs to one project", 400, "Pick a milestone from this task's project");
  }
  return { id: row.id, name: row.name };
}

function normalizeRecurrence(value: unknown): Recurrence | null {
  if (value === null || value === undefined || value === "") return null;
  const text = String(value);
  if (!RECURRENCES.includes(text as Recurrence)) {
    throw new TacosError("Recurrence must be daily, weekly, or monthly");
  }
  return text as Recurrence;
}

function addRecurrence(dueDate: string | null, recurrence: Recurrence): string | null {
  if (!dueDate) return null;
  const [year, month, day] = dueDate.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (recurrence === "daily") date.setUTCDate(date.getUTCDate() + 1);
  if (recurrence === "weekly") date.setUTCDate(date.getUTCDate() + 7);
  if (recurrence === "monthly") {
    const target = new Date(Date.UTC(year, month, 1));
    const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCMonth(date.getUTCMonth() + 1, Math.min(day, last));
  }
  const monthText = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dayText = String(date.getUTCDate()).padStart(2, "0");
  return `${date.getUTCFullYear()}-${monthText}-${dayText}`;
}

function normalizeReminder(value: unknown): ReminderPreset | null {
  if (value === null || value === undefined || value === "") return null;
  const text = String(value);
  if (!REMINDER_PRESETS.includes(text as ReminderPreset)) {
    throw new TacosError(`Reminder must be one of ${REMINDER_PRESETS.join(", ")}`);
  }
  return text as ReminderPreset;
}

// A board drop: land between `beforeId` (the card above) and `afterId` (the card
// below), optionally in another status column.
export type MoveIssueInput = {
  status?: Status;
  beforeId?: string | null;
  afterId?: string | null;
};

// A subtask stays in its parent's project. Walking the parent's ancestors refuses a loop.
async function resolveParent(
  workspaceId: string,
  parent: string,
  childId: string | null,
  projectId: string
): Promise<string> {
  const row = await findIssueRow(workspaceId, parent);
  if (!row) throw new TacosError("Parent task not found", 404);
  if (row.projectId !== projectId) throw new TacosError("A subtask stays in its parent's project", 400);
  if (childId && row.id === childId) throw new TacosError("A task cannot be a subtask of itself", 400);
  const seen = new Set<string>();
  let at: string | null = row.id;
  while (at) {
    if (childId && at === childId) throw new TacosError("A task cannot sit inside its own subtask", 400);
    if (seen.has(at)) throw new TacosError("A task cannot sit inside its own subtask", 400);
    seen.add(at);
    const [next] = await getDb()
      .select({ parentId: issues.parentId })
      .from(issues)
      .where(eq(issues.id, at));
    at = next?.parentId ?? null;
  }
  return row.id;
}

export async function createIssue(
  workspaceId: string,
  input: CreateIssueInput,
  actor: MutationActor
): Promise<IssueDetail> {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) throw new TacosError("Title is required", 400, "Provide a short, imperative summary");
  if (title.length > 500) throw new TacosError("Title must be at most 500 characters");

  const project = await findProjectRow(workspaceId, input.project);
  const creatingViewerId = actor.kind === "user" ? actor.userId : actor.publishedBy ?? undefined;
  if (!project) {
    const available = (await listProjects(workspaceId, creatingViewerId)).map((p) => p.key).join(", ");
    throw new TacosError(
      `Project "${input.project}" not found`,
      404,
      `Available projects: ${available || "none yet"}`
    );
  }
  if (creatingViewerId) {
    await assertProjectAccess(workspaceId, project.id, creatingViewerId, "edit");
  }

  const status = input.status ?? "todo";
  if (!(STATUS_ORDER as readonly string[]).includes(status)) {
    throw new TacosError(`Invalid status "${String(input.status)}"`, 400);
  }
  const priority = input.priority ?? 0;
  if (!Number.isInteger(priority) || priority < 0 || priority > 4) {
    throw new TacosError("Priority must be an integer between 0 and 4", 400);
  }
  const description = input.description ?? "";
  if (typeof description !== "string" || description.length > 100_000) {
    throw new TacosError("Description must be at most 100,000 characters", 400);
  }
  const dueDate = normalizeDueDate(input.dueDate);
  const estimate = normalizeEstimate(input.estimate);
  const cycleLink = await resolveCycleLink(workspaceId, input.cycleId);
  const milestoneLink = await resolveMilestoneLink(workspaceId, input.milestoneId, project.id);
  const reminder = dueDate ? normalizeReminder(input.reminder) : null;
  const recurrence = normalizeRecurrence(input.recurrence);
  const id = crypto.randomUUID();
  const now = nowIso();
  const actorUserId = actor.kind === "user" ? actor.userId : null;
  const publisherId = actor.kind === "user" ? actor.userId : actor.publishedBy ?? null;
  const autoApprove = actor.kind === "key" && (Boolean(actor.autoApprove) || projectMcpAutoApprove(workspaceId, project.id));
  const reviewStatus: ReviewStatus = actor.kind === "key" && !autoApprove ? "pending" : "approved";
  const sourceThreadId = actor.kind === "key" ? actor.sourceThreadId ?? null : null;
  const dedupKey = typeof input.dedupKey === "string" && input.dedupKey.trim() ? input.dedupKey.trim().slice(0, 120) : null;

  if (dedupKey) {
    const existing = getDb()
      .select()
      .from(issues)
      .where(and(eq(issues.workspaceId, workspaceId), eq(issues.projectId, project.id), eq(issues.dedupKey, dedupKey), isNull(issues.deletedAt)))
      .get();
    if (existing) {
      if ((input.labelNames ?? []).length > 0) {
        const extraLabels = await getOrCreateLabels(workspaceId, input.labelNames ?? []);
        for (const label of extraLabels) {
          getDb().$client.prepare("INSERT OR IGNORE INTO issue_labels (issue_id, label_id) VALUES (?, ?)").run(existing.id, label.id);
        }
      }
      const detail = await getIssueDetail(workspaceId, existing.id, actorUserId ?? undefined);
      if (detail) return detail;
    }
  }

  const parentId =
    typeof input.parent === "string" && input.parent.trim()
      ? await resolveParent(workspaceId, input.parent, null, project.id)
      : null;

  const assigneeIds = [...new Set(input.assigneeIds ?? [])];
  if (assigneeIds.length > 0) {
    const memberMap = await membersById(workspaceId);
    for (const assigneeId of assigneeIds) {
      if (!memberMap.has(assigneeId)) {
        throw new TacosError("Assignee is not a member of this workspace", 400);
      }
    }
    assertAgentAssignees(memberMap, actor, assigneeIds);
  }

  const db = getDb();
  const customValues: { issueId: string; fieldId: string; value: string }[] = [];
  for(const [fieldId,raw] of Object.entries(input.fieldValues??{})){
    if(typeof raw!=="string")throw new TacosError("Invalid field value",400);
    const field=db.select().from(taskFields).where(and(eq(taskFields.id,fieldId),eq(taskFields.workspaceId,workspaceId),isNull(taskFields.disabledAt))).get();
    if(!field)throw new TacosError("This field is no longer available. Reopen the form and review its properties.",409);
    const value=normalizeFieldValue({...field,type:field.type as TaskField["type"],options:JSON.parse(field.options)},raw);
    if(value!==null)customValues.push({issueId:id,fieldId,value});
  }
  const labelRecords = await getOrCreateLabels(workspaceId, input.labelNames ?? []);
  db.transaction((tx) => {
    tx.run(sql`INSERT INTO issues
      (id, workspace_id, project_id, parent_id, number, identifier, title, description, status, priority, due_date, estimate, cycle_id, milestone_id, reminder, created_by, published_by, review_status, source_thread_id, dedup_key, created_via, created_at, updated_at, position)
      VALUES (${id}, ${workspaceId}, ${project.id}, ${parentId},
        (SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = ${project.id}),
        'pending', ${title}, ${description}, ${status}, ${priority}, ${dueDate}, ${estimate}, ${cycleLink.id}, ${milestoneLink.id}, ${reminder},
        ${publisherId}, ${publisherId}, ${reviewStatus}, ${sourceThreadId}, ${dedupKey},
        ${actor.kind === "key" ? actor.via : "web"}, ${now}, ${now},
        (SELECT COALESCE(MAX(position), 0) + 1 FROM issues WHERE workspace_id = ${workspaceId}))`);
    tx.run(sql`UPDATE issues SET identifier = ${project.key} || '-' || number WHERE id = ${id}`);
    if (recurrence) {
      tx.update(issues).set({ recurrence }).where(eq(issues.id, id)).run();
    }
    for (const label of labelRecords) {
      tx.insert(issueLabels).values({ issueId: id, labelId: label.id }).run();
    }
    for (const assigneeId of assigneeIds) {
      tx.insert(issueAssignees).values({ issueId: id, userId: assigneeId, createdAt: now }).run();
    }
    if (customValues.length) tx.insert(taskFieldValues).values(customValues).run();
  }, { behavior: "immediate" });
  await recordEvent(id, "created", { title }, actor);
  // A task planned while it is created still records that placement in its timeline.
  if (cycleLink.id) {
    await recordEvent(id, "cycle_changed", { from: null, to: cycleLink.id, toName: cycleLink.name }, actor);
  }
  if (milestoneLink.id) {
    await recordEvent(id, "milestone_changed", { from: null, to: milestoneLink.id, toName: milestoneLink.name }, actor);
  }
  // U-11: the creator and the first assignees start as watchers, exactly like the old
  // implicit creator/assignee audience; being assigned also follows from here on.
  await followIssueCreator(workspaceId, id, publisherId);
  await followIssueAssigneesByIds(workspaceId, id, assigneeIds);
  const mentioned = description
    ? await notifyMentions(workspaceId, id, description, actor)
    : new Set<string>();

  // A pending task notifies the person who asked the agent to create it,
  // not the assignees. They still hear about it only after approval.
  if (reviewStatus === "approved") {
    for (const assigneeId of assigneeIds) {
      if (assigneeId !== actorUserId) {
        await notifyAssigned(workspaceId, id, title, assigneeId, actor);
      }
    }
  }

  // Assigning is delegating: each agent among the assignees starts a run (an unapproved task waits).
  if (assigneeIds.length) await syncAgentRuns({ workspaceId, issueId: id, actorUserId: actorViewerId(actor), added: assigneeIds, removed: [] });
  const detail = await getIssueDetail(workspaceId, id, actorViewerId(actor));
  if (!detail) throw new TacosError("Failed to create issue", 500);
  if (actor.kind === "key" && publisherId && (await memberSeesProject(workspaceId, project.id, publisherId))) {
    await notify({
      workspaceId, userId: publisherId, issueId: id, type: "review_request", body: "",
      data: { actorName: actor.label, title, task: detail.issue.identifier },
    });
  }
  if (reviewStatus === "approved") {
    await notifyViewSubscribers(workspaceId, detail, "added", actor);
  }
  // #80: a rule sees the finished task, its labels and its assignees.
  await emitTaskEvent(workspaceId, detail.issue, "task.created", actor);
  if (reviewStatus === "approved") {
    for (const assigneeId of assigneeIds) {
      await emitTaskEvent(workspaceId, detail.issue, "task.assigned", actor, { assigneeId });
    }
  }
  if (mentioned.size > 0) {
    await emitTaskEvent(workspaceId, detail.issue, "task.mention", actor, {
      userIds: [...mentioned],
    });
  }
  return detail;
}

// Status belongs to the people who opened and work on the issue. Agent callers
// (API keys, MCP) stay unrestricted so automated work can still progress.
async function assertCanChangeStatus(row: IssueRow, actor: MutationActor, to: string) {
  if (actor.kind === "key") {
    if (actor.byAgent && !actor.allowAgentClose && (to === "done" || to === "canceled")) {
      throw new TacosError(
        "An agent cannot finish or cancel a task",
        403,
        "Hand the result in for review; the person who reviews it marks the task done"
      );
    }
    return;
  }
  // The person who handed the task to an agent reviews it and may close it.
  const started = getDb().$client.prepare("SELECT 1 FROM agent_runs WHERE issue_id = ? AND user_id = ? AND status <> 'cancelled' LIMIT 1").get(row.id, actor.userId);
  if (started) return;
  // The manager of a shared agent that worked on the task reviews its runs, and approving closes it.
  const manages = getDb().$client.prepare(`SELECT 1 FROM agent_runs r JOIN workspace_agents a ON a.id = r.agent_id
    WHERE r.issue_id = ? AND a.personal = 0 AND a.manager_id = ? LIMIT 1`).get(row.id, actor.userId);
  if (manages) return;
  const assigned = await getDb()
    .select({ userId: issueAssignees.userId })
    .from(issueAssignees)
    .where(eq(issueAssignees.issueId, row.id));
  if (assigned.some((entry) => entry.userId === actor.userId)) return;
  throw new TacosError(
    "Only assignees can change an issue's status",
    403,
    "Ask one of the assignees to move it, or assign yourself first"
  );
}

async function notifyAssigned(
  workspaceId: string,
  issueId: string,
  issueTitle: string,
  assigneeId: string,
  actor: MutationActor
) {
  const [issueRow] = await getDb()
    .select({ projectId: issues.projectId })
    .from(issues)
    .where(eq(issues.id, issueId))
    .limit(1);
  if (issueRow && !(await memberSeesProject(workspaceId, issueRow.projectId, assigneeId))) return;
  if (getDb().$client.prepare("SELECT 1 FROM users WHERE id = ? AND kind = 'agent'").get(assigneeId)) return;
  const who =
    actor.kind === "user" ? actor.displayName : `Agent (${actor.label})`;
  await notify({
    workspaceId,
    userId: assigneeId,
    issueId,
    type: "assigned",
    body: "",
    data: { actorName: who, title: issueTitle },
  });
}

export async function updateIssue(
  workspaceId: string,
  idOrIdentifier: string,
  patch: UpdateIssueInput,
  actor: MutationActor
): Promise<IssueDetail> {
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  const editActorId = actor.kind === "user" ? actor.userId : actor.publishedBy ?? undefined;
  if (editActorId) {
    await assertProjectAccess(workspaceId, row.projectId, editActorId, "edit");
  }

  const db = getDb();
  const sets: Record<string, unknown> = {};
  const changes: Array<{ type: string; data: Record<string, unknown> }> = [];
  const memberMap = await membersById(workspaceId);
  let addedAssignees: string[] = [];
  let removedAssignees: string[] = [];
  let descriptionMentions = new Set<string>();

  if (patch.title !== undefined) {
    const title = typeof patch.title === "string" ? patch.title.trim() : "";
    if (!title) throw new TacosError("Title cannot be empty");
    if (title.length > 500) throw new TacosError("Title must be at most 500 characters");
    if (title !== row.title) {
      sets.title = title;
      changes.push({ type: "title_changed", data: { from: row.title, to: title } });
    }
  }
  if (patch.description !== undefined && patch.description !== row.description) {
    if (typeof patch.description !== "string" || patch.description.length > 100_000) {
      throw new TacosError("Description must be at most 100,000 characters", 400);
    }
    sets.description = patch.description;
    changes.push({ type: "description_changed", data: {} });
  }
  // A task an agent published waits for review before anyone works on it: no status
  // change and no new assignee until a reviewer approves it.
  if (
    row.reviewStatus !== "approved" &&
    ((patch.status !== undefined && patch.status !== row.status) || patch.assigneeIds !== undefined)
  ) {
    throw new TacosError("This task is waiting for review", 409);
  }
  if (patch.status !== undefined && patch.status !== row.status) {
    if (!(STATUS_ORDER as readonly string[]).includes(patch.status)) {
      throw new TacosError(`Invalid status "${String(patch.status)}"`, 400);
    }
    await assertCanChangeStatus(row, actor, patch.status);
    sets.status = patch.status;
    changes.push({
      type: "status_changed",
      data: { from: row.status, to: patch.status },
    });
  }
  if (patch.priority !== undefined && patch.priority !== row.priority) {
    if (!Number.isInteger(patch.priority) || patch.priority < 0 || patch.priority > 4) {
      throw new TacosError("Priority must be an integer between 0 and 4", 400);
    }
    sets.priority = patch.priority;
    changes.push({
      type: "priority_changed",
      data: { from: row.priority, to: patch.priority },
    });
  }
  if (patch.dueDate !== undefined) {
    const dueDate = normalizeDueDate(patch.dueDate);
    if (dueDate !== (row.dueDate ?? null)) {
      sets.dueDate = dueDate;
      changes.push({ type: "due_changed", data: { from: row.dueDate, to: dueDate } });
      // A reminder without a deadline has nothing to count back from.
      if (!dueDate && row.reminder) {
        sets.reminder = null;
        changes.push({ type: "reminder_changed", data: { from: row.reminder, to: null } });
      }
    }
  }
  if (patch.estimate !== undefined) {
    const estimate = normalizeEstimate(patch.estimate);
    if (estimate !== (row.estimate ?? null)) {
      sets.estimate = estimate;
      changes.push({ type: "estimate_changed", data: { from: row.estimate ?? null, to: estimate } });
    }
  }
  if (patch.cycleId !== undefined) {
    const link = await resolveCycleLink(workspaceId, patch.cycleId);
    if (link.id !== (row.cycleId ?? null)) {
      let fromName: string | null = null;
      if (row.cycleId) {
        const [before] = await db
          .select({ name: cycles.name })
          .from(cycles)
          .where(eq(cycles.id, row.cycleId))
          .limit(1);
        fromName = before?.name ?? null;
      }
      sets.cycleId = link.id;
      changes.push({ type: "cycle_changed", data: { from: row.cycleId ?? null, to: link.id, fromName, toName: link.name } });
    }
  }
  if (patch.milestoneId !== undefined) {
    const link = await resolveMilestoneLink(workspaceId, patch.milestoneId, row.projectId);
    if (link.id !== (row.milestoneId ?? null)) {
      let fromName: string | null = null;
      if (row.milestoneId) {
        const [before] = await db
          .select({ name: projectMilestones.name })
          .from(projectMilestones)
          .where(eq(projectMilestones.id, row.milestoneId))
          .limit(1);
        fromName = before?.name ?? null;
      }
      sets.milestoneId = link.id;
      changes.push({ type: "milestone_changed", data: { from: row.milestoneId ?? null, to: link.id, fromName, toName: link.name } });
    }
  }
  if (patch.recurrence !== undefined) {
    const recurrence = normalizeRecurrence(patch.recurrence);
    if (recurrence !== (row.recurrence ?? null)) {
      sets.recurrence = recurrence;
      changes.push({
        type: "recurrence_changed",
        data: { to: recurrence ? RECURRENCE_META[recurrence].label : null },
      });
    }
  }
  if (patch.reminder !== undefined) {
    const effectiveDue = sets.dueDate !== undefined ? sets.dueDate : row.dueDate;
    const reminder = effectiveDue ? normalizeReminder(patch.reminder) : null;
    if (reminder !== (row.reminder ?? null)) {
      sets.reminder = reminder;
      changes.push({ type: "reminder_changed", data: { from: row.reminder, to: reminder } });
    }
  }
  if (patch.assigneeIds !== undefined) {
    const nextIds = [...new Set(patch.assigneeIds)];
    const currentRows = await db
      .select({ userId: issueAssignees.userId })
      .from(issueAssignees)
      .where(eq(issueAssignees.issueId, row.id));
    const currentIds = new Set(currentRows.map((entry) => entry.userId));
    addedAssignees = nextIds.filter((userId) => !currentIds.has(userId));
    const removedIds = currentRows
      .map((entry) => entry.userId)
      .filter((userId) => !nextIds.includes(userId));
    if (addedAssignees.length > 0 || removedIds.length > 0) {
      for (const assigneeId of nextIds) {
        if (!memberMap.has(assigneeId)) {
          throw new TacosError("Assignee is not a member of this workspace", 400);
        }
      }
      assertAgentAssignees(memberMap, actor, addedAssignees);
      removedAssignees = removedIds;
      await db.delete(issueAssignees).where(eq(issueAssignees.issueId, row.id));
      const now = nowIso();
      for (const assigneeId of nextIds) {
        await db
          .insert(issueAssignees)
          .values({ issueId: row.id, userId: assigneeId, createdAt: now });
      }
      changes.push({
        type: "assignee_changed",
        data: {
          from: currentRows.map(
            (entry) => memberMap.get(entry.userId)?.displayName ?? "unknown"
          ),
          to: nextIds.map((userId) => memberMap.get(userId)?.displayName ?? "unknown"),
        },
      });
    }
  }
  if (patch.parent !== undefined) {
    const next =
      typeof patch.parent === "string" && patch.parent.trim()
        ? await resolveParent(workspaceId, patch.parent, row.id, row.projectId)
        : null;
    if (next !== (row.parentId ?? null)) {
      sets.parentId = next;
      const parent = next ? await findIssueRow(workspaceId, next) : null;
      changes.push({
        type: "parent_changed",
        data: { from: row.parentId, to: parent?.identifier ?? null },
      });
    }
  }
  if (patch.labelNames !== undefined) {
    const wanted = await getOrCreateLabels(workspaceId, patch.labelNames);
    const current = await db
      .select({ labelId: issueLabels.labelId, name: labels.name })
      .from(issueLabels)
      .innerJoin(labels, eq(labels.id, issueLabels.labelId))
      .where(eq(issueLabels.issueId, row.id));
    const currentIds = new Set(current.map((c) => c.labelId));
    const wantedIds = new Set(wanted.map((w) => w.id));
    const added = wanted.filter((w) => !currentIds.has(w.id)).map((w) => w.name);
    const removed = current.filter((c) => !wantedIds.has(c.labelId)).map((c) => c.name);
    if (added.length > 0 || removed.length > 0) {
      await db.delete(issueLabels).where(eq(issueLabels.issueId, row.id));
      for (const label of wanted) {
        await db.insert(issueLabels).values({ issueId: row.id, labelId: label.id });
      }
      changes.push({ type: "labels_changed", data: { added, removed } });
    }
  }

  const labelChanged = changes.some((c) => c.type === "labels_changed");
  const assignmentChanged = changes.some((c) => c.type === "assignee_changed");
  if (Object.keys(sets).length > 0 || labelChanged || assignmentChanged) {
    sets.updatedAt = nowIso();
    await db.update(issues).set(sets).where(eq(issues.id, row.id));
    for (const change of changes) {
      await recordEvent(row.id, change.type, change.data, actor);
    }
    if (typeof sets.description === "string") {
      // Only members that the old text did not mention get a notice.
      const before = new Set(parseMentions(row.description ?? ""));
      const added = parseMentions(sets.description).filter((name) => !before.has(name));
      if (added.length) {
        descriptionMentions = await notifyMentions(
          workspaceId,
          row.id,
          added.map(mentionText).join(" "),
          actor
        );
      }
    }
    const assigneeChange = changes.find((c) => c.type === "assignee_changed");
    if (assigneeChange) {
      const actorUserId = actor.kind === "user" ? actor.userId : null;
      const issueTitle = (sets.title as string | undefined) ?? row.title;
      // U-11: being assigned opts you into the task's comment notices.
      await followIssueAssigneesByIds(workspaceId, row.id, addedAssignees);
      for (const assigneeId of addedAssignees) {
        if (assigneeId !== actorUserId) {
          await notifyAssigned(workspaceId, row.id, issueTitle, assigneeId, actor);
        }
      }
    }
  }

  if (addedAssignees.length || removedAssignees.length) {
    await syncAgentRuns({ workspaceId, issueId: row.id, actorUserId: actorViewerId(actor), added: addedAssignees, removed: removedAssignees });
  }

  await openNextOccurrence(workspaceId, row.id, actor);

  const detail = await getIssueDetail(workspaceId, row.id, actorViewerId(actor));
  if (!detail) throw new TacosError("Issue disappeared while updating", 500);
  const completed = changes.some(
    (change) =>
      change.type === "status_changed" &&
      (sets.status === "done" || sets.status === "canceled")
  );
  if (completed) await notifyViewSubscribers(workspaceId, detail, "completed", actor);
  // #80: the evaluator reads the task after its mutations, so conditions see new state.
  const statusChange = changes.find((change) => change.type === "status_changed");
  if (statusChange) {
    await emitTaskEvent(workspaceId, detail.issue, "task.status_changed", actor, statusChange.data);
  }
  for (const assigneeId of addedAssignees) {
    await emitTaskEvent(workspaceId, detail.issue, "task.assigned", actor, { assigneeId });
  }
  if (descriptionMentions.size > 0) {
    await emitTaskEvent(workspaceId, detail.issue, "task.mention", actor, {
      userIds: [...descriptionMentions],
    });
  }
  return detail;
}

// Marking a repeating task done opens the next one. The link is written only when it is
// still empty, so a second completion or a second call returns the same task.
export async function openNextOccurrence(
  workspaceId: string,
  idOrIdentifier: string,
  actor: MutationActor
): Promise<{ id: string } | null> {
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row || row.status !== "done" || !row.recurrence) return null;
  if (row.recurredInto) {
    return row.recurredInto.startsWith("pending:") ? null : { id: row.recurredInto };
  }
  const recurrence = normalizeRecurrence(row.recurrence);
  if (!recurrence) return null;
  const db = getDb();
  const claimToken = `pending:${crypto.randomUUID()}`;
  const claimed = db
    .update(issues)
    .set({ recurredInto: claimToken })
    .where(and(eq(issues.id, row.id), isNull(issues.recurredInto)))
    .returning({ id: issues.id })
    .all();
  if (claimed.length === 0) {
    const [winner] = await db
      .select({ recurredInto: issues.recurredInto })
      .from(issues)
      .where(eq(issues.id, row.id));
    return winner?.recurredInto && !winner.recurredInto.startsWith("pending:")
      ? { id: winner.recurredInto }
      : null;
  }
  try {
    const [project] = await db
      .select({ key: projects.key })
      .from(projects)
      .where(eq(projects.id, row.projectId));
    if (!project) {
      await db.update(issues).set({ recurredInto: null }).where(and(eq(issues.id, row.id), eq(issues.recurredInto, claimToken)));
      return null;
    }
    const assigneeRows = await db
      .select({ userId: issueAssignees.userId })
      .from(issueAssignees)
      .where(eq(issueAssignees.issueId, row.id));
    const labelRows = await db
      .select({ name: labels.name })
      .from(issueLabels)
      .innerJoin(labels, eq(labels.id, issueLabels.labelId))
      .where(eq(issueLabels.issueId, row.id));
    const created = await createIssue(
      workspaceId,
      {
        title: row.title,
        description: row.description,
        status: "todo",
        priority: row.priority as Priority,
        dueDate: addRecurrence(row.dueDate, recurrence),
        reminder: (row.reminder as ReminderPreset | null) ?? null,
        recurrence,
        project: project.key,
        parent: row.parentId,
        assigneeIds: assigneeRows.map((entry) => entry.userId),
        labelNames: labelRows.map((entry) => entry.name),
      },
      actor
    );
    await db
      .update(issues)
      .set({ recurredInto: created.issue.id })
      .where(and(eq(issues.id, row.id), eq(issues.recurredInto, claimToken)));
    return { id: created.issue.id };
  } catch (err) {
    await db
      .update(issues)
      .set({ recurredInto: null })
      .where(and(eq(issues.id, row.id), eq(issues.recurredInto, claimToken)));
    console.error("[openNextOccurrence]", err);
    return null;
  }
}

export async function moveIssue(
  workspaceId: string,
  idOrIdentifier: string,
  input: MoveIssueInput,
  actor: MutationActor
): Promise<IssueDetail> {
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  if (actor.kind === "user") {
    await assertProjectAccess(workspaceId, row.projectId, actor.userId, "edit");
  }
  if (row.reviewStatus === "rejected") {
    throw new TacosError("This task was rejected and cannot be modified", 409);
  }

  const db = getDb();
  const sets: Record<string, unknown> = {};
  const changes: Array<{ type: string; data: Record<string, unknown> }> = [];

  if (input.status !== undefined) {
    if (!(STATUS_ORDER as readonly string[]).includes(input.status)) {
      throw new TacosError(`Invalid status "${String(input.status)}"`, 400);
    }
    if (input.status !== row.status) {
      if (row.reviewStatus !== "approved") {
        throw new TacosError("This task is waiting for review", 409);
      }
      await assertCanChangeStatus(row, actor, input.status);
      sets.status = input.status;
      changes.push({ type: "status_changed", data: { from: row.status, to: input.status } });
    }
  }

  const targetStatus = input.status ?? (row.status as Status);
  // Positions only matter relative to the two cards the drop landed between, so read
  // just those instead of renumbering the whole column.
  const neighbourIds = [input.beforeId, input.afterId].filter(
    (value): value is string => typeof value === "string" && value.length > 0 && value !== row.id
  );
  const neighbourRows =
    neighbourIds.length > 0
      ? await db
          .select({ id: issues.id, position: issues.position })
          .from(issues)
          .where(and(eq(issues.workspaceId, workspaceId), inArray(issues.id, neighbourIds)))
      : [];
  const positionById = new Map(neighbourRows.map((entry) => [entry.id, entry.position]));
  const above = input.beforeId && input.beforeId !== row.id ? positionById.get(input.beforeId) : undefined;
  const below = input.afterId && input.afterId !== row.id ? positionById.get(input.afterId) : undefined;

  let position: number;
  if (above !== undefined && below !== undefined) {
    position = (above + below) / 2;
    const lo = Math.min(above, below);
    const hi = Math.max(above, below);
    if (!(position > lo && position < hi)) {
      // Float64 midpoint collapsed: re-space the target column evenly inside an IMMEDIATE tx.
      position = db.transaction((tx) => {
        const column = tx
          .select({ id: issues.id })
          .from(issues)
          .where(and(eq(issues.workspaceId, workspaceId), eq(issues.status, targetStatus), isNull(issues.deletedAt)))
          .orderBy(asc(issues.position), asc(issues.id))
          .all();
        const fresh = new Map<string, number>();
        column.forEach((entry, idx) => {
          const p = (idx + 1) * 1024;
          fresh.set(entry.id, p);
          tx.update(issues).set({ position: p }).where(eq(issues.id, entry.id)).run();
        });
        const a = input.beforeId ? fresh.get(input.beforeId) : undefined;
        const b = input.afterId ? fresh.get(input.afterId) : undefined;
        if (a !== undefined && b !== undefined) return (a + b) / 2;
        return (column.length + 1) * 1024;
      }, { behavior: "immediate" });
    }
  } else if (above !== undefined) {
    // Dropped at the bottom of the column.
    position = above - 1;
  } else if (below !== undefined) {
    // Dropped at the top of the column.
    position = below + 1;
  } else {
    const [top] = await db
      .select({ max: sql<number>`COALESCE(MAX(position), 0)` })
      .from(issues)
      .where(eq(issues.workspaceId, workspaceId));
    position = Number(top?.max ?? 0) + 1;
  }

  if (position !== row.position) {
    sets.position = position;
    if (changes.length === 0) changes.push({ type: "reordered", data: {} });
  }

  if (Object.keys(sets).length > 0) {
    sets.updatedAt = nowIso();
    await db.update(issues).set(sets).where(eq(issues.id, row.id));
    for (const change of changes) {
      await recordEvent(row.id, change.type, change.data, actor);
    }
  }

  await openNextOccurrence(workspaceId, row.id, actor);

  const detail = await getIssueDetail(workspaceId, row.id, actorViewerId(actor));
  if (!detail) throw new TacosError("Issue disappeared while moving", 500);
  if (
    input.status &&
    input.status !== row.status &&
    (input.status === "done" || input.status === "canceled")
  ) {
    await notifyViewSubscribers(workspaceId, detail, "completed", actor);
  }
  if (input.status && input.status !== row.status) {
    await emitTaskEvent(workspaceId, detail.issue, "task.status_changed", actor, {
      from: row.status,
      to: input.status,
    });
  }
  return detail;
}

/**
 * Moves a top-level task to another project. The identifier is reallocated inside the
 * target project; a task with subtasks is refused so a tree never straddles projects.
 */
export async function moveIssueToProject(
  workspaceId: string,
  idOrIdentifier: string,
  projectIdOrKey: string,
  actor: MutationActor
): Promise<IssueDetail> {
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  if (actor.kind === "user") {
    await assertProjectAccess(workspaceId, row.projectId, actor.userId, "edit");
  }
  const target = await findProjectRow(workspaceId, projectIdOrKey);
  if (!target) throw new TacosError(`Project "${projectIdOrKey}" not found`, 404);
  if (actor.kind === "user") {
    await assertProjectAccess(workspaceId, target.id, actor.userId, "edit");
  }
  if (target.id === row.projectId) {
    const unchanged = await getIssueDetail(workspaceId, row.id, actorViewerId(actor));
    if (!unchanged) throw new TacosError("Task not found", 404);
    return unchanged;
  }
  if (row.parentId) {
    const parent = await findIssueRow(workspaceId, row.parentId);
    if (!parent || parent.projectId !== target.id) {
      throw new TacosError("A subtask stays in its parent's project", 400);
    }
  }
  const db = getDb();
  const child = db
    .select({ id: issues.id })
    .from(issues)
    .where(eq(issues.parentId, row.id))
    .limit(1)
    .get();
  if (child) {
    throw new TacosError(
      "Move or detach its subtasks before moving this task",
      409,
      "Subtasks stay in their parent's project"
    );
  }
  const source = await findProjectRow(workspaceId, row.projectId);
  const now = nowIso();
  db.transaction((tx) => {
    // Allocate the number against the target project in the same statement that moves it.
    // A milestone belongs to one project, so the moved task loses its old one.
    tx.run(sql`UPDATE issues SET
      number = (SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = ${target.id}),
      project_id = ${target.id}, milestone_id = NULL, updated_at = ${now}
      WHERE id = ${row.id}`);
    tx.run(sql`UPDATE issues SET identifier = (SELECT key FROM projects WHERE id = ${target.id}) || '-' || number WHERE id = ${row.id}`);
  });
  if (row.milestoneId) {
    await recordEvent(row.id, "milestone_changed", { from: row.milestoneId, to: null }, actor);
  }
  await recordEvent(
    row.id,
    "project_changed",
    {
      from: source?.name ?? row.projectId,
      to: target.name,
      fromProjectId: row.projectId,
      toProjectId: target.id,
    },
    actor
  );
  // The task's whole history follows it into the new project, so Activity never keeps
  // showing a moved task to the project it left.
  await getDb().update(events).set({ projectId: target.id }).where(eq(events.issueId, row.id));
  const detail = await getIssueDetail(workspaceId, row.id, actorViewerId(actor));
  if (!detail) throw new TacosError("Issue disappeared while moving", 500);
  return detail;
}

export type BulkTaskPatch = {
  status?: Status;
  assigneeIds?: string[];
  priority?: Priority;
  dueDate?: string | null;
  labelAdd?: string[];
  labelRemove?: string[];
  projectId?: string;
};

export type BulkTaskResult = { id: string; ok: boolean; error?: string };

/**
 * Applies one patch to up to 100 tasks. Each task is its own mutation (status
 * ownership, activity events, recurrence and notifications all run), so one
 * refusal does not stop the rest; the caller gets a per-task result.
 */
export async function bulkUpdateIssues(
  workspaceId: string,
  ids: string[],
  patch: BulkTaskPatch,
  actor: MutationActor
): Promise<{ results: BulkTaskResult[]; updated: number }> {
  if (!Array.isArray(ids) || ids.length === 0) throw new TacosError("Select at least one task", 400);
  if (ids.length > 100) throw new TacosError("Select at most 100 tasks per batch", 400);
  const unique = [...new Set(ids)];
  if (unique.length !== ids.length) throw new TacosError("The batch repeats a task", 400);
  const hasPatch =
    patch.status !== undefined ||
    patch.assigneeIds !== undefined ||
    patch.priority !== undefined ||
    patch.dueDate !== undefined ||
    patch.labelAdd?.length ||
    patch.labelRemove?.length ||
    patch.projectId !== undefined;
  if (!hasPatch) throw new TacosError("Choose a change to apply", 400);
  if (patch.assigneeIds !== undefined) {
    const members = await membersById(workspaceId);
    for (const assigneeId of patch.assigneeIds) {
      if (!members.has(assigneeId)) throw new TacosError("Assignee is not a member of this workspace", 400);
    }
    assertAgentAssignees(members, actor, patch.assigneeIds);
  }
  if (patch.projectId !== undefined) {
    const target = await findProjectRow(workspaceId, patch.projectId);
    if (!target) throw new TacosError("Project not found", 404);
    if (actor.kind === "user") {
      await assertProjectAccess(workspaceId, target.id, actor.userId, "edit");
    }
  }
  const db = getDb();
  const resolvedRows = new Map<string, IssueRow | null>();
  for (const rawId of unique) {
    resolvedRows.set(rawId, await findIssueRow(workspaceId, rawId));
  }
  const canonicalIds = [...new Set([...resolvedRows.values()].filter((r): r is IssueRow => r !== null).map((r) => r.id))];
  const add = [...new Set((patch.labelAdd ?? []).map((name) => name.trim()).filter(Boolean))];
  const remove = new Set((patch.labelRemove ?? []).map((name) => name.trim()).filter(Boolean));
  const labelsByTask = new Map<string, string[]>();
  if ((add.length > 0 || remove.size > 0) && canonicalIds.length > 0) {
    const rows = db
      .select({ issueId: issueLabels.issueId, name: labels.name })
      .from(issueLabels)
      .innerJoin(labels, eq(labels.id, issueLabels.labelId))
      .where(inArray(issueLabels.issueId, canonicalIds))
      .all();
    for (const row of rows) {
      const list = labelsByTask.get(row.issueId) ?? [];
      list.push(row.name);
      labelsByTask.set(row.issueId, list);
    }
  }
  const results: BulkTaskResult[] = [];
  let updated = 0;
  for (const id of unique) {
    const row = resolvedRows.get(id) ?? null;
    if (!row) {
      results.push({ id, ok: false, error: "Task not found" });
      continue;
    }
    if (actor.kind === "user" && !(await findVisibleIssueRow(workspaceId, row.id, actor.userId))) {
      results.push({ id, ok: false, error: "Task not found" });
      continue;
    }
    const errors: string[] = [];
    if (patch.projectId !== undefined && patch.projectId !== row.projectId) {
      try {
        await moveIssueToProject(workspaceId, row.id, patch.projectId, actor);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : "Could not move the task");
      }
    }
    const changes: UpdateIssueInput = {};
    if (patch.status !== undefined) changes.status = patch.status;
    if (patch.assigneeIds !== undefined) changes.assigneeIds = [...new Set(patch.assigneeIds)];
    if (patch.priority !== undefined) changes.priority = patch.priority;
    if (patch.dueDate !== undefined) changes.dueDate = patch.dueDate;
    if (add.length > 0 || remove.size > 0) {
      const current = labelsByTask.get(row.id) ?? [];
      changes.labelNames = [...new Set([...current.filter((name) => !remove.has(name)), ...add])];
    }
    try {
      if (Object.keys(changes).length > 0) {
        await updateIssue(workspaceId, row.id, changes, actor);
      }
      if (errors.length > 0) results.push({ id, ok: false, error: errors.join("; ") });
      else {
        updated += 1;
        results.push({ id, ok: true });
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "Could not update the task");
      results.push({ id, ok: false, error: errors.join("; ") });
    }
  }
  return { results, updated };
}

// Deleting an issue sends it to the Trash rather than erasing it: comments and history
// stay attached so a restore brings the issue back exactly as it was.
export type IssueClaim = {
  id: string;
  identifier: string;
  claimedBy: string | null;
  claimedAt: string | null;
  claimExpiresAt?: string | null;
  claimedAgentName?: string | null;
};

// H-COLLAB-01: claim is one conditional UPDATE, so two parallel claims cannot both win.
// Supports optional `ttlMinutes` (lazy lease expiry) and `agentName` attribution for external MCP workers.
export async function claimIssue(
  workspaceId: string,
  idOrIdentifier: string,
  userId: string,
  actor?: MutationActor,
  options?: { ttlMinutes?: number | null; agentName?: string | null }
): Promise<IssueClaim> {
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  await assertProjectAccess(workspaceId, row.projectId, userId, "edit");
  if (row.reviewStatus !== "approved") throw new TacosError("This task is waiting for review", 409);
  if (row.status === "done" || row.status === "canceled") throw new TacosError("This task is closed", 409);
  const now = nowIso();
  const ttl = typeof options?.ttlMinutes === "number" && Number.isFinite(options.ttlMinutes) && options.ttlMinutes > 0
    ? Math.min(24 * 60, Math.max(1, options.ttlMinutes))
    : null;
  const claimExpiresAt = ttl ? new Date(Date.now() + ttl * 60_000).toISOString() : null;
  const claimedAgentName = options?.agentName?.trim().slice(0, 40) || null;
  const updated = await getDb()
    .update(issues)
    .set({ claimedBy: userId, claimedAt: now, claimExpiresAt, claimedAgentName, updatedAt: now })
    .where(
      and(
        eq(issues.workspaceId, workspaceId),
        eq(issues.id, row.id),
        isNull(issues.deletedAt),
        or(isNull(issues.claimedBy), lt(issues.claimExpiresAt, now)),
        eq(issues.reviewStatus, "approved")
      )
    )
    .returning({ id: issues.id });
  if (updated.length === 0) throw new TacosError("Someone else already claimed this task", 409);
  const claimActor = actor ?? (await userActor(userId));
  // U-11: claiming is a hand-raise, so the claimer follows the task.
  await autoFollow(workspaceId, userId, "issue", row.id, "assignee");
  await recordEvent(row.id, "claimed", claimedAgentName ? { agentName: claimedAgentName } : {}, claimActor);
  await notifyClaimWatchers(workspaceId, row.id, "claimed", userId);
  await emitTaskEvent(workspaceId, row, "task.claimed", claimActor, { userId });
  return { id: row.id, identifier: row.identifier, claimedBy: userId, claimedAt: now, claimExpiresAt, claimedAgentName };
}

// Only the current claimer can release. Reassign comes in a later id with notifications.
export async function releaseIssue(
  workspaceId: string,
  idOrIdentifier: string,
  userId: string,
  actor?: MutationActor
): Promise<IssueClaim> {
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  const updated = await getDb()
    .update(issues)
    .set({ claimedBy: null, claimedAt: null, claimExpiresAt: null, claimedAgentName: null, updatedAt: nowIso() })
    .where(and(eq(issues.workspaceId, workspaceId), eq(issues.id, row.id), eq(issues.claimedBy, userId)))
    .returning({ id: issues.id });
  if (updated.length === 0) throw new TacosError("Only the person who claimed this task can release it", 403);
  const releaseActor = actor ?? (await userActor(userId));
  await recordEvent(row.id, "released", {}, releaseActor);
  await notifyClaimWatchers(workspaceId, row.id, "released", userId);
  await emitTaskEvent(workspaceId, row, "task.released", releaseActor, { userId });
  return { id: row.id, identifier: row.identifier, claimedBy: null, claimedAt: null, claimExpiresAt: null, claimedAgentName: null };
}

// The claimer hands the task to another workspace member. The new claimer gets a notification.
export async function transferClaim(
  workspaceId: string,
  idOrIdentifier: string,
  fromUserId: string,
  toUserId: string
): Promise<IssueClaim> {
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  await assertProjectAccess(workspaceId, row.projectId, fromUserId, "edit");
  const [member] = await getDb()
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .innerJoin(users, and(eq(users.id, workspaceMembers.userId), eq(users.kind, "person")))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, toUserId)));
  if (!member) throw new TacosError("That person is not a member of this workspace", 400);
  const toAccess = await getProjectAccess(workspaceId, row.projectId, toUserId);
  if (!toAccess.canView || !toAccess.canEditWork) {
    throw new TacosError("That member cannot edit tasks in this project", 403);
  }
  const now = nowIso();
  const updated = await getDb()
    .update(issues)
    .set({ claimedBy: toUserId, claimedAt: now, updatedAt: now })
    .where(and(eq(issues.workspaceId, workspaceId), eq(issues.id, row.id), eq(issues.claimedBy, fromUserId)))
    .returning({ id: issues.id });
  if (updated.length === 0) throw new TacosError("Only the person who claimed this task can hand it over", 403);
  const actor = await userActor(fromUserId);
  await recordEvent(row.id, "claim_transferred", { to: toUserId }, actor);
  if (toUserId !== fromUserId) {
    await notify({ workspaceId, userId: toUserId, issueId: row.id, type: "claim_transferred", body: actor.displayName, data: { actorName: actor.displayName } });
  }
  await emitTaskEvent(workspaceId, row, "task.released", actor, { userId: fromUserId });
  await emitTaskEvent(workspaceId, row, "task.claimed", actor, {
    userId: toUserId,
    fromUserId,
  });
  return { id: row.id, identifier: row.identifier, claimedBy: toUserId, claimedAt: now };
}

// Claim notices store the actor's name in body. The inbox builds the localized sentence from it.
export type ClaimNotice = "claimed" | "released" | "claim_transferred";

async function userActor(userId: string): Promise<MutationActor & { kind: "user" }> {
  const [user] = await getDb().select({ displayName: users.displayName }).from(users).where(eq(users.id, userId));
  return { kind: "user", userId, displayName: user?.displayName ?? "" };
}

// The creator and the assignees follow a task. The person who acts gets no notice.
// H-COLLAB-10: notify each workspace member that the text mentions, except the actor and
// the ids in `skip`. Returns the ids that got a notice. U-11: a mention also follows.
async function notifyMentions(
  workspaceId: string,
  issueId: string,
  text: string,
  actor: MutationActor,
  skip: Set<string> = new Set()
): Promise<Set<string>> {
  const names = parseMentions(text);
  const sent = new Set<string>();
  if (names.length === 0) return sent;
  // An agent-published task was still triggered by the person who ran the agent.
  const actorUserId =
    actor.kind === "user" ? actor.userId : (actor.publishedBy ?? null);
  const who = actor.kind === "user" ? actor.displayName : `Agent (${actor.label})`;
  // A project view must not notify someone who cannot open that project.
  const [issueRow] = await getDb()
    .select({ projectId: issues.projectId })
    .from(issues)
    .where(eq(issues.id, issueId))
    .limit(1);
  const projectAccess = new Map<string, boolean>();
  for (const member of await listMembers(workspaceId)) {
    if (!names.includes(member.username.toLowerCase())) continue;
    if (member.id === actorUserId || skip.has(member.id)) continue;
    if (issueRow) {
      let allowed = projectAccess.get(member.id);
      if (allowed === undefined) {
        allowed = await memberSeesProject(workspaceId, issueRow.projectId, member.id);
        projectAccess.set(member.id, allowed);
      }
      if (!allowed) continue;
    }
    // U-11: a mention is a follow signal, even when the person was not watching.
    await autoFollow(workspaceId, member.id, "issue", issueId, "mention");
    await notify({ workspaceId, userId: member.id, issueId, type: "mentioned", body: who, data: { actorName: who } });
    sent.add(member.id);
  }
  // A personal agent does not take work from a mention; its owner hears about it instead.
  const { mentionTargets } = await import("@/lib/org/mention-targets");
  for (const agent of mentionTargets(workspaceId, names).personalAgents) {
    if (agent.ownerId === actorUserId || skip.has(agent.ownerId) || sent.has(agent.ownerId)) continue;
    if (issueRow && !(await memberSeesProject(workspaceId, issueRow.projectId, agent.ownerId))) continue;
    await autoFollow(workspaceId, agent.ownerId, "issue", issueId, "mention");
    await notify({
      workspaceId,
      userId: agent.ownerId,
      issueId,
      type: "mentioned",
      body: who,
      data: { actorName: who, agentName: agent.agentName },
    });
    sent.add(agent.ownerId);
  }
  return sent;
}

// A blocker goes to the assignees, who can clear it. When the reporter is the only
// assignee, or the task has none, it goes to the person who opened the task, then the
// project lead, then the workspace owner. The reporter is never notified.
async function blockerRecipient(workspaceId: string, row: IssueRow, actorId: string): Promise<string[]> {
  const db = getDb();
  const assignees = await db
    .select({ userId: issueAssignees.userId })
    .from(issueAssignees)
    .where(eq(issueAssignees.issueId, row.id));
  const others = assignees.map((assignee) => assignee.userId).filter((userId) => userId !== actorId);
  if (others.length > 0) return others;
  const [project] = await db
    .select({ createdBy: projects.createdBy })
    .from(projects)
    .where(eq(projects.id, row.projectId));
  const [workspace] = await db
    .select({ createdBy: workspaces.createdBy })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  for (const userId of [row.createdBy, project?.createdBy, workspace?.createdBy]) {
    if (userId && userId !== actorId) return [userId];
  }
  return [];
}

// An agent has no person of its own, so a blocker reported through an API key is
// authored by the person the key belongs to while the event names the key.
export async function reportBlocker(
  workspaceId: string,
  idOrIdentifier: string,
  body: string,
  actor: MutationActor,
  options: { reportedById?: string } = {}
): Promise<{ id: string }> {
  const authorId = actor.kind === "user" ? actor.userId : options.reportedById;
  if (!authorId) {
    throw new TacosError(
      "Only a member can report a blocker",
      403,
      "Use an API key that belongs to a member, or report from the task panel."
    );
  }
  const text = typeof body === "string" ? body.trim() : "";
  if (!text) throw new TacosError("Say what is blocking this task", 400);
  if (text.length > 5_000) throw new TacosError("Blocker description is too long (5k characters max)", 400);
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  await assertProjectAccess(workspaceId, row.projectId, authorId, "edit");
  const id = crypto.randomUUID();
  await getDb().insert(blockers).values({
    id,
    issueId: row.id,
    authorId,
    body: text,
    createdAt: nowIso(),
  });
  await recordEvent(row.id, "blocker_reported", { body: text }, actor);
  const who = actor.kind === "user" ? actor.displayName : `Agent (${actor.label})`;
  for (const userId of await blockerRecipient(workspaceId, row, authorId)) {
    if (!(await memberSeesProject(workspaceId, row.projectId, userId))) continue;
    if (getDb().$client.prepare("SELECT 1 FROM users WHERE id = ? AND kind = 'agent'").get(userId)) continue;
    await notify({ workspaceId, userId, issueId: row.id, type: "blocker", body: who, data: { actorName: who } });
  }
  return { id };
}

// Walk what `blockedById` waits on. Reaching `issueId` means the new link would loop.
async function dependencyLoops(issueId: string, blockedById: string): Promise<boolean> {
  const db = getDb();
  const seen = new Set<string>();
  const pending = [blockedById];
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || seen.has(current)) continue;
    if (current === issueId) return true;
    seen.add(current);
    const next = await db
      .select({ blockedById: issueDependencies.blockedById })
      .from(issueDependencies)
      .where(eq(issueDependencies.issueId, current));
    pending.push(...next.map((row) => row.blockedById));
  }
  return false;
}

export async function addDependency(
  workspaceId: string,
  idOrIdentifier: string,
  blockedBy: string,
  viewerId: string | undefined,
  actor: MutationActor
): Promise<IssueDetail> {
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  if (viewerId) await assertProjectAccess(workspaceId, row.projectId, viewerId, "edit");
  const blocker = await findIssueRow(workspaceId, blockedBy);
  if (!blocker) throw new TacosError(`Issue "${blockedBy}" not found`, 404);
  await assertSeesIssue(workspaceId, blockedBy, viewerId);
  if (row.id === blocker.id) throw new TacosError("A task cannot depend on itself", 400);
  const db = getDb();
  const inserted = db.transaction((tx) => {
    const seen = new Set<string>();
    const pending = [blocker.id];
    while (pending.length > 0) {
      const current = pending.pop();
      if (!current || seen.has(current)) continue;
      if (current === row.id) throw new TacosError("That dependency would loop", 400);
      seen.add(current);
      const next = tx
        .select({ blockedById: issueDependencies.blockedById })
        .from(issueDependencies)
        .where(eq(issueDependencies.issueId, current))
        .all();
      pending.push(...next.map((entry) => entry.blockedById));
    }
    const existing = tx
      .select({ issueId: issueDependencies.issueId })
      .from(issueDependencies)
      .where(and(eq(issueDependencies.issueId, row.id), eq(issueDependencies.blockedById, blocker.id)))
      .limit(1)
      .get();
    if (existing) return false;
    tx.insert(issueDependencies).values({
      issueId: row.id,
      blockedById: blocker.id,
      createdAt: nowIso(),
    }).run();
    return true;
  }, { behavior: "immediate" });
  if (inserted) {
    await recordEvent(row.id, "dependency_added", { task: blocker.identifier }, actor);
  }
  const detail = await getIssueDetail(workspaceId, row.id, viewerId);
  if (!detail) throw new TacosError("Issue disappeared while updating", 500);
  return detail;
}

export async function removeDependency(
  workspaceId: string,
  idOrIdentifier: string,
  blockedBy: string,
  viewerId: string | undefined,
  actor: MutationActor
): Promise<IssueDetail> {
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  if (viewerId) await assertProjectAccess(workspaceId, row.projectId, viewerId, "edit");
  const blocker = await findIssueRow(workspaceId, blockedBy);
  if (!blocker) throw new TacosError(`Issue "${blockedBy}" not found`, 404);
  await assertSeesIssue(workspaceId, blockedBy, viewerId);
  const removed = await getDb()
    .delete(issueDependencies)
    .where(and(eq(issueDependencies.issueId, row.id), eq(issueDependencies.blockedById, blocker.id)))
    .returning({ issueId: issueDependencies.issueId });
  if (removed.length > 0) {
    await recordEvent(row.id, "dependency_removed", { task: blocker.identifier }, actor);
  }
  const detail = await getIssueDetail(workspaceId, row.id, viewerId);
  if (!detail) throw new TacosError("Issue disappeared while updating", 500);
  return detail;
}

async function notifyClaimWatchers(workspaceId: string, issueId: string, type: ClaimNotice, actorId: string) {
  // U-11: the watcher list replaces the old creator/assignee set, so an Unfollow
  // stops claim notices too. Explicit mutes already filter inside notify().
  const watchers = new Set(await watcherIds(workspaceId, "issue", issueId));
  watchers.delete(actorId);
  const [issueRow] = await getDb()
    .select({ projectId: issues.projectId })
    .from(issues)
    .where(eq(issues.id, issueId))
    .limit(1);
  const actor = await userActor(actorId);
  for (const userId of watchers) {
    if (issueRow && !(await memberSeesProject(workspaceId, issueRow.projectId, userId))) continue;
    await notify({ workspaceId, userId, issueId, type, body: actor.displayName, data: { actorName: actor.displayName } });
  }
}

export type PendingReviewIssue = {
  id: string;
  identifier: string;
  number: number;
  title: string;
  description: string;
  status: Status;
  projectName: string;
  projectColor: string;
  projectIcon: string | null;
  publishedBy: string | null;
  publisherName: string | null;
  createdVia: Via;
  createdAt: string;
  // U-11 review thread: how many marked review comments the task carries, and the
  // newest one for a deep link from the queue.
  reviewCommentCount: number;
  latestReviewCommentId: string | null;
};

// Agent-published tasks that wait for a person to approve or reject them (H-COLLAB-03).
export async function listPendingReview(workspaceId: string, viewerId?: string): Promise<PendingReviewIssue[]> {
  const conditions = [
    eq(issues.workspaceId, workspaceId),
    isNull(issues.deletedAt),
    isNull(projects.deletedAt),
    eq(issues.reviewStatus, "pending"),
  ];
  if (viewerId && !(await seesAllTasks(workspaceId, viewerId))) {
    conditions.push(ownIssueProjectCondition(viewerId));
  }
  const rows = await getDb()
    .select({
      id: issues.id,
      identifier: issues.identifier,
      number: issues.number,
      title: issues.title,
      description: issues.description,
      status: issues.status,
      projectName: projects.name,
      projectColor: projects.color,
      projectIcon: projects.icon,
      publishedBy: issues.publishedBy,
      publisherName: users.displayName,
      createdVia: issues.createdVia,
      createdAt: issues.createdAt,
    })
    .from(issues)
    .leftJoin(projects, eq(projects.id, issues.projectId))
    .leftJoin(users, eq(users.id, issues.publishedBy))
    .where(and(...conditions))
    .orderBy(sql`${issues.createdAt} ASC`);
  const threadRows = rows.length
    ? await getDb()
        .select({ id: comments.id, issueId: comments.issueId })
        .from(comments)
        .where(
          and(
            inArray(comments.issueId, rows.map((row) => row.id)),
            isNotNull(comments.reviewState),
            isNull(comments.deletedAt)
          )
        )
        .orderBy(desc(comments.createdAt))
    : [];
  const threads = new Map<string, { count: number; latest: string }>();
  for (const comment of threadRows) {
    const current = threads.get(comment.issueId) ?? { count: 0, latest: comment.id };
    current.count += 1;
    threads.set(comment.issueId, current);
  }
  return rows.map((row) => ({
    ...row,
    status: row.status as Status,
    projectName: row.projectName ?? "(no project)",
    projectColor: row.projectColor ?? DEFAULT_PROJECT_COLOR,
    projectIcon: row.projectIcon ?? null,
    createdVia: row.createdVia as Via,
    reviewCommentCount: threads.get(row.id)?.count ?? 0,
    latestReviewCommentId: threads.get(row.id)?.latest ?? null,
  }));
}

export type ReviewDecision = "approve" | "reject";

async function resolveReviewRequests(workspaceId: string, issueId: string) {
  await getDb().update(notifications).set({ state: "done", archiveReceipt: null })
    .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.issueId, issueId),
      eq(notifications.type, "review_request"), ne(notifications.state, "done")));
}

// Only a person reviews, never an agent. One conditional UPDATE so two reviewers cannot both decide.
// External callers review as the person their key belongs to; `actor` keeps the key in
// the timeline while `reviewedBy` stays that person.
export async function reviewIssue(
  workspaceId: string,
  idOrIdentifier: string,
  reviewerId: string,
  decision: ReviewDecision,
  actor?: MutationActor
): Promise<{ id: string; reviewStatus: ReviewStatus; reviewedBy: string; reviewedAt: string }> {
  if (decision !== "approve" && decision !== "reject") throw new TacosError("Unknown review decision", 400);
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  await assertProjectAccess(workspaceId, row.projectId, reviewerId, "edit");
  if (
    actor?.kind === "key" &&
    decision === "approve" &&
    (!row.publishedBy || row.publishedBy === reviewerId || row.claimedBy === reviewerId)
  ) {
    throw new TacosError("External API keys cannot self-approve pending tasks", 403);
  }
  const now = nowIso();
  const reviewStatus: ReviewStatus = decision === "approve" ? "approved" : "rejected";
  const updated = await getDb()
    .update(issues)
    .set({ reviewStatus, reviewedBy: reviewerId, reviewedAt: now, updatedAt: now })
    .where(and(eq(issues.workspaceId, workspaceId), eq(issues.id, row.id), eq(issues.reviewStatus, "pending")))
    .returning({ id: issues.id });
  if (updated.length === 0) throw new TacosError("This task is not waiting for review", 409);
  const reviewer = actor ?? (await userActor(reviewerId));
  await recordEvent(row.id, decision === "approve" ? "review_approved" : "review_rejected", {}, reviewer);
  await resolveReviewRequests(workspaceId, row.id);
  if (decision === "approve") await announceApprovedTask(workspaceId, row, reviewerId, reviewer);
  return { id: row.id, reviewStatus, reviewedBy: reviewerId, reviewedAt: now };
}

// Approval puts an agent-published task in the pool: its assignees hear about it now,
// not at publish time, when it was only in the review queue.
async function announceApprovedTask(workspaceId: string, row: IssueRow, reviewerId: string | null, reviewer: MutationActor) {
  const assigned = await getDb()
    .select({ userId: issueAssignees.userId })
    .from(issueAssignees)
    .where(eq(issueAssignees.issueId, row.id));
  if (assigned.length === 0) return;
  await syncAgentRuns({ workspaceId, issueId: row.id, actorUserId: reviewerId ?? undefined, added: assigned.map((entry) => entry.userId), removed: [] });
  for (const { userId } of assigned) {
    if (userId !== reviewerId) await notifyAssigned(workspaceId, row.id, row.title, userId, reviewer);
  }
  const detail = await getIssueDetail(workspaceId, row.id, reviewerId ?? undefined);
  if (!detail) return;
  for (const { userId } of assigned) {
    await emitTaskEvent(workspaceId, detail.issue, "task.assigned", reviewer, { assigneeId: userId });
  }
}

export async function deleteIssue(
  workspaceId: string,
  idOrIdentifier: string,
  actor?: MutationActor
): Promise<Issue> {
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  const actorUserId = actor?.kind === "user" ? actor.userId : actor?.publishedBy ?? undefined;
  if (actorUserId) await assertProjectAccess(workspaceId, row.projectId, actorUserId, "edit");
  await getDb()
    .update(issues)
    .set({ deletedAt: nowIso() })
    .where(and(eq(issues.workspaceId, workspaceId), eq(issues.id, row.id)));
  if (actor) await recordEvent(row.id, "deleted", {}, actor);
  return {
    id: row.id,
    number: row.number,
    identifier: row.identifier,
    title: row.title,
    description: row.description,
    status: row.status as Status,
    priority: row.priority as Priority,
    projectId: row.projectId,
    parentId: row.parentId ?? null,
    projectKey: "",
    projectName: "",
    projectColor: DEFAULT_PROJECT_COLOR,
    projectIcon: null,
    assignees: [],
    dueDate: row.dueDate ?? null,
    estimate: row.estimate ?? null,
    cycleId: row.cycleId ?? null,
    milestoneId: row.milestoneId ?? null,
    reminder: (row.reminder as ReminderPreset | null) ?? null,
    recurrence: (row.recurrence as Recurrence | null) ?? null,
    createdBy: row.createdBy,
    createdVia: row.createdVia as Via,
    claimedBy: row.claimedBy ?? null,
    claimedAt: row.claimedAt ?? null,
    publishedBy: row.publishedBy ?? null,
    sourceThreadId: row.sourceThreadId ?? null,
    reviewStatus: row.reviewStatus as ReviewStatus,
    reviewedBy: row.reviewedBy ?? null,
    reviewedAt: row.reviewedAt ?? null,
    squadId: row.squadId ?? null,
    squadName: null,
    squadLeaderId: null,
    ...NO_DELEGATION,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// Documents keep referencing a task after it lands in the Trash. The Overview uses
// these titles to fall back to plain text instead of drawing a dead chip.
export async function trashedIssueTitles(
  workspaceId: string,
  ids: string[],
  viewerId?: string
): Promise<Record<string, string>> {
  if (ids.length === 0) return {};
  const conditions = [
    eq(issues.workspaceId, workspaceId),
    inArray(issues.id, ids),
    isNotNull(issues.deletedAt),
  ];
  if (viewerId && !(await seesAllTasks(workspaceId, viewerId))) {
    conditions.push(sql`EXISTS (
      SELECT 1 FROM projects trashed_p
      WHERE trashed_p.id = ${issues.projectId} AND (
        trashed_p.created_by = ${viewerId} OR EXISTS (
          SELECT 1 FROM project_members trashed_pm
          WHERE trashed_pm.project_id = trashed_p.id AND trashed_pm.user_id = ${viewerId}
        )
      )
    )`);
  }
  const rows = await getDb()
    .select({ id: issues.id, title: issues.title })
    .from(issues)
    .where(and(...conditions));
  return Object.fromEntries(rows.map((row) => [row.id, row.title]));
}

export type TrashedIssue = {
  id: string;
  identifier: string;
  number: number;
  title: string;
  status: Status;
  deletedAt: string;
  projectId: string;
  projectName: string;
  projectColor: string;
  projectIcon: string | null;
};

export async function listTrashedIssues(workspaceId: string, viewerId?: string): Promise<TrashedIssue[]> {
  const conditions = [eq(issues.workspaceId, workspaceId), isNotNull(issues.deletedAt)];
  if (viewerId && !(await seesAllTasks(workspaceId, viewerId))) {
    conditions.push(sql`EXISTS (
      SELECT 1 FROM projects trashed_p
      WHERE trashed_p.id = ${issues.projectId} AND (
        trashed_p.created_by = ${viewerId} OR EXISTS (
          SELECT 1 FROM project_members trashed_pm
          WHERE trashed_pm.project_id = trashed_p.id AND trashed_pm.user_id = ${viewerId}
        )
      )
    )`);
  }
  const rows = await getDb()
    .select({
      id: issues.id,
      identifier: issues.identifier,
      number: issues.number,
      title: issues.title,
      status: issues.status,
      deletedAt: issues.deletedAt,
      projectId: issues.projectId,
      projectName: projects.name,
      projectColor: projects.color,
      projectIcon: projects.icon,
    })
    .from(issues)
    .leftJoin(projects, eq(projects.id, issues.projectId))
    .where(and(...conditions))
    .orderBy(sql`${issues.deletedAt} DESC`);
  return rows.map((row) => ({
    id: row.id,
    identifier: row.identifier,
    number: row.number,
    title: row.title,
    status: row.status as Status,
    deletedAt: row.deletedAt!,
    projectId: row.projectId,
    projectName: row.projectName ?? "(no project)",
    projectColor: row.projectColor ?? DEFAULT_PROJECT_COLOR,
    projectIcon: row.projectIcon ?? null,
  }));
}

/** A task in the Trash is invisible to `findIssueRow`, so restore resolves it separately. */
export async function findTrashedIssueRow(
  workspaceId: string,
  idOrIdentifier: string
): Promise<IssueRow | null> {
  const raw = idOrIdentifier.trim();
  if (!raw) return null;
  const scope = [eq(issues.workspaceId, workspaceId), isNotNull(issues.deletedAt)];
  const [exact] = await getDb()
    .select()
    .from(issues)
    .where(and(...scope, eq(issues.id, raw)))
    .limit(1);
  if (exact) return exact;
  const [numbered] = await getDb()
    .select()
    .from(issues)
    .where(and(...scope, sql`${issues.identifier} = ${raw} COLLATE NOCASE`))
    .limit(1);
  return numbered ?? null;
}

export async function restoreIssue(
  workspaceId: string,
  idOrIdentifier: string,
  actor?: MutationActor
) {
  const row = await findTrashedIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" is not in the trash`, 404);
  const actorUserId = actor?.kind === "user" ? actor.userId : actor?.publishedBy ?? undefined;
  if (actorUserId) await assertProjectAccess(workspaceId, row.projectId, actorUserId, "edit");
  await getDb()
    .update(issues)
    .set({ deletedAt: null })
    .where(and(eq(issues.workspaceId, workspaceId), eq(issues.id, row.id)));
  if (actor) await recordEvent(row.id, "restored", {}, actor);
  return { id: row.id, identifier: row.identifier, title: row.title, projectId: row.projectId };
}

// Only ever called from the Trash, so the issue has to be soft-deleted first.
export async function purgeIssue(workspaceId: string, issueId: string, viewerId?: string) {
  const row = getDb()
    .select({ id: issues.id, projectId: issues.projectId, createdBy: issues.createdBy, publishedBy: issues.publishedBy })
    .from(issues)
    .where(and(eq(issues.workspaceId, workspaceId), eq(issues.id, issueId), isNotNull(issues.deletedAt)))
    .get();
  if (!row) return;
  if (viewerId) {
    const access = await getProjectAccess(workspaceId, row.projectId, viewerId);
    const isAuthor = row.createdBy === viewerId || row.publishedBy === viewerId;
    if (!access.manage && !(access.canEditWork && isAuthor)) {
      throw new TacosError("Only the task creator, project lead, or a workspace admin can permanently delete this task", 403);
    }
  }
  const {deleteTaskRecords}=await import("./permanent-cleanup");
  getDb().$client.transaction(()=>{const exists=getDb().$client.prepare("SELECT id FROM issues WHERE workspace_id=? AND id=? AND deleted_at IS NOT NULL").get(workspaceId,issueId);if(exists)deleteTaskRecords([issueId]);}).immediate();
}

export type CommentOptions = {
  // This person hears about the comment another way.
  exceptUser?: string;
  // One reply level: a reply points at a top-level comment.
  parentId?: string | null;
  // Set by Request changes / Approve; the comment is the review record itself.
  reviewState?: CommentReviewState | null;
};

async function issueComment(workspaceId: string, issueId: string, commentId: string) {
  const [row] = await getDb()
    .select()
    .from(comments)
    .innerJoin(issues, eq(issues.id, comments.issueId))
    .where(
      and(
        eq(comments.id, commentId),
        eq(comments.issueId, issueId),
        eq(issues.workspaceId, workspaceId)
      )
    )
    .limit(1);
  if (!row) throw new TacosError("Comment not found", 404);
  return row.comments;
}

async function commentDetail(workspaceId: string, issueId: string, viewerId?: string) {
  const detail = await getIssueDetail(workspaceId, issueId, viewerId);
  if (!detail) throw new TacosError("Issue disappeared while commenting", 500);
  return detail;
}

export async function addComment(
  workspaceId: string,
  idOrIdentifier: string,
  body: string,
  actor: MutationActor,
  options: CommentOptions = {}
): Promise<IssueDetail> {
  const text = typeof body === "string" ? body.trim() : "";
  if (options.reviewState !== undefined && options.reviewState !== null && options.reviewState !== "approve" && options.reviewState !== "changes_requested") {
    throw new TacosError("Unknown review state", 400);
  }
  if (!text && !options.reviewState) throw new TacosError("Comment body is required");
  if (text.length > 5_000) throw new TacosError("Comment is too long (5k characters max)");
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  const commentActorId = actor.kind === "user" ? actor.userId : actor.publishedBy ?? undefined;
  if (commentActorId) {
    await assertProjectAccess(
      workspaceId,
      row.projectId,
      commentActorId,
      options.reviewState ? "edit" : "comment"
    );
  }
  if (actor.kind === "key" && options.reviewState === "approve") {
    throw new TacosError("External API keys cannot approve review via comments", 403);
  }

  let parent: typeof comments.$inferSelect | null = null;
  if (options.parentId) {
    parent = await issueComment(workspaceId, row.id, options.parentId);
    if (parent.deletedAt) throw new TacosError("This comment was deleted. Reply to another comment.", 409);
    if (parent.parentId) throw new TacosError("Replies go one level deep. Reply to the first comment.", 400);
  }

  const db = getDb();
  const id = crypto.randomUUID();
  const reviewState = options.reviewState ?? null;
  await db.insert(comments).values({
    id,
    issueId: row.id,
    body: text,
    parentId: parent?.id ?? null,
    reviewState,
    via: actor.kind === "user" ? "you" : actor.via,
    createdAt: nowIso(),
    ...commentAuthorFields(actor),
  });
  await recordEvent(row.id, "commented", { commentId: id, parentId: parent?.id ?? null }, actor);

  const actorUserId = actor.kind === "user" ? actor.userId : (actor.publishedBy ?? null);
  const who = actor.kind === "user" ? actor.displayName : `Agent (${actor.label})`;
  // U-11: writing a comment follows the task (Linear's subscribe-on-comment).
  if (actorUserId) await autoFollow(workspaceId, actorUserId, "issue", row.id, "comment");

  const mentioned = await notifyMentions(workspaceId, row.id, text, actor);
  // @ a shared agent: it works on the task once, without becoming an assignee.
  if (row.reviewStatus === "approved" && row.status !== "done" && row.status !== "canceled") {
    const usernames = parseMentions(text);
    await runMentionedAgents({ workspaceId, issueId: row.id, actorUserId, usernames });
    // A person's reply on a squad task goes to its leader (design-final p22/02).
    if (actor.kind === "user" && row.squadId) {
      const { wakeLeaderOnReply } = await import("@/lib/org/squads");
      const { mentionTargets } = await import("@/lib/org/mention-targets");
      const targets = mentionTargets(workspaceId, usernames);
      await wakeLeaderOnReply({ workspaceId, issueId: row.id, actorUserId: actor.userId, mentionsAgent: usernames.some((name) => name.startsWith("agent.")) || targets.sharedAgents.length + targets.squads.length > 0 });
    }
  }
  const targets = new Set(await watcherIds(workspaceId, "issue", row.id));
  // A reply addresses the parent's author even if they stopped following; a review
  // decision addresses the publisher/creator who is waiting for it.
  if (parent?.authorId && parent.authorId !== actorUserId) targets.add(parent.authorId);
  if (reviewState) {
    if (row.publishedBy) targets.add(row.publishedBy);
    if (row.createdBy) targets.add(row.createdBy);
  }
  if (options.exceptUser) targets.delete(options.exceptUser);
  if (actorUserId) targets.delete(actorUserId);
  // One Inbox notice per person: a mention wins over the generic comment notice.
  for (const userId of mentioned) targets.delete(userId);
  // A watcher who left the project must not receive the task's title or comment.
  for (const userId of [...targets]) {
    if (!(await memberSeesProject(workspaceId, row.projectId, userId))) targets.delete(userId);
  }

  let parentAuthorName = "";
  if (parent?.authorId) {
    const member = (await membersById(workspaceId)).get(parent.authorId);
    parentAuthorName = member?.displayName ?? "";
  }
  for (const userId of targets) {
    if (reviewState) {
      await notify({
        workspaceId,
        userId,
        issueId: row.id,
        type: "review_decision",
        body: "",
        data: {
          actorName: who,
          title: row.title,
          decision: reviewState === "approve" ? "approved" : "changes_requested",
          commentId: id,
        },
      });
      continue;
    }
    await notify({
      workspaceId,
      userId,
      issueId: row.id,
      type: "commented",
      body: "",
      data: {
        actorName: who,
        title: row.title,
        commentId: id,
        ...(parent?.id
          ? { replyToId: parent.id, replyToName: parentAuthorName || undefined }
          : {}),
      },
    });
  }

  const now = nowIso();
  if (reviewState) {
    // The comment is the review record. Only an approval of a task that is waiting on
    // the publish gate changes that gate; Request changes leaves the gate alone, so a
    // pending task stays in the review queue and a normal task never disappears from
    // the board because someone asked for changes.
    let resolvedGate = false;
    if (reviewState === "approve" && row.reviewStatus === "pending") {
      const updated = await db
        .update(issues)
        .set({
          reviewStatus: "approved" as ReviewStatus,
          reviewedBy: actorUserId,
          reviewedAt: now,
          updatedAt: now,
        })
        .where(and(eq(issues.workspaceId, workspaceId), eq(issues.id, row.id), eq(issues.reviewStatus, "pending")))
        .returning({ id: issues.id });
      resolvedGate = updated.length > 0;
    } else {
      await db
        .update(issues)
        .set({
          reviewedBy: actorUserId,
          reviewedAt: now,
          updatedAt: now,
        })
        .where(and(eq(issues.workspaceId, workspaceId), eq(issues.id, row.id)));
    }
    await recordEvent(
      row.id,
      reviewState === "approve" ? "review_approved" : "review_rejected",
      { commentId: id },
      actor
    );
    if (resolvedGate) {
      await resolveReviewRequests(workspaceId, row.id);
      await announceApprovedTask(workspaceId, row, actorUserId, actor);
    }
  }

  const detail = await commentDetail(workspaceId, row.id, actorUserId ?? undefined);
  await emitTaskEvent(workspaceId, detail.issue, "task.comment_added", actor, {
    body: text.slice(0, 500),
    parentId: parent?.id ?? null,
    reviewState,
  });
  if (mentioned.size > 0) {
    await emitTaskEvent(workspaceId, detail.issue, "task.mention", actor, {
      userIds: [...mentioned],
    });
  }
  return detail;
}

/** Request changes / Approve posts one marked task comment and moves review status. */
export async function addReviewComment(
  workspaceId: string,
  idOrIdentifier: string,
  reviewerId: string,
  decision: "approve" | "request_changes",
  body: string
): Promise<IssueDetail> {
  const text = typeof body === "string" ? body.trim() : "";
  if (decision === "request_changes" && !text) {
    throw new TacosError("Say what needs to change", 400);
  }
  const member = (await listMembers(workspaceId)).find((entry) => entry.id === reviewerId);
  if (!member) throw new TacosError("Not a workspace member", 403);
  return addComment(
    workspaceId,
    idOrIdentifier,
    text,
    { kind: "user", userId: member.id, displayName: member.displayName },
    { reviewState: decision === "approve" ? "approve" : "changes_requested" }
  );
}

/** Only the author rewrites their own words, and an agent comment has no human author. */
export async function editComment(
  workspaceId: string,
  idOrIdentifier: string,
  commentId: string,
  body: string,
  actor: MutationActor
): Promise<IssueDetail> {
  if (actor.kind !== "user" || !actor.userId) {
    throw new TacosError("Only the author can edit this comment", 403);
  }
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  await assertProjectAccess(workspaceId, row.projectId, actor.userId, "comment");
  const comment = await issueComment(workspaceId, row.id, commentId);
  if (comment.authorId !== actor.userId) {
    throw new TacosError("Only the author can edit this comment", 403);
  }
  if (comment.deletedAt) throw new TacosError("Restore the comment before editing", 409);
  const text = typeof body === "string" ? body.trim() : "";
  if (!text) throw new TacosError("Comment body is required", 400);
  if (text.length > 5_000) throw new TacosError("Comment is too long (5k characters max)");
  await getDb()
    .update(comments)
    .set({ body: text, editedAt: nowIso() })
    .where(eq(comments.id, commentId));
  await recordEvent(row.id, "comment_edited", { commentId }, actor);
  return commentDetail(workspaceId, row.id, actor.userId);
}

/** Soft delete keeps the thread readable; the author or the task creator may do it. */
export async function deleteComment(
  workspaceId: string,
  idOrIdentifier: string,
  commentId: string,
  actor: MutationActor
): Promise<IssueDetail> {
  if (actor.kind !== "user" || !actor.userId) {
    throw new TacosError("You cannot delete this comment", 403);
  }
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  await assertProjectAccess(workspaceId, row.projectId, actor.userId, "comment");
  const comment = await issueComment(workspaceId, row.id, commentId);
  const actorUserId = actor.userId;
  if (comment.authorId !== actorUserId && row.createdBy !== actorUserId) {
    throw new TacosError("You cannot delete this comment", 403);
  }
  if (!comment.deletedAt) {
    await getDb().update(comments).set({ deletedAt: nowIso() }).where(eq(comments.id, commentId));
    await recordEvent(row.id, "comment_deleted", { commentId }, actor);
  }
  return commentDetail(workspaceId, row.id, actorUserId);
}

export async function restoreComment(
  workspaceId: string,
  idOrIdentifier: string,
  commentId: string,
  actor: MutationActor
): Promise<IssueDetail> {
  if (actor.kind !== "user" || !actor.userId) {
    throw new TacosError("You cannot restore this comment", 403);
  }
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  await assertProjectAccess(workspaceId, row.projectId, actor.userId, "comment");
  const comment = await issueComment(workspaceId, row.id, commentId);
  const actorUserId = actor.userId;
  if (comment.authorId !== actorUserId && row.createdBy !== actorUserId) {
    throw new TacosError("You cannot restore this comment", 403);
  }
  await getDb().update(comments).set({ deletedAt: null }).where(eq(comments.id, commentId));
  await recordEvent(row.id, "comment_restored", { commentId }, actor);
  return commentDetail(workspaceId, row.id, actorUserId);
}

/** Any member who can open the task may close the thread; Reopen clears the flag. */
export async function setCommentResolved(
  workspaceId: string,
  idOrIdentifier: string,
  commentId: string,
  resolved: boolean,
  actor: MutationActor
): Promise<IssueDetail> {
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  const actorId = actor.kind === "user" ? actor.userId : actor.publishedBy ?? undefined;
  if (actorId) {
    await assertProjectAccess(workspaceId, row.projectId, actorId, "comment");
  }
  const comment = await issueComment(workspaceId, row.id, commentId);
  if (comment.parentId) throw new TacosError("Resolve the thread's first comment", 400);
  await getDb()
    .update(comments)
    .set({ resolvedAt: resolved ? nowIso() : null })
    .where(eq(comments.id, commentId));
  await recordEvent(row.id, resolved ? "comment_resolved" : "comment_reopened", { commentId }, actor);
  return commentDetail(workspaceId, row.id, actor.kind === "user" ? actor.userId : undefined);
}

export async function toggleCommentReaction(
  workspaceId: string,
  idOrIdentifier: string,
  commentId: string,
  emoji: string,
  userId: string,
  options: { actorLabel?: string } = {}
): Promise<IssueDetail> {
  const clean = emoji.trim();
  if (!isAllowedReactionEmoji(clean)) {
    throw new TacosError("That reaction is not available", 400);
  }
  const row = await findIssueRow(workspaceId, idOrIdentifier);
  if (!row) throw new TacosError(`Issue "${idOrIdentifier}" not found`, 404);
  await assertProjectAccess(workspaceId, row.projectId, userId, "comment");
  const comment = await issueComment(workspaceId, row.id, commentId);
  if (comment.deletedAt) throw new TacosError("A deleted comment cannot be reacted to", 409);
  if (options.actorLabel) {
    toggleEntityReaction({
      workspaceId,
      targetType: "issue_comment",
      targetId: commentId,
      emoji: clean,
      actor: { userId, actorName: options.actorLabel, isAgent: true },
    });
    return commentDetail(workspaceId, row.id, userId);
  }
  const db = getDb();
  const [existing] = await db
    .select({ userId: commentReactions.userId })
    .from(commentReactions)
    .where(
      and(
        eq(commentReactions.commentId, commentId),
        eq(commentReactions.userId, userId),
        eq(commentReactions.emoji, clean)
      )
    )
    .limit(1);
  if (existing) {
    await db
      .delete(commentReactions)
      .where(
        and(
          eq(commentReactions.commentId, commentId),
          eq(commentReactions.userId, userId),
          eq(commentReactions.emoji, clean)
        )
      );
  } else {
    await db.insert(commentReactions).values({
      commentId,
      userId,
      emoji: clean,
      createdAt: nowIso(),
    });
  }
  return commentDetail(workspaceId, row.id, userId);
}


// --- notifications ---

export type NotificationTab = "unread" | "mentions" | "assigned" | "reviews" | "all";

export type NotificationRow = {
  id: string;
  issueId: string;
  issueIdentifier: string;
  issueNumber: number | null;
  issueProjectId: string | null;
  issueProjectName: string | null;
  issueTitle: string;
  pageId: string | null;
  pageProjectId: string | null;
  pageTitle: string | null;
  type: string;
  body: string;
  data: NotificationData | null;
  state: string;
  snoozedUntil: string | null;
  deletedAt: string | null;
  readAt: string | null;
  createdAt: string;
};

export type NotificationCounts = {
  unread: number;
  mentions: number;
  assigned: number;
  reviews: number;
  all: number;
};

export type NotificationPage = {
  rows: NotificationRow[];
  nextCursor: string | null;
};

/** Inbox › Show (design-final p01/05): narrows Unread or All to one kind of notice. */
export type InboxShow = "everything" | "decision" | "suggestions" | "reviews" | "mentions" | "assigned";
export const INBOX_SHOW_TYPES: Record<Exclude<InboxShow, "everything">, string[]> = {
  decision: ["handoff_waiting", "squad_handoff_limit", "blocker"],
  suggestions: ["agent_suggestion"],
  reviews: ["delegation_review", "review_request", "review_decision", "delegation_changes_requested"],
  mentions: ["mentioned", "doc_mentioned"],
  assigned: ["assigned", "claim_transferred"],
};

export type NotificationOptions = {
  show?: InboxShow;
  tab?: NotificationTab;
  q?: string;
  cursor?: string | null;
  limit?: number;
};

const NOTIFICATION_RETENTION_DAYS = 90;
let notificationSweepAt = 0;

/** 90-day retention: lazy sweep on inbox/badge reads, no background job. */
export async function purgeOldNotifications(force = false): Promise<void> {
  const now = Date.now();
  if (!force && now - notificationSweepAt < 60_000) return;
  notificationSweepAt = now;
  const cutoff = new Date(now - NOTIFICATION_RETENTION_DAYS * 86_400_000).toISOString();
  await getDb().delete(notifications).where(lt(notifications.createdAt, cutoff));
}

function notificationScope(workspaceId: string, userId: string) {
  return and(
    eq(notifications.userId, userId),
    // A deleted workspace cannot be opened, so its farewell notice follows the member
    // into whichever workspace they still have.
    or(eq(notifications.workspaceId, workspaceId), eq(notifications.type, "workspace_deleted")),
    // A saved project notice (Overview comments, Message Board @mentions, etc.) must not outlive access to that project.
    or(
      eq(notifications.type, "workspace_deleted"),
      sql`NOT (
        ${notifications.issueId} = ''
        AND ${notifications.pageId} IS NULL
        AND json_valid(${notifications.data})
        AND COALESCE(json_extract(${notifications.data}, '$.projectId'), '') <> ''
      )`,
      sql`EXISTS (
        SELECT 1 FROM projects notice_project
        JOIN workspaces notice_ws ON notice_ws.id = notice_project.workspace_id
        JOIN workspace_members notice_member
          ON notice_member.workspace_id = notice_ws.id AND notice_member.user_id = ${userId}
        WHERE notice_project.id = json_extract(${notifications.data}, '$.projectId')
          AND notice_project.workspace_id = ${workspaceId}
          AND notice_project.deleted_at IS NULL AND notice_ws.deleted_at IS NULL
          AND (
            notice_project.created_by = ${userId} OR notice_ws.created_by = ${userId}
            OR notice_member.role = 'admin'
            OR notice_ws.members_see_all_tasks = 1
            OR EXISTS (
              SELECT 1 FROM project_members notice_roster
              WHERE notice_roster.project_id = notice_project.id AND notice_roster.user_id = ${userId})
          )
      )`
    ),
    // Task notices require a live, non-deleted, visible task.
    or(
      eq(notifications.type, "workspace_deleted"),
      eq(notifications.issueId, ""),
      sql`EXISTS (
        SELECT 1 FROM issues ni
        JOIN projects np ON np.id = ni.project_id
        JOIN workspaces nw ON nw.id = np.workspace_id
        JOIN workspace_members nm ON nm.workspace_id = nw.id AND nm.user_id = ${userId}
        WHERE ni.id = ${notifications.issueId}
          AND ni.workspace_id = ${workspaceId}
          AND ni.deleted_at IS NULL AND np.deleted_at IS NULL AND nw.deleted_at IS NULL
          AND (nw.members_see_all_tasks = 1 OR nw.created_by = ${userId} OR nm.role = 'admin'
            OR np.created_by = ${userId}
            OR EXISTS (SELECT 1 FROM project_members npm WHERE npm.project_id = np.id AND npm.user_id = ${userId}))
      )`
    ),
    // Page notices require a live, non-deleted, visible page (and visible project in restricted workspaces).
    or(
      eq(notifications.type, "workspace_deleted"),
      isNull(notifications.pageId),
      sql`EXISTS (
        SELECT 1 FROM pages pg
        LEFT JOIN workspaces nw ON nw.id = pg.workspace_id
        JOIN workspace_members nm ON nm.workspace_id = pg.workspace_id AND nm.user_id = ${userId}
        WHERE pg.id = ${notifications.pageId}
          AND pg.workspace_id = ${workspaceId}
          AND pg.deleted_at IS NULL AND (nw.id IS NULL OR nw.deleted_at IS NULL)
          AND (pg.created_by = ${userId} OR pg.shared = 1)
          AND (
            pg.project_id IS NULL OR pg.created_by = ${userId}
            OR EXISTS (
              SELECT 1 FROM projects np
              WHERE np.id = pg.project_id AND np.workspace_id = ${workspaceId} AND np.deleted_at IS NULL
                AND (COALESCE(nw.members_see_all_tasks, 1) = 1 OR nw.created_by = ${userId} OR nm.role = 'admin'
                  OR np.created_by = ${userId}
                  OR EXISTS (SELECT 1 FROM project_members npm WHERE npm.project_id = np.id AND npm.user_id = ${userId}))
            )
          )
      )`
    )
  );
}

function visibleNotification(now = nowIso()) {
  return and(
    isNull(notifications.deletedAt),
    ne(notifications.state, "done"),
    or(sql`${notifications.snoozedUntil} IS NULL`, sql`${notifications.snoozedUntil} <= ${now}`)
  );
}

function tabCondition(tab: NotificationTab) {
  if (tab === "mentions") {
    return inArray(notifications.type, ["mentioned", "doc_mentioned"]);
  }
  if (tab === "assigned") return eq(notifications.type, "assigned");
  if (tab === "reviews") return inArray(notifications.type, REVIEW_NOTIFICATION_TYPES);
  if (tab === "all") return undefined;
  return eq(notifications.state, "unread");
}

function encodeNotificationCursor(row: NotificationRow): string {
  return `${row.createdAt}|${row.id}`;
}

function decodeNotificationCursor(cursor: string): { createdAt: string; id: string } {
  const at = cursor.lastIndexOf("|");
  if (at <= 0) throw new TacosError("Invalid notification cursor", 400);
  return { createdAt: cursor.slice(0, at), id: cursor.slice(at + 1) };
}

function notificationSearch(words: string[]) {
  const clauses = words.map((word) => {
    const pattern = `%${word.replace(/[\\%_]/g, "\\$&")}%`;
    return sql`(${issues.identifier} LIKE ${pattern} ESCAPE '\\'
      OR ${issues.title} LIKE ${pattern} ESCAPE '\\'
      OR ${pages.title} LIKE ${pattern} ESCAPE '\\'
      OR ${notifications.body} LIKE ${pattern} ESCAPE '\\'
      OR ${notifications.data} LIKE ${pattern} ESCAPE '\\')`;
  });
  return and(...clauses);
}

export type NotificationArchiveFilter = Pick<NotificationOptions, "tab" | "q" | "show">;
export type NotificationArchivePreview = { count: number; fingerprint: string };

function archiveCandidates(
  db: Pick<ReturnType<typeof getDb>, "select">,
  workspaceId: string,
  userId: string,
  filter: NotificationArchiveFilter,
  now = nowIso()
) {
  const words = (filter.q ?? "").trim().split(/\s+/).filter(Boolean);
  const tab = filter.tab ?? "unread";
  if (filter.show && filter.show !== "everything" && !Object.hasOwn(INBOX_SHOW_TYPES, filter.show)) {
    throw new TacosError("Unknown inbox filter", 400);
  }
  return db.select({ id: notifications.id, state: notifications.state })
    .from(notifications)
    .leftJoin(issues, eq(issues.id, notifications.issueId))
    .leftJoin(pages, eq(pages.id, notifications.pageId))
    .where(and(
      notificationScope(workspaceId, userId),
      visibleNotification(now),
      inArray(notifications.state, ["read", "unread"]),
      words.length ? notificationSearch(words) : tabCondition(tab),
      filter.show && filter.show !== "everything" ? inArray(notifications.type, INBOX_SHOW_TYPES[filter.show]) : undefined
    ))
    .orderBy(asc(notifications.id));
}

function archivePreview(rows: {id: string; state: string}[]): NotificationArchivePreview {
  return { count: rows.length, fingerprint: crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex") };
}

export async function previewNotificationArchive(workspaceId: string, userId: string, filter: NotificationArchiveFilter) {
  await purgeOldNotifications();
  return archivePreview(archiveCandidates(getDb(), workspaceId, userId, filter).all());
}

export function archiveNotificationMatches(
  workspaceId: string,
  userId: string,
  filter: NotificationArchiveFilter,
  expected: NotificationArchivePreview
) {
  const receipt = crypto.randomUUID();
  const updated = getDb().transaction((tx) => {
    const matching = archiveCandidates(tx, workspaceId, userId, filter);
    const rows = matching.all();
    const preview = archivePreview(rows);
    if (preview.count !== expected.count || preview.fingerprint !== expected.fingerprint) {
      throw new TacosError("The inbox changed. Review the current results and try again.", 409);
    }
    if (!preview.count) return 0;
    // Keep batches below SQLite's bind-parameter limit; the transaction makes all chunks atomic.
    let changes = 0;
    for (let offset = 0; offset < rows.length; offset += 400) {
      changes += tx.update(notifications)
        .set({ state: "done", archiveReceipt: sql`${receipt} || ':' || ${notifications.state}` })
        .where(inArray(notifications.id, rows.slice(offset, offset + 400).map((row) => row.id)))
        .run().changes;
    }
    if (changes !== preview.count) throw new TacosError("The inbox changed. Review the current results and try again.", 409);
    return changes;
  }, { behavior: "immediate" });
  return { count: updated, receipt };
}

export function undoNotificationArchive(workspaceId: string, userId: string, receipt: string) {
  if (!/^[a-f0-9-]{36}$/.test(receipt)) return 0;
  return getDb().update(notifications).set({
    state: sql`case when ${notifications.archiveReceipt} = ${receipt + ":unread"} then 'unread' else 'read' end`,
    archiveReceipt: null,
  }).where(and(
    notificationScope(workspaceId, userId),
    isNull(notifications.deletedAt),
    eq(notifications.state, "done"),
    inArray(notifications.archiveReceipt, [receipt + ":read", receipt + ":unread"])
  )).run().changes;
}

export async function listNotificationPage(
  workspaceId: string,
  userId: string,
  options: NotificationOptions = {}
): Promise<NotificationPage> {
  await purgeOldNotifications();
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  const q = (options.q ?? "").trim();
  const words = q ? q.split(/\s+/).filter(Boolean) : [];
  const tab: NotificationTab = ["unread", "mentions", "assigned", "reviews", "all"].includes(options.tab ?? "")
    ? (options.tab as NotificationTab)
    : "unread";

  const conditions = [notificationScope(workspaceId, userId)];
  if (words.length > 0) {
    // Search covers everything, including Done rows, until the 90-day sweep.
    conditions.push(
      isNull(notifications.deletedAt),
      or(sql`${notifications.snoozedUntil} IS NULL`, sql`${notifications.snoozedUntil} <= ${nowIso()}`),
      notificationSearch(words)
    );
  } else {
    conditions.push(visibleNotification());
    const tabWhere = tabCondition(tab);
    if (tabWhere) conditions.push(tabWhere);
  }
  if (options.show && options.show !== "everything") {
    if (!Object.hasOwn(INBOX_SHOW_TYPES, options.show)) {
      throw new TacosError("Unknown inbox filter", 400);
    }
    conditions.push(inArray(notifications.type, INBOX_SHOW_TYPES[options.show]));
  }
  if (options.cursor) {
    const after = decodeNotificationCursor(options.cursor);
    conditions.push(
      or(
        lt(notifications.createdAt, after.createdAt),
        and(eq(notifications.createdAt, after.createdAt), lt(notifications.id, after.id))
      )
    );
  }

  const rows = await getDb()
    .select({
      id: notifications.id,
      issueId: notifications.issueId,
      issueIdentifier: issues.identifier,
      issueNumber: issues.number,
      issueProjectId: issues.projectId,
      issueProjectName: projects.name,
      issueTitle: issues.title,
      pageId: notifications.pageId,
      pageProjectId: pages.projectId,
      pageTitle: pages.title,
      type: notifications.type,
      body: notifications.body,
      data: notifications.data,
      state: notifications.state,
      snoozedUntil: notifications.snoozedUntil,
      deletedAt: notifications.deletedAt,
      readAt: notifications.readAt,
      createdAt: notifications.createdAt,
    })
    .from(notifications)
    .leftJoin(issues, eq(issues.id, notifications.issueId))
    .leftJoin(projects, eq(projects.id, issues.projectId))
    .leftJoin(pages, eq(pages.id, notifications.pageId))
    .where(and(...conditions))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit).map((row) => ({
    ...row,
    data: parseNotificationData(row.data),
    issueIdentifier: row.issueIdentifier ?? "(deleted issue)",
    issueTitle: row.issueTitle ?? "(deleted issue)",
  }));
  return {
    rows: page,
    nextCursor: rows.length > limit ? encodeNotificationCursor(page[page.length - 1]) : null,
  };
}

/** Backwards-compatible list: recent visible notifications as a plain array. */
export async function listNotifications(
  workspaceId: string,
  userId: string
): Promise<NotificationRow[]> {
  return (await listNotificationPage(workspaceId, userId, { tab: "all", limit: 50 })).rows;
}

async function countNotifications(
  workspaceId: string,
  userId: string,
  extra: ReturnType<typeof tabCondition>
): Promise<number> {
  const [row] = await getDb()
    .select({ n: sql<number>`COUNT(*)` })
    .from(notifications)
    .where(
      and(
        notificationScope(workspaceId, userId),
        visibleNotification(),
        extra
      )
    );
  return Number(row?.n ?? 0);
}

export async function notificationCounts(
  workspaceId: string,
  userId: string
): Promise<NotificationCounts> {
  await purgeOldNotifications();
  const [unread, mentions, assigned, reviews, all] = await Promise.all([
    countNotifications(workspaceId, userId, eq(notifications.state, "unread")),
    countNotifications(workspaceId, userId, inArray(notifications.type, ["mentioned", "doc_mentioned"])),
    countNotifications(workspaceId, userId, eq(notifications.type, "assigned")),
    countNotifications(workspaceId, userId, tabCondition("reviews")),
    countNotifications(workspaceId, userId, undefined),
  ]);
  return { unread, mentions, assigned, reviews, all };
}

export async function unreadNotificationCount(workspaceId: string, userId: string): Promise<number> {
  await purgeOldNotifications();
  return countNotifications(workspaceId, userId, eq(notifications.state, "unread"));
}

// Members whose only workspace was deleted have no Inbox to read the farewell in;
// the onboarding screen shows these rows instead.
export type WorkspaceDeletionNotice = {
  id: string;
  workspaceId: string;
  body: string;
  data: NotificationData | null;
  createdAt: string;
};

export async function listWorkspaceDeletionNotices(
  userId: string
): Promise<WorkspaceDeletionNotice[]> {
  const rows = await getDb()
    .select({
      id: notifications.id,
      workspaceId: notifications.workspaceId,
      body: notifications.body,
      data: notifications.data,
      createdAt: notifications.createdAt,
    })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.type, "workspace_deleted"),
        isNull(notifications.deletedAt),
        ne(notifications.state, "done"),
        isNull(notifications.readAt)
      )
    )
    .orderBy(sql`${notifications.createdAt} DESC`)
    .limit(5);
  return rows.map((row) => ({ ...row, data: parseNotificationData(row.data) }));
}

export async function markNotificationsRead(workspaceId: string, userId: string) {
  const at = nowIso();
  await getDb()
    .update(notifications)
    .set({ readAt: at, state: "read" })
    .where(
      and(
        notificationScope(workspaceId, userId),
        isNull(notifications.deletedAt),
        ne(notifications.state, "done"),
        ne(notifications.state, "read")
      )
    );
}

// Opening one notification reads just that one, so scoping to the recipient here is
// what keeps someone else's unread row from being marked by accident. The workspace
// is not part of the key because a deletion notice lives in a workspace you can no
// longer open.
export async function markNotificationRead(
  workspaceId: string,
  userId: string,
  notificationId: string
) {
  await getDb()
    .update(notifications)
    .set({ readAt: nowIso(), state: "read" })
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.id, notificationId),
        isNull(notifications.deletedAt),
        ne(notifications.state, "done"),
        notificationWorkspaceFilter(workspaceId)
      )
    );
}

function notificationWorkspaceFilter(workspaceId?: string) {
  return workspaceId
    ? or(eq(notifications.workspaceId, workspaceId), eq(notifications.type, "workspace_deleted"))
    : undefined;
}

export async function markNotificationUnread(userId: string, notificationId: string, workspaceId?: string) {
  await getDb()
    .update(notifications)
    .set({ readAt: null, state: "unread", archiveReceipt: null })
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.id, notificationId),
        isNull(notifications.deletedAt),
        notificationWorkspaceFilter(workspaceId)
      )
    );
}

export async function setNotificationState(
  userId: string,
  notificationId: string,
  state: "unread" | "read" | "done",
  workspaceId?: string
) {
  await getDb()
    .update(notifications)
    .set({
      state,
      archiveReceipt: null,
      readAt: state === "unread" ? null : nowIso(),
      // Returning to the inbox clears the snooze so the row shows up again.
      ...(state === "unread" ? { snoozedUntil: null } : {}),
    })
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.id, notificationId),
        isNull(notifications.deletedAt),
        notificationWorkspaceFilter(workspaceId)
      )
    );
}

export async function snoozeNotification(
  userId: string,
  notificationId: string,
  until: string | null,
  workspaceId?: string
) {
  await getDb()
    .update(notifications)
    .set({ snoozedUntil: until, archiveReceipt: null })
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.id, notificationId),
        isNull(notifications.deletedAt),
        notificationWorkspaceFilter(workspaceId)
      )
    );
}

// Soft delete for a single explicit notification deletion.
export async function deleteNotification(userId: string, notificationId: string, workspaceId?: string) {
  await getDb()
    .update(notifications)
    .set({ deletedAt: nowIso(), archiveReceipt: null })
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.id, notificationId),
        notificationWorkspaceFilter(workspaceId)
      )
    );
}

export async function restoreNotifications(userId: string, notificationIds: string[], workspaceId?: string) {
  if (notificationIds.length === 0) return;
  await getDb()
    .update(notifications)
    .set({ deletedAt: null })
    .where(
      and(
        eq(notifications.userId, userId),
        inArray(notifications.id, notificationIds),
        notificationWorkspaceFilter(workspaceId)
      )
    );
}

export type NotificationMute = {
  scopeType: "issue" | "page" | "project";
  scopeId: string;
  label: string;
};

export async function listNotificationMutes(
  workspaceId: string,
  userId: string
): Promise<NotificationMute[]> {
  const rows = await getDb()
    .select({
      scopeType: notificationMutes.scopeType,
      scopeId: notificationMutes.scopeId,
      label: notificationMutes.label,
    })
    .from(notificationMutes)
    .where(
      and(
        eq(notificationMutes.workspaceId, workspaceId),
        eq(notificationMutes.userId, userId)
      )
    )
    .orderBy(desc(notificationMutes.createdAt));
  return rows.map((row) => ({
    scopeType: row.scopeType as NotificationMute["scopeType"],
    scopeId: row.scopeId,
    label: row.label,
  }));
}

export async function addNotificationMute(
  workspaceId: string,
  userId: string,
  scopeType: NotificationMute["scopeType"],
  scopeId: string,
  label: string
) {
  if (!["issue", "page", "project"].includes(scopeType) || !scopeId) {
    throw new TacosError("Invalid mute scope", 400);
  }
  await getDb()
    .insert(notificationMutes)
    .values({
      workspaceId,
      userId,
      scopeType,
      scopeId,
      label: label.slice(0, 200),
      createdAt: nowIso(),
    })
    .onConflictDoNothing();
}

export async function removeNotificationMute(
  workspaceId: string,
  userId: string,
  scopeType: string,
  scopeId: string
) {
  await getDb()
    .delete(notificationMutes)
    .where(
      and(
        eq(notificationMutes.workspaceId, workspaceId),
        eq(notificationMutes.userId, userId),
        eq(notificationMutes.scopeType, scopeType),
        eq(notificationMutes.scopeId, scopeId)
      )
    );
}

export async function getNotificationPrefs(
  workspaceId: string,
  userId: string
): Promise<Record<string, boolean>> {
  const [row] = await getDb()
    .select({ prefs: notificationPrefs.prefs })
    .from(notificationPrefs)
    .where(
      and(
        eq(notificationPrefs.workspaceId, workspaceId),
        eq(notificationPrefs.userId, userId)
      )
    )
    .limit(1);
  if (!row?.prefs) return {};
  try {
    const value = JSON.parse(row.prefs) as { types?: Record<string, unknown> };
    const types: Record<string, boolean> = {};
    for (const [key, enabled] of Object.entries(value.types ?? {})) {
      if (typeof enabled === "boolean") types[key] = enabled;
    }
    return types;
  } catch {
    return {};
  }
}

export async function saveNotificationPrefs(
  workspaceId: string,
  userId: string,
  types: Record<string, boolean>
): Promise<void> {
  const allowed = new Set(NOTIFICATION_EVENT_GROUPS.map((group) => group.id));
  const clean: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(types)) {
    if (allowed.has(key as never) && typeof value === "boolean") clean[key] = value;
  }
  await getDb()
    .insert(notificationPrefs)
    .values({
      workspaceId,
      userId,
      prefs: JSON.stringify({ types: clean }),
      updatedAt: nowIso(),
    })
    .onConflictDoUpdate({
      target: [notificationPrefs.workspaceId, notificationPrefs.userId],
      set: { prefs: JSON.stringify({ types: clean }), updatedAt: nowIso() },
    });
}

// --- API keys ---

export type ApiKeyScope = "read" | "write";
export type ApiKeyRecord = {
  id: string;
  workspaceId: string;
  name: string;
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  revokedAt: string | null;
  // null = a key from before scopes existed: full workspace read and write access.
  scopes: ApiKeyScope[] | null;
  // null = every project in the workspace.
  projectIds: string[] | null;
  expiresAt: string | null;
  rotatedFrom: string | null;
  keyPrefix: string | null;
  last4: string | null;
};

export const API_KEY_EXPIRY_DAYS = [30, 90, 365] as const;

function sha256(value: string) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function generateApiKey() {
  return `tac_${crypto.randomBytes(24).toString("hex")}`;
}

function decodeList(raw: string | null): string[] | null {
  if (raw == null) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((entry): entry is string => typeof entry === "string");
  } catch {
    // SQL NULL is the legacy full-access marker. A malformed non-null value must
    // fail closed instead of silently escalating a restricted key.
    console.error("[tacos] malformed API-key JSON column; treating it as empty");
    return [];
  }
}

function decodeScopes(raw: string | null): ApiKeyScope[] | null {
  const list = decodeList(raw);
  if (list === null) return null;
  const scopes = list.filter((entry): entry is ApiKeyScope => entry === "read" || entry === "write");
  if (scopes.includes("write") && !scopes.includes("read")) scopes.unshift("read");
  return scopes;
}

function mapApiKeyRow(row: typeof apiKeys.$inferSelect): ApiKeyRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt ?? null,
    lastUsedIp: row.lastUsedIp ?? null,
    revokedAt: row.revokedAt ?? null,
    scopes: decodeScopes(row.scopes),
    projectIds: decodeList(row.projectIds),
    expiresAt: row.expiresAt ?? null,
    rotatedFrom: row.rotatedFrom ?? null,
    keyPrefix: row.keyPrefix ?? null,
    last4: row.last4 ?? null,
  };
}

export function apiKeyHasScope(record: ApiKeyRecord, scope: ApiKeyScope): boolean {
  if (record.scopes === null) return true;
  if (scope === "read") return record.scopes.includes("read") || record.scopes.includes("write");
  return record.scopes.includes("write");
}

export function apiKeyAllowsProject(record: ApiKeyRecord, projectId: string): boolean {
  return record.projectIds === null || record.projectIds.includes(projectId);
}

export function isApiKeyExpired(record: ApiKeyRecord, now: string = nowIso()): boolean {
  return record.expiresAt !== null && record.expiresAt <= now;
}

function normalizeApiKeyScopes(scopes: ApiKeyScope[]): ApiKeyScope[] {
  const normalized = new Set<ApiKeyScope>();
  for (const scope of scopes) {
    if (scope !== "read" && scope !== "write") {
      throw new TacosError(`Unknown API key scope "${String(scope)}"`);
    }
    normalized.add(scope);
  }
  if (normalized.has("write")) normalized.add("read");
  if (normalized.size === 0) throw new TacosError("Pick at least the read scope");
  return ["read", "write"].filter((scope): scope is ApiKeyScope => normalized.has(scope as ApiKeyScope));
}

async function normalizeApiKeyProjects(
  workspaceId: string,
  projectIds: string[] | null,
  createdBy: string
): Promise<string[] | null> {
  if (projectIds === null || projectIds.length === 0) return null;
  const live = await listProjects(workspaceId, createdBy);
  const allowed = new Map(live.map((project) => [project.id, project.key]));
  const unique = [...new Set(projectIds)];
  for (const id of unique) {
    if (!allowed.has(id)) {
      throw new TacosError(`Project "${id}" is not in this workspace`, 400, "Pick projects from the workspace list");
    }
  }
  return unique;
}

export async function createApiKey(
  workspaceId: string,
  name: string,
  scopes: ApiKeyScope[],
  projectIds: string[] | null,
  expiresInDays: number | null,
  createdBy: string
): Promise<{ key: string; record: ApiKeyRecord }> {
  const trimmed = name.trim();
  if (!trimmed) throw new TacosError("API key name is required");
  const normalizedScopes = normalizeApiKeyScopes(scopes);
  const normalizedProjects = await normalizeApiKeyProjects(workspaceId, projectIds, createdBy);
  if (expiresInDays !== null && !API_KEY_EXPIRY_DAYS.includes(expiresInDays as (typeof API_KEY_EXPIRY_DAYS)[number])) {
    throw new TacosError("Expiry must be 30, 90 or 365 days");
  }
  if (expiresInDays === null) {
    const facts = await workspaceFacts(workspaceId, createdBy);
    if (facts.ownerId !== createdBy && facts.role !== "admin") {
      throw new TacosError("Only a workspace admin can create a key that never expires", 403);
    }
  }
  const key = generateApiKey();
  const now = nowIso();
  const record: ApiKeyRecord = {
    id: crypto.randomUUID(),
    workspaceId,
    name: trimmed,
    createdBy,
    createdAt: now,
    lastUsedAt: null,
    lastUsedIp: null,
    revokedAt: null,
    scopes: normalizedScopes,
    projectIds: normalizedProjects,
    expiresAt: expiresInDays === null ? null : new Date(Date.now() + expiresInDays * 86_400_000).toISOString(),
    rotatedFrom: null,
    keyPrefix: key.slice(0, 8),
    last4: key.slice(-4),
  };
  await getDb().insert(apiKeys).values({
    id: record.id,
    workspaceId,
    name: record.name,
    keyHash: sha256(key),
    createdBy,
    createdAt: now,
    lastUsedAt: null,
    lastUsedIp: null,
    revokedAt: null,
    scopes: JSON.stringify(record.scopes),
    projectIds: record.projectIds ? JSON.stringify(record.projectIds) : null,
    expiresAt: record.expiresAt,
    rotatedFrom: null,
    keyPrefix: record.keyPrefix,
    last4: record.last4,
  });
  return { key, record };
}

export async function verifyApiKey(
  rawKey: string,
  options: { recordUse?: boolean; ip?: string | null } = {}
): Promise<ApiKeyRecord | null> {
  const db = getDb();
  const [row] = await db
    .select({ key: apiKeys, deletedAt: workspaces.deletedAt })
    .from(apiKeys)
    .innerJoin(workspaces, eq(workspaces.id, apiKeys.workspaceId))
    .where(eq(apiKeys.keyHash, sha256(rawKey)))
    .limit(1);
  // A workspace in the recycle bin is closed to agents too, unlike a merely trashed
  // project where the rest of the team keeps working.
  if (!row || row.key.revokedAt || row.deletedAt) return null;
  const record = mapApiKeyRow(row.key);
  if (isApiKeyExpired(record)) return null;
  // A key stands for the person who made it, so it leaves the workspace with them.
  const [creator] = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, record.workspaceId), eq(workspaceMembers.userId, record.createdBy)))
    .limit(1);
  if (!creator) return null;
  if (options.recordUse !== false) {
    const at = nowIso();
    await recordApiKeyUsage(record.id, at, options.ip ?? null);
    record.lastUsedAt = at;
    if (options.ip) record.lastUsedIp = options.ip;
  }
  return record;
}

export async function listApiKeys(workspaceId: string): Promise<ApiKeyRecord[]> {
  const pending = await pendingApiKeyUsage();
  const rows = await getDb()
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.workspaceId, workspaceId))
    .orderBy(apiKeys.createdAt);
  return rows.map((row) => {
    const record = mapApiKeyRow(row);
    const use = pending.get(row.id);
    if (use && (!record.lastUsedAt || use.at >= record.lastUsedAt)) {
      record.lastUsedAt = use.at;
      record.lastUsedIp = use.ip ?? record.lastUsedIp;
    }
    return record;
  });
}

export async function revokeApiKey(workspaceId: string, id: string, actorId: string) {
  const db = getDb();
  const [key] = await db
    .select({ createdBy: apiKeys.createdBy, revokedAt: apiKeys.revokedAt })
    .from(apiKeys)
    .where(and(eq(apiKeys.id, id), eq(apiKeys.workspaceId, workspaceId)))
    .limit(1);
  if (!key || key.revokedAt) return;
  const facts = await workspaceFacts(workspaceId, actorId);
  const allowed = key.createdBy === actorId || facts.ownerId === actorId || facts.role === "admin";
  if (!allowed) throw new TacosError("Only the key's owner or an admin can revoke it", 403);
  await db
    .update(apiKeys)
    .set({ revokedAt: nowIso() })
    .where(and(eq(apiKeys.id, id), eq(apiKeys.workspaceId, workspaceId)));
}

// Rotation keeps the key's name, scopes, projects and remaining lifetime, revokes the old
// row in the same transaction and shows the replacement exactly once. The old key stops
// working immediately; a grace window is a follow-up, not part of this PR.
export async function rotateApiKey(
  workspaceId: string,
  id: string,
  actorId: string
): Promise<{ key: string; record: ApiKeyRecord }> {
  const db = getDb();
  const [row] = await db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.id, id), eq(apiKeys.workspaceId, workspaceId)))
    .limit(1);
  if (!row || row.revokedAt) throw new TacosError("API key not found", 404);
  const facts = await workspaceFacts(workspaceId, actorId);
  if (row.createdBy !== actorId) {
    throw new TacosError("Only the key's owner can rotate it", 403);
  }
  const [creator] = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, row.createdBy)))
    .limit(1);
  if (!creator) {
    throw new TacosError("The key's creator has left this workspace. Revoke the key instead.", 409);
  }
  const old = mapApiKeyRow(row);
  const key = generateApiKey();
  const now = nowIso();
  if (old.expiresAt !== null && Date.parse(old.expiresAt) <= Date.now()) {
    throw new TacosError("This key has expired. Create a new key instead.", 400);
  }
  if (old.expiresAt === null && !(facts.ownerId === actorId || facts.role === "admin")) {
    throw new TacosError("Only a workspace admin can rotate a never-expiring key", 403);
  }
  const remainingMs = old.expiresAt === null ? null : Math.max(0, Date.parse(old.expiresAt) - Date.now());
  const record: ApiKeyRecord = {
    id: crypto.randomUUID(),
    workspaceId,
    name: old.name,
    createdBy: old.createdBy,
    createdAt: now,
    lastUsedAt: null,
    lastUsedIp: null,
    revokedAt: null,
    scopes: old.scopes,
    projectIds: old.projectIds,
    expiresAt: remainingMs === null ? null : new Date(Date.now() + remainingMs).toISOString(),
    rotatedFrom: old.id,
    keyPrefix: key.slice(0, 8),
    last4: key.slice(-4),
  };
  db.transaction((tx) => {
    const revoked = tx.update(apiKeys)
      .set({ revokedAt: now })
      .where(and(eq(apiKeys.id, id), eq(apiKeys.workspaceId, workspaceId), isNull(apiKeys.revokedAt)))
      .run();
    if (revoked.changes === 0) throw new TacosError("API key was already rotated or revoked. Reload and retry.", 409);
    tx.insert(apiKeys)
      .values({
        id: record.id,
        workspaceId,
        name: record.name,
        keyHash: sha256(key),
        createdBy: record.createdBy,
        createdAt: now,
        lastUsedAt: null,
        lastUsedIp: null,
        revokedAt: null,
        scopes: record.scopes ? JSON.stringify(record.scopes) : null,
        projectIds: record.projectIds ? JSON.stringify(record.projectIds) : null,
        expiresAt: record.expiresAt,
        rotatedFrom: record.rotatedFrom,
        keyPrefix: record.keyPrefix,
        last4: record.last4,
      })
      .run();
  });
  return { key, record };
}

// H-COLLAB-11: the due moment is the end of the due day in UTC, matching the SQLite trigger.
function reminderFireAt(dueDate: string, preset: ReminderPreset): Date {
  const [y, m, d] = dueDate.split("-").map(Number);
  const end = new Date(Date.UTC(y, m - 1, d, 23, 59, 59));
  return new Date(end.getTime() - REMINDER_META[preset].hours * 3600_000);
}

// Sends one "due_soon" notice per task when now reaches dueDate minus the preset.
// The creator, the claimer and the assignees get it. Returns the number of tasks.
export async function sendDueReminders(now: Date = new Date()): Promise<number> {
  const db=getDb();
  // A single transaction owns the claim and every recipient insert. A crash rolls
  // both back, and another process can safely retry the same schedule key.
  return db.transaction(tx=>{
    const rows=tx.select().from(issues).where(sql`reminder_next_fire IS NOT NULL AND reminder_next_fire <= ${Math.floor(now.getTime()/1000)} AND deleted_at IS NULL AND review_status <> 'rejected'`).orderBy(sql`reminder_next_fire`).limit(100).all();
    const assigned=rows.length?tx.select().from(issueAssignees).where(inArray(issueAssignees.issueId,rows.map(row=>row.id))).all():[];
    const byTask=new Map<string,string[]>();for(const entry of assigned){const list=byTask.get(entry.issueId)??[];list.push(entry.userId);byTask.set(entry.issueId,list);}
    let sent=0;
    for(const row of rows){const preset=row.reminder as ReminderPreset;if(!row.dueDate||!REMINDER_META[preset])continue;
      const key=`${row.dueDate}|${preset}`;
      if(row.reminderSentFor===key||reminderFireAt(row.dueDate,preset)>now)continue;
      const ws=tx.select({ownerId:workspaces.createdBy,seeAll:workspaces.membersSeeAllTasks,deletedAt:workspaces.deletedAt}).from(workspaces).where(eq(workspaces.id,row.workspaceId)).get();
      const proj=tx.select({createdBy:projects.createdBy,deletedAt:projects.deletedAt}).from(projects).where(eq(projects.id,row.projectId)).get();
      if(!ws||ws.deletedAt||!proj||proj.deletedAt)continue;
      tx.update(issues).set({reminderSentFor:key}).where(eq(issues.id,row.id)).run();
      const people=new Set([row.createdBy,row.claimedBy,...(byTask.get(row.id)??[])].filter((id):id is string=>Boolean(id)));
      for(const userId of people){
        const member=tx.select({role:workspaceMembers.role}).from(workspaceMembers)
          .innerJoin(users,and(eq(users.id,workspaceMembers.userId),eq(users.kind,"person")))
          .where(and(eq(workspaceMembers.workspaceId,row.workspaceId),eq(workspaceMembers.userId,userId))).get();
        if(!member)continue;
        if(ws.seeAll!==1&&ws.ownerId!==userId&&member.role!=="admin"&&proj.createdBy!==userId){
          const pm=tx.select({userId:projectMembers.userId}).from(projectMembers)
            .where(and(eq(projectMembers.projectId,row.projectId),eq(projectMembers.userId,userId))).get();
          if(!pm)continue;
        }
        // Due reminders follow the same preferences/mutes as the rest of the Inbox.
        const prefRow=tx.select({prefs:notificationPrefs.prefs}).from(notificationPrefs)
          .where(and(eq(notificationPrefs.workspaceId,row.workspaceId),eq(notificationPrefs.userId,userId))).get();
        if(prefRow?.prefs){
          try{const types=(JSON.parse(prefRow.prefs) as {types?:Record<string,boolean>}).types;if(types?.reminders===false)continue;}catch{/* bad JSON means defaults */}
        }
        const mute=tx.select({scopeId:notificationMutes.scopeId}).from(notificationMutes)
          .where(and(
            eq(notificationMutes.workspaceId,row.workspaceId),
            eq(notificationMutes.userId,userId),
            or(
              and(eq(notificationMutes.scopeType,"issue"),eq(notificationMutes.scopeId,row.id)),
              and(eq(notificationMutes.scopeType,"project"),eq(notificationMutes.scopeId,row.projectId))
            )
          )).get();
        if(mute)continue;
        tx.insert(notifications).values({id:crypto.randomUUID(),workspaceId:row.workspaceId,userId,issueId:row.id,type:"due_soon",body:row.dueDate,data:JSON.stringify({date:row.dueDate}),state:"unread",createdAt:nowIso()}).run();
      }
      sent++;
    }
    return sent;
  },{behavior:"immediate"});
}

const globalReminder = globalThis as unknown as { __tacosReminderTimer?: ReturnType<typeof setInterval> | null };
// Starts the reminder scheduler once per server process (every minute).
export function startDueReminderScheduler(intervalMs = 60_000) {
  if (globalReminder.__tacosReminderTimer) return;
  const tick = () => void sendDueReminders().catch((err) => console.error("due reminders:", err));
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  globalReminder.__tacosReminderTimer = timer;
}

export async function workspaceRevisions(workspaceId:string,userId:string):Promise<Record<string,number>>{
 const rows=await getDb().all<{domain:string;revision:number}>(sql`SELECT domain,revision FROM workspace_revisions WHERE workspace_id IN (${workspaceId},${"@user:"+userId})`);
 return Object.fromEntries(rows.map(row=>[row.domain,row.revision]));
}

// H-COLLAB-13: a short fingerprint of what other members can change in a workspace:
// tasks (edits, claims, deletes), activity, comments, agent messages, and this user's
// notices. A window polls it and refreshes when it changes.
export async function workspacePulse(workspaceId: string, userId: string): Promise<string> {
  const rows = await getDb().all<{ workspace_id: string; domain: string; revision: number }>(sql`
    SELECT workspace_id, domain, revision FROM workspace_revisions
    WHERE workspace_id IN (${workspaceId}, ${"@user:" + userId})
    ORDER BY workspace_id, domain
  `);
  return crypto.createHash("sha1").update(JSON.stringify(rows)).digest("hex").slice(0, 16);
}

/** A single checkbox changes one relationship; another editor's choices survive. */
export async function changeIssueCollection(workspaceId: string, id: string, change: {kind: "assignee" | "label"; value: string; selected: boolean}, actor: MutationActor): Promise<IssueDetail> {
  if (actor.kind !== "user") throw new TacosError("A member is required", 403);
  const visible = await findVisibleIssueRow(workspaceId, id, actor.userId);
  if (!visible) throw new TacosError("Task not found",404);
  await assertProjectAccess(workspaceId, visible.projectId, actor.userId, "edit");
  const issueId = visible.id;
  if (change.kind === "assignee" && visible.reviewStatus !== "approved") throw new TacosError("This task is waiting for review", 409);
  const db = getDb();
  const memberMap = await membersById(workspaceId);
  let added: string | null = null;
  let removed: string | null = null;
  db.transaction((tx) => {
    const now = nowIso();
    let before: string[], after: string[];
    if (change.kind === "assignee") {
      if (!memberMap.has(change.value)) throw new TacosError("Assignee is not a member of this workspace",400);
      if (change.selected) assertAgentAssignees(memberMap, actor, [change.value]);
      before = tx.select().from(issueAssignees).where(eq(issueAssignees.issueId,issueId)).all().map((row) => row.userId);
      if (change.selected) tx.insert(issueAssignees).values({issueId,userId:change.value,createdAt:now}).onConflictDoNothing().run();
      else tx.delete(issueAssignees).where(and(eq(issueAssignees.issueId,issueId),eq(issueAssignees.userId,change.value))).run();
      after = tx.select().from(issueAssignees).where(eq(issueAssignees.issueId,issueId)).all().map((row) => row.userId);
      if (!before.includes(change.value) && change.selected) added = change.value;
      if (before.includes(change.value) && !change.selected) removed = change.value;
    } else {
      const label = tx.select().from(labels).where(and(eq(labels.workspaceId,workspaceId),eq(labels.name,change.value))).get();
      if (!label) throw new TacosError("Label not found",404);
      const names = () => tx.select({name:labels.name}).from(issueLabels).innerJoin(labels,eq(labels.id,issueLabels.labelId)).where(eq(issueLabels.issueId,issueId)).all().map((row) => row.name);
      before = names();
      if (change.selected) tx.insert(issueLabels).values({issueId,labelId:label.id}).onConflictDoNothing().run();
      else tx.delete(issueLabels).where(and(eq(issueLabels.issueId,issueId),eq(issueLabels.labelId,label.id))).run();
      after = names();
    }
    if (JSON.stringify([...before].sort()) === JSON.stringify([...after].sort())) return;
    tx.update(issues).set({updatedAt:now}).where(eq(issues.id,issueId)).run();
    tx.insert(events).values({
      id: crypto.randomUUID(),
      workspaceId,
      objectType: "task",
      objectId: issueId,
      projectId: visible.projectId,
      visibility: "project",
      issueId,
      type: change.kind === "assignee" ? "assignee_changed" : "labels_changed",
      data: JSON.stringify({from:before,to:after}),
      createdAt: now,
      ...actorFields(actor),
    }).run();
  });
  if (added) await followIssueAssigneesByIds(workspaceId, issueId, [added]);
  if (added || removed) await syncAgentRuns({ workspaceId, issueId, actorUserId: actor.userId, added: added ? [added] : [], removed: removed ? [removed] : [] });
  const detail = await getIssueDetail(workspaceId,issueId,actor.userId);
  if (!detail) throw new TacosError("Task not found",404);
  if (added && added !== actor.userId) await notifyAssigned(workspaceId,issueId,detail.issue.title,added,actor);
  if (added) {
    await emitTaskEvent(workspaceId, detail.issue, "task.assigned", actor, { assigneeId: added });
  }
  return detail;
}
