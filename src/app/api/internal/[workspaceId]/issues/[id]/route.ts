import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { findVisibleIssueRow, getIssueDetail, PRIORITY_NAMES } from "@/lib/issues";
import { TacosError } from "@/lib/issues";
import { taskRuns } from "@/lib/org/task-runs";

type Ctx = { params: Promise<{ workspaceId: string; id: string }> };

export async function GET(req: Request, ctx: Ctx) {
  const { workspaceId, id } = await ctx.params;
  try {
    const { user } = await requireWorkspace(workspaceId);
    if (new URL(req.url).searchParams.get("reference") === "1") {
      const issue = await findVisibleIssueRow(workspaceId, id, user.id);
      if (!issue || issue.id !== id) throw new TacosError("Not found", 404);
      return Response.json({ id: issue.id, title: issue.title, identifier: issue.identifier, priority: issue.priority }, { headers: { "Cache-Control": "private, no-store" } });
    }

    const detail = await getIssueDetail(workspaceId, id, user.id);
    if (!detail) throw new TacosError("Not found", 404);
    return Response.json({
      ...detail.issue,
      priorityLabel: PRIORITY_NAMES[detail.issue.priority],
      comments: detail.comments,
      events: detail.events,
      children: detail.children,
      dependencies: detail.dependencies,
      blocked: detail.blocked,
      // The panel's Activity shows each agent run on the task (design-final p02/01, p02/03).
      runs: taskRuns(detail.issue.id, user.id),
      // Relation writes use the same workspace membership and task/project
      // visibility checks as this read. Overview grants and status locks are separate.
      canEditRelations: true,
    });
  } catch (err) {
    if (err instanceof TacosError && err.status === 401) {
      const user = await getSessionUser();
      if (!user) return Response.json({ error: "Not signed in" }, { status: 401 });
    }
    if (err instanceof TacosError) {
      return Response.json({ error: err.message }, { status: err.status });
    }
    return Response.json({ error: "Internal error" }, { status: 500 });
  }
}
