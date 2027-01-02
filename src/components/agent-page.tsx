"use client";

import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  BookOpen, ChevronDown, CircleCheck, CirclePause, CircleSlash, CircleX, Clock, Copy, Eye, ListFilter, LoaderCircle, Play, Plus, RotateCcw, Settings, User, X,
} from "lucide-react";
import { AssigneeAvatar } from "@/components/issue-table";
import { useT } from "@/components/i18n-context";
import { Menu, MenuItem } from "@/components/menu";
import { useUI } from "@/components/ui-context";
import { DialogFrame, Switch } from "@/components/ui/dialog-frame";
import { PageHead, PRIMARY_BTN } from "@/components/ui/page-head";
import {
  agentSetupAction, chooseManagerAction, copyAgentSpecToMyAgentAction, mountSkillAction, saveAgentAction, setAgentAcceptingAction, setSkillMountAction, type AgentDraft,
} from "@/app/agent-org-actions";
import type { AgentHistoryEntry } from "@/lib/org/agent-history";
import type { AgentRunRow, AgentSetup, RunnerPlace, SetupPerson } from "@/lib/org/agent-page";
import { HARNESS_LABEL } from "@/lib/org/harness-labels";

/**
 * A shared agent's page (design-final-20261204 p23/02, p23/03, p23/10): its runs or its setup
 * history on the left; on the right who manages it, where it runs, its mounted skills and its
 * instructions. Edit agent (p23/08) and Choose new manager (p23/09) open from here.
 */
type T = ReturnType<typeof useT>;

export const APPROVAL_LABEL: Record<string, string> = { ask: "Every write asks", auto: "Writes go through", full: "Full access" };
const APPROVALS = ["ask", "auto", "full"] as const;
const HARNESS_CHOICES = ["codex", "claude", "pi", "dsh", "opencode", "codebuddy", "agy"] as const;

const GHOST_BTN = "inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-small text-muted transition-colors hover:bg-active hover:text-text [&>svg]:size-3.5";
const FIELD_BASE = "flex h-9 min-w-0 items-center gap-2 rounded-[9px] border border-border bg-bg px-3 text-text outline-none focus:border-border-strong focus:shadow-[0_0_0_3px_var(--color-active)] [&>svg]:size-3.5 [&>svg]:text-faint";
const FIELD = `${FIELD_BASE} text-body`;
const LABEL = "text-small font-medium text-muted";
const HINT = "text-small text-faint";
const CHIP = "inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-bg px-[9px] text-small text-text [&>svg]:size-[13px] [&>svg]:text-muted";

const first = (name: string) => name.split(/\s+/)[0] || name;

/** "Alex’s Mac", "Your Mac", or "The server" for the built-in API agent. */
export function placeName(place: RunnerPlace | null, ownerName: string | null, viewerId: string, t: T): string {
  if (!place) return t("The server");
  const device = place.device ?? t("computer");
  if (place.userId === viewerId) return t("Your {device}", { device });
  return t("{name}’s {device}", { name: first(ownerName ?? ""), device });
}

function minutes(ms: number | null): string {
  if (ms === null) return "—";
  const total = Math.max(1, Math.round(ms / 60_000));
  return total < 60 ? `${total}\u00A0min` : `${Math.floor(total / 60)}\u00A0h${total % 60 ? ` ${total % 60}\u00A0min` : ""}`;
}

function tokens(n: number | null): string {
  if (!n) return "—";
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}

type RunKind = "running" | "review" | "approved" | "changes" | "failed" | "paused" | "waiting" | "done" | "cancelled";

function runKind(run: AgentRunRow, paused: boolean): RunKind {
  if (run.status === "running") return "running";
  if (run.status === "queued") return paused ? "paused" : "waiting";
  if (run.status === "failed") return "failed";
  if (run.status === "cancelled") return "cancelled";
  if (run.reviewStatus === "pending") return "review";
  if (run.reviewStatus === "approved") return "approved";
  if (run.reviewStatus === "changes_requested") return "changes";
  return "done";
}

function RunStatus({ run, kind, viewerId, t }: { run: AgentRunRow; kind: RunKind; viewerId: string; t: T }) {
  const icon: Record<RunKind, ReactNode> = {
    running: <LoaderCircle className="text-[#f2c94c]" />,
    review: <Eye />,
    approved: <CircleCheck className="text-[#4cb782]" />,
    changes: <RotateCcw />,
    failed: <CircleX className="text-[#d93025]" />,
    paused: <CirclePause className="text-[#f2994a]" />,
    waiting: <Clock />,
    done: <CircleCheck className="text-[#4cb782]" />,
    cancelled: <CircleSlash />,
  };
  const reviewer = run.reviewer ? (run.reviewer.id === viewerId ? t("you") : first(run.reviewer.displayName)) : null;
  const text: Record<RunKind, string> = {
    running: t("Running"),
    review: t("Needs review"),
    approved: reviewer ? t("Approved by {name}", { name: reviewer }) : t("Approved"),
    changes: reviewer ? t("Changes asked by {name}", { name: reviewer }) : t("Changes asked"),
    failed: run.error ? t("Failed · {reason}", { reason: run.error }) : t("Failed"),
    paused: t("Not started · paused"),
    waiting: t("Waiting for its runner"),
    done: t("Done"),
    cancelled: t("Cancelled"),
  };
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap text-small text-muted [&>svg]:size-3.5 [&>svg]:shrink-0" title={text[kind]}>
      {icon[kind]}<span className="truncate">{text[kind]}</span>
    </span>
  );
}

const FILTERS: { key: "all" | RunKind; label: string }[] = [
  { key: "all", label: "All runs" },
  { key: "running", label: "Running" },
  { key: "review", label: "Needs review" },
  { key: "approved", label: "Approved" },
  { key: "failed", label: "Failed" },
  { key: "paused", label: "Not started" },
];

const RUN_GRID = "grid grid-cols-[72px_minmax(0,1fr)_150px_64px_56px] items-center gap-3 px-5 max-[600px]:grid-cols-[minmax(0,1fr)_auto] max-[600px]:gap-2 max-[600px]:px-4";

function RunsTable({ runs, paused, viewerId, filter }: { runs: AgentRunRow[]; paused: boolean; viewerId: string; filter: "all" | RunKind }) {
  const t = useT();
  const { openIssue, setComposerOpen } = useUI();
  const rows = runs.map((run) => ({ run, kind: runKind(run, paused) }))
    .filter(({ kind }) => filter === "all" || kind === filter || (filter === "paused" && kind === "waiting"));
  return (
    <div data-agent-runs>
      <div className={`${RUN_GRID} mb-1 h-9 border-b border-border text-meta font-medium text-faint max-[600px]:hidden`}>
        <span>{t("Task")}</span><span>{t("Title")}</span><span>{t("Run")}</span><span className="text-right">{t("Time")}</span><span className="text-right">{t("Tokens")}</span>
      </div>
      {rows.map(({ run, kind }) => (
        <button key={run.id} type="button" onClick={() => openIssue(run.issueId)} className={`${RUN_GRID} h-10 w-full text-left text-body hover:bg-active`} data-run-kind={kind}>
          <span className="font-mono text-meta tabular-nums text-faint max-[600px]:hidden">{run.identifier}</span>
          <span className="truncate">{run.title}</span>
          <RunStatus run={run} kind={kind} viewerId={viewerId} t={t} />
          <span className="whitespace-nowrap text-right text-small tabular-nums text-muted max-[600px]:hidden">{minutes(run.durationMs)}</span>
          <span className="whitespace-nowrap text-right text-small tabular-nums text-muted max-[600px]:hidden">{tokens(run.tokens)}</span>
        </button>
      ))}
      {rows.length === 0 && (
        <div className="flex flex-col items-start gap-3 px-5 py-6 max-[600px]:px-4">
          <p className="m-0 text-small text-faint">
            {runs.length ? t("No runs match this filter.") : t("No runs yet. Assign a task to this agent to start one.")}
          </p>
          {runs.length === 0 && (
            <button type="button" onClick={() => setComposerOpen(true)} className={PRIMARY_BTN}>
              <Plus aria-hidden />
              {t("Assign a task")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// --- Activity (p23/10) --------------------------------------------------------

type FeedRow = { id: string; actor: AgentHistoryEntry["actor"]; text: ReactNode; sub: string | null; at: string };

function feedRows(history: AgentHistoryEntry[], setup: AgentSetup, viewerId: string, t: T): FeedRow[] {
  const names = new Map(setup.people.map((person) => [person.id, person.displayName]));
  if (setup.formerManagerId && setup.agent.formerManagerName) names.set(setup.formerManagerId, setup.agent.formerManagerName);
  const who = (id: string | undefined) => (id === viewerId ? t("You") : (id && names.get(id)) || t("a former member"));
  const time = (at: string) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const harness = (engine: string | undefined) => t(HARNESS_LABEL[engine ?? ""] ?? engine ?? "");
  const b = (text: string) => <b className="font-semibold">{text}</b>;
  const rows: FeedRow[] = [];
  for (let index = 0; index < history.length; index++) {
    const entry = history[index];
    const data = entry.data;
    let text: ReactNode = null;
    let sub: string | null = null;
    switch (entry.kind) {
      case "created": {
        const place = setup.people.find((person) => person.id === entry.actor?.id)?.place ?? null;
        const where = data.source === "api" ? "" : place?.device ? ` ${t("on {place}", { place: placeName(place, entry.actor?.displayName ?? null, viewerId, t) })}` : "";
        text = <>{t("created {name}", { name: setup.agent.name })}</>;
        sub = `${harness(data.source === "api" ? "api" : data.engine)}${where} · ${t("managed by {name}", { name: entry.actor ? (entry.actor.id === viewerId ? t("you") : entry.actor.displayName) : "—" })}`;
        break;
      }
      case "renamed": text = <>{t("renamed it to")} {b(data.to ?? "")}</>; sub = data.from ? t("Was: {value}", { value: data.from }) : null; break;
      case "purpose": text = <>{t("changed the purpose")}</>; sub = data.to || null; break;
      case "harness": text = <>{t("changed the harness to")} <b className="font-semibold" translate={data.source === "api" ? undefined : "no"}>{harness(data.source === "api" ? "api" : data.to)}</b></>; sub = data.from ? t("Was: {value}", { value: harness(data.from) }) : null; break;
      case "model": text = <>{t("changed the model to")} <b className="font-semibold" translate={data.to ? "no" : undefined}>{data.to || t("Default model")}</b></>; sub = t("Was: {value}", { value: data.from || t("Default model") }); break;
      case "approval": text = <>{t("changed approval to")} {b(t(APPROVAL_LABEL[data.to ?? ""] ?? data.to ?? ""))}</>; sub = data.from ? t("Was: {value}", { value: t(APPROVAL_LABEL[data.from] ?? data.from) }) : null; break;
      case "instructions": text = <>{t("changed the instructions")}</>; sub = data.note || null; break;
      case "manager": text = <>{t("made {name} the manager", { name: who(data.to) })}</>; break;
      case "skill_on": text = <>{t("turned on")} {b(data.skill ?? "")}</>; sub = t("Used from runs that start after {time}", { time: time(entry.createdAt) }); break;
      case "skill_off": text = <>{t("turned off")} {b(data.skill ?? "")}</>; sub = t("Used from runs that start after {time}", { time: time(entry.createdAt) }); break;
      case "skill_unmounted": text = <>{t("took off")} {b(data.skill ?? "")}</>; break;
      case "skill_mounted": {
        // Skills mounted together (one save, one minute) read as one row: "mounted A and B".
        const skills = [data.skill ?? ""];
        while (index + 1 < history.length) {
          const next = history[index + 1];
          if (next.kind !== "skill_mounted" || next.actor?.id !== entry.actor?.id) break;
          if (Math.abs(new Date(entry.createdAt).getTime() - new Date(next.createdAt).getTime()) > 60_000) break;
          skills.push(next.data.skill ?? "");
          index++;
        }
        const parts: ReactNode[] = [];
        skills.forEach((skill, at) => {
          if (at > 0) parts.push(at === skills.length - 1 ? ` ${t("and")} ` : ", ");
          parts.push(<b key={at} className="font-semibold">{skill}</b>);
        });
        text = <>{t("mounted")} {parts}</>;
        break;
      }
    }
    rows.push({ id: entry.id, actor: entry.actor, text, sub, at: entry.createdAt });
  }
  return rows;
}

const CHANGE_FILTERS: { key: "all" | "skills" | "setup" | "manager"; label: string }[] = [
  { key: "all", label: "All changes" },
  { key: "skills", label: "Skills" },
  { key: "setup", label: "Setup" },
  { key: "manager", label: "Manager" },
];
type ChangeFilter = (typeof CHANGE_FILTERS)[number]["key"];

function changeKind(kind: AgentHistoryEntry["kind"]): Exclude<ChangeFilter, "all"> {
  if (kind.startsWith("skill_")) return "skills";
  return kind === "manager" ? "manager" : "setup";
}

function AgentActivity({ history, setup, viewerId, filter }: { history: AgentHistoryEntry[]; setup: AgentSetup; viewerId: string; filter: ChangeFilter }) {
  const t = useT();
  const now = useMemo(() => new Date(), []);
  const rows = feedRows(history.filter((entry) => filter === "all" || changeKind(entry.kind) === filter), setup, viewerId, t);
  const weekAgo = now.getTime() - 7 * 86_400_000;
  const groups: { label: string; rows: FeedRow[] }[] = [
    { label: t("This week"), rows: rows.filter((row) => new Date(row.at).getTime() >= weekAgo) },
    { label: t("Earlier"), rows: rows.filter((row) => new Date(row.at).getTime() < weekAgo) },
  ].filter((group) => group.rows.length);
  const when = (at: string) => {
    const date = new Date(at);
    return date.toDateString() === now.toDateString()
      ? date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
      : date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  };
  if (!rows.length) return <p className="px-5 py-6 text-small text-faint">{t("No changes yet.")}</p>;
  return (
    <div className="flex flex-col px-5 pt-2" data-agent-activity>
      {groups.map((group) => (
        <div key={group.label}>
          <div className="mt-3 mb-1.5 text-small text-faint">{group.label}</div>
          {group.rows.map((row) => (
            <div key={row.id} className="grid grid-cols-[28px_minmax(0,1fr)_auto] items-start gap-x-3 py-[7px] text-body leading-[1.55]">
              {row.actor
                ? <AssigneeAvatar displayName={row.actor.displayName} avatar={row.actor.avatar} size={28} />
                : <span className="grid size-7 place-items-center rounded-full bg-surface text-muted shadow-[inset_0_0_0_1px_var(--color-border)]"><User size={14} /></span>}
              <div className="pt-[3px]">
                <b className="font-semibold">{row.actor ? (row.actor.id === viewerId ? t("You") : row.actor.displayName) : t("Someone")}</b>{" "}{row.text}
                {row.sub && <span className="block text-small text-faint">{row.sub}</span>}
              </div>
              <span className="pt-[3px] text-meta tabular-nums text-faint">{when(row.at)}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// --- the side card ------------------------------------------------------------

function SideCard({ workspaceId, setup, viewerId, serverMode }: { workspaceId: string; setup: AgentSetup; viewerId: string; serverMode: boolean }) {
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const { agent } = setup;
  const off = setup.mounts.filter((mount) => !mount.enabled).length;
  const mountedIds = new Set(setup.mounts.map((mount) => mount.id));
  const unmounted = setup.skills.filter((skill) => !mountedIds.has(skill.id));
  const model = setup.models.find((item) => item.slug === agent.model)?.label ?? agent.model;
  const harness = agent.source === "api" ? t("Built-in API agent") : `${t(HARNESS_LABEL[agent.engine] ?? agent.engine)}${model ? ` · ${model}` : ""}`;
  const ownerName = agent.managerName ?? agent.formerManagerName;
  const runsOn = agent.source === "api" ? t("The server") : !serverMode ? t("This computer") : placeName(setup.place, ownerName, viewerId, t);
  const offline = agent.source !== "api" && serverMode && setup.place && !setup.place.online;
  const act = (fn: () => Promise<{ ok: boolean; error?: string }>) => start(async () => {
    const result = await fn();
    if (!result.ok) setError(result.error ?? t("Something went wrong"));
    else { setError(null); router.refresh(); }
  });

  return (
    <aside className="flex min-h-0 flex-col gap-5 overflow-y-auto rounded-xl border border-border bg-bg p-5 max-[600px]:overflow-visible max-[600px]:rounded-none max-[600px]:border-0 max-[600px]:px-4 max-[600px]:pb-2" data-agent-side>
      <dl className="m-0 grid grid-cols-[96px_minmax(0,1fr)] items-center gap-y-2.5 text-body">
        <dt className="text-muted">{t("Manager")}</dt>
        <dd className="m-0 flex min-w-0 items-center gap-2">
          {agent.managerId
            ? <><AssigneeAvatar displayName={agent.managerName ?? ""} avatar={setup.people.find((person) => person.id === agent.managerId)?.avatar ?? null} size={20} /><span className="truncate">{agent.managerId === viewerId ? t("You") : agent.managerName}</span></>
            : <span className="text-muted">{agent.formerManagerName ? t("None · {name} left", { name: agent.formerManagerName }) : t("None")}</span>}
        </dd>
        <dt className="text-muted">{t("Harness")}</dt>
        <dd className="m-0 truncate" translate={agent.source === "api" ? undefined : "no"}>{harness}</dd>
        <dt className="text-muted">{t("Runs on")}</dt>
        <dd className={`m-0 truncate ${offline ? "text-muted" : ""}`}>{offline ? t("{place} · offline", { place: runsOn }) : runsOn}</dd>
        <dt className="text-muted">{t("Approval")}</dt><dd className="m-0">{t(APPROVAL_LABEL[agent.approval] ?? agent.approval)}</dd>
        {agent.managerId && (
          <>
            <dt className="text-muted">{t("Requests")}</dt>
            <dd className="m-0 flex items-center justify-between gap-2">
              <span className="truncate">{agent.enabled ? t("Accepting") : t("Paused")}</span>
              {agent.canManage && (
                <Switch
                  checked={agent.enabled}
                  disabled={pending}
                  label={t("Accept requests")}
                  onChange={(next) => act(() => setAgentAcceptingAction(workspaceId, agent.id, next))}
                />
              )}
            </dd>
          </>
        )}
        {agent.source !== "api" && (
          <>
            <dt className="text-muted">{t("Local files")}</dt>
            <dd className="m-0 text-small tabular-nums text-muted">
              {agent.sandboxReadonlyPaths.length > 0
                ? t("{n} read-only folders", { n: agent.sandboxReadonlyPaths.length })
                : t("Isolated folder only")}
            </dd>
          </>
        )}
      </dl>
      <div>
        <div className="mb-2 text-small tabular-nums text-faint">
          {setup.mounts.length ? (off ? t("Skills · {n} mounted, {off} off", { n: setup.mounts.length, off }) : t("Skills · {n} mounted", { n: setup.mounts.length })) : t("Skills")}
        </div>
        {setup.mounts.length > 0 && (
          <div className="space-y-1">
            {setup.mounts.map((mount) => (
              <div key={mount.id} className="-mx-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-surface">
                <div className="min-w-0">
                  <b className={`block truncate text-body font-medium ${mount.enabled ? "" : "text-muted"}`}>{mount.name}</b>
                  <div className="mt-0.5 truncate text-small text-faint">{mount.description}</div>
                </div>
                <Switch checked={mount.enabled} disabled={!agent.canManage || pending} label={t("Use {name}", { name: mount.name })}
                  onChange={(next) => act(() => setSkillMountAction(workspaceId, agent.id, mount.id, next))} />
              </div>
            ))}
          </div>
        )}
        {agent.canManage && (
          unmounted.length ? (
            <Menu width={260} ariaLabel={t("Mount a skill")} triggerClassName="inline-flex h-[30px] items-center gap-1.5 text-small text-muted hover:text-text [&>svg]:size-3.5" trigger={<><Plus />{t("Mount a skill")}</>}>
              {(close) => unmounted.map((skill) => (
                <MenuItem key={skill.id} onSelect={() => { close(); act(() => mountSkillAction(workspaceId, agent.id, skill.id)); }}>{skill.name}</MenuItem>
              ))}
            </Menu>
          ) : (
            <button type="button" onClick={() => router.push(`/${workspaceId}/team?tab=skills`)} className="inline-flex h-[30px] items-center gap-1.5 text-small text-muted hover:text-text [&>svg]:size-3.5"><Plus />{t("Mount a skill")}</button>
          )
        )}
        {error && <p className="m-0 mt-1 text-small text-[#d93025]">{error}</p>}
      </div>
      <div>
        <div className="mb-2 text-small text-faint">{t("Instructions")}</div>
        <div className="whitespace-pre-wrap rounded-[10px] border border-border bg-surface px-3 py-2.5 text-small leading-[1.58] text-muted">{agent.instructions || t("No instructions. Edit the agent to add some.")}</div>
      </div>
    </aside>
  );
}

// --- the page -----------------------------------------------------------------

export function AgentPage({ workspaceId, viewerId, setup, runs, total, history, tab, serverMode }: {
  workspaceId: string;
  viewerId: string;
  setup: AgentSetup;
  runs: AgentRunRow[];
  total: number;
  history: AgentHistoryEntry[];
  tab: "runs" | "activity";
  serverMode: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const { toast } = useUI();
  const [editing, setEditing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [copying, setCopying] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [filter, setFilter] = useState<"all" | RunKind>("all");
  const [changes, setChanges] = useState<ChangeFilter>("all");
  const { agent } = setup;
  const base = `/${workspaceId}/team/agents/${agent.id}`;
  const pausedNoManager = !agent.managerId;
  const pausedByHost = Boolean(agent.managerId && !agent.enabled);
  const paused = pausedNoManager || pausedByHost;
  const left = agent.managerLeftAt ? new Date(agent.managerLeftAt).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : null;
  const filterLabel = FILTERS.find((item) => item.key === filter)?.label ?? "All runs";

  const copySpec = async () => {
    setCopying(true);
    const res = await copyAgentSpecToMyAgentAction(workspaceId, agent.id);
    setCopying(false);
    if (!res.ok) toast(t(res.error));
    else toast(t("Copied to My agent"));
  };

  return (
    <div className="flex min-h-0 flex-1 gap-2 bg-surface max-[600px]:flex-col max-[600px]:gap-0 max-[600px]:overflow-y-auto max-[600px]:bg-bg" data-agent-page={agent.id}>
      {editing && <EditAgentDialog workspaceId={workspaceId} viewerId={viewerId} setup={setup} serverMode={serverMode} onClose={() => setEditing(false)} />}
      {choosing && <ChooseManagerDialog workspaceId={workspaceId} viewerId={viewerId} setup={setup} onClose={() => setChoosing(false)} />}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-bg max-[600px]:flex-none max-[600px]:overflow-visible max-[600px]:rounded-none max-[600px]:border-0">
        <PageHead
          crumbs={[
            { label: t("Team"), href: `/${workspaceId}/team` },
            { label: t("Shared agents"), href: `/${workspaceId}/team?tab=agents` },
            { label: agent.name },
          ]}
          actions={(
            <div className="flex items-center gap-1">
              <button type="button" disabled={copying} onClick={() => void copySpec()} data-testid="copy-agent-spec" className={GHOST_BTN}>
                <Copy />{t("Copy to My agent")}
              </button>
              {agent.canManage && !pausedNoManager && (
                <button type="button" onClick={() => setEditing(true)} className={GHOST_BTN}><Settings />{t("Edit agent")}</button>
              )}
            </div>
          )}
          tabs={[
            { label: t("Runs"), href: base, on: tab === "runs" },
            { label: t("Activity"), href: `${base}?tab=activity`, on: tab === "activity" },
          ]}
          tabsRight={tab === "runs" ? (
            <Menu align="right" width={180} ariaLabel={t("Filter runs")} triggerClassName={`inline-flex h-[26px] items-center gap-1.5 rounded-md px-2 text-small transition-colors hover:bg-active [&>svg]:size-3.5 ${filter === "all" ? "text-muted" : "bg-elevated text-text"}`}
              trigger={<><ListFilter />{filter === "all" ? t("Filter") : t(filterLabel)}</>}>
              {(close) => FILTERS.map((item) => (
                <MenuItem key={item.key} active={filter === item.key} onSelect={() => { setFilter(item.key); close(); }}>{t(item.label)}</MenuItem>
              ))}
            </Menu>
          ) : (
            <Menu align="right" width={180} ariaLabel={t("Filter changes")} triggerClassName={`inline-flex h-[26px] items-center gap-1.5 rounded-md px-2 text-small transition-colors hover:bg-active [&>svg]:size-3.5 ${changes === "all" ? "text-muted" : "bg-elevated text-text"}`}
              trigger={<><ListFilter />{changes === "all" ? t("Filter") : t(CHANGE_FILTERS.find((item) => item.key === changes)?.label ?? "")}</>}>
              {(close) => CHANGE_FILTERS.map((item) => (
                <MenuItem key={item.key} active={changes === item.key} onSelect={() => { setChanges(item.key); close(); }}>{t(item.label)}</MenuItem>
              ))}
            </Menu>
          )}
        />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="px-5 pt-4 pb-2 max-[600px]:px-4">
            <h1 className="m-0 text-title font-semibold text-text">{agent.name}</h1>
            {agent.description && <p className="mt-1 mb-0 text-small leading-relaxed text-muted">{agent.description}</p>}
          </div>
          {pausedNoManager && (
            <div className="mx-5 mt-3 mb-1 flex items-center gap-2.5 rounded-[10px] border border-border bg-surface px-3.5 py-3 text-body" data-agent-paused>
              <CirclePause size={16} className="shrink-0 text-[#f2994a]" />
              <div className="flex-1 leading-[1.55]">
                {t("{name} is paused", { name: agent.name })}
                <span className="block text-small text-muted">
                  {agent.formerManagerName && left
                    ? t("{person} left the workspace on {date}. {name} won’t start runs until the workspace owner or a co-admin picks a new manager. Tasks assigned to it wait.", { person: agent.formerManagerName, date: left, name: agent.name })
                    : t("{name} won’t start runs until the workspace owner or a co-admin picks a manager. Tasks assigned to it wait.", { name: agent.name })}
                </span>
              </div>
              {setup.isAdmin && <button type="button" onClick={() => setChoosing(true)} className={`${GHOST_BTN} [&>svg]:text-[#f2994a]`}><User />{t("Choose new manager")}</button>}
            </div>
          )}
          {pausedByHost && (
            <div className="mx-5 mt-3 mb-1 flex items-center gap-2.5 rounded-[10px] border border-border bg-surface px-3.5 py-3 text-body" data-agent-host-paused>
              <CirclePause size={16} className="shrink-0 text-[#f2994a]" />
              <div className="flex-1 leading-[1.55]">
                {t("{name} is not taking new requests right now", { name: agent.name })}
                <span className="block text-small text-muted">
                  {t("You can still copy its skills and instructions to My agent to run them on your own computer.")}
                </span>
              </div>
              {agent.canManage && (
                <button type="button" disabled={resuming} onClick={() => {
                  setResuming(true);
                  void setAgentAcceptingAction(workspaceId, agent.id, true).then((res) => {
                    setResuming(false);
                    if (!res.ok) toast(t(res.error));
                    else router.refresh();
                  });
                }} className={GHOST_BTN}>
                  <Play />{t("Resume requests")}
                </button>
              )}
            </div>
          )}
          {tab === "runs"
            ? <RunsTable runs={runs} paused={paused} viewerId={viewerId} filter={filter} />
            : <AgentActivity history={history} setup={setup} viewerId={viewerId} filter={changes} />}
        </div>
      </section>
      <div className="flex min-h-0 w-[400px] shrink-0 flex-col [&>aside]:flex-1 max-[600px]:order-first max-[600px]:w-full max-[600px]:flex-none">
        <SideCard workspaceId={workspaceId} setup={setup} viewerId={viewerId} serverMode={serverMode} />
      </div>
    </div>
  );
}

// --- Edit agent (p23/08), also New agent ----------------------------------------

function Select({ label, value, children, width = 260 }: { label: string; value: ReactNode; children: (close: () => void) => ReactNode; width?: number }) {
  return (
    <Menu width={width} ariaLabel={label} triggerClassName={`${FIELD} w-full text-left`} trigger={<>{value}<span className="flex-1" /><ChevronDown /></>}>
      {children}
    </Menu>
  );
}

/** Opens Edit agent for `agentId` from a list, loading its setup first; "" opens New agent. */
export function EditAgentLoader({ workspaceId, viewerId, agentId, serverMode, initialSkillId, onClose }: {
  workspaceId: string;
  viewerId: string;
  agentId: string;
  serverMode: boolean;
  initialSkillId?: string | null;
  onClose: (outcome?: { created?: boolean }) => void;
}) {
  const [setup, setSetup] = useState<AgentSetup | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useEffect(() => {
    let live = true;
    void agentSetupAction(workspaceId, agentId).then((result) => {
      if (!live) return;
      if (result.ok) setSetup(result.data);
      else onCloseRef.current();
    });
    return () => { live = false; };
  }, [workspaceId, agentId]);
  return setup ? (
    <EditAgentDialog
      workspaceId={workspaceId}
      viewerId={viewerId}
      setup={setup}
      serverMode={serverMode}
      initialSkillId={initialSkillId}
      onClose={onClose}
    />
  ) : null;
}

export function EditAgentDialog({ workspaceId, viewerId, setup, serverMode, initialSkillId, onClose }: {
  workspaceId: string;
  viewerId: string;
  setup: AgentSetup;
  serverMode: boolean;
  initialSkillId?: string | null;
  onClose: (outcome?: { created?: boolean }) => void;
}) {
  const t = useT();
  const router = useRouter();
  const { agent } = setup;
  const creating = !agent.id;
  const [name, setName] = useState(agent.name);
  const [description, setDescription] = useState(agent.description);
  const [source, setSource] = useState<"harness" | "api">(agent.source);
  const [engine, setEngine] = useState(agent.source === "api" ? "codex" : agent.engine);
  const [model, setModel] = useState(agent.model);
  const [approval, setApproval] = useState(agent.approval);
  const [instructions, setInstructions] = useState(agent.instructions);
  const [readonlyText, setReadonlyText] = useState((agent.sandboxReadonlyPaths ?? []).join("\n"));
  const [managerId, setManagerId] = useState<string | null>(agent.managerId);
  const [mounted, setMounted] = useState<string[]>(() => {
    const initial = setup.mounts.map((mount) => mount.id);
    if (
      creating &&
      initialSkillId &&
      setup.skills.some((skill) => skill.id === initialSkillId) &&
      !initial.includes(initialSkillId)
    ) {
      return [...initial, initialSkillId];
    }
    return initial;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const skillName = new Map([...setup.skills, ...setup.mounts].map((skill) => [skill.id, skill.name]));
  const manager = setup.people.find((person) => person.id === managerId) ?? null;
  const where = (person: SetupPerson | null) => (!serverMode ? t("this computer") : person ? placeName(person.place, person.displayName, viewerId, t).replace(/^Your /, "your ") : t("the manager’s computer"));
  const harnessText = (id: string) => (id === "api" ? t("Built-in API agent · on the server") : t("{harness} · on {place}", { harness: t(HARNESS_LABEL[id] ?? id), place: where(manager) }));
  const models = setup.models.some((item) => item.slug === model) || !model ? setup.models : [...setup.models, { slug: model, label: model }];
  const modelLabel = models.find((item) => item.slug === model)?.label ?? t("Default model");
  const chosen = source === "api" ? "api" : engine;

  const save = async () => {
    if (!name.trim()) { setError(t("Give the agent a name")); return; }
    setBusy(true);
    const before = setup.mounts.map((mount) => mount.id);
    const sandboxReadonlyPaths = readonlyText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const draft: AgentDraft = {
      name: name.trim(), description: description.trim(), source, engine: source === "api" ? "api" : engine, model, approval, instructions,
      sandboxReadonlyPaths,
      managerId, mount: mounted.filter((id) => !before.includes(id)), unmount: before.filter((id) => !mounted.includes(id)),
    };
    const result = await saveAgentAction(workspaceId, creating ? null : agent.id, draft);
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    if (creating) {
      onClose({ created: true });
      router.push(`/${workspaceId}/team/agents/${result.data.id}`);
    } else {
      onClose();
      router.refresh();
    }
  };

  return (
    <DialogFrame from={creating ? t("New agent") : t("Edit agent · {name}", { name: agent.name })} onClose={() => onClose()} width={600} top={56}
      footer={(
        <>
          <span className="text-small text-faint">{error ? <span className="text-[#d93025]">{error}</span> : creating ? t("Its first run starts when you assign it a task") : t("Changes apply to the next run")}</span>
          <span className="flex-1" />
          <button type="button" onClick={() => onClose()} className={GHOST_BTN}>{t("Cancel")}</button>
          <button type="button" disabled={busy || !name.trim()} onClick={() => void save()} className={PRIMARY_BTN}>{creating ? t("Create agent") : t("Save")}</button>
        </>
      )}>
      <div className="flex flex-col gap-3.5 pt-1" data-edit-agent>
        <div className="grid grid-cols-2 gap-3 max-[520px]:grid-cols-1">
          <label className="flex flex-col gap-1.5"><span className={LABEL}>{t("Name")}</span>
            <input value={name} onChange={(event) => setName(event.target.value)} className={FIELD} aria-label={t("Name")} autoFocus={creating} />
          </label>
          <div className="flex flex-col gap-1.5"><span className={LABEL}>{t("Manager")}</span>
            <Select label={t("Manager")} width={260} value={manager
              ? <><AssigneeAvatar displayName={manager.displayName} avatar={manager.avatar} size={20} /><span className="truncate">{manager.id === viewerId ? t("You") : manager.displayName}</span></>
              : <span className="text-faint">{t("No manager")}</span>}>
              {(close) => setup.people.filter((person) => setup.isAdmin || person.id === managerId).map((person) => (
                <MenuItem key={person.id} active={person.id === managerId} onSelect={() => { setManagerId(person.id); close(); }}>
                  <span className="flex items-center gap-2"><AssigneeAvatar displayName={person.displayName} avatar={person.avatar} size={18} />{person.id === viewerId ? t("You") : person.displayName}</span>
                </MenuItem>
              ))}
            </Select>
          </div>
        </div>
        <label className="flex flex-col gap-1.5"><span className={LABEL}>{t("Purpose")}</span>
          <input value={description} onChange={(event) => setDescription(event.target.value)} placeholder={t("What it’s for, in one line")} className={`${FIELD} placeholder:text-faint`} aria-label={t("Purpose")} />
        </label>
        <div className="grid grid-cols-2 gap-3 max-[520px]:grid-cols-1">
          <div className="flex flex-col gap-1.5"><span className={LABEL}>{t("Harness")}</span>
            <Select label={t("Harness")} width={310} value={<span className="truncate">{harnessText(chosen)}</span>}>
              {(close) => [...HARNESS_CHOICES, ...(setup.isAdmin || chosen === "api" ? ["api" as const] : [])].map((id) => {
                const installed = id === "api" || (setup.installedHarnesses ?? []).includes(id);
                const unavailable = !installed && (!serverMode || managerId === viewerId);
                return (
                  <MenuItem
                    key={id}
                    active={chosen === id}
                    disabled={unavailable && chosen !== id}
                    onSelect={() => {
                      if (id === "api") setSource("api"); else { setSource("harness"); setEngine(id); }
                      if (id !== chosen) setModel("");
                      close();
                    }}
                  >
                    <span className="min-w-0 flex-1 truncate">{harnessText(id)}</span>
                    {unavailable && <span className="shrink-0 text-small text-faint">{t("Not installed")}</span>}
                  </MenuItem>
                );
              })}
            </Select>
          </div>
          <div className="flex flex-col gap-1.5"><span className={LABEL}>{t("Model")}</span>
            <Select label={t("Model")} value={<span translate={model ? "no" : undefined} className="truncate">{modelLabel}</span>}>
              {(close) => (
                <>
                  <MenuItem active={!model} onSelect={() => { setModel(""); close(); }}>{t("Default model")}</MenuItem>
                  {(chosen === (agent.source === "api" ? "api" : agent.engine) ? models : []).map((item) => (
                    <MenuItem key={item.slug} active={item.slug === model} onSelect={() => { setModel(item.slug); close(); }}><span translate="no">{item.label}</span></MenuItem>
                  ))}
                </>
              )}
            </Select>
          </div>
        </div>
        {/* Antigravity's terms (section 6) forbid one person's plan serving other users. */}
        {chosen === "agy" && (
          <p className={`${HINT} max-w-[60ch] leading-[1.55]`} data-testid="agy-terms-note">
            {t("Antigravity's terms do not allow one person's plan to serve other people. A shared agent or automation on agy spends its manager's plan for everyone's tasks and can get that person's Antigravity access suspended.")}
          </p>
        )}
        <div className="flex flex-col gap-1.5"><span className={LABEL}>{t("Approval")}</span>
          <span className="inline-flex max-w-full flex-wrap gap-px self-start rounded-lg bg-elevated p-0.5" role="radiogroup" aria-label={t("Approval")}>
            {APPROVALS.map((key) => (
              <button key={key} type="button" role="radio" aria-checked={approval === key} onClick={() => setApproval(key)}
                className={`inline-flex h-[26px] items-center rounded-md px-2.5 text-small ${approval === key ? "bg-bg font-medium text-text shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-muted hover:text-text"}`}>
                {t(APPROVAL_LABEL[key])}
              </button>
            ))}
          </span>
        </div>
        <label className="flex flex-col gap-1.5"><span className={LABEL}>{t("Instructions")}</span>
          <textarea value={instructions} onChange={(event) => setInstructions(event.target.value)} rows={2} aria-label={t("Instructions")}
            placeholder={t("What it should always do or never do")}
            className={`${FIELD} h-auto min-h-16 resize-none items-start py-2 leading-[1.6] placeholder:text-faint`} />
          <span className={HINT}>{t("Written into the harness’s own instruction file for each run.")}</span>
        </label>
        {source !== "api" && (
          <label className="flex flex-col gap-1.5"><span className={LABEL}>{t("Read-only local folders (optional)")}</span>
            <textarea value={readonlyText} onChange={(event) => setReadonlyText(event.target.value)} rows={2} aria-label={t("Read-only local folders (optional)")}
              placeholder={t("/path/to/reference-data")}
              className={`${FIELD_BASE} h-auto min-h-14 resize-none items-start py-2 font-mono text-small leading-[1.6] placeholder:text-faint`} />
            <span className={HINT}>{t("One folder path per line. By default this agent runs in its own isolated folder and cannot access your other files.")}</span>
          </label>
        )}
        <div className="flex flex-col gap-1.5"><span className={LABEL}>{t("Skills")}</span>
          <div className="flex flex-wrap gap-1.5">
            {mounted.map((id) => (
              <span key={id} className={`${CHIP} max-w-full`}><BookOpen className="shrink-0" /><span className="truncate">{skillName.get(id) ?? id}</span>
                <button type="button" aria-label={t("Take off {name}", { name: skillName.get(id) ?? "" })} onClick={() => setMounted((list) => list.filter((item) => item !== id))} className="grid shrink-0 place-items-center text-muted hover:text-text"><X size={13} /></button>
              </span>
            ))}
            <Menu width={260} ariaLabel={t("Mount a skill")} triggerClassName={`${CHIP} border-dashed text-faint hover:text-text`} trigger={<><Plus />{t("Mount a skill")}</>}>
              {(close) => {
                const left = setup.skills.filter((skill) => !mounted.includes(skill.id));
                return left.length
                  ? left.map((skill) => <MenuItem key={skill.id} onSelect={() => { setMounted((list) => [...list, skill.id]); close(); }}>{skill.name}</MenuItem>)
                  : <div className="px-2 py-1.5 text-small text-faint">{t("Every skill is mounted. Add one under Team › Skills.")}</div>;
              }}
            </Menu>
          </div>
        </div>
      </div>
    </DialogFrame>
  );
}

// --- Choose new manager (p23/09) ----------------------------------------------

export function ChooseManagerDialog({ workspaceId, viewerId, setup, onClose }: { workspaceId: string; viewerId: string; setup: AgentSetup; onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const { agent } = setup;
  const engineReady = (person: SetupPerson) => agent.source === "api" || Boolean(person.place.harness && person.place.online);
  // People whose computer is online with the agent's harness come first, then those who already
  // manage an agent, then the rest in the order they joined; the first one is picked.
  const people = setup.people.filter((person) => person.id !== setup.formerManagerId)
    .map((person, index) => ({ person, index }))
    .sort((a, b) => Number(engineReady(b.person)) - Number(engineReady(a.person)) || Number(b.person.manages.length > 0) - Number(a.person.manages.length > 0) || a.index - b.index)
    .map(({ person }) => person);
  const [picked, setPicked] = useState(people[0]?.id ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const person = people.find((item) => item.id === picked) ?? null;
  const former = setup.formerManagerId && setup.place ? placeName(setup.place, agent.formerManagerName, viewerId, t) : null;
  const runner = person && agent.source !== "api"
    ? person.place.harness
      ? <>{placeName(person.place, person.displayName, viewerId, t)} · <span translate="no">{person.place.harness}</span></>
      : t("{name} has no runner with {harness} yet", { name: person.id === viewerId ? t("You") : first(person.displayName), harness: t(HARNESS_LABEL[agent.engine] ?? agent.engine) })
    : null;

  const confirm = async () => {
    if (!picked) return;
    setBusy(true);
    const result = await chooseManagerAction(workspaceId, agent.id, picked);
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    onClose();
    router.refresh();
  };

  return (
    <DialogFrame from={t("Choose new manager · {name}", { name: agent.name })} onClose={onClose} width={480} top={150}
      footer={(
        <>
          <span className="text-small text-faint">
            {error ? <span className="text-[#d93025]">{error}</span> : setup.waiting === 1 ? t("1 waiting task starts after you confirm") : setup.waiting > 1 ? t("{n} waiting tasks start after you confirm", { n: setup.waiting }) : null}
          </span>
          <span className="flex-1" />
          <button type="button" onClick={onClose} className={GHOST_BTN}>{t("Cancel")}</button>
          <button type="button" disabled={busy || !picked} onClick={() => void confirm()} className={`${PRIMARY_BTN} disabled:opacity-50`}>{t("Make manager")}</button>
        </>
      )}>
      <div className="flex flex-col gap-3.5 pt-1" data-choose-manager>
        <p className="m-0 text-body leading-[1.6] text-muted">{t("The new manager reviews {name}’s runs and gets its failures. Only people can manage an agent.", { name: agent.name })}</p>
        <div className="rounded-[10px] border border-border p-1" role="listbox" aria-label={t("New manager")}>
          {people.map((item) => (
            <button key={item.id} type="button" role="option" aria-selected={item.id === picked} onClick={() => setPicked(item.id)}
              className={`flex h-9 w-full items-center gap-2.5 rounded-[7px] px-2 text-left text-body ${item.id === picked ? "bg-active" : "hover:bg-active"}`}>
              <AssigneeAvatar displayName={item.displayName} avatar={item.avatar} size={20} />
              {item.id === viewerId ? t("You") : item.displayName}
              {item.manages.length > 0 && <span className="ml-auto text-small text-faint">{t("Manages {names}", { names: item.manages.join(", ") })}</span>}
            </button>
          ))}
        </div>
        {runner && (
          <div className="flex flex-col gap-1.5"><span className={LABEL}>{t("Runs on")}</span>
            <span className={`${FIELD} ${person?.place.harness ? "" : "text-faint"}`}>{runner}<span className="flex-1" /><ChevronDown /></span>
            {former && <span className={HINT}>{t("{place} left with {name}. {agent} needs a runner the new manager controls.", { place: former, name: first(agent.formerManagerName ?? ""), agent: agent.name })}</span>}
          </div>
        )}
      </div>
    </DialogFrame>
  );
}
