"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { FAVORITE_COLOR, HEADER_INSET, vtab } from "@/lib/page-chrome";
import { Link2, Star } from "lucide-react";
import { ProjectIcon } from "@/components/icons";
import { Menu } from "@/components/menu";
import { WatchControl } from "@/components/watch-control";
import { useParams } from "next/navigation";
import { useT } from "@/components/i18n-context";
import { useUIActions } from "@/components/ui-context";
import { entityHref } from "@/lib/ui/entity-actions";

export type ProjectTab = "overview" | "issues" | "documents" | "timeline";

const TABS: { key: ProjectTab; label: string }[] = [
  { key: "overview", label: "Overview" },
  { key: "issues", label: "Tasks" },
  { key: "timeline", label: "Timeline" },
  { key: "documents", label: "Documents" },
];

// Same idea as a document's page icon: pick one emoji, or fall back to the cube.
const ICONS = [
  "🚀", "🧪", "🐟", "🌱", "📦", "🎯",
  "🧭", "💡", "🛠️", "🔬", "📊", "🎨",
  "🧬", "🏗️", "🗺️", "⚡", "🔥", "☕",
];

export function ProjectHeader({
  project,
  shareOrigin,
  tab,
  issueCount,
  documentCount,
  favorite,
  canViewOverview,
  canPickIcon,
  onPickIcon,
  onTab,
  onToggleFavorite,
  metaMenu,
}: {
  project: { id: string; name: string; color: string; icon: string | null };
  shareOrigin?: string;
  tab: ProjectTab;
  issueCount: number;
  documentCount: number;
  favorite: boolean;
  // Without a grant, the Overview pill is not shown at all — the document is private.
  canViewOverview: boolean;
  canPickIcon: boolean;
  onPickIcon: (icon: string | null) => void;
  onTab: (tab: ProjectTab) => void;
  onToggleFavorite: () => void;
  // Overview-only actions live beside the common project controls.
  metaMenu?: ReactNode;
}) {
  const t = useT();
  const { toast } = useUIActions();
  const workspaceId = useParams<{ workspaceId: string }>().workspaceId;
  async function copyProjectLink() {
    try {
      const url = new URL(entityHref(workspaceId, { kind: "project", id: project.id }), shareOrigin ?? location.origin);
      await navigator.clipboard.writeText(url.href);
      toast(t(/^(localhost|127(?:\.\d+){3}|\[::1\])$/i.test(url.hostname)
        ? "Copied local link. Use your shared TaCos server to share it with others."
        : "Copied"));
    } catch {
      toast(t("Could not copy. Retry."));
    }
  }

  const NameTag = tab === "overview" ? "span" : "h1";
  const mark = <ProjectIcon color={project.color} icon={project.icon} size={16} />;
  return (
    <header data-testid="project-header" className={`shrink-0 border-b border-border ${HEADER_INSET}`}>
      <div className="flex min-h-[52px] min-w-0 items-center justify-between gap-2 py-2">
        <nav aria-label={t("Project navigation")} className="flex min-w-0 items-center gap-1.5">
          <Link
            href={`/${workspaceId}/projects`}
            className="shrink-0 whitespace-nowrap rounded text-small text-muted hover:text-text hover:underline focus-visible:outline-2 focus-visible:outline-accent"
          >
            {t("All projects")}
          </Link>
          <span aria-hidden className="shrink-0 select-none text-small text-faint">/</span>
          {canPickIcon ? (
            <Menu
              width={252}
              triggerClassName="shrink-0 rounded-md p-0.5 transition-colors hover:bg-elevated"
              trigger={<span title={t("Change icon")}>{mark}</span>}
            >
              {(close) => (
                <div className="p-1">
                  <div className="px-1 pb-1 text-caption text-faint">{t("Change icon")}</div>
                  <div className="grid grid-cols-7 gap-0.5">
                    {ICONS.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => {
                          close();
                          onPickIcon(emoji);
                        }}
                        className="rounded p-1 text-title transition-colors hover:bg-elevated"
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                  {project.icon && (
                    <button
                      type="button"
                      onClick={() => {
                        close();
                        onPickIcon(null);
                      }}
                      className="mt-1 w-full border-t border-border rounded px-2 py-1.5 text-left text-small text-muted transition-colors hover:bg-elevated hover:text-text"
                    >
                      {t("Use the cube instead")}
                    </button>
                  )}
                </div>
              )}
            </Menu>
          ) : (
            <span className="shrink-0 p-0.5">{mark}</span>
          )}
          <div className="flex min-w-0 items-center gap-0.5">
            <NameTag data-testid="project-header-name" className="min-w-0 truncate text-small font-semibold" title={project.name}>{project.name}</NameTag>
            <button
              type="button"
              onClick={onToggleFavorite}
              aria-pressed={favorite}
              title={favorite ? t("Remove from favorites") : t("Add to favorites")}
              aria-label={favorite ? t("Remove from favorites") : t("Add to favorites")}
              className={`shrink-0 rounded-md p-1 transition-colors hover:bg-elevated ${
                favorite ? "" : "text-faint hover:text-muted"
              }`}
            >
              <Star size={15} color={favorite ? FAVORITE_COLOR : undefined} fill={favorite ? FAVORITE_COLOR : "none"} />
            </button>
          </div>
        </nav>
        <div className="flex shrink-0 items-center gap-0.5" data-testid="project-header-actions">
          <WatchControl workspaceId={workspaceId} scopeType="project" scopeId={project.id} />
          <button
            type="button"
            aria-label={t("Copy link")}
            title={t("Copy link")}
            onClick={() => void copyProjectLink()}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-faint transition-colors hover:bg-elevated hover:text-text focus-visible:outline-2 focus-visible:outline-accent"
          >
            <Link2 size={15} aria-hidden />
          </button>
          <span id="project-header-tools" className="contents" />
          {metaMenu}
        </div>
      </div>
      <nav aria-label={t("Project views")} data-testid="project-tabs" className="-ml-2 flex flex-wrap items-center gap-1 pb-1.5">
        {TABS.filter((item) => item.key !== "overview" || canViewOverview).map((item) => {
          const active = item.key === tab;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => onTab(item.key)}
              aria-current={active ? "page" : undefined}
              className={vtab(active)}
            >
              {t(item.label)}
              {item.key === "issues" && (
                <span className={active ? "text-muted" : "text-faint"}>{issueCount}</span>
              )}
              {item.key === "documents" && documentCount > 0 && (
                <span className={active ? "text-muted" : "text-faint"}>{documentCount}</span>
              )}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
