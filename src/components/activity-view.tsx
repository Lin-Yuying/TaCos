"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { Activity, ArrowRight, ChevronDown, ChevronRight, Clock, FileText, Flag, Layers, Link2, MessageSquare, Package, Pin, User, Users } from "lucide-react";
import { ProjectIcon, StatusIcon } from "@/components/icons";
import { HEALTH_DOT } from "@/components/project-latest-update";
import { PROJECT_HEALTH, PROJECT_PHASES, PROJECT_URGENCIES, type ProjectHealth } from "@/lib/project-overview-details";
import { AssigneeAvatar } from "@/components/issue-table";
import { useUI } from "@/components/ui-context";
import { useLiveTick } from "@/components/live-refresh";
import { loadActivityAction } from "@/app/activity-actions";
import { actorName, eventText } from "@/components/issue-panel/format";
import { Menu, MenuItem, MenuSeparator } from "@/components/menu";
import { AgentFace, teamTabs } from "@/components/team-view";
import { PageHead } from "@/components/ui/page-head";
import { DEFAULT_PROJECT_COLOR, STATUS_META, type Status } from "@/lib/constants";
import type { Locale, Translate } from "@/lib/i18n";
import type { ActivityActorKind, ActivityObjectType, WorkspaceActivityItem, WorkspaceActivityPage } from "@/lib/activity";
import type { Member } from "@/lib/issues";
import type { TeamOverview } from "@/lib/org/team";
import { useLocale, useT } from "@/components/i18n-context";
import { BTN, BTN_GHOST } from "@/lib/page-chrome";

type ProjectOption = { id: string; name: string; color: string; icon: string | null };

export type ActivityFilters = {
  kind: ActivityActorKind;
  /** 3.0 "Following": only what the viewer follows. */
  following: boolean;
  type: ActivityObjectType | "";
  project: string;
  person: string;
};

const NO_FILTERS: ActivityFilters = { kind: "all", following: false, type: "", project: "", person: "" };

const KIND_LABEL: Record<ActivityActorKind, string> = { all: "Agents and people", people: "People", agents: "Agents" };
const TYPE_LABEL: Record<ActivityObjectType, string> = { task: "Tasks", document: "Documents", project: "Projects" };

// The kit `.tb`: a 28 px text button in the tab row.
const FILTER_BTN = "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-[7px] px-2 text-small text-muted transition-colors hover:bg-active hover:text-text [&>svg]:size-3.5 [&>svg:last-child]:size-3";

const firstName = (name: string) => name.split(/\s+/)[0] || name;

function dayKey(iso: string): string {
  // Group by the viewer's local calendar day, not the UTC date prefix: an evening
  // event in UTC+ offsets must not start a second "Today" group.
  const date = new Date(iso);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function dayLabel(iso: string, locale: Locale, t: Translate): string {
  const date = new Date(iso);
  const today = new Date();
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(date, today)) return t("Today");
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (sameDay(date, yesterday)) return t("Yesterday");
  return date.toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", {
    month: "short",
    day: "numeric",
    year: date.getFullYear() === today.getFullYear() ? undefined : "numeric",
  });
}

/** The day is in the heading, so a row shows the clock time (design: 10:31, 18:40). */
function clock(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

const isStatus = (value: unknown): value is Status => typeof value === "string" && value in STATUS_META;

/** One feed entry: a single event, or several tasks one actor created in a row in one project. */
type Entry = { key: string; item: WorkspaceActivityItem; bundle: WorkspaceActivityItem[] };

function sameActor(a: WorkspaceActivityItem, b: WorkspaceActivityItem) {
  return (a.actor?.id ?? a.agentActor) === (b.actor?.id ?? b.agentActor);
}

function entriesOf(items: WorkspaceActivityItem[]): Entry[] {
  const entries: Entry[] = [];
  for (const item of items) {
    const last = entries.at(-1);
    if (
      last && item.type === "created" && item.objectType === "task" && last.item.type === "created" &&
      last.item.objectType === "task" && sameActor(last.item, item) && last.item.projectId === item.projectId &&
      dayKey(last.item.createdAt) === dayKey(item.createdAt)
    ) {
      last.bundle.push(item);
      continue;
    }
    entries.push({ key: item.id, item, bundle: [item] });
  }
  return entries;
}

/**
 * Team › Activity (design-final-20261204 p11): what people and agents did, by day, in a 760 px
 * column, with four filters in the tab row: Agents and people, project, person and object type.
 */
export function ActivityView({
  workspaceId,
  viewerId,
  team,
  initialPage,
  projects,
  members,
  initial,
}: {
  workspaceId: string;
  viewerId: string;
  team: TeamOverview;
  initialPage: WorkspaceActivityPage;
  projects: ProjectOption[];
  members: Member[];
  initial: ActivityFilters;
}) {
  const t = useT();
  const locale = useLocale();
  const { openIssue, openPage } = useUI();
  const live = useLiveTick();
  const [items, setItems] = useState(initialPage.items);
  const [nextCursor, setNextCursor] = useState(initialPage.nextCursor);
  const [filters, setFilters] = useState<ActivityFilters>(initial);
  const [open, setOpen] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const lastLive = useRef(0);

  const request = (next: ActivityFilters, cursor: string | null) => ({
    scope: next.following ? ("following" as const) : ("all" as const),
    kind: next.kind,
    objectType: next.type || undefined,
    projectId: next.project || undefined,
    personId: next.person || undefined,
    cursor,
  });

  const loadFirst = useCallback(
    async (next: ActivityFilters) => {
      const seq = ++generation.current;
      setLoading(true);
      try {
        const result = await loadActivityAction(workspaceId, request(next, null));
        if (seq !== generation.current) return;
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setItems(result.data.items);
        setNextCursor(result.data.nextCursor);
        setError(null);
      } catch {
        if (seq === generation.current) setError(t("Could not load activity. Retry."));
      } finally {
        if (seq === generation.current) setLoading(false);
      }
    },
    [workspaceId, t]
  );

  // Live refresh keeps the first page current while the reader is at the top. Polling
  // every workspace tick would race the filters, so it is throttled and only runs when
  // the reader has not asked for older pages yet.
  useEffect(() => {
    if (Date.now() - lastLive.current < 5_000) return;
    lastLive.current = Date.now();
    if (nextCursor) return;
    // The first page is fetched in an effect on mount/live tick by design.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadFirst(filters);
  }, [live, nextCursor, loadFirst, filters]);

  function change(patch: Partial<ActivityFilters>) {
    const next = { ...filters, ...patch };
    setFilters(next);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", "activity");
    const params: [string, string][] = [
      ["kind", next.kind === "all" ? "" : next.kind],
      ["scope", next.following ? "following" : ""],
      ["type", next.type],
      ["project", next.project],
      ["person", next.person],
    ];
    for (const [key, value] of params) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    window.history.replaceState(null, "", url);
    void loadFirst(next);
  }

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const result = await loadActivityAction(workspaceId, request(filters, nextCursor));
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const known = new Set(items.map((item) => item.id));
      setItems((old) => [...old, ...result.data.items.filter((item) => !known.has(item.id))]);
      setNextCursor(result.data.nextCursor);
      setError(null);
    } catch {
      setError(t("Could not load activity. Retry."));
    } finally {
      setLoadingMore(false);
    }
  }

  const people = members.filter((member) => member.kind === "person");
  const person = people.find((member) => member.id === filters.person) ?? null;
  const project = projects.find((option) => option.id === filters.project) ?? null;
  const filtered = filters.kind !== "all" || filters.following || Boolean(filters.type || filters.project || filters.person);

  const who = (item: WorkspaceActivityItem): string => {
    if (item.actor) return item.actor.id === viewerId ? t("You") : item.actor.displayName;
    if (item.agentOwnerId === viewerId) return t("My agent");
    if (item.agentOwner) return t("{name}’s agent", { name: firstName(item.agentOwner) });
    return actorName({ actor: null, agentActor: item.agentActor, agentOwner: null }, t);
  };

  const object = (item: WorkspaceActivityItem): ReactNode => {
    const title = item.title || t("Deleted item");
    const chip = "inline-flex items-center gap-[5px] text-text";
    if (item.objectType === "project") {
      return (
        <Link href={`/${workspaceId}/projects/${item.objectId}`} data-testid="activity-open" className={`${chip} hover:underline`}>
          <ProjectIcon color={item.projectColor ?? DEFAULT_PROJECT_COLOR} icon={item.projectIcon} size={13} />{title}
        </Link>
      );
    }
    const params = new URLSearchParams();
    params.set(item.objectType === "document" ? "doc" : "issue", item.objectId);
    if (typeof item.data.commentId === "string") params.set("comment", item.data.commentId);
    return (
      <a
        href={`?${params.toString()}`}
        onClick={(event) => {
          // Same URL the panel would write; open in place instead of reloading the feed.
          if (event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          const commentId = typeof item.data.commentId === "string" ? item.data.commentId : undefined;
          if (item.objectType === "task") openIssue(item.objectId, commentId);
          else openPage(item.objectId, commentId);
        }}
        data-testid="activity-open"
        className={`${chip} hover:underline`}
      >
        {item.objectType === "task" ? (
          <>
            {isStatus(item.status) && <StatusIcon status={item.status} size={13} />}
            {item.identifier && <span className="font-mono text-meta tabular-nums text-faint">{item.identifier}</span>}
          </>
        ) : (
          <FileText size={13} className="shrink-0 text-muted" aria-hidden />
        )}
        {title}
      </a>
    );
  };

  /** The sentence after the actor, and what goes under it. */
  const describe = (entry: Entry): { text: ReactNode; extra?: ReactNode } => {
    const { item } = entry;
    const obj = object(item);
    const data = item.data;
    if (entry.bundle.length > 1) {
      const where = item.projectName ? (
        <> {t("in")} <span className="inline-flex items-center gap-[5px] text-text"><ProjectIcon color={item.projectColor ?? DEFAULT_PROJECT_COLOR} icon={item.projectIcon} size={13} />{item.projectName}</span></>
      ) : null;
      return { text: <>{t("created {n} tasks", { n: entry.bundle.length })}{where}</> };
    }
    switch (item.type) {
      case "agent_review_requested": {
        const reviewer = item.reviewer && item.agentOwnerId !== item.reviewer.id
          ? item.reviewer.id === viewerId ? t("you") : firstName(item.reviewer.displayName)
          : null;
        const minutes = typeof data.minutes === "number" ? data.minutes : null;
        return {
          text: <>{t("finished")} {obj}{reviewer && <> {t("and asked {name} for review", { name: reviewer })}</>}</>,
          extra: minutes !== null && (
            <div className="mt-1 flex items-center gap-1.5 whitespace-nowrap text-small tabular-nums text-muted [&>svg]:size-3 [&>svg]:text-faint">
              <Clock />{minutes === 1 ? t("1 min") : t("{n} min", { n: minutes })}
            </div>
          ),
        };
      }
      case "board_posted":
      case "board_replied":
        return {
          text: (
            <>
              {t(item.type === "board_replied" ? "replied on the message board of" : "posted on the message board of")}{" "}
              <Link
                href={`/${workspaceId}/projects/${item.objectId}?tab=board`}
                className="inline-flex items-center gap-[5px] text-text hover:underline"
              >
                <MessageSquare size={12} className="text-muted" aria-hidden />
                {item.title || item.projectName || t("Project")}
              </Link>
            </>
          ),
          extra: item.quote && <Quote text={item.quote} />,
        };
      case "board_pinned":
        return {
          text: (
            <>
              {t("pinned a message in")}{" "}
              <Link
                href={`/${workspaceId}/projects/${item.objectId}?tab=board`}
                className="inline-flex items-center gap-[5px] text-text hover:underline"
              >
                <Pin size={12} className="text-muted" aria-hidden />
                {item.title || item.projectName || t("Project")}
              </Link>
            </>
          ),
          extra: item.quote && <Quote text={item.quote} />,
        };
      case "project_update_posted": {
        const health =
          typeof data.health === "string" && Object.hasOwn(PROJECT_HEALTH, data.health)
            ? (data.health as ProjectHealth)
            : null;
        return {
          text: (
            <>
              {t("posted an update on")} {obj}
              {health && (
                <span className="ml-1.5 inline-flex items-center gap-1 text-small text-muted">
                  <i aria-hidden className="inline-block size-1.5 rounded-full" style={{ background: HEALTH_DOT[health] }} />
                  {t(PROJECT_HEALTH[health])}
                </span>
              )}
            </>
          ),
          extra: item.quote && <Quote text={item.quote} />,
        };
      }
      case "project_property_changed": {
        const propName =
          data.property === "status"
            ? t("status")
            : data.property === "priority"
              ? t("priority")
              : data.property === "targetDate"
                ? t("target date")
                : String(data.property ?? "");
        const val =
          data.to === null || data.to === undefined || data.to === ""
            ? t("Cleared")
            : data.property === "status" && typeof data.to === "string" && Object.hasOwn(PROJECT_PHASES, data.to)
              ? t(PROJECT_PHASES[data.to as keyof typeof PROJECT_PHASES])
              : data.property === "priority" && typeof data.to === "string" && Object.hasOwn(PROJECT_URGENCIES, data.to)
                ? t(PROJECT_URGENCIES[data.to as keyof typeof PROJECT_URGENCIES])
                : String(data.to);
        return {
          text: (
            <>
              {t("updated {field}", { field: propName })} {obj} · <span className="text-muted">{val}</span>
            </>
          ),
        };
      }
      case "overview_edited":
        return { text: <>{t("edited the overview of")} {obj}</> };
      case "artifact_published": {
        const name = typeof data.title === "string" && data.title ? data.title : t("File");
        const url = typeof data.url === "string" ? data.url : null;
        return {
          text: (
            <>
              {t("uploaded")}{" "}
              {url ? (
                <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-[5px] text-text hover:underline">
                  <Package size={12} className="text-muted" aria-hidden />
                  {name}
                </a>
              ) : (
                <span className="text-text">{name}</span>
              )}
              {item.projectName && (
                <>
                  {" "}
                  {t("in")}{" "}
                  <Link href={`/${workspaceId}/projects/${item.objectId}?tab=documents`} className="text-text hover:underline">
                    {item.projectName}
                  </Link>
                </>
              )}
            </>
          ),
        };
      }
      case "resource_added": {
        const name = typeof data.title === "string" && data.title ? data.title : t("Link");
        const url = typeof data.url === "string" ? data.url : null;
        return {
          text: (
            <>
              {t("added link")}{" "}
              {url ? (
                <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-[5px] text-text hover:underline">
                  <Link2 size={12} className="text-muted" aria-hidden />
                  {name}
                </a>
              ) : (
                <span className="text-text">{name}</span>
              )}
              {item.projectName && (
                <>
                  {" "}
                  {t("in")}{" "}
                  <Link href={`/${workspaceId}/projects/${item.objectId}`} className="text-text hover:underline">
                    {item.projectName}
                  </Link>
                </>
              )}
            </>
          ),
        };
      }
      case "milestone_created":
      case "milestone_updated": {
        const name = typeof data.title === "string" && data.title ? data.title : t("Milestone");
        return {
          text: (
            <>
              {t(item.type === "milestone_created" ? "created milestone" : "updated milestone")}{" "}
              <Link href={`/${workspaceId}/projects/${item.objectId}?tab=timeline`} className="inline-flex items-center gap-[5px] text-text hover:underline">
                <Flag size={12} className="text-muted" aria-hidden />
                {name}
              </Link>
              {item.projectName && (
                <>
                  {" "}
                  {t("in")}{" "}
                  <Link href={`/${workspaceId}/projects/${item.objectId}?tab=timeline`} className="text-text hover:underline">
                    {item.projectName}
                  </Link>
                </>
              )}
            </>
          ),
        };
      }
      case "commented":
      case "page_commented":
      case "project_commented":
        return { text: <>{t("commented on")} {obj}</>, extra: item.quote && <Quote text={item.quote} /> };
      case "status_changed":
        return {
          text: <>{t("changed the status of")} {obj}</>,
          extra: isStatus(data.from) && isStatus(data.to) && (
            <div className="mt-1 flex items-center gap-1.5 text-small text-muted">
              <StatusIcon status={data.from} size={12} />{t(STATUS_META[data.from].label)}
              <ArrowRight size={12} className="text-faint" aria-hidden />
              <StatusIcon status={data.to} size={12} />{t(STATUS_META[data.to].label)}
            </div>
          ),
        };
      case "created":
      case "page_created":
      case "project_created":
        return { text: <>{t("created")} {obj}</> };
      case "page_edited":
        return { text: <>{t("edited")} {obj}</> };
      case "page_renamed":
      case "project_renamed":
        return { text: <>{t("renamed")} {obj}</> };
      case "project_updated":
        return { text: <>{t("updated")} {obj}</> };
      case "page_shared":
        return { text: <>{t("shared")} {obj}</> };
      case "page_private":
        return { text: <>{t("made")} {obj} {t("private")}</> };
      case "page_icon_changed":
        return { text: <>{t("changed the icon of")} {obj}</> };
      case "page_comment_resolved":
        return { text: <>{t("resolved a comment on")} {obj}</> };
      case "page_comment_reopened":
        return { text: <>{t("reopened a comment on")} {obj}</> };
      default: {
        const phrase = item.objectType === "task"
          ? eventText({ id: item.id, issueId: item.issueId ?? "", type: item.type, data, actor: null, agentActor: item.agentActor, agentOwner: item.agentOwner, createdAt: item.createdAt }, t, locale)
          : null;
        return { text: <>{phrase ?? item.type.replaceAll("_", " ")} · {obj}</> };
      }
    }
  };

  const face = (item: WorkspaceActivityItem) =>
    item.actor ? (
      <AssigneeAvatar displayName={item.actor.displayName} avatar={item.actor.avatar} size={28} />
    ) : item.agentActor ? (
      <AgentFace size={28} />
    ) : (
      <span className="grid size-7 place-items-center rounded-full bg-elevated text-faint"><Activity size={14} /></span>
    );

  const groups: { key: string; entries: Entry[] }[] = [];
  for (const entry of entriesOf(items)) {
    const key = dayKey(entry.item.createdAt);
    const last = groups.at(-1);
    if (last && last.key === key) last.entries.push(entry);
    else groups.push({ key, entries: [entry] });
  }

  // Names in the empty state: whose actions the person filter covers.
  const emptyHint = (() => {
    if (!person) return t("Try another project, person or object type.");
    if (filters.kind === "people") return t("Nothing from {name} yet.", { name: person.id === viewerId ? t("you") : person.displayName });
    const agents = [
      person.id === viewerId ? t("your agent") : t("{name}’s agent", { name: firstName(person.displayName) }),
      ...team.agents.filter((agent) => agent.managerId === person.id).map((agent) => agent.name),
    ];
    const names = agents.length > 1 ? `${agents.slice(0, -1).join(", ")} ${t("or")} ${agents.at(-1)}` : agents[0];
    return filters.kind === "agents"
      ? t("Nothing from {names}. Only runs others can see are listed here.", { names })
      : t("Nothing from {name} or {names}.", { name: person.id === viewerId ? t("you") : person.displayName, names });
  })();

  const filterMenus = (
    <div className="flex items-center gap-1" data-testid="activity-filters">
      <Menu align="right" width={190} ariaLabel={t("Agents and people")} triggerClassName={FILTER_BTN}
        trigger={<><Users />{t(KIND_LABEL[filters.kind])}<ChevronDown /></>}>
        {(close) => (["all", "people", "agents"] as ActivityActorKind[]).map((kind) => (
          <MenuItem key={kind} active={filters.kind === kind} onSelect={() => { change({ kind }); close(); }}>{t(KIND_LABEL[kind])}</MenuItem>
        ))}
      </Menu>
      <Menu align="right" width={210} ariaLabel={t("Project")} triggerClassName={FILTER_BTN}
        trigger={<><ProjectIcon color={project?.color ?? "#5d5d5d"} icon={project?.icon ?? null} size={13} />{project?.name ?? t("All projects")}<ChevronDown /></>}>
        {(close) => (
          <>
            <MenuItem active={!filters.project} onSelect={() => { change({ project: "" }); close(); }}>{t("All projects")}</MenuItem>
            {projects.length > 0 && <MenuSeparator />}
            {projects.map((option) => (
              <MenuItem key={option.id} active={filters.project === option.id} onSelect={() => { change({ project: option.id }); close(); }}>
                <span className="flex items-center gap-2"><ProjectIcon color={option.color} icon={option.icon} size={13} />{option.name}</span>
              </MenuItem>
            ))}
          </>
        )}
      </Menu>
      <Menu align="right" width={210} ariaLabel={t("Person")} triggerClassName={FILTER_BTN}
        trigger={<><User />{person ? (person.id === viewerId ? t("You") : person.displayName) : filters.following ? t("Following") : t("Everyone")}<ChevronDown /></>}>
        {(close) => (
          <>
            <MenuItem active={!filters.person && !filters.following} onSelect={() => { change({ person: "", following: false }); close(); }}>{t("Everyone")}</MenuItem>
            <MenuItem active={!filters.person && filters.following} onSelect={() => { change({ person: "", following: true }); close(); }}>{t("Following")}</MenuItem>
            <MenuSeparator />
            {[...people.filter((member) => member.id === viewerId), ...people.filter((member) => member.id !== viewerId)].map((member) => (
              <MenuItem key={member.id} active={filters.person === member.id} onSelect={() => { change({ person: member.id, following: false }); close(); }}>
                <span className="flex items-center gap-2"><AssigneeAvatar displayName={member.displayName} avatar={member.avatar} size={18} />{member.id === viewerId ? t("You") : member.displayName}</span>
              </MenuItem>
            ))}
          </>
        )}
      </Menu>
      <Menu align="right" width={170} ariaLabel={t("Object type")} triggerClassName={FILTER_BTN}
        trigger={<><Layers />{filters.type ? t(TYPE_LABEL[filters.type]) : t("Object type")}<ChevronDown /></>}>
        {(close) => (
          <>
            <MenuItem active={!filters.type} onSelect={() => { change({ type: "" }); close(); }}>{t("Any object")}</MenuItem>
            {(["task", "document", "project"] as ActivityObjectType[]).map((type) => (
              <MenuItem key={type} active={filters.type === type} onSelect={() => { change({ type }); close(); }}>{t(TYPE_LABEL[type])}</MenuItem>
            ))}
          </>
        )}
      </Menu>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-team-view="activity">
      <PageHead
        title={t("Team")}
        tabs={teamTabs(workspaceId, team, "activity", t)}
        tabsRight={<div className="hidden min-[601px]:flex">{filterMenus}</div>}
      />
      <div className="hidden shrink-0 items-center gap-1 overflow-x-auto border-b border-border-soft px-4 py-2 max-[600px]:flex">
        {filterMenus}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-10 pt-2 max-[600px]:px-4" data-testid="activity-feed">
        {error && (
          <div role="alert" className="mx-auto max-w-[760px] py-3 text-body text-danger">
            {t(error)}{" "}
            <button type="button" onClick={() => void loadFirst(filters)} className="underline">{t("Retry")}</button>
          </div>
        )}

        {items.length === 0 && !loading && !error && (
          <div className="mx-auto mt-[162px] flex max-w-[360px] flex-col items-center text-center" data-testid="activity-empty">
            <h2 className="m-0 mb-1.5 text-lead font-semibold text-text">{filtered ? t("No activity matches these filters") : t("No activity yet")}</h2>
            <p className="m-0 mb-4 text-body leading-[1.6] text-muted">{filtered ? emptyHint : t("Changes to tasks, documents and projects show up here.")}</p>
            {filtered && <button type="button" onClick={() => change(NO_FILTERS)} className={BTN_GHOST}>{t("Clear filters")}</button>}
          </div>
        )}

        <div className="mx-auto max-w-[760px]">
          {groups.map((group) => (
            <section key={group.key}>
              <h2 className="mb-1.5 mt-[18px] text-small font-normal text-faint">{dayLabel(group.entries[0].item.createdAt, locale, t)}</h2>
              {group.entries.map((entry) => {
                const { item } = entry;
                const { text, extra } = describe(entry);
                const expanded = open.includes(entry.key);
                return (
                  <div key={entry.key} data-testid="activity-row" data-activity-type={item.objectType} data-activity-id={item.id}>
                    <div className="grid grid-cols-[28px_minmax(0,1fr)_auto] items-start gap-3 py-2">
                      {face(item)}
                      <div className="min-w-0 pt-[3px] text-body leading-[1.55] text-text">
                        <span className="font-medium">{who(item)}</span> {text}
                        {extra}
                      </div>
                      <span suppressHydrationWarning className="pt-[5px] text-small tabular-nums text-faint">{clock(item.createdAt)}</span>
                    </div>
                    {entry.bundle.length > 1 && (
                      <>
                        <button
                          type="button"
                          aria-expanded={expanded}
                          onClick={() => setOpen((keys) => (expanded ? keys.filter((key) => key !== entry.key) : [...keys, entry.key]))}
                          className="ml-10 inline-flex items-center gap-1 text-small tabular-nums text-faint hover:text-text"
                        >
                          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          {entry.bundle.map((task) => task.identifier ?? task.title).join(", ")}
                        </button>
                        {expanded && (
                          <ul className="m-0 ml-10 mt-1 flex list-none flex-col gap-1 p-0 text-body">
                            {entry.bundle.map((task) => <li key={task.id}>{object(task)}</li>)}
                          </ul>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </section>
          ))}

          {nextCursor && (
            <div className="flex min-h-11 justify-center py-2">
              <button type="button" onClick={() => void loadMore()} disabled={loadingMore} data-testid="activity-load-more" className={BTN}>
                {t("Show older")}
              </button>
            </div>
          )}
          {loading && <p className="py-3 text-small text-faint">{t("Loading…")}</p>}
        </div>
      </div>
    </div>
  );
}

function Quote({ text }: { text: string }) {
  return <div className="mt-1.5 line-clamp-3 border-l-2 border-border pl-2.5 text-body leading-[1.6] text-muted">{text}</div>;
}
