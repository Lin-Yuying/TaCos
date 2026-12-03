"use client";

import type {TaskQuery,queryTaskView} from "@/lib/task-query";
import { PROJECT_TOOLBAR_SEARCH, PROJECT_TOOLBAR_TITLE } from "@/lib/page-chrome";
import { DebouncedInput } from "./ui/debounced-input";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Search, X } from "lucide-react";
import { useUI } from "@/components/ui-context";
import { StatusIcon } from "@/components/icons";
import { IssueLayout, LayoutToggle, useTaskResultCount } from "@/components/issue-layout";
import { toggleProjectFavoriteAction, updateProjectAction } from "@/app/actions";
import { ProjectHeader, type ProjectTab } from "@/components/project-header";
import { ProjectMeta, MetaRowsMenu, useMetaRows } from "@/components/project-meta";
import { ProjectOverview, type ProjectOverviewControls } from "@/components/project-overview";
import { ProjectDocuments } from "@/components/project-documents";
import { ProjectTimeline } from "@/components/project-timeline";
import type { Milestone } from "@/lib/planning/milestones";
import { STATUS_META, type Status } from "@/lib/constants";
import { issueRef } from "@/lib/format";
import type { ProjectLinkEntry } from "@/lib/ui/entity-actions";
import type { PageContext } from "@/components/markdown";
import type { PageSummary } from "@/lib/pages";
import type { ProjectProperties, ProjectUpdate } from "@/lib/project-overview-details";
import { ProjectOverviewCover } from "@/components/project-overview-cover";
import { ProjectLatestUpdate } from "@/components/project-latest-update";
import type { ProjectResource } from "@/lib/resources";
import type {
  IssueWithLabels,
  Member,
  OverviewAccess,
  OverviewComment,
  OverviewDocEdit,
  OverviewGrant,
  Project,
  ProjectMember,
} from "@/lib/issues";
import { useT } from "@/components/i18n-context";
import type { FieldValues, TaskField } from "@/lib/task-view";
import type { TaskViewSummary } from "@/lib/task-views";

type Counts = Record<Status, number> & { total: number };
type ProjectDetail = Project & { doc: string; createdBy: string | null };

function ProjectTaskResultCount({ fallback }: { fallback: number }) {
  const matchingCount = useTaskResultCount(fallback);
  return <span data-task-result-count className="inline-flex h-[18px] items-center whitespace-nowrap rounded-[5px] bg-elevated px-1.5 text-caption text-muted">
    {matchingCount}
  </span>;
}

export function ProjectWorkspace({
  workspaceId,
  project,
  shareOrigin,
  projectLinks,
  counts,
  members,
  workspaceMembers,
  issues,
  documents,
  pages,
  currentUserId,
  initialTab,
  initialFavorite,
  access,
  grants,
  comments,
  edits,
  unseenDocEdits,
  resources,
  overviewDetails,
  trashedTitles,
  fields,
  fieldValues,taskQuery,taskPage,initialView,
  milestones,
}: {
  fields: TaskField[];
  taskQuery?:TaskQuery;taskPage?:Awaited<ReturnType<typeof queryTaskView>>;
  initialView?: TaskViewSummary | null;
  fieldValues: FieldValues;
  milestones: Milestone[];
  workspaceId: string;
  project: ProjectDetail;
  shareOrigin?: string;
  projectLinks: ProjectLinkEntry[];
  counts: Counts;
  members: ProjectMember[];
  workspaceMembers: Member[];
  issues: IssueWithLabels[];
  documents: PageSummary[];
  pages: PageContext;
  currentUserId: string;
  initialTab: ProjectTab;
  initialFavorite: boolean;
  access: OverviewAccess;
  grants: OverviewGrant[];
  comments: OverviewComment[];
  edits: OverviewDocEdit[];
  unseenDocEdits: number;
  resources: ProjectResource[];
  overviewDetails: { spacing: import("@/lib/overview-paragraph-spacing").OverviewSpacing; properties: ProjectProperties; latest: ProjectUpdate | null; cover: import("@/lib/project-overview-details").ProjectCover | null };
  trashedTitles: Record<string, string>;
}) {
  const t = useT();
  const { aiReady } = useUI();
  const params = useSearchParams();
  const router=useRouter();
  const selectedTab = params.get("tab");
  const routeTab: ProjectTab = !access.canView?"issues":selectedTab === "documents" || selectedTab === "issues" || selectedTab === "overview" || selectedTab === "timeline" ? selectedTab : initialTab;
  const [tab, setTab] = useState<ProjectTab>(routeTab);
  const overviewControls = useRef<ProjectOverviewControls>(null);
  useEffect(() => {
    // Native history updates keep deep links and Back/Forward in sync without a server render.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- routeTab is external navigation state
    setTab(routeTab);
  }, [routeTab]);
  const selectedStatus=params.get("status");
  const status:Status|null=selectedStatus&&selectedStatus in STATUS_META?selectedStatus as Status:null;
  const q=params.get("q")??"";
  function setQueryValue(key:string,value:string|null){const url=new URL(location.href);if(value)url.searchParams.set(key,value);else url.searchParams.delete(key);router.replace(url.pathname+url.search,{scroll:false});}
  function setStatus(status:Status|null){setQueryValue("status",status);}
  function setQ(query:string){setQueryValue("q",query);}
  function changeTab(next: ProjectTab) {
    if (next === tab) return;
    setTab(next);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", next);
    window.history.pushState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }
  const [favorite, setFavorite] = useState(initialFavorite);
  const [icon, setIcon] = useState<string | null>(project.icon);
  const metaRows = useMetaRows();

  // Optimistic: the star is a one-click toggle, and revalidating the layout is what
  // lands it in (or lifts it out of) the sidebar's Favorites group.
  function toggleFavorite() {
    const next = !favorite;
    setFavorite(next);
    void toggleProjectFavoriteAction(workspaceId, project.id).then((res) => {
      if (!res.ok) setFavorite(!next);
    });
  }

  // Same reasoning for the icon: the header, the sidebar row and the tab all draw it,
  // so it changes locally first and the server's revalidation makes that permanent.
  function pickIcon(next: string | null) {
    const before = icon;
    setIcon(next);
    void updateProjectAction(workspaceId, project.id, { icon: next }).then((res) => {
      if (!res.ok) setIcon(before);
    });
  }

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return taskQuery?issues:issues.filter(
      (issue) =>
        (!status || issue.status === status) &&
        (!needle ||
          issue.title.toLowerCase().includes(needle) ||
          issue.identifier.toLowerCase().includes(needle) ||
          issueRef(issue).toLowerCase().includes(needle))
    );
  }, [issues, status, q,taskQuery]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ProjectHeader
        project={{ ...project, icon }}
        shareOrigin={shareOrigin}
        tab={tab}
        issueCount={counts.total}
        documentCount={documents.length}
        favorite={favorite}
        canViewOverview={access.canView}
        canPickIcon={access.canEdit}
        onPickIcon={pickIcon}
        onTab={changeTab}
        onToggleFavorite={toggleFavorite}
        metaMenu={
          access.canView && tab==="overview" ? (
            <MetaRowsMenu
              hidden={metaRows.hidden}
              onToggle={metaRows.toggle}
              onComments={() => overviewControls.current?.openComments()}
            />
          ) : undefined
        }
      />
      {tab === "overview" ? (
        <ProjectOverview
          workspaceId={workspaceId}
          project={{ ...project, icon }}
          projectLinks={projectLinks}
          shareOrigin={shareOrigin}
          issues={issues}
          pages={pages}
          trashedTitles={trashedTitles}
          access={access}
          savedParagraphSpacing={overviewDetails.spacing}
          comments={comments}
          targetCommentId={params.get("overviewComment")}
          edits={edits}
          unseenDocEdits={unseenDocEdits}
          currentUserId={currentUserId}
          controlsRef={overviewControls}
          cover={<ProjectOverviewCover workspaceId={workspaceId} projectId={project.id} savedCover={overviewDetails.cover} canEdit={access.canEdit} />}
          latestUpdate={
            <div hidden={metaRows.hidden.includes("latest-update")}>
              <ProjectLatestUpdate workspaceId={workspaceId} projectId={project.id}
                latest={overviewDetails.latest} canEdit={access.canEdit} canManage={access.manage}
                viewerId={currentUserId} aiReady={aiReady}
                onCommentPosted={(rows) => overviewControls.current?.showComments(rows)} />
            </div>
          }
          metadata={
            <ProjectMeta
              workspaceId={workspaceId}
              projectId={project.id}
              createdBy={project.createdBy}
              members={members}
              workspaceMembers={workspaceMembers}
              documents={documents}
              resources={resources}
              properties={overviewDetails.properties}
              access={access}
              grants={grants}
              rows={metaRows}
            />
          }
        />
      ) : tab === "timeline" ? (
        <ProjectTimeline
          workspaceId={workspaceId}
          projectId={project.id}
          project={{ name: project.name, color: project.color, icon }}
          milestones={milestones}
          issues={issues}
          latestUpdate={<ProjectLatestUpdate workspaceId={workspaceId} projectId={project.id}
            latest={overviewDetails.latest} canEdit={false} canManage={false}
            viewerId={currentUserId} aiReady={false} />}
        />
      ) : tab === "documents" ? (
        <ProjectDocuments
          workspaceId={workspaceId}
          projectId={project.id}
          projectName={project.name}
          pages={documents}
        />
      ) : (
          <IssueLayout
            key={`${project.id}:${initialView?.id ?? "no-view"}`}
            serverQuery={taskQuery}
            initialPage={taskPage}
            issues={shown}
            workspaceId={workspaceId}
            currentUserId={currentUserId}
            fields={fields}
            values={fieldValues}
            manageFields
            scope="project"
            projectId={project.id}
            initialView={initialView ?? null}
            newTaskInMenu
            toolbarStart={
              <div className={PROJECT_TOOLBAR_TITLE} data-project-task-heading>
                {status ? (
                  <button type="button" onClick={() => setStatus(null)}
                    className="flex items-center gap-1.5 rounded-lg bg-elevated px-2 py-0.5 text-small text-text transition-colors hover:bg-elevated/70">
                    <StatusIcon status={status} size={12} />
                    {t(STATUS_META[status].label)}
                    <X size={11} className="text-faint" />
                  </button>
                ) : (
                  <span className="whitespace-nowrap text-lead font-medium text-text">{t("All tasks")}</span>
                )}
                <ProjectTaskResultCount fallback={taskPage?.total ?? shown.length} />
              </div>
            }
            toolbarEnd={
              <div className="flex min-w-0 max-w-full items-center gap-2">
                <label data-task-search className={PROJECT_TOOLBAR_SEARCH}>
                  <Search size={13} className="shrink-0 text-faint" aria-hidden />
                  <DebouncedInput
                    value={q}
                    onCommit={setQ}
                    placeholder={t("Search tasks…")}
                    className="min-w-0 flex-1 bg-transparent text-small text-text placeholder:text-faint outline-none"
                  />
                  {q && (
                    <button type="button" onClick={() => setQ("")} aria-label={t("Clear search")} className="shrink-0 text-faint hover:text-muted">
                      <X size={12} />
                    </button>
                  )}
                </label>
                <LayoutToggle />
              </div>
            }
            sourceLabels={[project.name, t("Tasks")]}
          />
      )}
    </div>
  );
}
