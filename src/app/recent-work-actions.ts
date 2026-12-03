"use server";
import { requireWorkspace } from "@/lib/auth";
import { findVisibleIssueRow } from "@/lib/issues";
import { listPageMetadata } from "@/lib/pages";
import { recentWorkHrefs, recentWorkTarget } from "@/lib/ui/recent-work";

export async function resolveRecentWorkAction(workspaceId: string, hrefs: string[]) {
  const { user } = await requireWorkspace(workspaceId);
  const results = await Promise.all(recentWorkHrefs(workspaceId, hrefs.slice(0, 8)).map(async (href) => {
    const target = recentWorkTarget(workspaceId, href);
    if (!target) return null;
    if (target.kind === "task") {
      const task = await findVisibleIssueRow(workspaceId, target.id, user.id);
      return task ? { ...target, title: task.title, caption: task.identifier, icon: null } : null;
    }
    const [doc] = await listPageMetadata(workspaceId, user.id, { id: target.id });
    return doc ? { ...target, title: doc.title, caption: null, icon: doc.icon } : null;
  }));
  return results.filter((row) => row !== null);
}
