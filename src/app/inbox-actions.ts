"use server";

import { requireWorkspace } from "@/lib/auth";
import { inboxPane, inboxReviews, type InboxPane, type InboxReview } from "@/lib/org/inbox";
import type { ActionResult } from "./actions";

/** Inbox (design-final-20261204 p01, p05): the pane on the right and the Review list. */
async function run<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Something went wrong" };
  }
}

export async function inboxPaneAction(workspaceId: string, target: { notificationId?: string; issueId?: string }): Promise<ActionResult<InboxPane | null>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    return inboxPane(workspaceId, user.id, target);
  });
}

export async function inboxReviewsAction(workspaceId: string): Promise<ActionResult<InboxReview[]>> {
  return run(async () => {
    const { user } = await requireWorkspace(workspaceId);
    return inboxReviews(workspaceId, user.id);
  });
}
