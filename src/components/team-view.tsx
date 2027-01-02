"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { BookOpen, Bot, Ellipsis, Lock, Pause, Play, Plus, Search, UserPlus } from "lucide-react";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { AssigneeAvatar } from "@/components/issue-table";
import { InviteDialog } from "@/components/invite-dialog";
import { useLocale, useT } from "@/components/i18n-context";
import { Menu, MenuItem } from "@/components/menu";
import { ICON_BTN, PRIMARY_BTN, PageHead, type PageTab } from "@/components/ui/page-head";
import { ROLE_LABEL } from "@/lib/org/roles";
import type { TeamAgent, TeamOverview, TeamPerson } from "@/lib/org/team";
import type { JoinInvite } from "@/lib/issues";
import { EditAgentLoader } from "@/components/agent-page";
import { setAgentAcceptingAction } from "@/app/agent-org-actions";
import { useUI } from "@/components/ui-context";
import { HARNESS_LABEL } from "@/lib/org/harness-labels";
import { SkillsTab } from "@/components/skills-view";
import type { SkillsList } from "@/lib/org/skill-page";

/**
 * Team (Plan A minimalist 4-tab layout): Members (default), Shared agents, Skills, Activity.
 */
export type TeamTab = "members" | "agents" | "skills" | "activity";

/** The Team page tabs, shared by the lists and Activity. No noisy static counts. */
export function teamTabs(workspaceId: string, _team: TeamOverview, tab: TeamTab, t: ReturnType<typeof useT>): PageTab[] {
  const base = `/${workspaceId}/team`;
  return [
    { label: t("Members"), href: base, on: tab === "members" },
    { label: t("Shared agents"), href: `${base}?tab=agents`, on: tab === "agents" },
    { label: t("Skills"), href: `${base}?tab=skills`, on: tab === "skills" },
    { label: t("Activity"), href: `${base}?tab=activity`, on: tab === "activity" },
  ];
}

const GRID = "grid grid-cols-[minmax(0,1fr)_160px_130px_100px_30px] items-center gap-4 rounded-lg px-3 max-[600px]:grid-cols-[minmax(0,1fr)_auto_30px] max-[600px]:gap-2 max-[600px]:px-2";
const ROW = `${GRID} h-14 text-body`;
const CELL = "flex items-center gap-1.5 whitespace-nowrap text-small text-muted";

function Dot({ on }: { on: boolean }) {
  return on
    ? <i className="inline-block size-[7px] shrink-0 rounded-full bg-[#4cb782]" aria-hidden />
    : <i className="inline-block size-[7px] shrink-0 rounded-full border-[1.5px] border-border-strong" aria-hidden />;
}

/** The kit agent face: a rounded square with the bot glyph. */
export function AgentFace({ size = 32 }: { size?: number }) {
  const radius = size >= 32 ? 9 : size >= 28 ? 8 : size >= 20 ? 6 : 5;
  const glyph = size >= 32 ? 18 : size >= 28 ? 16 : size >= 20 ? 12 : 11;
  return (
    <span className="grid shrink-0 place-items-center bg-[#f4f0e8] text-[#4a2f2f] shadow-[0_0_0_1px_rgba(0,0,0,.06)]" style={{ width: size, height: size, borderRadius: radius }} aria-hidden>
      <Bot size={glyph} strokeWidth={1.75} />
    </span>
  );
}

function sameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function dayLabel(at: Date, now: Date, locale: string, t: ReturnType<typeof useT>): string | null {
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(at, yesterday)) return t("Yesterday");
  if (!sameDay(at, now)) return at.toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric" });
  return null;
}

/** People: Now while online, then "2h ago", Yesterday, a date. */
function personLastActive(person: TeamPerson, now: Date, locale: string, t: ReturnType<typeof useT>): string {
  if (person.online) return t("Now");
  if (!person.lastSeenAt) return "—";
  const at = new Date(person.lastSeenAt);
  const day = dayLabel(at, now, locale, t);
  if (day) return day;
  const minutes = Math.max(1, Math.round((now.getTime() - at.getTime()) / 60_000));
  return minutes < 60 ? t("{n}m ago", { n: minutes }) : t("{n}h ago", { n: Math.floor(minutes / 60) });
}

// Team › Shared agents: face, name & description, mounted skills, manager & compute host, status, menu.
const AGENT_GRID = "grid grid-cols-[28px_minmax(0,1.1fr)_minmax(0,1fr)_185px_112px_30px] items-center gap-3 rounded-lg px-3 max-[960px]:grid-cols-[28px_minmax(0,1fr)_175px_110px_30px] max-[600px]:grid-cols-[28px_minmax(0,1fr)_30px] max-[600px]:gap-2.5 max-[600px]:px-2";

/** "Codex · Your Mac", "Codex · Alex’s Mac", or "Built-in API · Server". */
function agentComputeLine(agent: TeamAgent, viewerId: string, serverMode: boolean, t: ReturnType<typeof useT>): string {
  const engine = agent.source === "api" ? t("Built-in API") : t(HARNESS_LABEL[agent.engine] ?? agent.engine);
  if (agent.source === "api") return `${engine} · ${t("Server")}`;
  if (!serverMode) return `${engine} · ${t("This computer")}`;
  if (agent.managerId) {
    const device = agent.device ?? t("computer");
    const where = agent.managerId === viewerId
      ? t("Your {device}", { device })
      : t("{name}’s {device}", { name: (agent.managerName ?? "").split(/\s+/)[0], device });
    return `${engine} · ${where}`;
  }
  return engine;
}

export function AgentStatus({ agent, t }: { agent: TeamAgent; t: ReturnType<typeof useT> }) {
  const [color, text] = !agent.managerId ? ["#f2994a", t("Paused · no manager")]
    : !agent.enabled ? ["#f2994a", t("Paused")]
    : agent.running ? ["#f2c94c", t("Running")]
    : agent.place === "runner-offline" ? ["#8a8f98", t("Host offline")]
    : ["#4cb782", t("Online")];
  return <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-small text-muted"><i className="inline-block size-[7px] rounded-full" style={{ background: color }} aria-hidden />{text}</span>;
}

function RowMenu({ label, children }: { label: string; children: (close: () => void) => ReactNode }) {
  return (
    <Menu align="right" width={200} ariaLabel={label} triggerClassName={`${ICON_BTN} justify-self-end`} trigger={<Ellipsis size={16} />}>
      {children}
    </Menu>
  );
}

export function TeamView({ workspaceId, viewerId, team, tab, invite, isAdmin, serverMode = false, skills }: {
  workspaceId: string;
  viewerId: string;
  team: TeamOverview;
  tab: TeamTab;
  invite: JoinInvite | null;
  /** The Owner or a Co-admin: invites by email and makes a new code. */
  isAdmin: boolean;
  /** Harness agents run on their manager's runner; locally they run on this computer. */
  serverMode?: boolean;
  /** Team › Skills: the library, this computer's skills and the agents to mount on. */
  skills?: SkillsList;
}) {
  const t = useT();
  const locale = useLocale();
  const { toast } = useUI();
  const router = useRouter();
  const searchParams = useSearchParams();
  const createParam = searchParams.get("createAgent");
  const skillParam = searchParams.get("skill");
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [inviting, setInviting] = useState(false);
  /** The agent in Edit agent; "" is New agent. */
  const [editing, setEditing] = useState<string | null>(null);
  const queryKey = tab === "agents" && createParam === "1" ? `1:${skillParam ?? ""}` : "";
  const [prevQueryKey, setPrevQueryKey] = useState(queryKey);
  const [dismissedQueryKey, setDismissedQueryKey] = useState("");
  if (prevQueryKey !== queryKey) {
    setPrevQueryKey(queryKey);
    if (dismissedQueryKey) setDismissedQueryKey("");
  }
  const openFromQuery = Boolean(queryKey) && dismissedQueryKey !== queryKey;
  const activeEditing = editing !== null ? editing : openFromQuery ? "" : null;
  const activeInitialSkillId = editing === null && openFromQuery ? skillParam : null;

  const handleCloseEdit = useCallback((outcome?: { created?: boolean }) => {
    setEditing(null);
    if (queryKey) setDismissedQueryKey(queryKey);
    if (!outcome?.created && (createParam || skillParam)) {
      router.replace(`/${workspaceId}/team?tab=agents`, { scroll: false });
    }
  }, [createParam, queryKey, router, skillParam, workspaceId]);

  const now = useMemo(() => new Date(), []);
  const tabs = teamTabs(workspaceId, team, tab, t);
  const needle = query.trim().toLowerCase();
  const people = team.people.filter((person) => !needle || person.displayName.toLowerCase().includes(needle) || (person.email ?? "").toLowerCase().includes(needle));
  const agents = team.agents.filter((agent) =>
    !needle
    || agent.name.toLowerCase().includes(needle)
    || agent.description.toLowerCase().includes(needle)
    || agent.skillItems.some((sk) => sk.name.toLowerCase().includes(needle))
  );

  const personRow = (person: TeamPerson) => (
    <div key={person.id} className={`${ROW} cursor-pointer hover:bg-active`} data-team-row="person"
      onClick={(event) => { if (!(event.target as HTMLElement).closest("button,[role=menu]")) router.push(`/${workspaceId}/people/${person.id}`); }}>
      <span className="flex min-w-0 items-center gap-3">
        <AssigneeAvatar displayName={person.displayName} avatar={person.avatar} size={32} />
        <span className="min-w-0">
          <span className="block truncate text-body text-text">{person.displayName}</span>
          <span className="mt-0.5 block truncate text-meta text-faint">
            {person.email ?? ""}
            <span className="hidden max-[600px]:inline">
              {person.email ? ` · ${t(ROLE_LABEL[person.role])}` : t(ROLE_LABEL[person.role])}
            </span>
          </span>
        </span>
      </span>
      <span className={`${CELL} max-[600px]:hidden`}>{t(ROLE_LABEL[person.role])}</span>
      <span className={CELL}><Dot on={person.online} />{person.online ? t("Online") : t("Away")}</span>
      <span className="flex items-center gap-1.5 whitespace-nowrap text-meta tabular-nums text-muted max-[600px]:hidden">{personLastActive(person, now, locale, t)}</span>
      <RowMenu label={t("More for {name}", { name: person.displayName })}>
        {() => (
          <>
            {person.email && <MenuItem onSelect={() => void navigator.clipboard?.writeText(person.email ?? "")}>{t("Copy email")}</MenuItem>}
            <MenuItem onSelect={() => router.push(`/${workspaceId}/people/${person.id}`)}>{t("Open profile")}</MenuItem>
            <MenuItem onSelect={() => router.push(`/${workspaceId}/settings#members`)}>{t("Manage members")}</MenuItem>
          </>
        )}
      </RowMenu>
    </div>
  );

  const renderSkillChips = (skillItems: TeamAgent["skillItems"]) => {
    if (skillItems.length === 0) return <span className="text-meta text-faint">—</span>;
    const shown = skillItems.slice(0, 3);
    const extra = skillItems.length - shown.length;
    return (
      <span className="flex flex-wrap items-center gap-1">
        {shown.map((sk) => (
          <Link
            key={sk.id}
            href={`/${workspaceId}/team/skills/${sk.id}`}
            onClick={(e) => e.stopPropagation()}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-bg px-2 text-meta text-muted transition-colors hover:border-border-strong hover:bg-active hover:text-text"
          >
            <BookOpen size={11} aria-hidden />
            <span className="max-w-[140px] truncate">{sk.name}</span>
          </Link>
        ))}
        {extra > 0 && (
          <span className="inline-flex h-6 items-center rounded-md border border-border bg-surface px-1.5 text-meta tabular-nums text-faint">
            +{extra}
          </span>
        )}
      </span>
    );
  };

  const sharedRow = (agent: TeamAgent) => {
    const compute = agentComputeLine(agent, viewerId, serverMode, t);
    const subtitle = agent.description.trim() || compute;
    return (
      <div key={agent.id} className={`group ${AGENT_GRID} min-h-[60px] cursor-pointer py-2 text-body hover:bg-surface`} data-team-row="agent"
        onClick={(event) => { if (!(event.target as HTMLElement).closest("button,a,[role=menu]")) router.push(`/${workspaceId}/team/agents/${agent.id}`); }}>
        <AgentFace size={28} />
        <span className="min-w-0">
          <span className="block truncate text-body text-text">{agent.name}</span>
          <span className="mt-0.5 block truncate text-meta text-faint">{subtitle}</span>
          <span className="mt-1 hidden items-center gap-2 max-[600px]:flex">
            <AgentStatus agent={agent} t={t} />
            {agent.description.trim() && <span className="truncate text-caption text-faint">{compute}</span>}
          </span>
          {agent.skillItems.length > 0 && (
            <span className="mt-1.5 hidden max-[960px]:flex">{renderSkillChips(agent.skillItems)}</span>
          )}
        </span>
        <span className="min-w-0 max-[960px]:hidden">
          {renderSkillChips(agent.skillItems)}
        </span>
        <span className="min-w-0 max-[600px]:hidden">
          <span className="flex min-w-0 items-center gap-2 whitespace-nowrap text-small text-muted">
            {agent.managerId
              ? <><AssigneeAvatar displayName={agent.managerName ?? ""} avatar={agent.managerAvatar} size={20} /><span className="truncate">{agent.managerId === viewerId ? t("You") : agent.managerName}</span></>
              : <span className="text-faint">{t("No manager")}</span>}
          </span>
          <span className="mt-0.5 block truncate text-caption text-faint">{compute}</span>
        </span>
        <span className="max-[600px]:hidden"><AgentStatus agent={agent} t={t} /></span>
        <RowMenu label={t("More for {name}", { name: agent.name })}>
          {(close) => (
            <>
              <MenuItem onSelect={() => { close(); router.push(`/${workspaceId}/team/agents/${agent.id}`); }}>{t("Open")}</MenuItem>
              {(isAdmin || agent.managerId === viewerId) && agent.managerId && (
                <MenuItem onSelect={() => {
                  close();
                  void setAgentAcceptingAction(workspaceId, agent.id, !agent.enabled).then((res) => {
                    if (!res.ok) toast(t(res.error));
                    else router.refresh();
                  });
                }}>
                  {agent.enabled ? <Pause size={13} aria-hidden /> : <Play size={13} aria-hidden />}
                  {agent.enabled ? t("Pause requests") : t("Resume requests")}
                </MenuItem>
              )}
              {(isAdmin || agent.managerId === viewerId) && agent.managerId && <MenuItem onSelect={() => { close(); setEditing(agent.id); }}>{t("Edit agent")}</MenuItem>}
            </>
          )}
        </RowMenu>
      </div>
    );
  };

  if (tab === "skills" && skills) return <SkillsTab workspaceId={workspaceId} viewerId={viewerId} tabs={tabs} data={skills} />;

  if (tab === "agents") {
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-team-view={tab}>
        {activeEditing !== null && (
          <EditAgentLoader
            workspaceId={workspaceId}
            viewerId={viewerId}
            agentId={activeEditing}
            serverMode={serverMode}
            initialSkillId={activeEditing === "" ? activeInitialSkillId : null}
            onClose={handleCloseEdit}
          />
        )}
        <PageHead
          title={t("Team")}
          tabs={tabs}
          actions={(
            <>
              {searching && (
                <input
                  autoFocus
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => { if (event.key === "Escape") { setQuery(""); setSearching(false); } }}
                  placeholder={t("Find a shared agent")}
                  aria-label={t("Find a shared agent")}
                  className="mr-1 h-[30px] w-52 max-[600px]:w-32 rounded-lg border border-border-strong bg-bg px-2.5 text-small text-text placeholder:text-faint focus:outline-none"
                />
              )}
              <button type="button" aria-label={t("Search shared agents")} aria-pressed={searching} onClick={() => { setSearching(!searching); setQuery(""); }} className={ICON_BTN}>
                <Search />
              </button>
              <button type="button" onClick={() => setEditing("")} className={`${PRIMARY_BTN} ml-1`}><Plus />{t("Share an agent")}</button>
            </>
          )}
        />
        <div className="min-h-0 flex-1 overflow-y-auto pb-6">
          <div className="max-w-[1160px] px-2 pt-2">
            {agents.length > 0 && (
              <div className={`${AGENT_GRID} min-h-9 text-meta font-medium text-faint max-[600px]:hidden`} aria-hidden>
                <span />
                <span>{t("Shared agent")}</span>
                <span className="max-[960px]:hidden">{t("Mounted skills")}</span>
                <span>{t("Host")}</span>
                <span>{t("Status")}</span>
                <span />
              </div>
            )}
            {agents.map(sharedRow)}
            {agents.length === 0 && (
              <p className="max-w-[58ch] px-3 py-8 text-small leading-relaxed text-faint">
                {needle
                  ? t("No matching shared agents.")
                  : t("No shared agents yet. Share an agent running on your computer so teammates can assign tasks to it.")}
              </p>
            )}
          </div>
          <div className="mx-5 my-3 flex max-w-[1160px] items-center gap-1.5 text-small text-faint">
            <Lock size={13} aria-hidden />{t("Personal agents stay private under My agent.")}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-team-view="members">
      {inviting && <InviteDialog workspaceId={workspaceId} isAdmin={isAdmin} invite={invite} onClose={() => setInviting(false)} />}
      <PageHead
        title={t("Team")}
        tabs={tabs}
        actions={(
          <>
            {searching && (
              <input
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Escape") { setQuery(""); setSearching(false); } }}
                placeholder={t("Find a member")}
                aria-label={t("Find a member")}
                className="mr-1 h-[30px] w-52 max-[600px]:w-32 rounded-lg border border-border-strong bg-bg px-2.5 text-small text-text placeholder:text-faint focus:outline-none"
              />
            )}
            <button type="button" aria-label={t("Search members")} aria-pressed={searching} onClick={() => { setSearching(!searching); setQuery(""); }} className={ICON_BTN}>
              <Search />
            </button>
            <button type="button" onClick={() => setInviting(true)} className={`${PRIMARY_BTN} ml-1`}>
              <UserPlus />{t("Invite teammates")}
            </button>
          </>
        )}
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pt-1 pb-6">
        <div className="max-w-[1160px]">
          <div className={`${GRID} h-9 text-meta font-medium text-faint max-[600px]:hidden`} aria-hidden>
            <span>{t("Name")}</span><span>{t("Role")}</span><span>{t("Status")}</span><span>{t("Last active")}</span><span />
          </div>
          {people.map(personRow)}
          {people.length === 0 && (
            <p className="px-3 py-6 text-small text-faint">{t("No matching members.")}</p>
          )}
        </div>
      </div>
    </div>
  );
}
