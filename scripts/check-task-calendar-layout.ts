import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React, { createElement as el } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { revealCalendarToday } from "../src/lib/ui/task-calendar-today";
import { isCalendarTrayDrop } from "../src/lib/ui/task-calendar-drag";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";

async function main() {
  let animationCount = 0;
  const todayCell = {
    getBoundingClientRect: () => ({ top: 560, bottom: 610, height: 50 }),
    querySelector: () => ({ animate: () => { animationCount += 1; } }),
  };
  const viewport = {
    scrollTop: 30,
    clientHeight: 380,
    getBoundingClientRect: () => ({ top: 50, bottom: 430 }),
    querySelector: (selector: string) => selector.includes("2026-11-28") ? todayCell : null,
  };
  const scroller = viewport as unknown as HTMLElement;
  assert.ok(!revealCalendarToday(scroller, "2026-11-27", false), "wait for the new range to render");
  assert.ok(revealCalendarToday(scroller, "2026-11-28", false));
  assert.equal(viewport.scrollTop, 375, "scroll only the calendar to its today cell");
  assert.equal(animationCount, 1);
  revealCalendarToday(scroller, "2026-11-28", true);
  assert.equal(animationCount, 1, "respect reduced motion");

  const coveredCell = {
    ...todayCell,
    getBoundingClientRect: () => ({ top: 80, bottom: 130, height: 50 }),
  };
  const stickyViewport = {
    ...viewport, scrollTop: 250,
    querySelector: (selector: string) => selector === ".task-calendar-sticky-header"
      ? { getBoundingClientRect: () => ({ height: 60 }) }
      : coveredCell,
  };
  revealCalendarToday(stickyViewport as unknown as HTMLElement, "2026-11-28", true);
  assert.equal(stickyViewport.scrollTop, 85, "Today scrolls a date out from under the pinned toolbar");

  const trayBounds = { left: 250, right: 1000, top: 750, bottom: 820 };
  assert.ok(isCalendarTrayDrop({ type: "mouseup", clientX: 420, clientY: 780 }, trayBounds));
  assert.ok(isCalendarTrayDrop({ type: "touchend", changedTouches: [{clientX: 420, clientY: 780}] }, trayBounds));
  assert.ok(!isCalendarTrayDrop({ type: "mouseup", clientX: 420, clientY: 700 }, trayBounds));
  assert.ok(!isCalendarTrayDrop({ type: "mouseup", clientX: 180, clientY: 780 }, trayBounds));
  assert.ok(!isCalendarTrayDrop({ type: "touchcancel", changedTouches: [{clientX: 420, clientY: 780}] }, trayBounds));

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-calendar-layout-"));
  process.env.TACOS_DATA_DIR = directory;
  const { closeDb, getDb } = await import("../src/db/client");
  const { projects, users } = await import("../src/db/schema");
  const { createIssue, updateIssue, getIssueDetail } = await import("../src/lib/issues");
  const db = getDb();
  const [project] = await db.select().from(projects).limit(1);
  const [user] = await db.select().from(users).limit(1);
  const workspaceId = project.workspaceId;
  const actor = { kind: "user" as const, userId: user.id, displayName: user.displayName };
  const { issue } = await createIssue(workspaceId, { title: "Synthetic undated task", project: project.key }, actor);
  assert.equal(issue.dueDate, null);

  Object.assign(globalThis, { React });
  const require = createRequire(import.meta.url);
  const previousCssLoader = require.extensions[".css"];
  require.extensions[".css"] = () => {};
  try {
    const Calendar = (require("../src/components/task-calendar") as typeof import("../src/components/task-calendar")).default;
    const { IssueBoard } = require("../src/components/issue-board") as typeof import("../src/components/issue-board");
    const { UIProvider } = require("../src/components/ui-context") as typeof import("../src/components/ui-context");
    const render = (children: React.ReactNode) => renderToStaticMarkup(el(
      AppRouterContext.Provider, { value: {} as NonNullable<React.ContextType<typeof AppRouterContext>> },
      el(PathnameContext.Provider, { value: "/test/tasks" },
        el(SearchParamsContext.Provider, { value: new URLSearchParams() },
          el(UIProvider, { userId: user.id, workspaceId, children }))),
    ));
    const before = render(el(Calendar, { workspaceId, issues: [issue] }));
    const today = (before.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? []).find((button) => />Today</i.test(button));
    assert.ok(today, "Today must be available in the current month");
    assert.match(before, /class="[^"]*task-calendar-sticky-header[^"]*"/, "the entire rendered toolbar gets pinned, not just its title");
    assert.match(fs.readFileSync("src/app/globals.css", "utf8"),
      /\.task-calendar \.task-calendar-sticky-header\s*\{\s*position: sticky;\s*inset-block-start: 0;/);

    const compactControls = (before.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [])
      .filter((button) => button.includes("task-calendar-toolbar-button"));
    assert.equal(compactControls.length, 6, "only the six navigation buttons receive compact styling");
    assert.equal(compactControls.filter((button) => /<svg\b/.test(button)).length, 2, "both pagination buttons keep their arrow icons");
    assert.doesNotMatch(today, /(?:aria-)?disabled(?:[= >])/, "Today is clickable even within its own range");
    assert.match(before, /data-calendar-today-number[^>]*rounded-full border-2 border-danger[^>]* text-text[^>]*>\d{1,2}<\/span>/);
    assert.match(before, /role="cell"[^>]*aria-current="date"[^>]*data-date=/, "the CSS targets the entire today cell");
    assert.match(
      fs.readFileSync(path.resolve("src/app/globals.css"), "utf8"),
      /\.task-calendar \[role="cell"\]\[data-date\]\[aria-current="date"\]\s*\{\s*background-color: var\(--color-bg\) !important;/,
      "the theme's cell tint is overridden directly",
    );
    const styledCells = before.match(/<(?:div|td)\b[^>]*role="cell"[^>]*>/g) ?? [];
    assert.ok(styledCells.length >= 28, "month renders day cells");
    for (const cell of styledCells) {
      assert.doesNotMatch(cell, /(?:\s|")h-\[\d+px\]|(?:\s|;)height:\s*\d+px/,
        "day cells must stretch to the week row rather than stopping at a fixed height");
    }
    const month = before.indexOf("data-calendar-month");
    const tray = before.indexOf("data-unscheduled-tray");
    assert.ok(month !== -1 && tray > month, "calendar goes above the horizontal tray");
    assert.match(before, /data-unscheduled-task[^>]*data-title="Synthetic undated task"/);
    assert.match(before, /data-unscheduled-tray[^>]*overflow-x-auto/);
    for (const label of ["Day", "Month", "Year"]) {
      assert.match(before, new RegExp(">" + label + "<", "i"), `missing the ${label} option`);
    }

    const chosenDay = "2026-11-30";
    const rescheduled = await updateIssue(workspaceId, issue.id, { dueDate: chosenDay, reminder: "7d" }, actor);
    assert.equal((await getIssueDetail(workspaceId, issue.id))?.issue.dueDate, chosenDay);
    const after = render(el(Calendar, { workspaceId, issues: [rescheduled.issue] }));
    assert.doesNotMatch(after, /data-unscheduled-task/);
    assert.match(after, /data-unschedule-drop-zone/, "empty tray must still accept scheduled tasks");
    const unscheduled = await updateIssue(workspaceId, issue.id, { dueDate: null }, actor);
    assert.equal((await getIssueDetail(workspaceId, issue.id))?.issue.dueDate, null);
    assert.equal(unscheduled.issue.reminder, null, "clearing due date also clears its relative reminder");
    assert.match(render(el(Calendar, { workspaceId, issues: [unscheduled.issue] })), /data-unscheduled-task/);

    const date = new Date();
    const inView = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-01`;
    const sameDay = Array.from({ length: 6 }, (_, index) => ({
      ...issue, id: `layout-task-${index}`, title: `A longer job title ${index}`, dueDate: inView,
    }));
    const followingMonth = new Date(date.getFullYear(), date.getMonth() + 1, 1);
    const nextDate = `${followingMonth.getFullYear()}-${String(followingMonth.getMonth() + 1).padStart(2, "0")}-01`;
    const adjacent = { ...issue, id: "next-month", title: "Next month outside current grid", dueDate: nextDate };
    const busyDay = render(el(Calendar, { workspaceId, issues: [...sameDay, adjacent] }));
    assert.doesNotMatch(busyDay, /Next month outside current grid/, "the monthly grid must not show an adjacent month's tasks");
    for (const item of sameDay) assert.ok(busyDay.includes(`title="${item.title}"`), `missing ${item.title}`);
    assert.match(busyDay, /min-w-0 truncate" title="A longer job title/);

    const board = render(el(IssueBoard, { issues: [], workspaceId, currentUserId: user.id }));
    assert.match(board, /grid-template-columns:repeat\(4, minmax\(176px, 1fr\)\)/);
    assert.match(board, /data-board-group="status:canceled"/);
  } finally {
    if (previousCssLoader) require.extensions[".css"] = previousCssLoader;
    else delete require.extensions[".css"];
    closeDb();
    fs.rmSync(directory, { recursive: true, force: true });
  }
  console.log("check-task-calendar-layout: pass");
}
void main().then(() => process.exit(0), (error: unknown) => { console.error(error); process.exit(1); });
