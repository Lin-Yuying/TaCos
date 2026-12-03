type Point = { clientX: number; clientY: number };
type Release = { type: string; changedTouches?: ArrayLike<Point>; clientX?: number; clientY?: number };
type Bounds = Pick<DOMRectReadOnly, "left" | "right" | "top" | "bottom">;

/** End coordinates, not the original task or its drag mirror, determine the drop target. */
export function isCalendarTrayDrop(release: Release, bounds: Bounds): boolean {
  if (release.type.endsWith("cancel")) return false;
  const touch = release.changedTouches?.[0];
  const x = touch?.clientX ?? release.clientX;
  const y = touch?.clientY ?? release.clientY;
  return x !== undefined && y !== undefined
    && x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom;
}
