export type EntityKind = "task" | "document" | "project";
export type EntityRef = { kind: EntityKind; id: string; title: string };
export type TaskFavorite = { id: string; title: string; href: string };
export type PersonalPin = EntityRef & { href: string; position: number; pinnedAt: string };
export type EntityCapabilities = { rename: boolean; remove: boolean; favorite: boolean; isFavorite: boolean };
export const PERSONAL_STATE_CHANGED = "tacos:personal-state";
export const ENTITY_RENAMED = "tacos:entity-renamed";
export function entityHref(workspaceId: string, entity: Pick<EntityRef, "kind" | "id">) {
  const ws = encodeURIComponent(workspaceId), id = encodeURIComponent(entity.id);
  return entity.kind === "task" ? `/${ws}?issue=${id}` : `/${ws}/${entity.kind === "document" ? "docs" : "projects"}/${id}`;
}

// Raw canonical project links can be recognized without access to project data.
export function projectUrlAtStart(text: string): string | undefined {
  return /^https?:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::[0-9]+)?\/[a-z0-9_-]+\/projects\/[a-z0-9_-]+(?=$|[\s)\]}，。；！？]|[.,;!?]+(?=$|\s))/i.exec(text)?.[0];
}

export type ProjectLinkEntry = { id: string; name: string; icon: string | null; color: string };
export type ProjectLinkContext = {
  workspaceId: string;
  origin: string | null;
  shareOrigin?: string;
  lookup: ReadonlyMap<string, ProjectLinkEntry>;
};

export function resolveProjectLink(href: string, context?: ProjectLinkContext): ProjectLinkEntry | undefined {
  if (!context || projectUrlAtStart(href) !== href) return undefined;
  try {
    const url = new URL(href);
    if (url.origin !== context.origin && url.origin !== context.shareOrigin) return undefined;
    const [ws, kind, id] = url.pathname.split("/").slice(1);
    return ws === encodeURIComponent(context.workspaceId) && kind === "projects" ? context.lookup.get(id) : undefined;
  } catch { return undefined; }
}

// Canonical Copy link URLs only. Ordinary web links, links to other workspaces,
// and URLs with extra navigation state must keep their original behavior.
export function entityFromHref(href: string, workspaceId: string, origin: string, shareOrigin?: string): Pick<EntityRef, "kind" | "id"> | null {
  if (!/^(?:https?:\/\/|\/[^/])/i.test(href) || /[\\\s<>]/.test(href)) return null;
  try {
    const url = new URL(href, origin);
    if ((url.origin !== origin && url.origin !== shareOrigin) ||
        !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) return null;
    const parts = url.pathname.replace(/\/$/, "").split("/").slice(1);
    if (decodeURIComponent(parts[0] ?? "") !== workspaceId) return null;
    const id = parts.length === 1 ? url.searchParams.get("issue") : decodeURIComponent(parts[2] ?? "");
    if (!id || !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id)) return null;
    if (parts.length === 1 && [...url.searchParams].length === 1 && url.searchParams.has("issue")) return { kind: "task", id };
    if (parts.length !== 3 || url.search) return null;
    if (parts[1] === "docs") return { kind: "document", id };
    if (parts[1] === "projects") return { kind: "project", id };
  } catch { /* A malformed path is just a regular link. */ }
  return null;
}
