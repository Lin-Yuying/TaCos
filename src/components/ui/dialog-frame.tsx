"use client";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { useT } from "@/components/i18n-context";

/**
 * The dialog of design-final-20261204 (kit `.dlg`): centred on the window 90 px from the top,
 * radius 14, a 48 px head with where it comes from ("Sidebar", "Plugins") and a close button,
 * a 16 px title, the body, and a footer row above a hairline. The scrim covers the sidebar too.
 */
export const DIALOG_LABEL = "text-small text-faint";
export const DIALOG_ROW = "flex h-9 items-center gap-2.5 rounded-[9px] border border-border px-2.5 text-body";
export const DIALOG_BTN = "inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-bg px-3 text-small font-medium text-text transition-[color,background-color,border-color,opacity,scale] duration-120 ease-out hover:bg-active active:enabled:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring";
export const DIALOG_TEXT_BTN = "inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-small text-muted transition-[color,background-color,scale] duration-120 ease-out hover:bg-active hover:text-text active:enabled:scale-[0.97] [&>svg]:size-3.5";

export function DialogFrame({ open = true, onClose, from, title, children, footer, width = 520, top = 90 }: {
  open?: boolean;
  onClose: () => void;
  /** Where the dialog was opened from, shown in the head: "Sidebar", "Plugins". */
  from: string;
  /** The 16 px title under the head. Without one the head text names the dialog (p14/03). */
  title?: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  top?: number;
}) {
  const t = useT();
  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="tacos-scrim fixed inset-0 z-[60] bg-[var(--color-scrim)]" />
        <Dialog.Content
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            event.stopPropagation();
            if (document.querySelector('[data-radix-popper-content-wrapper], [role="menu"][data-state="open"]')) {
              event.preventDefault();
            }
          }}
          style={{ width, top }}
          className="tacos-dialog fixed left-1/2 z-[70] flex max-h-[calc(100dvh-120px)] max-w-[calc(100vw-32px)] -translate-x-1/2 flex-col overflow-hidden rounded-[14px] bg-bg shadow-[var(--shadow-dialog)]"
        >
          <div className="flex h-12 shrink-0 items-center gap-1.5 pl-5 pr-2.5 text-small text-muted">
            {title ? <span>{from}</span> : <Dialog.Title className="m-0 text-small font-normal text-muted">{from}</Dialog.Title>}
            <span className="flex-1" />
            <Dialog.Close aria-label={t("Close")} className="grid size-[30px] place-items-center rounded-lg text-muted transition-colors hover:bg-active hover:text-text">
              <X size={16} />
            </Dialog.Close>
          </div>
          <div className="flex min-h-0 flex-col gap-2.5 overflow-y-auto overscroll-contain px-5 pb-4">
            {title && <Dialog.Title className="m-0 text-lead font-semibold text-text">{title}</Dialog.Title>}
            {children}
          </div>
          {footer && <div className="flex shrink-0 items-center gap-2 border-t border-border-soft py-3 pl-5 pr-4">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** The kit `.sw` switch: 30x18, dark when on. */
export function Switch({ checked, onChange, label, disabled = false }: { checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-[18px] w-[30px] shrink-0 rounded-full transition-[background-color,scale] duration-150 ease-out active:enabled:scale-[0.96] disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${checked ? "bg-control-accent" : "bg-border-strong"}`}
    >
      <span className={`absolute left-[2px] top-[2px] size-[14px] rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,.2)] transition-transform duration-180 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${checked ? "translate-x-[12px]" : "translate-x-0"}`} />
    </button>
  );
}
