import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { ListSkeleton } from "@/components/ui/skeleton";
import { TeamView, type TeamTab } from "@/components/team-view";
import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { teamOverview } from "@/lib/org/team";
import { TeamActivity } from "@/app/[workspaceId]/team/team-activity";
import { getJoinInvite } from "@/lib/issues";
import { isWorkspaceAdmin, workspaceRole } from "@/lib/org/roles";
import { isServerMode } from "@/lib/server-mode";
import { skillsList } from "@/lib/org/skill-page";

const TABS: TeamTab[] = ["members", "agents", "skills", "activity"];

export default async function TeamPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <View params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function View({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const { workspaceId } = await params;
  const query = await searchParams;
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const ctx = await requireWorkspace(workspaceId);
  const raw = typeof query.tab === "string" ? query.tab : "";
  if (raw === "squads") redirect(`/${workspaceId}/team?tab=agents`);
  const tab: TeamTab = TABS.includes(raw as TeamTab) ? (raw as TeamTab) : "members";
  if (tab === "activity") return <TeamActivity workspaceId={workspaceId} viewerId={user.id} query={query} team={teamOverview(workspaceId, undefined, user.id)} />;
  const admin = isWorkspaceAdmin(workspaceRole(user.id, ctx.role, ctx.workspace.createdBy));
  return <TeamView workspaceId={workspaceId} viewerId={user.id} team={teamOverview(workspaceId, undefined, user.id)} tab={tab} invite={admin ? await getJoinInvite(workspaceId) : null} isAdmin={admin} serverMode={isServerMode()}
    skills={tab === "skills" ? await skillsList(workspaceId, user.id) : undefined} />;
}
