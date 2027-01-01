"use server";

import { invalidatePath as revalidatePath } from "@/lib/revalidation";
import { requireAdmin, requireWorkspace } from "@/lib/auth";
import {
  assertProjectAccess,
  assertSeesIssue,
  TacosError,
} from "@/lib/issues";
import {
  assignIssuesToCycle,
  completeCycle,
  saveCycleSettings,
  type CycleSettingsInput,
} from "@/lib/planning/cycles";
import {
  createMilestone,
  deleteMilestone,
  updateMilestone,
  type MilestoneInput,
} from "@/lib/planning/milestones";
import {
  createInitiative,
  deleteInitiative,
  getInitiative,
  setInitiativeProjects,
  updateInitiative,
  type InitiativeInput,
} from "@/lib/planning/initiatives";
import type { ActionResult } from "./actions";

async function run<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Something went wrong" };
  }
}

function refresh(workspaceId: string, projectId?: string) {
  revalidatePath(`/${workspaceId}/planning`);
  if (projectId) {
    revalidatePath(`/${workspaceId}/projects/${projectId}`);
  }
  revalidatePath(`/${workspaceId}`);
}

function userActor(user: { id: string; displayName: string }) {
  return { kind: "user" as const, userId: user.id, displayName: user.displayName };
}

/** Cycle configuration is workspace config, so the admin gate matches workspace settings. */
export async function saveCycleSettingsAction(
  workspaceId: string,
  input: CycleSettingsInput
): Promise<ActionResult<Awaited<ReturnType<typeof saveCycleSettings>>>> {
  return run(async () => {
    const { user } = await requireAdmin(workspaceId);
    const settings = await saveCycleSettings(workspaceId, input, user.id);
    refresh(workspaceId);
    return settings;
  });
}

export async function completeCycleAction(
  workspaceId: string,
  cycleId: string
): Promise<ActionResult<Awaited<ReturnType<typeof completeCycle>>>> {
  return run(async () => {
    const { user } = await requireAdmin(workspaceId);
    const result = await completeCycle(workspaceId, cycleId, userActor(user));
    refresh(workspaceId);
    return result;
  });
}

/**
 * Add tasks to a cycle (or take them out with `cycleId: null`). Each task keeps its own
 * visibility check, and the result reports skipped tasks instead of failing the batch.
 */
export async function planIssuesAction(
  workspaceId: string,
  cycleId: string | null,
  issueIds: string[]
): Promise<ActionResult<{ moved: number; skipped: number }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    for (const issueId of issueIds) await assertSeesIssue(workspaceId, issueId, user.id);
    const result = await assignIssuesToCycle(workspaceId, cycleId, issueIds, userActor(user));
    refresh(workspaceId);
    return result;
  });
}

// --- milestones ---

export async function createMilestoneAction(
  workspaceId: string,
  projectId: string,
  input: MilestoneInput
): Promise<ActionResult<Awaited<ReturnType<typeof createMilestone>>>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const access = await assertProjectAccess(workspaceId, projectId, user.id, "edit");
    const milestone = await createMilestone(workspaceId, access.projectId!, input, user.id);
    refresh(workspaceId, access.projectId!);
    return milestone;
  });
}

export async function updateMilestoneAction(
  workspaceId: string,
  projectId: string,
  milestoneId: string,
  input: Partial<MilestoneInput>
): Promise<ActionResult<Awaited<ReturnType<typeof updateMilestone>>>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const access = await assertProjectAccess(workspaceId, projectId, user.id, "edit");
    const milestone = await updateMilestone(workspaceId, access.projectId!, milestoneId, input, user.id);
    refresh(workspaceId, access.projectId!);
    return milestone;
  });
}

export async function deleteMilestoneAction(
  workspaceId: string,
  projectId: string,
  milestoneId: string
): Promise<ActionResult<{ detached: number }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const access = await assertProjectAccess(workspaceId, projectId, user.id, "edit");
    const result = await deleteMilestone(workspaceId, access.projectId!, milestoneId, userActor(user));
    refresh(workspaceId, access.projectId!);
    return result;
  });
}

// --- initiatives ---

export async function createInitiativeAction(
  workspaceId: string,
  input: InitiativeInput,
  projectIds: string[] = []
): Promise<ActionResult<Awaited<ReturnType<typeof createInitiative>>>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const initiative = await createInitiative(workspaceId, input, user.id);
    if (projectIds.length > 0) await setInitiativeProjects(workspaceId, initiative.id, projectIds, user.id);
    refresh(workspaceId);
    return (await getInitiative(workspaceId, initiative.id, user.id)) ?? initiative;
  });
}

export async function updateInitiativeAction(
  workspaceId: string,
  initiativeId: string,
  input: InitiativeInput,
  projectIds?: string[]
): Promise<ActionResult<Awaited<ReturnType<typeof updateInitiative>>>> {
  return run(async () => {
    const { user, role } = await requireWorkspace(workspaceId);
    const existing = await getInitiative(workspaceId, initiativeId, user.id);
    if (!existing) throw new TacosError("Initiative not found", 404);
    if (role !== "admin" && existing.createdBy !== user.id) {
      throw new TacosError("Only the initiative creator or a workspace admin can edit it", 403);
    }
    const initiative = await updateInitiative(workspaceId, initiativeId, input, user.id);
    if (projectIds !== undefined) await setInitiativeProjects(workspaceId, initiativeId, projectIds, user.id);
    refresh(workspaceId);
    return (await getInitiative(workspaceId, initiativeId, user.id)) ?? initiative;
  });
}

export async function deleteInitiativeAction(
  workspaceId: string,
  initiativeId: string
): Promise<ActionResult<{ deleted: true }>> {
  return run(async () => {
    const { user, role } = await requireWorkspace(workspaceId);
    const initiative = await getInitiative(workspaceId, initiativeId, user.id);
    if (!initiative) throw new TacosError("Initiative not found", 404);
    if (role !== "admin" && initiative.createdBy !== user.id) {
      throw new TacosError("Only the initiative creator or a workspace admin can delete it", 403);
    }
    await deleteInitiative(workspaceId, initiativeId);
    refresh(workspaceId);
    return { deleted: true as const };
  });
}
