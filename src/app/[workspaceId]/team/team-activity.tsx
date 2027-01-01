import { ActivityView } from "@/components/activity-view";
import { listMembers, listProjects } from "@/lib/issues";
import { listWorkspaceActivity, type ActivityActorKind, type ActivityObjectType } from "@/lib/activity";
import type { TeamOverview } from "@/lib/org/team";

const KINDS: ActivityActorKind[] = ["all", "people", "agents"];
const TYPES: ActivityObjectType[] = ["task", "document", "project"];

const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");

/** Team › Activity (design-final-20261204 p11): the feed with its four filters, read from the URL. */
export async function TeamActivity({
  workspaceId,
  viewerId,
  query,
  team,
}: {
  workspaceId: string;
  viewerId: string;
  query: Record<string, string | string[] | undefined>;
  team: TeamOverview;
}) {
  const kind = KINDS.includes(one(query.kind) as ActivityActorKind) ? (one(query.kind) as ActivityActorKind) : "all";
  const objectType = TYPES.includes(one(query.type) as ActivityObjectType) ? (one(query.type) as ActivityObjectType) : "";
  const following = one(query.scope) === "following";
  const projectId = one(query.project);
  const personId = one(query.person);
  const [page, projects, members] = await Promise.all([
    listWorkspaceActivity(workspaceId, viewerId, {
      scope: following ? "following" : "all",
      kind,
      objectType: objectType || undefined,
      projectId: projectId || undefined,
      personId: personId || undefined,
    }),
    listProjects(workspaceId, viewerId),
    listMembers(workspaceId, viewerId),
  ]);
  return (
    <ActivityView
      workspaceId={workspaceId}
      viewerId={viewerId}
      team={team}
      initialPage={page}
      projects={projects.map((project) => ({ id: project.id, name: project.name, color: project.color, icon: project.icon }))}
      members={members}
      initial={{ kind, following, type: objectType, project: projectId, person: personId }}
    />
  );
}
