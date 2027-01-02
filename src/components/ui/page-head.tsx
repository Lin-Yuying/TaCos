"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Menu, MenuItem } from "@/components/menu";

/**
 * The page header of design-final-20261204 (kit `pageHead`): one 52 px row above a hairline, with
 * the title or the breadcrumbs, then the in-page tabs, and the filters and actions on the right.
 * Annotations 2026-12-05 (p02, p05, p08) asked for one row instead of a second row of tabs. When
 * the row has no room for the tabs (a panel is open, the window is narrow), they fold into one
 * dropdown that names the current tab, and come back once there is room.
 */
export type PageTab = { label: string; count?: number | null; href: string; on: boolean };

const TAB = "inline-flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-small transition-colors";
// Row padding (20 + 12), the gap before the tabs and the gaps between the parts.
const ROW_SLACK = 40;

export function PageHead({ title, count, crumbs, actions, tabs, tabsRight }: {
  title?: string;
  /** Shown faint after the title ("Projects 4", design-final p08/01). */
  count?: number;
  /** Breadcrumbs, the last one is the current page. */
  crumbs?: { label: string; href?: string }[];
  actions?: ReactNode;
  tabs?: PageTab[];
  tabsRight?: ReactNode;
}) {
  const router = useRouter();
  const row = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const inline = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLSpanElement>(null);
  const tabsWidth = useRef(0);
  const [folded, setFolded] = useState(false);
  const tabKey = tabs?.map((tab) => `${tab.label}:${tab.count ?? ""}`).join("|") ?? "";

  useLayoutEffect(() => {
    const box = row.current;
    if (!box || !tabs?.length) return;
    const fit = () => {
      if (inline.current) tabsWidth.current = inline.current.scrollWidth;
      const need = (head.current?.scrollWidth ?? 0) + tabsWidth.current + (right.current?.scrollWidth ?? 0) + ROW_SLACK;
      setFolded(need > box.clientWidth);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    if (head.current) observer.observe(head.current);
    if (right.current) observer.observe(right.current);
    return () => observer.disconnect();
  }, [tabKey, tabs?.length]);

  const current = tabs?.find((tab) => tab.on) ?? tabs?.[0];
  const count_ = (tab: PageTab) => tab.count !== undefined && tab.count !== null && tab.count > 0 && <span className="font-normal tabular-nums text-faint">{tab.count}</span>;

  return (
    // Phones (design-final p21/03–08): a large title, or a back arrow and the current page for
    // breadcrumbs, and no rule under the head.
    <div className="@container shrink-0 border-b border-border max-[600px]:border-b-0">
      <div ref={row} className="flex h-[52px] items-center gap-1 pl-5 pr-3 max-[600px]:h-14 max-[600px]:pl-4 max-[600px]:pr-2">
        <div ref={head} className="flex shrink-0 items-center max-w-[45%]">
        {title ? (
          <h1 className="m-0 flex min-w-0 items-baseline gap-2 text-prose font-semibold leading-[1.3] tracking-[var(--text-lead--letter-spacing)] text-text max-[600px]:text-heading"><span className="truncate">{title}</span>
            {count !== undefined && count > 0 && <span className="text-meta font-normal tabular-nums text-faint">{count}</span>}</h1>
        ) : (
          <nav className="flex min-w-0 items-center gap-1.5 text-body text-faint max-[600px]:text-lead">
            {(() => { const back = (crumbs ?? []).slice(0, -1).reverse().find((crumb) => crumb.href); return back ? (
              <Link href={back.href!} aria-label={back.label} className="-ml-1.5 mr-1 hidden size-8 shrink-0 items-center justify-center rounded-lg text-muted max-[600px]:inline-flex"><ChevronLeft size={18} /></Link>
            ) : null; })()}
            {(crumbs ?? []).map((crumb, index, all) => (
              <span key={`${crumb.label}-${index}`} className={`flex min-w-0 items-center gap-1.5 ${index < all.length - 1 ? "max-[600px]:hidden" : ""}`}>
                {index > 0 && <ChevronRight size={14} className="shrink-0 text-border-strong max-[600px]:hidden" aria-hidden />}
                {index === all.length - 1 ? (
                  <b className="truncate font-semibold text-text">{crumb.label}</b>
                ) : crumb.href ? (
                  <Link href={crumb.href} className="truncate hover:text-text">{crumb.label}</Link>
                ) : (
                  <span className="truncate">{crumb.label}</span>
                )}
              </span>
            ))}
          </nav>
        )}
        </div>
        {tabs && tabs.length > 0 && current && (folded ? (
          <Menu
            ariaLabel={current.label}
            width={200}
            triggerClassName={`${TAB} ml-2 bg-elevated font-medium text-text`}
            trigger={<span className="inline-flex items-center gap-1.5" data-page-tabs="folded">{current.label}{count_(current)}<ChevronDown size={13} className="text-faint" aria-hidden /></span>}
          >
            {(close) => tabs.map((tab) => (
              <MenuItem key={tab.label} active={tab.on} onSelect={() => { close(); router.push(tab.href); }}>
                <span className="flex items-center gap-2">{tab.label}{count_(tab)}</span>
              </MenuItem>
            ))}
          </Menu>
        ) : (
          <div ref={inline} className="ml-3 flex shrink-0 items-center gap-0.5" role="tablist" data-page-tabs="inline">
            {tabs.map((tab) => (
              <Link
                key={tab.label}
                href={tab.href}
                role="tab"
                aria-selected={tab.on}
                className={`${TAB} ${tab.on ? "bg-elevated font-medium text-text" : "text-muted hover:bg-active hover:text-text"}`}
              >
                {tab.label}
                {count_(tab)}
              </Link>
            ))}
          </div>
        ))}
        <span className="flex-1" />
        <span ref={right} className="flex shrink-0 items-center gap-1">
          {tabsRight}
          {actions}
        </span>
      </div>
    </div>
  );
}

/** The kit `.ib`: a 30 px square icon button. */
export const ICON_BTN = "grid size-[30px] place-items-center rounded-lg text-muted transition-[color,background-color,opacity,scale] duration-120 ease-out hover:bg-active hover:text-text active:enabled:scale-[0.96] [&>svg]:size-4";
/** The kit `.btn.pri`. */
export const PRIMARY_BTN = "inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-border-strong bg-bg px-3 text-small font-medium text-text transition-[color,background-color,border-color,opacity,scale] duration-120 ease-out hover:bg-active active:enabled:scale-[0.98] disabled:cursor-not-allowed disabled:border-border disabled:bg-surface disabled:text-faint [&>svg]:size-3.5";
