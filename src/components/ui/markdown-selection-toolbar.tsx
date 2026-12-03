"use client";

import { useLayoutEffect, useRef, type HTMLAttributes, type RefObject } from "react";

const GAP = 8;
const PAD = 8;

function union(boxes: DOMRect[]): DOMRect | null {
  const visible = boxes.filter((box) => box.width > 0 && box.height > 0);
  if (!visible.length) return null;
  const left = Math.min(...visible.map((box) => box.left));
  const top = Math.min(...visible.map((box) => box.top));
  return new DOMRect(left, top, Math.max(...visible.map((box) => box.right)) - left,
    Math.max(...visible.map((box) => box.bottom)) - top);
}

export function selectionToolbarPosition(anchor: DOMRect, width: number, height: number, vw: number, vh: number) {
  const x = Math.max(PAD, Math.min(anchor.left, vw - PAD - width));
  if (anchor.top - GAP - height >= PAD) return { x, y: anchor.top - GAP - height };
  if (anchor.bottom + GAP + height <= vh - PAD) return { x, y: Math.max(PAD, anchor.bottom + GAP) };
  const y = Math.max(PAD, Math.min(anchor.top, vh - PAD - height));
  if (anchor.right + GAP + width <= vw - PAD) return { x: anchor.right + GAP, y };
  if (anchor.left - GAP - width >= PAD) return { x: anchor.left - GAP - width, y };
  return null;
}

export function MarkdownSelectionToolbar({ editorRoot, selectionKey, keepAnchor, ...props }: HTMLAttributes<HTMLDivElement> & {
  editorRoot: RefObject<HTMLDivElement | null>;
  selectionKey: unknown;
  keepAnchor?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const lastAnchor = useRef<DOMRect | null>(null);
  const pointerSelecting = useRef(false);
  useLayoutEffect(() => {
    const bar = ref.current, root = editorRoot.current;
    if (!bar || !root) return;
    const win = root.ownerDocument.defaultView;
    if (!win) return;
    let frame = 0;
    function place() {
      frame = 0;
      if (!bar || !root || !win || pointerSelecting.current) return;
      const active = root.ownerDocument.activeElement;
      const selection = root.ownerDocument.getSelection();
      let rect: DOMRect | null = null;
      if (active instanceof HTMLTextAreaElement && root.contains(active) && active.selectionStart !== active.selectionEnd) {
        rect = active.getBoundingClientRect();
      } else if (selection && !selection.isCollapsed && selection.rangeCount &&
          root.contains(selection.anchorNode) && root.contains(selection.focusNode)) {
        rect = union(Array.from(selection.getRangeAt(0).getClientRects()));
      } else {
        rect = union(Array.from(root.querySelectorAll("[data-markdown-range]"), (node) => node.getBoundingClientRect()));
      }
      if (!rect && keepAnchor) rect = lastAnchor.current;
      if (rect) lastAnchor.current = rect;
      if (rect) {
        let top = Math.max(0, rect.top), bottom = Math.min(win.innerHeight, rect.bottom);
        for (let element: HTMLElement | null = root; element; element = element.parentElement) {
          if (!/^(auto|scroll|hidden|clip)$/.test(win.getComputedStyle(element).overflowY)) continue;
          const clip = element.getBoundingClientRect();
          top = Math.max(top, clip.top);
          bottom = Math.min(bottom, clip.bottom);
        }
        rect = bottom > top ? new DOMRect(rect.left, top, rect.width, bottom - top) : null;
      }
      if (!rect) {
        bar.style.visibility = "hidden";
        return;
      }
      const width = bar.offsetWidth;
      const height = bar.offsetHeight;
      const point = selectionToolbarPosition(rect, width, height, win.innerWidth, win.innerHeight);
      bar.style.visibility = point ? "visible" : "hidden";
      if (point) {
        bar.style.left = `${point.x}px`;
        bar.style.top = `${point.y}px`;
      }
    }
    const schedule = () => { if (!frame && !pointerSelecting.current) frame = win.requestAnimationFrame(place); };
    function start(event: PointerEvent) {
      if (event.button !== 0 || !root?.contains(event.target as Node) ||
          bar?.contains(event.target as Node)) return;
      pointerSelecting.current = true;
      if (bar) bar.style.visibility = "hidden";
    }
    function finish() {
      if (!pointerSelecting.current) return;
      pointerSelecting.current = false;
      schedule();
    }
    win.addEventListener("pointerdown", start, true);
    win.addEventListener("pointerup", finish, true);
    win.addEventListener("pointercancel", finish, true);
    win.addEventListener("blur", finish);
    const observer = new ResizeObserver(schedule);
    observer.observe(bar);
    observer.observe(root);
    win.addEventListener("resize", schedule);
    win.addEventListener("scroll", schedule, true);
    root.ownerDocument.addEventListener("selectionchange", schedule);
    place();
    return () => {
      observer.disconnect();
      win.removeEventListener("pointerdown", start, true);
      win.removeEventListener("pointerup", finish, true);
      win.removeEventListener("pointercancel", finish, true);
      win.removeEventListener("blur", finish);
      win.removeEventListener("resize", schedule);
      win.removeEventListener("scroll", schedule, true);
      root.ownerDocument.removeEventListener("selectionchange", schedule);
      if (frame) win.cancelAnimationFrame(frame);
    };
  }, [editorRoot, selectionKey, keepAnchor]);
  return <div {...props} ref={ref} style={{ left: 0, top: 0, width: "max-content", maxWidth: "calc(100vw - 16px)", visibility: "hidden", ...props.style }} />;
}
