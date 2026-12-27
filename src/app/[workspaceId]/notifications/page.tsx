import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getSessionUser, requireWorkspace } from "@/lib/auth";
import {
  getNotificationPrefs,
  INBOX_SHOW_TYPES,
  listNotificationMutes,
  listNotificationPage,
  notificationCounts,
  type InboxShow,
} from "@/lib/issues";
import { NOTIFICATION_EVENT_GROUPS } from "@/lib/notification-constants";
import { inboxReviews, memberFaces } from "@/lib/org/inbox";
import { NotificationsView, type InboxViewName } from "@/components/notifications-view";

// Inbox (design-final p01): Unread, Review and All; 3.0's Mentions and Assigned tabs became
// the Show filter, and its Reviews tab and /review page became Review.
const OLD_TABS: Record<string, { tab: InboxViewName; show?: InboxShow }> = {
  mentions: { tab: "all", show: "mentions" },
  assigned: { tab: "all", show: "assigned" },
  reviews: { tab: "review" },
};

// Deliberately no Suspense boundary: the inbox refreshes itself after every read, archive and
// live pulse, and a boundary would swap the list for the skeleton each time — taking the row
// the reader had just opened with it. The route blocks instead, so the client keeps the
// current rows on screen until the next render arrives.
export const instant = false;

export default async function NotificationsPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Request time before anything else: the session check reads the clock, and a prerendered
  // page would freeze that to build time.
  await connection();
  const { workspaceId } = await params;
  const query = await searchParams;
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const ws = await requireWorkspace(workspaceId);
  const tabParam = typeof query.tab === "string" ? query.tab : "";
  const showParam = typeof query.show === "string" ? query.show : "";
  if (Object.hasOwn(OLD_TABS, tabParam)) {
    const next = OLD_TABS[tabParam];
    redirect(`/${workspaceId}/notifications?tab=${next.tab}${next.show ? `&show=${next.show}` : ""}`);
  }
  const view: InboxViewName = tabParam === "review" || tabParam === "all" ? tabParam : "unread";
  const show: InboxShow = Object.hasOwn(INBOX_SHOW_TYPES, showParam) ? (showParam as InboxShow) : "everything";
  const q = typeof query.q === "string" ? query.q : "";
  const cursor = typeof query.cursor === "string" ? query.cursor : null;
  const [page, counts, prefs, mutes, reviews] = await Promise.all([
    view === "review" ? Promise.resolve({ rows: [], nextCursor: null }) : listNotificationPage(workspaceId, ws.user.id, { tab: view, q, cursor, show }),
    notificationCounts(workspaceId, ws.user.id),
    getNotificationPrefs(workspaceId, ws.user.id),
    listNotificationMutes(workspaceId, ws.user.id),
    inboxReviews(workspaceId, ws.user.id),
  ]);
  return (
    <NotificationsView
      workspaceId={workspaceId}
      items={page.rows}
      nextCursor={page.nextCursor}
      view={view}
      show={show}
      initialQuery={q}
      counts={counts}
      reviews={reviews}
      faces={memberFaces(workspaceId)}
      prefs={prefs}
      mutes={mutes}
      eventGroups={NOTIFICATION_EVENT_GROUPS.map((group) => ({
        id: group.id,
        label: group.label,
      }))}
    />
  );
}
