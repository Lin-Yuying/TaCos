"use client";

import { useDetailSource } from "@/components/detail-navigation";
import { TaskBulkBar } from "@/components/task-bulk-bar";
import { BTN_PRIMARY, CHIP, SEGMENTED, PAGE_INSET, segment } from "@/lib/page-chrome";
import { DisplayOptions } from "@/components/display-menu";
import { BatchSelection } from "@/components/ui/batch-selection";
import dynamic from "next/dynamic";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { taskViewPageAction,taskViewCandidatesAction,taskViewExportAction,taskViewChoicesAction } from "@/app/task-query-actions";
import {
  resetTaskViewOverrideAction,
  saveTaskViewDefinitionAction,
} from "@/app/task-view-actions";
import type { TaskQuery,queryTaskView } from "@/lib/task-query";
import { usePathname, useSearchParams, useRouter } from "next/navigation";
import type { PageTab } from "@/components/ui/page-head";
import { CalendarRange, ChevronDown, Filter, List, Plus, SquareKanban, Table2, User, X } from "lucide-react";
import { StatusIcon } from "@/components/icons";
import type { Status } from "@/lib/issues";
import { Menu, MenuItem } from "@/components/menu";
import { useDetailVisibleWidth } from "@/components/ui/detail-layout";
import { IssueBoard } from "@/components/issue-board";
import { IssueTable } from "@/components/issue-table";
import { useUI, type IssueLayout as Layout, type TaskSelection } from "@/components/ui-context";
import { TaskGrid } from "@/components/task-grid";
import { TaskViewBar, filterLabels, isActiveFilter, type TaskToolbarMenu } from "@/components/task-view-bar";
import type { IssueWithLabels } from "@/lib/issues";
import { BOARD_STATUS_ORDER, STATUS_META, STATUS_ORDER } from "@/lib/constants";
import {
  EMPTY_VIEW,
  applyView,
  DEFAULT_DISPLAY,
  isManualOrder,
  type FieldValues,
  type TaskField,
  type TaskView,
  type TaskViewDisplay,
} from "@/lib/task-view";
import { groupTasks } from "@/lib/view-grouping";
import { useStoredJson } from "@/lib/use-stored-json";
import { interpolate, useT } from "@/components/i18n-context";
import { EmptyState } from "@/components/ui/empty-state";
import type { TaskViewDefinition, TaskViewSummary, ViewScope } from "@/lib/task-views";

const TaskResultCount = createContext<number | null>(null);

export function useTaskResultCount(fallback: number): number {
  return useContext(TaskResultCount) ?? fallback;
}

const TaskCalendar = dynamic(() => import("@/components/task-calendar"), {
  ssr: false,
  loading: () => (
    <div className="flex min-h-[320px] flex-1 items-center justify-center text-small text-faint" role="status">
      …
    </div>
  ),
});

const NO_FIELDS: TaskField[] = [];
const NO_VALUES: FieldValues = {};

const LAYOUTS: { key: Layout; label: string; icon: typeof List }[] = [
  { key: "list", label: "List", icon: List },
  { key: "board", label: "Board", icon: SquareKanban },
  { key: "table", label: "Table", icon: Table2 },
  { key: "calendar", label: "Calendar", icon: CalendarRange },
];

export function LayoutToggle() {
  const t = useT();
  const { layout, setLayout } = useUI();
  const visibleWidth = useDetailVisibleWidth();
  const current = LAYOUTS.find((item) => item.key === layout) ?? LAYOUTS[0];
  if (visibleWidth !== null && visibleWidth < 480) {
    const CurrentIcon = current.icon;
    return (
      <Menu
        width={180}
        align="right"
        className="min-w-0 shrink-0"
        triggerClassName={CHIP}
        trigger={
          <>
            <CurrentIcon size={14} aria-hidden />
            <span aria-hidden="true" className="hidden max-w-[96px] truncate @min-[460px]:inline">{t(current.label)}</span>
            <ChevronDown size={12} aria-hidden />
            <span className="sr-only">{t("Layout")}: {t(current.label)}</span>
          </>
        }
      >
        {(close) => (
          <>
            {LAYOUTS.map(({ key, label, icon: Icon }) => (
              <MenuItem
                key={key}
                active={layout === key}
                onSelect={() => {
                  setLayout(key);
                  close();
                }}
              >
                <Icon size={14} />
                {t(label)}
              </MenuItem>
            ))}
          </>
        )}
      </Menu>
    );
  }
  const activeIndex = Math.max(0, LAYOUTS.findIndex((item) => item.key === layout));
  return (
    <div role="group" aria-label={t("Layout")} className={`relative ${SEGMENTED}`}>
      <span
        aria-hidden="true"
        data-segmented-pill
        style={{ transform: `translateX(${activeIndex * 29}px)` }}
        className="pointer-events-none absolute left-0.5 top-0.5 h-[26px] w-7 rounded-md bg-bg shadow-[0_1px_2px_rgba(0,0,0,0.08)] transition-transform duration-180 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
      />
      {LAYOUTS.map(({ key, label, icon: Icon }) => (
        <button
          key={key}
          type="button"
          onClick={() => setLayout(key)}
          aria-pressed={layout === key}
          aria-label={t(label)}
          title={t(label)}
          className={`relative z-[1] inline-flex h-[26px] w-7 items-center justify-center rounded-md px-0 transition-[color,scale] duration-150 ease-out active:scale-[0.95] ${layout === key ? "text-text" : "text-faint hover:text-text"}`}
        >
          <Icon size={14} />
        </button>
      ))}
    </div>
  );
}

function Empty() {
  const t = useT();
  const { setComposerOpen } = useUI();
  return (
    <EmptyState
      icon={<List size={16} />}
      title={t("No tasks found")}
      hint={interpolate(t("Adjust your filters, or press {key} to create one."), {
        key: <kbd className="rounded border border-border px-1 font-mono text-caption">C</kbd>,
      })}
    >
      <button
        type="button"
        onClick={() => setComposerOpen(true)}
        className={BTN_PRIMARY}
      >
        <Plus size={13} /> {t("New task")}
      </button>
    </EmptyState>
  );
}

function todayString(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/** Display-menu values belong to the saved view when one is open, otherwise to this device. */
function definitionOf(
  view: TaskView,
  layout: Layout,
  display: TaskViewDisplay
): TaskViewDefinition {
  return { filters: view.filters, sort: view.sort, layout, display };
}

export function IssueLayout({
  issues,
  workspaceId,
  currentUserId,
  fields = NO_FIELDS,
  values = NO_VALUES,
  manageFields = false,
  serverQuery,initialPage,
  scope = "workspace",
  projectId = null,
  initialView = null,
  phoneToolsCollapsed = false,
  toolbarStart, toolbarEnd, newTaskInMenu = false, inlineViewTools = false, pageHead, headSlot, listVariant = "all", needsYou, asks, listNote,
  sourceLabels,
}: {
  issues: IssueWithLabels[];
  workspaceId: string;
  currentUserId: string;
  fields?: TaskField[];
  values?: FieldValues;
  manageFields?: boolean;
  serverQuery?:TaskQuery;initialPage?:Awaited<ReturnType<typeof queryTaskView>>;
  // A project page asks for project views as well as the workspace's.
  scope?: ViewScope;
  projectId?: string | null;
  // The view the server resolved from ?viewId= or the scope default.
  initialView?: TaskViewSummary | null;
  // The task list has a filter button in its phone header; other lists keep the bar open.
  phoneToolsCollapsed?: boolean;
  toolbarStart?: ReactNode;
  toolbarEnd?: ReactNode;
  /** The Tasks page: title, view tabs and actions in the kit page header (design-final p02). */
  pageHead?: { title: string; tabs: PageTab[] };
  headSlot?: HTMLElement | null;
  /** Tasks › Assigned and Unassigned draw their own rows (p05/01–02). */
  listVariant?: "all" | "mine" | "claim";
  /** Task ids waiting on the viewer, and the ones whose run asks for approval. */
  needsYou?: string[];
  asks?: string[];
  /** A line above the list (Tasks › Unassigned). */
  listNote?: string;
  newTaskInMenu?: boolean;
  inlineViewTools?: boolean;
  sourceLabels?: string[];
}) {
  const t = useT();
  const router = useRouter();
  const { layout, scope: userScope, pins, rememberLayoutDefault, setComposerOpen } = useUI();
  const pathname=usePathname(),params=useSearchParams();
  const viewScope=`${pathname}?view=${params.get("view")??"all"}&assignee=${params.get("assignee")??""}`;
  const [scratch, setScratch] = useStoredJson<TaskView>(`tacos.tasks.view.${userScope}.${viewScope}`, EMPTY_VIEW);
  const [collapsedStatuses, setCollapsedStatuses] = useStoredJson<string[]>(
    `tacos.tasks.collapsed-statuses.${userScope}.${viewScope}`, []
  );
  const [localDisplay, setLocalDisplay] = useStoredJson<TaskViewDisplay | null>(`tacos.tasks.display.${userScope}.${viewScope}`, null);
  const [active, setActive] = useState<TaskViewSummary | null>(initialView);
  const [savedViewDraft, setSavedViewDraft] = useState<TaskView | null>(null);
  const view = useMemo<TaskView>(() => active
    ? savedViewDraft ?? { filters: active.definition.filters, sort: active.definition.sort }
    : scratch, [active, savedViewDraft, scratch]);
  const display = localDisplay ?? active?.definition.display ?? DEFAULT_DISPLAY;
  // Displays stored before "Show closed tasks" existed list closed tasks.
  const showClosed = display.showClosed !== false;
  const needsYouSet = useMemo(() => needsYou ? new Set(needsYou) : undefined, [needsYou]);
  const asksSet = useMemo(() => asks ? new Set(asks) : undefined, [asks]);
  // A single-project list already states its project in the header. Hide the
  // redundant field without rewriting a saved workspace view definition.
  const hideProject = scope === "project";
  const visibleProperties = hideProject ? display.properties.filter((property) => property !== "project") : display.properties;
  const [toolbarMenu, setToolbarMenu] = useState<TaskToolbarMenu>(null);
  const [savingDisplay, setSavingDisplay] = useState(false);
  const [displayError, setDisplayError] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [remote,setRemote]=useState(initialPage),[pending,setPending]=useState(false),[failure,setFailure]=useState<string|null>(null);
  const [choices,setChoices]=useState<{projects:string[];members:{id:string;displayName:string}[]}>();
  const requestGeneration=useRef(0);

  const setView = useCallback(
    (next: TaskView) => {
      if (active) setSavedViewDraft(next);
      else setScratch(next);
    },
    [active, setScratch]
  );

  // A saved view supplies the first default, never overwriting the last layout used.
  const defaultLayout = initialView?.definition.layout;
  useEffect(() => {
    if (defaultLayout) rememberLayoutDefault(defaultLayout);
  }, [defaultLayout, rememberLayoutDefault]);

  const effectiveView = useMemo<TaskView>(
    () => ({ ...view, display }),
    [view, display]
  );
  const queryKey=JSON.stringify(serverQuery),viewKey=JSON.stringify(effectiveView);
  useEffect(()=>{if(!serverQuery)return;let live=true;const generation=++requestGeneration.current;void taskViewPageAction(workspaceId,serverQuery,effectiveView,0).then(result=>{if(!live||generation!==requestGeneration.current)return;if(result.ok){setRemote(result.data);setFailure(null);}else setFailure(result.error);}).catch(error=>{if(live&&generation===requestGeneration.current){setFailure(error instanceof Error?error.message:"Could not load tasks. Retry.");}});return()=>{live=false;requestGeneration.current++;};},[workspaceId,queryKey,viewKey,initialPage,pins]);
  useEffect(()=>{void taskViewChoicesAction(workspaceId).then(result=>{if(result.ok)setChoices(result.data);}).catch(()=>{});},[workspaceId]);
  async function changePage(page:number,reset=false){if(!serverQuery||!remote)return;const generation=++requestGeneration.current;setPending(true);try{const result=await taskViewPageAction(workspaceId,serverQuery,effectiveView,page,reset?undefined:remote.revision);if(generation!==requestGeneration.current)return;if(result.ok){setRemote(result.data);setFailure(null);}else setFailure(result.error);}catch(error){if(generation===requestGeneration.current)setFailure(error instanceof Error?error.message:"Could not load tasks. Retry.");}finally{if(generation===requestGeneration.current)setPending(false);}}
  async function exportView(){if(!serverQuery)return;setPending(true);try{const result=await taskViewExportAction(workspaceId,serverQuery,effectiveView);if(!result.ok){setFailure(result.error);return;}const url=URL.createObjectURL(new Blob([JSON.stringify(result.data,null,2)],{type:"application/json"})),link=document.createElement("a");link.href=url;link.download="tasks.json";link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(error){setFailure(error instanceof Error?error.message:"Could not export tasks. Retry.");}finally{setPending(false);}}
  const pageIssues=serverQuery?(remote?.items??issues):issues;
  const pageValues=serverQuery?(remote?.values??values):values;
  // Ids that left the current view are not selectable any more; no effect needed.
  const shownIds = useMemo(() => new Set(pageIssues.map((issue) => issue.id)), [pageIssues]);
  const selectedShown = useMemo(
    () => selected.filter((id) => shownIds.has(id)),
    [selected, shownIds]
  );
  const [columnsSlot, setColumnsSlot] = useState<HTMLElement | null>(null);
  const selection = useMemo<TaskSelection>(
    () => ({
      mode: selecting,
      selected: new Set(selectedShown),
      toggle: (id: string) =>
        setSelected((current) =>
          current.includes(id) ? current.filter((value) => value !== id) : [...current, id]
        ),
    }),
    [selecting, selectedShown]
  );
  const shown = useMemo(() => {const rank=new Map(pins.filter(p=>p.kind==="task").map((p,index)=>[p.id,index]));return (serverQuery?[...pageIssues]:applyView(issues,effectiveView,fields,values)).filter(issue=>showClosed||(issue.status!=="done"&&issue.status!=="canceled")).sort((a,b)=>(rank.get(a.id)??Infinity)-(rank.get(b.id)??Infinity));}, [issues,effectiveView,fields,values,pins,serverQuery,pageIssues,showClosed]);
  const pinnedIds=new Set(pins.filter(pin=>pin.kind==="task").map(pin=>pin.id));

  const grouping = display.grouping;
  const groups = useMemo(() => {
    if (layout !== "list" && layout !== "board") return [];
    const members = choices?.members ??
      [...new Map(pageIssues.flatMap((issue) => issue.assignees).map((person) => [person.id, person])).values()];
    const projectNames = choices?.projects ?? [...new Set(pageIssues.map((issue) => issue.projectName))];
    return groupTasks(
      shown,
      grouping,
      {
        members,
        projects: projectNames,
        today: todayString(),
        statusOrder: layout === "board" ? BOARD_STATUS_ORDER : STATUS_ORDER,
      },
      // A status board has always shown its four columns; the toggle governs the rest.
      { includeEmpty: display.showEmptyGroups || (layout === "board" && grouping === "status") }
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, grouping, shown, choices, display.showEmptyGroups]);

  const sourceView = params.get("view") ?? "all";
  const sourceAssignee = params.get("assignee");
  const sourceTitle = sourceAssignee === "me"
    ? t("My Tasks")
    : sourceAssignee === "none"
      ? t("Unassigned")
      : sourceAssignee
        ? choices?.members.find((member) => member.id === sourceAssignee)?.displayName ?? t("Tasks")
        : sourceView === "active"
          ? t("Active")
          : sourceView === "open"
            ? t("Open Tasks")
            : sourceView === "agent"
              ? t("Agent tasks")
              : sourceView === "delegated"
                ? t("Delegated tasks")
                : sourceView in STATUS_META
                  ? t(STATUS_META[sourceView as keyof typeof STATUS_META].label)
                  : t("Tasks");
  const breadcrumb = sourceLabels ?? (params.get("viewId") && active ? [active.name] : [sourceTitle]);

  const visibleListTasks = layout === "list" ? [
    ...shown.filter((issue) => pinnedIds.has(issue.id)),
    ...groups.filter((group) => !collapsedStatuses.includes(group.key)).flatMap((group) => group.tasks.filter((issue) => !pinnedIds.has(issue.id))),
  ] : shown;
  useDetailSource("task", visibleListTasks.map((issue) => issue.id), breadcrumb);

  function changeDisplay(next: TaskViewDisplay) {
    setLocalDisplay(next);
    setDisplayError(null);
  }

  const currentDefinition = definitionOf(view, layout, display);

  async function saveDisplay() {
    if (!active || savingDisplay) return;
    setSavingDisplay(true);
    setDisplayError(null);
    try {
      const result = await saveTaskViewDefinitionAction(workspaceId, active.id, currentDefinition);
      if (result.ok) {
        setActive(result.data);
        setSavedViewDraft(null);
        setLocalDisplay(result.data.definition.display);
      } else setDisplayError(result.error);
    } catch {
      setDisplayError(t("Could not save. Retry."));
    } finally {
      setSavingDisplay(false);
    }
  }

  async function resetDisplay() {
    if (!active || savingDisplay) return;
    setSavingDisplay(true);
    setDisplayError(null);
    try {
      const result = await resetTaskViewOverrideAction(workspaceId, active.id);
      if (result.ok) {
        setActive(result.data);
        setSavedViewDraft(null);
        setLocalDisplay(null);
      } else setDisplayError(result.error);
    } catch {
      setDisplayError(t("Could not save. Retry."));
    } finally {
      setSavingDisplay(false);
    }
  }

  // Shift V opens display options, the same shortcut Linear uses.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key.toLowerCase() !== "v") return;
      const target = event.target as HTMLElement | null;
      if (target && (target.closest("input,textarea,select,[contenteditable=true]"))) return;
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      setToolbarMenu((current) => current === "display" ? null : "display");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!serverQuery && issues.length === 0 && !toolbarStart) return <Empty />;
  return (
    <>
      {selecting ? (
        <TaskBulkBar
          workspaceId={workspaceId}
          selected={selectedShown}
          clear={() => {
            setSelected([]);
            setSelecting(false);
          }}
          onResults={(results) =>
            setSelected(results.filter((row) => !row.ok).map((row) => row.id))
          }
        />
      ) : null}
      <TaskViewBar
        phoneCollapsed={phoneToolsCollapsed}
        headerStart={toolbarStart ? <TaskResultCount.Provider value={serverQuery
          ? remote?.total ?? initialPage?.total ?? shown.length
          : shown.length}>{toolbarStart}</TaskResultCount.Provider> : undefined}
        projectInset={scope === "project"}
        headerEnd={toolbarEnd}
        inlineViewTools={inlineViewTools}
        pageHead={pageHead}
        headSlot={headSlot}
        onNewTask={newTaskInMenu ? () => setComposerOpen(true, null, projectId ? { projectId } : null) : undefined}
        workspaceId={workspaceId}
        view={view}
        onChange={setView}
        fields={fields}
        choices={choices}
        issues={pageIssues}
        manageFields={manageFields}
        onFieldsChanged={() => router.refresh()}
        menu={toolbarMenu}
        onMenuChange={setToolbarMenu}
        displayOptions={<DisplayOptions
          display={display}
          hideProject={hideProject}
          onChange={changeDisplay}
          activeView={active}
          onSaveForEveryone={saveDisplay}
          onSavePersonal={saveDisplay}
          onResetPersonal={active ? resetDisplay : async () => setLocalDisplay(null)}
          saving={savingDisplay}
          error={displayError}
        />}
        leading={layout === "table" ? <span ref={setColumnsSlot} className="contents" /> : undefined}
        trailing={<>
          {!serverQuery && shown.length !== issues.length && <span className="text-small tabular-nums text-faint">{`${shown.length} / ${issues.length}`}</span>}
          {selecting && <BatchSelection key={queryKey+viewKey} workspaceId={workspaceId} kind="task" items={shown} loadItems={serverQuery?()=>taskViewCandidatesAction(workspaceId,serverQuery,effectiveView):undefined}/>}
        </>}
        onExport={serverQuery ? () => void exportView() : undefined}
        exportDisabled={pending}
        selecting={selecting}
        onToggleSelection={() => {
          setSelecting((mode) => !mode);
          setSelected([]);
        }}
      />
      {view.filters.some(isActiveFilter) && (
        // design-final p19/02: the filters in force, one chip each, under the view bar.
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-5 pt-1.5" data-filter-chips>
          {view.filters.map((filter, index) => isActiveFilter(filter) && (
            <span key={index} className="inline-flex h-[26px] items-center gap-1.5 rounded-md border border-border bg-bg pl-2 pr-1 text-small text-text">
              <span className="flex shrink-0 text-muted" aria-hidden>
                {filter.key === "status" && filter.value ? <StatusIcon status={filter.value as Status} size={12} /> : filter.key === "assignee" ? <User size={12} /> : <Filter size={12} />}
              </span>
              {filterLabels({ ...view, filters: [filter] }, fields, pageIssues, t, choices)[0]}
              <button type="button" aria-label={t("Remove filter")} onClick={() => setView({ ...view, filters: view.filters.filter((_, at) => at !== index) })}
                className="grid size-[18px] place-items-center rounded text-faint transition-colors hover:bg-active hover:text-text"><X size={12} /></button>
            </span>
          ))}
          <button type="button" onClick={() => setView({ ...view, filters: [] })} className="px-2 text-small text-muted transition-colors hover:text-text">{t("Clear")}</button>
        </div>
      )}
      {layout === "calendar" ? (
        <TaskCalendar workspaceId={workspaceId} issues={shown} />
      ) : layout === "board" && grouping === "status" && !view.filters.some(isActiveFilter) ? (
        <IssueBoard issues={shown} workspaceId={workspaceId} currentUserId={currentUserId} manualOrder={isManualOrder(effectiveView)} groups={groups} grouping={grouping} properties={visibleProperties} selection={selection} />
      ) : shown.length === 0 ? (
        <EmptyState
          className="flex-none pt-[150px]"
          title={t("No tasks match this filter")}
          hint={<span className="text-body">{t("No tasks have been created for this filter yet.")}</span>}
        >
          {view.filters.length > 0 && (
            <button type="button" onClick={() => setView({ ...view, filters: [] })} className="mt-2 rounded-md px-2 py-1 text-small text-muted transition-colors hover:bg-active hover:text-text">
              {t("Clear filters")}
            </button>
          )}
        </EmptyState>
      ) : layout === "board" ? (
        <IssueBoard issues={shown} workspaceId={workspaceId} currentUserId={currentUserId} manualOrder={isManualOrder(effectiveView)} groups={groups} grouping={grouping} properties={visibleProperties} selection={selection} />
      ) : layout === "table" ? (
        <TaskGrid currentUserId={currentUserId}
          workspaceId={workspaceId}
          issues={shown}
          fields={fields}
          values={pageValues}
          view={view}
          onViewChange={setView}
          properties={visibleProperties}
          selection={selection}
          columnsSlot={columnsSlot}
        />
      ) : (
        <>{headSlot !== undefined && <div aria-hidden className="h-2 shrink-0" />}{listNote && <p data-task-list-note className="mx-5 mt-3 mb-1 text-small text-faint">{t(listNote)}</p>}
        <IssueTable issues={shown} groups={groups} properties={visibleProperties} selection={selection}
          variant={listVariant} needsYou={needsYouSet} asks={asksSet} workspaceId={workspaceId}
          collapsedStatuses={collapsedStatuses}
          onToggleStatus={(key) => setCollapsedStatuses((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key])}
        /></>
      )}
      {serverQuery && (pending || failure || (remote?.total ?? 0) > 100 || (remote?.page ?? 0) > 0) && (
        <div className={`flex min-h-10 shrink-0 flex-wrap items-center gap-2 border-t border-border py-1 text-small text-muted ${PAGE_INSET}`}>
          {((remote?.total ?? 0) > 100 || (remote?.page ?? 0) > 0) && <>
            <span className="tabular-nums text-faint">{`${(remote?.page ?? 0) * 100 + (shown.length ? 1 : 0)}–${(remote?.page ?? 0) * 100 + shown.length} / ${remote?.total ?? 0}`}</span>
            <button type="button" className="rounded-md px-2 py-1 hover:bg-elevated hover:text-text disabled:opacity-50" disabled={pending || !remote?.page} onClick={() => void changePage((remote?.page ?? 0) - 1)}>{t("Previous page")}</button>
            <button type="button" className="rounded-md px-2 py-1 hover:bg-elevated hover:text-text disabled:opacity-50" disabled={pending || !remote || (remote.page + 1) * 100 >= remote.total} onClick={() => void changePage((remote?.page ?? 0) + 1)}>{t("Next page")}</button>
          </>}
          {pending && <span>{t("Loading…")}</span>}
          {failure && <span role="alert" className="text-danger">{t(failure)} <button type="button" className="underline" onClick={() => void changePage(0, true)}>{t("Refresh")}</button></span>}
        </div>
      )}
    </>
  );
}
