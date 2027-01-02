"use client";
import * as Dialog from "@radix-ui/react-dialog";
import type { ReactNode } from "react";

export const MODAL_HEAD = "flex items-center gap-2 px-5 pb-2 pt-4";
export const MODAL_TITLE = "min-w-0 flex-1 text-balance text-lead font-semibold";
export const MODAL_BODY = "flex flex-col gap-3 px-5 pb-4 text-body";
export const MODAL_FOOT = "flex justify-end gap-2 border-t border-border-soft px-5 py-3";

// Every overlay centers on the window, like the command palette: the scrim dims the whole
// window, sidebar included, and a dialog opened from the palette lands where the palette was.
export function Modal({ open, onClose, title, children, className = "max-w-[640px]", bare = false, onCloseAutoFocus }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; className?: string; bare?: boolean;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  return <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
    <Dialog.Portal><Dialog.Overlay className="tacos-scrim fixed inset-0 z-[60] bg-[var(--color-scrim)]" />
      <Dialog.Content aria-describedby={undefined} onEscapeKeyDown={(e) => {
          e.stopPropagation();
          if (document.querySelector('[data-radix-popper-content-wrapper], [role="menu"][data-state="open"]')) {
            e.preventDefault();
          }
        }} onCloseAutoFocus={onCloseAutoFocus}
        className={`tacos-dialog fixed left-1/2 top-[min(6rem,12dvh)] z-[70] max-h-[calc(100dvh-7rem)] w-[92vw] -translate-x-1/2 overflow-x-hidden overflow-y-auto overscroll-contain rounded-[14px] bg-bg shadow-[var(--shadow-dialog)] ${bare ? "" : "p-4"} ${className}`}>
        <Dialog.Title className="sr-only">{title}</Dialog.Title>{children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
