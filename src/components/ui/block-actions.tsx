"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Copy, Trash2 } from "lucide-react";
import { useT } from "@/components/i18n-context";
import { BLOCK_TURNS, type BlockTurn } from "@/lib/editor/block-turn";
import { FloatingPanel } from "./suggestion-menu";

export type BlockActionsMode = "insert" | "actions";

export function BlockActions({ anchor, mode, onClose, onType, onDuplicate, onDelete, testId }: {
  anchor: HTMLElement;
  mode: BlockActionsMode;
  onClose: () => void;
  onType?: (type: BlockTurn) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  testId?: string;
}) {
  const t = useT();
  const [types, setTypes] = useState(mode === "insert");
  const fallback = useRef(anchor.getBoundingClientRect());
  useEffect(() => {
    const click = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest("[data-md-block-menu]") && !anchor.contains(event.target)) onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        onClose();
        anchor.focus({ preventScroll: true });
      }
    };
    document.addEventListener("pointerdown", click);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", click);
      document.removeEventListener("keydown", key);
    };
  }, [anchor, onClose]);
  const item = "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-body text-text hover:bg-elevated focus-visible:bg-elevated focus-visible:outline-none";
  const run = (action: () => void) => { onClose(); action(); };
  return <FloatingPanel rect={() => {
    const rect = anchor.getBoundingClientRect();
    if (rect.width && rect.height) fallback.current = rect;
    return fallback.current;
  }} context={anchor}
    initialFocus="button" testId={testId} className="z-[90] w-44 overflow-y-auto rounded-lg border border-border bg-overlay p-1 shadow-xl">
    <div data-md-block-menu role="dialog" aria-label={t(mode === "insert" ? "Insert block" : "Block actions")}>
      {types ? <>
        <div className={`mb-1 flex min-h-6 items-center gap-1 border-b border-border-soft pb-1 pt-1.5 text-meta font-medium text-faint ${mode === "actions" ? "px-1" : "px-2"}`}>
          {mode === "actions" && <button type="button" aria-label={t("Back")} onClick={() => setTypes(false)} className="rounded p-1 hover:bg-elevated"><ChevronLeft size={12} /></button>}
          {t(mode === "insert" ? "Insert block" : "Turn into")}
        </div>
        {BLOCK_TURNS.map(({ turn, label }) => <button key={turn} type="button" className={item}
          onClick={() => run(() => onType?.(turn))}>{t(label)}</button>)}
      </> : <>
        {onType && <button type="button" className={item} onClick={() => setTypes(true)}>{t("Turn into")}<ChevronRight size={13} className="ml-auto text-faint" /></button>}
        <button type="button" className={item} onClick={() => run(onDuplicate)}><Copy size={13} aria-hidden />{t("Duplicate")}</button>
        <button type="button" className={`${item} hover:text-danger`} onClick={() => run(onDelete)}><Trash2 size={13} aria-hidden />{t("Delete")}</button>
      </>}
    </div>
  </FloatingPanel>;
}
