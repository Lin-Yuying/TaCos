"use client";

import { useMemo } from "react";
import { useRouter } from "next/navigation";
import { useUIActions } from "@/components/ui-context";
import { entityLinkContext } from "@/lib/editor/entity-link";
import { entityHref } from "@/lib/ui/entity-actions";

export function useEntityLinks(workspaceId?: string) {
  const router = useRouter();
  const { openIssue, openPage, entityShareOrigin } = useUIActions();
  return useMemo(() => workspaceId ? entityLinkContext(workspaceId, entityShareOrigin, (target) => {
    if (target.kind === "task") openIssue(target.id, undefined, { preferDocked: true });
    else if (target.kind === "document") openPage(target.id);
    else router.push(entityHref(workspaceId, target));
  }) : undefined, [workspaceId, openIssue, openPage, entityShareOrigin, router]);
}
