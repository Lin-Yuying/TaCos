"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { DragEvent, ReactNode } from "react";
import { CalendarRange, ChartNoAxesColumn, ChevronDown, ChevronRight, Ellipsis, EyeOff, File, FileText, Pin, PinOff, Plus, Settings, SlidersHorizontal, Trash2 } from "lucide-react";
import { Menu, MenuItem, MenuSeparator } from "@/components/menu";
import { ProjectIcon } from "@/components/icons";
import { AssigneeAvatar } from "@/components/issue-table";
import { useT } from "@/components/i18n-context";
import { hideFromSidebarAction, setSidebarPinAction } from "@/app/entity-actions";
import type { SidebarPick } from "@/lib/org/sidebar-rows";
import type { PluginState } from "@/lib/plugins";
import type { OnlineMember } from "@/lib/org/presence";

/**
 * Sidebar sections Projects, Docs and Plugins and the footer (design-final-20261204 p25/01,
 * p25/05, p24/03). Section headers are 12.5 px faint with a chevron after the label and a "+"
 * on the right; rows are 30 px with 14 px icons; each section shows at most 5 rows and ends
 * with an "All …" row when there are more.
 */
export type SidebarData = {
  projects: SidebarPick<{ id: string; name: string; color: string; icon: string | null }>;
  docs: SidebarPick<{ id: string; title: string; icon: string | null }>;
  plugins: PluginState;
  online: OnlineMember[];
  /** Shared agents, so an agent page's tab carries its name (p23/02). */
  agents: { id: string; name: string }[];
  /** Workspace skills, for a skill page's tab (p23/06). */
  skills: { id: string; name: string }[];
  /** Squads, for a squad page's tab (p22/01). */
  squads: { id: string; name: string }[];
};

const ROW = "group/row relative flex h-[30px] items-center gap-[9px] rounded-[7px] pl-3.5 pr-2 text-small transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/30";
const rowState = (active: boolean) => (active ? "bg-elevated font-medium text-text" : "text-text hover:bg-active");

export function SectionHead({ label, open, onToggle, action, menu, onDragStart, onDragEnd }: {
  label: string;
  open: boolean;
  onToggle: () => void;
  action?: ReactNode;
  /** The "…" section menu (p25/03); it shows while the header is hovered or the menu is open. */
  menu?: ReactNode;
  onDragStart?: (event: DragEvent<HTMLElement>) => void;
  onDragEnd?: () => void;
}) {
  return (
    <div
      data-sidebar-section-head
      draggable={onDragStart ? true : undefined}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className="group/section mt-4 flex h-7 shrink-0 items-center rounded-[7px] pl-2 pr-1 text-meta font-medium text-faint transition-colors duration-120 hover:bg-elevated hover:text-text"
    >
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex min-w-0 items-center gap-1 focus-visible:outline-none">
        <span data-sidebar-label className="truncate">{label}</span>
        <ChevronRight size={13} aria-hidden="true" className={`shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
      </button>
      {/* Kit .plus: 14 px glyphs, 6 px apart; the 22 px buttons overhang by 4 px (-m-1). */}
      <span className="ml-auto flex items-center gap-1.5 text-faint">
        {menu && <span className="flex opacity-0 transition-opacity duration-120 group-hover/section:opacity-100 has-[[aria-expanded=true]]:opacity-100 has-[:focus-visible]:opacity-100">{menu}</span>}
        {action}
      </span>
    </div>
  );
}

/** The section menu of p25/03: the section's create action, Collapse or Expand, Customize sidebar. */
export function SectionMenu({ label, create, open, onToggle, onCustomize }: {
  label: string;
  create: { label: string; onSelect: () => void };
  open: boolean;
  onToggle: () => void;
  onCustomize: () => void;
}) {
  const t = useT();
  // The kit menu sits inside the section header, so its icons take the header's 13 px size.
  const item = (icon: ReactNode, text: string) => <span className="flex items-center gap-2.5"><span className="flex text-muted">{icon}</span>{text}</span>;
  return (
    // Kit p25/03: the menu opens 96 px into the header and 30 px below its top, which from the
    // trigger is 82 px to the left and 5 px down.
    <Menu
      width={210}
      offset={-82}
      sideOffset={5}
      ariaLabel={t("{section} options", { section: label })}
      triggerClassName="-m-1 flex size-[22px] items-center justify-center rounded-md text-muted transition-colors hover:text-text"
      trigger={<Ellipsis size={14} />}
    >
      {(close) => (
        <>
          <MenuItem onSelect={() => { close(); create.onSelect(); }}>{item(<Plus size={13} />, create.label)}</MenuItem>
          <MenuItem onSelect={() => { close(); onToggle(); }}>
            {item(open ? <ChevronRight size={13} /> : <ChevronDown size={13} />, open ? t("Collapse") : t("Expand"))}
          </MenuItem>
          <MenuSeparator />
          <MenuItem onSelect={() => { close(); onCustomize(); }}>{item(<SlidersHorizontal size={13} />, t("Customize sidebar…"))}</MenuItem>
        </>
      )}
    </Menu>
  );
}

export function SectionPlus({ label, onClick, href }: { label: string; onClick?: () => void; href?: string }) {
  const cls = "-m-1 flex size-[22px] items-center justify-center rounded-md text-faint transition-colors hover:text-text";
  const icon = <Plus size={14} />;
  return href
    ? <Link href={href} aria-label={label} title={label} className={cls}>{icon}</Link>
    : <button type="button" onClick={onClick} aria-label={label} title={label} className={cls}>{icon}</button>;
}

/** A project or doc row with the two-item menu: Pin to sidebar (or Unpin) and Hide from sidebar. */
export function PinnableRow({ workspaceId, kind, id, href, active, icon, pinned, children }: {
  workspaceId: string;
  kind: "project" | "document";
  id: string;
  href: string;
  active: boolean;
  icon: ReactNode;
  pinned: boolean;
  children: ReactNode;
}) {
  const t = useT();
  const router = useRouter();
  async function run(work: Promise<{ ok: boolean }>) {
    const result = await work;
    if (result.ok) router.refresh();
  }
  return (
    <div className="group/row relative" data-sidebar-row={kind}>
      <Link href={href} data-nav-new-tab="" className={`${ROW} ${rowState(active)} group-hover/row:pr-7 group-has-[[aria-expanded=true]]/row:bg-elevated group-has-[[aria-expanded=true]]/row:pr-7`}>
        <span className="flex w-3.5 shrink-0 items-center justify-center text-muted">{icon}</span>
        <span data-sidebar-label className="min-w-0 truncate">{children}</span>
        {pinned && <Pin size={12} aria-label={t("Pinned")} className="ml-auto shrink-0 text-faint transition-opacity duration-120 group-hover/row:opacity-0 group-has-[[aria-expanded=true]]/row:opacity-0" />}
      </Link>
      <div className="absolute right-1.5 top-1/2 -translate-y-1/2 opacity-0 transition-opacity duration-120 group-hover/row:opacity-100 has-[[aria-expanded=true]]:opacity-100">
        <Menu
          width={200}
          side="right"
          sideOffset={8}
          offset={-4}
          ariaLabel={t("Row actions")}
          triggerClassName={(open) => `flex size-5 items-center justify-center rounded text-muted hover:text-text ${open ? "text-text" : ""}`}
          trigger={<Ellipsis size={14} />}
        >
          {(close) => (
            <>
              <MenuItem onSelect={() => { close(); void run(setSidebarPinAction(workspaceId, kind, id, !pinned)); }}>
                <span className="flex items-center gap-2.5">
                  {pinned ? <PinOff size={16} className="text-muted" /> : <Pin size={16} className="text-muted" />}
                  {pinned ? t("Unpin from sidebar") : t("Pin to sidebar")}
                </span>
              </MenuItem>
              <MenuItem onSelect={() => { close(); void run(hideFromSidebarAction(workspaceId, kind, id)); }}>
                <span className="flex items-center gap-2.5"><EyeOff size={16} className="text-muted" />{t("Hide from sidebar")}</span>
              </MenuItem>
            </>
          )}
        </Menu>
      </div>
    </div>
  );
}

/** The last row of a section: "All projects 12", "All docs 48", "2 more". */
export function AllRow({ href, label, count, active }: { href: string; label: string; count?: number; active: boolean }) {
  return (
    <Link href={href} data-nav-new-tab="" data-sidebar-all className={`${ROW} ${active ? "bg-elevated text-text" : "text-muted hover:bg-active"}`}>
      <span className="flex w-3.5 shrink-0 items-center justify-center text-muted"><Ellipsis size={14} /></span>
      <span data-sidebar-label className="min-w-0 truncate">{label}</span>
      {count !== undefined && <span className="ml-auto text-meta tabular-nums text-faint">{count}</span>}
    </Link>
  );
}

export function PlainRow({ href, active, icon, children, testId }: { href: string; active: boolean; icon: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <Link href={href} data-nav-new-tab="" data-testid={testId} className={`${ROW} ${rowState(active)}`}>
      <span className="flex w-3.5 shrink-0 items-center justify-center text-muted">{icon}</span>
      <span data-sidebar-label className="min-w-0 truncate">{children}</span>
    </Link>
  );
}

export function ProjectRowIcon({ color, icon }: { color: string; icon: string | null }) {
  return <ProjectIcon color={color} icon={icon} size={14} />;
}

export function DocRowIcon({ icon }: { icon: string | null }) {
  return icon ? <span className="text-small leading-none">{icon}</span> : <File size={14} />;
}

/** Installed plugins in the order Settings › Plugins lists them. */
export function pluginRows(workspaceId: string, plugins: PluginState) {
  return [
    plugins.planning && { key: "planning", href: `/${workspaceId}/planning`, icon: <CalendarRange size={14} />, label: "Planning" },
    plugins.insights && { key: "insights", href: `/${workspaceId}/insights`, icon: <ChartNoAxesColumn size={14} />, label: "Insights" },
    plugins["daily-papers"] && { key: "daily-papers", href: `/${workspaceId}/daily-papers`, icon: <FileText size={14} />, label: "Daily Papers" },
  ].filter((row): row is Exclude<typeof row, false> => !!row);
}

/** Footer: who is online, then Trash and Settings. It stays put while the middle scrolls. */
export function SidebarFooter({ workspaceId, viewerId, online, trashActive, settingsActive }: {
  workspaceId: string;
  viewerId: string;
  online: OnlineMember[];
  trashActive: boolean;
  settingsActive: boolean;
}) {
  const t = useT();
  // You first, as in the design; then whoever was seen most recently.
  const people = [...online].sort((a, b) => Number(b.id === viewerId) - Number(a.id === viewerId));
  const ib = (on: boolean) => `flex size-7 items-center justify-center rounded-[7px] transition-colors ${on ? "bg-elevated text-text" : "text-muted hover:bg-active hover:text-text"}`;
  return (
    <div data-sidebar-footer className="mx-2 mb-2 flex shrink-0 items-center gap-1 px-0.5 pt-2">
      <Link href={`/${workspaceId}/team`} className="flex min-w-0 items-center" title={people.map((m) => m.displayName).join(", ")}>
        <span className="flex">
          {people.slice(0, 3).map((member) => (
            <span key={member.id} className="-ml-1.5 rounded-full shadow-[0_0_0_2px_var(--color-surface)] first:ml-0">
              <AssigneeAvatar displayName={member.displayName} avatar={member.avatar} size={20} />
            </span>
          ))}
        </span>
        <span className="ml-3 truncate text-meta tabular-nums text-faint">{t("{count} online", { count: online.length })}</span>
      </Link>
      <span className="flex-1" />
      <Link href={`/${workspaceId}/trash`} aria-label={t("Trash")} title={t("Trash")} className={ib(trashActive)}><Trash2 size={16} /></Link>
      <Link href={`/${workspaceId}/settings`} aria-label={t("Settings")} title={t("Settings")} className={ib(settingsActive)}><Settings size={16} /></Link>
    </div>
  );
}

/**
 * The sidebar folded to a 56 px icon rail (design-final p25/04). One 36x32 target per
 * destination; a dot marks unread (text colour), running (yellow) or a question for you
 * (orange); the name shows in a dark tip on hover.
 */
export function RailItem({ href, onClick, icon, label, active, dot, testId }: {
  href?: string;
  onClick?: () => void;
  icon: ReactNode;
  label: string;
  active?: boolean;
  dot?: "unread" | "running" | "needs";
  testId?: string;
}) {
  const cls = `group/rail relative grid h-8 w-9 shrink-0 place-items-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/30 ${active ? "bg-elevated text-text" : "text-muted hover:text-text"}`;
  const body = (
    <>
      {icon}
      {dot && <i data-rail-dot={dot} className={`absolute right-[5px] top-1 size-[7px] rounded-full shadow-[0_0_0_2px_var(--color-surface)] ${dot === "unread" ? "bg-text" : dot === "running" ? "bg-[#f2c94c]" : "bg-[#f2994a]"}`} />}
      <span role="tooltip" className="pointer-events-none absolute left-[calc(100%+16px)] top-1/2 z-30 hidden h-7 -translate-y-1/2 items-center whitespace-nowrap rounded-[7px] bg-text px-2.5 text-small text-bg group-hover/rail:flex group-focus-visible/rail:flex">{label}</span>
    </>
  );
  return href
    ? <Link href={href} aria-label={label} data-testid={testId} data-nav-new-tab="" className={cls}>{body}</Link>
    : <button type="button" onClick={onClick} aria-label={label} data-testid={testId} className={cls}>{body}</button>;
}

export function RailSeparator() {
  return <span aria-hidden className="my-2 h-px w-6 shrink-0 bg-border" />;
}
