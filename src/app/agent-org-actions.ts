"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth";
import { agentSetup, type AgentSetup } from "@/lib/org/agent-page";
import { setAgentManager } from "@/lib/org/managers";
import { mountSkill, setSkillMountEnabled, unmountSkill } from "@/lib/org/skills";
import { resumeWaitingRuns } from "@/lib/agent-delegation";
import { createAgent, updateAgent } from "@/lib/workspace-agents";
import { isWorkspaceAdmin, workspaceRole } from "@/lib/org/roles";
import { TacosError } from "@/lib/tacos-error";
import type { ActionResult } from "./actions";

/**
 * Team › Shared agents (design-final-20261204 p23): the agent page's Edit agent dialog, its
 * skill switches and Choose new manager. Permissions live in the libraries: the manager or a
 * workspace admin changes an agent; only the Owner or a Co-admin picks a new manager.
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
  revalidatePath(`/${workspaceId}/settings`, "page");
}

export async function agentSetupAction(workspaceId: string, agentId: string): Promise<ActionResult<AgentSetup>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const setup = await agentSetup(workspaceId, user.id, agentId);
    if (!setup) throw new TacosError("Agent not found", 404);
    return setup;
  });
}

export type AgentDraft = {
  name: string;
  description: string;
  source: "harness" | "api";
  engine: string;
  model: string;
  approval: string;
  instructions: string;
  managerId: string | null;
  /** Skill ids to mount and to take off, applied with the save. */
  mount: string[];
  unmount: string[];
};

/** Edit agent, or New agent when `agentId` is null. Returns the agent's id. */
export async function saveAgentAction(workspaceId: string, agentId: string | null, draft: AgentDraft): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    const { user, role, workspace } = await requireWorkspace(workspaceId);
    const fields = {
      name: draft.name,
      description: draft.description,
      source: draft.source,
      engine: draft.engine,
      model: draft.model,
      approval: draft.approval,
      instructions: draft.instructions,
    };
    let id = agentId;
    if (!id) {
      if (!isWorkspaceAdmin(workspaceRole(user.id, role, workspace.createdBy))) {
        throw new TacosError("Only the workspace owner or a co-admin can add a shared agent", 403);
      }
      id = (await createAgent({ workspaceId, userId: user.id, ...fields })).id;
    } else {
      await updateAgent({ workspaceId, userId: user.id, agentId: id, patch: fields });
    }
    for (const skillId of draft.unmount) unmountSkill(workspaceId, user.id, id, skillId);
    for (const skillId of draft.mount) mountSkill(workspaceId, user.id, id, skillId);
    const before = (await agentSetup(workspaceId, user.id, id))?.agent.managerId ?? null;
    if (draft.managerId && draft.managerId !== before) {
      setAgentManager(workspaceId, user.id, id, draft.managerId);
      // A paused agent that gets a manager here starts the runs that waited for one.
      if (!before) await resumeWaitingRuns(id);
    }
    refresh(workspaceId);
    return { id };
  });
}

export async function setSkillMountAction(workspaceId: string, agentId: string, skillId: string, enabled: boolean): Promise<ActionResult<null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    setSkillMountEnabled(workspaceId, user.id, agentId, skillId, enabled);
    refresh(workspaceId);
    return null;
  });
}

export async function mountSkillAction(workspaceId: string, agentId: string, skillId: string): Promise<ActionResult<null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    mountSkill(workspaceId, user.id, agentId, skillId);
    refresh(workspaceId);
    return null;
  });
}

/** Choose new manager (p23/09): the agent resumes, and the runs that waited start. */
export async function chooseManagerAction(workspaceId: string, agentId: string, managerId: string): Promise<ActionResult<{ started: number }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    setAgentManager(workspaceId, user.id, agentId, managerId);
    const started = await resumeWaitingRuns(agentId);
    refresh(workspaceId);
    return { started };
  });
}
