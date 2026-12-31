import { getDb } from "@/db/client";
import type { AgentSkill } from "@/lib/ai-constants";
import { listCodexSkills } from "@/lib/cli-agents";
import { canManageAgent } from "@/lib/org/managers";
import { getSkill, listSkills, type SkillDetail, type SkillSummary } from "@/lib/org/skills";
import { runnerViewFor } from "@/lib/runner/hub";
import { isServerMode } from "@/lib/server-mode";
import { ensurePersonalAgent } from "@/lib/workspace-agents";

/**
 * Team › Skills (design-final-20261204 p23/04-07): the workspace library, the skills on the
 * viewer's own computer (read only), and one skill's page with the agents it can go on.
 */
export type MachineSkill = { name: string; path: string; updatedAt: string | null };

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

/** "~/.codex/skills/pdf": the home folder of whoever's computer it is, shortened. */
function shortPath(file: string): string {
  const dir = file.replace(/\/SKILL\.md$/, "");
  return dir.replace(/^(\/Users|\/home)\/[^/]+/, "~").replace(/^[A-Za-z]:\\Users\\[^\\]+/, "~");
}

/**
 * Plain skill folders on the viewer's computer (~/.codex/skills, ~/.agents/skills). On a server
 * they come from the viewer's runner; plugin, system and repo skills are not listed.
 */
export async function machineSkills(viewerId: string): Promise<MachineSkill[]> {
  let skills: AgentSkill[];
  if (isServerMode()) skills = (await runnerViewFor(viewerId)).capabilities?.skills ?? [];
  else skills = await listCodexSkills();
  return skills.filter((skill) => skill.managed)
    .map((skill) => ({ name: skill.name, path: shortPath(skill.path), updatedAt: skill.updatedAt ?? null }))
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

export type SkillsList = { skills: SkillSummary[]; machine: MachineSkill[]; agents: SkillAgent[] };

export async function skillsList(workspaceId: string, viewerId: string): Promise<SkillsList> {
  await ensurePersonalAgent(workspaceId, viewerId).catch(() => {});
  return {
    skills: listSkills(workspaceId, viewerId),
    machine: await machineSkills(viewerId),
    agents: mountableAgents(workspaceId, viewerId, null),
  };
}

export type SkillPageData = { skill: SkillDetail; agents: SkillAgent[] };

/**
 * One skill. "Mounted on" lists My agent (always mountable by the viewer), then shared agents
 * it is mounted on or that the viewer manages.
 */
export function skillPage(workspaceId: string, viewerId: string, skillId: string): SkillPageData {
  const skill = getSkill(workspaceId, viewerId, skillId);
  const agents = mountableAgents(workspaceId, viewerId, skillId).filter(
    (agent) => agent.personal || agent.mounted || agent.managerId === viewerId
  );
  return { skill, agents };
}

export function skillNames(workspaceId: string): { id: string; name: string }[] {
  return getDb().$client.prepare("SELECT id, name FROM skills WHERE workspace_id = ? ORDER BY created_at, rowid").all(workspaceId) as { id: string; name: string }[];
}
