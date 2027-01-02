"use client";
import { VirtualStack, type VirtualStackHandle } from "@/components/ui/virtual-stack";

import { EntityRow } from "@/components/ui/entity-row";
import { useDetailVisibleWidth } from "@/components/ui/detail-layout";

import Link from "next/link";
import { Bot, CircleAlert, ChevronRight } from "lucide-react";
import { useParams } from "next/navigation";
import { useScrollMemory } from "@/lib/ui/scroll-memory";
import { usePathname } from "next/navigation";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useUI, isTyping, type TaskSelection } from "@/components/ui-context";
import { AddIssueButton } from "@/components/add-issue-button";
import { LabelPill, PriorityIcon, ProjectIcon, StatusIcon, STATUS_META } from "@/components/icons";
import { AgentFace } from "@/components/team-view";
import { taskRunLine } from "@/lib/task-run-line";
import { claimIssueAction } from "@/app/actions";
import { StatusSheet } from "@/components/status-sheet";
import { PRIMARY_BTN } from "@/components/ui/page-head";
import { STATUS_ORDER, PRIORITY_NAMES } from "@/lib/constants";
import { builtinAvatarId, builtinAvatarSrc } from "@/lib/avatars";
import type { Assignee, IssueWithLabels } from "@/lib/issues";
import { issueRef, listTime } from "@/lib/format";
import { useLocale, useT } from "@/components/i18n-context";
import type { TaskGroup } from "@/lib/view-grouping";
import { VIEW_PROPERTIES, type ViewProperty } from "@/lib/task-view";

const ALL_PROPERTIES: ViewProperty[] = [...VIEW_PROPERTIES];
type Column = "select" | "status" | "id" | "title" | "run" | "labels" | "due" | "estimate" | "priority" | "project" | "assignee" | "dates" | "actions";
const GHOST_BTN = "inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-small text-muted transition-colors hover:bg-elevated hover:text-text [&>svg]:size-3.5";

/** One face for the task's assignee column: an agent, a person, or a stack. */
export function TaskAssigneeFace({ issue, hrefFor }: { issue: IssueWithLabels; hrefFor: (userId: string) => string | undefined }) {
  if (issue.assignees.length === 1 && issue.assignees[0].kind === "agent" && !issue.assignees[0].personalOf) {
    return <span title={issue.assignees[0].displayName}><AgentFace size={20} /></span>;
  }
  if (issue.assignees.length === 1) {
    const person = issue.assignees[0];
    return <AssigneeAvatar displayName={person.displayName} avatar={person.avatar} size={20} href={person.kind === "agent" ? undefined : hrefFor(person.id)} />;
  }
  return <AssigneeStack assignees={issue.assignees} size={18} max={2} hrefFor={hrefFor} />;
}

function initials(displayName: string) {
  const words = displayName
    .replace(/[^A-Za-z\s]/g, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length > 0) return words.map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  return displayName.trim().slice(0, 2).toUpperCase();
}

export function AssigneeAvatar({
  displayName,
  avatar,
  size = 18,
  href,
}: {
  displayName: string;
  avatar?: string | null;
  size?: number;
  href?: string;
}) {
  const builtin = builtinAvatarId(avatar);
  let face;
  if (builtin) {
    face = (
      <span
        className="flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#f4f0e8] ring-1 ring-black/[0.06]"
        style={{ width: size, height: size }}
        title={displayName}
      >
        <img
          src={builtinAvatarSrc(builtin)}
          alt=""
          draggable={false}
          className="h-full w-full object-cover"
        />
      </span>
    );
  } else if (avatar) {
    face = (
      <img
        src={avatar}
        alt=""
        title={displayName}
        className="shrink-0 rounded-full object-cover"
        style={{ width: size, height: size }}
      />
    );
  } else {
    face = (
      <span
        className="flex shrink-0 items-center justify-center rounded-full bg-elevated font-medium leading-none text-muted"
        style={{ width: size, height: size, fontSize: size >= 36 ? 14 : size >= 28 ? 12 : 11 }}
        title={displayName}
      >
        {initials(displayName)}
      </span>
    );
  }
  if (!href) return face;
  return (
    <Link
      href={href}
      title={displayName}
      onClick={(event) => event.stopPropagation()}
      className="shrink-0 rounded-lg transition-opacity hover:opacity-80"
    >
      {face}
    </Link>
  );
}

// Same destination as clicking a name under "Your team" in the sidebar.
export function useAssigneeHref() {
  const params = useParams<{ workspaceId?: string }>();
  const workspaceId = params?.workspaceId;
  return (userId: string) =>
    workspaceId ? `/${workspaceId}/people/${userId}` : undefined;
}

// Overlapping avatars for issues with more than one assignee.
export function AssigneeStack({
  assignees,
  size = 18,
  max = 3,
  hrefFor,
}: {
  assignees: Pick<Assignee, "id" | "displayName" | "avatar">[];
  size?: number;
  max?: number;
  hrefFor?: (userId: string) => string | undefined;
}) {
  if (assignees.length === 0) return null;
  const shown = assignees.slice(0, max);
  const hidden = assignees.length - shown.length;
  return (
    <span
      className="flex shrink-0 items-center"
      title={assignees.map((assignee) => assignee.displayName).join(", ")}
    >
      {shown.map((assignee, index) => (
        <span
          key={assignee.id}
          className="rounded-full ring-2 ring-bg"
          style={{
            position: "relative",
            marginLeft: index === 0 ? 0 : -Math.round(size * 0.32),
            zIndex: shown.length - index,
          }}
        >
          <AssigneeAvatar
            displayName={assignee.displayName}
            avatar={assignee.avatar}
            size={size}
            href={hrefFor?.(assignee.id)}
          />
        </span>
      ))}
      {hidden > 0 && <span className="ml-1 text-caption tabular-nums text-faint">+{hidden}</span>}
    </span>
  );
}

function SelectionBox({
  title,
  checked,
  onToggle,
}: {
  title: string;
  checked: boolean;
  onToggle: () => void;
}) {
  const t = useT();
  return (
    <input
      type="checkbox"
      aria-label={t("Select task {title}", { title })}
      checked={checked}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className="h-3.5 w-3.5 shrink-0 accent-accent"
    />
  );
}

export function IssueTable({
  issues,
  groups: grouped,
  properties = ALL_PROPERTIES,
  selection,
  collapsedStatuses,
  onToggleStatus,
  variant = "all",
  needsYou,
  asks,
  workspaceId,
}: {
  /** "mine": Tasks › Assigned (project instead of assignee, wider run column); "claim": Tasks ›
   * Unassigned (Assign and Claim on the row). */
  variant?: "all" | "mine" | "claim";
  /** Tasks waiting on the viewer: listed first under "Needs you". */
  needsYou?: Set<string>;
  /** Tasks whose run waits for the viewer's approval. */
  asks?: Set<string>;
  workspaceId?: string;
  issues: IssueWithLabels[];
  // A pre-computed grouping from the display menu. Falls back to status for the
  // pages that do not offer display options.
  groups?: TaskGroup<IssueWithLabels>[];
  properties?: ViewProperty[];
  selection?: TaskSelection;
  collapsedStatuses: string[];
  onToggleStatus: (key: string) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const { openIssue, openIssueId, setFocused, pins } = useUI();
  const assigneeHref = useAssigneeHref();
  const visibleWidth = useDetailVisibleWidth();
  const scroller = useRef<HTMLDivElement>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const sync = () => setMeasuredWidth(Math.floor(node.clientWidth));
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const pinnedIds=useMemo(()=>new Set(pins.filter(pin=>pin.kind==="task").map(pin=>pin.id)),[pins]);
  const show = (property: ViewProperty) => properties.includes(property);
  // design-final p02/01, p05/01–02: one grid per list. Optional columns follow the Display menu;
  // a narrow page (a phone viewport or an open task panel) drops the wide ones first.
  const width = visibleWidth ?? measuredWidth ?? 1200;
  const twoLine = width > 0 && width < 500 && variant !== "claim";
  const columns = useMemo(() => {
    const out: Column[] = [];
    if (selection?.mode) out.push("select");
    if (show("status")) out.push("status");
    if (show("id") && !twoLine) out.push("id");
    out.push("title");
    // A phone-wide list (p21/05) is the status and a two-line title: the name, then metadata.
    if (twoLine) return out;
    if (variant === "claim") {
      out.push("priority", "project", "dates", "actions");
      return out;
    }
    if (show("run") && width >= 560) out.push("run");
    if (show("labels") && width >= 960) out.push("labels");
    if (show("dueDate") && width >= 820) out.push("due");
    if (show("estimate") && width >= 900) out.push("estimate");
    if (show("priority")) out.push("priority");
    if ((variant === "mine" || show("project")) && width >= 740) out.push("project");
    if (show("assignee") && variant !== "mine") out.push("assignee");
    if (show("dates")) out.push("dates");
    return out;
  }, [selection?.mode, properties, width, twoLine, variant]); // eslint-disable-line react-hooks/exhaustive-deps
  const [sheetFor, setSheetFor] = useState<IssueWithLabels | null>(null);
  const COLUMN_WIDTH: Record<Column, string> = {
    select: "16px", status: "16px", id: "72px", title: "minmax(0,1fr)", run: variant === "mine" ? "150px" : "112px",
    labels: "120px", due: "78px", estimate: "32px", priority: "16px", project: variant === "claim" ? "120px" : "104px",
    assignee: "20px", dates: variant === "claim" ? "72px" : "64px", actions: "176px",
  };
  const groups = useMemo(() => {
    // Tasks › Unassigned is one flat list (p05/02).
    if (variant === "claim") return [{ key: "flat", label: "", property: "status" as const, value: null, tasks: issues }];
    const source =
      grouped ??
      STATUS_ORDER.map((status) => ({
        key: `status:${status}`,
        label: STATUS_META[status].label,
        property: "status" as const,
        value: status,
        tasks: issues.filter((issue) => issue.status === status),
      }));
    const explicit = grouped !== undefined;
    return [
      ...(pinnedIds.size > 0
        ? [
            {
              key: "pinned",
              label: "Pinned",
              property: "status" as const,
              value: null,
              tasks: issues.filter((issue) => pinnedIds.has(issue.id)),
            },
          ]
        : []),
      ...(needsYou && issues.some((issue) => needsYou.has(issue.id) && !pinnedIds.has(issue.id))
        ? [{ key: "needs-you", label: "Needs you", property: "status" as const, value: null,
            tasks: issues.filter((issue) => needsYou.has(issue.id) && !pinnedIds.has(issue.id)) }]
        : []),
      ...source
        .map((group) => ({
          ...group,
          tasks: group.tasks.filter((issue) => !pinnedIds.has(issue.id) && !needsYou?.has(issue.id)),
        }))
        // A group emptied only because its tasks moved up to Pinned or Needs you is not drawn.
        .filter((group) => group.tasks.length > 0 || group.key === "pinned" || (explicit && !source.find((g) => g.key === group.key)?.tasks.length)),
    ];
  }, [grouped, issues, pinnedIds, needsYou, variant]);

  const entries = useMemo(() => groups.flatMap((group) => [
    ...(group.key === "flat" ? [] : [{ header: group }]),
    ...(collapsedStatuses.includes(group.key) ? [] : group.tasks.map((issue, index) => ({
      issue, indent: group.property === "status" && group.value !== null,
      gapAfter: index < group.tasks.length - 1,
    }))),
  ] as ({ header: TaskGroup<IssueWithLabels> } | { issue: IssueWithLabels; indent: boolean; gapAfter: boolean })[]), [groups, collapsedStatuses]);
  const entryIndex=useMemo(()=>new Map(entries.flatMap((entry,index)=>"issue" in entry?[[entry.issue.id,index] as const]:[])),[entries]);
  const windowHandle=useRef<VirtualStackHandle>(null),keyboardFocus=useRef(false);
  const visibleIssues = useMemo(() => entries.flatMap((entry) => "issue" in entry ? [entry.issue] : []), [entries]);
  const indexes=useMemo(()=>new Map(visibleIssues.map((issue,index)=>[issue.id,index])),[visibleIssues]);
  const [focusId, setFocusId] = useState<string | null>(null);
  const foundIndex = indexes.get(focusId??"")??-1;
  const focusIndex = foundIndex < 0 ? null : foundIndex;
  const setFocusIndex = (next: number | null | ((previous:number|null)=>number)) => setFocusId((current)=>{
    const found = indexes.get(current??"")??-1;
    const index = typeof next === "function" ? next(found < 0 ? null : found) : next;
    return index === null ? null : visibleIssues[index]?.id ?? null;
  });
  const path=usePathname();useScrollMemory(scroller,`task-list.${path}`);
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);

  // Publishing focus changes rerenders the workspace; that can rebuild the list
  // even when the focused task hasn't changed. Only publish actual field changes.
  const focusIssue = focusIndex == null ? undefined : visibleIssues[focusIndex];
  const focusedId = focusIssue?.id;
  const focusedIdentifier = focusIssue?.identifier;
  const focusedRef = focusIssue && issueRef(focusIssue);
  const focusedTitle = focusIssue?.title;
  const focusedStatus = focusIssue?.status;
  useEffect(() => {
    setFocused(focusedId !== undefined && focusedIdentifier !== undefined
      && focusedRef !== undefined && focusedTitle !== undefined && focusedStatus !== undefined
      ? { id: focusedId, identifier: focusedIdentifier, ref: focusedRef, title: focusedTitle, status: focusedStatus }
      : null);
  }, [focusedId, focusedIdentifier, focusedRef, focusedTitle, focusedStatus, setFocused]);


  useEffect(() => {
    // Hover can highlight a row but must not scroll the list underneath the pointer,
    // especially when a group has just expanded or collapsed.
    if (!keyboardFocus.current) return;
    const index = focusId ? entryIndex.get(focusId) : undefined;
    if (index !== undefined) windowHandle.current?.scrollToIndex(index);
    const frame = requestAnimationFrame(() => {
      rowRefs.current[focusIndex ?? -1]?.focus({ preventScroll: true });
      keyboardFocus.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [focusIndex, focusId, entryIndex]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      const onRow = Boolean(activeEl?.closest("[data-task-row]"));
      const onBody = !activeEl || activeEl === document.body || activeEl === document.documentElement;
      if (e.defaultPrevented || (!onRow && !onBody) || !!(e.target as HTMLElement|null)?.closest("button,a,input,textarea,select") || document.querySelector('[role="dialog"], [role="menu"][data-state="open"]') || isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowDown" || e.key === "j") {
        e.preventDefault();
        const next = Math.min((focusIndex ?? -1) + 1, visibleIssues.length - 1);
        if (next < 0 || next === focusIndex) return;
        keyboardFocus.current = true;
        setFocusIndex(next);
      } else if (e.key === "ArrowUp" || e.key === "k") {
        e.preventDefault();
        const next = Math.max((focusIndex ?? 1) - 1, 0);
        if (!visibleIssues.length || next === focusIndex) return;
        keyboardFocus.current = true;
        setFocusIndex(next);
      } else if (e.key === "Enter" && onRow) {
        const issue = focusIndex != null ? visibleIssues[focusIndex] : undefined;
        if (issue) {
          e.preventDefault();
          openIssue(issue.id, undefined, { preferDocked: true });
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visibleIssues, focusIndex, openIssue]);



  return (
    <>
    {sheetFor && workspaceId && <StatusSheet workspaceId={workspaceId} task={{ id: sheetFor.id, ref: issueRef(sheetFor), status: sheetFor.status }} onClose={() => setSheetFor(null)} />}
    <VirtualStack scrollRef={scroller} handle={windowHandle} renderAllBelow={80} className="@container min-h-0 flex-1 overflow-x-hidden overflow-y-auto" style={{ maxWidth: visibleWidth ? Math.max(320, visibleWidth) : undefined }} items={entries} keepIndex={focusId?entryIndex.get(focusId):undefined} estimate={40} keyFor={entry=>"header" in entry?`group:${entry.header.key}`:entry.issue.id} render={entry=>{
      if ("header" in entry) {
        const group = entry.header;
        const status = group.property === "status" && group.value && group.key !== "pinned" ? group.value as keyof typeof STATUS_META : null;
        const expanded = !collapsedStatuses.includes(group.key);
        return (
          <div data-task-list-group={group.key} data-task-group-status={status ?? undefined}
            className="group/gh relative mt-5 mb-0.5 flex h-7 max-w-[1160px] items-center gap-2 px-5 first:mt-2">
            <button type="button" aria-expanded={expanded} onClick={() => onToggleStatus(group.key)}
              className={`flex h-full items-center gap-2 rounded-md text-small font-medium text-muted after:absolute after:inset-0 after:cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${expanded ? "" : "-ml-1.5"}`}>
              {!expanded && <ChevronRight size={14} className="text-faint" aria-hidden />}
              {group.key === "needs-you" ? <CircleAlert size={14} className="text-muted" aria-hidden /> : status ? <StatusIcon status={status} size={14} /> : null}
              {t(group.label)}
              {group.tasks.length > 0 && <span className="font-normal tabular-nums text-faint">{group.tasks.length}</span>}
            </button>
            {status && <span className="relative z-[1] opacity-0 transition-opacity group-hover/gh:opacity-100 focus-within:opacity-100"><AddIssueButton status={status} /></span>}
          </div>
        );
      }
      const issue=entry.issue;
            const identifier = issueRef(issue);
            const index = indexes.get(issue.id) ?? -1;
            const focused = focusIndex === index;
            const opened = openIssueId === issue.id;
            const checked = selection?.selected.has(issue.id) ?? false;
            const run = taskRunLine(issue, asks?.has(issue.id));
            const closed = issue.status === "done" || issue.status === "canceled";
            const cellFor = (renameField: ReactNode): Record<string, ReactNode> => ({
              select: <SelectionBox title={issue.title} checked={checked} onToggle={() => selection?.toggle(issue.id)} />,
              status: twoLine && workspaceId
                ? <button type="button" aria-label={t("Change status of {ref}", { ref: identifier })} onClick={(event) => { event.stopPropagation(); setSheetFor(issue); }} className="-m-2 flex p-2"><StatusIcon status={issue.status} size={14} /></button>
                : <StatusIcon status={issue.status} size={14} />,
              id: <span data-task-column="identifier" translate="no" title={identifier === issue.identifier ? identifier : `${identifier} · ${issue.identifier}`} className="truncate font-mono text-meta tabular-nums text-faint">{identifier}</span>,
              title: <span data-task-column="title" className="relative min-w-0">
                <span title={renameField ? undefined : issue.title} aria-hidden={renameField ? true : undefined} className={`block truncate ${closed ? "text-muted" : ""} ${renameField ? "invisible" : ""}`}>{issue.title}</span>
                {twoLine && (
                  <span className="mt-0.5 flex items-center gap-2 text-meta tabular-nums text-faint">
                    <span translate="no" className="truncate font-mono">{identifier}</span>
                    {show("priority") && issue.priority ? <PriorityIcon priority={issue.priority} size={12} /> : null}
                    {show("dates") && <span className="ml-auto shrink-0" suppressHydrationWarning>{listTime(issue.updatedAt, locale)}</span>}
                  </span>
                )}
                {renameField}
              </span>,
              run: run ? <span data-task-column="run" className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-small text-muted"><AgentFace size={18} /><span className="truncate">{t(run)}</span></span> : <span />,
              labels: <span data-task-column="labels" className="flex min-w-0 items-center gap-1 overflow-hidden">
                {issue.labels.slice(0, 2).map((label) => <LabelPill key={label.id} name={label.name} color={label.color} small maxWidth={72} />)}
                {issue.labels.length > 2 && <span className="text-caption tabular-nums text-faint">+{issue.labels.length - 2}</span>}
              </span>,
              due: <span data-task-column="due" className="truncate text-meta tabular-nums text-muted">{issue.dueDate ?? ""}</span>,
              estimate: <span data-task-column="estimate" className="text-right text-meta tabular-nums text-muted">{issue.estimate ?? ""}</span>,
              priority: <span data-task-column="priority" title={issue.priority ? t(PRIORITY_NAMES[issue.priority]) : undefined} className="flex items-center justify-center">{issue.priority ? <PriorityIcon priority={issue.priority} size={14} /> : null}</span>,
              project: <span data-task-column="project" title={issue.projectName} className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-small text-muted"><ProjectIcon color={issue.projectColor} icon={issue.projectIcon} size={13} /><span className="truncate">{issue.projectName}</span></span>,
              assignee: <span data-task-column="assignee" className="flex items-center justify-center"><TaskAssigneeFace issue={issue} hrefFor={assigneeHref} /></span>,
              dates: <span data-task-column="updated" suppressHydrationWarning className="whitespace-nowrap text-right text-meta tabular-nums text-faint">{listTime(issue.updatedAt, locale)}</span>,
              actions: <span data-task-column="claim" className={`mr-6 flex items-center justify-end gap-1.5 ${focused ? "" : "invisible"}`}>
                <button type="button" onClick={(event) => { event.stopPropagation(); openIssue(issue.id, undefined, { preferDocked: true }); }} className={GHOST_BTN}><Bot />{t("Assign")}</button>
                <button type="button" onClick={(event) => { event.stopPropagation(); void claimIssueAction(workspaceId ?? "", issue.id); }} className={PRIMARY_BTN}>{t("Claim")}</button>
              </span>,
            });
            return (
              <div key={issue.id} className={`max-w-[1160px] ${entry.gapAfter ? "pb-[2px]" : ""}`}>
              <EntityRow kind="task" id={issue.id} title={issue.title} placement="overlay">
              {(renameField) => <div
                key={issue.id}
                ref={(el) => {
                  rowRefs.current[index] = el;
                }}
                data-task-row
                data-selected={checked || undefined}
                role="button"
                tabIndex={focused || focusIndex === null && index === 0 ? 0 : -1}
                onFocus={() => setFocusIndex(index)}
                onClick={() => {
                  setFocusIndex(index);
                  if (selection?.mode) selection.toggle(issue.id);
                  else openIssue(issue.id, undefined, { preferDocked: true });
                }}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setFocusIndex(index);
                    if (selection?.mode) selection.toggle(issue.id);
                    else openIssue(issue.id, undefined, { preferDocked: true });
                  }
                }}
                onMouseEnter={() => setFocusIndex(index)}
                style={{ gridTemplateColumns: columns.map((column) => COLUMN_WIDTH[column]).join(" ") }}
                className={`mx-2 grid ${twoLine ? "h-[52px]" : "h-10"} cursor-default items-center gap-3 rounded-lg px-3 max-[600px]:pr-9 [@media(hover:none)]:pr-9 text-body transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring ${
                  checked || opened ? "bg-active" : focused ? "bg-row-active" : ""}`}
              >
                {(() => { const cell = cellFor(renameField); return columns.map((column) => <Fragment key={column}>{cell[column]}</Fragment>); })()}
              </div>}
              </EntityRow>
              </div>
            );
    }}/>
    </>
  );
}
