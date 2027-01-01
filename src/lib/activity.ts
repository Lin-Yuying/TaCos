import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { personalAgentLabel, personalAgentOwnerId, personalAgentOwnerNames } from "@/lib/org/personal-agents";
import { getDb } from "../db/client";
import {
  comments,
  events,
  issues,
  pages,
  projectGrants,
  projectMembers,
  projects,
  users,
  watchers,
  workspaceAgents,
  workspaceMembers,
  workspaces,
} from "../db/schema";

/**
 * U-11 workspace activity.
 *
 * `events` already held the task timeline. It now also carries page and project rows,
 * each with the workspace, object, project and visibility captured at write time, so
 * the feed is one chronological keyset read instead of three unions. Visibility is
 * stored as a rule, not a recipient list:
 *   - workspace: every member (shared documents)
 *   - project:   only members of that project, unless the workspace shares all tasks
 *   - private:   only the object's owner (a private document)
 */
export type ActivityObjectType = "task" | "document" | "project";
export type ActivityScope = "all" | "mine" | "following";
/** Team › Activity "Agents and people": whose actions are listed. */
export type ActivityActorKind = "all" | "people" | "agents";

export type ActivityActor =
  | { kind: "user"; userId: string; displayName: string }
  | { kind: "key"; label: string };

export type RecordActivityInput = {
  workspaceId: string;
  objectType: ActivityObjectType;
  objectId: string;
  type: string;
  data?: Record<string, unknown>;
  actor: ActivityActor;
  projectId?: string | null;
  pageId?: string | null;
  ownerId?: string | null;
  visibility: "workspace" | "project" | "private";
  issueId?: string;
};

export type WorkspaceActivityItem = {
  id: string;
  type: string;
  objectType: ActivityObjectType;
  objectId: string;
  // The task id for a task event; a document or project event keeps this null.
  issueId: string | null;
  pageId: string | null;
  projectId: string | null;
  projectName: string | null;
  projectColor: string | null;
  projectIcon: string | null;
  title: string;
  identifier: string | null;
  /** The task's current status, for its icon. */
  status: string | null;
  actor: { id: string; displayName: string; avatar: string | null } | null;
  agentActor: string | null;
  agentOwner: string | null;
  /** The owner of the personal agent that acted, so the viewer's own reads "My agent". */
  agentOwnerId: string | null;
  /** What was said: the comment for a task comment, the preview for a project update. */
  quote: string | null;
  /** Who an agent asked for review (agent_review_requested). */
  reviewer: { id: string; displayName: string } | null;
  data: Record<string, unknown>;
  createdAt: string;
};

export type WorkspaceActivityPage = {
  items: WorkspaceActivityItem[];
  nextCursor: string | null;
};

export type WorkspaceActivityQuery = {
  scope?: ActivityScope;
  kind?: ActivityActorKind;
  objectType?: ActivityObjectType;
  projectId?: string;
  personId?: string;
  cursor?: string | null;
  limit?: number;
};

type Cursor = { createdAt: string; id: string };

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify({ k: cursor.createdAt, id: cursor.id })).toString("base64url");
}

function decodeCursor(raw: string): Cursor {
  try {
    const value = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as {
      k?: unknown;
      id?: unknown;
    };
    if (typeof value.k !== "string" || typeof value.id !== "string") throw new Error();
    return { createdAt: value.k, id: value.id };
  } catch {
    return { createdAt: new Date().toISOString(), id: "" };
  }
}

function parseData(raw: string): Record<string, unknown> {
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function recordActivity(input: RecordActivityInput): Promise<void> {
  const actorFields =
    input.actor.kind === "user"
      ? { actorId: input.actor.userId, agentActor: null }
      : { actorId: null, agentActor: input.actor.label };
  await getDb().insert(events).values({
    id: crypto.randomUUID(),
    issueId: input.issueId ?? (input.objectType === "task" ? input.objectId : ""),
    type: input.type,
    data: JSON.stringify(input.data ?? {}),
    workspaceId: input.workspaceId,
    objectType: input.objectType,
    objectId: input.objectId,
    projectId: input.projectId ?? null,
    pageId: input.pageId ?? (input.objectType === "document" ? input.objectId : null),
    ownerId: input.ownerId ?? null,
    visibility: input.visibility,
    createdAt: new Date().toISOString(),
    ...actorFields,
  });
}

async function visibleActivityScope(workspaceId: string, viewerId: string) {
  const db = getDb();
  const [[workspace], [member]] = await Promise.all([
    db
      .select({ ownerId: workspaces.createdBy, seeAll: workspaces.membersSeeAllTasks })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1),
    db
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, viewerId)
        )
      )
      .limit(1),
  ]);
  const seeAll =
    (workspace?.seeAll ?? 1) === 1 ||
    workspace?.ownerId === viewerId ||
    member?.role === "admin";
  if (seeAll) return { seeAll: true, projectIds: null as Set<string> | null };
  const [mine, joined] = await Promise.all([
    db
      .select({ id: projects.id })
      .from(projects)
      .where(
        and(
          eq(projects.workspaceId, workspaceId),
          eq(projects.createdBy, viewerId),
          isNotNull(projects.createdBy),
          isNull(projects.deletedAt)
        )
      ),
    db
      .select({ id: projectMembers.projectId })
      .from(projectMembers)
      .innerJoin(projects, eq(projects.id, projectMembers.projectId))
      .where(
        and(
          eq(projectMembers.userId, viewerId),
          eq(projects.workspaceId, workspaceId),
          isNull(projects.deletedAt)
        )
      ),
  ]);
  return {
    seeAll: false,
    projectIds: new Set([
      ...mine.map((row) => row.id),
      ...joined.map((row) => row.id),
    ]),
  };
}

async function followingSets(workspaceId: string, viewerId: string) {
  const rows = await getDb()
    .select({ scopeType: watchers.scopeType, scopeId: watchers.scopeId })
    .from(watchers)
    .where(and(eq(watchers.workspaceId, workspaceId), eq(watchers.userId, viewerId), eq(watchers.muted, 0)));
  return {
    issue: new Set(rows.filter((row) => row.scopeType === "issue").map((row) => row.scopeId)),
    page: new Set(rows.filter((row) => row.scopeType === "page").map((row) => row.scopeId)),
    project: new Set(
      rows.filter((row) => row.scopeType === "project").map((row) => row.scopeId)
    ),
  };
}

async function hydrate(rows: (typeof events.$inferSelect)[]): Promise<WorkspaceActivityItem[]> {
  const db = getDb();
  const issueIds = [...new Set(rows.filter((row) => row.objectType === "task").map((row) => row.objectId ?? ""))].filter(Boolean);
  const pageIds = [...new Set(rows.filter((row) => row.objectType === "document").map((row) => row.objectId ?? ""))].filter(Boolean);
  const projectIds = [...new Set(rows.filter((row) => row.objectType === "project").map((row) => row.objectId ?? ""))].filter(Boolean);
  const reviewerOf = (row: typeof events.$inferSelect) => {
    const value = row.type === "agent_review_requested" ? parseData(row.data).reviewerId : null;
    return typeof value === "string" ? value : null;
  };
  const actorIds = [...new Set([...rows.map((row) => row.actorId), ...rows.map(reviewerOf)].filter((id): id is string => Boolean(id)))];
  const commentIds = [...new Set(rows.filter((row) => row.type === "commented").map((row) => parseData(row.data).commentId).filter((id): id is string => typeof id === "string"))];
  const projectIdsForNames = [
    ...new Set(rows.map((row) => row.projectId).filter((id): id is string => Boolean(id))),
  ];
  const [issueRows, pageRows, projectRows, actorRows, projectNameRows, commentRows] = await Promise.all([
    issueIds.length
      ? db
          .select({ id: issues.id, title: issues.title, identifier: issues.identifier, projectId: issues.projectId, status: issues.status })
          .from(issues)
          .where(inArray(issues.id, issueIds))
      : Promise.resolve([]),
    pageIds.length
      ? db.select({ id: pages.id, title: pages.title, projectId: pages.projectId }).from(pages).where(inArray(pages.id, pageIds))
      : Promise.resolve([]),
    projectIds.length
      ? db.select({ id: projects.id, name: projects.name, color: projects.color, icon: projects.icon }).from(projects).where(inArray(projects.id, projectIds))
      : Promise.resolve([]),
    actorIds.length
      ? db
          .select({ id: users.id, displayName: users.displayName, avatar: users.avatar })
          .from(users)
          .where(inArray(users.id, actorIds))
      : Promise.resolve([]),
    projectIdsForNames.length
      ? db
          .select({ id: projects.id, name: projects.name, color: projects.color, icon: projects.icon })
          .from(projects)
          .where(inArray(projects.id, projectIdsForNames))
      : Promise.resolve([]),
    commentIds.length
      ? db
          .select({ id: comments.id, body: comments.body, deletedAt: comments.deletedAt })
          .from(comments)
          .where(inArray(comments.id, commentIds))
      : Promise.resolve([]),
  ]);
  const commentMap = new Map(commentRows.map((row) => [row.id, row]));
  const issueMap = new Map(issueRows.map((row) => [row.id, row]));
  const pageMap = new Map(pageRows.map((row) => [row.id, row]));
  const projectMap = new Map(projectRows.map((row) => [row.id, row]));
  const actorMap = new Map(actorRows.map((row) => [row.id, row]));
  const agentOwners = await personalAgentOwnerNames(rows.map((row) => row.agentActor));
  const projectNameMap = new Map(projectNameRows.map((row) => [row.id, row]));

  return rows.map((row) => {
    const data = parseData(row.data);
    const objectType = (row.objectType === "document" || row.objectType === "project"
      ? row.objectType
      : "task") as ActivityObjectType;
    const issue = objectType === "task" && row.objectId ? issueMap.get(row.objectId) : undefined;
    const page = objectType === "document" && row.objectId ? pageMap.get(row.objectId) : undefined;
    const project = objectType === "project" && row.objectId ? projectMap.get(row.objectId) : undefined;
    const projectMeta = projectNameMap.get(row.projectId ?? issue?.projectId ?? page?.projectId ?? "") ?? project;
    const actor = row.actorId ? actorMap.get(row.actorId) : undefined;
    const title =
      issue?.title ??
      page?.title ??
      project?.name ??
      (typeof data.title === "string" && data.title ? data.title : "");
    const comment = row.type === "commented" && typeof data.commentId === "string" ? commentMap.get(data.commentId) : undefined;
    const quote = comment && !comment.deletedAt
      ? comment.body
      : (row.type === "project_commented" ||
          row.type === "board_posted" ||
          row.type === "board_replied" ||
          row.type === "board_pinned" ||
          row.type === "project_update_posted") &&
          typeof data.preview === "string"
        ? data.preview
        : null;
    const reviewerId = reviewerOf(row);
    const reviewer = reviewerId ? actorMap.get(reviewerId) : undefined;
    return {
      id: row.id,
      type: row.type,
      objectType,
      objectId: row.objectId ?? "",
      issueId: objectType === "task" ? row.objectId ?? row.issueId ?? null : row.issueId || null,
      pageId: objectType === "document" ? row.objectId ?? row.pageId ?? null : row.pageId,
      projectId: row.projectId ?? issue?.projectId ?? page?.projectId ?? project?.id ?? null,
      projectName: projectMeta?.name ?? null,
      projectColor: projectMeta?.color ?? null,
      projectIcon: projectMeta?.icon ?? null,
      title,
      identifier: issue?.identifier ?? null,
      status: issue?.status ?? null,
      actor: actor
        ? { id: actor.id, displayName: actor.displayName, avatar: actor.avatar }
        : null,
      agentActor: row.agentActor,
      agentOwner: row.agentActor ? agentOwners.get(row.agentActor) ?? null : null,
      agentOwnerId: personalAgentOwnerId(row.agentActor),
      quote: quote ? quote.slice(0, 280) : null,
      reviewer: reviewer ? { id: reviewer.id, displayName: reviewer.displayName } : null,
      data,
      createdAt: row.createdAt,
    };
  });
}

/** The actor labels a person's agents write under: their personal agent and the shared agents they manage. */
export async function agentLabelsOf(workspaceId: string, personId: string): Promise<string[]> {
  const managed = await getDb()
    .select({ name: workspaceAgents.name })
    .from(workspaceAgents)
    .where(and(eq(workspaceAgents.workspaceId, workspaceId), eq(workspaceAgents.managerId, personId), eq(workspaceAgents.personal, 0)));
  return [personalAgentLabel(personId), ...managed.map((row) => row.name)];
}

export async function listWorkspaceActivity(
  workspaceId: string,
  viewerId: string,
  query: WorkspaceActivityQuery = {}
): Promise<WorkspaceActivityPage> {
  const scope: ActivityScope = query.scope ?? "all";
  const limit = Math.min(50, Math.max(1, Math.trunc(query.limit ?? 30)));
  const [visible, following] = await Promise.all([
    visibleActivityScope(workspaceId, viewerId),
    scope === "following" ? followingSets(workspaceId, viewerId) : Promise.resolve(null),
  ]);
  // Transfer audit rows are workspace-level jobs, not activity objects; they are
  // visible in Settings → Export/Import, never as fake tasks in the feed.
  const conditions = [eq(events.workspaceId, workspaceId), ne(events.objectType, "workspace")];
  if (query.objectType) conditions.push(eq(events.objectType, query.objectType));
  if (query.projectId) conditions.push(eq(events.projectId, query.projectId));
  const kind: ActivityActorKind = query.kind ?? "all";
  if (kind === "people") conditions.push(isNotNull(events.actorId));
  if (kind === "agents") conditions.push(isNotNull(events.agentActor));
  if (query.personId) {
    // A person's agents are their personal agent and the shared agents they manage; with
    // "Agents and people" the person and their agents are listed together.
    const own = kind === "agents" ? null : eq(events.actorId, query.personId);
    const labels = kind === "people" ? [] : await agentLabelsOf(workspaceId, query.personId);
    const theirs = labels.length ? inArray(events.agentActor, labels) : null;
    const either = own && theirs ? or(own, theirs) : own ?? theirs;
    conditions.push(either ?? sql`0`);
  }
  if (scope === "mine") conditions.push(eq(events.actorId, viewerId));

  const canSee = (row: typeof events.$inferSelect) => {
    if (row.visibility === "private") return row.ownerId === viewerId;
    const sqlite = getDb().$client;
    // Documents flipped to private, deleted, or belonging to a hidden project must stay hidden regardless of scope.
    if (row.objectType === "document" && row.objectId) {
      const doc = sqlite
        .prepare("SELECT shared, created_by AS createdBy, deleted_at AS deletedAt, project_id AS projectId FROM pages WHERE id = ?")
        .get(row.objectId) as { shared: number; createdBy: string; deletedAt: string | null; projectId: string | null } | undefined;
      if (!doc || doc.deletedAt) return false;
      if (!doc.shared && doc.createdBy !== viewerId) return false;
      if (doc.projectId && !visible.seeAll && doc.createdBy !== viewerId && !visible.projectIds?.has(doc.projectId)) {
        return false;
      }
      if (doc.projectId) {
        const proj = sqlite.prepare("SELECT deleted_at AS deletedAt FROM projects WHERE id = ?").get(doc.projectId) as { deletedAt: string | null } | undefined;
        if (proj?.deletedAt) return false;
      }
    }
    if (row.objectType === "task" && row.objectId) {
      const task = sqlite
        .prepare("SELECT i.deleted_at AS deletedAt, i.review_status AS reviewStatus, i.project_id AS projectId, p.deleted_at AS projDeletedAt FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.id = ?")
        .get(row.objectId) as { deletedAt: string | null; reviewStatus: string; projectId: string; projDeletedAt: string | null } | undefined;
      if (!task || task.deletedAt || task.projDeletedAt || task.reviewStatus === "rejected") return false;
      if (!visible.seeAll && !visible.projectIds?.has(task.projectId)) return false;
    }
    if (row.objectType === "project" && row.objectId) {
      const proj = sqlite
        .prepare("SELECT deleted_at AS deletedAt FROM projects WHERE id = ?")
        .get(row.objectId) as { deletedAt: string | null } | undefined;
      if (!proj || proj.deletedAt) return false;
    }
    if (row.visibility === "workspace") return true;
    if (visible.seeAll) return true;
    return row.projectId ? visible.projectIds?.has(row.projectId) ?? false : false;
  };
  const isFollowing = (row: typeof events.$inferSelect) => {
    if (!following) return true;
    if (row.projectId && following.project.has(row.projectId)) return true;
    if (row.objectType === "task" && row.objectId) return following.issue.has(row.objectId);
    if (row.objectType === "document" && row.objectId) return following.page.has(row.objectId);
    if (row.objectType === "project" && row.objectId) return following.project.has(row.objectId);
    return false;
  };

  let cursor = query.cursor ? decodeCursor(query.cursor) : null;
  const found: (typeof events.$inferSelect)[] = [];
  let lastScanned: Cursor | null = null;
  let exhausted = false;
  const batchSize = Math.max(limit * 4, 40);
  for (let batch = 0; batch < 6 && found.length <= limit; batch += 1) {
    const after = cursor
      ? or(
          sql`${events.createdAt} < ${cursor.createdAt}`,
          and(eq(events.createdAt, cursor.createdAt), sql`${events.id} > ${cursor.id}`)
        )
      : undefined;
    const rows = await getDb()
      .select()
      .from(events)
      .where(and(...conditions, after))
      .orderBy(desc(events.createdAt), asc(events.id))
      .limit(batchSize);
    if (rows.length === 0) {
      exhausted = true;
      break;
    }
    for (const row of rows) {
      lastScanned = { createdAt: row.createdAt, id: row.id };
      if (!canSee(row) || !isFollowing(row)) continue;
      found.push(row);
      if (found.length > limit) break;
    }
    cursor = lastScanned;
    if (rows.length < batchSize) {
      exhausted = true;
      break;
    }
  }
  const pageRows = found.slice(0, limit);
  const lastReturned = pageRows.at(-1);
  // Resume after the last row returned, not after the row that proved another page
  // exists, or the first item of the next page would be skipped.
  const nextCursor =
    found.length > limit && lastReturned
      ? encodeCursor({ createdAt: lastReturned.createdAt, id: lastReturned.id })
      : !exhausted && lastScanned
        ? encodeCursor(lastScanned)
        : null;
  return {
    items: await hydrate(pageRows),
    nextCursor,
  };
}

/** Used by checks: an object's activity goes with the object. */
export async function removeActivity(objectType: ActivityObjectType, objectIds: string[]): Promise<void> {
  if (objectIds.length === 0) return;
  await getDb()
    .delete(events)
    .where(and(eq(events.objectType, objectType), inArray(events.objectId, objectIds)));
}
