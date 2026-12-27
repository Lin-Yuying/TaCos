import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { ListSkeleton } from "@/components/ui/skeleton";
import { ProjectsIndex } from "@/components/projects-index";
import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { countIssuesByStatus, listMembers, listProjects } from "@/lib/issues";
import { listProjectDirectoryDates, projectDirectoryFacts } from "@/lib/project-overview-store";

export default function ProjectsRoute({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <ProjectsContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function ProjectsContent({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const { workspaceId } = await params;
  const asked = (await searchParams).tab;
  const tab = asked === "completed" || asked === "all" ? asked : "active";
  const user = await getSessionUser();
  if (!user) redirect("/login");
  await requireWorkspace(workspaceId);

  const [projects, members] = await Promise.all([listProjects(workspaceId, user.id), listMembers(workspaceId)]);
  const [dates, counts] = await Promise.all([
    listProjectDirectoryDates(workspaceId, user.id, new Set(projects.map((project) => project.id))),
    Promise.all(projects.map((project) => countIssuesByStatus(workspaceId, project.id, user.id))),
  ]);
  const facts = await projectDirectoryFacts(projects.map((project) => project.id), { workspaceId, viewerId: user.id });
  const people = new Map(members.map((person) => [person.id, person]));
  return (
    <ProjectsIndex
      workspaceId={workspaceId}
      tab={tab}
      projects={projects.map(({ id, name, key, icon, color, description, createdBy }, index) => {
        const lead = createdBy ? people.get(createdBy) : undefined;
        const fact = facts.get(id);
        return {
          id, name, key, icon, color, summary: description,
          status: fact?.status ?? null, health: fact?.health ?? null, targetDate: fact?.targetDate ?? null,
          done: counts[index].done, total: counts[index].total,
          lead: lead ? { id: lead.id, displayName: lead.displayName, avatar: lead.avatar } : null,
          updatedAt: dates.get(id)?.updatedAt ?? null,
          createdAt: dates.get(id)?.createdAt ?? null,
        };
      })}
    />
  );
}
