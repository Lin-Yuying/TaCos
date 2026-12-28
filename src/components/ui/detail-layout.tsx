"use client";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";
import { useUI } from "@/components/ui-context";
import { useStoredJson } from "@/lib/use-stored-json";
import { useT } from "@/components/i18n-context";

const DetailVisibleWidthContext = createContext<number | null>(null);
const LIST_MIN = 360;
const DETAIL_MIN = 320;
// The kit's gap between the list card and the panel card (`.split`, 8px).
const SEPARATOR_WIDTH = 8;
const SPLIT_MIN = LIST_MIN + DETAIL_MIN + SEPARATOR_WIDTH + 32;
// 0 means "half the area" (annotation p02-2, 2026-12-05); a dragged width is kept in pixels.
const HALF = 0;

export function useDetailVisibleWidth() {
  return useContext(DetailVisibleWidthContext);
}

export function DetailLayout({ children, detail }: { children: ReactNode; detail: ReactNode }) {
  const { scope, openIssueId, openPageId, panelExpanded } = useUI();
  const t = useT();
  const path = usePathname();
  const projectPath = /^\/[^/]+\/projects\/[^/]+(?:\/issues)?\/?$/.test(path);
  // A task opens in half the area beside the list (annotation p02-2, 2026-12-05); you can drag it
  // and the width is remembered until a reset. A project's document always opens in half the area.
  const balancedProjectSplit = projectPath && Boolean(openPageId);
  const defaultHalf = balancedProjectSplit;
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const panel = usePanelRef();
  const active = !!(openIssueId || openPageId);
  const [rootWidth, setRootWidth] = useState(1280);
  const [listWidth, setListWidth] = useState<number | null>(null);
  // Move only the detail's host. Both the list and the open detail keep their
  // state and scroll position when the viewport crosses a breakpoint.
  const [host] = useState(() => {
    if (typeof document === "undefined") return null;
    const node = document.createElement("div");
    node.className = "flex h-full min-h-0 w-full min-w-0 flex-1 flex-col";
    return node;
  });
  const panelSlot = useRef<HTMLDivElement>(null);
  const overlaySlot = useRef<HTMLDivElement>(null);
  const split = active && rootWidth >= (defaultHalf ? Math.max(SPLIT_MIN, LIST_MIN * 2 + SEPARATOR_WIDTH) : SPLIT_MIN) && !panelExpanded;
  const sheet = active && !split;
  const detailKind = openIssueId ? "task" : "document";
  const [width, remember] = useStoredJson(`tacos.panel.width.v3.${scope}.${detailKind}`, HALF);
  const half = balancedProjectSplit || width === HALF;

  useEffect(() => {
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === root.current) setRootWidth(entry.contentRect.width);
        if (entry.target === list.current) setListWidth(entry.contentRect.width);
      }
    });
    if (root.current) observer.observe(root.current);
    if (list.current) observer.observe(list.current);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const slot = split ? panelSlot.current : overlaySlot.current;
    if (host && slot && host.parentElement !== slot) slot.appendChild(host);
  });

  useEffect(() => {
    if (!split || !balancedProjectSplit) return;
    // The splitter registers the new panel and its constraints after mount.
    const frame = requestAnimationFrame(() => panel.current?.resize("50%"));
    return () => cancelAnimationFrame(frame);
  }, [split, balancedProjectSplit, openIssueId, openPageId, panel]);

  // The list track mounted at 100%, so the new panel would get a squeezed share; give it its width.
  useEffect(() => {
    if (!split || balancedProjectSplit) return;
    const frame = requestAnimationFrame(() => panel.current?.resize(width === HALF ? "50%" : Math.max(DETAIL_MIN, width)));
    return () => cancelAnimationFrame(frame);
    // Only when the panel opens or changes kind; a drag changes `width` and must not be undone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [split, balancedProjectSplit, detailKind, panel]);

  function reset() {
    if (!balancedProjectSplit) remember(HALF);
    panel.current?.resize("50%");
  }

  return <div ref={root} data-detail-layout={split ? "split" : sheet ? "sheet" : "list"} className={`relative flex min-h-0 min-w-0 flex-1 ${split ? "bg-surface" : ""}`}>
    <Group orientation="horizontal" className="min-h-0 min-w-0 flex-1" onLayoutChanged={(_layout, meta) => {
      if (!split || defaultHalf || !meta.isUserInteraction) return;
      const size = panel.current?.getSize().inPixels;
      if (size && size >= DETAIL_MIN) remember(Math.round(size));
    }}>
      <Panel id="workspace-list" minSize={split ? LIST_MIN : 0} defaultSize="100%">
        <DetailVisibleWidthContext.Provider value={listWidth}>
          <div ref={list} data-detail-list inert={sheet} className={`@container flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-bg ${split ? "rounded-xl border border-border" : ""}`}>
            {children}
          </div>
        </DetailVisibleWidthContext.Provider>
      </Panel>
      {/* Remove the sizing track itself when no split is visible. A collapsed panel
          can retain its previous allocation; the sole list track must fill the group. */}
      {split && <Separator onDoubleClick={reset} onKeyDown={(e) => { if (e.key === "Home") reset(); }}
        aria-label={t("Resize detail panel")}
        style={{ width: SEPARATOR_WIDTH }}
        className="group relative flex shrink-0 cursor-col-resize items-center justify-center focus-visible:outline-none">
        <span aria-hidden className="h-10 w-[3px] rounded-full bg-transparent transition-[background-color,height] duration-150 ease-out group-hover:bg-border-strong group-focus-visible:bg-border-strong group-active:h-16 group-active:bg-muted" />
      </Separator>}
      {split && <Panel key={balancedProjectSplit ? `balanced-${detailKind}` : detailKind} id="workspace-detail" panelRef={panel}
        defaultSize={half ? "50%" : Math.max(DETAIL_MIN, width)}
        minSize={DETAIL_MIN} maxSize="100%">
        <div ref={panelSlot} data-detail-column className="flex h-full min-h-0 min-w-0 flex-col" />
      </Panel>}
    </Group>
    {sheet && <div ref={overlaySlot} className="absolute inset-0 z-30 flex min-h-0 min-w-0 flex-col" />}
    {host && createPortal(detail, host)}
    {split && !defaultHalf && width !== HALF && <button type="button" onClick={reset} aria-label={t("Reset panel width")} title={t("Reset panel width")} className="absolute bottom-2 right-2.5 z-40 inline-flex h-6 items-center justify-center rounded-md border border-border bg-bg px-1.5 text-caption text-faint shadow-[0_1px_3px_rgba(0,0,0,0.06)] transition-[color,background-color,scale] duration-120 ease-out hover:bg-active hover:text-text active:scale-[0.96]">↔</button>}
  </div>;
}
