"use client";

import { createContext, useContext, useEffect, useRef, useState, type PointerEvent, type ReactNode, type Ref } from "react";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { Check } from "lucide-react";

type MenuHover = { enter: (event: PointerEvent) => void; leave: (event: PointerEvent) => void };
const MenuHoverContext = createContext<MenuHover | null>(null);

export function Menu({ trigger, children, align = "left", side = "bottom", sideOffset = 6, width = 200, maxHeight, offset = 0, triggerClassName, className, onOpenChange, open: controlledOpen, ariaLabel, triggerRef, openOnHover = false, menuPage, disabled = false, scrollContent = true, padded = true }: {
  trigger: ReactNode | ((open: boolean) => ReactNode);
  children: (close: () => void) => ReactNode;
  align?: "left" | "right"; width?: number; maxHeight?: number; offset?: number;
  // Sidebar row menus open to the right of the row (design-final p25/05).
  side?: "bottom" | "right"; sideOffset?: number;
  triggerClassName?: string | ((open: boolean) => string); className?: string; onOpenChange?: (open: boolean) => void;
  // Controlled by a caller that also opens the menu from a keyboard shortcut.
  open?: boolean;
  ariaLabel?: string;
  triggerRef?: Ref<HTMLButtonElement>;
  openOnHover?: boolean;
  menuPage?: string | null;
  disabled?: boolean;
  /** Set false when the child renders its own pinned header/footer around a single scroll container. */
  scrollContent?: boolean;
  /** Set false for split-pane popovers whose columns sit flush against the rounded container edges. */
  padded?: boolean;
}) {
  const [uncontrolled, setUncontrolled] = useState(false);
  const open = controlledOpen ?? uncontrolled;
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const openedByPointer = useRef(false);
  // Whether the last thing done in the open menu was a click (vs a key): focus then returns to the
  // trigger without a focus ring, which otherwise draws a dark box around the chip just clicked.
  const pickedByPointer = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  const wrapper = useRef<HTMLSpanElement>(null);
  function cancelTimer() { clearTimeout(hoverTimer.current); hoverTimer.current = undefined; }
  useEffect(() => cancelTimer, []);
  function setOpen(next: boolean, hover = false) {
    cancelTimer();
    if (next) { openedByPointer.current = hover; pickedByPointer.current = false; }
    setUncontrolled(next);
    onOpenChange?.(next);
  }
  useEffect(() => {
    if (!menuPage) return;
    const frame = requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>('[role="menuitem"]:not([data-disabled])')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [menuPage]);

  function enter(event: PointerEvent) {
    if (event.pointerType !== "mouse") return;
    cancelTimer();
    if (!open) hoverTimer.current = setTimeout(() => setOpen(true, true), 130);
  }
  function leave(event: PointerEvent) {
    if (event.pointerType !== "mouse") return;
    cancelTimer();
    if (open && openedByPointer.current) hoverTimer.current = setTimeout(() => {
      if (!panel.current?.contains(document.activeElement)) setOpen(false);
    }, 210);
  }
  const focusOptions = {
    ...(openOnHover ? { onOpenAutoFocus(event: Event) { if (openedByPointer.current) event.preventDefault(); } } : {}),
    onCloseAutoFocus(event: Event) {
      if (openOnHover && openedByPointer.current && !panel.current?.contains(document.activeElement) && document.activeElement !== document.body) {
        event.preventDefault();
        return;
      }
      const button = wrapper.current?.querySelector("button");
      if (!pickedByPointer.current || !button) return;
      // Inline, so it holds over the global :focus-visible ring; a key press brings the ring back.
      button.style.outline = "none";
      const clear = () => { button.style.outline = ""; };
      button.addEventListener("blur", clear, { once: true });
      button.addEventListener("keydown", clear, { once: true });
    },
  };
  return <Dropdown.Root open={disabled ? false : open} onOpenChange={(next) => { if (!disabled) setOpen(next); }} modal={false}>
    <span ref={wrapper} className={className} onPointerEnter={openOnHover && !disabled ? enter : undefined} onPointerLeave={openOnHover && !disabled ? leave : undefined}>
      <Dropdown.Trigger asChild disabled={disabled}><button ref={triggerRef} type="button" disabled={disabled} aria-label={ariaLabel}
        onPointerDown={openOnHover ? (event) => {
          if (event.button === 0 && open && openedByPointer.current) {
            event.preventDefault();
            openedByPointer.current = false;
            cancelTimer();
            panel.current?.focus({ preventScroll: true });
          }
        } : undefined} className={(typeof triggerClassName === "function" ? triggerClassName(open) : triggerClassName) ?? "flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-body text-muted hover:border-border-strong hover:text-text"}>
        {typeof trigger === "function" ? trigger(open) : trigger}
      </button></Dropdown.Trigger>
    </span>
    <Dropdown.Portal><Dropdown.Content {...focusOptions} ref={panel}
      onPointerDownCapture={() => { pickedByPointer.current = true; }}
      onPointerEnter={openOnHover ? enter : undefined} onPointerLeave={openOnHover ? leave : undefined}
      onInteractOutside={openOnHover ? (event) => {
        if (event.target instanceof Node && wrapper.current?.contains(event.target)) event.preventDefault();
      } : undefined}
      side={side} align={align === "left" ? "start" : "end"} alignOffset={offset} sideOffset={sideOffset} collisionPadding={{ top: 56, right: 8, bottom: 8, left: 8 }}
      onKeyDown={(event) => {
        pickedByPointer.current = false;
        if (menuPage && event.key === "Tab") {
          event.preventDefault();
          event.stopPropagation();
          const controls = Array.from(panel.current?.querySelectorAll<HTMLElement>(
            'input:not(:disabled),select:not(:disabled),textarea:not(:disabled),button:not(:disabled),[role="menuitem"]:not([data-disabled])'
          ) ?? []);
          const index = controls.indexOf(document.activeElement as HTMLElement);
          const next = controls[index + (event.shiftKey ? -1 : 1)];
          if (next) next.focus();
          else setOpen(false);
        } else if (event.key !== "Escape" && (event.target as HTMLElement).closest("input,textarea,select,[contenteditable=true]")) {
          event.stopPropagation();
        }
      }}
      onEscapeKeyDown={(e) => e.stopPropagation()}
      style={{
        width,
        maxWidth: "min(calc(100vw - 16px), var(--radix-dropdown-menu-content-available-width))",
        maxHeight: maxHeight ? `min(${maxHeight}px, var(--radix-dropdown-menu-content-available-height))` : "var(--radix-dropdown-menu-content-available-height)",
      }}
      className={`tacos-popover z-[80] origin-[var(--radix-dropdown-menu-content-transform-origin)] rounded-xl bg-overlay ${padded ? "p-1.5" : "p-0"} text-body shadow-[var(--shadow-popover)] ${
        scrollContent ? "overflow-y-auto" : "flex flex-col overflow-hidden"
      }`}>
      <MenuHoverContext.Provider value={openOnHover ? { enter, leave } : null}>
        {children(() => setOpen(false))}
      </MenuHoverContext.Provider>
    </Dropdown.Content></Dropdown.Portal>
  </Dropdown.Root>;
}

export function MenuItem({ children, onSelect, active, danger, disabled }: {
  children: ReactNode; onSelect: () => void; active?: boolean; danger?: boolean; disabled?: boolean;
}) {
  return <Dropdown.Item disabled={disabled} onSelect={(e) => { e.preventDefault(); onSelect(); }}
    className={`flex min-h-8 w-full cursor-default items-center gap-2.5 whitespace-nowrap rounded-[6px] px-2 py-1 text-left text-body outline-none transition-colors duration-75 data-[highlighted]:bg-active data-[disabled]:text-faint ${danger ? "text-danger" : "text-text"}`}>
    {children}{active && <Check size={16} aria-hidden className="ml-auto shrink-0 text-faint" />}
  </Dropdown.Item>;
}

/** A full-width rule between groups of menu items. */
export function MenuSeparator() {
  return <Dropdown.Separator className="-mx-1.5 my-1.5 h-px bg-border-soft" />;
}

export function MenuSub({ trigger, children, open, onOpenChange, onClick, disabled, ariaLabel }: {
  trigger: ReactNode;
  children: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClick?: () => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const hover = useContext(MenuHoverContext);
  return (
    <Dropdown.Sub open={open} onOpenChange={onOpenChange}>
      <Dropdown.SubTrigger disabled={disabled} onClick={onClick} aria-label={ariaLabel}
        className="flex min-h-8 w-full cursor-default items-center gap-2.5 rounded-[6px] px-2 py-1 text-left text-body outline-none transition-colors duration-75 data-[highlighted]:bg-active data-[state=open]:bg-active data-[disabled]:text-faint">
        {trigger}
      </Dropdown.SubTrigger>
      <Dropdown.Portal>
        <Dropdown.SubContent data-menu-subcontent sideOffset={3} alignOffset={-4} collisionPadding={8}
          onPointerEnter={hover?.enter} onPointerLeave={hover?.leave}
          className="tacos-popover z-[81] min-w-32 max-w-[calc(100vw-16px)] origin-[var(--radix-dropdown-menu-content-transform-origin)] rounded-xl bg-overlay p-1.5 text-body shadow-[var(--shadow-popover)]">
          {children}
        </Dropdown.SubContent>
      </Dropdown.Portal>
    </Dropdown.Sub>
  );
}
