"use client";

import type {TaskQuery,queryTaskView} from "@/lib/task-query";
import { PROJECT_TOOLBAR_SEARCH } from "@/lib/page-chrome";
import { ICON_BTN } from "@/components/ui/page-head";
import { DebouncedInput } from "./ui/debounced-input";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Search, X } from "lucide-react";
import { useUI } from "@/components/ui-context";
import { StatusIcon } from "@/components/icons";
import { IssueLayout, LayoutToggle } from "@/components/issue-layout";
import { markDocEditsSeenAction, toggleProjectFavoriteAction, updateProjectAction } from "@/app/actions";
import { saveProjectOverviewProperty } from "@/app/project-overview-actions";
import { ProjectHeader, type ProjectTab } from "@/components/project-header";
import { ProjectActivityDrawer } from "@/components/project-activity-drawer";
import { ProjectMeta, MetaRowsItems, useMetaRows } from "@/components/project-meta";
import { ProjectOverview, type ProjectOverviewControls } from "@/components/project-overview";
import { ProjectDocuments } from "@/components/project-documents";
import { ProjectTimeline } from "@/components/project-timeline";
import { ProjectBoard, type BoardAgentMention } from "@/components/project-board";
import type { ProjectBoardView } from "@/lib/project-board";
import type { Milestone } from "@/lib/planning/milestones";
import { STATUS_META, type Status } from "@/lib/constants";
import { issueRef } from "@/lib/format";
import type { ProjectLinkEntry } from "@/lib/ui/entity-actions";
import type { PageContext } from "@/components/markdown";
import type { PageEditor, PageSummary } from "@/lib/pages";
import type { ProjectProperties, ProjectUpdate } from "@/lib/project-overview-details";
import { ProjectOverviewCover } from "@/components/project-overview-cover";
import { ProjectLatestUpdate, type ProjectUpdateControls } from "@/components/project-latest-update";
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
  documentOwners,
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
  boardView,
  sharedAgents = [],
}: {
  fields: TaskField[];
  taskQuery?:TaskQuery;taskPage?:Awaited<ReturnType<typeof queryTaskView>>;
  initialView?: TaskViewSummary | null;
  fieldValues: FieldValues;
  milestones: Milestone[];
  boardView?: ProjectBoardView;
  sharedAgents?: BoardAgentMention[];
  workspaceId: string;
  project: ProjectDetail;
  shareOrigin?: string;
  projectLinks: ProjectLinkEntry[];
  counts: Counts;
  members: ProjectMember[];
  workspaceMembers: Member[];
  issues: IssueWithLabels[];
  documents: PageSummary[];
  documentOwners: Record<string, PageEditor>;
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
  const requestedTab: ProjectTab =
    selectedTab === "documents" || selectedTab === "issues" || selectedTab === "overview" || selectedTab === "timeline" || selectedTab === "board"
      ? selectedTab
      : initialTab;
  const routeTab: ProjectTab = !access.canView && requestedTab === "overview" ? "issues" : requestedTab;
  const [tab, setTab] = useState<ProjectTab>(routeTab);
  const overviewControls = useRef<ProjectOverviewControls>(null);
  const updateControls = useRef<ProjectUpdateControls>(null);
  const [toolsSlot, setToolsSlot] = useState<HTMLDivElement | null>(null);
  const [searching, setSearching] = useState(false);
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
  const [activityOpen, setActivityOpen] = useState(false);
  const [unseenEdits, setUnseenEdits] = useState(unseenDocEdits);
  const [mcpAutoApprove, setMcpAutoApprove] = useState(Boolean(overviewDetails.properties.mcpAutoApproveIssues));
  const [savingAutoApprove, setSavingAutoApprove] = useState(false);
  const metaRows = useMetaRows();

  useEffect(() => {
    setUnseenEdits(unseenDocEdits);
  }, [unseenDocEdits]);

  useEffect(() => {
    setMcpAutoApprove(Boolean(overviewDetails.properties.mcpAutoApproveIssues));
  }, [overviewDetails.properties.mcpAutoApproveIssues]);

  function toggleActivity() {
    const next = !activityOpen;
    setActivityOpen(next);
    if (next && unseenEdits > 0) {
      setUnseenEdits(0);
      void markDocEditsSeenAction(workspaceId, project.id);
    }
  }

  async function toggleMcpAutoApprove() {
    if (!access.canEdit || savingAutoApprove) return;
    const next = !mcpAutoApprove;
    setSavingAutoApprove(true);
    setMcpAutoApprove(next);
    const res = await saveProjectOverviewProperty(workspaceId, project.id, "mcpAutoApproveIssues", next ? "1" : "0");
    setSavingAutoApprove(false);
    if (!res.ok) setMcpAutoApprove(!next);
    else router.refresh();
  }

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
        activityOpen={activityOpen}
        unseenActivity={unseenEdits}
        onToggleActivity={toggleActivity}
        onPickIcon={pickIcon}
        onTab={changeTab}
        onToggleFavorite={toggleFavorite}
        toolsSlot={setToolsSlot}
        metaMenu={
          access.canView ? (close: () => void) => (
            <MetaRowsItems
              close={close}
              onWriteUpdate={tab === "overview" && access.canEdit ? () => updateControls.current?.start() : undefined}
              hidden={metaRows.hidden}
              onToggle={metaRows.toggle}
              onComments={tab === "overview" ? () => { setActivityOpen(false); overviewControls.current?.openComments(); } : undefined}
              showSectionToggles={tab === "overview"}
              mcpAutoApprove={access.canEdit ? mcpAutoApprove : undefined}
              onToggleMcpAutoApprove={access.canEdit ? () => void toggleMcpAutoApprove() : undefined}
            />
          ) : undefined
        }
      />
      <div className="@container relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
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
                latest={overviewDetails.latest} canEdit={access.canEdit} canManage={access.manage} canComment={access.canComment}
                viewerId={currentUserId} aiReady={aiReady} controlsRef={updateControls}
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
              part="properties"
              progress={{ done: counts.done, total: counts.total }}
              currentUserId={currentUserId}
            />
          }
          resources={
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
              part="resources"
              progress={{ done: counts.done, total: counts.total }}
              currentUserId={currentUserId}
            />
          }
        />
      ) : tab === "board" ? (
        <ProjectBoard
          workspaceId={workspaceId}
          projectId={project.id}
          projectKey={project.key}
          projectName={project.name}
          initialView={boardView ?? { pinned: [], messages: [], repliesByParent: {} }}
          members={workspaceMembers}
          agents={sharedAgents}
          issues={issues}
          currentUserId={currentUserId}
          canComment={access.canComment}
          canManage={access.manage}
          paused={overviewDetails.properties.status === "paused"}
          onOpenTask={(issueId) => {
            changeTab("issues");
            router.replace(`/${workspaceId}/projects/${project.id}?tab=issues&issue=${issueId}`, { scroll: false });
          }}
        />
      ) : tab === "timeline" ? (
        <ProjectTimeline
          workspaceId={workspaceId}
          projectId={project.id}
          milestones={milestones}
          issues={issues}
          headSlot={toolsSlot}
        />
      ) : tab === "documents" ? (
        <ProjectDocuments
          workspaceId={workspaceId}
          projectId={project.id}
          projectName={project.name}
          pages={documents}
          files={resources.filter((resource) => resource.kind === "artifact")}
          canEdit={access.canEdit}
          owners={documentOwners}
          currentUserId={currentUserId}
          headSlot={toolsSlot}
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
            headSlot={toolsSlot}
            toolbarStart={status ? (
              <button type="button" data-project-task-heading onClick={() => setStatus(null)}
                className="flex h-7 items-center gap-1.5 rounded-[7px] bg-elevated px-2 text-small text-text transition-colors hover:bg-active">
                <StatusIcon status={status} size={12} />
                {t(STATUS_META[status].label)}
                <X size={11} className="text-faint" />
              </button>
            ) : undefined}
            toolbarEnd={
              <div className="flex min-w-0 items-center gap-1">
                <LayoutToggle />
                {searching || q ? (
                  <label data-task-search className={`${PROJECT_TOOLBAR_SEARCH} w-[190px]`}>
                    <Search size={13} className="shrink-0 text-faint" aria-hidden />
                    <DebouncedInput
                      autoFocus={!q}
                      value={q}
                      onCommit={setQ}
                      placeholder={t("Search tasks…")}
                      className="min-w-0 flex-1 bg-transparent text-small text-text placeholder:text-faint outline-none"
                    />
                    <button type="button" onClick={() => { setQ(""); setSearching(false); }} aria-label={t("Clear search")} className="shrink-0 text-faint hover:text-muted">
                      <X size={12} />
                    </button>
                  </label>
                ) : (
                  <button type="button" aria-label={t("Search tasks")} title={t("Search tasks")} onClick={() => setSearching(true)} className={ICON_BTN}><Search /></button>
                )}
              </div>
            }
            sourceLabels={[project.name, t("Tasks")]}
          />
      )}
      </div>
      {activityOpen && (
        <ProjectActivityDrawer
          workspaceId={workspaceId}
          projectId={project.id}
          viewerId={currentUserId}
          canViewOverview={access.canView}
          canEditOverview={access.canEdit}
          edits={edits}
          onSelectTab={(nextTab) => {
            changeTab(nextTab);
            setActivityOpen(false);
          }}
          onRevealEdit={(edit) => {
            if (tab !== "overview") changeTab("overview");
            setActivityOpen(false);
            requestAnimationFrame(() => overviewControls.current?.revealEdit(edit));
          }}
          onRestoredDoc={(nextDoc) => {
            overviewControls.current?.applyRestoredDoc(nextDoc);
            router.refresh();
          }}
          onClose={() => setActivityOpen(false)}
        />
      )}
      </div>
    </div>
  );
}
