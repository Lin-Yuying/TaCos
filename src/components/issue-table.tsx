"use client";
import { VirtualStack, type VirtualStackHandle } from "@/components/ui/virtual-stack";

import { EntityRow } from "@/components/ui/entity-row";
import { useDetailVisibleWidth } from "@/components/ui/detail-layout";

import Link from "next/link";
import { Bot, ChevronDown, ChevronRight } from "lucide-react";
import { useParams } from "next/navigation";
import { useScrollMemory } from "@/lib/ui/scroll-memory";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useUI, isTyping, type TaskSelection } from "@/components/ui-context";
import { AddIssueButton } from "@/components/add-issue-button";
import { LabelPill, PriorityIcon, StatusIcon, ViaBadge, STATUS_META } from "@/components/icons";
import { STATUS_ORDER, PRIORITY_NAMES } from "@/lib/constants";
import { builtinAvatarId, builtinAvatarSrc } from "@/lib/avatars";
import type { Assignee, IssueWithLabels } from "@/lib/issues";
import { issueRef, timeAgo } from "@/lib/format";
import { useLocale, useT } from "@/components/i18n-context";
import { PAGE_INSET, PAGE_RIGHT } from "@/lib/page-chrome";
import type { TaskGroup } from "@/lib/view-grouping";
import { VIEW_PROPERTIES, type ViewProperty } from "@/lib/task-view";

const ALL_PROPERTIES: ViewProperty[] = [...VIEW_PROPERTIES];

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
        className="flex shrink-0 items-center justify-center rounded-full bg-elevated font-semibold text-muted"
        style={{ width: size, height: size, fontSize: size * 0.42 }}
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
      {hidden > 0 && <span className="ml-1 text-caption text-faint">+{hidden}</span>}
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
}: {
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
  const pinnedIds=useMemo(()=>new Set(pins.filter(pin=>pin.kind==="task").map(pin=>pin.id)),[pins]);
  const show = (property: ViewProperty) => properties.includes(property);
  // Decide optional columns once for the current result, not per row: empty
  // columns use no space, but rows with missing values still line up.
  const columns = useMemo(() => {
    let due = false, labels = false, source = false, assignee = false;
    let longestId = 0, longestProject = 0;
    for (const issue of issues) {
      due ||= Boolean(issue.dueDate);
      labels ||= issue.labels.length > 0;
      source ||= issue.createdVia !== "web";
      assignee ||= issue.assignees.length > 0;
      longestId = Math.max(longestId, issueRef(issue).length);
      longestProject = Math.max(longestProject, issue.projectName?.length ?? 0);
    }
    return {
      due, labels, source, assignee,
      hasProject: longestProject > 0,
      identifier: Math.min(86, Math.max(50, longestId * 6)),
      project: Math.min(148, Math.max(72, longestProject * 7)),
    };
  }, [issues]);
  const groups = useMemo(() => {
    const source =
      grouped ??
      STATUS_ORDER.map((status) => ({
        key: `status:${status}`,
        label: STATUS_META[status].label,
        property: "status" as const,
        value: status,
        tasks: [] as IssueWithLabels[],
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
      ...source
        .map((group) => ({
          ...group,
          tasks: group.tasks.filter((issue) => !pinnedIds.has(issue.id)),
        }))
        .filter((group) => explicit || group.tasks.length > 0 || group.key === "pinned"),
    ];
  }, [grouped, issues, pinnedIds]);

  const entries = useMemo(() => groups.flatMap((group) => [
    { header: group },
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
  const scroller=useRef<HTMLDivElement>(null);const path=usePathname();useScrollMemory(scroller,`task-list.${path}`);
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
      if (e.defaultPrevented || !(document.activeElement as HTMLElement|null)?.closest("[data-task-row]") || !!(e.target as HTMLElement|null)?.closest("button,a,input,textarea,select") || document.querySelector('[role="dialog"], [role="menu"][data-state="open"]') || isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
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
      } else if (e.key === "Enter") {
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
    <VirtualStack scrollRef={scroller} handle={windowHandle} renderAllBelow={80} className="@container min-h-0 flex-1 overflow-x-hidden overflow-y-auto" style={{ maxWidth: visibleWidth ? Math.max(320, visibleWidth) : undefined }} items={entries} keepIndex={focusId?entryIndex.get(focusId):undefined} estimate={40} keyFor={entry=>"header" in entry?`group:${entry.header.key}`:entry.issue.id} render={entry=>{
      if ("header" in entry) {
        const group = entry.header;
        const status = group.property === "status" && group.value && group.key !== "pinned" ? group.value as keyof typeof STATUS_META : null;
        const expanded = !collapsedStatuses.includes(group.key);
        const Caret = expanded ? ChevronDown : ChevronRight;
        return (
          <div data-task-list-group={group.key} data-task-group-status={status ?? undefined}
            className={`relative flex h-[34px] items-center gap-2 border-b border-border bg-surface ${status ? `${PAGE_RIGHT} pl-[calc(var(--page-gutter,24px)-2px)]` : PAGE_INSET}`}>
            {status ? <>
              <button type="button" aria-expanded={expanded} onClick={() => onToggleStatus(group.key)}
                className="flex h-full items-center gap-2 rounded-md text-small font-medium text-text after:absolute after:inset-0 after:cursor-pointer focus-visible:outline-2 focus-visible:outline-accent">
                <StatusIcon status={status} size={14} />
                {t(group.label)}
                <span className="font-normal text-faint">{group.tasks.length}</span>
                <Caret size={12} className="text-faint" aria-hidden />
              </button>
              <span className="relative z-[1]"><AddIssueButton status={status} /></span>
            </> : <>
              <span className="text-small font-medium text-text">{t(group.label)}</span>
              <span className="text-small text-faint">{group.tasks.length}</span>
            </>}
          </div>
        );
      }
      const issue=entry.issue;
            const identifier = issueRef(issue);
            // Keep the issue number legible even when the project prefix is very long.
            const identifierParts = /^(.*?)(-\d+)$/.exec(identifier);
            const index = indexes.get(issue.id) ?? -1;
            const focused = focusIndex === index;
            const opened = openIssueId === issue.id;
            const checked = selection?.selected.has(issue.id) ?? false;
            return (
              <div key={issue.id} className={entry.gapAfter ? "pb-[2px]" : undefined}>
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
                onMouseEnter={() => setFocusIndex(index)}
                className={`flex h-[38px] cursor-default items-center gap-2 text-body transition-colors ${entry.indent ? `${PAGE_RIGHT} pl-[calc(var(--page-gutter,24px)+2px)]` : PAGE_INSET} max-[600px]:h-auto max-[600px]:min-h-11 max-[600px]:py-2.5 ${
                  focused ? "bg-row-active" : opened ? "bg-surface" : "hover:bg-elevated/40"
                } ${opened ? "border-l-2 border-l-accent" : "border-l-2 border-l-transparent"}`}
              >
                {selection?.mode ? (
                  <SelectionBox
                    title={issue.title}
                    checked={checked}
                    onToggle={() => selection.toggle(issue.id)}
                  />
                ) : null}
                {show("status") ? <StatusIcon status={issue.status} size={14} /> : null}
                {show("id") ? (
                  <span
                    data-task-column="identifier"
                    title={identifier === issue.identifier ? identifier : `${identifier} · ${issue.identifier}`}
                    className="hidden min-w-0 shrink-0 text-small text-faint @min-[560px]:flex"
                    style={{ width: `min(11cqw, ${columns.identifier}px)` }}
                  >
                    <span className="min-w-0 truncate">{identifierParts?.[1] ?? identifier}</span>
                    {identifierParts && <span className="shrink-0">{identifierParts[2]}</span>}
                  </span>
                ) : null}
                <span data-task-column="title" className="min-w-0 flex-1">
                  <span className="relative block">
                    <span title={renameField ? undefined : issue.title} aria-hidden={renameField ? true : undefined} className={`block truncate ${renameField ? "invisible" : ""}`}>{issue.title}</span>
                    {renameField}
                  </span>
                  <span suppressHydrationWarning className="block truncate text-small text-faint empty:hidden @min-[560px]:hidden">
                    {[show("id") ? issueRef(issue) : null, show("status") ? t(STATUS_META[issue.status].label) : null, show("dates") ? timeAgo(issue.updatedAt, locale) : null].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {issue.delegatedAgentId ? (
                  <span
                    title={issue.delegatedAgentName ? t("Delegated to {name}", { name: issue.delegatedAgentName }) : t("Delegated to an agent")}
                    data-testid="task-delegated"
                    className="inline-flex h-[18px] items-center rounded-[5px] px-1.5 whitespace-nowrap shrink-0 gap-0.5 bg-elevated text-caption text-muted"
                  >
                    <Bot size={11} />
                    {issue.delegationStatus === "review" ? t("Review") : null}
                  </span>
                ) : null}
                {show("project") && columns.hasProject ? (
                  <span
                    data-task-column="project"
                    title={issue.projectName}
                    className="relative -left-1.5 hidden shrink-0 truncate text-small text-muted @min-[740px]:block"
                    style={{ width: `min(calc(14cqw + 36px), ${columns.project + 36}px)` }}
                  >
                    {issue.projectName}
                  </span>
                ) : null}
                {show("priority") ? (
                  <span data-task-column="priority" title={t(PRIORITY_NAMES[issue.priority])} className="flex w-4 shrink-0 items-center justify-center">
                    <PriorityIcon priority={issue.priority} size={14} />
                  </span>
                ) : null}
                {show("assignee") && columns.assignee ? (
                  <span data-task-column="assignee" className="flex w-[36px] min-w-0 shrink-0 items-center justify-end @min-[840px]:w-[clamp(96px,14cqw,150px)] @min-[840px]:justify-start">
                    {issue.assignees.length === 1 ? (
                      (() => {
                        const assignee = issue.assignees[0];
                        const href = assigneeHref(assignee.id);
                        const face = (
                          <>
                            <AssigneeAvatar
                              displayName={assignee.displayName}
                              avatar={assignee.avatar}
                            />
                            <span className="hidden min-w-0 truncate text-small text-muted @min-[840px]:block">
                              {assignee.displayName}
                            </span>
                          </>
                        );
                        return href ? (
                          <Link
                            href={href}
                            onClick={(event) => event.stopPropagation()}
                            className="flex min-w-0 items-center gap-1.5 rounded transition-colors hover:text-text"
                          >
                            {face}
                          </Link>
                        ) : (
                          <span className="flex min-w-0 items-center gap-1.5">{face}</span>
                        );
                      })()
                    ) : issue.assignees.length > 1 ? (
                      <span
                        title={issue.assignees.map((assignee) => assignee.displayName).join(", ")}
                        className="flex min-w-0 items-center gap-1.5"
                      >
                        <AssigneeStack assignees={issue.assignees} max={2} hrefFor={assigneeHref} />
                        <span className="hidden min-w-0 truncate text-small text-muted @min-[840px]:block">
                          {issue.assignees.map((assignee) => assignee.displayName).join(", ")}
                        </span>
                      </span>
                    ) : null}
                  </span>
                ) : null}
                {show("dueDate") && columns.due ? (
                  <span data-task-column="due" className="hidden w-[76px] shrink-0 truncate whitespace-nowrap text-small text-muted @min-[820px]:block">
                    {issue.dueDate ?? ""}
                  </span>
                ) : null}
                {show("labels") && columns.labels ? (
                  <span data-task-column="labels" className="hidden w-[clamp(76px,10cqw,112px)] shrink-0 items-center gap-1 overflow-hidden @min-[960px]:flex">
                    {issue.labels.slice(0, 2).map((label) => (
                      <LabelPill key={label.id} name={label.name} color={label.color} small maxWidth={72} />
                    ))}
                    {issue.labels.length > 2 && (
                      <span className="text-caption text-faint">+{issue.labels.length - 2}</span>
                    )}
                  </span>
                ) : null}
                {(show("dates") || columns.source) && <span data-task-column="updated" className={`hidden shrink-0 items-center justify-end gap-1 @min-[560px]:flex ${show("dates") ? columns.source ? "w-[78px]" : "w-[58px]" : "w-4"}`}>
                  <ViaBadge via={issue.createdVia} />
                  {show("dates") ? (
                    <span suppressHydrationWarning className="whitespace-nowrap text-right text-small text-faint">
                      {timeAgo(issue.updatedAt, locale)}
                    </span>
                  ) : null}
                </span>}
              </div>}
              </EntityRow>
              </div>
            );
    }}/>
  );
}
