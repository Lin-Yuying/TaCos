import assert from "node:assert/strict";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DuePicker } from "../src/components/ui/due-picker";
import {
  boundGridColumnWidth,
  fittedTaskTitleWidth,
  TASK_GRID_COLUMN_SIZES,
} from "../src/lib/ui/task-grid-sizing";

const columns = Object.entries(TASK_GRID_COLUMN_SIZES).map(([id, sizing]) => ({ id, ...sizing }));
const priority = columns.find(({ id }) => id === "priority")!;
const due = columns.find(({ id }) => id === "dueDate")!;
assert.equal(boundGridColumnWidth(priority, 70), 122, "old saved priority width cannot clip the label");
assert.equal(boundGridColumnWidth(due, 88), 132, "old saved due-date width cannot force wrapping");
assert.equal(fittedTaskTitleWidth(columns, {}, 950), 288, "the title gets remaining space on a medium screen");
assert.equal(fittedTaskTitleWidth(columns, {}, 1100), 344, "extra space does not push the status column too far from the title");
assert.equal(fittedTaskTitleWidth(columns, {}, 500), 240, "narrow layout scrolls rather than squeezing content");
assert.equal(fittedTaskTitleWidth(columns, { title: 260 }, 1100), undefined, "manual title width wins");
assert.equal(fittedTaskTitleWidth(columns, { priority: 70 }, 950), 294, "the calculation uses the displayed width of legacy columns");
assert.equal(fittedTaskTitleWidth(columns.filter(({ id }) => id !== "dueDate"), {}, 1100), 344, "hidden columns free up room");

Object.assign(globalThis, { React }); // tsx uses the classic JSX transform here.
const reminder = "7d" as const;
const duePicker = (compact: boolean) => renderToStaticMarkup(createElement(DuePicker, {
  value: "2026-12-05", reminder, compact, onSave: async () => true,
}));
const compact = duePicker(true);
assert.match(compact, /whitespace-nowrap/);
assert.match(compact, /<span class="tabular-nums">2026-12-05<\/span>/);
assert.match(compact, /lucide-bell/);
assert.match(compact, /class="sr-only"> · 7 days before/);
assert.doesNotMatch(duePicker(false), /lucide-bell/);
console.log("check-task-grid-sizing: pass");
