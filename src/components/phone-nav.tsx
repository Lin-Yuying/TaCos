"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Bot, FolderKanban, Inbox, List, Menu as MenuIcon, Search } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { useT } from "@/components/i18n-context";

const TAB = "relative flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-caption";

function PhoneTab({ href, active, icon, badge, children }: {
  href: string; active: boolean; icon: ReactNode; badge?: number; children: ReactNode;
}) {
  return (
    <Link href={href} aria-current={active ? "page" : undefined} className={`${TAB} ${active ? "font-semibold text-text" : "text-faint"}`}>
      {icon}
      {children}
      {!!badge && <span aria-hidden className="absolute left-1/2 top-1.5 ml-2 size-[6px] rounded-full bg-accent" />}
    </Link>
  );
}

// Primary mobile bottom bar prioritizes Projects alongside Inbox, My agent, and Tasks.
// Search and secondary workspace routes sit cleanly in the "More" drawer.
export function PhoneNav({ workspaceId, workspaceName, switcher, projects, account, unread, agentAllowed, hidden }: {
  workspaceId: string; workspaceName: string; switcher: ReactNode; projects: { id: string; name: string }[]; account: ReactNode; unread: number; agentAllowed: boolean; hidden: string[];
}) {
  const t = useT();
  const pathname = usePathname();
  const [drawer, setDrawer] = useState(false);
  const base = `/${workspaceId}`;
  const onTasks = pathname === base;
  const onProjects = pathname.startsWith(`${base}/projects`);
  const entries = [
    { key: "search", href: `${base}/search`, label: t("Search"), icon: <Search size={15} className="shrink-0 text-muted" aria-hidden /> },
    { key: "all-projects", href: `${base}/projects`, label: t("All projects") },
    ...projects.map((project) => ({ key: project.id, href: `${base}/projects/${project.id}`, label: project.name })),
    { key: "docs", href: `${base}/docs`, label: t("Documents") },
    { key: "team", href: `${base}/team`, label: t("Team") },
    { key: "activity", href: `${base}/team?tab=activity`, label: t("Activity") },
    { key: "review", href: `${base}/notifications?tab=review`, label: t("Review") },
    { key: "daily-papers", href: `${base}/daily-papers`, label: t("Daily Papers") },
    { key: "planning", href: `${base}/planning`, label: t("Planning") },
    { key: "insights", href: `${base}/insights`, label: t("Insights") },
    { key: "settings", href: `${base}/settings`, label: t("Settings") },
    { key: "help", href: `${base}/help`, label: t("Help") },
    { key: "trash", href: `${base}/trash`, label: t("Trash") },
  ].filter((entry) => !hidden.includes(entry.key));
  return (
    <>
      <nav aria-label={t("Main navigation")} data-phone-nav hidden={/\/docs\/[^/]+$/.test(pathname)} className="flex shrink-0 border-t border-border bg-bg pb-[env(safe-area-inset-bottom)] min-[601px]:hidden">
        <PhoneTab href={`${base}/notifications`} active={pathname.endsWith("/notifications")} badge={unread} icon={<Inbox size={18} />}>{t("Inbox")}</PhoneTab>
        <PhoneTab href={`${base}/projects`} active={onProjects} icon={<FolderKanban size={18} />}>{t("Projects")}</PhoneTab>
        {agentAllowed && <PhoneTab href={`${base}/agent`} active={pathname.endsWith("/agent")} icon={<Bot size={18} />}>{t("My agent")}</PhoneTab>}
        <PhoneTab href={`${base}?tab=assigned`} active={onTasks} icon={<List size={18} />}>{t("Tasks")}</PhoneTab>
        <button type="button" onClick={() => setDrawer(true)} className={`${TAB} text-faint`}>
          <MenuIcon size={18} />
          {t("More")}
        </button>
      </nav>
      <Dialog.Root open={drawer} onOpenChange={setDrawer}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/40" />
          <Dialog.Content aria-describedby={undefined} className="fixed inset-y-0 left-0 z-[70] flex w-[300px] max-w-[85vw] flex-col bg-bg">
            <Dialog.Title className="sr-only">{workspaceName}</Dialog.Title>
            <div className="border-b border-border px-3 py-2.5">{switcher}</div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {entries.map((entry) => (
                <Link key={entry.key} href={entry.href} onClick={() => setDrawer(false)} className="flex min-h-11 items-center gap-2.5 truncate px-4 py-2.5 text-body text-text">
                  {"icon" in entry && entry.icon}
                  <span className="truncate">{entry.label}</span>
                </Link>
              ))}
            </div>
            <div className="flex items-center border-t border-border px-4 py-2.5 pb-[calc(10px+env(safe-area-inset-bottom))]">{account}</div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
