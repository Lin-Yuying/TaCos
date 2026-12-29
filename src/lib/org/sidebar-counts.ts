import { and, eq, inArray, isNull, lte, ne, or } from "drizzle-orm";
import { getDb } from "@/db/client";
import { agentRuns, notifications, workspaceAgents } from "@/db/schema";
import { pendingApprovalsForThread } from "@/lib/agent-sessions";
import { pendingRunApprovals } from "@/lib/runner/hub";

/**
 * Review requests that land in this member's Inbox › Review: finished runs waiting for a
 * decision that the member asked for or that belong to a shared agent the member manages,
 * plus agent-published tasks waiting for review (any member may review those, as on the
 * 3.0 Review page).
 */
export async function reviewRequestCount(workspaceId: string, userId: string): Promise<number> {
  // The same list Inbox › Review shows, so the two numbers never disagree.
  const { inboxReviewCount } = await import("@/lib/org/inbox");
  return inboxReviewCount(workspaceId, userId);
}

/**
 * Deduplicated Inbox badge count: unread notifications PLUS pending review items, without
 * double-counting a pending review task that also has an unread delegation_review / review_request
 * notification for the same issue.
 */
export async function inboxBadgeCounts(workspaceId: string, userId: string): Promise<{ unread: number; reviews: number; total: number }> {
  const { inboxReviews } = await import("@/lib/org/inbox");
  const { unreadNotificationCount } = await import("@/lib/issues");
  const [reviews, unread] = await Promise.all([
    inboxReviews(workspaceId, userId),
    unreadNotificationCount(workspaceId, userId),
  ]);
  if (reviews.length === 0 || unread === 0) {
    return { unread, reviews: reviews.length, total: unread + reviews.length };
  }
  const reviewIssueIds = new Set(reviews.map((row) => row.issueId));
  const now = new Date().toISOString();
  const overlapRows = getDb()
    .select({ issueId: notifications.issueId })
    .from(notifications)
    .where(and(
      eq(notifications.workspaceId, workspaceId),
      eq(notifications.userId, userId),
      eq(notifications.state, "unread"),
      isNull(notifications.deletedAt),
      or(isNull(notifications.snoozedUntil), lte(notifications.snoozedUntil, now)),
      inArray(notifications.type, ["delegation_review", "review_request"]),
      ne(notifications.issueId, ""),
    ))
    .all();
  const overlap = overlapRows.filter((row) => reviewIssueIds.has(row.issueId)).length;
  return { unread, reviews: reviews.length, total: Math.max(reviews.length, unread + reviews.length - overlap) };
}

/**
 * What the sidebar shows next to My agent: how many of its runs are queued or running, and
 * how many are paused on a question for the member (an approval card nobody answered yet).
 */
export async function myAgentState(workspaceId: string, userId: string): Promise<{ running: number; needsYou: number }> {
  const db = getDb();
  const personal = db
    .select({ id: workspaceAgents.id })
    .from(workspaceAgents)
    .where(and(eq(workspaceAgents.workspaceId, workspaceId), eq(workspaceAgents.createdBy, userId), eq(workspaceAgents.personal, 1)))
    .get();
  if (!personal) return { running: 0, needsYou: 0 };
  const active = db
    .select({ id: agentRuns.id, source: agentRuns.source, threadId: agentRuns.threadId })
    .from(agentRuns)
    .where(and(
      eq(agentRuns.workspaceId, workspaceId),
      eq(agentRuns.agentId, personal.id),
      inArray(agentRuns.status, ["queued", "running"]),
    ))
    .all();
  // A run on the member's computer keeps its cards in the runner hub; an API run keeps them on the thread.
  const needsYou = active.filter((run) => run.source === "runner"
    ? pendingRunApprovals(run.id).length > 0
    : Boolean(run.threadId) && pendingApprovalsForThread(run.threadId!).length > 0).length;
  return { running: active.length - needsYou, needsYou };
}
