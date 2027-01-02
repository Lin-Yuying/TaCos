import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { ListSkeleton } from "@/components/ui/skeleton";
import { SkillPage } from "@/components/skills-view";
import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { skillPage, type SkillPageData } from "@/lib/org/skill-page";

// A workspace skill under Team › Skills (design-final-20261204 p23/06, p23/07).
export default async function SkillRoute({ params }: { params: Promise<{ workspaceId: string; skillId: string }> }) {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <Skill params={params} />
    </Suspense>
  );
}

async function Skill({ params }: { params: Promise<{ workspaceId: string; skillId: string }> }) {
  await connection();
  const { workspaceId, skillId } = await params;
  const user = await getSessionUser();
  if (!user) redirect("/login");
  await requireWorkspace(workspaceId);
  let data: SkillPageData;
  try {
    data = await skillPage(workspaceId, user.id, skillId);
  } catch {
    redirect(`/${workspaceId}/team?tab=skills`);
  }
  // A key on the skill: after a save the editor starts from what was saved.
  return <SkillPage key={data.skill.updatedAt} workspaceId={workspaceId} viewerId={user.id} viewerName={user.displayName} data={data} />;
}
