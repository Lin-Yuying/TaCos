import { entityFromHref, type EntityRef } from "@/lib/ui/entity-actions";
import type { Priority } from "@/lib/constants";

export type EntityLinkTarget = Pick<EntityRef, "kind" | "id">;
export type EntityLinkInfo = EntityLinkTarget & { title: string; icon?: string | null; color?: string; identifier?: string; priority?: Priority };
export type EntityLinkContext = {
  workspaceId: string;
  shareOrigin?: string;
  lookup: (target: EntityLinkTarget) => Promise<EntityLinkInfo | null>;
  open: (target: EntityLinkTarget) => void;
};

export function entityLinkContext(workspaceId: string, shareOrigin: string | undefined, open: EntityLinkContext["open"]): EntityLinkContext {
  const pending = new Map<string, Promise<EntityLinkInfo | null>>();
  function lookup({ kind, id }: EntityLinkTarget) {
    const key = kind + ":" + id;
    let response = pending.get(key);
    if (!response) {
      response = fetch(`/api/internal/${encodeURIComponent(workspaceId)}/references/${kind}/${encodeURIComponent(id)}`, { cache: "no-store" })
        .then(async (res) => res.ok ? await res.json() as EntityLinkInfo : null)
        .catch(() => null)
        .finally(() => pending.delete(key));
      pending.set(key, response);
    }
    return response;
  }
  return { workspaceId, shareOrigin, lookup, open };
}

export function resolveEntityHref(href: string, context: EntityLinkContext, origin: string) {
  return entityFromHref(href, context.workspaceId, origin, context.shareOrigin);
}
