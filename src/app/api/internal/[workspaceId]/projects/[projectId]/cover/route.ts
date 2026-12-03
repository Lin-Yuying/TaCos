import { requireWorkspace } from "@/lib/auth";
import { readOverviewCoverImage } from "@/lib/project-overview-store";

export async function GET(_request: Request, { params }: {
  params: Promise<{ workspaceId: string; projectId: string }>;
}) {
  const { workspaceId, projectId } = await params;
  let userId: string;
  try {
    userId = (await requireWorkspace(workspaceId)).user.id;
  } catch {
    return new Response(null, { status: 404 });
  }
  const cover = await readOverviewCoverImage(workspaceId, projectId, userId);
  if (!cover) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(cover.image), {
    headers: { "Content-Type": cover.contentType, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}
