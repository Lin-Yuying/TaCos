/**
 * Task navigation: four sidebar queues, the other three task views as quick filters in
 * the task list header, and a My Tasks heading that is not the member's name.
 */
import fs from "node:fs";
import path from "node:path";

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function read(rel: string): string {
  return fs.readFileSync(path.join(process.cwd(), rel), "utf8");
}

function slice(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert(from >= 0 && to > from, `could not slice ${start} … ${end}`);
  return source.slice(from, to);
}

function main() {
  const shell = read("src/components/workspace-shell.tsx");
  const sidebar = slice(shell, "function SidebarNav(", "// Polled once by the shell");
  const rail = slice(shell, "function SidebarRail(", "function useSidebarWidth(");

  // Snapshot design-final-20261204 p25: the sidebar has one Tasks row (its views are tabs on
  // the Tasks page). Annotation p01-1 (2026-12-05): Review is a branch of the Inbox, so its
  // only row opens the Inbox's Review tab and sits right under Inbox.
  const main = slice(sidebar, "<SidebarSearchButton />", "data-sidebar-scroll");
  assert(main.includes('t("Tasks")'), "sidebar must keep the Tasks row");
  for (const gone of ['t("My Tasks")', 't("Open Tasks")']) {
    assert(!main.includes(gone), `sidebar must not list ${gone} as its own row`);
  }
  assert(main.split('t("Review")').length === 2, "the sidebar has one Review row");
  const inboxAt = main.indexOf('{t("Inbox")}');
  const reviewAt = main.indexOf("/notifications?tab=review");
  assert(inboxAt >= 0 && reviewAt > inboxAt && reviewAt < main.indexOf('t("Tasks")'),
    "the Review row opens Inbox › Review and sits between Inbox and Tasks");
  assert(!sidebar.includes('tasks: (<div data-sidebar-section="tasks"'), "the old Tasks group stays out of the sidebar");
  for (const [name, body] of [
    ["sidebar", sidebar],
    ["rail", rail],
  ] as const) {
    // p25/04: the 56 px rail has one Tasks icon too; no task queues. Only the full sidebar
    // has the Review branch under Inbox.
    for (const gone of name === "rail" ? ['t("My Tasks")', 't("Open Tasks")', 't("Review")'] : ['t("My Tasks")', 't("Open Tasks")']) {
      assert(!body.includes(gone), `${name} must not list ${gone}`);
    }
    // The three filters that moved to the list header must not come back as rows.
    assert(
      !body.includes('link({ view: "active" })') && !body.includes("?view=active"),
      `${name} must not list the Active view`,
    );
    assert(
      !body.includes('link({ view: "all", assignee: "none" })') &&
        !body.includes("?view=all&assignee=none") &&
        !body.includes("?assignee=none"),
      `${name} must not list the Unassigned view`,
    );
    assert(
      !body.includes('link({ view: "agent" })') && !body.includes("?view=agent"),
      `${name} must not list the Agent tasks view`,
    );
  }
  // The quick filters live on the Tasks page, so the one Tasks row is active on every one of them.
  assert(sidebar.includes("active={pathname === `/${workspaceId}`}"), "the Tasks row is active on the Tasks page whatever the filter");

  const header = read("src/components/list-header.tsx");
  assert(header.includes("<h1 data-task-quick-views"), "the title itself is the quick-filter control");
  assert(
    header.includes('ariaLabel={`${t("Task scope")}: ${heading}`}'),
    "the scope trigger must expose its purpose and current heading",
  );
  assert(!header.includes("quickViewsWide") && !header.includes("SAVE_VIEW_EVENT"), "narrow and wide layouts share the title dropdown, not extra buttons");
  assert(header.includes('label: "Active"'), "keep the Active label");
  assert(header.includes('label: "Agent tasks", group: "agent"') && header.includes('label: "Delegated tasks", group: "agent"'), "Agent-related scopes share a second group");
  assert(header.includes('all: view === "all" && !assigneeParam'), "Open Tasks and My Tasks are not mislabeled as All Tasks");
  for (const view of ['view: "active"', 'assignee: "none"', 'view: "agent"']) {
    assert(header.includes(view), `quick filters must link ${view}`);
  }
  assert(
    header.includes('assigneeParam === "me"') && header.includes('t("My Tasks")'),
    "My Tasks heading must use its own label, not the member's name",
  );

  const uiContext = read("src/components/ui-context.tsx");
  const layoutKey = slice(uiContext, "const layoutKey =", "const [storedLayout,");
  assert(layoutKey.includes("${pathname}") && !layoutKey.includes("params.get"), "layout preference is per page, not per filter");
  const buildUrl = slice(header, "function buildUrl(", "export function TaskListHeading");
  assert(buildUrl.includes("new URL(window.location.href)") && !buildUrl.includes("viewId"), "changing filters must carry forward the saved view and detail pane");
  const issueLayout = read("src/components/issue-layout.tsx");
  assert(issueLayout.indexOf("<TaskCalendar workspaceId=") < issueLayout.indexOf("shown.length === 0 ? ("), "an empty scope must keep the calendar mounted");

  // The removed shortcuts remain available as task filters.
  const taskView = read("src/lib/task-view.ts");
  assert(taskView.includes('"source"'), "task views must offer a Source filter");
  assert(taskView.includes('filter.value === "active"'), "Active must match the two open statuses");
  const bar = read("src/components/task-view-bar.tsx");
  for (const choice of ['value: "active"', 'key === "source"', 'value: "agent"', 'value: "person"']) {
    assert(bar.includes(choice), `filter choices must include ${choice}`);
  }
  assert(!bar.includes('t("Saved views")'), "the toolbar no longer offers the Saved views shortcut");
  assert(bar.includes('t("Filter")') && bar.includes('t("Sort")') && bar.includes('t("Display")'),
    "Filter, Sort, and Display remain in the task toolbar");
  const menu = read("src/components/menu.tsx");
  assert(menu.includes("aria-label={ariaLabel}"), "menu triggers must support an explicit accessible name");

  // Badge counts for the two queues that carry work to do.
  // p25: neither the sidebar nor the rail has queue rows; review requests count in the Inbox.
  assert(rail.includes("const inboxCount = (unread ?? 0) + reviewTasks;"), "the rail's Inbox dot includes review requests");
  const layout = read("src/app/[workspaceId]/layout.tsx");
  // Review requests (runs waiting for this member plus agent-published tasks) feed the Inbox count.
  assert(layout.includes("countOpenTasks") && layout.includes("reviewRequestCount"), "the layout must count both queues");
  // Inbox › Review (p05/03) is the one list; the sidebar counts it, agent-published tasks included.
  assert(read("src/lib/org/sidebar-counts.ts").includes("inboxReviewCount") && read("src/lib/org/inbox.ts").includes("listPendingReview"), "review requests include agent-published tasks");
  assert(sidebar.includes("const inboxCount = (unread ?? 0) + reviewTasks"), "the Inbox number adds review requests to unread notices");
  const issues = read("src/lib/issues.ts");
  assert(
    issues.includes("export async function countOpenTasks") &&
      issues.includes("export async function countPendingReview"),
    "issues.ts must expose both queue counts",
  );

  const zh = read("src/lib/i18n/zh.ts");
  for (const copy of [
    '"My Tasks": "我的任务"',
    'Active: "未完成"',
    'Unassigned: "未分配"',
    '"Agent tasks": "Agent 任务"',
    '"Task scope": "任务范围"',
    '"Saved views": "已保存视图"',
    'Review: "待审核"',
  ]) {
    assert(zh.includes(copy), `missing Chinese label ${copy}`);
  }

  console.log("check-task-quick-views: pass");
}

try {
  main();
} catch (err) {
  console.error("check-task-quick-views: fail -", err instanceof Error ? err.message : err);
  process.exit(1);
}
