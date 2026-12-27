"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth";
import { assertSeesIssue, createIssue, getIssueDetail, type IssueDetail } from "@/lib/issues";
import { assignIssueToSquad, createSquad, deleteSquad, updateSquad, type SquadInput } from "@/lib/org/squads";
import { squadOfTask, type SquadOfTask } from "@/lib/org/squad-page";
import type { ActionResult } from "./actions";

/**
 * Team › Squads (design-final-20261204 p22). A workspace admin or the leader's manager sets a
 * squad up; anyone in the workspace gives it a task. The library (src/lib/org/squads.ts) checks.
 */
async function run<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Something went wrong" };
  }
}

function refresh(workspaceId: string) {
  revalidatePath(`/${workspaceId}`, "layout");
}

export async function createSquadAction(workspaceId: string, input: SquadInput): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const squad = createSquad(workspaceId, user.id, input);
    refresh(workspaceId);
    return { id: squad.id };
  });
}

export async function updateSquadAction(workspaceId: string, squadId: string, input: SquadInput): Promise<ActionResult<null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    updateSquad(workspaceId, user.id, squadId, input);
    refresh(workspaceId);
    return null;
  });
}

export async function deleteSquadAction(workspaceId: string, squadId: string): Promise<ActionResult<null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    deleteSquad(workspaceId, user.id, squadId);
    refresh(workspaceId);
    return null;
  });
}

/** New task for squad: the task is made in a project and given to the squad, which wakes its leader. */
export async function newSquadTaskAction(workspaceId: string, squadId: string, input: { title: string; description: string; project: string }): Promise<ActionResult<{ id: string; identifier: string }>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    const made = await createIssue(workspaceId, { title: input.title, description: input.description, project: input.project, status: "in_progress" },
      { kind: "user", userId: user.id, displayName: user.displayName });
    await assignIssueToSquad(workspaceId, user.id, made.issue.id, squadId);
    refresh(workspaceId);
    return { id: made.issue.id, identifier: made.issue.identifier };
  });
}

/** Give a task to a squad, or take it off one (null). Returns the task as the panel shows it. */
export async function assignSquadAction(workspaceId: string, issueId: string, squadId: string | null): Promise<ActionResult<IssueDetail>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await assignIssueToSquad(workspaceId, user.id, issueId, squadId);
    refresh(workspaceId);
    const detail = await getIssueDetail(workspaceId, issueId, user.id);
    if (!detail) throw new Error("This task is no longer available");
    return detail;
  });
}

/** The squad line and limit notice in a task's panel. */
export async function squadOfTaskAction(workspaceId: string, issueId: string): Promise<ActionResult<SquadOfTask | null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await assertSeesIssue(workspaceId, issueId, user.id);
    return squadOfTask(workspaceId, user.id, issueId);
  });
}
