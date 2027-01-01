import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { listMembers } from "@/lib/issues";
import { assigneeCandidates, mentionCandidates } from "@/lib/org/assignees";
import { ensurePersonalAgent } from "@/lib/workspace-agents";

// ?for=assign: people, shared agents, squads and the viewer's own agent (design-final p06/02).
// ?for=mention: shared agents, squads, people and teammates' personal agents (p02/02).
// Without it: people, each with kind "person".
export async function GET(req: Request, ctx: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await ctx.params;
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Not signed in" }, { status: 401 });
  try {
    await requireWorkspace(workspaceId);
  } catch {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }
  const purpose = new URL(req.url).searchParams.get("for");
  if (purpose === "assign") {
    // Every member has a personal agent; it is made the first time they need it.
    await ensurePersonalAgent(workspaceId, user.id);
    return Response.json(assigneeCandidates(workspaceId, user.id));
  }
  if (purpose === "mention") return Response.json(mentionCandidates(workspaceId, user.id));
  return Response.json(await listMembers(workspaceId, user.id));
}
