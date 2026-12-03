import { PRIORITY_META, type Priority } from "@/lib/constants";

export const TASK_CHIP_FRAME = "inline-flex max-w-full items-center gap-1 rounded-[4px] border border-border bg-elevated px-1.5 align-baseline text-small font-medium leading-[18px] text-text shadow-[0_1px_2px_rgba(0,0,0,0.14)]";
export const TASK_CHIP_HOVER = "cursor-pointer transition-colors hover:border-border-strong hover:bg-border";

export function priorityGlyphParts(priority: Priority) {
  const rect = (x: number, y: number, width: number, height: number, rx: number, fill: string, stroke?: string) =>
    ({ tag: "rect" as const, attrs: { x, y, width, height, rx, fill, stroke } });
  if (priority === 4) return [
    rect(0, 0, 14, 14, 3.5, "#f2994a"),
    rect(6.2, 2.6, 1.6, 6, 0.8, "#fff"),
    { tag: "circle" as const, attrs: { cx: 7, cy: 11.1, r: 0.95, fill: "#fff" } },
  ];
  const color = PRIORITY_META[priority].color;
  return [[1.2, 8.4, 5.2], [5.7, 6, 7.6], [10.2, 3.6, 10]].map(([x, y, h], i) =>
    i < priority ? rect(x, y, 2.6, h, 1.3, color) : rect(x + 0.3, y + 0.3, 2, h - 0.6, 1, "none", "#c9c9c9")
  );
}
