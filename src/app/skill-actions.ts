"use server";

import fs from "node:fs";
import path from "node:path";
import { revalidatePath } from "next/cache";
import { requireAdmin, requireWorkspace } from "@/lib/auth";
import { isServerMode } from "@/lib/server-mode";
import { listCodexSkills } from "@/lib/cli-agents";
import { createSkill, deleteSkill, setSkillOnAgent, updateSkill, type SkillFile } from "@/lib/org/skills";
import { ensurePersonalAgent } from "@/lib/workspace-agents";
import { TacosError } from "@/lib/tacos-error";
import type { ActionResult } from "./actions";

/**
 * Team › Skills (design-final-20261204 p23/04-07). Anyone in the workspace adds a skill; only its
 * creator or an admin changes or deletes it; only an agent's manager (or an admin) mounts it.
 * The libraries enforce all three.
 */
async function run<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Something went wrong" };
  }
}

function refresh(workspaceId: string) {
  revalidatePath(`/${workspaceId}/team`, "layout");
}

export type SkillDraft = { name: string; description: string; files: SkillFile[]; note?: string };

export async function createSkillAction(workspaceId: string, draft: SkillDraft, mountOn: string[]): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const skill = createSkill(workspaceId, user.id, draft, mountOn);
    refresh(workspaceId);
    return { id: skill.id };
  });
}

export async function updateSkillAction(workspaceId: string, skillId: string, draft: SkillDraft): Promise<ActionResult<null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    updateSkill(workspaceId, user.id, skillId, draft);
    refresh(workspaceId);
    return null;
  });
}

export async function deleteSkillAction(workspaceId: string, skillId: string): Promise<ActionResult<null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    deleteSkill(workspaceId, user.id, skillId);
    refresh(workspaceId);
    return null;
  });
}

/** The skill page's switch: on mounts it (or turns the mount back on); off turns the mount off. */
export async function setSkillOnAgentAction(workspaceId: string, skillId: string, agentId: string, on: boolean): Promise<ActionResult<null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    setSkillOnAgent(workspaceId, user.id, agentId, skillId, on);
    refresh(workspaceId);
    revalidatePath(`/${workspaceId}/agent`, "page");
    return null;
  });
}

/** Share a read-only local machine skill folder into the workspace Team › Skills library. */
export async function shareMachineSkillAction(workspaceId: string, skillName: string): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    if (isServerMode()) {
      throw new TacosError("Sharing local machine skills is only available in local desktop mode", 403);
    }
    const { user } = await requireAdmin(workspaceId);
    const localSkills = await listCodexSkills();
    const match = localSkills.find((s) => s.managed && s.name === skillName);
    if (!match || !match.path || !fs.existsSync(match.path)) {
      throw new TacosError("Could not read this local skill on this computer", 404);
    }
    const rawSkillMd = fs.readFileSync(match.path, "utf8");
    const descMatch = /^---\r?\n[\s\S]*?^description:\s*(.+)$/m.exec(rawSkillMd);
    const rawDesc = descMatch?.[1]?.trim().replace(/^["']|["']$/g, "") || `Shared from ${match.name}`;
    const files: SkillFile[] = [{ path: "SKILL.md", body: rawSkillMd }];
    // Include up to 10 small sibling text/markdown/script files from the skill folder if present.
    const dir = path.dirname(match.path);
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true }).slice(0, 12)) {
        if (!entry.isFile() || entry.name === "SKILL.md" || entry.name.startsWith(".")) continue;
        const full = path.join(dir, entry.name);
        const stat = fs.statSync(full);
        if (stat.size > 100_000) continue;
        files.push({ path: entry.name, body: fs.readFileSync(full, "utf8") });
      }
    } catch {
      // SKILL.md alone is sufficient.
    }
    const mine = await ensurePersonalAgent(workspaceId, user.id);
    const created = createSkill(
      workspaceId,
      user.id,
      { name: match.name, description: rawDesc.slice(0, 280), files },
      [mine.id]
    );
    refresh(workspaceId);
    return { id: created.id };
  });
}
