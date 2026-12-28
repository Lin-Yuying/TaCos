import { ListSkeleton } from "@/components/ui/skeleton";
import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { listIssuesPage, listMembers, listProjects, type ListFilters, type Status } from "@/lib/issues";
import { TasksActions } from "@/components/list-header";
import { getDb } from "@/db/client";
import { inboxReviews } from "@/lib/org/inbox";
import { IssueLayout } from "@/components/issue-layout";
import { queryTaskView,type TaskQuery } from "@/lib/task-query";
import { defaultTaskView, getTaskView, type TaskViewSummary } from "@/lib/task-views";
import { EMPTY_VIEW } from "@/lib/task-view";

type View = "all" | "active" | "open" | "my" | "unassigned" | "agent" | "delegated" | Status;

export default async function WorkspaceIssuesPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <IssuesView params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function IssuesView({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const { workspaceId } = await params;
  const user = await getSessionUser();
  if (!user) redirect("/login");
  await requireWorkspace(workspaceId);

  const sp = await searchParams;
  const view = typeof sp.view === "string" ? sp.view : "all";
  // design-final p02, p05: one Tasks page with five views as tabs. The old ?assignee=me|none
  // links open Assigned and Unassigned; any other ?view= or person filter stays on All.
  const tabParam = typeof sp.tab === "string" ? sp.tab : sp.assignee === "me" ? "assigned" : sp.assignee === "none" ? "unassigned" : "all";
  const tab = (TABS as readonly string[]).includes(tabParam) ? tabParam as Tab : "all";
  const q = typeof sp.q === "string" ? sp.q : "";
  const label = typeof sp.label === "string" ? sp.label : "";
  const projectId = typeof sp.project === "string" ? sp.project : undefined;
  const assigneeParam = typeof sp.assignee === "string" ? sp.assignee : undefined;
  // #79: ?delegated=1 lists every delegated task; ?delegated=<agentId> narrows to one agent.
  const delegatedParam = typeof sp.delegated === "string" ? sp.delegated : undefined;

  const projects = await listProjects(workspaceId, user.id);
  const [project] = projectId
    ? projects.filter((p) => p.id === projectId || p.key.toUpperCase() === projectId.toUpperCase())
    : [undefined];

  // ?assignee=<user id> comes from the sidebar's member list; me/none are shortcuts.
  const members = await listMembers(workspaceId, user.id);
  const assigneeMember =
    assigneeParam && assigneeParam !== "me" && assigneeParam !== "none"
      ? members.find((m) => m.id === assigneeParam)
      : undefined;

  const query:TaskQuery = tab !== "all" ? { ...TAB_QUERY(tab, user.id), q: q || undefined, label: label || undefined, projectId: project?.id } : {
    status:
      view === "active"
        ? "active"
        : view === "open"
          ? "open"
        : view === "todo" || view === "in_progress" || view === "done" || view === "canceled"
          ? (view as Status)
          : undefined,
    q: q || undefined,
    label: label || undefined,
    projectId: project?.id,
    assigneeId:
      assigneeParam === "me"
        ? user.id
        : assigneeParam === "none"
          ? null
          : (assigneeMember?.id ?? undefined),
    agent: view === "agent",
    delegated: view === "delegated" || delegatedParam === "1",
    delegatedAgentId:
      delegatedParam && delegatedParam !== "1" && delegatedParam !== "me" ? delegatedParam : undefined,
  };
  // ?viewId= opens a saved view; without one the scope default (if a manager chose
  // one) applies. Personal views keep their own saved definition from the menu.
  const requestedViewId = typeof sp.viewId === "string" ? sp.viewId : "";
  let activeView: TaskViewSummary | null = null;
  if (requestedViewId) {
    try {
      activeView = getTaskView(workspaceId, user.id, requestedViewId);
    } catch {
      activeView = null;
    }
  }
  if (!activeView) activeView = defaultTaskView(workspaceId, user.id, "workspace");
  const viewDefinition = activeView
    ? {
        filters: activeView.definition.filters,
        sort: activeView.definition.sort,
        display: activeView.definition.display,
      }
    : EMPTY_VIEW;
  const result=await queryTaskView(workspaceId,user.id,query,viewDefinition);
  const issues=result.items;

  const {fields,values}=result;
  const counts = await Promise.all(TABS.map(async (key) =>
    (await listIssuesPage(workspaceId, { ...TAB_QUERY(key, user.id), viewerId: user.id, summary: true, limit: 1 })).total));
  // Assigned groups what waits on you first (p05/01): runs you asked for that wait for review,
  // and My agent asking before an action.
  const asks = tab === "assigned" || tab === "all" ? (getDb().$client.prepare(`SELECT DISTINCT issue_id AS id FROM notifications
    WHERE workspace_id = ? AND user_id = ? AND type = 'handoff_waiting' AND read_at IS NULL AND deleted_at IS NULL`).all(workspaceId, user.id) as { id: string }[]).map((row) => row.id) : [];
  const needsYou = tab === "assigned"
    ? [...new Set([...asks, ...(await inboxReviews(workspaceId, user.id)).filter((row) => row.kind === "run" && row.reason === "assigned").map((row) => row.issueId)])]
    : undefined;
  const tabHref = (key: Tab) => `/${workspaceId}${key === "all" ? "" : `?tab=${key}`}`;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <IssueLayout
        pageHead={{
          title: "Tasks",
          tabs: TABS.map((key, index) => ({ label: TAB_LABEL[key], count: counts[index], href: tabHref(key), on: key === tab })),
        }}
        toolbarEnd={<TasksActions q={q} />}
        listVariant={tab === "assigned" ? "mine" : tab === "unassigned" ? "claim" : "all"}
        listNote={tab === "unassigned" ? "Unassigned tasks in projects you belong to. Claim one to make it yours, or assign it to an agent or a squad. Agents don’t pick tasks up on their own." : undefined}
        needsYou={needsYou}
        asks={asks}
        inlineViewTools
        key={JSON.stringify([workspaceId, tab, view, assigneeParam, project?.id, label, delegatedParam, activeView?.id])}
        serverQuery={query}
        initialPage={result}
        issues={issues}
        workspaceId={workspaceId}
        currentUserId={user.id}
        fields={fields}
        values={values}
        manageFields
        scope="workspace"
        initialView={activeView}
      />
    </div>
  );
}

const TABS = ["assigned", "created", "subscribed", "unassigned", "all"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = { assigned: "Assigned", created: "Created by me", subscribed: "Subscribed", unassigned: "Unassigned", all: "All" };
/** What each tab lists. Assigned and Unassigned are open work; Created, Subscribed and All keep
 * finished tasks, which the Display menu can hide. */
function TAB_QUERY(tab: Tab, userId: string): TaskQuery & Pick<ListFilters, "status"> {
  switch (tab) {
    case "assigned": return { assignedTo: userId, status: "active" };
    case "created": return { createdByUserId: userId };
    case "subscribed": return { watcherId: userId };
    case "unassigned": return { assigneeId: null, status: "open" };
    default: return {};
  }
}
