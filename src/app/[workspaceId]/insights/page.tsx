import { ListSkeleton } from "@/components/ui/skeleton";
import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getSessionUser, requireWorkspace } from "@/lib/auth";
import { listLabels, listMembers, listProjects } from "@/lib/issues";
import { aggregateInsights, resolveInsightRequest, resolveInsightTimeZone } from "@/lib/insights";
import { listInsightViews } from "@/lib/task-views";
import { personalPluginInstalled } from "@/lib/plugins";
import { addDays, daysBetween } from "@/lib/planning/dates";
import { InsightsView } from "@/components/insights/insights-view";
import { INSIGHT_TABS, type InsightTab } from "@/lib/insights.shared";

export default function InsightsPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <Suspense
      fallback={<ListSkeleton />}
    >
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
  await requireWorkspace(workspaceId);
  if (!personalPluginInstalled(workspaceId, user.id, "insights")) redirect(`/${workspaceId}/settings#plugins`);

  const timeZone = resolveInsightTimeZone();
  const now = new Date().toISOString();
  const request = await resolveInsightRequest(workspaceId, user.id, query, { timeZone, now });
  const [data, projects, members, labels, savedViews] = await Promise.all([
    aggregateInsights(workspaceId, user.id, request.config, { timeZone: request.timeZone, now }),
    listProjects(workspaceId, user.id),
    listMembers(workspaceId),
    listLabels(workspaceId),
    Promise.resolve(listInsightViews(workspaceId, user.id)),
  ]);
  const rawTab = typeof query.tab === "string" ? query.tab : "overview";
  const tab: InsightTab = INSIGHT_TABS.some((entry) => entry.id === rawTab) ? (rawTab as InsightTab) : "overview";
  // Overview compares the completed count with the range just before, same length and filters.
  let previousCompleted: number | null = null;
  if (tab === "overview") {
    const length = daysBetween(request.config.from, request.config.to) + 1;
    const before = { ...request.config, from: addDays(request.config.from, -length), to: addDays(request.config.from, -1) };
    previousCompleted = (await aggregateInsights(workspaceId, user.id, before, { timeZone: request.timeZone, now })).metrics.completed;
  }
  const viewNotice = request.notices.find((notice) => notice.kind === "view-unavailable");
  const dataWithNotices = viewNotice
    ? { ...data, notices: [viewNotice, ...data.notices] }
    : data;

  return (
    <InsightsView
      workspaceId={workspaceId}
      data={dataWithNotices}
      tab={tab}
      previousCompleted={previousCompleted}
      currentUserId={user.id}
      projects={projects.map((project) => ({
        id: project.id,
        name: project.name,
        color: project.color,
        icon: project.icon,
      }))}
      members={members.map((member) => ({
        id: member.id,
        displayName: member.displayName,
        avatar: member.avatar,
      }))}
      labels={labels.map((label) => ({ id: label.id, name: label.name, color: label.color }))}
      defaults={request.defaults}
      savedViews={savedViews.map((view) => ({ id: view.id, name: view.name }))}
      activeView={request.viewId ? { id: request.viewId, name: request.viewName ?? "" } : null}
    />
  );
}
