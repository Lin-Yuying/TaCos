"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown, Ellipsis, Lock, Plus, Sparkles, X } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Menu, MenuItem } from "@/components/menu";
import { createAgentAction, deleteAgentAction, setAgentManagerAction, updateAgentAction } from "@/app/agent-actions";
import { setSkillOnAgentAction } from "@/app/skill-actions";
import { AGENT_HARNESS_IDS } from "@/lib/ai-constants";
import { HARNESS_LABEL } from "@/lib/org/harness-labels";
import type { AgentView } from "@/lib/workspace-agents";
import type { TeamAgent } from "@/lib/org/team";
import type { Member, Project } from "@/lib/issues";
import { ICON_BTN } from "@/lib/page-chrome";
import { AssigneeAvatar } from "@/components/issue-table";
import { AgentFace, AgentStatus } from "@/components/team-view";
import { Segmented, SETTINGS_GHOST_BTN, SETTINGS_INPUT, SETTINGS_PRIMARY_BTN, SETTINGS_SELECT } from "@/components/settings-parts";
import { useUI } from "@/components/ui-context";
import { useT } from "@/components/i18n-context";

export type SkillChoice = { id: string; name: string; agentIds: string[] };

type Draft = {
  id: string | null;
  name: string;
  managerId: string;
  description: string;
  /** "api" or a harness id: the dialog's one Harness select covers both sources. */
  engine: string;
  model: string;
  approval: "ask" | "auto" | "full";
  skillIds: string[];
  projectIds: string[];
};

const APPROVAL_LABEL = { ask: "Every write asks", auto: "Writes go through", full: "Full access" } as const;
const ROW_GRID = "grid grid-cols-[28px_minmax(130px,1fr)_110px_116px_80px_28px] items-center gap-3";
const LABEL = "mb-1.5 block text-small text-faint";

/**
 * Settings › Shared agents (design-final p15/02–03): every shared agent with how it runs, its
 * manager, approval and status, and the New agent dialog. Personal agents are not listed here;
 * each member manages theirs under My agent.
 */
export function AgentSettingsSection({ workspaceId, viewerId, agents: initial, team, members, skills, projects, isAdmin, serverMode }: {
  workspaceId: string;
  viewerId: string;
  agents: AgentView[];
  team: TeamAgent[];
  members: Member[];
  skills: SkillChoice[];
  projects: Project[];
  isAdmin: boolean;
  serverMode: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const { confirm } = useUI();
  const [agents, setAgents] = useState(() => initial.filter((agent) => !agent.personal).sort((a, b) => a.name.localeCompare(b.name)));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const people = new Map(members.map((member) => [member.id, member]));
  const live = new Map(team.map((agent) => [agent.id, agent]));
  const projectName = new Map(projects.map((project) => [project.id, project.name]));

  /** "Codex · on Alex’s Mac · Core, Runner". */
  function line(agent: AgentView) {
    const info = live.get(agent.id);
    const parts: string[] = [t(HARNESS_LABEL[agent.source === "api" ? "api" : agent.engine] ?? agent.engine)];
    if (agent.source === "api") parts.push(t("runs on the server"));
    else if (!serverMode) parts.push(t("on this computer"));
    else if (agent.managerId) {
      const device = info?.device ?? t("computer");
      parts.push(agent.managerId === viewerId ? t("on your {device}", { device }) : t("on {name}’s {device}", { name: (agent.managerName ?? "").split(/\s+/)[0], device }));
    }
    const names = agent.projectIds.map((id) => projectName.get(id)).filter(Boolean);
    if (names.length) parts.push(names.join(", "));
    return parts.join(" · ");
  }

  function open(agent: AgentView | null) {
    setError(null);
    setDraft(agent
      ? { id: agent.id, name: agent.name, managerId: agent.managerId ?? viewerId, description: agent.description, engine: agent.source === "api" ? "api" : agent.engine, model: agent.model, approval: agent.approval, skillIds: skills.filter((skill) => skill.agentIds.includes(agent.id)).map((skill) => skill.id), projectIds: agent.projectIds }
      : { id: null, name: "", managerId: viewerId, description: "", engine: "codex", model: "", approval: "ask", skillIds: [], projectIds: [] });
  }

  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    setError(null);
    const input = { name: draft.name, description: draft.description, source: draft.engine === "api" ? "api" : "harness", engine: draft.engine, model: draft.model, approval: draft.approval, projectIds: draft.projectIds };
    const result = draft.id ? await updateAgentAction(workspaceId, draft.id, input) : await createAgentAction(workspaceId, input);
    if (!result.ok) {
      setBusy(false);
      setError(result.error);
      return;
    }
    let agent = result.data;
    const steps: Promise<{ ok: boolean; error?: string }>[] = [];
    const before = new Set(skills.filter((skill) => skill.agentIds.includes(agent.id)).map((skill) => skill.id));
    for (const id of draft.skillIds) if (!before.has(id)) steps.push(setSkillOnAgentAction(workspaceId, id, agent.id, true));
    for (const id of before) if (!draft.skillIds.includes(id)) steps.push(setSkillOnAgentAction(workspaceId, id, agent.id, false));
    const failed = (await Promise.all(steps)).find((step) => !step.ok);
    let managerError: string | null = null;
    if (draft.managerId !== agent.managerId) {
      const moved = await setAgentManagerAction(workspaceId, agent.id, draft.managerId);
      if (moved.ok) agent = moved.data;
      else managerError = moved.error;
    }
    setBusy(false);
    setAgents((rows) => [...rows.filter((row) => row.id !== agent.id), agent].sort((a, b) => a.name.localeCompare(b.name)));
    const problem = failed ? failed.error ?? "Could not save. Retry." : managerError;
    if (problem) {
      setError(problem);
      // A new agent exists now; further saves edit it rather than creating another.
      setDraft((current) => (current ? { ...current, id: agent.id } : current));
    } else setDraft(null);
    router.refresh();
  }

  async function toggle(agent: AgentView) {
    setError(null);
    const result = await updateAgentAction(workspaceId, agent.id, { enabled: !agent.enabled });
    if (!result.ok) return setError(result.error);
    setAgents((rows) => rows.map((row) => (row.id === result.data.id ? result.data : row)));
  }

  async function remove(agent: AgentView) {
    if (!(await confirm(t("Delete {name}?", { name: agent.name }), { body: t("Its tasks stay; they lose this assignee."), action: t("Delete") }))) return;
    setError(null);
    const result = await deleteAgentAction(workspaceId, agent.id);
    if (!result.ok) return setError(result.error);
    setAgents((rows) => rows.filter((row) => row.id !== agent.id));
    router.refresh();
  }

  const mine = agents.filter((agent) => agent.managerId === viewerId).map((agent) => agent.name);
  const chosen = draft ? skills.filter((skill) => draft.skillIds.includes(skill.id)) : [];
  const left = draft ? skills.filter((skill) => !draft.skillIds.includes(skill.id)) : [];

  return (
    <section data-testid="agent-settings">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="mb-1.5 text-title font-semibold">{t("Shared agents")}</h1>
          <p className="mb-7 max-w-[58ch] text-body leading-[1.58] text-muted">{isAdmin ? t("Shared agents are members of this workspace. Assign them a task or @ them in a comment; each run ends in review by a person.")
            : t("Shared agents are members of this workspace. Each one has a manager who answers for its work.")}</p>
        </div>
        {isAdmin && (
          <button type="button" onClick={() => open(null)} className={SETTINGS_PRIMARY_BTN} data-testid="agent-create"><Plus />{t("New agent")}</button>
        )}
      </div>
      {isAdmin ? (<>
      <div className={`${ROW_GRID} px-3 pb-2 text-meta font-medium text-faint`}>
        <span /><span className="truncate">{t("Agent")}</span><span className="truncate">{t("Managed by")}</span><span className="truncate">{t("Approval")}</span><span className="truncate">{t("Status")}</span><span />
      </div>
      {agents.length === 0 && <p className="px-3 py-3 text-body text-faint">{t("No shared agents yet.")}</p>}
      <div className="space-y-0.5">
      {agents.map((agent) => {
        const manager = agent.managerId ? people.get(agent.managerId) : undefined;
        const info = live.get(agent.id);
        return (
          <div key={agent.id} className={`${ROW_GRID} rounded-lg px-3 py-3 text-body transition-colors hover:bg-surface`} data-testid="agent-row" data-agent-id={agent.id}>
            <AgentFace size={28} />
            <div className="min-w-0">
              <Link href={`/${workspaceId}/team/agents/${agent.id}`} className="block truncate font-medium hover:underline">{agent.name}</Link>
              <div className="mt-0.5 truncate text-small text-faint" title={agent.availabilityHint ? t(agent.availabilityHint) : undefined}>{line(agent)}</div>
            </div>
            <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-small text-muted">
              {manager ? <><AssigneeAvatar displayName={manager.displayName} avatar={manager.avatar} size={20} /><span className="truncate">{manager.id === viewerId ? t("You") : manager.displayName}</span></>
                : <span className="text-faint">{t("No manager")}</span>}
            </span>
            <span className="whitespace-nowrap text-small text-muted">{t(APPROVAL_LABEL[agent.approval])}</span>
            {!agent.enabled ? (
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-small text-muted"><i className="inline-block size-[7px] rounded-full bg-[#8a8f98]" aria-hidden />{t("Off")}</span>
            ) : info ? <AgentStatus agent={info} t={t} /> : <span />}
            {agent.canManage ? (
              <Menu align="right" width={200} ariaLabel={t("More for {name}", { name: agent.name })} triggerClassName={`${ICON_BTN} -mr-1.5 justify-self-end`} trigger={<Ellipsis size={16} />}>
                {(close) => (
                  <>
                    <MenuItem onSelect={() => { close(); open(agent); }}>{t("Edit")}</MenuItem>
                    <MenuItem onSelect={() => { close(); void toggle(agent); }}>{agent.enabled ? t("Turn off") : t("Turn on")}</MenuItem>
                    <MenuItem danger onSelect={() => { close(); void remove(agent); }}>{t("Delete")}</MenuItem>
                  </>
                )}
              </Menu>
            ) : <span />}
          </div>
        );
      })}
      </div>
      <p className="mt-3.5 flex items-center gap-2 text-small text-faint"><Lock size={14} aria-hidden />{t("Personal agents are not listed. Each member manages their own under Personal › My agent.")}</p>
      </>) : (
        // design-final p19/05: a member sees who manages each agent; only their own has a menu.
        <div className="max-w-[640px]" data-testid="agent-member-view">
          <p className="mb-4 flex items-center gap-2.5 rounded-[10px] border border-border bg-surface px-3 py-2.5 text-body text-muted">
            <Lock size={15} className="shrink-0 text-faint" aria-hidden />
            <span>{t("Only an agent’s manager or a workspace admin can change it.")}{mine.length > 0 && <> {t("You manage {names}.", { names: mine.join(", ") })}</>}</span>
          </p>
          {agents.length === 0 && <p className="py-3 text-body text-faint">{t("No shared agents yet.")}</p>}
          <div className="space-y-0.5">
          {agents.map((agent) => (
            <div key={agent.id} className="grid grid-cols-[28px_1fr_auto] items-center gap-3 rounded-lg px-3 py-3 transition-colors hover:bg-surface" data-testid="agent-row" data-agent-id={agent.id}>
              <AgentFace size={28} />
              <div className="min-w-0">
                <Link href={`/${workspaceId}/team/agents/${agent.id}`} className="block truncate text-body font-medium hover:underline">{agent.name}</Link>
                <div className="mt-0.5 truncate text-small text-muted">
                  {line(agent)} · {agent.managerId === viewerId ? t("managed by you") : agent.managerName ? t("managed by {name}", { name: agent.managerName }) : t("No manager")}
                </div>
              </div>
              {agent.canManage ? (
                <Menu align="right" width={200} ariaLabel={t("More for {name}", { name: agent.name })} triggerClassName={`${ICON_BTN} -mr-1.5`} trigger={<Ellipsis size={16} />}>
                  {(close) => (
                    <>
                      <MenuItem onSelect={() => { close(); open(agent); }}>{t("Edit")}</MenuItem>
                      <MenuItem onSelect={() => { close(); void toggle(agent); }}>{agent.enabled ? t("Turn off") : t("Turn on")}</MenuItem>
                      <MenuItem danger onSelect={() => { close(); void remove(agent); }}>{t("Delete")}</MenuItem>
                    </>
                  )}
                </Menu>
              ) : (
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-small text-muted"><Lock size={13} className="text-faint" aria-hidden />{t("Manager or admin")}</span>
              )}
            </div>
          ))}
          </div>
        </div>
      )}
      {!draft && error && <p className="mt-2 text-small text-danger">{t(error)}</p>}

      {draft && (
        <Modal open onClose={() => setDraft(null)} title={draft.id ? t("Edit agent") : t("New agent")} className="!top-[72px] max-w-[580px]" bare>
          <div data-testid="agent-form">
            <div className="flex h-12 items-center gap-1.5 pl-5 pr-2.5">
              <h2 className="text-lead font-semibold text-text">{draft.id ? t("Edit agent") : t("New agent")}</h2>
              <button type="button" aria-label={t("Close")} onClick={() => setDraft(null)} className={`${ICON_BTN} ml-auto`}><X size={16} /></button>
            </div>
            <div className="flex flex-col gap-3.5 px-5 pb-4">
              <div className="grid grid-cols-2 gap-3">
                <label><span className={LABEL}>{t("Agent name")}</span>
                  <input autoFocus value={draft.name} maxLength={80} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder={t("e.g. Release Checker")} className={SETTINGS_INPUT} data-testid="agent-name" /></label>
                <label><span className={LABEL}>{t("Manager")}</span>
                  <select value={draft.managerId} onChange={(e) => setDraft({ ...draft, managerId: e.target.value })} className={SETTINGS_SELECT} data-testid="agent-manager">
                    {members.map((member) => <option key={member.id} value={member.id}>{member.id === viewerId ? t("You") : member.displayName}</option>)}
                  </select></label>
              </div>
              <label><span className={LABEL}>{t("Purpose")}</span>
                <input value={draft.description} maxLength={500} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder={t("What this agent is for")} className={SETTINGS_INPUT} data-testid="agent-purpose" /></label>
              <div className="grid grid-cols-2 gap-3">
                <label><span className={LABEL}>{t("Harness")}</span>
                  <select value={draft.engine} onChange={(e) => setDraft({ ...draft, engine: e.target.value, model: "" })} className={SETTINGS_SELECT} data-testid="agent-engine">
                    {AGENT_HARNESS_IDS.map((id) => <option key={id} value={id}>{t(HARNESS_LABEL[id] ?? id)} · {!serverMode ? t("on this computer") : draft.managerId === viewerId ? t("on your computer") : t("on {name}’s computer", { name: (people.get(draft.managerId)?.displayName ?? "").split(/\s+/)[0] })}</option>)}
                    <option value="api">{t("Built-in API agent")} · {t("runs on the server")}</option>
                  </select></label>
                <label><span className={LABEL}>{t("Default model")}</span>
                  <input value={draft.model} maxLength={200} onChange={(e) => setDraft({ ...draft, model: e.target.value })} placeholder={t("The harness default")} className={SETTINGS_INPUT} data-testid="agent-model" /></label>
              </div>
              <div>
                <span className={LABEL}>{t("Skills")}</span>
                <div className="flex flex-wrap gap-1.5">
                  {chosen.map((skill) => (
                    <span key={skill.id} className="inline-flex h-[26px] items-center gap-1.5 rounded-lg border border-border px-2 text-small" data-testid="agent-skill-chip">
                      <Sparkles size={13} className="text-faint" aria-hidden />{skill.name}
                      <button type="button" aria-label={t("Remove {name}", { name: skill.name })} onClick={() => setDraft({ ...draft, skillIds: draft.skillIds.filter((id) => id !== skill.id) })} className="text-faint hover:text-text"><X size={13} /></button>
                    </span>
                  ))}
                  {left.length > 0 ? (
                    <Menu width={240} ariaLabel={t("Add skill")} triggerClassName="inline-flex h-[26px] items-center gap-1.5 rounded-lg border border-dashed border-border-strong px-2 text-small text-muted hover:text-text" trigger={<><Plus size={13} aria-hidden />{t("Add skill")}</>}>
                      {(close) => left.map((skill) => <MenuItem key={skill.id} onSelect={() => { close(); setDraft({ ...draft, skillIds: [...draft.skillIds, skill.id] }); }}><Sparkles size={14} aria-hidden />{skill.name}</MenuItem>)}
                    </Menu>
                  ) : chosen.length === 0 && <span className="text-small text-faint">{t("No skills in this workspace yet.")}</span>}
                </div>
              </div>
              <div>
                <span className={LABEL}>{t("Approval")}</span>
                <Segmented label={t("Approval")} value={draft.approval} onChange={(approval) => setDraft({ ...draft, approval })} testId="agent-approval"
                  options={(["ask", "auto", "full"] as const).map((value) => ({ value, label: t(APPROVAL_LABEL[value]) }))} />
              </div>
              <div>
                <span className={LABEL}>{t("Projects")}</span>
                <Menu width={260} triggerClassName={`${SETTINGS_GHOST_BTN} gap-2`} trigger={<>{draft.projectIds.length === 0 ? t("All projects") : draft.projectIds.map((id) => projectName.get(id)).join(", ")}<ChevronDown size={13} className="text-faint" /></>}>
                  {() => (
                    <>
                      <MenuItem active={draft.projectIds.length === 0} onSelect={() => setDraft({ ...draft, projectIds: [] })}>{t("All projects")}</MenuItem>
                      {projects.map((project) => (
                        <MenuItem key={project.id} active={draft.projectIds.includes(project.id)}
                          onSelect={() => setDraft({ ...draft, projectIds: draft.projectIds.includes(project.id) ? draft.projectIds.filter((id) => id !== project.id) : [...draft.projectIds, project.id] })}>
                          {project.name}
                        </MenuItem>
                      ))}
                    </>
                  )}
                </Menu>
              </div>
              {error && <p className="text-small text-danger">{t(error)}</p>}
            </div>
            <div className="flex items-center gap-2 border-t border-border py-3 pl-5 pr-4">
              <span className="text-small text-faint">{t("The manager reviews its runs and gets its failures.")}</span>
              <span className="flex-1" />
              <button type="button" onClick={() => setDraft(null)} className={SETTINGS_GHOST_BTN}>{t("Cancel")}</button>
              <button type="button" onClick={() => void save()} disabled={busy || !draft.name.trim()} className={SETTINGS_PRIMARY_BTN} data-testid="agent-save">
                {busy ? t("Saving…") : draft.id ? t("Save") : t("Create agent")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
