import { requireWorkspace } from "@/lib/auth";
import { getAgentThreadPage, getAgentThreadRevision } from "@/lib/agent-threads";
import { TacosError } from "@/lib/issues";

export async function GET(request: Request, { params }: { params: Promise<{ workspaceId: string; id: string }> }) {
  try {
    const { workspaceId, id } = await params;
    const { user } = await requireWorkspace(workspaceId);
    const revision = await getAgentThreadRevision(workspaceId, user.id, id);
    if (new URL(request.url).searchParams.get("since") === revision) {
      return Response.json({ revision }, { headers: { "Cache-Control": "private, no-store" } });
    }
    const detail = await getAgentThreadPage(workspaceId, user.id, id);
    return Response.json({ revision, detail }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return Response.json({ error: error instanceof TacosError ? error.message : "Could not sync conversation" }, {
      status: error instanceof TacosError ? error.status : 500,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
}
