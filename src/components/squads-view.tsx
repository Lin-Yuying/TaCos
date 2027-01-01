"use client";

import { useCallback, useEffect, useMemo, useState, useTransition, type KeyboardEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, Ellipsis, ListFilter, LoaderCircle, MessageSquare, OctagonPause, Plus, Search, Settings, Trash2, User, Users, X } from "lucide-react";
import { AssigneeAvatar } from "@/components/issue-table";
import { PriorityIcon, StatusIcon } from "@/components/icons";
import { useT } from "@/components/i18n-context";
import { Menu, MenuItem } from "@/components/menu";
import { AgentFace } from "@/components/team-view";
import { useUI } from "@/components/ui-context";
import { DialogFrame } from "@/components/ui/dialog-frame";
import { ICON_BTN, PageHead, PRIMARY_BTN, type PageTab } from "@/components/ui/page-head";
import { createSquadAction, deleteSquadAction, newSquadTaskAction, squadOfTaskAction, updateSquadAction } from "@/app/squad-actions";
import type { Priority, Status } from "@/lib/constants";
import type { SquadCandidate, SquadEvent, SquadOfTask, SquadPageData, SquadSummary, SquadTask } from "@/lib/org/squad-page";
import type { Squad } from "@/lib/org/squads";

/**
 * Team › Squads (design-final-20261204 p22): the list and its empty state, a squad's page with
 * its tasks or its Activity next to the side card, Squad settings with Add member, and New task
 * for squad. A task given to a squad wakes only its leader; the leader @mentions the member who
 * should do each part.
 */
type T = ReturnType<typeof useT>;

const GHOST_BTN = "inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-small text-muted transition-colors hover:bg-active hover:text-text [&>svg]:size-3.5";
const FIELD = "flex h-9 min-w-0 items-center gap-2 rounded-[9px] border border-border bg-bg px-3 text-body text-text outline-none placeholder:text-faint focus:border-border-strong focus:shadow-[0_0_0_3px_var(--color-active)]";
const LABEL = "text-small font-medium text-muted";
const HINT = "text-small text-faint";
const FILTER_BTN = "inline-flex h-[26px] items-center gap-1.5 rounded-md px-2 text-small transition-colors hover:bg-active [&>svg]:size-3.5";

/** The kit squad face: a rounded square with the users glyph. */
export function SquadFace({ size = 20 }: { size?: number }) {
  return (
    <span className="grid shrink-0 place-items-center rounded-md bg-surface text-muted shadow-[inset_0_0_0_1px_var(--color-border)]" style={{ width: size, height: size }} aria-hidden>
      <Users size={size >= 28 ? 15 : 12} strokeWidth={1.75} />
    </span>
  );
}

function MemberFace({ kind, name, avatar, size }: { kind: "person" | "agent" | "personal"; name: string; avatar: string | null; size: number }) {
  return kind === "person" ? <AssigneeAvatar displayName={name} avatar={avatar} size={size} /> : <AgentFace size={size} />;
}

const firstName = (name: string) => name.split(/\s+/)[0] || name;

function sameDay(a: Date, b: Date) {
  return a.toDateString() === b.toDateString();
}

// --- Team › Squads (p22/05, p22/07) ----------------------------------------------

const SQUAD_GRID = "grid grid-cols-[28px_minmax(0,1fr)_150px_300px_90px_40px] items-center gap-3 rounded-lg px-3 max-[600px]:grid-cols-[28px_minmax(0,1fr)_auto] max-[600px]:gap-2 max-[600px]:px-2";

export function SquadsTab({ workspaceId, tabs, squads, candidates, leaders, canCreate }: {
  workspaceId: string;
  tabs: PageTab[];
  squads: SquadSummary[];
  candidates: SquadCandidate[];
  leaders: { agentId: string; name: string }[];
  /** Shared agents exist that the viewer may set a squad up around. */
  canCreate: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const newButton = (ghost: boolean) => canCreate
    ? <button type="button" onClick={() => setCreating(true)} className={ghost ? GHOST_BTN : PRIMARY_BTN}><Plus />{t("New squad")}</button>
    : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-team-view="squads">
      {creating && <SquadSettingsDialog workspaceId={workspaceId} squad={null} candidates={candidates} leaders={leaders} onClose={() => setCreating(false)} />}
      <PageHead title={t("Team")} tabs={tabs} actions={newButton(false)} />
      {squads.length === 0 ? (
        <div className="flex flex-1 flex-col items-center px-6 pt-[170px] text-center" data-squads-empty>
          <span className="mb-3.5"><SquadFace size={28} /></span>
          <p className="m-0 mb-1.5 text-lead font-semibold text-text">{t("No squads yet")}</p>
          <p className="m-0 mb-4 max-w-[420px] text-balance text-body leading-[1.6] text-muted">{t("A squad is a leader agent and its members. A task assigned to the squad wakes only the leader, which @mentions the member who should do it.")}</p>
          {newButton(true)}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto pb-6">
          <div className="max-w-[1160px] px-2 pt-2">
            <div className={`${SQUAD_GRID} min-h-9 text-meta font-medium text-faint max-[600px]:hidden`} aria-hidden>
              <span /><span>{t("Squad")}</span><span>{t("Leader")}</span><span>{t("Members")}</span><span>{t("Open tasks")}</span><span />
            </div>
            {squads.map((squad) => (
              <div key={squad.id} className={`${SQUAD_GRID} min-h-[60px] cursor-pointer text-body hover:bg-surface`} data-squad-row={squad.name}
                onClick={(event) => { if (!(event.target as HTMLElement).closest("button,[role=menu]")) router.push(`/${workspaceId}/team/squads/${squad.id}`); }}>
                <SquadFace size={28} />
                <span className="min-w-0">
                  <span className="block truncate text-text">{squad.name}</span>
                  {squad.description && <span className="mt-0.5 block truncate text-small text-faint">{squad.description}</span>}
                </span>
                <span className="flex min-w-0 items-center gap-2 whitespace-nowrap text-small text-muted max-[600px]:hidden"><AgentFace size={20} /><span className="truncate">{squad.leaderName}</span></span>
                <span className="flex min-w-0 items-center gap-2 whitespace-nowrap text-small text-muted max-[600px]:hidden">
                  <span className="flex shrink-0">
                    {squad.members.slice(0, 3).map((member, index) => (
                      <span key={index} className={index ? "-ml-1.5 rounded-full shadow-[0_0_0_2px_var(--color-bg)]" : ""}><MemberFace kind={member.kind} name={member.name} avatar={member.avatar} size={20} /></span>
                    ))}
                  </span>
                  <span className="truncate">{squad.memberNames}</span>
                </span>
                <span className="text-meta tabular-nums text-muted max-[600px]:hidden">{squad.openTasks > 0 ? squad.openTasks : "—"}</span>
                <Menu align="right" width={200} ariaLabel={t("More for {name}", { name: squad.name })} triggerClassName={`${ICON_BTN} justify-self-end`} trigger={<Ellipsis size={16} />}>
                  {(close) => <MenuItem onSelect={() => { close(); router.push(`/${workspaceId}/team/squads/${squad.id}`); }}>{t("Open")}</MenuItem>}
                </Menu>
              </div>
            ))}
          </div>
          <p className="mx-5 my-3 max-w-[680px] text-small leading-[1.6] text-faint">{t("A task assigned to a squad wakes only its leader. Members get work when the leader @mentions them.")}</p>
        </div>
      )}
    </div>
  );
}

// --- the squad page (p22/01, p22/02, p22/06) -------------------------------------------

type TaskFilter = "all" | "open" | "review" | "back" | "done";
const TASK_FILTERS: { key: TaskFilter; label: string }[] = [
  { key: "all", label: "All tasks" },
  { key: "open", label: "In progress" },
  { key: "review", label: "Needs review" },
  { key: "back", label: "Back with the leader" },
  { key: "done", label: "Done" },
];
type ActivityFilter = "all" | "tasks" | "handoffs" | "settings";
const ACTIVITY_FILTERS: { key: ActivityFilter; label: string }[] = [
  { key: "all", label: "All activity" },
  { key: "tasks", label: "Assignments and reviews" },
  { key: "handoffs", label: "Handoffs and limits" },
  { key: "settings", label: "Settings" },
];

function activityKind(type: string): Exclude<ActivityFilter, "all"> {
  if (type.startsWith("setup_")) return "settings";
  if (type === "squad_assigned" || type === "squad_to_review") return "tasks";
  return "handoffs";
}

function elapsed(from: string, now: Date, t: T): string {
  const minutes = Math.max(1, Math.round((now.getTime() - new Date(from).getTime()) / 60_000));
  if (minutes < 60) return t("{n} min", { n: minutes });
  return minutes < 24 * 60 ? t("{n} h", { n: Math.floor(minutes / 60) }) : new Date(from).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function ago(from: string, now: Date, t: T): string {
  const at = new Date(from);
  if (!sameDay(at, now)) return at.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const minutes = Math.max(1, Math.round((now.getTime() - at.getTime()) / 60_000));
  return minutes < 60 ? t("{n}m ago", { n: minutes }) : t("{n}h ago", { n: Math.floor(minutes / 60) });
}

function TaskState({ task, viewerId, t }: { task: SquadTask; viewerId: string; t: T }) {
  const { state } = task;
  const icon = "size-3.5 shrink-0";
  let face: ReactNode = <AgentFace size={18} />;
  let text = "";
  switch (state.kind) {
    case "routing": face = <LoaderCircle className={`${icon} text-[#f2c94c]`} />; text = t("Leader routing"); break;
    case "working": face = <LoaderCircle className={`${icon} text-[#f2c94c]`} />; text = t("{name} working", { name: state.name }); break;
    case "back": face = <OctagonPause className={`${icon} text-[#f2994a]`} />; text = t("Back with {name}", { name: state.leader }); break;
    case "review": text = t("Needs review"); break;
    case "approved": text = state.byId === viewerId ? t("Approved by you") : state.by ? t("Approved by {name}", { name: firstName(state.by) }) : t("Approved"); break;
    case "changes": text = state.byId === viewerId ? t("Changes asked by you") : state.by ? t("Changes asked by {name}", { name: firstName(state.by) }) : t("Changes asked"); break;
    case "none": return <span />;
  }
  // Like the kit's .agst, the label may run past its 112 px column into the gap.
  return <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-small text-muted" title={text}>{face}{text}</span>;
}

const STATUS_ORDER: Status[] = ["in_progress", "todo", "done", "canceled"];
const STATUS_LABEL: Record<Status, string> = { in_progress: "In Progress", todo: "Todo", done: "Done", canceled: "Canceled" };

function SquadTasks({ tasks, viewerId, filter }: { tasks: SquadTask[]; viewerId: string; filter: TaskFilter }) {
  const t = useT();
  const { openIssue, openIssueId } = useUI();
  const now = useMemo(() => new Date(), []);
  const shown = tasks.filter((task) => {
    if (filter === "all") return true;
    if (filter === "done") return task.status === "done";
    if (filter === "review") return task.state.kind === "review";
    if (filter === "back") return task.state.kind === "back";
    return task.status !== "done" && task.status !== "canceled";
  });
  if (!shown.length) return <p className="px-5 py-6 text-small text-faint">{tasks.length ? t("No tasks match this filter.") : t("No tasks yet. New task for squad gives one to the leader.")}</p>;
  const when = (task: SquadTask) => {
    if (task.status === "done" || task.status === "canceled") return new Date(task.stateAt).toLocaleDateString("en-US", { month: "short", day: "numeric" });
    if (task.state.kind === "review" || task.state.kind === "approved" || task.state.kind === "changes") return ago(task.stateAt, now, t);
    return task.assignedAt ? elapsed(task.assignedAt, now, t) : "";
  };
  return (
    <div className="pb-4" data-squad-tasks>
      {STATUS_ORDER.map((status) => {
        // Newest given to the squad first (p22/01: CORE-15, CORE-17, CORE-16).
        const group = shown.filter((task) => task.status === status).sort((a, b) => (b.assignedAt ?? "").localeCompare(a.assignedAt ?? ""));
        if (!group.length) return null;
        return (
          <div key={status} className="max-w-[1160px]">
            <div className="mt-3 flex h-9 items-center gap-2 px-5 text-small font-semibold text-muted"><StatusIcon status={status} />{t(STATUS_LABEL[status])}<span className="text-meta font-normal tabular-nums text-faint">{group.length}</span></div>
            {group.map((task) => (
              <button key={task.id} type="button" onClick={() => openIssue(task.id)} data-squad-task={task.identifier}
                className={`mx-2 grid h-10 w-[calc(100%-16px)] grid-cols-[16px_72px_minmax(0,1fr)_112px_16px_20px_64px] items-center gap-3 rounded-lg px-3 text-left text-body hover:bg-active max-[600px]:h-[52px] max-[600px]:grid-cols-[16px_minmax(0,1fr)_auto] ${openIssueId === task.id ? "bg-active" : ""}`}>
                <StatusIcon status={task.status as Status} />
                <span className="text-meta tabular-nums text-faint max-[600px]:hidden">{task.identifier}</span>
                {/* Phones (p21/07): the title over its id, then the state. */}
                <span className="min-w-0"><span className={`block truncate ${task.status === "done" || task.status === "canceled" ? "text-muted" : ""}`}>{task.title}</span>
                  <span className="hidden text-meta tabular-nums text-faint max-[600px]:block">{task.identifier}</span></span>
                <TaskState task={task} viewerId={viewerId} t={t} />
                <span className="grid place-items-center max-[600px]:hidden">{task.priority ? <PriorityIcon priority={task.priority as Priority} /> : null}</span>
                <span className="contents max-[600px]:hidden"><SquadFace size={20} /></span>
                <span className="text-right text-meta tabular-nums text-faint max-[600px]:hidden">{when(task)}</span>
              </button>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function Id({ children }: { children: ReactNode }) {
  return <span className="font-mono text-small text-faint">{children}</span>;
}

function names(list: string[], t: T): ReactNode[] {
  const out: ReactNode[] = [];
  list.forEach((name, index) => {
    if (index > 0) out.push(index === list.length - 1 ? ` ${t("and")} ` : ", ");
    out.push(<b key={index} className="font-semibold">{name}</b>);
  });
  return out;
}

function lowerFirst(text: string) {
  return text ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

function eventRow(event: SquadEvent, squad: Squad, viewerId: string, t: T): { face: ReactNode; text: ReactNode; sub: string | null } {
  const data = event.data as Record<string, string & string[]>;
  const who = <b className="font-semibold">{event.actor.isViewer ? t("You") : event.actor.name}</b>;
  const face = event.actor.kind === "person" ? <AssigneeAvatar displayName={event.actor.name} avatar={event.actor.avatar} size={28} /> : <AgentFace size={28} />;
  const task = event.task;
  const youManage = squad.leader.managerId === viewerId;
  switch (event.type) {
    case "squad_assigned":
      return { face, text: <>{who} {t("assigned")} <Id>{task?.identifier}</Id> {task?.title} {t("to {squad}", { squad: String(data.squad ?? squad.name) })}</>, sub: null };
    case "squad_dispatched":
      return { face, text: <>{who} {t("@mentioned")} {names((data.members as unknown as string[]) ?? [], t)} {t("on")} <Id>{task?.identifier}</Id></>, sub: null };
    case "squad_part_done":
      return { face, text: <>{who} {t("finished its part of")} <Id>{task?.identifier}</Id></>, sub: data.summary || null };
    case "squad_leader_woke":
      return { face, text: <>{who} {t("woke up on")} <Id>{task?.identifier}</Id> {task?.title}</>, sub: data.note || null };
    case "squad_to_review":
      return { face, text: <>{who} {t("moved")} <Id>{task?.identifier}</Id> {task?.title} {t("to review")}</>, sub: data.reviewerId ? t("Reviewer: {name}", { name: data.reviewerId === viewerId ? t("you") : String(data.reviewerName ?? "") }) : null };
    case "squad_handoff_limit": {
      const notified = youManage ? t("Back with {leader}; you were notified.", { leader: squad.leader.name })
        : t("Back with {leader}; {manager} was notified.", { leader: squad.leader.name, manager: squad.leader.managerName ?? t("its manager") });
      return {
        face: <span className="grid size-7 place-items-center rounded-full bg-surface text-muted shadow-[inset_0_0_0_1px_var(--color-border)]"><OctagonPause size={14} /></span>,
        text: <>{t("Handoff limit reached on")} <Id>{task?.identifier}</Id> {task?.title}</>,
        sub: `${data.detail ?? ""} ${notified}`.trim(),
      };
    }
    case "setup_created": return { face, text: <>{who} {t("set up {squad}", { squad: squad.name })}</>, sub: null };
    case "setup_renamed": return { face, text: <>{who} {t("renamed the squad to")} <b className="font-semibold">{data.to}</b></>, sub: data.from ? t("Was: {value}", { value: data.from }) : null };
    case "setup_leader": return { face, text: <>{who} {t("changed the leader")}</>, sub: null };
    case "setup_instructions": return { face, text: <>{who} {t("changed the squad instructions")}</>, sub: data.note || null };
    case "setup_member_added": return { face, text: <>{who} {t("added")} <b className="font-semibold">{data.name}</b> {t("to {squad}", { squad: squad.name })}</>, sub: data.role ? t("Role: {role}", { role: lowerFirst(data.role) }) : null };
    case "setup_member_removed": return { face, text: <>{who} {t("removed")} <b className="font-semibold">{data.name}</b> {t("from {squad}", { squad: squad.name })}</>, sub: null };
    case "setup_member_role": return { face, text: <>{who} {t("changed what")} <b className="font-semibold">{data.name}</b> {t("does")}</>, sub: data.role ? t("Role: {role}", { role: lowerFirst(data.role) }) : null };
    default: return { face, text: <>{who} {event.type}</>, sub: null };
  }
}

function SquadActivity({ data, viewerId, filter }: { data: SquadPageData; viewerId: string; filter: ActivityFilter }) {
  const t = useT();
  const now = useMemo(() => new Date(), []);
  const events = data.activity.filter((event) => filter === "all" || activityKind(event.type) === filter);
  if (!events.length) return <p className="px-5 py-6 text-small text-faint">{t("Nothing yet.")}</p>;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const day = (at: string) => {
    const date = new Date(at);
    if (sameDay(date, now)) return t("Today");
    if (sameDay(date, yesterday)) return t("Yesterday");
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  };
  const groups: { label: string; events: SquadEvent[] }[] = [];
  for (const event of events) {
    const label = day(event.createdAt);
    if (groups.at(-1)?.label !== label) groups.push({ label, events: [] });
    groups.at(-1)!.events.push(event);
  }
  return (
    <div className="flex flex-col px-5 pt-2" data-squad-activity>
      {groups.map((group) => (
        <div key={group.label}>
          <div className="mt-3 mb-1.5 text-small text-faint">{group.label}</div>
          {group.events.map((event) => {
            const row = eventRow(event, data.squad, viewerId, t);
            return (
              <div key={event.id} className="grid grid-cols-[28px_minmax(0,1fr)_auto] items-start gap-x-3 py-[7px] text-body leading-[1.55]" data-squad-event={event.type}>
                {row.face}
                <div className="pt-[3px]">{row.text}{row.sub && <span className="block text-small text-faint">{row.sub}</span>}</div>
                <span className="text-small leading-7 text-faint">{new Date(event.createdAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function SideCard({ data, viewerId }: { data: SquadPageData; viewerId: string }) {
  const t = useT();
  const { squad } = data;
  const managed = (name: string | null, id?: string | null) => (id && id === viewerId ? t("managed by you") : name ? t("managed by {name}", { name }) : t("no manager"));
  const row = (face: ReactNode, name: string, line: string, key: string, index: number) => (
    <div key={key} className={`grid grid-cols-[28px_minmax(0,1fr)] items-center gap-x-3 py-2 ${index ? "border-t border-border" : ""}`}>
      {face}
      <div className="min-w-0"><b className="block text-body font-medium">{name}</b><div className="text-small text-faint">{line}</div></div>
    </div>
  );
  return (
    <aside className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto rounded-xl border border-border bg-bg p-5 max-[600px]:overflow-visible max-[600px]:rounded-none max-[600px]:border-0 max-[600px]:border-t max-[600px]:px-4" data-squad-side>
      <div>
        <div className="mb-2 text-small text-faint">{t("Leader")}</div>
        {row(<AgentFace size={28} />, squad.leader.name, [t("Routes work and doesn’t do it"), managed(squad.leader.managerName, squad.leader.managerId)].join(" · "), "leader", 0)}
      </div>
      <div>
        <div className="mb-2 text-small text-faint">{t("Members · {n}", { n: squad.members.length })}</div>
        {squad.members.map((member, index) => row(
          <MemberFace kind={member.kind} name={member.name} avatar={member.avatar} size={28} />,
          member.name,
          member.kind === "agent" ? [member.roleNote, managed(member.managerName)].filter(Boolean).join(" · ") : member.roleNote,
          member.userId,
          index,
        ))}
        {!squad.members.length && <p className="m-0 text-small text-faint">{t("No members yet.")}</p>}
      </div>
      <div>
        <div className="mb-2 text-small text-faint">{t("Instructions")}</div>
        <div className="whitespace-pre-wrap rounded-[10px] border border-border bg-surface px-3 py-2.5 text-small leading-[1.7] text-muted">{squad.instructions || t("No instructions yet.")}</div>
      </div>
      <div>
        <div className="mb-2 text-small text-faint">{t("Handoffs")}</div>
        <dl className="m-0 grid grid-cols-[1fr_auto] gap-y-1.5 text-body">
          <dt className="text-muted">{t("Today")}</dt><dd className="m-0 text-right tabular-nums">{t("{n} of {limit}", { n: data.handoffsToday, limit: data.dailyLimit })}</dd>
          <dt className="text-muted">{t("Same two members")}</dt><dd className="m-0 text-right tabular-nums">{t("{n} rounds", { n: data.roundsLimit })}</dd>
        </dl>
      </div>
      <p className="m-0 text-small leading-[1.6] text-faint">{t("Personal agents can’t join a squad. A member can hand squad work to their own agent.")}</p>
    </aside>
  );
}

export function SquadPage({ workspaceId, viewerId, data, tab, projects }: {
  workspaceId: string;
  viewerId: string;
  data: SquadPageData;
  tab: "tasks" | "activity";
  /** Projects New task for squad can put the task in. */
  projects: { key: string; name: string }[];
}) {
  const t = useT();
  const { openIssueId } = useUI();
  const [editing, setEditing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [taskFilter, setTaskFilter] = useState<TaskFilter>("all");
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>("all");
  const { squad } = data;
  const base = `/${workspaceId}/team/squads/${squad.id}`;
  // With a task open, the task panel takes the side card's place (p22/02).
  const panelOpen = Boolean(openIssueId);
  const filterMenu = tab === "tasks" ? (
    <Menu align="right" width={200} ariaLabel={t("Filter tasks")} triggerClassName={`${FILTER_BTN} ${taskFilter === "all" ? "text-muted" : "bg-elevated text-text"}`}
      trigger={<><ListFilter />{taskFilter === "all" ? t("Filter") : t(TASK_FILTERS.find((item) => item.key === taskFilter)!.label)}</>}>
      {(close) => TASK_FILTERS.map((item) => <MenuItem key={item.key} active={taskFilter === item.key} onSelect={() => { setTaskFilter(item.key); close(); }}>{t(item.label)}</MenuItem>)}
    </Menu>
  ) : (
    <Menu align="right" width={220} ariaLabel={t("Filter activity")} triggerClassName={`${FILTER_BTN} ${activityFilter === "all" ? "text-muted" : "bg-elevated text-text"}`}
      trigger={<><ListFilter />{activityFilter === "all" ? t("Filter") : t(ACTIVITY_FILTERS.find((item) => item.key === activityFilter)!.label)}</>}>
      {(close) => ACTIVITY_FILTERS.map((item) => <MenuItem key={item.key} active={activityFilter === item.key} onSelect={() => { setActivityFilter(item.key); close(); }}>{t(item.label)}</MenuItem>)}
    </Menu>
  );
  return (
    <div className="flex min-h-0 flex-1 gap-2 bg-surface max-[600px]:flex-col max-[600px]:gap-0 max-[600px]:overflow-y-auto max-[600px]:bg-bg" data-squad-page={squad.name}>
      {editing && <SquadSettingsDialog workspaceId={workspaceId} squad={squad} candidates={data.candidates} leaders={data.leaders} onClose={() => setEditing(false)} />}
      {creating && <NewSquadTaskDialog workspaceId={workspaceId} squad={squad} projects={projects} onClose={() => setCreating(false)} />}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-bg max-[600px]:flex-none max-[600px]:overflow-visible max-[600px]:rounded-none max-[600px]:border-0">
        <PageHead
          crumbs={[
            { label: t("Team"), href: `/${workspaceId}/team` },
            { label: t("Squads"), href: `/${workspaceId}/team?tab=squads` },
            { label: squad.name },
          ]}
          actions={panelOpen ? null : (
            <>
              {data.canEdit && <button type="button" onClick={() => setEditing(true)} className={GHOST_BTN} aria-label={t("Squad settings")}><Settings /><span className="max-[600px]:hidden">{t("Squad settings")}</span></button>}
              <button type="button" onClick={() => setCreating(true)} className={`${PRIMARY_BTN} ml-1`} aria-label={t("New task for squad")}><Plus /><span className="max-[600px]:hidden">{t("New task for squad")}</span></button>
            </>
          )}
          tabs={[
            { label: t("Tasks"), href: base, on: tab === "tasks" },
            { label: t("Activity"), href: `${base}?tab=activity`, on: tab === "activity" },
          ]}
          tabsRight={panelOpen ? null : filterMenu}
        />
        <div className="min-h-0 flex-1 overflow-y-auto">
          {tab === "tasks" ? <SquadTasks tasks={data.tasks} viewerId={viewerId} filter={taskFilter} /> : <SquadActivity data={data} viewerId={viewerId} filter={activityFilter} />}
        </div>
      </section>
      {!panelOpen && (
        <div className="flex min-h-0 w-[400px] shrink-0 flex-col max-[600px]:w-full max-[600px]:flex-none">
          <SideCard data={data} viewerId={viewerId} />
        </div>
      )}
    </div>
  );
}

// --- Squad settings (p22/03, p22/04), also New squad -------------------------------

type Draft = { name: string; description: string; leaderAgentId: string; instructions: string; dailyLimit: number; members: { userId: string; roleNote: string }[] };

function AddMember({ candidates, chosen, leaderUserId, onToggle }: {
  candidates: SquadCandidate[];
  chosen: Set<string>;
  leaderUserId: string | null;
  onToggle: (candidate: SquadCandidate) => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const match = (candidate: SquadCandidate) => candidate.userId !== leaderUserId && (!needle || candidate.name.toLowerCase().includes(needle));
  const agents = candidates.filter((candidate) => candidate.kind === "agent" && match(candidate));
  const people = candidates.filter((candidate) => candidate.kind === "person" && match(candidate)).sort((a, b) => a.name.localeCompare(b.name));
  const personal = candidates.filter((candidate) => candidate.kind === "personal" && match(candidate));
  const head = (label: string) => <div className="px-2 pt-1.5 pb-1 text-small text-faint">{label}</div>;
  const rule = <div className="-mx-1.5 my-1.5 h-px bg-border" />;
  // The menu puts focus on its content when it opens; move it to the search after that, so typing filters.
  const [search, setSearch] = useState<HTMLInputElement | null>(null);
  const focusSearch = useCallback((input: HTMLInputElement | null) => { setSearch(input); if (input) requestAnimationFrame(() => input.focus()); }, []);
  // A letter typed while a row has focus goes to the search instead of the menu's typeahead.
  const typeIntoSearch = (event: KeyboardEvent) => {
    if (!search || event.target === search || event.key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    setQuery((current) => current + event.key);
    search.focus();
  };
  // A menu layer above the dialog, so the list can reach past the dialog's bottom edge (p22/04).
  return (
    <Menu width={320} ariaLabel={t("Add member")} onOpenChange={(open) => { if (!open) setQuery(""); }}
      triggerClassName="inline-flex h-8 items-center gap-1.5 text-small text-muted hover:text-text [&>svg]:size-3.5" trigger={<><Plus />{t("Add member")}</>}>
      {() => (
        <div data-add-member onKeyDownCapture={typeIntoSearch}>
          <label className="-mx-1.5 -mt-1.5 mb-1.5 flex h-9 items-center gap-2 border-b border-border px-3.5 text-faint">
            <Search size={14} aria-hidden />
            <input ref={focusSearch} value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key !== "Escape") event.stopPropagation(); }}
              placeholder={t("Add a shared agent or a person")} className="min-w-0 flex-1 bg-transparent text-body text-text outline-none placeholder:text-faint" />
          </label>
          {agents.length > 0 && <>{head(t("Shared agents"))}{agents.map((candidate) => (
            <MenuItem key={candidate.userId} active={chosen.has(candidate.userId)} onSelect={() => onToggle(candidate)}><AgentFace size={20} />{candidate.name}</MenuItem>
          ))}</>}
          {people.length > 0 && <>{agents.length > 0 && rule}{head(t("People"))}{people.map((candidate) => (
            <MenuItem key={candidate.userId} active={chosen.has(candidate.userId)} onSelect={() => onToggle(candidate)}>
              <AssigneeAvatar displayName={candidate.name} avatar={candidate.avatar} size={20} />{candidate.name}
            </MenuItem>
          ))}</>}
          {personal.map((candidate) => (
            <div key={candidate.userId}>
              {rule}
              <MenuItem disabled onSelect={() => {}}><AgentFace size={20} />{t("My agent")}<span className="ml-auto text-small text-faint">{t("Personal agents can’t join")}</span></MenuItem>
            </div>
          ))}
          {!agents.length && !people.length && !personal.length && <p className="m-0 px-2 py-1.5 text-small text-faint">{t("No one matches.")}</p>}
        </div>
      )}
    </Menu>
  );
}

function SquadSettingsDialog({ workspaceId, squad, candidates, leaders, onClose }: {
  workspaceId: string;
  /** null: New squad. */
  squad: Squad | null;
  candidates: SquadCandidate[];
  leaders: { agentId: string; name: string }[];
  onClose: () => void;
}) {
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => squad
    ? { name: squad.name, description: squad.description, leaderAgentId: squad.leader.agentId, instructions: squad.instructions, dailyLimit: squad.dailyLimit ?? 20, members: squad.members.map((member) => ({ userId: member.userId, roleNote: member.roleNote })) }
    : { name: "", description: "", leaderAgentId: leaders[0]?.agentId ?? "", instructions: "", dailyLimit: 20, members: [] });
  const leaderName = leaders.find((leader) => leader.agentId === draft.leaderAgentId)?.name ?? t("Choose a leader");
  const leaderUserId = candidates.find((candidate) => candidate.agentId === draft.leaderAgentId)?.userId ?? null;
  const byId = new Map(candidates.map((candidate) => [candidate.userId, candidate]));
  const chosen = new Set(draft.members.map((member) => member.userId));
  const toggle = (candidate: SquadCandidate) => setDraft((current) => ({
    ...current,
    members: chosen.has(candidate.userId) ? current.members.filter((member) => member.userId !== candidate.userId) : [...current.members, { userId: candidate.userId, roleNote: "" }],
  }));
  const save = () => start(async () => {
    const input = { ...draft, members: draft.members.filter((member) => member.userId !== leaderUserId) };
    const result = squad ? await updateSquadAction(workspaceId, squad.id, input) : await createSquadAction(workspaceId, input);
    if (!result.ok) { setError(result.error); return; }
    onClose();
    if (!squad && result.data) router.push(`/${workspaceId}/team/squads/${(result.data as { id: string }).id}`);
    else router.refresh();
  });
  const remove = () => start(async () => {
    const result = await deleteSquadAction(workspaceId, squad!.id);
    if (!result.ok) { setError(result.error); return; }
    onClose();
    router.push(`/${workspaceId}/team?tab=squads`);
  });
  if (confirmDelete && squad) {
    return (
      <DialogFrame from={t("Delete squad · {name}", { name: squad.name })} onClose={() => setConfirmDelete(false)} width={440} top={150}
        footer={<><span className="flex-1" /><button type="button" onClick={() => setConfirmDelete(false)} className={GHOST_BTN}>{t("Cancel")}</button>
          <button type="button" disabled={pending} onClick={remove} className={`${PRIMARY_BTN} text-danger`}>{t("Delete squad")}</button></>}>
        <p className="m-0 text-body leading-[1.6] text-muted">{t("Its tasks stay where they are, without a squad. Runs already going finish; no new hand-offs start.")}</p>
        {error && <p className="m-0 text-small text-danger">{error}</p>}
      </DialogFrame>
    );
  }
  return (
    <DialogFrame from={squad ? t("Squad settings") : t("New squad")} onClose={onClose} width={600} top={72}
      footer={(
        <>
          {squad && <button type="button" onClick={() => setConfirmDelete(true)} className={GHOST_BTN}><Trash2 />{t("Delete squad")}</button>}
          <span className="flex-1" />
          <button type="button" onClick={onClose} className={GHOST_BTN}>{t("Cancel")}</button>
          <button type="button" disabled={pending || !draft.name.trim() || !draft.leaderAgentId} onClick={save} className={PRIMARY_BTN}>{squad ? t("Save") : t("Create squad")}</button>
        </>
      )}>
      <div className="flex flex-col gap-3.5 pt-1" data-squad-settings>
        <label className="flex flex-col gap-1.5">
          <span className={LABEL}>{t("Name")}</span>
          <input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder={t("Core Squad")} className={FIELD} />
        </label>
        {!squad && (
          <label className="flex flex-col gap-1.5">
            <span className={LABEL}>{t("Description")}</span>
            <input value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} placeholder={t("What this squad works on")} className={FIELD} />
          </label>
        )}
        <div className="flex flex-col gap-1.5">
          <span className={LABEL}>{t("Leader")}</span>
          {leaders.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[9px] border border-border bg-surface px-3 py-2.5 text-small text-muted" data-squad-no-leader>
              <span>{t("Create a shared agent first — every squad needs one as its leader.")}</span>
              <button
                type="button"
                onClick={() => { onClose(); router.push(`/${workspaceId}/team?tab=agents`); }}
                className="inline-flex h-7 shrink-0 items-center rounded-md border border-border-strong bg-bg px-2.5 text-small font-medium text-text hover:bg-active"
              >
                {t("Go to Shared agents")}
              </button>
            </div>
          ) : (
            <Menu width={560} ariaLabel={t("Leader")} triggerClassName={`${FIELD} w-full text-left`} trigger={<><AgentFace size={20} />{leaderName}<span className="flex-1" /><ChevronDown size={14} className="text-faint" /></>}>
              {(close) => leaders.map((leader) => (
                <MenuItem key={leader.agentId} active={leader.agentId === draft.leaderAgentId} onSelect={() => { setDraft({ ...draft, leaderAgentId: leader.agentId }); close(); }}>
                  <AgentFace size={20} />{leader.name}
                </MenuItem>
              ))}
            </Menu>
          )}
          <span className={HINT}>{t("Only a shared agent can lead. The leader routes tasks with @mentions and never does the work itself.")}</span>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className={LABEL}>{t("Members")}</span>
          <div className="flex flex-col gap-1.5">
            {draft.members.filter((member) => member.userId !== leaderUserId).map((member) => {
              const candidate = byId.get(member.userId);
              if (!candidate) return null;
              return (
                <div key={member.userId} className="grid h-10 grid-cols-[20px_140px_minmax(0,1fr)_28px] items-center gap-2.5 border-b border-border text-body" data-squad-member={candidate.name}>
                  <MemberFace kind={candidate.kind} name={candidate.name} avatar={candidate.avatar} size={20} />
                  <span className="truncate">{candidate.name}</span>
                  <input value={member.roleNote} aria-label={t("What {name} does", { name: candidate.name })} placeholder={t("What this member does")}
                    onChange={(event) => setDraft({ ...draft, members: draft.members.map((entry) => (entry.userId === member.userId ? { ...entry, roleNote: event.target.value } : entry)) })}
                    className="h-[30px] min-w-0 rounded-[9px] border border-border bg-bg px-3 text-small text-text outline-none placeholder:text-faint focus:border-border-strong" />
                  <button type="button" aria-label={t("Remove {name}", { name: candidate.name })} onClick={() => toggle(candidate)} className={`${ICON_BTN} -mr-1.5`}><X size={16} /></button>
                </div>
              );
            })}
          </div>
          <AddMember candidates={candidates} chosen={chosen} leaderUserId={leaderUserId} onToggle={toggle} />
        </div>
        <label className="flex flex-col gap-1.5">
          <span className={LABEL}>{t("Instructions")}</span>
          <textarea value={draft.instructions} onChange={(event) => setDraft({ ...draft, instructions: event.target.value })} rows={2}
            placeholder={t("How the leader should split work between the members")}
            className="min-h-[76px] resize-none rounded-[9px] border border-border bg-bg px-3 py-2 text-body leading-[1.6] text-text outline-none [field-sizing:content] placeholder:text-faint focus:border-border-strong" />
          <span className={HINT}>{t("Added to every run in this squad, together with the task and its comments.")}</span>
        </label>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className={LABEL}>{t("Handoff limit")}</span>
            <label className="inline-flex items-center gap-1.5 text-small text-muted">
              <span>{t("Daily handoffs")}</span>
              <input
                type="number"
                min={1}
                max={500}
                value={draft.dailyLimit}
                onChange={(e) => setDraft({ ...draft, dailyLimit: Math.max(1, Math.min(500, Number(e.target.value) || 20)) })}
                className="h-7 w-20 rounded-lg border border-border bg-bg px-2 text-right text-small tabular-nums text-text focus:border-border-strong focus:outline-none"
              />
            </label>
          </div>
          <span className={`${HINT} leading-[1.5]`}>{t("3 rounds between the same two members, or 20 handoffs in 24 hours. Then the task goes back to the leader and {leader}’s manager is notified.", { leader: leaders.find((leader) => leader.agentId === draft.leaderAgentId)?.name ?? t("the leader") })}</span>
        </div>
        {error && <p className="m-0 text-small text-danger">{error}</p>}
      </div>
    </DialogFrame>
  );
}

// --- New task for squad -----------------------------------------------------------------

function NewSquadTaskDialog({ workspaceId, squad, projects, onClose }: { workspaceId: string; squad: Squad; projects: { key: string; name: string }[]; onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const { openIssue } = useUI();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [project, setProject] = useState(projects[0]?.key ?? "");
  const projectName = projects.find((item) => item.key === project)?.name ?? t("Choose a project");
  const create = () => start(async () => {
    const result = await newSquadTaskAction(workspaceId, squad.id, { title, description, project });
    if (!result.ok) { setError(result.error); return; }
    onClose();
    router.refresh();
    openIssue(result.data.id);
  });
  return (
    <DialogFrame from={t("New task for {squad}", { squad: squad.name })} onClose={onClose} width={560} top={90}
      footer={<><span className="flex-1 text-small text-faint">{t("Wakes {leader}, which hands the parts out.", { leader: squad.leader.name })}</span>
        <button type="button" onClick={onClose} className={GHOST_BTN}>{t("Cancel")}</button>
        <button type="button" disabled={pending || !title.trim() || !project} onClick={create} className={PRIMARY_BTN}>{t("Create task")}</button></>}>
      <div className="flex flex-col gap-3.5 pt-1" data-squad-new-task>
        <input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} placeholder={t("Task title")} aria-label={t("Task title")} className={FIELD} />
        <textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={3} placeholder={t("Add a description…")} aria-label={t("Description")}
          className="min-h-[76px] resize-none rounded-[9px] border border-border bg-bg px-3 py-2 text-body leading-[1.6] text-text outline-none [field-sizing:content] placeholder:text-faint focus:border-border-strong" />
        <div className="flex items-center gap-2">
          <span className={LABEL}>{t("Project")}</span>
          <Menu width={220} ariaLabel={t("Project")} triggerClassName="inline-flex h-[30px] items-center gap-1.5 rounded-lg border border-border px-2.5 text-small text-text hover:bg-active [&>svg]:size-3.5 [&>svg]:text-faint" trigger={<>{projectName}<ChevronDown /></>}>
            {(close) => projects.map((item) => <MenuItem key={item.key} active={item.key === project} onSelect={() => { setProject(item.key); close(); }}>{item.name}</MenuItem>)}
          </Menu>
        </div>
        {error && <p className="m-0 text-small text-danger">{error}</p>}
      </div>
    </DialogFrame>
  );
}

// --- a squad task's panel (p22/02) -----------------------------------------------------

/** The task's squad, reloaded when the task changes. */
export function useSquadOfTask(workspaceId: string, issueId: string, squadId: string | null, stamp: string | undefined): SquadOfTask | null {
  const [loaded, setLoaded] = useState<{ key: string; squad: SquadOfTask | null } | null>(null);
  const key = `${issueId}:${squadId}:${stamp}`;
  useEffect(() => {
    if (!squadId) return;
    let live = true;
    void squadOfTaskAction(workspaceId, issueId).then((result) => { if (live && result.ok) setLoaded({ key, squad: result.data }); });
    return () => { live = false; };
  }, [workspaceId, issueId, squadId, key]);
  // A task off its squad shows none at once; a reload keeps the last answer until the new one comes.
  return squadId && loaded?.key.startsWith(`${issueId}:${squadId}:`) ? loaded.squad : null;
}

/** Handoff limit reached: no run started, the task is back with the leader (p22/02). */
export function SquadLimitNotice({ squad, onReassign, onReply }: { squad: SquadOfTask; onReassign: () => void; onReply: (trigger: HTMLElement) => void }) {
  const t = useT();
  if (!squad.limit) return null;
  const why = squad.limit.youManage
    ? t("You were notified because you manage {leader}.", { leader: squad.leaderName })
    : t("{manager} was notified because they manage {leader}.", { manager: squad.limit.managerName ?? t("Its manager"), leader: squad.leaderName });
  return (
    <div className="flex flex-col gap-2 rounded-[10px] border border-border px-3.5 py-3" data-squad-limit>
      <div className="flex items-center gap-2 text-body font-medium"><OctagonPause size={15} className="text-[#f2994a]" />{t("Handoff limit reached")}</div>
      <p className="m-0 text-small leading-[1.6] text-muted">
        {squad.limit.detail} {t("No new run was started and the task is back with {leader}.", { leader: squad.leaderName })} {why}
      </p>
      <div className="mt-0.5 flex gap-2">
        <button type="button" onClick={onReassign} className={GHOST_BTN}><User />{t("Reassign")}</button>
        <button type="button" onClick={(event) => onReply(event.currentTarget)} className={GHOST_BTN}><MessageSquare />{t("Reply with a decision")}</button>
      </div>
    </div>
  );
}
