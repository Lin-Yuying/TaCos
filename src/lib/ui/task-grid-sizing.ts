type SizedColumn = { id: string; size?: number; minSize?: number; maxSize?: number };

export const TASK_GRID_COLUMN_SIZES = {
  ref: { size: 124, minSize: 84 },
  title: { size: 240, minSize: 160 },
  status: { size: 120, minSize: 110 },
  priority: { size: 128, minSize: 122 },
  assignee: { size: 150, minSize: 108 },
  dueDate: { size: 140, minSize: 132 },
} as const;

export function boundGridColumnWidth(column: SizedColumn, width: number): number {
  return Math.min(column.maxSize ?? Number.MAX_SAFE_INTEGER, Math.max(column.minSize ?? 50, width));
}

// Give titles room to grow, but keep Status close even when optional columns are hidden.
const AUTO_TITLE_LIMIT = 344;
export function fittedTaskTitleWidth(columns: SizedColumn[], savedSizes: Record<string, number>, available: number): number | undefined {
  const title = columns.find(({ id }) => id === "title");
  if (!title || savedSizes.title !== undefined) return undefined;
  const otherWidth = columns.reduce((total, column) => column === title
    ? total
    : total + boundGridColumnWidth(column, savedSizes[column.id] ?? column.size ?? 150), 0);
  return Math.max(title.size ?? 150, boundGridColumnWidth(title, Math.min(AUTO_TITLE_LIMIT, available - otherWidth)));
}
