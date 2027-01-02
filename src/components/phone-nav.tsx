"use client";

import * as Dialog from "@radix-ui/react-dialog";
import {
  Activity,
  BarChart3,
  BookOpen,
  Bot,
  CalendarRange,
  CheckCircle2,
  FileText,
  FolderKanban,
  HelpCircle,
  Inbox,
  List,
  Menu as MenuIcon,
  Search,
  Settings,
  Trash2,
  Users,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { ProjectIcon } from "@/components/icons";
import { useT } from "@/components/i18n-context";
import { DEFAULT_PROJECT_COLOR } from "@/lib/constants";

const TAB = "relative flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-caption font-medium transition-colors";
const ICON_CLASS = "shrink-0 text-muted";

type DrawerEntry = { key: string; href: string; label: string; icon: ReactNode };
type DrawerSection = { id: string; heading?: string; divider?: boolean; items: DrawerEntry[] };

function PhoneTab({ href, active, icon, badge, children }: {
  href: string; active: boolean; icon: ReactNode; badge?: number; children: ReactNode;
}) {
  return (
    <Link href={href} aria-current={active ? "page" : undefined} className={`${TAB} ${active ? "text-text" : "text-faint"}`}>
      {icon}
      {children}
      {!!badge && <span aria-hidden className="absolute left-1/2 top-1.5 ml-2 size-[6px] rounded-full bg-accent" />}
    </Link>
  );
}

// Primary mobile bottom bar prioritizes Projects alongside Inbox, My agent, and Tasks.
// Search and secondary workspace routes sit cleanly in the "More" drawer.
export function PhoneNav({
  workspaceId,
  workspaceName,
  switcher,
  projects,
  account,
  accountName,
  accountHandle,
  unread,
  agentAllowed,
  hidden,
}: {
  workspaceId: string;
  workspaceName: string;
  switcher: ReactNode;
  projects: { id: string; name: string; color?: string; icon?: string | null }[];
  account: ReactNode;
  accountName?: string;
  accountHandle?: string;
  unread: number;
  agentAllowed: boolean;
  hidden: string[];
}) {
  const t = useT();
  const pathname = usePathname();
  const [drawer, setDrawer] = useState(false);
  const base = `/${workspaceId}`;
  const onInbox = pathname.endsWith("/notifications");
  const onProjects = pathname.startsWith(`${base}/projects`);
  const onAgent = pathname.endsWith("/agent");
  const onTasks = pathname === base;

  const sections: DrawerSection[] = [
    {
      id: "quick",
      items: [
        { key: "search", href: `${base}/search`, label: t("Search"), icon: <Search size={15} className={ICON_CLASS} aria-hidden /> },
      ],
    },
    {
      id: "projects",
      heading: t("Projects"),
      items: [
        { key: "all-projects", href: `${base}/projects`, label: t("All projects"), icon: <FolderKanban size={15} className={ICON_CLASS} aria-hidden /> },
        ...projects.map((project) => ({
          key: project.id,
          href: `${base}/projects/${project.id}`,
          label: project.name,
          icon: <ProjectIcon color={project.color ?? DEFAULT_PROJECT_COLOR} icon={project.icon ?? null} size={15} />,
        })),
      ],
    },
    {
      id: "workspace",
      heading: t("Workspace"),
      items: [
        { key: "docs", href: `${base}/docs`, label: t("Documents"), icon: <FileText size={15} className={ICON_CLASS} aria-hidden /> },
        { key: "team", href: `${base}/team`, label: t("Team"), icon: <Users size={15} className={ICON_CLASS} aria-hidden /> },
        { key: "activity", href: `${base}/team?tab=activity`, label: t("Activity"), icon: <Activity size={15} className={ICON_CLASS} aria-hidden /> },
        { key: "review", href: `${base}/notifications?tab=review`, label: t("Review"), icon: <CheckCircle2 size={15} className={ICON_CLASS} aria-hidden /> },
      ],
    },
    {
      id: "plugins",
      heading: t("Plugins"),
      items: [
        { key: "daily-papers", href: `${base}/daily-papers`, label: t("Daily Papers"), icon: <BookOpen size={15} className={ICON_CLASS} aria-hidden /> },
        { key: "planning", href: `${base}/planning`, label: t("Planning"), icon: <CalendarRange size={15} className={ICON_CLASS} aria-hidden /> },
        { key: "insights", href: `${base}/insights`, label: t("Insights"), icon: <BarChart3 size={15} className={ICON_CLASS} aria-hidden /> },
      ],
    },
    {
      id: "utility",
      divider: true,
      items: [
        { key: "settings", href: `${base}/settings`, label: t("Settings"), icon: <Settings size={15} className={ICON_CLASS} aria-hidden /> },
        { key: "help", href: `${base}/help`, label: t("Help"), icon: <HelpCircle size={15} className={ICON_CLASS} aria-hidden /> },
        { key: "trash", href: `${base}/trash`, label: t("Trash"), icon: <Trash2 size={15} className={ICON_CLASS} aria-hidden /> },
      ],
    },
  ]
    .map((section) => ({ ...section, items: section.items.filter((entry) => !hidden.includes(entry.key)) }))
    .filter((section) => section.items.length > 0);

  return (
    <>
      <nav aria-label={t("Main navigation")} data-phone-nav hidden={/\/docs\/[^/]+$/.test(pathname)} className="flex shrink-0 border-t border-border bg-bg pb-[env(safe-area-inset-bottom)] min-[601px]:hidden">
        <PhoneTab href={`${base}/notifications`} active={onInbox} badge={unread} icon={<Inbox size={18} strokeWidth={onInbox ? 2.2 : 1.75} />}>{t("Inbox")}</PhoneTab>
        <PhoneTab href={`${base}/projects`} active={onProjects} icon={<FolderKanban size={18} strokeWidth={onProjects ? 2.2 : 1.75} />}>{t("Projects")}</PhoneTab>
        {agentAllowed && <PhoneTab href={`${base}/agent`} active={onAgent} icon={<Bot size={18} strokeWidth={onAgent ? 2.2 : 1.75} />}>{t("My agent")}</PhoneTab>}
        <PhoneTab href={`${base}?tab=assigned`} active={onTasks} icon={<List size={18} strokeWidth={onTasks ? 2.2 : 1.75} />}>{t("Tasks")}</PhoneTab>
        <button type="button" onClick={() => setDrawer(true)} className={`${TAB} ${drawer ? "text-text" : "text-faint"}`}>
          <MenuIcon size={18} strokeWidth={drawer ? 2.2 : 1.75} />
          {t("More")}
        </button>
      </nav>
      <Dialog.Root open={drawer} onOpenChange={setDrawer}>
        <Dialog.Portal>
          <Dialog.Overlay className="tacos-scrim fixed inset-0 z-[60] bg-[var(--color-scrim)]" />
          <Dialog.Content aria-describedby={undefined} className="tacos-drawer-enter fixed inset-y-0 left-0 z-[70] flex w-[300px] max-w-[85vw] flex-col border-r border-border bg-bg shadow-[var(--shadow-dialog)]">
            <Dialog.Title className="sr-only">{workspaceName}</Dialog.Title>
            <div className="border-b border-border px-3 py-2.5">{switcher}</div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-2">
              {sections.map((section) => (
                <div key={section.id} className={section.divider ? "mt-2 border-t border-border-soft pt-2" : section.heading ? "mt-3 first:mt-0" : ""}>
                  {section.heading && (
                    <div className="px-4 pb-1 pt-1 text-caption font-medium text-faint">
                      {section.heading}
                    </div>
                  )}
                  {section.items.map((entry) => {
                    const active = !entry.href.includes("?") && pathname === entry.href;
                    return (
                      <Link
                        key={entry.key}
                        href={entry.href}
                        onClick={() => setDrawer(false)}
                        aria-current={active ? "page" : undefined}
                        className={`mx-2 flex min-h-11 items-center gap-2.5 rounded-lg px-2.5 py-2 text-body transition-colors ${active ? "bg-elevated font-medium text-text" : "text-text hover:bg-active"}`}
                      >
                        <span className="flex w-4 shrink-0 items-center justify-center">{entry.icon}</span>
                        <span className="min-w-0 truncate">{entry.label}</span>
                      </Link>
                    );
                  })}
                </div>
              ))}
            </div>
            <div className="flex items-center gap-3 border-t border-border px-4 py-3 pb-[calc(12px+env(safe-area-inset-bottom))]">
              <div className="shrink-0">{account}</div>
              {(accountName || accountHandle) && (
                <div className="min-w-0 flex-1">
                  {accountName && <div className="truncate text-small font-medium text-text">{accountName}</div>}
                  {accountHandle && <div className="truncate text-caption text-faint">@{accountHandle}</div>}
                </div>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
