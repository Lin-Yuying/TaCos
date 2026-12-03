import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { ListSkeleton } from "@/components/ui/skeleton";
import { ProjectsIndex } from "@/components/projects-index";
import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { countVisibleTasksByProject, listProjectMemberRosters, listProjects } from "@/lib/issues";
import { listProjectDirectoryDates } from "@/lib/project-overview-store";

export default function ProjectsRoute({ params }: { params: Promise<{ workspaceId: string }> }) {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <ProjectsContent params={params} />
    </Suspense>
  );
}

async function ProjectsContent({ params }: { params: Promise<{ workspaceId: string }> }) {
  await connection();
  const { workspaceId } = await params;
  const user = await getSessionUser();
  if (!user) redirect("/login");
  await requireWorkspace(workspaceId);

  const [projects, taskCounts] = await Promise.all([
    listProjects(workspaceId, user.id),
    countVisibleTasksByProject(workspaceId, user.id),
  ]);
  const [dates, rosters] = await Promise.all([
    listProjectDirectoryDates(workspaceId, user.id, new Set(projects.map((project) => project.id))),
    listProjectMemberRosters(projects),
  ]);
  return (
    <ProjectsIndex
      workspaceId={workspaceId}
      projects={projects.map(({ id, name, key, icon, color }) => ({
        id, name, key, icon, color,
        members: (rosters.get(id) ?? []).map(({ id, displayName, avatar }) => ({ id, displayName, avatar })),
        updatedAt: dates.get(id)?.updatedAt ?? null,
        tasks: taskCounts.get(id) ?? 0,
        createdAt: dates.get(id)?.createdAt ?? null,
      }))}
    />
  );
}
