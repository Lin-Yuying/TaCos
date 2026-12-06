import { and, desc, eq, isNotNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { personalEntityState, favorites, pageFavorites, workspaces } from "@/db/schema";
import { findVisibleIssueRow, isFavoriteProject, getOverviewAccess, getProject, listFavoriteProjects, TacosError } from "@/lib/issues";
import { listPageMetadata, isPageFavorite } from "@/lib/pages";
import { setSidebarPin } from "@/lib/org/sidebar-rows";
import { entityHref, type EntityKind, type EntityCapabilities, type PersonalPin, type TaskFavorite } from "@/lib/ui/entity-actions";

// A distinct personal-state record, so starring a task never pins it or changes its order.
const TASK_FAVORITE_RECORD = "favorite:task";
function taskFavoritesScope(ws: string, user: string) {
  return and(eq(personalEntityState.workspaceId, ws), eq(personalEntityState.userId, user),
    eq(personalEntityState.entityType, TASK_FAVORITE_RECORD));
}

export async function listPersonalTaskFavorites(ws: string, user: string): Promise<TaskFavorite[]> {
  const rows = getDb().select({ id: personalEntityState.entityId }).from(personalEntityState)
    .where(taskFavoritesScope(ws, user)).orderBy(desc(personalEntityState.position)).all();
  const tasks = await Promise.all(rows.map(async ({ id }) => {
    const task = await findVisibleIssueRow(ws, id, user);
    return task?.id === id ? { id, title: task.title, href: entityHref(ws, { kind: "task", id }) } : null;
  }));
  return tasks.filter((task): task is TaskFavorite => task !== null);
}

export async function setPersonalTaskFavorite(ws: string, user: string, id: string, favorite: boolean): Promise<TaskFavorite | null> {
  const db = getDb();
  const task = await findVisibleIssueRow(ws, id, user);
  if (!task || task.id !== id) throw new TacosError("Task not found", 404);
  if (favorite) {
    db.insert(personalEntityState).values({
      workspaceId: ws, userId: user, entityType: TASK_FAVORITE_RECORD, entityId: id, position: Date.now(),
    }).onConflictDoNothing().run();
  } else {
    db.delete(personalEntityState).where(and(taskFavoritesScope(ws, user), eq(personalEntityState.entityId, id))).run();
  }
  return favorite ? { id, title: task.title, href: entityHref(ws, { kind: "task", id }) } : null;
}

export async function inspectEntity(ws: string, user: string, kind: EntityKind, id: string): Promise<{ title: string; capabilities: EntityCapabilities }> {
  if (kind === "document") {
    const [page] = await listPageMetadata(ws,user,{id});
    if (!page) throw new TacosError("Document not found", 404);
    return { title: page.title, capabilities: { rename: page.canEdit===true, remove: page.createdBy === user, favorite: true, isFavorite: await isPageFavorite(id, user) } };
  }
  if (kind === "project") {
    const project = await getProject(ws, id, user);
    if (!project) throw new TacosError("Project not found", 404);
    const access = await getOverviewAccess(ws, id, user);
    return { title: project.name, capabilities: { rename: access.canEdit, remove: project.createdBy === user || getDb().select().from(workspaces).where(eq(workspaces.id, ws)).get()?.createdBy === user, favorite: true, isFavorite: await isFavoriteProject(ws,user,id) } };
  }
  if (kind !== "task") throw new TacosError("Unknown object type", 400);
  const detail = await findVisibleIssueRow(ws, id, user);
  if (!detail) throw new TacosError("Task not found", 404);
  return { title: detail.title, capabilities: { rename: true, remove: true, favorite: false, isFavorite: false } };
}

export async function listPersonalPins(ws: string, user: string): Promise<PersonalPin[]> {
  const rows = getDb().select().from(personalEntityState).where(and(eq(personalEntityState.workspaceId, ws), eq(personalEntityState.userId, user), isNotNull(personalEntityState.pinnedAt))).orderBy(personalEntityState.position).all();
  const out: PersonalPin[] = [];
  for (const row of rows) {
    try {
      const kind = row.entityType as EntityKind;
      const { title } = await inspectEntity(ws, user, kind, row.entityId);
      out.push({ kind, id: row.entityId, title, href: entityHref(ws, {kind, id: row.entityId}), position: row.position, pinnedAt: row.pinnedAt! });
    } catch (err) { if (!(err instanceof TacosError) || ![403,404].includes(err.status)) throw err; }
  }
  return out;
}
export async function setPersonalPin(ws: string, user: string, kind: EntityKind, id: string, pinned: boolean) {
  await inspectEntity(ws, user, kind, id);
  // Pin and star are one action for projects and docs (design-final p25): both mean "in my sidebar".
  if (kind === "project" || kind === "document") { setSidebarPin(ws, user, kind, id, pinned); return; }
  const key = { userId: user, workspaceId: ws, entityType: kind, entityId: id };
  const now = pinned ? new Date().toISOString() : null;
  getDb().insert(personalEntityState).values({ ...key, pinnedAt: now, position: Date.now() }).onConflictDoUpdate({ target: [personalEntityState.userId, personalEntityState.workspaceId, personalEntityState.entityType, personalEntityState.entityId], set: { pinnedAt: now } }).run();
}

export async function reorderPersonalEntities(ws:string,user:string,group:"pin"|"favorite",items:{kind:EntityKind;id:string}[]){
 if(!["pin","favorite"].includes(group)||items.length>1000||new Set(items.map(item=>`${item.kind}:${item.id}`)).size!==items.length)throw new TacosError("Invalid personal order",400);
 const db=getDb();
 for(const item of items){const entity=await inspectEntity(ws,user,item.kind,item.id);if(group==="favorite"&&!entity.capabilities.isFavorite)throw new TacosError("This item is no longer a favorite",409);if(group==="pin"&&!db.select().from(personalEntityState).where(and(eq(personalEntityState.workspaceId,ws),eq(personalEntityState.userId,user),eq(personalEntityState.entityType,item.kind),eq(personalEntityState.entityId,item.id),isNotNull(personalEntityState.pinnedAt))).get())throw new TacosError("This item is no longer pinned",409);}
 db.transaction(tx=>{for(const [position,item]of items.entries()){
  if(group==="pin")tx.update(personalEntityState).set({position}).where(and(eq(personalEntityState.workspaceId,ws),eq(personalEntityState.userId,user),eq(personalEntityState.entityType,item.kind),eq(personalEntityState.entityId,item.id))).run();
  else if(item.kind==="project")tx.update(favorites).set({position}).where(and(eq(favorites.userId,user),eq(favorites.projectId,item.id))).run();
  else if(item.kind==="document")tx.update(pageFavorites).set({position}).where(and(eq(pageFavorites.userId,user),eq(pageFavorites.pageId,item.id))).run();
 }});
}
