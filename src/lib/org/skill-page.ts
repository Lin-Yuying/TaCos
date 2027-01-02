import { getDb } from "@/db/client";
import type { AgentSkill } from "@/lib/ai-constants";
import { listLocalSkills } from "@/lib/cli-agents";
import { canManageAgent } from "@/lib/org/managers";
import {
  getSkill,
  listPinnedLocalSkills,
  listSkills,
  type SkillDetail,
  type SkillSummary,
} from "@/lib/org/skills";
import { runnerViewFor } from "@/lib/runner/hub";
import { isServerMode } from "@/lib/server-mode";
import { safeLocalSkillSlug, shortenHomePath } from "@/lib/skill-files";
import { ensurePersonalAgent } from "@/lib/workspace-agents";

/**
 * Skills data shared by Settings › Skills and Team › Skills: workspace library, local skills
 * on the viewer's own computer (across ~/.agents/skills, ~/.claude/skills, ~/.codex/skills),
 * and one skill's detail page with mountable agents.
 */
export type MachineSkill = {
  name: string;
  description: string;
  path: string;
  sourceRoot: string;
  updatedAt: string | null;
  pinned: boolean;
  sharedSkillId: string | null;
};

/** A shared agent as a skill page and New skill offer it. */
export type SkillAgent = {
  id: string;
  name: string;
  personal?: boolean;
  managerId: string | null;
  managerName: string | null;
  /** The viewer may mount the skill on it or turn the mount off: its manager or an admin. */
  canManage: boolean;
  mounted: boolean;
  enabled: boolean;
};

function inferSourceRoot(shortDir: string, explicit?: string): string {
  if (explicit) return explicit;
  if (shortDir.includes("/.agents/skills")) return "~/.agents/skills";
  if (shortDir.includes("/.claude/skills")) return "~/.claude/skills";
  if (shortDir.includes("/.codex/skills")) return "~/.codex/skills";
  return "~/.agents/skills";
}

/**
 * Plain skill folders on the viewer's computer (~/.agents/skills, ~/.claude/skills, ~/.codex/skills).
 * On a server they come from the viewer's runner; plugin, system and repo skills are not listed.
 */
export async function machineSkills(viewerId: string): Promise<MachineSkill[]> {
  let skills: AgentSkill[];
  if (isServerMode()) skills = (await runnerViewFor(viewerId)).capabilities?.skills ?? [];
  else skills = await listLocalSkills();
  return skills
    .filter((skill) => skill.managed)
    .map((skill) => {
      const shortDir = shortenHomePath(skill.path);
      return {
        name: skill.name,
        description: skill.description || skill.name,
        path: shortDir,
        sourceRoot: inferSourceRoot(shortDir, skill.sourceRoot),
        updatedAt: skill.updatedAt ?? null,
        pinned: false,
        sharedSkillId: null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function mountableAgents(workspaceId: string, viewerId: string, skillId: string | null): SkillAgent[] {
  const rows = getDb().$client.prepare(`SELECT a.id, a.name, a.personal, a.manager_id, u.display_name AS manager_name, s.enabled
    FROM workspace_agents a LEFT JOIN users u ON u.id = a.manager_id
    LEFT JOIN agent_skills s ON s.agent_id = a.id AND s.skill_id = ?
    WHERE a.workspace_id = ? AND (a.personal = 0 OR (a.personal = 1 AND a.created_by = ?))
    ORDER BY a.personal DESC, a.created_at, a.rowid`).all(skillId ?? "", workspaceId, viewerId) as {
    id: string; name: string; personal: number; manager_id: string | null; manager_name: string | null; enabled: number | null;
  }[];
  return rows.map((row) => ({
    id: row.id,
    name: row.personal ? "My agent" : row.name,
    personal: Boolean(row.personal),
    managerId: row.manager_id,
    managerName: row.manager_name,
    canManage: row.personal ? true : canManageAgent(workspaceId, viewerId, row.id),
    mounted: row.enabled !== null,
    enabled: row.enabled === 1,
  }));
}

export type SkillsList = {
  skills: SkillSummary[];
  machine: MachineSkill[];
  agents: SkillAgent[];
  runnerOnline: boolean;
  serverMode: boolean;
};

export async function skillsList(workspaceId: string, viewerId: string): Promise<SkillsList> {
  await ensurePersonalAgent(workspaceId, viewerId).catch(() => {});
  const teamSkills = listSkills(workspaceId, viewerId);
  const agents = mountableAgents(workspaceId, viewerId, null);
  const myAgent = agents.find((a) => a.personal) ?? null;
  const pinnedSet = new Set(listPinnedLocalSkills(workspaceId, viewerId).map((s) => s.toLowerCase()));
  const teamBySlug = new Map<string, SkillSummary>();
  for (const skill of teamSkills) {
    teamBySlug.set(skill.slug.toLowerCase(), skill);
    teamBySlug.set(skill.name.toLowerCase(), skill);
  }
  const serverMode = isServerMode();
  let runnerOnline = true;
  let rawSkills: AgentSkill[];
  if (serverMode) {
    const view = await runnerViewFor(viewerId);
    runnerOnline = view.online;
    rawSkills = view.capabilities?.skills ?? [];
  } else {
    rawSkills = await listLocalSkills();
  }
  const machine: MachineSkill[] = rawSkills
    .filter((skill) => skill.managed)
    .map((skill) => {
      const shortDir = shortenHomePath(skill.path);
      const lower = skill.name.toLowerCase();
      const slug = safeLocalSkillSlug(skill.name).toLowerCase();
      const matchedTeam = teamBySlug.get(lower) ?? teamBySlug.get(slug) ?? null;
      const mountedOnMine = Boolean(
        matchedTeam && myAgent && matchedTeam.mounts.some((m) => m.agentId === myAgent.id && m.enabled)
      );
      return {
        name: skill.name,
        description: skill.description || skill.name,
        path: shortDir,
        sourceRoot: inferSourceRoot(shortDir, skill.sourceRoot),
        updatedAt: skill.updatedAt ?? null,
        pinned: pinnedSet.has(lower) || pinnedSet.has(slug) || mountedOnMine,
        sharedSkillId: matchedTeam?.id ?? null,
      };
    })
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.name.localeCompare(b.name));
  return {
    skills: teamSkills,
    machine,
    agents,
    runnerOnline,
    serverMode,
  };
}

export type SkillPageData = {
  skill: SkillDetail;
  agents: SkillAgent[];
  installedLocally: boolean;
  localName: string | null;
  localRoot: string | null;
  pinnedLocally: boolean;
  runnerOnline: boolean;
  serverMode: boolean;
};

/**
 * One skill. "Mounted on" lists My agent (always mountable by the viewer), then shared agents
 * it is mounted on or that the viewer manages.
 */
export async function skillPage(workspaceId: string, viewerId: string, skillId: string): Promise<SkillPageData> {
  await ensurePersonalAgent(workspaceId, viewerId).catch(() => {});
  const skill = getSkill(workspaceId, viewerId, skillId);
  const agents = mountableAgents(workspaceId, viewerId, skillId).filter(
    (agent) => agent.personal || agent.mounted || agent.managerId === viewerId
  );
  const serverMode = isServerMode();
  let runnerOnline = true;
  let localSkills: AgentSkill[] = [];
  if (serverMode) {
    const view = await runnerViewFor(viewerId);
    runnerOnline = view.online;
    localSkills = view.capabilities?.skills ?? [];
  } else {
    localSkills = await listLocalSkills();
  }
  const slugLower = skill.slug.toLowerCase();
  const nameLower = skill.name.toLowerCase();
  const localHit = localSkills.find(
    (s) =>
      s.managed &&
      (s.name.toLowerCase() === slugLower ||
        s.name.toLowerCase() === nameLower ||
        safeLocalSkillSlug(s.name).toLowerCase() === slugLower)
  );
  const pinnedSet = new Set(listPinnedLocalSkills(workspaceId, viewerId).map((s) => s.toLowerCase()));
  const localName = localHit?.name ?? null;
  const pinnedLocally = Boolean(
    localName && (pinnedSet.has(localName.toLowerCase()) || pinnedSet.has(slugLower))
  );
  return {
    skill,
    agents,
    installedLocally: Boolean(localHit),
    localName,
    localRoot: localHit ? inferSourceRoot(shortenHomePath(localHit.path), localHit.sourceRoot) : null,
    pinnedLocally,
    runnerOnline,
    serverMode,
  };
}

export function skillNames(workspaceId: string): { id: string; name: string }[] {
  return getDb().$client.prepare("SELECT id, name FROM skills WHERE workspace_id = ? ORDER BY created_at, rowid").all(workspaceId) as { id: string; name: string }[];
}
