import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getSessionUser, requireWorkspace } from "@/lib/auth";

// The review queue lives in Inbox › Review (design-final-20261204 p05/03); old links land there.
export default async function ReviewPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  await connection();
  const { workspaceId } = await params;
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const { workspace } = await requireWorkspace(workspaceId);
  redirect(`/${encodeURIComponent(workspace.id)}/notifications?tab=review`);
}
