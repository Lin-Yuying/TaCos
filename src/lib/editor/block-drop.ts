/** Select an insertion boundary by block midpoints, including the space between blocks. */
export function blockBoundaryAtY(
  y: number,
  count: number,
  rectAt: (index: number) => Pick<DOMRect, "top" | "height">,
): number {
  let start = 0;
  let end = count;
  while (start < end) {
    const index = (start + end) >>> 1;
    const rect = rectAt(index);
    if (y < rect.top + rect.height / 2) end = index;
    else start = index + 1;
  }
  return start;
}

/** Include the drag gutter, but not the part clipped by a scroll pane or split view. */
export function blockDropLeftInset(editor: HTMLElement, gutter = 32): number {
  const box = editor.getBoundingClientRect();
  let left = Math.max(0, box.left - gutter);
  const view = editor.ownerDocument.defaultView;
  if (!view) return left - box.left;
  for (let ancestor = editor.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (!/^(auto|scroll|hidden|clip)$/.test(view.getComputedStyle(ancestor).overflowX)) continue;
    left = Math.max(left, ancestor.getBoundingClientRect().left + ancestor.clientLeft);
  }
  return left - box.left;
}
