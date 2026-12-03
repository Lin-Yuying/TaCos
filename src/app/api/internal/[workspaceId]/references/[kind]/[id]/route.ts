import { requireWorkspace } from "@/lib/auth";
import { findVisibleIssueRow, getProject, TacosError } from "@/lib/issues";
import { getPage } from "@/lib/pages";

export async function GET(_request: Request, ctx: { params: Promise<{ workspaceId: string; kind: string; id: string }> }) {
  const { workspaceId, kind, id } = await ctx.params;
  const headers = { "Cache-Control": "private, no-store" };
  try {
    const { user } = await requireWorkspace(workspaceId);
    if (kind === "task") {
      const task = await findVisibleIssueRow(workspaceId, id, user.id);
      if (task?.id === id) return Response.json({ kind, id, title: task.title, identifier: task.identifier, priority: task.priority }, { headers });
    } else if (kind === "document") {
      const page = await getPage(workspaceId, id, user.id);
      if (page?.id === id) return Response.json({ kind, id, title: page.title, icon: page.icon }, { headers });
    } else if (kind === "project") {
      const project = await getProject(workspaceId, id, user.id);
      if (project?.id === id) return Response.json({ kind, id, title: project.name, icon: project.icon, color: project.color }, { headers });
    }
    return Response.json(null, { status: 404, headers });
  } catch (error) {
    return Response.json(null, { status: error instanceof TacosError ? error.status : 500, headers });
  }
}
