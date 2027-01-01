"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { FAVORITE_COLOR } from "@/lib/page-chrome";
import { Check, ChevronRight, History, Link2, MoreHorizontal, Smile, Star } from "lucide-react";
import { Menu, MenuItem, MenuSub } from "@/components/menu";
import { EmojiPickerPanel } from "@/components/ui/emoji-picker";
import { HistoryUpdatesBadge } from "@/components/ui/history-updates-badge";
import { ICON_BTN } from "@/components/ui/page-head";
import { WatchControl } from "@/components/watch-control";
import { useParams } from "next/navigation";
import { useT } from "@/components/i18n-context";
import { useUIActions } from "@/components/ui-context";
import { entityHref } from "@/lib/ui/entity-actions";

export type ProjectTab = "overview" | "issues" | "board" | "documents" | "timeline";

const TABS: { key: ProjectTab; label: string }[] = [
  { key: "overview", label: "Overview" },
  { key: "issues", label: "Tasks" },
  { key: "board", label: "Message board" },
  { key: "timeline", label: "Timeline" },
  { key: "documents", label: "Documents" },
];

export function ProjectHeader({
  project,
  shareOrigin,
  tab,
  favorite,
  canViewOverview,
  canPickIcon,
  activityOpen = false,
  unseenActivity = 0,
  onToggleActivity,
  onPickIcon,
  onTab,
  onToggleFavorite,
  metaMenu,
  toolsSlot,
}: {
  project: { id: string; name: string; color: string; icon: string | null };
  shareOrigin?: string;
  tab: ProjectTab;
  issueCount?: number;
  documentCount?: number;
  favorite: boolean;
  // Without a grant, the Overview pill is not shown at all — the document is private.
  canViewOverview: boolean;
  canPickIcon: boolean;
  activityOpen?: boolean;
  unseenActivity?: number;
  onToggleActivity?: () => void;
  onPickIcon: (icon: string | null) => void;
  onTab: (tab: ProjectTab) => void;
  onToggleFavorite: () => void;
  // Overview-only items at the end of the "…" menu.
  metaMenu?: (close: () => void) => ReactNode;
  /** Receives the tabs row's right-hand slot, where the open tab portals its tools. */
  toolsSlot?: (node: HTMLDivElement | null) => void;
}) {
  const t = useT();
  const { toast } = useUIActions();
  const workspaceId = useParams<{ workspaceId: string }>().workspaceId;
  const [copied, setCopied] = useState(false);
  async function copyProjectLink() {
    try {
      const url = new URL(entityHref(workspaceId, { kind: "project", id: project.id }), shareOrigin ?? location.origin);
      await navigator.clipboard.writeText(url.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
      toast(t(/^(localhost|127(?:\.\d+){3}|\[::1\])$/i.test(url.hostname)
        ? "Copied local link. Use your shared TaCos server to share it with others."
        : "Copied"));
    } catch {
      toast(t("Could not copy. Retry."));
    }
  }

  const [iconsOpen, setIconsOpen] = useState(false);
  const NameTag = tab === "overview" ? "b" : "h1";
  // design-final p03/01, p07: the kit page head. Breadcrumbs "Projects › name"; on the right
  // follow, copy link, the Overview's own tools (history) and "…"; tabs with counts below.
  return (
    <header data-testid="project-header" className="shrink-0 border-b border-border">
      <div className="flex h-[52px] min-w-0 items-center gap-1 pl-5 pr-3 max-[600px]:pl-3.5 max-[600px]:pr-2">
        <nav aria-label={t("Project navigation")} className="flex min-w-0 items-center gap-1.5 text-body text-faint">
          <Link href={`/${workspaceId}/projects`} className="shrink-0 whitespace-nowrap hover:text-text">{t("Projects")}</Link>
          <ChevronRight size={14} className="shrink-0 text-border-strong" aria-hidden />
          <NameTag data-testid="project-header-name" className="m-0 min-w-0 truncate text-body font-semibold text-text" title={project.name}>{project.name}</NameTag>
        </nav>
        <span className="flex-1" />
        <div className="flex shrink-0 items-center gap-1" data-testid="project-header-actions">
          <span className="contents [&_button]:!size-[30px] [&_button]:!rounded-lg [&_button]:!text-muted [&_svg]:!size-4">
            <WatchControl workspaceId={workspaceId} scopeType="project" scopeId={project.id} iconOnly />
          </span>
          <button type="button" aria-label={t("Copy link")} title={t("Copy link")} onClick={() => void copyProjectLink()} className={ICON_BTN}>
            {copied ? <Check className="text-[#4cb782]" aria-hidden /> : <Link2 aria-hidden />}
          </button>
          {onToggleActivity && (
            <button
              type="button"
              data-testid="project-activity-trigger"
              onClick={onToggleActivity}
              aria-label={t("Project activity")}
              aria-pressed={activityOpen}
              title={t("Project activity")}
              className={`relative ${ICON_BTN} ${activityOpen ? "bg-elevated text-text" : ""}`}
            >
              <History aria-hidden />
              <HistoryUpdatesBadge count={activityOpen ? 0 : unseenActivity} />
            </button>
          )}
          <span id="project-header-tools" className="contents" />
          <Menu
            width={210}
            align="right"
            ariaLabel={t("Project actions")}
            triggerClassName={ICON_BTN}
            trigger={<MoreHorizontal aria-hidden />}
          >
            {(close) => (
              <>
                <MenuItem onSelect={() => { close(); onToggleFavorite(); }}>
                  <Star size={13} color={favorite ? FAVORITE_COLOR : undefined} fill={favorite ? FAVORITE_COLOR : "none"} aria-hidden />
                  {favorite ? t("Remove from favorites") : t("Add to favorites")}
                </MenuItem>
                {canPickIcon && (
                  <MenuSub open={iconsOpen} onOpenChange={setIconsOpen} ariaLabel={t("Change icon")} trigger={<><Smile size={13} aria-hidden /><span className="flex-1">{t("Change icon")}</span><ChevronRight size={13} className="text-faint" aria-hidden /></>}>
                    <EmojiPickerPanel
                      selectedEmoji={project.icon}
                      onSelect={(emoji) => {
                        close();
                        onPickIcon(emoji);
                      }}
                      onClear={project.icon ? () => {
                        close();
                        onPickIcon(null);
                      } : undefined}
                      clearLabel={t("Use the cube instead")}
                    />
                  </MenuSub>
                )}
                {metaMenu?.(close)}
              </>
            )}
          </Menu>
        </div>
      </div>
      <div className="flex min-h-10 items-center gap-2 pb-1.5 pl-4 pr-5 max-[600px]:h-auto max-[600px]:flex-wrap max-[600px]:gap-y-1.5 max-[600px]:px-3">
      <nav aria-label={t("Project views")} data-testid="project-tabs" className="flex shrink-0 items-center gap-0.5 max-[600px]:w-full max-[600px]:overflow-x-auto">
        {TABS.filter((item) => item.key !== "overview" || canViewOverview).map((item) => {
          const active = item.key === tab;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => onTab(item.key)}
              aria-current={active ? "page" : undefined}
              className={`inline-flex h-[26px] shrink-0 whitespace-nowrap items-center gap-1.5 rounded-md px-2 text-small transition-colors ${active ? "bg-elevated font-medium text-text" : "text-muted hover:bg-active hover:text-text"}`}
            >
              {t(item.label)}
            </button>
          );
        })}
      </nav>
      {/* design-final p07: each tab puts its own tools here (Filter, Display, New task; Weeks / Months /
          Quarters; sort and New document). */}
      <div ref={toolsSlot} data-testid="project-tab-tools" className="ml-auto flex min-w-0 items-center justify-end gap-1 max-[600px]:w-full max-[600px]:flex-wrap max-[600px]:justify-start max-[600px]:empty:hidden" />
      </div>
    </header>
  );
}
