"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth";
import { agentSetup, type AgentSetup } from "@/lib/org/agent-page";
import { setAgentManager } from "@/lib/org/managers";
import { agentSkills, mountSkill, setSkillMountEnabled, unmountSkill } from "@/lib/org/skills";
import { resumeWaitingRuns } from "@/lib/agent-delegation";
import { createAgent, ensurePersonalAgent, getAgentView, updateAgent } from "@/lib/workspace-agents";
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
  sandboxReadonlyPaths?: string[];
  managerId: string | null;
  /** Skill ids to mount and to take off, applied with the save. */
  mount: string[];
  unmount: string[];
};

/** Edit agent, or New agent when `agentId` is null. Returns the agent's id. */
export async function saveAgentAction(workspaceId: string, agentId: string | null, draft: AgentDraft): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    const { user, role, workspace } = await requireWorkspace(workspaceId);
    const admin = isWorkspaceAdmin(workspaceRole(user.id, role, workspace.createdBy));
    const fields = {
      name: draft.name,
      description: draft.description,
      source: draft.source,
      engine: draft.engine,
      model: draft.model,
      approval: draft.approval,
      instructions: draft.instructions,
      ...(draft.sandboxReadonlyPaths !== undefined ? { sandboxReadonlyPaths: draft.sandboxReadonlyPaths } : {}),
    };
    let id = agentId;
    if (!id) {
      // Any workspace member may share a harness agent hosted on their own computer;
      // server API agents or assigning another member as manager remain admin-only.
      const assigningOther = Boolean(draft.managerId && draft.managerId !== user.id);
      if (!admin && (draft.source === "api" || assigningOther)) {
        throw new TacosError("Only the workspace owner or a co-admin can add a server API agent or assign another manager", 403);
      }
      if (assigningOther && draft.sandboxReadonlyPaths && draft.sandboxReadonlyPaths.length > 0) {
        throw new TacosError("Only the computer hosting this agent can grant read-only directories", 403);
      }
      id = (await createAgent({ workspaceId, userId: user.id, ...fields })).id;
    } else {
      if (!admin && draft.source === "api") {
        throw new TacosError("Only the workspace owner or a co-admin can switch an agent to a server API", 403);
      }
      await updateAgent({ workspaceId, userId: user.id, agentId: id, patch: fields });
    }
    for (const skillId of draft.unmount) unmountSkill(workspaceId, user.id, id, skillId);
    for (const skillId of draft.mount) mountSkill(workspaceId, user.id, id, skillId);
    const before = (await agentSetup(workspaceId, user.id, id))?.agent.managerId ?? null;
    if (draft.managerId && draft.managerId !== before) {
      if (!admin) {
        throw new TacosError("Only the workspace owner or a co-admin can assign another manager", 403);
      }
      setAgentManager(workspaceId, user.id, id, draft.managerId);
      // A paused agent that gets a manager here starts the runs that waited for one.
      if (!before) await resumeWaitingRuns(id);
    }
    refresh(workspaceId);
    return { id };
  });
}

/** Host (manager) or admin 1-click toggle for accepting new shared requests. */
export async function setAgentAcceptingAction(
  workspaceId: string,
  agentId: string,
  accepting: boolean
): Promise<ActionResult<{ enabled: boolean }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const updated = await updateAgent({
      workspaceId,
      userId: user.id,
      agentId,
      patch: { enabled: accepting },
    });
    refresh(workspaceId);
    return { enabled: updated.enabled };
  });
}

/**
 * Copy a shared agent's skills (and optional standing instructions) onto the viewer's own
 * personal agent so they can run the same workflow locally at zero cost to the host.
 */
export async function copyAgentSpecToMyAgentAction(
  workspaceId: string,
  agentId: string
): Promise<ActionResult<{ mountedCount: number; instructionsCopied: boolean }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const source = await getAgentView(workspaceId, user.id, agentId);
    if (!source || source.personal) throw new TacosError("Shared agent not found", 404);
    const mine = await ensurePersonalAgent(workspaceId, user.id);
    const enabledSkills = agentSkills(source.id).filter((s) => s.enabled);
    let mountedCount = 0;
    for (const skill of enabledSkills) {
      mountSkill(workspaceId, user.id, mine.id, skill.id);
      mountedCount += 1;
    }
    let instructionsCopied = false;
    const note = source.instructions.trim();
    if (note && !mine.instructions.includes(note)) {
      const merged = [mine.instructions.trim(), `[${source.name}]\n${note}`].filter(Boolean).join("\n\n").slice(0, 4000);
      await updateAgent({ workspaceId, userId: user.id, agentId: mine.id, patch: { instructions: merged } });
      instructionsCopied = true;
    }
    refresh(workspaceId);
    revalidatePath(`/${workspaceId}/agent`, "page");
    return { mountedCount, instructionsCopied };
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
