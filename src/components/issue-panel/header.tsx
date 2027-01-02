"use client";

import { Check, ChevronRight, Ellipsis, History, Link2, Maximize2, Minimize2, Star, Trash2, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Menu, MenuItem, MenuSeparator } from "@/components/menu";
import type { FlatDetail } from "./types";
import { useUI } from "@/components/ui-context";
import { useParams } from "next/navigation";
import { entityHref } from "@/lib/ui/entity-actions";
import { useT } from "@/components/i18n-context";
import { FAVORITE_COLOR } from "@/lib/page-chrome";

/** The kit's 30px icon button (`.ib`). */
export const PANEL_ICON = "inline-flex size-[30px] shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring max-[600px]:min-h-8 max-[600px]:min-w-8";

/**
 * The task panel's top line (design-final p02/01–03): "Core › CORE-15", previous and next,
 * then Follow, Copy link, More and Close. The 3.0 controls the design does not draw (favorite,
 * history, expand, Move to Trash) sit in the More menu; the agent control sits before Follow.
 */
export function PanelHeader({
  detail,
  onRemove,
  onClose,
  expanded,
  onToggleExpanded,
  navigation,
  watch,
  agent,
  blocker,
  favorite,
  onToggleFavorite,
  onOpenHistory,
  items,
}: {
  detail: FlatDetail;
  onRemove: () => void;
  onClose: () => void;
  expanded: boolean;
  onToggleExpanded: () => void;
  navigation: ReactNode;
  watch: ReactNode;
  agent?: ReactNode;
  blocker?: ReactNode;
  favorite: boolean;
  onToggleFavorite: () => void;
  onOpenHistory: () => void;
  /** More 3.0 actions for the menu: add a subtask or dependency, report a blocker. */
  items?: { label: string; icon: ReactNode; onSelect: () => void }[];
}) {
  const t = useT();
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const { toast } = useUI();
  const [copied, setCopied] = useState(false);
  const copyLink = () => {
    void navigator.clipboard.writeText(new URL(entityHref(workspaceId, { kind: "task", id: detail.id }), location.origin).href).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
      toast(t("Copied"));
    }).catch(() => toast(t("Could not copy. Retry.")));
  };
  return (
    <div className="flex h-11 shrink-0 items-center gap-0.5 pr-2.5 pl-5 max-[600px]:h-12 max-[600px]:pr-2 max-[600px]:pl-4" data-testid="task-panel-head">
      <nav data-testid="task-breadcrumb" aria-label={t("Breadcrumb")} className="mr-1.5 flex min-w-0 items-center gap-1.5 text-small text-faint max-[600px]:mr-1">
        <span className="max-w-[160px] truncate">{detail.projectName}</span>
        <ChevronRight size={12} aria-hidden className="shrink-0" />
        <span translate="no" className="shrink-0 font-mono text-meta tabular-nums">{detail.identifier}</span>
      </nav>
      <span className="flex shrink-0 items-center gap-0.5 empty:hidden max-[600px]:[&_button]:min-h-8 max-[600px]:[&_button]:min-w-8">{navigation}</span>
      <span className="flex-1" />
      {blocker}
      <div className="flex shrink-0 items-center gap-0.5 max-[600px]:[&_button]:min-h-8 max-[600px]:[&_button]:min-w-8" data-testid="task-header-actions">
        {agent}
        {watch}
        <button type="button" aria-label={t("Copy link")} title={t("Copy link")} onClick={copyLink} className={PANEL_ICON}>
          {copied ? <Check size={15} className="text-[#4cb782]" aria-hidden /> : <Link2 size={15} aria-hidden />}
        </button>
        <Menu
          width={200}
          align="right"
          ariaLabel={t("More actions")}
          triggerClassName={PANEL_ICON}
          trigger={<><Ellipsis size={15} aria-hidden /><span className="sr-only">{t("More actions")}</span></>}
        >
          {(close) => (
            <>
              <MenuItem onSelect={() => { close(); onToggleFavorite(); }}>
                <Star size={14} aria-hidden className={favorite ? "" : "text-muted"} style={favorite ? { color: FAVORITE_COLOR, fill: FAVORITE_COLOR } : undefined} />
                {t(favorite ? "Remove from favorites" : "Add to favorites")}
              </MenuItem>
              <MenuItem onSelect={() => { close(); onOpenHistory(); }}>
                <History size={14} aria-hidden className="text-muted" />{t("Changelog")}
              </MenuItem>
              <MenuItem onSelect={() => { close(); onToggleExpanded(); }}>
                {expanded ? <Minimize2 size={14} aria-hidden className="text-muted" /> : <Maximize2 size={14} aria-hidden className="text-muted" />}
                {t(expanded ? "Shrink panel" : "Expand panel")}
              </MenuItem>
              {items?.map((item) => (
                <MenuItem key={item.label} onSelect={() => { close(); item.onSelect(); }}>{item.icon}{item.label}</MenuItem>
              ))}
              <MenuSeparator />
              <MenuItem danger onSelect={() => { close(); onRemove(); }}>
                <Trash2 size={14} aria-hidden />{t("Move to Trash")}
              </MenuItem>
            </>
          )}
        </Menu>
        <button type="button" onClick={onClose} className={PANEL_ICON} aria-label={t("Close panel")} title={t("Close panel")}>
          <X size={15} aria-hidden />
        </button>
      </div>
    </div>
  );
}
