import { ListSkeleton } from "@/components/ui/skeleton";
import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { listIssues, listMembers, listPersonProjects, listProjects } from "@/lib/issues";
import { PersonPage } from "@/components/person-page";
import { ROLE_LABEL, workspaceRole } from "@/lib/org/roles";
import { personProfile } from "@/lib/org/team";

export default async function PersonRoute({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string; userId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <Person params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Person({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string; userId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const { workspaceId, userId } = await params;
  const query = await searchParams;
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const ctx = await requireWorkspace(workspaceId);

  const members = await listMembers(workspaceId, user.id);
  const person = members.find((member) => member.id === userId);
  if (!person) redirect(`/${workspaceId}/team`);

  const [visibleProjects, personProjects, assigned, created] = await Promise.all([
    listProjects(workspaceId, user.id),
    listPersonProjects(workspaceId, person.id),
    // Visibility follows the workspace switch: a member outside a project does not
    // learn what the person is doing there.
    listIssues(workspaceId, { assigneeId: person.id, viewerId: user.id }),
    listIssues(workspaceId, { createdByUserId: person.id, viewerId: user.id }),
  ]);
  const visible = new Set(visibleProjects.map((project) => project.id));

  return (
    <PersonPage
      workspaceId={workspaceId}
      viewerId={user.id}
      person={person}
      workspaceRole={ROLE_LABEL[workspaceRole(person.id, person.role, ctx.workspace.createdBy)]}
      projects={personProjects.filter((project) => visible.has(project.id))}
      assigned={assigned}
      created={created}
      profile={personProfile(workspaceId, person.id, new Date(), user.id)}
      tab={query.tab === "created" ? "created" : "assigned"}
    />
  );
}
