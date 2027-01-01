"use client";
import { useRouter } from "next/navigation";
import { Bot, Copy, Ellipsis, Lock, Pause, Play, Plus, Search, UserPlus } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { AssigneeAvatar } from "@/components/issue-table";
import { InviteDialog } from "@/components/invite-dialog";
import { useT } from "@/components/i18n-context";
import { Menu, MenuItem } from "@/components/menu";
import { ICON_BTN, PRIMARY_BTN, PageHead, type PageTab } from "@/components/ui/page-head";
import { ROLE_LABEL } from "@/lib/org/roles";
import type { TeamAgent, TeamOverview, TeamPerson } from "@/lib/org/team";
import type { JoinInvite } from "@/lib/issues";
import { EditAgentLoader } from "@/components/agent-page";
import { copyAgentSpecToMyAgentAction, setAgentAcceptingAction } from "@/app/agent-org-actions";
import { useUI } from "@/components/ui-context";
import { HARNESS_LABEL } from "@/lib/org/harness-labels";
import { SkillsTab } from "@/components/skills-view";
import type { SkillsList } from "@/lib/org/skill-page";
import { SquadFace, SquadsTab } from "@/components/squads-view";
import type { SquadCandidate } from "@/lib/org/squad-page";

/**
 * Team (Plan A minimalist 4-tab layout): Members (default), Shared agents, Skills, Activity.
 * Squads only appears in the tab bar if the workspace already has squads or is viewing the squads tab.
 */
export type TeamTab = "members" | "agents" | "squads" | "skills" | "activity";

/** The Team page tabs, shared by the lists and Activity. No noisy static counts. */
export function teamTabs(workspaceId: string, team: TeamOverview, tab: TeamTab, t: ReturnType<typeof useT>): PageTab[] {
  const base = `/${workspaceId}/team`;
  const tabs: PageTab[] = [
    { label: t("Members"), href: base, on: tab === "members" },
    { label: t("Shared agents"), href: `${base}?tab=agents`, on: tab === "agents" },
    { label: t("Skills"), href: `${base}?tab=skills`, on: tab === "skills" },
  ];
  if (team.squads.length > 0 || tab === "squads") {
    tabs.push({ label: t("Squads"), href: `${base}?tab=squads`, on: tab === "squads" });
  }
  tabs.push({ label: t("Activity"), href: `${base}?tab=activity`, on: tab === "activity" });
  return tabs;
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

function dayLabel(at: Date, now: Date, t: ReturnType<typeof useT>): string | null {
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(at, yesterday)) return t("Yesterday");
  if (!sameDay(at, now)) return at.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return null;
}

/** People: Now while online, then "2h ago", Yesterday, a date. */
function personLastActive(person: TeamPerson, now: Date, t: ReturnType<typeof useT>): string {
  if (person.online) return t("Now");
  if (!person.lastSeenAt) return "—";
  const at = new Date(person.lastSeenAt);
  const day = dayLabel(at, now, t);
  if (day) return day;
  const minutes = Math.max(1, Math.round((now.getTime() - at.getTime()) / 60_000));
  return minutes < 60 ? t("{n}m ago", { n: minutes }) : t("{n}h ago", { n: Math.floor(minutes / 60) });
}

// Team › Shared agents: face, name over how it runs, manager, optional squad, status, quick copy + menu.
const AGENT_GRID_WITH_SQUAD = "grid grid-cols-[28px_minmax(0,1fr)_160px_180px_120px_auto] items-center gap-3 rounded-lg px-3 max-[600px]:grid-cols-[28px_minmax(0,1fr)_auto] max-[600px]:gap-2.5 max-[600px]:px-2";
const AGENT_GRID_CLEAN = "grid grid-cols-[28px_minmax(0,1fr)_160px_130px_auto] items-center gap-3 rounded-lg px-3 max-[600px]:grid-cols-[28px_minmax(0,1fr)_auto] max-[600px]:gap-2.5 max-[600px]:px-2";

/** "Codex · on Alex’s Mac · 3 skills", "Built-in API agent · runs on the server · 2 skills". */
function agentLine(agent: TeamAgent, viewerId: string, serverMode: boolean, t: ReturnType<typeof useT>): string {
  const parts: string[] = [t(HARNESS_LABEL[agent.source === "api" ? "api" : agent.engine] ?? agent.engine)];
  if (agent.squad?.leader) parts.push(t("leads {squad}", { squad: agent.squad.name }));
  else if (agent.source === "api") parts.push(t("runs on the server"));
  else if (!serverMode) parts.push(t("on this computer"));
  else if (agent.managerId) {
    const device = agent.device ?? t("computer");
    parts.push(agent.managerId === viewerId ? t("on your {device}", { device }) : t("on {name}’s {device}", { name: (agent.managerName ?? "").split(/\s+/)[0], device }));
  }
  if (agent.skills) parts.push(agent.skills === 1 ? t("1 skill") : t("{n} skills", { n: agent.skills }));
  return parts.join(" · ");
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

export function TeamView({ workspaceId, viewerId, team, tab, invite, isAdmin, serverMode = false, skills, squadSetup }: {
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
  /** Team › Squads: who New squad can lead with and add. */
  squadSetup?: { candidates: SquadCandidate[]; leaders: { agentId: string; name: string }[]; canCreate: boolean };
}) {
  const t = useT();
  const { toast } = useUI();
  const router = useRouter();
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [inviting, setInviting] = useState(false);
  /** The agent in Edit agent; "" is New agent. */
  const [editing, setEditing] = useState<string | null>(null);
  const now = useMemo(() => new Date(), []);
  const tabs = teamTabs(workspaceId, team, tab, t);
  const needle = query.trim().toLowerCase();
  const people = team.people.filter((person) => !needle || person.displayName.toLowerCase().includes(needle) || (person.email ?? "").toLowerCase().includes(needle));
  const agents = team.agents.filter((agent) => !needle || agent.name.toLowerCase().includes(needle) || agent.description.toLowerCase().includes(needle));
  const anyAgentHasSquad = team.agents.some((agent) => Boolean(agent.squad));
  const agentGrid = anyAgentHasSquad ? AGENT_GRID_WITH_SQUAD : AGENT_GRID_CLEAN;

  const personRow = (person: TeamPerson) => (
    <div key={person.id} className={`${ROW} cursor-pointer hover:bg-active`} data-team-row="person"
      onClick={(event) => { if (!(event.target as HTMLElement).closest("button,[role=menu]")) router.push(`/${workspaceId}/people/${person.id}`); }}>
      <span className="flex min-w-0 items-center gap-3">
        <AssigneeAvatar displayName={person.displayName} avatar={person.avatar} size={32} />
        <span className="min-w-0">
          <span className="block truncate text-body text-text">{person.displayName}</span>
          <span className="block truncate text-meta text-faint">
            {person.email ?? ""}
            <span className="hidden max-[600px]:inline">
              {person.email ? ` · ${t(ROLE_LABEL[person.role])}` : t(ROLE_LABEL[person.role])}
            </span>
          </span>
        </span>
      </span>
      <span className={`${CELL} max-[600px]:hidden`}>{t(ROLE_LABEL[person.role])}</span>
      <span className={CELL}><Dot on={person.online} />{person.online ? t("Online") : t("Away")}</span>
      <span className={`${CELL} text-meta tabular-nums max-[600px]:hidden`}>{personLastActive(person, now, t)}</span>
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

  const sharedRow = (agent: TeamAgent) => (
    <div key={agent.id} className={`group ${agentGrid} min-h-[60px] cursor-pointer text-body hover:bg-surface`} data-team-row="agent"
      onClick={(event) => { if (!(event.target as HTMLElement).closest("button,[role=menu]")) router.push(`/${workspaceId}/team/agents/${agent.id}`); }}>
      <AgentFace size={28} />
      <span className="min-w-0">
        <span className="block truncate text-body text-text">{agent.name}</span>
        <span className="block truncate text-meta text-faint">{agentLine(agent, viewerId, serverMode, t)}</span>
        <span className="mt-0.5 hidden max-[600px]:flex"><AgentStatus agent={agent} t={t} /></span>
      </span>
      <span className="flex min-w-0 items-center gap-2 whitespace-nowrap text-small text-muted max-[600px]:hidden">
        {agent.managerId
          ? <><AssigneeAvatar displayName={agent.managerName ?? ""} avatar={agent.managerAvatar} size={20} /><span className="truncate">{agent.managerId === viewerId ? t("You") : agent.managerName}</span></>
          : <span className="text-faint">{t("No manager")}</span>}
      </span>
      {anyAgentHasSquad && (
        agent.squad
          ? <span className="flex min-w-0 items-center gap-2 whitespace-nowrap text-small text-muted max-[600px]:hidden"><SquadFace size={20} /><span className="truncate">{agent.squad.leader ? t("{squad} · leader", { squad: agent.squad.name }) : agent.squad.name}</span></span>
          : <span className="truncate text-small text-faint max-[600px]:hidden">—</span>
      )}
      <span className="max-[600px]:hidden"><AgentStatus agent={agent} t={t} /></span>
      <span className="flex items-center justify-end gap-1">
        <button
          type="button"
          onClick={() => {
            void copyAgentSpecToMyAgentAction(workspaceId, agent.id).then((res) => {
              if (!res.ok) toast(t(res.error));
              else toast(t("Copied to My agent"));
            });
          }}
          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-caption text-muted opacity-0 transition-opacity hover:bg-elevated hover:text-text focus-visible:opacity-100 group-hover:opacity-100 max-[600px]:hidden"
        >
          <Copy size={12} aria-hidden />
          {t("Copy to My agent")}
        </button>
        <RowMenu label={t("More for {name}", { name: agent.name })}>
          {(close) => (
            <>
              <MenuItem onSelect={() => { close(); router.push(`/${workspaceId}/team/agents/${agent.id}`); }}>{t("Open")}</MenuItem>
              <MenuItem onSelect={() => {
                close();
                void copyAgentSpecToMyAgentAction(workspaceId, agent.id).then((res) => {
                  if (!res.ok) toast(t(res.error));
                  else toast(t("Copied to My agent"));
                });
              }}><Copy size={13} aria-hidden />{t("Copy to My agent")}</MenuItem>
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
      </span>
    </div>
  );

  if (tab === "squads" && squadSetup) {
    return <SquadsTab workspaceId={workspaceId} tabs={tabs} squads={team.squads} candidates={squadSetup.candidates} leaders={squadSetup.leaders} canCreate={squadSetup.canCreate} />;
  }
  if (tab === "skills" && skills) return <SkillsTab workspaceId={workspaceId} viewerId={viewerId} tabs={tabs} data={skills} />;

  if (tab === "agents") {
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-team-view={tab}>
        {editing !== null && <EditAgentLoader workspaceId={workspaceId} viewerId={viewerId} agentId={editing} serverMode={serverMode} onClose={() => setEditing(null)} />}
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
              <div className={`${agentGrid} min-h-9 text-meta font-medium text-faint max-[600px]:hidden`} aria-hidden>
                <span /><span>{t("Shared agent")}</span><span>{t("Host")}</span>{anyAgentHasSquad && <span>{t("Squad")}</span>}<span>{t("Status")}</span><span />
              </div>
            )}
            {agents.map(sharedRow)}
            {agents.length === 0 && (
              <p className="px-3 py-8 text-small leading-relaxed text-faint">
                {needle
                  ? t("No matching shared agents.")
                  : t("No shared agents yet. Share an agent running on your computer so teammates can assign tasks to it or copy its skills to My agent.")}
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
