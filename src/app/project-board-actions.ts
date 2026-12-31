"use server";

import { requireWorkspace } from "@/lib/auth";
import { invalidatePath as revalidatePath } from "@/lib/revalidation";
import { assertSeesProject } from "@/lib/issues";
import {
  deleteBoardMessage,
  editBoardMessage,
  listBoardMessages,
  postBoardMessage,
  toggleBoardMessageReaction,
  togglePinBoardMessage,
  toggleResolveBoardMessage,
  type BoardAttachment,
  type BoardMessageKind,
  type ProjectBoardView,
} from "@/lib/project-board";
import { TacosError } from "@/lib/tacos-error";

type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    if (err instanceof TacosError) return { ok: false, error: err.message };
    return { ok: false, error: err instanceof Error ? err.message : "Could not complete request" };
  }
}

export async function listBoardMessagesAction(
  workspaceId: string,
  projectId: string
): Promise<ActionResult<ProjectBoardView>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await assertSeesProject(workspaceId, projectId, user.id);
    return listBoardMessages(workspaceId, projectId, user.id);
  });
}

export async function postBoardMessageAction(
  workspaceId: string,
  projectId: string,
  input: {
    body: string;
    kind?: BoardMessageKind;
    parentId?: string | null;
    alsoToMain?: boolean;
    pin?: boolean;
    attachments?: BoardAttachment[];
  }
): Promise<ActionResult<ProjectBoardView>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await assertSeesProject(workspaceId, projectId, user.id);
    await postBoardMessage({
      workspaceId,
      projectId,
      body: input.body,
      kind: input.kind,
      parentId: input.parentId,
      alsoToMain: input.alsoToMain,
      pin: input.pin,
      attachments: input.attachments,
      authorId: user.id,
    });
    revalidatePath(`/${workspaceId}/projects/${projectId}`);
    return listBoardMessages(workspaceId, projectId, user.id);
  });
}

export async function editBoardMessageAction(
  workspaceId: string,
  projectId: string,
  messageId: string,
  body: string
): Promise<ActionResult<ProjectBoardView>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await assertSeesProject(workspaceId, projectId, user.id);
    return editBoardMessage(workspaceId, projectId, messageId, user.id, body);
  });
}

export async function deleteBoardMessageAction(
  workspaceId: string,
  projectId: string,
  messageId: string
): Promise<ActionResult<ProjectBoardView>> {
  return run(async () => {
    const { user, role } = await requireWorkspace(workspaceId);
    await assertSeesProject(workspaceId, projectId, user.id);
    return deleteBoardMessage(workspaceId, projectId, messageId, user.id, role === "admin");
  });
}

export async function togglePinBoardMessageAction(
  workspaceId: string,
  projectId: string,
  messageId: string
): Promise<ActionResult<ProjectBoardView>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await assertSeesProject(workspaceId, projectId, user.id);
    return togglePinBoardMessage(workspaceId, projectId, messageId, user.id);
  });
}

export async function toggleResolveBoardMessageAction(
  workspaceId: string,
  projectId: string,
  messageId: string
): Promise<ActionResult<ProjectBoardView>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await assertSeesProject(workspaceId, projectId, user.id);
    return toggleResolveBoardMessage(workspaceId, projectId, messageId, user.displayName, undefined, user.id);
  });
}

export async function toggleBoardReactionAction(
  workspaceId: string,
  projectId: string,
  messageId: string,
  emoji: string
): Promise<ActionResult<ProjectBoardView>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    await assertSeesProject(workspaceId, projectId, user.id);
    return toggleBoardMessageReaction({
      workspaceId,
      projectId,
      messageId,
      emoji,
      userId: user.id,
    });
  });
}
