import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { markSeen, onlineMembers } from "@/lib/org/presence";
import { inboxBadgeCounts } from "@/lib/org/sidebar-counts";

export async function GET(_req: Request, ctx: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await ctx.params;
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Not signed in" }, { status: 401 });
  let ws: Awaited<ReturnType<typeof requireWorkspace>>;
  try {
    ws = await requireWorkspace(workspaceId);
  } catch {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }
  // The sidebar polls this every 10 s while its window is visible, so it doubles as presence.
  markSeen(workspaceId, ws.user.id);
  const counts = await inboxBadgeCounts(workspaceId, ws.user.id);
  return Response.json(
    {
      unread: counts.unread,
      nonReviewUnread: Math.max(0, counts.total - counts.reviews),
      reviews: counts.reviews,
      inboxTotal: counts.total,
      online: onlineMembers(workspaceId),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
