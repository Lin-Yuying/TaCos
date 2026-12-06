"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth";
import { createSkill, deleteSkill, setSkillOnAgent, updateSkill, type SkillFile } from "@/lib/org/skills";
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
    return null;
  });
}
