import { redirect } from "next/navigation";

// The review queue lives in Inbox › Review (design-final-20261204 p05/03); old links land there.
export default async function ReviewPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  redirect(`/${workspaceId}/notifications?tab=review`);
}
