"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { useT } from "@/components/i18n-context";

type Heading = { element: HTMLElement; title: string; level: number };

export function OverviewOutline({ content, scroll, dockOpen = false }: {
  content: RefObject<HTMLDivElement | null>;
  scroll: RefObject<HTMLDivElement | null>;
  dockOpen?: boolean;
}) {
  const t = useT();
  const listId = useId();
  const nav = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);
  const mouseTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  function cancelHover() {
    clearTimeout(mouseTimer.current);
    mouseTimer.current = undefined;
  }

  function dismiss() {
    cancelHover();
    pinned.current = false;
    setOpen(false);
  }

  useEffect(() => cancelHover, []);

  useEffect(() => {
    const body = content.current, viewport = scroll.current;
    if (!body || !viewport) return;
    let current: Heading[] = [];
    let frame = 0;
    function markCurrent() {
      const top = viewport!.getBoundingClientRect().top + 32;
      let next = 0;
      for (const [index, heading] of current.entries()) {
        if (heading.element.getBoundingClientRect().top > top) break;
        next = index;
      }
      setActive(next);
    }
    function scan() {
      current = Array.from(body!.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6"))
        .filter((element) => !element.closest("[data-page-embed]"))
        .flatMap((element) => {
          const title = element.textContent?.trim();
          return title ? [{ element, title, level: Number(element.tagName.slice(1)) }] : [];
        });
      setHeadings((previous) => previous.length === current.length &&
        previous.every((item, index) => item.element === current[index].element && item.title === current[index].title)
          ? previous : current);
      markCurrent();
    }
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(markCurrent);
    };
    scan();
    const observer = new MutationObserver(scan);
    observer.observe(body, { subtree: true, childList: true, characterData: true });
    viewport.addEventListener("scroll", schedule, { passive: true });
    return () => {
      observer.disconnect();
      viewport.removeEventListener("scroll", schedule);
      cancelAnimationFrame(frame);
    };
  }, [content, scroll]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !nav.current?.contains(event.target)) dismiss();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const hadFocus = nav.current?.contains(document.activeElement);
      dismiss();
      if (hadFocus) trigger.current?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  if (!headings.length) return null;
  const base = Math.min(...headings.map((heading) => heading.level));
  function go(element: HTMLElement, index: number) {
    setActive(index);
    const viewport = scroll.current;
    if (viewport) {
      const offset = element.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      viewport.scrollTo({ top: viewport.scrollTop + offset - 8, behavior: "smooth" });
    }
    element.animate([{ backgroundColor: "var(--color-elevated)" }, { backgroundColor: "transparent" }], { duration: 850 });
  }
  // design-final p03/01: on a wide page the outline is a list beside the column, "On this page";
  // narrower, it folds into the dashes on the right edge.
  return <>
  {!dockOpen && <nav aria-label={t("On this page")} data-testid="overview-toc"
    className="absolute right-8 top-9 z-20 hidden w-40 flex-col gap-0.5 pt-1 text-small text-faint @min-[1100px]:flex">
    <h2 className="mb-1.5 text-small font-medium text-muted">{t("On this page")}</h2>
    {headings.map(({ element, title, level }, index) => (
      <button key={index} type="button" title={title} aria-current={active === index ? "location" : undefined}
        style={{ paddingInlineStart: 10 + (level - base) * 10 }}
        onClick={() => go(element, index)}
        className={`truncate border-l py-[3px] pr-1 text-left transition-colors hover:text-text ${active === index ? "border-control-accent text-text" : "border-border"}`}>
        {title}
      </button>
    ))}
  </nav>}
  <nav ref={nav} aria-label={t("Outline")} data-overview-outline
    onPointerEnter={(event) => {
      if (event.pointerType !== "mouse") return;
      cancelHover();
      if (!open) mouseTimer.current = setTimeout(() => setOpen(true), 120);
    }}
    onPointerLeave={(event) => {
      if (event.pointerType !== "mouse") return;
      cancelHover();
      if (!pinned.current) {
        // Allow the pointer to cross the gutter into the floating list.
        mouseTimer.current = setTimeout(() => {
          if (!pinned.current) setOpen(false);
        }, 180);
      }
    }}
    className={`absolute right-2.5 top-1/2 z-30 -translate-y-1/2 ${dockOpen ? "@min-[800px]:right-[430px]" : "@min-[1100px]:hidden"}`}>
    <button ref={trigger} type="button" title={t("Outline")} aria-label={t("Outline")} aria-controls={listId}
      aria-expanded={open} onClick={() => {
        if (pinned.current) { dismiss(); return; }
        cancelHover();
        pinned.current = true;
        setOpen(true);
      }}
      className="flex max-h-[min(60vh,360px)] w-[14px] flex-col items-end overflow-hidden rounded py-2 pr-0.5 outline-none hover:bg-elevated focus-visible:ring-2 focus-visible:ring-focus-ring">
      {headings.map(({ level }, index) => <span key={index} aria-hidden className="flex h-3 shrink-0 items-center justify-end">
        <span data-overview-dash
          className={`block rounded ${active === index ? "h-0.5 bg-text/80" : "h-px bg-faint/70"}`}
          style={{ width: Math.max(3, 8 - (level - base) * 2) }} />
      </span>)}
    </button>
    {open && <ol id={listId} className="absolute right-full top-1/2 mr-1 -translate-y-1/2 max-h-[min(65vh,420px)] w-64 max-w-[calc(100cqw-34px)] overflow-y-auto rounded-xl border border-border bg-overlay p-1.5 shadow-lg">
      {headings.map(({ element, title, level }, index) => (
        <li key={index}>
          <button type="button" title={title} aria-current={active === index ? "location" : undefined}
            style={{ paddingInlineStart: 8 + (level - base) * 12 }}
            className={`block w-full truncate rounded py-1.5 pr-2 text-left text-small hover:bg-elevated hover:text-text ${active === index ? "font-semibold text-text" : "text-muted"}`}
            onClick={() => {
              dismiss();
              trigger.current?.focus({ preventScroll: true });
              go(element, index);
            }}>
            {title}
          </button>
        </li>
      ))}
    </ol>}
  </nav>
  </>;
}
