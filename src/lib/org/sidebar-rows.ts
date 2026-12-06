import { and, eq, like } from "drizzle-orm";
import { getDb } from "@/db/client";
import { favorites, pageFavorites, personalEntityState } from "@/db/schema";
import { TacosError } from "@/lib/tacos-error";

/**
 * Sidebar sections Projects and Docs (design-final-20261204 p25/05). Pinning and starring are
 * one action: "Pin to sidebar" writes the same per-user favorite that the project and doc
 * pages star. Each section shows at most SECTION_LIMIT rows: pinned first (in their saved
 * order), then the ones the member opened most recently; a section with at most SECTION_LIMIT
 * items shows all of them. Hidden items never show. The section ends with an "All …" row that carries the full count.
 */
export const SECTION_LIMIT = 5;
export type SidebarKind = "project" | "document";

const OPENED = (kind: SidebarKind) => `opened:${kind}`;
const HIDDEN = (kind: SidebarKind) => `sidebar-hidden:${kind}`;

export type SidebarPick<T> = { rows: Array<T & { pinned: boolean }>; total: number };

/** Pure ordering rule, shared by the server and the checks. */
export function pickSidebarRows<T extends { id: string }>(
  items: T[],
  pinnedIds: string[],
  openedAt: Map<string, number>,
  hidden: Set<string>,
  limit = SECTION_LIMIT
): SidebarPick<T> {
  const byId = new Map(items.map((item) => [item.id, item]));
  const pinned = pinnedIds.filter((id) => byId.has(id) && !hidden.has(id));
  const pinnedSet = new Set(pinned);
  const rest = items.filter((item) => !pinnedSet.has(item.id) && !hidden.has(item.id));
  const order = new Map(rest.map((item, index) => [item.id, index]));
  rest.sort((a, b) => (openedAt.get(b.id) ?? 0) - (openedAt.get(a.id) ?? 0) || order.get(a.id)! - order.get(b.id)!);
  // A short section shows everything (p25/01); a long one only pinned and recently opened (p25/05).
  const shown = pinned.length + rest.length <= limit ? rest : rest.filter((item) => openedAt.has(item.id));
  const rows = [
    ...pinned.map((id) => ({ ...byId.get(id)!, pinned: true })),
    ...shown.map((item) => ({ ...item, pinned: false })),
  ].slice(0, limit);
  return { rows, total: items.length };
}

function personalRows(ws: string, user: string, type: string) {
  return getDb()
    .select({ id: personalEntityState.entityId, position: personalEntityState.position })
    .from(personalEntityState)
    .where(and(eq(personalEntityState.workspaceId, ws), eq(personalEntityState.userId, user), eq(personalEntityState.entityType, type)))
    .all();
}

export function sidebarPersonalState(ws: string, user: string, kind: SidebarKind) {
  return {
    openedAt: new Map(personalRows(ws, user, OPENED(kind)).map((row) => [row.id, row.position])),
    hidden: new Set(personalRows(ws, user, HIDDEN(kind)).map((row) => row.id)),
  };
}

/** Remember that the member opened a project or doc; the sidebar lists recent ones. */
export function recordOpened(ws: string, user: string, kind: SidebarKind, id: string) {
  getDb().insert(personalEntityState)
    .values({ workspaceId: ws, userId: user, entityType: OPENED(kind), entityId: id, position: Date.now() })
    .onConflictDoUpdate({
      target: [personalEntityState.userId, personalEntityState.workspaceId, personalEntityState.entityType, personalEntityState.entityId],
      set: { position: Date.now() },
    })
    .run();
}

function setHiddenRow(ws: string, user: string, kind: SidebarKind, id: string, hidden: boolean) {
  const db = getDb();
  if (hidden) {
    db.insert(personalEntityState)
      .values({ workspaceId: ws, userId: user, entityType: HIDDEN(kind), entityId: id, position: Date.now() })
      .onConflictDoNothing().run();
  } else {
    db.delete(personalEntityState).where(and(
      eq(personalEntityState.workspaceId, ws), eq(personalEntityState.userId, user),
      eq(personalEntityState.entityType, HIDDEN(kind)), eq(personalEntityState.entityId, id),
    )).run();
  }
}

function setFavoriteRow(user: string, kind: SidebarKind, id: string, pinned: boolean) {
  const db = getDb();
  const now = new Date().toISOString();
  if (kind === "project") {
    if (pinned) db.insert(favorites).values({ userId: user, projectId: id, createdAt: now }).onConflictDoNothing().run();
    else db.delete(favorites).where(and(eq(favorites.userId, user), eq(favorites.projectId, id))).run();
  } else {
    if (pinned) db.insert(pageFavorites).values({ userId: user, pageId: id, createdAt: now }).onConflictDoNothing().run();
    else db.delete(pageFavorites).where(and(eq(pageFavorites.userId, user), eq(pageFavorites.pageId, id))).run();
  }
}

/**
 * Pin to sidebar (= star). Pinning an item also shows it again if it was hidden.
 * The caller checks the member can see the item.
 */
export function setSidebarPin(ws: string, user: string, kind: SidebarKind, id: string, pinned: boolean) {
  if (kind !== "project" && kind !== "document") throw new TacosError("Only projects and docs sit in the sidebar", 400);
  getDb().transaction(() => {
    setFavoriteRow(user, kind, id, pinned);
    if (pinned) setHiddenRow(ws, user, kind, id, false);
  });
}

/** Hide from sidebar. Hiding also unpins, so a hidden item never takes a pinned row. */
export function setSidebarHidden(ws: string, user: string, kind: SidebarKind, id: string, hidden: boolean) {
  if (kind !== "project" && kind !== "document") throw new TacosError("Only projects and docs sit in the sidebar", 400);
  getDb().transaction(() => {
    setHiddenRow(ws, user, kind, id, hidden);
    if (hidden) setFavoriteRow(user, kind, id, false);
  });
}

/** Everything hidden by this member, for the "All …" pages to offer "Show in sidebar". */
export function listSidebarHidden(ws: string, user: string) {
  return getDb()
    .select({ type: personalEntityState.entityType, id: personalEntityState.entityId })
    .from(personalEntityState)
    .where(and(eq(personalEntityState.workspaceId, ws), eq(personalEntityState.userId, user), like(personalEntityState.entityType, "sidebar-hidden:%")))
    .all();
}

/** Projects and Docs sections for one member, as the sidebar draws them. */
export async function sidebarSections(ws: string, user: string) {
  const { listProjects, listFavoriteProjects } = await import("@/lib/issues");
  const { listPageMetadata, listFavoritePages } = await import("@/lib/pages");
  const [projects, pinnedProjects, docs, pinnedDocs] = await Promise.all([
    listProjects(ws, user), listFavoriteProjects(ws, user), listPageMetadata(ws, user), listFavoritePages(ws, user),
  ]);
  const p = sidebarPersonalState(ws, user, "project");
  const d = sidebarPersonalState(ws, user, "document");
  const recentDocs = [...docs].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return {
    projects: pickSidebarRows(projects.map(({ id, name, color, icon }) => ({ id, name, color, icon })), pinnedProjects.map((row) => row.id), p.openedAt, p.hidden),
    docs: pickSidebarRows(recentDocs.map(({ id, title, icon }) => ({ id, title, icon })), pinnedDocs.map((row) => row.id), d.openedAt, d.hidden),
  };
}
