import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { ListSkeleton } from "@/components/ui/skeleton";
import { SquadPage } from "@/components/squads-view";
import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { listProjects } from "@/lib/issues";
import { squadPage } from "@/lib/org/squad-page";

// A squad's page under Team › Squads (design-final-20261204 p22/01, p22/02, p22/06).
export default async function SquadRoute({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string; squadId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <Squad params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Squad({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string; squadId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const { workspaceId, squadId } = await params;
  const query = await searchParams;
  const user = await getSessionUser();
  if (!user) redirect("/login");
  await requireWorkspace(workspaceId);
  let data;
  try {
    data = await squadPage(workspaceId, user.id, squadId);
  } catch {
    redirect(`/${workspaceId}/team?tab=squads`);
  }
  const projects = (await listProjects(workspaceId, user.id)).map((project) => ({ key: project.key, name: project.name }));
  return <SquadPage workspaceId={workspaceId} viewerId={user.id} data={data} tab={query.tab === "activity" ? "activity" : "tasks"} projects={projects} />;
}
