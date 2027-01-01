"use server";

import { requireWorkspace } from "@/lib/auth";
import { getOverviewDocEditDiff } from "@/lib/issues";
import { invalidatePath } from "@/lib/revalidation";
import { deleteProjectOverviewUpdate, editProjectOverviewUpdate, listProjectOverviewUpdates, patchProjectOverview, publishProjectOverviewUpdate, saveOverviewCover, setOverviewSpacing } from "@/lib/project-overview-store";
import type { ProjectCover, ProjectHealth, ProjectProperties, ProjectUpdate } from "@/lib/project-overview-details";
import type { OverviewSpacing, ParagraphSpacing } from "@/lib/overview-paragraph-spacing";
import type { ActionResult } from "./actions";

function refresh(workspaceId: string, projectId: string) {
  invalidatePath(`/${workspaceId}/projects/${projectId}`);
  invalidatePath(`/${workspaceId}/projects/${projectId}/issues`);
}

export async function saveProjectOverviewProperty(workspaceId: string, projectId: string, property: keyof ProjectProperties, value: string | null): Promise<ActionResult<string | null>> {
  try {
    const { user } = await requireWorkspace(workspaceId);
    const data = await patchProjectOverview(workspaceId, projectId, user.id, property, value);
    refresh(workspaceId, projectId);
    return { ok: true, data };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : "Could not save. Retry." }; }
}

export async function postProjectOverviewUpdate(workspaceId: string, projectId: string, health: ProjectHealth, body: string): Promise<ActionResult<ProjectUpdate>> {
  try {
    const { user } = await requireWorkspace(workspaceId);
    const data = await publishProjectOverviewUpdate(workspaceId, projectId, user.id, health, body);
    refresh(workspaceId, projectId);
    return { ok: true, data };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : "Could not save. Retry." }; }
}

export async function projectUpdatesAction(workspaceId: string, projectId: string): Promise<ActionResult<ProjectUpdate[]>> {
  try {
    const { user } = await requireWorkspace(workspaceId);
    return { ok: true, data: await listProjectOverviewUpdates(workspaceId, projectId, user.id) };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : "Could not load. Retry." }; }
}

export async function editProjectUpdate(workspaceId: string, projectId: string, id: string, health: ProjectHealth, body: string): Promise<ActionResult<ProjectUpdate | null>> {
  try {
    const { user } = await requireWorkspace(workspaceId);
    const data = await editProjectOverviewUpdate(workspaceId, projectId, user.id, id, health, body);
    refresh(workspaceId, projectId);
    return { ok: true, data };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : "Could not save. Retry." }; }
}

export async function deleteProjectUpdate(workspaceId: string, projectId: string, id: string): Promise<ActionResult<ProjectUpdate | null>> {
  try {
    const { user } = await requireWorkspace(workspaceId);
    const data = await deleteProjectOverviewUpdate(workspaceId, projectId, user.id, id);
    refresh(workspaceId, projectId);
    return { ok: true, data };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : "Could not save. Retry." }; }
}

export async function saveProjectCover(workspaceId: string, projectId: string, form: FormData): Promise<ActionResult<ProjectCover | null>> {
  try {
    const { user } = await requireWorkspace(workspaceId);
    const data = await saveOverviewCover(workspaceId, projectId, user.id, form);
    refresh(workspaceId, projectId);
    return { ok: true, data };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not save. Retry." };
  }
}


export async function saveProjectOverviewSpacing(workspaceId: string, projectId: string, keys: string[], spacing: ParagraphSpacing | null): Promise<ActionResult<OverviewSpacing>> {
  try {
    const { user } = await requireWorkspace(workspaceId);
    const data = await setOverviewSpacing(workspaceId, projectId, user.id, keys, spacing);
    refresh(workspaceId, projectId);
    return { ok: true, data };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : "Could not save. Retry." }; }
}

export async function getOverviewDocEditDiffAction(
  workspaceId: string,
  projectId: string,
  editId: string
): Promise<ActionResult<{ before: string; after: string }>> {
  try {
    const { user } = await requireWorkspace(workspaceId);
    return { ok: true, data: await getOverviewDocEditDiff(workspaceId, projectId, editId, user.id) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not load. Retry." };
  }
}
