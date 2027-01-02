"use client";
import { usePrimaryModifier } from "@/lib/ui/platform";

import * as ContextMenu from "@radix-ui/react-context-menu";
import { useStoredJson } from "@/lib/use-stored-json";

import Link from "next/link";
import { fitTabs, placeInTabs, tabHref, tabIdentity } from "@/lib/ui/tabs";
import { closedTabStorageKey, recentWorkHrefs, recentWorkStorageKey, recentWorkTarget } from "@/lib/ui/recent-work";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  Fragment,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
} from "react";
import {
  Activity,
  CalendarRange,
  ChartNoAxesColumn,
  Hand,
  BookOpen,
  Bot,
  Layers,
  CircleHelp,
  FileText,
  Files,
  Inbox,
  CornerDownRight,
  ChevronDown,
  History,
  List,
  LogOut,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  Tag,
  Trash2,
  ShieldCheck,
  User,
  UserRoundX,
  UserPlus,
  Users,
  LoaderCircle,
  PanelLeftClose,
  PanelLeftOpen,
  X,
  GripVertical,
  RotateCcw,
} from "lucide-react";
import { Menu, MenuItem, MenuSeparator } from "@/components/menu";
import { InviteDialog } from "@/components/invite-dialog";
import { LiveRefresh } from "@/components/live-refresh";
import { DesktopOpenFiles } from "@/components/desktop-open-files";
import { DesktopAppUpdateButton } from "@/components/desktop-app-update-button";
import { ConnectionBanner } from "@/components/connection-banner";
import { leaveWorkspaceAction } from "@/app/auth-actions";
import { DOCS_DELETED_EVENT } from "@/components/tab-events";
import type { PageRef, PageSummary } from "@/lib/pages";
import { AllRow, DocRowIcon, PinnableRow, PlainRow, ProjectRowIcon, RailItem, RailSeparator, SectionHead, SectionMenu, SectionPlus, SidebarFooter, pluginRows, type SidebarData } from "@/components/sidebar-sections";
import { ProjectIcon, StatusIcon, WorkspaceMark } from "@/components/icons";
import { AssigneeAvatar } from "@/components/issue-table";
import { useRunningTurnCount } from "@/lib/ui/agent-turn-store";
import { DIALOG_BTN, DIALOG_LABEL, DIALOG_ROW, DIALOG_TEXT_BTN, DialogFrame, Switch } from "@/components/ui/dialog-frame";
import { NewPageMenu, useCreateDocument } from "@/components/new-page-menu";
import { ICON_BTN, KBD } from "@/lib/page-chrome";
import { IssuePanelHost } from "@/components/issue-panel";
import { DetailLayout } from "@/components/ui/detail-layout";
import { DocPanelHost } from "@/components/doc-panel";
import { UserMenu, type UserInfo } from "@/components/user-menu";
import { PhoneNav } from "@/components/phone-nav";
import { useUI, NOTIFICATIONS_READ } from "@/components/ui-context";
import { DEFAULT_PROJECT_COLOR, STATUS_META, STATUS_ORDER } from "@/lib/constants";
import type { JoinInvite, Member, Project } from "@/lib/issues";
import { useT } from "@/components/i18n-context";
import type { Translate } from "@/lib/i18n";

type WorkspaceInfo = {
  id: string;
  name: string;
  key: string;
  icon: string | null;
  role: string;
  createdBy: string | null;
};

// The roster keeps a fixed order — you, the workspace owner, then everyone else by join
// order — so opening different people never shuffles the rows under the pointer.
function NavItem({
  href,
  active,
  icon,
  badge,
  tag,
  disabled,
  title,
  testId,
  className,
  children,
}: {
  href: string;
  active: boolean;
  icon: ReactNode;
  badge?: number | null;
  tag?: ReactNode;
  disabled?: boolean;
  title?: string;
  testId?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      title={title}
      data-testid={testId}
      // Sidebar entries are destinations you keep alongside what you were reading, so they
      // open their own tab instead of replacing the current one (see TabBar's click handler).
      data-nav-new-tab=""
      aria-disabled={disabled || undefined}
      className={`relative flex h-[30px] items-center gap-[9px] rounded-[7px] px-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${className ?? ""} ${
        disabled
          ? "cursor-not-allowed text-faint opacity-60"
          : active
            ? "bg-elevated font-medium text-text"
            : "text-text hover:bg-active"
      }`}
    >
      <span className="flex w-4 shrink-0 items-center justify-center text-muted">{icon}</span>
      <span data-sidebar-label className="min-w-0 truncate">{children}</span>
      {tag ? <span data-sidebar-accessory className="ml-auto shrink-0">{tag}</span> : null}
      {badge ? (
        <span data-sidebar-accessory className="ml-auto flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-accent px-[5px] text-caption tabular-nums text-white">
          {badge > 9 ? "9+" : badge}
        </span>
      ) : null}
    </Link>
  );
}

function SidebarSearchButton({ compact = false }: { compact?: boolean }) {
  const t = useT();
  const modifier = usePrimaryModifier();
  const { paletteOpen, setPaletteOpen } = useUI();
  return (
    <button
      type="button"
      data-testid="sidebar-search"
      title={`${t("Search")} (${modifier}K)`}
      aria-label={t("Search")}
      aria-expanded={paletteOpen}
      onClick={() => setPaletteOpen(true)}
      className={compact
        ? "flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-elevated/60 hover:text-text"
        : `mb-2 flex h-[30px] w-full shrink-0 items-center gap-2 rounded-lg border bg-bg px-2 text-left text-small transition-colors ${paletteOpen ? "border-muted text-text" : "border-border text-faint hover:border-border-strong"}`}
    >
      <Search size={compact ? 16 : 14} aria-hidden className="shrink-0" />
      {!compact && <>
        <span data-sidebar-label className="min-w-0 truncate">{t("Search")}</span>
        <kbd aria-hidden data-sidebar-accessory className={`${KBD} ml-auto`}>
          <span className="tacos-kbd-mac">⌘K</span>
          <span className="tacos-kbd-other">Ctrl+K</span>
        </kbd>
      </>}
    </button>
  );
}

const COLLAPSED_KEY = "tacos.sidebar.collapsedSections";
// Sidebar sections (design-final p25): Projects, Docs, Plugins. Order is per person.
const SIDEBAR_GROUPS = {
  projects: "Projects",
  documents: "Docs",
  plugins: "Plugins",
} as const;
type SidebarGroup = keyof typeof SIDEBAR_GROUPS;
type SidebarDrop = { group: SidebarGroup; after: boolean };
const SIDEBAR_DRAG_TYPE = "application/x-tacos-sidebar-section";
const DEFAULT_SIDEBAR_ORDER: SidebarGroup[] = ["projects", "documents", "plugins"];

function normalizeSidebarOrder(saved: unknown): SidebarGroup[] {
  const valid = Array.isArray(saved)
    ? saved.filter((key): key is SidebarGroup => DEFAULT_SIDEBAR_ORDER.includes(key))
    : [];
  return [...new Set([...valid, ...DEFAULT_SIDEBAR_ORDER])];
}

function SidebarNav({
  workspace,
  sidebar,
  unread,
  reviewTasks,
  agentState,
  hidden,
  agentAllowed,
  sectionOrder,
  onReorder,
  onCustomize,
}: {
  workspace: WorkspaceInfo;
  sidebar: SidebarData;
  unread: number | null;
  hidden: string[];
  reviewTasks: number;
  agentState: { running: number; needsYou: number };
  agentAllowed: boolean;
  sectionOrder: SidebarGroup[];
  onReorder: (source: SidebarGroup, target: SidebarDrop) => void;
  onCustomize: () => void;
}) {
  // Team is the one main row a member can hide (Customize sidebar, p24/07).
  const showTeam = !hidden.includes("team");
  const newDoc = useCreateDocument({ workspaceId: workspace.id });
  const router = useRouter();
  const t = useT();
  const pathname = usePathname();
  const inboxTab = useSearchParams().get("tab");
  const onInbox = pathname.endsWith("/notifications") || pathname.endsWith("/review");
  const onReview = onInbox && (inboxTab === "review" || pathname.endsWith("/review"));
  // Review requests live in the Inbox; `unread` from the poll excludes overlapping review notices.
  const inboxCount = (unread ?? 0) + reviewTasks;
  const { setProjectComposerOpen } = useUI();
  // Docs starts collapsed, as on every page of the design; a member's own toggles are kept.
  const [collapsed, setCollapsed] = useState<string[]>(["documents"]);
  const dragSource = useRef<SidebarGroup | null>(null);
  const [drop, setDrop] = useState<SidebarDrop | null>(null);

  function stopDrag() {
    dragSource.current = null;
    setDrop(null);
  }

  function dragHeader(group: SidebarGroup) {
    return {
      onDragStart(event: DragEvent<HTMLElement>) {
        dragSource.current = group;
        event.dataTransfer.setData(SIDEBAR_DRAG_TYPE, group);
        event.dataTransfer.effectAllowed = "move";
      },
      onDragEnd: stopDrag,
    };
  }

  function dropZone(group: SidebarGroup) {
    function accepts(event: DragEvent<HTMLDivElement>) {
      return dragSource.current && dragSource.current !== group && event.dataTransfer.types.includes(SIDEBAR_DRAG_TYPE);
    }
    function isAfter(event: DragEvent<HTMLDivElement>) {
      const rect = event.currentTarget.getBoundingClientRect();
      return event.clientY > rect.top + rect.height / 2;
    }
    return {
      "data-drop-position": drop?.group === group ? (drop.after ? "after" : "before") : undefined,
      className: "relative after:pointer-events-none after:absolute after:inset-x-1 after:z-10 after:h-0.5 after:rounded-full data-[drop-position=before]:after:top-0 data-[drop-position=after]:after:bottom-0 data-[drop-position]:after:bg-accent",
      onDragOver(event: DragEvent<HTMLDivElement>) {
        if (!accepts(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const after = isAfter(event);
        setDrop((current) => current?.group === group && current.after === after ? current : { group, after });
      },
      onDragLeave(event: DragEvent<HTMLDivElement>) {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setDrop((current) => current?.group === group ? null : current);
      },
      onDrop(event: DragEvent<HTMLDivElement>) {
        const source = dragSource.current;
        if (!source || !accepts(event)) return;
        event.preventDefault();
        onReorder(source, { group, after: isAfter(event) });
        stopDrag();
      },
    };
  }


  // Restored after mount so the server markup and the first client render agree.
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(COLLAPSED_KEY);
      if (raw === null) return;
      const saved = JSON.parse(raw);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage and live data are read after hydration
      if (Array.isArray(saved)) setCollapsed(saved.filter((key) => typeof key === "string"));
    } catch {
      /* unreadable storage — keep everything expanded */
    }
  }, []);

  function toggleSection(key: string) {
    setCollapsed((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
      try {
        window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable — the section still collapses for this page view */
      }
      return next;
    });
  }

  const open = (key: string) => !collapsed.includes(key);

  const workspaceId = workspace.id;

  const allProjects = pathname === `/${workspaceId}/projects`;
  const allDocs = pathname === `/${workspaceId}/docs`;
  const plugins = pluginRows(workspaceId, sidebar.plugins);
  const sections: Record<SidebarGroup, ReactNode> = {
    projects: (<div data-sidebar-section="projects" {...dropZone("projects")}>
        <SectionHead
          label={t("Projects")}
          open={open("projects")}
          {...dragHeader("projects")}
          onToggle={() => toggleSection("projects")}
          menu={<SectionMenu label={t("Projects")} create={{ label: t("New project"), onSelect: () => setProjectComposerOpen(true) }}
            open={open("projects")} onToggle={() => toggleSection("projects")} onCustomize={onCustomize} />}
          action={<SectionPlus label={t("New project")} onClick={() => setProjectComposerOpen(true)} />}
        />
        {open("projects") && (
          <div className="mt-px flex flex-col gap-px">
            {sidebar.projects.rows.map((project) => (
              <PinnableRow key={project.id} workspaceId={workspaceId} kind="project" id={project.id}
                href={`/${workspaceId}/projects/${project.id}`}
                active={pathname.startsWith(`/${workspaceId}/projects/${project.id}`)}
                icon={<ProjectRowIcon color={project.color} icon={project.icon} />} pinned={project.pinned}>
                {project.name}
              </PinnableRow>
            ))}
            {(sidebar.projects.total > sidebar.projects.rows.length || allProjects) &&
              <AllRow href={`/${workspaceId}/projects`} label={t("All projects")} active={allProjects} />}
          </div>
        )}
      </div>),
    documents: (<div data-sidebar-section="documents" {...dropZone("documents")}>
        <SectionHead
          label={t("Docs")}
          open={open("documents")}
          {...dragHeader("documents")}
          onToggle={() => toggleSection("documents")}
          menu={<SectionMenu label={t("Docs")} create={{ label: t("New doc"), onSelect: () => void newDoc.create() }}
            open={open("documents")} onToggle={() => toggleSection("documents")} onCustomize={onCustomize} />}
          action={
            <NewPageMenu
              workspaceId={workspaceId}
              variant="icon"
              className="-m-1 flex size-[22px] items-center justify-center rounded-md text-faint transition-colors hover:text-text disabled:opacity-50"
            />
          }
        />
        {open("documents") && (
          <div className="mt-px flex flex-col gap-px">
            {sidebar.docs.rows.map((page) => (
              <PinnableRow key={page.id} workspaceId={workspaceId} kind="document" id={page.id}
                href={`/${workspaceId}/docs/${page.id}`}
                active={pathname === `/${workspaceId}/docs/${page.id}`}
                icon={<DocRowIcon icon={page.icon} />} pinned={page.pinned}>
                {!page.title || page.title === "Untitled" ? t("Untitled") : /^Untitled (\d+)$/.test(page.title) ? `${t("Untitled")} ${page.title.slice(9)}` : page.title}
              </PinnableRow>
            ))}
            {(sidebar.docs.total > sidebar.docs.rows.length || allDocs) &&
              <AllRow href={`/${workspaceId}/docs`} label={t("All docs")} active={allDocs} />}
          </div>
        )}
      </div>),
    plugins: plugins.length ? (<div data-sidebar-section="plugins" {...dropZone("plugins")}>
        <SectionHead
          label={t("Plugins")}
          open={open("plugins")}
          {...dragHeader("plugins")}
          onToggle={() => toggleSection("plugins")}
          menu={<SectionMenu label={t("Plugins")} create={{ label: t("Add a plugin"), onSelect: () => router.push(`/${workspaceId}/settings#plugins`) }}
            open={open("plugins")} onToggle={() => toggleSection("plugins")} onCustomize={onCustomize} />}
          action={<SectionPlus label={t("Add a plugin")} href={`/${workspaceId}/settings#plugins`} />}
        />
        {open("plugins") && (
          <div className="mt-px flex flex-col gap-px">
            {plugins.slice(0, 5).map((plugin) => (
              <PlainRow key={plugin.key} href={plugin.href} active={pathname.startsWith(plugin.href)} icon={plugin.icon} testId={`nav-${plugin.key}`}>
                {t(plugin.label)}
              </PlainRow>
            ))}
            {plugins.length > 5 && <AllRow href={`/${workspaceId}/settings#plugins`} label={t("{count} more", { count: plugins.length - 5 })} active={false} />}
          </div>
        )}
      </div>) : null,
  };

  return (
    <nav data-sidebar-nav className="flex min-h-0 flex-1 flex-col gap-px px-2 pt-1 text-small">
      <SidebarSearchButton />
      <NavItem
        href={`/${workspaceId}/notifications`}
        active={onInbox && !onReview}
        icon={<Inbox size={15} />}
        title={inboxCount ? t("{count} unread", { count: inboxCount }) : undefined}
        tag={inboxCount ? (
          <span className="inline-flex items-center" title={t("{count} unread", { count: inboxCount })}>
            <span aria-hidden className="size-[7px] rounded-full bg-accent" />
            <span className="sr-only">{t("{count} unread", { count: inboxCount })}</span>
          </span>
        ) : undefined}
      >
        {t("Inbox")}
      </NavItem>
      {/* Annotation p01-1 (2026-12-05): Review as a branch of the Inbox, opening its Review tab.
          Keep hidden when zero so switching Inbox tabs never shifts the sidebar rows. */}
      {reviewTasks > 0 && <NavItem
        href={`/${workspaceId}/notifications?tab=review`}
        active={onReview}
        testId="sidebar-inbox-review"
        icon={<CornerDownRight size={13} className="text-faint" aria-hidden />}
        title={t("{count} waiting for review", { count: reviewTasks })}
        tag={(
          <span className="inline-flex items-center" title={t("{count} waiting for review", { count: reviewTasks })}>
            <span aria-hidden className="size-[6px] rounded-full bg-[#f2994a]" />
            <span className="sr-only">{t("{count} waiting for review", { count: reviewTasks })}</span>
          </span>
        )}
      >
        {t("Review")}
      </NavItem>}
      <NavItem href={`/${workspaceId}`} active={pathname === `/${workspaceId}`} icon={<List size={15} />}>
        {t("Tasks")}
      </NavItem>
      <NavItem
        href={`/${workspaceId}/agent`}
        active={pathname.endsWith("/agent")}
        icon={<Bot size={15} />}
        disabled={!agentAllowed}
        title={
          !agentAllowed
            ? t("Agent is disabled. Install or set up a harness in Settings.")
            : agentState.needsYou
              ? t("{count} needs you", { count: agentState.needsYou })
              : agentState.running
                ? t("{count} running", { count: agentState.running })
                : undefined
        }
        tag={agentState.needsYou
          ? (
            <span className="inline-flex items-center" title={t("{count} needs you", { count: agentState.needsYou })}>
              <span aria-hidden className="size-[7px] rounded-full bg-[#f2994a]" />
              <span className="sr-only">{t("{count} needs you", { count: agentState.needsYou })}</span>
            </span>
          )
          : agentState.running
            ? (
              <span className="inline-flex items-center" title={t("{count} running", { count: agentState.running })}>
                <LoaderCircle size={12} className="animate-spin text-[#f2c94c]" aria-hidden />
                <span className="sr-only">{t("{count} running", { count: agentState.running })}</span>
              </span>
            )
            : undefined}
      >
        {t("My agent")}
      </NavItem>
      {showTeam && <NavItem
        href={`/${workspaceId}/team`}
        active={pathname.startsWith(`/${workspaceId}/team`) || pathname.startsWith(`/${workspaceId}/people`)}
        icon={<Users size={15} />}
      >
        {t("Team")}
      </NavItem>}
      {/* Tasks is one row above; its views are tabs on the Tasks page. Plugins replaced the
          old Daily Papers row and the Planning / Activity / Insights group; Activity is on Team. */}
      <div data-sidebar-scroll className="-mx-2 flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2 pb-2">
        {sectionOrder.map((key) => <Fragment key={key}>{sections[key]}</Fragment>)}
      </div>
    </nav>
  );
}

// Polled once by the shell and shared with the sidebar badge and the bell, so reading
// a notification updates both without a second request each.
function useUnreadNotifications(workspaceId: string) {
  const [count, setCount] = useState<number | null>(null);
  const [reviews, setReviews] = useState<number | null>(null);
  // The same poll reports who is online for the sidebar footer.
  const [online, setOnline] = useState<SidebarData["online"] | null>(null);

  useEffect(() => {
    let active = true;
    let request: AbortController | null = null;
    const load = async () => {
      if (!active || request || document.visibilityState !== "visible") return;
      request = new AbortController();
      const timeout = window.setTimeout(() => request?.abort(),8000);
      try {
        const res=await fetch(`/api/internal/${workspaceId}/notifications?countOnly=1`,{signal:request.signal,cache:"no-store"});
        if (!res.ok) return;
        const data=await res.json();
        if (active && typeof data.nonReviewUnread === "number") setCount(data.nonReviewUnread);
        else if (active && typeof data.unread === "number") setCount(data.unread);
        if (active && typeof data.reviews === "number") setReviews(data.reviews);
        if (active && Array.isArray(data.online)) setOnline(data.online);
      } catch { /* retry on the next visible tick */ }
      finally {window.clearTimeout(timeout);request=null;}
    };
    void load();
    const timer = setInterval(() => void load(), 10_000);
    window.addEventListener(NOTIFICATIONS_READ, load);
    document.addEventListener("visibilitychange",load);
    return () => {
      active=false;request?.abort();clearInterval(timer);
      window.removeEventListener(NOTIFICATIONS_READ,load);
      document.removeEventListener("visibilitychange",load);
    };
  }, [workspaceId]);

  return { count, reviews, online };
}

function switcherButton(open: boolean) {
  return `flex h-7 max-w-full min-w-0 items-center gap-1.5 overflow-hidden rounded-[7px] px-1.5 text-left text-text transition-colors hover:bg-elevated ${open ? "bg-elevated" : ""}`;
}

function WorkspaceSwitcher({
  workspace,
  workspaces,
  compact,
  labelClassName,
  onInvite,
  onCustomize,
}: {
  workspace: WorkspaceInfo;
  workspaces: WorkspaceInfo[];
  compact?: boolean;
  labelClassName?: string;
  onInvite?: () => void;
  onCustomize?: () => void;
}) {
  const t = useT();
  const {confirm}=useUI();
  const router = useRouter();
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);

  async function leaveWorkspace() {
    if (
      !await confirm(
        t('Leave "{name}"?', { name: workspace.name }),
        { body: t("A workspace admin has to invite you back with a join code."), action: t("Leave") }
      )
    )
      return;
    setLeaving(true);
    try {
    const result = await leaveWorkspaceAction(workspace.id);
    if (!result.ok) {
      setLeaving(false);
      setLeaveError(result.error);
      return;
    }
    const next = workspaces.find((ws) => ws.id !== workspace.id);
    window.location.href = next ? `/${next.id}` : "/onboarding";
    }catch{setLeaving(false);setLeaveError("Could not save. Retry.");}
  }

  return (
    <Menu
      width={250}
      offset={-14}
      ariaLabel={compact ? workspace.name : undefined}
      className={compact ? "shrink-0" : "inline-flex max-w-full min-w-0 overflow-hidden"}
      triggerClassName={(open) =>
        compact ? `grid size-7 place-items-center rounded-lg ${open ? "bg-elevated" : ""}` : switcherButton(open)
      }
      trigger={() =>
        compact ? (
          <WorkspaceMark icon={workspace.icon} className="h-7 w-7" />
        ) : (
          <>
            <WorkspaceMark icon={workspace.icon} className="h-[18px] w-[18px]" />
            <span className={`min-w-0 truncate ${labelClassName ?? "text-body"} font-semibold`}>{workspace.name}</span>
            <ChevronDown size={14} className="shrink-0 text-faint" />
          </>
        )
      }
    >
      {(close) => (
        <>
          {workspaces.map((ws) => (
            <MenuItem
              key={ws.id}
              active={ws.id === workspace.id}
              onSelect={() => {
                close();
                window.location.href = `/${ws.id}`;
              }}
            >
              <span className={`flex min-w-0 items-center gap-2.5 ${ws.id === workspace.id ? "font-semibold" : ""}`}>
                {ws.icon || ws.id === workspace.id
                  ? <WorkspaceMark icon={ws.icon} className="h-4 w-4 shrink-0" />
                  : <span className="grid h-4 w-4 shrink-0 place-items-center rounded bg-elevated text-caption font-semibold leading-none">{ws.name.trim().charAt(0).toUpperCase()}</span>}
                <span className="truncate">{ws.name}</span>
              </span>
            </MenuItem>
          ))}
          <MenuItem
            onSelect={() => {
              close();
              window.location.href = "/onboarding?add=1";
            }}
          >
            <span className="flex items-center gap-2.5"><Plus size={16} className="text-muted" /> {t("Create or join a workspace")}</span>
          </MenuItem>
          <MenuSeparator />
          <MenuItem onSelect={() => { close(); router.push(`/${workspace.id}/settings#general`); }}>
            <span className="flex items-center gap-2.5"><Settings size={16} className="text-muted" /> {t("Workspace settings")}</span>
          </MenuItem>
          {onInvite && (
            <MenuItem onSelect={() => { close(); onInvite(); }}>
              <span className="flex items-center gap-2.5"><UserPlus size={16} className="text-muted" /> {t("Invite members")}</span>
            </MenuItem>
          )}
          {onCustomize && (
            <MenuItem onSelect={() => { close(); onCustomize(); }}>
              <span className="flex items-center gap-2.5"><SlidersHorizontal size={16} className="text-muted" /> {t("Customize sidebar")}</span>
            </MenuItem>
          )}
          {/* Invited members can walk away; the owner deletes the workspace from Settings. */}
          {workspace.role === "member" && (
            <>
              <MenuSeparator />
              <MenuItem danger onSelect={() => { if (!leaving) void leaveWorkspace(); }}>
                <span className="flex items-center gap-2">
                  <LogOut size={12} />
                  {leaving ? t("Leaving…") : t("Leave workspace")}
                </span>
              </MenuItem>
              {leaveError && (
                <div className="px-2 pb-1 text-caption leading-snug text-danger">{t(leaveError)}</div>
              )}
            </>
          )}
        </>
      )}
    </Menu>
  );
}

// design-final p24/07: drag the three sections into order; Team is the one main row that can
// be hidden. Search, Inbox, Tasks and My agent always show; plugins are managed in Settings.
function CustomizeSidebarDialog({ teamShown, sectionOrder, counts, onDrop, onMove, onReset, onToggleTeam, onClose }: {
  teamShown: boolean;
  sectionOrder: SidebarGroup[];
  counts: Record<SidebarGroup, string>;
  onDrop: (source: SidebarGroup, target: SidebarDrop) => void;
  onMove: (group: SidebarGroup, direction: -1 | 1) => void;
  onReset: () => void;
  onToggleTeam: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const dragging = useRef<SidebarGroup | null>(null);
  const [over, setOver] = useState<SidebarDrop | null>(null);
  return (
    <DialogFrame
      onClose={onClose}
      from={t("Sidebar")}
      title={t("Customize sidebar")}
      footer={<>
        <button type="button" onClick={onReset} className={DIALOG_TEXT_BTN}><RotateCcw />{t("Reset")}</button>
        <span className="flex-1" />
        <button type="button" onClick={onClose} className={DIALOG_BTN}>{t("Done")}</button>
      </>}
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <div className={DIALOG_LABEL}>{t("Section order · drag to move")}</div>
          <ol data-sidebar-order className="m-0 flex list-none flex-col gap-2.5 p-0">
            {sectionOrder.map((key, index) => (
              <li
                key={key}
                draggable
                tabIndex={0}
                aria-label={`${t(SIDEBAR_GROUPS[key])}, ${index + 1} of ${sectionOrder.length}. Alt+Arrow keys move it.`}
                data-drop-position={over?.group === key ? (over.after ? "after" : "before") : undefined}
                onDragStart={(event) => { dragging.current = key; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", key); }}
                onDragEnd={() => { dragging.current = null; setOver(null); }}
                onDragOver={(event) => {
                  if (!dragging.current || dragging.current === key) return;
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  const after = event.clientY > rect.top + rect.height / 2;
                  setOver((current) => current?.group === key && current.after === after ? current : { group: key, after });
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  const source = dragging.current;
                  if (source && over) onDrop(source, over);
                  dragging.current = null;
                  setOver(null);
                }}
                onKeyDown={(event) => {
                  if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
                  event.preventDefault();
                  onMove(key, event.key === "ArrowUp" ? -1 : 1);
                }}
                className={`${DIALOG_ROW} relative cursor-grab bg-bg active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring after:pointer-events-none after:absolute after:inset-x-1 after:h-0.5 after:rounded-full data-[drop-position=before]:after:-top-1.5 data-[drop-position=after]:after:-bottom-1.5 data-[drop-position]:after:bg-accent`}
              >
                <GripVertical size={15} className="shrink-0 text-faint" aria-hidden />
                <span>{t(SIDEBAR_GROUPS[key])}</span>
                <span className="ml-auto text-small tabular-nums text-faint">{counts[key]}</span>
              </li>
            ))}
          </ol>
        </div>
        <div className="space-y-1.5">
          <div className={DIALOG_LABEL}>{t("Show in sidebar")}</div>
          <div className={DIALOG_ROW}>
            <Users size={15} className="shrink-0 text-muted" aria-hidden />
            <span>{t("Team")}</span>
            <span className="ml-auto flex"><Switch checked={teamShown} onChange={onToggleTeam} label={t("Show Team in the sidebar")} /></span>
          </div>
          <p className="m-0 pt-0.5 text-small leading-relaxed text-faint">
            {t("Search, Inbox, Tasks and My agent always show. To add or remove a plugin, go to Settings › Plugins.")}
          </p>
        </div>
      </div>
    </DialogFrame>
  );
}

function SidebarRail({
  workspace,
  workspaces,
  sidebar,
  unread,
  reviewTasks,
  agentState,
  hidden,
  agentAllowed,
  onCustomize,
}: {
  workspace: WorkspaceInfo;
  workspaces: WorkspaceInfo[];
  sidebar: SidebarData;
  unread: number | null;
  reviewTasks: number;
  agentState: { running: number; needsYou: number };
  hidden: string[];
  agentAllowed: boolean;
  onCustomize: () => void;
}) {
  const t = useT();
  const pathname = usePathname();
  const { setPaletteOpen } = useUI();
  const workspaceId = workspace.id;
  const inboxCount = (unread ?? 0) + reviewTasks;
  const plugins = pluginRows(workspaceId, sidebar.plugins);
  const agentTip = agentState.needsYou
    ? `${t("My agent")} · ${t("{count} needs you", { count: agentState.needsYou })}`
    : agentState.running
      ? `${t("My agent")} · ${t("{count} running", { count: agentState.running })}`
      : t("My agent");
  return (
    <nav data-sidebar-rail className="flex min-h-0 flex-1 flex-col items-center gap-0.5 px-0 pb-2 pt-1">
      <div className="mb-2.5 mt-0.5 shrink-0">
        <WorkspaceSwitcher workspace={workspace} workspaces={workspaces} compact onCustomize={onCustomize} />
      </div>
      <RailItem onClick={() => setPaletteOpen(true)} icon={<Search size={16} />} label={t("Search")} />
      <RailItem href={`/${workspaceId}/notifications`} icon={<Inbox size={16} />}
        label={inboxCount ? `${t("Inbox")} · ${inboxCount}` : t("Inbox")}
        active={pathname.endsWith("/notifications") || pathname.endsWith("/review")} dot={inboxCount ? "unread" : undefined} />
      <RailItem href={`/${workspaceId}`} icon={<List size={16} />} label={t("Tasks")} active={pathname === `/${workspaceId}`} />
      <RailItem href={agentAllowed ? `/${workspaceId}/agent` : undefined} icon={<Bot size={16} />} label={agentTip}
        active={pathname.endsWith("/agent")} dot={agentState.needsYou ? "needs" : agentState.running ? "running" : undefined} />
      {!hidden.includes("team") && <RailItem href={`/${workspaceId}/team`} icon={<Users size={16} />} label={t("Team")} active={pathname.startsWith(`/${workspaceId}/team`)} />}
      <RailSeparator />
      <div className="flex min-h-0 w-full flex-col items-center gap-0.5 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {sidebar.projects.rows.map((project) => (
          <RailItem key={project.id} href={`/${workspaceId}/projects/${project.id}`} label={project.name}
            icon={<ProjectIcon color={project.color} icon={project.icon} size={16} />}
            active={pathname.startsWith(`/${workspaceId}/projects/${project.id}`)} />
        ))}
        <RailItem href={`/${workspaceId}/docs`} icon={<Files size={16} />} label={t("Docs")} active={pathname.startsWith(`/${workspaceId}/docs`)} />
        {plugins.length > 0 && <RailSeparator />}
        {plugins.map((plugin) => (
          <RailItem key={plugin.key} href={plugin.href} label={t(plugin.label)} testId={`nav-${plugin.key}`}
            icon={<span className="[&>svg]:size-4">{plugin.icon}</span>} active={pathname.startsWith(plugin.href)} />
        ))}
      </div>
      <span className="flex-1" />
      <RailItem href={`/${workspaceId}/settings`} icon={<Settings size={16} />} label={t("Settings")} active={pathname.startsWith(`/${workspaceId}/settings`)} />
    </nav>
  );
}

const TABS_KEY = "tacos.tabs.v1";
const SIDEBAR_KEY = "tacos.sidebar.collapsed";
const SIDEBAR_WIDTH_KEY = "tacos.sidebar.width";
const SIDEBAR_RAIL_WIDTH_KEY = "tacos.sidebar.railwidth";
// Sections the sidebar can show or hide; the customize menu edits this list.
const HIDDEN_KEY = "tacos.sidebar.hidden";
// Only Team can be hidden now; older keys in the stored list (inbox, agent, help, …) are ignored.
const HIDEABLE = ["team"];
const DEFAULT_HIDDEN: string[] = [];
const SIDEBAR_DEFAULT = 236;
// Text can truncate and then fade before we switch to the icon-only rail.
const SIDEBAR_MIN = 68;
const SIDEBAR_FADE_START = 94;
const SIDEBAR_MAX = 420;
const SIDEBAR_CONTENT_MIN = 480;
// Below this window width the sidebar leaves the page and opens as a drawer over it
// (design-final p21/01–02), whatever width it was left at.
const SIDEBAR_FORCE_RAIL_BELOW = 860;
// design-final p25/04: the folded sidebar is a 56 px icon rail.
const SIDEBAR_RAIL = 56;
const SIDEBAR_RAIL_MIN = 56;
const SIDEBAR_RAIL_MAX = SIDEBAR_MIN - 1;

// The sidebar width is a per-device preference, not workspace data: the same account
// on a laptop and a wide display wants different numbers. Restored after mount so the
// server markup and the first client render agree.
//
// One width holds both looks — the column is the icon rail while it is under
// SIDEBAR_MIN and the full sidebar above it — so a single drag can cross from one to the
// other. Each look still remembers its own width, so the header button and a reload put
// the column back the way that mode was left instead of dumping you at the boundary.
function useSidebarWidth(autoRail = false) {
  const [width, setWidth] = useState(SIDEBAR_DEFAULT);
  const [available,setAvailable]=useState<number|null>(null);
  // Transient per-visit override so entering My Agent on mid-width windows (e.g. 960px–1279px)
  // folds the far-left nav into a 56px icon rail to keep the docked conversation list + wide chat
  // together, without overwriting the user's normal sidebar preference for Docs/Tasks.
  const [autoRailOverride, setAutoRailOverride] = useState<"expanded" | "rail" | null>(null);
  const prevAutoRail = useRef(autoRail);
  if (prevAutoRail.current !== autoRail) {
    prevAutoRail.current = autoRail;
    if (autoRailOverride !== null) setAutoRailOverride(null);
  }
  useEffect(()=>{const measure=()=>setAvailable(document.documentElement.clientWidth);const observer=new ResizeObserver(measure);observer.observe(document.documentElement);measure();return()=>observer.disconnect();},[]);
  const lastFull = useRef(SIDEBAR_DEFAULT);
  const lastRail = useRef(SIDEBAR_RAIL);

  useEffect(() => {
    try {
      const savedFull = Number(window.localStorage.getItem(SIDEBAR_WIDTH_KEY));
      if (Number.isFinite(savedFull) && savedFull > 0) {
        lastFull.current = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, savedFull));
      }
      const savedRail = Number(window.localStorage.getItem(SIDEBAR_RAIL_WIDTH_KEY));
      if (Number.isFinite(savedRail) && savedRail > 0) {
        // Clamped, not rejected: narrower builds let the rail grow past its current
        // ceiling, and sending those users back to the default width would be a surprise.
        lastRail.current = Math.min(SIDEBAR_RAIL_MAX, Math.max(SIDEBAR_RAIL_MIN, savedRail));
      }
      const compact = window.localStorage.getItem(SIDEBAR_KEY) === "1";
      // A saved width from the old labeled rail now opens the normal sidebar at that width.
      const oldLabeledWidth = compact && savedRail >= SIDEBAR_MIN && savedRail < 180;
      if (oldLabeledWidth) lastFull.current = savedRail;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage and live data are read after hydration
      setWidth(compact && !oldLabeledWidth ? lastRail.current : lastFull.current);
    } catch {
      /* storage unavailable — keep the defaults */
    }
  }, []);

  const remember = useCallback((value: number, compact: boolean) => {
    try {
      window.localStorage.setItem(compact ? SIDEBAR_RAIL_WIDTH_KEY : SIDEBAR_WIDTH_KEY, String(value));
      window.localStorage.setItem(SIDEBAR_KEY, compact ? "1" : "0");
    } catch {
      /* storage unavailable — the width still applies to this page view */
    }
  }, []);

  // Stable so the drag effect does not re-subscribe on every pixel. It only moves the
  // column; what was chosen is recorded on release, because a drag that ends in the rail
  // has passed through the full sidebar's widths on its way in and must not leave the
  // last of those behind as "the" full width.
  const resize = useCallback((next: number) => {
    setWidth(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_RAIL_MIN, next)));
  }, []);

  const commit = useCallback(
    (next: number) => {
      const value = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_RAIL_MIN, next));
      const compact = value < SIDEBAR_MIN;
      if (compact) lastRail.current = value;
      else lastFull.current = value;
      remember(value, compact);
    },
    [remember]
  );

  const autoRailActive = autoRail && available !== null && available < 1440 && available >= SIDEBAR_FORCE_RAIL_BELOW;

  // The header button jumps between the two looks rather than stepping pixels. Collapsing
  // always lands on the minimum rail: "collapse" reads as "get out of the way", so a rail
  // that was once dragged wide enough to show labels must not come back instead. Expanding
  // still restores the width the full sidebar was left at.
  const toggle = useCallback(() => {
    if (autoRailActive) {
      setAutoRailOverride((prev) => {
        const currentlyRail = prev === "rail" || (prev === null && true);
        return currentlyRail ? "expanded" : "rail";
      });
      return;
    }
    setWidth((current) => {
      const compact = current >= SIDEBAR_MIN;
      if (!compact) {
        remember(lastFull.current, false);
        return lastFull.current;
      }
      lastRail.current = SIDEBAR_RAIL;
      remember(SIDEBAR_RAIL, true);
      return SIDEBAR_RAIL;
    });
  }, [remember, autoRailActive]);

  // Too narrow for a sidebar beside the page: it becomes a drawer, so nothing may change or save the width.
  const forced=available!==null&&available<SIDEBAR_FORCE_RAIL_BELOW;
  const effectiveWidth = autoRailActive
    ? (autoRailOverride === "expanded" ? Math.max(SIDEBAR_MIN, lastFull.current) : SIDEBAR_RAIL)
    : width;
  const rendered=available===null?effectiveWidth:forced?SIDEBAR_DEFAULT:Math.min(effectiveWidth,Math.max(SIDEBAR_RAIL_MIN,available-SIDEBAR_CONTENT_MIN));
  return { width:rendered, rail: !forced && rendered < SIDEBAR_MIN, forced, resize, commit, toggle };
}

/**
 * Drag handle sitting on the sidebar's right border. The move/up listeners live on
 * `window` because the strip is only 6px wide and slides out from under the cursor as
 * soon as the sidebar grows.
 */
function SidebarResizer({
  width,
  min,
  max,
  resetTo,
  onWidth,
  onDone,
  onDraggingChange,
}: {
  width: number;
  min: number;
  max: number;
  resetTo: number;
  onWidth: (next: number) => void;
  onDone: (next: number) => void;
  onDraggingChange?: (dragging: boolean) => void;
}) {
  const t = useT();
  const [dragging, setDragging] = useState(false);
  const origin = useRef({ x: 0, width: 0 });
  // The width the pointer last produced: releasing decides what to remember, and a
  // press without a move means "the width it already has".
  const latest = useRef(width);

  useEffect(() => {
    onDraggingChange?.(dragging);
  }, [dragging, onDraggingChange]);

  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => {
      const next = origin.current.width + e.clientX - origin.current.x;
      // Whatever the sidebar takes, the content card keeps room to work in.
      const room = Math.max(min, Math.min(max, window.innerWidth - SIDEBAR_CONTENT_MIN));
      latest.current = Math.min(room, Math.max(min, next));
      onWidth(latest.current);
    };
    const stop = () => {
      onDone(latest.current);
      setDragging(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    document.body.style.userSelect = "none";
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      document.body.style.userSelect = "";
    };
  }, [dragging, max, min, onDone, onWidth]);

  function resizeTo(requested: number) {
    const room = Math.max(min, Math.min(max, window.innerWidth - SIDEBAR_CONTENT_MIN));
    const next = Math.min(room, Math.max(min, requested));
    onWidth(next);
    onDone(next);
  }

  return (
    <div
      data-sidebar-resizer
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t("Resize sidebar")}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      title={t("Drag to resize, double-click to reset")}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        origin.current = { x: e.clientX, width };
        latest.current = width;
        setDragging(true);
      }}
      onKeyDown={(e) => {
        let next: number;
        if (e.key === "ArrowLeft") next = width - 8;
        else if (e.key === "ArrowRight") next = width + 8;
        else if (e.key === "Home") next = min;
        else if (e.key === "End") next = max;
        else if (e.key === "Enter") next = resetTo;
        else return;
        e.preventDefault();
        resizeTo(next);
      }}
      onDoubleClick={() => resizeTo(resetTo)}
      className="group absolute inset-y-0 right-0 z-20 w-2 cursor-col-resize touch-none focus-visible:bg-accent/25 focus-visible:outline-none"
    >
      {/* The invisible hit area stays on the sidebar side of the actual divider. */}
      <div
        aria-hidden
        className={`pointer-events-none absolute inset-y-0 right-0 w-px bg-accent/35 transition-opacity ${
          dragging ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
        }`}
      />
    </div>
  );
}

function tabMeta(
  key: string,
  workspace: WorkspaceInfo,
  projects: Project[],
  members: Member[],
  pages: PageSummary[],
  t: Translate,
  agents: { id: string; name: string }[] = [],
  skills: { id: string; name: string }[] = [],
) {
  const [pathname, query = ""] = key.split("?");
  const params = new URLSearchParams(query);
  const view = params.get("view") ?? "all";
  if (pathname === `/${workspace.id}`) {
    const assignee = params.get("assignee");
    if (view === "all" && assignee === "me") return { label: t("My Tasks"), icon: <User size={13} /> };
    if (view === "all" && assignee === "none")
      return { label: t("Unassigned"), icon: <UserRoundX size={13} /> };
    if (view === "all" && assignee) {
      const member = members.find((m) => m.id === assignee);
      if (member)
        return {
          label: member.displayName,
          // The generic person glyph stands for "me" (My Tasks); a named person's tab
          // shows their own face so two teammate tabs are told apart at a glance.
          icon: (
            <AssigneeAvatar displayName={member.displayName} avatar={member.avatar} size={16} />
          ),
        };
    }
    const projectId = params.get("project");
    if (view === "all" && projectId) {
      const project = projects.find((p) => p.id === projectId);
      if (project) return { label: project.name, icon: <ProjectIcon color={project.color} icon={project.icon} size={13} /> };
    }
    const status = STATUS_ORDER.find((s) => s === view);
    if (status)
      return { label: t(STATUS_META[status].label), icon: <StatusIcon status={status} size={13} /> };
    if (view === "active") return { label: t("Active"), icon: <Activity size={13} /> };
    if (view === "agent") return { label: t("Agent tasks"), icon: <Bot size={13} /> };
    if (view === "open") return { label: t("Open Tasks"), icon: <Hand size={13} /> };
    return { label: t("Tasks"), icon: <List size={13} /> };
  }
  const personPage = pathname.match(new RegExp(`^/${workspace.id}/people/([^/]+)$`));
  if (personPage) {
    const member = members.find((m) => m.id === personPage[1]);
    return member
      // design-final p14/02: a person's tab carries the person glyph, like Team's people glyph.
      ? { label: member.displayName, icon: <User size={13} /> }
      : { label: t("Person"), icon: <User size={13} /> };
  }
  const agentPage = pathname.match(new RegExp(`^/${workspace.id}/team/agents/([^/]+)$`));
  if (agentPage) {
    // design-final p23/02: a shared agent's tab carries the bot glyph and its name.
    return { label: agents.find((agent) => agent.id === agentPage[1])?.name ?? t("Agent"), icon: <Bot size={13} /> };
  }
  const skillPage = pathname.match(new RegExp(`^/${workspace.id}/team/skills/([^/]+)$`));
  if (skillPage) return { label: skills.find((skill) => skill.id === skillPage[1])?.name ?? t("Skill"), icon: <BookOpen size={13} /> };
  if (pathname === `/${workspace.id}/projects`) return { label: t("Projects"), icon: <Layers size={13} /> };
  const projectPage = pathname.match(new RegExp(`^/${workspace.id}/projects/([^/]+)(?:/issues)?$`));
  if (projectPage) {
    const project = projects.find((p) => p.id === projectPage[1]);
    if (project)
      return { label: project.name, icon: <ProjectIcon color={project.color} icon={project.icon} size={13} /> };
    return { label: t("Project"), icon: <ProjectIcon color={DEFAULT_PROJECT_COLOR} size={13} /> };
  }
  if (/\/settings(\/|$)/.test(pathname)) return { label: t("Settings"), icon: <Settings size={13} /> };
  if (pathname === `/${workspace.id}/team`) return { label: t("Team"), icon: <Users size={13} /> };
  if (pathname.endsWith("/agent")) return { label: t("My agent"), icon: <Bot size={13} /> };
  if (pathname.endsWith("/labels")) return { label: t("Labels"), icon: <Tag size={13} /> };
  if (pathname.endsWith("/trash")) return { label: t("Trash"), icon: <Trash2 size={13} /> };
  if (pathname.endsWith("/review")) return { label: t("Review"), icon: <ShieldCheck size={13} /> };
  if (pathname.endsWith("/help")) return { label: t("Help"), icon: <CircleHelp size={13} /> };
  if (pathname.endsWith("/search")) return { label: t("Search"), icon: <Search size={13} /> };
  if (pathname.startsWith(`/${workspace.id}/planning`))
    return { label: t("Planning"), icon: <CalendarRange size={13} /> };
  if (pathname.startsWith(`/${workspace.id}/insights`))
    return { label: t("Insights"), icon: <ChartNoAxesColumn size={13} /> };
  if (pathname.startsWith(`/${workspace.id}/daily-papers`))
    return { label: t("Daily Papers"), icon: <FileText size={13} /> };
  if (pathname.endsWith("/activity"))
    return { label: t("Activity"), icon: <Activity size={13} /> };
  if (pathname.endsWith("/notifications"))
    return { label: t("Inbox"), icon: <Inbox size={13} /> };
  const docPage = pathname.match(new RegExp(`^/${workspace.id}/docs/([^/]+)$`));
  if (docPage) {
    const page = pages.find((candidate) => candidate.id === docPage[1]);
    return page
      ? {
          label: !page.title || page.title === "Untitled" ? t("Untitled") : /^Untitled (\d+)$/.test(page.title) ? `${t("Untitled")} ${page.title.slice(9)}` : page.title,
          icon: <span>{page.icon ?? <FileText size={13} />}</span>,
        }
      : { label: t("Not found"), icon: <FileText size={13} /> };
  }
  if (pathname === `/${workspace.id}/docs`) return { label: t("Documents"), icon: <FileText size={13} /> };
  return { label: t("Tasks"), icon: <List size={13} /> };
}

const TAB_MIN_WIDTH = 112;
const TAB_ROOM_DEFAULT = 8;
// How long a tab takes to slide open or shut.
const TAB_SLIDE_MS = 160;

function TabBar({
  workspace,
  workspaces,
  onInvite,
  projects,
  members,
  pages,
  agents,
  skills,
  user,
  rail,
  sidebarWidth,
  sidebarDragging = false,
  onToggleRail,
  narrow = false,
}: {
  workspace: WorkspaceInfo;
  workspaces: WorkspaceInfo[];
  onInvite: () => void;
  projects: Project[];
  members: Member[];
  pages: PageSummary[];
  agents: { id: string; name: string }[];
  skills: { id: string; name: string }[];
  user: UserInfo;
  rail: boolean;
  sidebarWidth: number;
  sidebarDragging?: boolean;
  onToggleRail?: () => void;
  /** The sidebar is a drawer (p21/01): the segment folds like the rail and the button opens it. */
  narrow?: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { paletteOpen, setPaletteOpen, scope } = useUI();
  const modifier=usePrimaryModifier();
  const [recentTabs,setRecentTabs]=useStoredJson<string[]>(closedTabStorageKey(scope),[]);
  const [, setRecentWork] = useStoredJson<string[]>(recentWorkStorageKey(scope), []);
  const [fixedTabs,setFixedTabs]=useStoredJson<string[]>(`tacos.tabs.fixed.${scope}`,[]);
  const [tabs, setTabs] = useState<string[] | null>(null);
  const justClosed = useRef<string | null>(null);
  // Closing a tab returns to the page it was opened from, not to whichever tab happens to
  // sit next to it in the strip — a doc opened from an Overview goes back to that Overview.
  const cameFrom = useRef<string | null>(null);
  const lastKey = useRef<string | null>(null);
  // Set while a page is being opened as a new tab instead of replacing the current one.
  const openAsNew = useRef(false);
  // Closed tabs slide shut before the strip drops them, so the tabs behind close the gap smoothly.
  const [leaving, setLeaving] = useState<string[]>([]);
  // Tabs added after the strip first painted slide open; the ones restored on load do not.
  const [fresh, setFresh] = useState<string[]>([]);
  const stripRef = useRef<HTMLDivElement>(null);
  const [tabRoom, setTabRoom] = useState(TAB_ROOM_DEFAULT);
  // Where the app sits when nothing is open. It is deliberately not a tab: the strip
  // is empty, and this page offers the ways back in.
  const startKey = `/${workspace.id}/start`;

  const keyParams = new URLSearchParams(searchParams.toString());
  keyParams.sort();
  const qs = keyParams.toString();
  const current = `${pathname}${qs ? `?${qs}` : ""}`;
  const sameTab = (a: string, b: string) => tabIdentity(a) === tabIdentity(b);
  const activeLabel =
    current === startKey
      ? ""
      : tabMeta(current, workspace, projects, members, pages, t, agents, skills).label;

  useEffect(() => {
    document.title = activeLabel ? `${activeLabel} · TaCos` : "TaCos";
    return () => {
      document.title = "TaCos";
    };
  }, [activeLabel]);

  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(`${TABS_KEY}.${scope}`) ?? "[]");
      const keys: string[] = Array.isArray(saved) ? saved.filter((t) => typeof t === "string") : [];
      // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage and live data are read after hydration
      setTabs(keys.filter((key, i) => keys.findIndex((other) => sameTab(other, key)) === i));
    } catch {
      setTabs([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace.id]);

  useEffect(() => {
    if (lastKey.current !== current) {
      cameFrom.current = lastKey.current;
      lastKey.current = current;
    }
  }, [current]);

  useEffect(() => {
    if (tabs === null) return;
    // Closing the page you are on drops its tab before the router lands somewhere else;
    // during that gap the old URL must not be added straight back. Once the route has
    // actually moved on the guard is spent, so revisiting the page later opens it again.
    if (justClosed.current !== null && current !== justClosed.current) justClosed.current = null;
    if (current === justClosed.current) return;
    if (current === startKey) {
      openAsNew.current = false;
      return;
    }
    if (tabs.includes(current)) {
      openAsNew.current = false;
      return;
    }
    const next = placeInTabs(tabs, current, {
      from: cameFrom.current,
      fixed: fixedTabs,
      newTab: openAsNew.current,
    });
    openAsNew.current = false;
    const from = cameFrom.current;
    if (from && tabs.includes(from) && !next.includes(from)) {
      setRecentTabs(previous=>[from,...previous.filter(item=>item!==from)].slice(0,20));
    }
    const identities = new Set(tabs.map(tabIdentity));
    setFresh(next.filter((key) => !identities.has(tabIdentity(key))));
    setTabs(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, tabs]);

  // Cmd/Ctrl-click on any link in the workspace opens it in a new tab of this strip.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!(event.metaKey || event.ctrlKey)) {
        if (link && !paletteOpen) {
          if (link.hasAttribute("data-nav-new-tab")) {
            // A sidebar entry opens next to the page on screen; links inside a page still
            // replace the tab they were followed from, so reading does not pile up tabs.
            const url = new URL(link.href);
            if (url.origin === window.location.origin) {
              const params = new URLSearchParams(url.search);
              params.sort();
              const query = params.toString();
              openAsNew.current = `${url.pathname}${query ? `?${query}` : ""}` !== lastKey.current;
              return;
            }
          }
          // An ordinary link after the palette closed without a choice stays in this tab.
          openAsNew.current = false;
        }
        return;
      }
      if (!link || link.target === "_blank") return;
      const url = new URL(link.href);
      if (url.origin !== window.location.origin) return;
      if (!url.pathname.startsWith(`/${workspace.id}`)) return;
      event.preventDefault();
      event.stopPropagation();
      const params = new URLSearchParams(url.search);
      params.sort();
      const query = params.toString();
      const key = `${url.pathname}${query ? `?${query}` : ""}`;
      // A link to the page already on screen places no tab, so nothing would spend the flag.
      openAsNew.current = key !== lastKey.current;
      router.push(`${url.pathname}${url.search}${url.hash}`);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [router, workspace.id, paletteOpen]);

  // The + button opens a new tab through the palette; closing the palette without a
  // choice must not make the next ordinary link open a new tab.
  useEffect(() => {
    if (paletteOpen || !openAsNew.current) return;
    const timer = setTimeout(() => {
      openAsNew.current = false;
    }, 3000);
    return () => clearTimeout(timer);
  }, [paletteOpen]);

  // Tabs narrow to their minimum first; only what still does not fit moves behind +N.
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const measure = () => setTabRoom(Math.floor(strip.clientWidth / TAB_MIN_WIDTH));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (tabs === null) return;
    try {
      window.localStorage.setItem(`${TABS_KEY}.${scope}`, JSON.stringify(tabs));
    } catch {
      /* storage unavailable — tabs still work for this window */
    }
  }, [tabs, workspace.id]);

  // Projects and pages can vanish outside this window (another device, a purge). A
  // restored tab for one of them would only redirect or 404, so drop it on sight.
  useEffect(() => {
    if (tabs === null) return;
    const liveProjects = new Set(projects.map((project) => project.id));
    const livePages = new Set(pages.map((page) => page.id));
    const alive = (key: string) => {
      // The page on screen stays: adding it back here and dropping it there would loop forever.
      if (key === current) return true;
      const project = key.match(new RegExp(`^/${workspace.id}/projects/([^/?]+)`));
      if (project && !liveProjects.has(project[1])) return false;
      const page = key.match(new RegExp(`^/${workspace.id}/docs/([^/?]+)`));
      if (page && !livePages.has(page[1])) return false;
      return true;
    };
    if (tabs.every(alive)) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage and live data are read after hydration
    setTabs(tabs.filter(alive));
  }, [tabs, projects, pages, workspace.id, current]);

  const visible = tabs ?? [];
  const { shown: shownTabs, hidden: hiddenTabs } = fitTabs(visible, current, tabRoom);

  function closeTab(key: string) {
    if (fixedTabs.includes(key) || leaving.includes(key)) return;
    setRecentTabs(previous=>[key,...previous.filter(item=>item!==key)].slice(0,20));
    if (recentWorkTarget(workspace.id, key)) {
      setRecentWork((previous) => recentWorkHrefs(workspace.id, [key, ...(Array.isArray(previous) ? previous : [])]));
    }
    const index = visible.indexOf(key);
    // Closing only removes the tab: the page it once replaced stays in Recently closed and
    // does not come back in its slot. The tabs behind it move up to fill the gap.
    const rest = visible.filter((item) => item !== key && !leaving.includes(item));
    setLeaving((previous) => [...previous, key]);
    setTimeout(() => {
      setTabs((previous) => previous?.filter((item) => item !== key) ?? previous);
      setLeaving((previous) => previous.filter((item) => item !== key));
    }, TAB_SLIDE_MS);
    if (key !== current) return;
    justClosed.current = key;
    // The tab this one was opened from is the way back; otherwise the tab that moves into
    // this slot. Closing the last tab leaves nothing to show, so the workspace falls back
    // to the start page instead of All Tasks.
    const back =
      cameFrom.current && cameFrom.current !== key && rest.includes(cameFrom.current)
        ? cameFrom.current
        : rest[Math.max(0, Math.min(index, rest.length - 1))];
    router.push(back ? tabHref(back) : startKey);
  }

  function closeMany(key:string,right:boolean) {
    const keep=visible.filter((item,index)=>fixedTabs.includes(item)||(right?index<=visible.indexOf(key):item===key));
    setTabs(keep);setRecentTabs(previous=>[...visible.filter(item=>!keep.includes(item)),...previous].slice(0,20));
    if(!keep.includes(current))router.push(key);
  }

  // A deleted doc must not leave a dead route in the strip: drop its tab (and any
  // subpage tabs that went with it) and activate the neighbour, like closing a tab.
  useEffect(() => {
    const onDocsDeleted = (event: Event) => {
      const pageIds = (event as CustomEvent<{ pageIds?: string[] }>).detail?.pageIds;
      if (!pageIds?.length || tabs === null) return;
      const dead = new Set(pageIds);
      const pattern = new RegExp(`^/${workspace.id}/docs/([^/?]+)`);
      const isDead = (key: string) => {
        const match = key.match(pattern);
        return Boolean(match && dead.has(match[1]));
      };
      const index = tabs.findIndex(isDead);
      if (index < 0) return;
      const rest = tabs.filter((key) => !isDead(key));
      justClosed.current = tabs[index];
      setTabs(rest);
      if (isDead(current)) router.push(rest[Math.max(0, Math.min(index, rest.length - 1))] ?? startKey);
    };
    window.addEventListener(DOCS_DELETED_EVENT, onDocsDeleted);
    return () => window.removeEventListener(DOCS_DELETED_EVENT, onDocsDeleted);
  }, [tabs, workspace.id, startKey, router, current]);

  // Desktop client tab ergonomics: Cmd+T/W/Shift+T, Cmd+Shift+[/], Cmd+1..9.
  useEffect(() => {
    const cycleTab = (delta: -1 | 1) => {
      if (visible.length < 2) return false;
      const idx = visible.findIndex((item) => sameTab(item, current));
      const base = idx < 0 ? 0 : idx;
      const target = visible[(base + delta + visible.length) % visible.length];
      if (!target) return false;
      router.push(tabHref(target));
      return true;
    };
    const reopenLast = () => {
      const last = recentTabs[0];
      if (!last) return false;
      setRecentTabs((previous) => previous.slice(1));
      openAsNew.current = true;
      router.push(tabHref(last));
      return true;
    };
    const onDesktopAction = (event: Event) => {
      const action = (event as CustomEvent<{ action?: string }>).detail?.action;
      if (action === "new-tab") {
        event.preventDefault();
        openAsNew.current = true;
        setPaletteOpen(true);
      } else if (action === "reopen-tab") {
        if (reopenLast()) event.preventDefault();
      } else if (action === "close-tab") {
        const activeTab = visible.find((item) => sameTab(item, current));
        if (activeTab) {
          event.preventDefault();
          closeTab(activeTab);
        }
      } else if (action === "prev-tab") {
        if (cycleTab(-1)) event.preventDefault();
      } else if (action === "next-tab") {
        if (cycleTab(1)) event.preventDefault();
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (document.querySelector('[role="dialog"]')) return;
      // Cmd/Ctrl+1..9 jumps directly to open tabs (9 = last tab, standard macOS convention).
      if (!event.shiftKey && event.key >= "1" && event.key <= "9") {
        if (visible.length === 0) return;
        const num = Number(event.key);
        const target = num === 9 ? visible[visible.length - 1] : visible[num - 1];
        if (!target) return;
        event.preventDefault();
        router.push(tabHref(target));
        return;
      }
      if (event.shiftKey && (event.key === "[" || event.key === "{" || event.key === "]" || event.key === "}")) {
        const el = event.target as HTMLElement | null;
        if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
        const delta: -1 | 1 = event.key === "[" || event.key === "{" ? -1 : 1;
        if (cycleTab(delta)) event.preventDefault();
      }
    };
    window.addEventListener("tacos:desktop-action", onDesktopAction);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("tacos:desktop-action", onDesktopAction);
      window.removeEventListener("keydown", onKey);
    };
  });

  return (
    <header className="app-windowbar flex h-12 shrink-0 items-center bg-surface pr-2.5">
      {/* The title bar's left segment is as wide as the sidebar: workspace switcher, then the
          sidebar toggle at its right end, so the tabs line up with the content column. */}
      {/* Folded to the rail, the segment keeps only the window buttons and the tabs start at
          100 px (p25/04); the expand button stays in place but only shows on hover. */}
      <div
        // Annotations 2026-12-05 (p21): with the sidebar hidden in a narrow window, the workspace
        // name stays where it sits above Search, with the toggle that brings the sidebar back.
        // Folded to the 56px rail, reserve 120px so the expand button sits cleanly past macOS traffic lights (14..74px).
        style={{ width: narrow ? undefined : rail ? Math.max(sidebarWidth, 120) : sidebarWidth }}
        data-rail={rail ? "true" : undefined}
        className={`group/winleft app-windowbar-left relative z-10 flex shrink-0 items-center gap-1 overflow-hidden self-stretch pl-3 pr-2 ${narrow ? "max-w-[320px]" : ""} ${!sidebarDragging ? "transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none" : ""}`}
      >
        {!rail && (
          <div className="flex min-w-0 flex-1 items-center overflow-hidden">
            <WorkspaceSwitcher workspace={workspace} workspaces={workspaces} onInvite={onInvite} />
          </div>
        )}
        {onToggleRail && <button
          type="button"
          onClick={onToggleRail}
          title={narrow ? t("Show sidebar") : rail ? t("Expand sidebar") : t("Collapse to icons")}
          aria-label={narrow ? t("Show sidebar") : rail ? t("Expand sidebar") : t("Collapse to icons")}
          aria-expanded={!rail && !narrow}
          data-sidebar-toggle
          className={`${ICON_BTN} shrink-0 ${rail ? "absolute right-1 top-1/2 -translate-y-1/2 opacity-70 transition-opacity hover:opacity-100 focus-visible:opacity-100" : ""}`}
        >
          {rail || narrow ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </button>}
      </div>

      <div ref={stripRef} className="app-tabstrip flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden py-1">
        {shownTabs.map((key) => {
          const { label, icon } = tabMeta(key, workspace, projects, members, pages, t, agents, skills);
          const isActive = sameTab(key, current);
          const shortLabel = [...label].length <= 4;
          const sizing = isActive
            ? (shortLabel ? "shrink-0 max-w-[184px]" : "min-w-[116px] max-w-[184px]")
            : (shortLabel ? "shrink-0 max-w-[168px]" : "min-w-[84px] max-w-[168px]");
          return (
            <ContextMenu.Root key={tabIdentity(key)}><ContextMenu.Trigger asChild><div
              style={leaving.includes(key) ? { minWidth: 0, maxWidth: 0, paddingLeft: 0, paddingRight: 0, opacity: 0, overflow: "hidden", pointerEvents: "none" } : undefined}
              onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }}
              onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); closeTab(key); } }}
              className={`app-tab group flex h-[30px] ${sizing} items-center gap-1.5 rounded-lg border px-2.5 text-small transition-[min-width,max-width,padding,opacity,background-color,color,border-color] duration-160 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${fresh.includes(key) ? "app-tab-enter" : ""} ${
                isActive
                  ? "border-border-soft bg-bg text-text shadow-[0_1px_2px_rgba(13,13,13,0.04)]"
                  : "border-transparent text-muted hover:bg-elevated"
              }`}
            >
              <button
                type="button"
                onClick={() => router.push(tabHref(key))}
                className="flex min-w-0 flex-1 items-center gap-1.5 rounded outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:text-text"
                title={label}
              >
                <span className="flex shrink-0 items-center">{icon}</span>
                <span className="truncate">{fixedTabs.includes(key)?"• ":""}{label}</span>
              </button>
              <button disabled={fixedTabs.includes(key)}
                type="button"
                onClick={() => closeTab(key)}
                aria-label={t("Close {label}", { label })}
                className={`shrink-0 rounded p-0.5 text-faint transition-[opacity,background-color,color,scale] duration-120 ease-out hover:bg-elevated hover:text-text active:scale-[0.9] ${
                  isActive ? "text-muted" : "w-0 opacity-0 group-hover:w-auto group-hover:opacity-70 focus-visible:w-auto focus-visible:opacity-100"
                }`}
              >
                <X size={12} />
              </button>
            </div></ContextMenu.Trigger><ContextMenu.Portal><ContextMenu.Content className="tacos-popover z-[90] min-w-[168px] origin-[var(--radix-context-menu-content-transform-origin)] rounded-xl bg-overlay p-1.5 text-body shadow-[var(--shadow-popover)]">
              <ContextMenu.Item onSelect={()=>setFixedTabs(previous=>previous.includes(key)?previous.filter(item=>item!==key):[...previous,key])} className="flex min-h-8 cursor-default items-center rounded-[6px] px-2 py-1 text-body text-text outline-none transition-colors duration-75 data-[highlighted]:bg-active">{t(fixedTabs.includes(key)?"Unpin tab":"Pin tab")}</ContextMenu.Item>
              <ContextMenu.Item disabled={fixedTabs.includes(key)} onSelect={()=>closeTab(key)} className="flex min-h-8 cursor-default items-center rounded-[6px] px-2 py-1 text-body text-text outline-none transition-colors duration-75 data-[highlighted]:bg-active data-[disabled]:text-faint">{t("Close tab")}</ContextMenu.Item>
              <ContextMenu.Separator className="-mx-1.5 my-1.5 h-px bg-border-soft" />
              <ContextMenu.Item onSelect={()=>closeMany(key,false)} className="flex min-h-8 cursor-default items-center rounded-[6px] px-2 py-1 text-body text-text outline-none transition-colors duration-75 data-[highlighted]:bg-active">{t("Close other tabs")}</ContextMenu.Item>
              <ContextMenu.Item onSelect={()=>closeMany(key,true)} className="flex min-h-8 cursor-default items-center rounded-[6px] px-2 py-1 text-body text-text outline-none transition-colors duration-75 data-[highlighted]:bg-active">{t("Close tabs to the right")}</ContextMenu.Item>
            </ContextMenu.Content></ContextMenu.Portal></ContextMenu.Root>
          );
        })}
      </div>

      <Menu align="right" width={300} ariaLabel={t("Open tabs")} trigger={<span className="tabular-nums">{hiddenTabs.length>0?`+${hiddenTabs.length}`:<History size={16} />}</span>} triggerClassName={`${ICON_BTN} text-small`}>{close=><>{visible.length===0&&recentTabs.length===0&&<div className="px-2 py-1.5 text-small text-faint">{t("No closed tabs yet")}</div>}{visible.map(key=><MenuItem key={key} onSelect={()=>{close();router.push(tabHref(key));}}>{tabMeta(key,workspace,projects,members,pages,t,agents,skills).label}</MenuItem>)}{recentTabs.length>0&&<>{visible.length>0&&<MenuSeparator />}<div className="px-2 pb-1 pt-1.5 text-meta font-medium text-faint">{t("Recently closed")}</div></>}{recentTabs.map(key=><MenuItem key={key} onSelect={()=>{close();setRecentTabs(previous=>previous.filter(item=>item!==key));openAsNew.current=true;router.push(key);}}>{tabMeta(key,workspace,projects,members,pages,t,agents,skills).label}</MenuItem>)}</>}</Menu>

      <DesktopAppUpdateButton />

      <button
        type="button"
        onClick={() => {
          openAsNew.current = true;
          setPaletteOpen(true);
        }}
        title={t("Open something ({key}K)",{key:modifier})}
        aria-label={t("Open something")}
        className={`${ICON_BTN} group relative`}
      >
        <Plus size={16} />
        <kbd
          aria-hidden="true"
          className="pointer-events-none absolute right-full mr-1.5 whitespace-nowrap rounded border border-border bg-surface px-1 py-0.5 font-mono text-caption text-faint opacity-0 shadow-sm transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
        >
          <span className="tacos-kbd-mac">⌘K</span>
          <span className="tacos-kbd-other">Ctrl+K</span>
        </kbd>
      </button>

      <div className="ml-1 flex shrink-0 items-center gap-1">
        <UserMenu
          user={user}
          helpUrl={`/${workspace.id}/help`}
          adminUrl={
            user.siteRole === "admin"
              ? "/admin"
              : workspace.role === "admin"
                ? `/admin/${workspace.id}`
                : null
          }
        />
      </div>
    </header>
  );
}

export function WorkspaceShell({
  workspace,
  user,
  workspaces,
  projects,
  members,
  pages,
  joinInvite,
  agentAllowed,
  reviewTasks,
  agentState,
  sidebar,
  children,
}: {
  workspace: WorkspaceInfo;
  user: UserInfo;
  workspaces: WorkspaceInfo[];
  projects: Project[];
  favorites: Project[];
  favoritePages: PageRef[];
  members: Member[];
  pages: PageSummary[];
  joinInvite: JoinInvite | null;
  agentAllowed: boolean;
  openTasks: number;
  reviewTasks: number;
  agentState: { running: number; needsYou: number };
  sidebar: SidebarData;
  children: ReactNode;
}) {
  const t = useT();
  const router = useRouter();
  const pathname = usePathname();
  const localRunningChats = useRunningTurnCount(workspace.id);
  const effectiveAgentState =
    localRunningChats > 0
      ? { ...agentState, running: agentState.running + localRunningChats }
      : agentState;
  // G then I opens the Inbox from anywhere, like Linear.
  useEffect(() => {
    let waiting = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)
      ) {
        waiting = false;
        return;
      }
      if (waiting && (event.key === "i" || event.key === "I")) {
        waiting = false;
        if (timer) clearTimeout(timer);
        event.preventDefault();
        router.push(`/${workspace.id}/notifications`);
        return;
      }
      waiting = event.key === "g" || event.key === "G";
      if (timer) clearTimeout(timer);
      if (waiting) timer = setTimeout(() => { waiting = false; }, 1200);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (timer) clearTimeout(timer);
    };
  }, [router, workspace.id]);
  // One width, two looks, like ChatGPT: under SIDEBAR_MIN the column is the icon rail.
  // On the My Agent page at mid-widths (< 1280px), fold cleanly to the 56px icon rail so
  // the docked 256px conversation list and spacious chat column stay side by side.
  const onAgentRoute = pathname === `/${workspace.id}/agent`;
  const {
    width: sidebarWidth,
    rail,
    forced: railForced,
    resize: resizeSidebar,
    commit: commitSidebar,
    toggle: toggleRail,
  } = useSidebarWidth(onAgentRoute);
  const { count: unread, reviews: liveReviews, online } = useUnreadNotifications(workspace.id);
  const activeReviewTasks = liveReviews ?? reviewTasks;
  // p21/02: below 860 px the sidebar opens over the page and closes on navigation or the scrim.
  const [drawer, setDrawer] = useState(false);
  const [drawerPath, setDrawerPath] = useState(pathname);
  if (drawerPath !== pathname) { setDrawerPath(pathname); if (drawer) setDrawer(false); }
  const drawerOpen = railForced && drawer;
  const [sidebarDragging, setSidebarDragging] = useState(false);

  // Desktop Cmd+\ (or View -> Toggle Sidebar) collapses/expands the sidebar cleanly.
  useEffect(() => {
    const toggle = () => {
      if (railForced) setDrawer((open) => !open);
      else toggleRail();
    };
    const onDesktopAction = (event: Event) => {
      if ((event as CustomEvent<{ action?: string }>).detail?.action === "toggle-sidebar") {
        event.preventDefault();
        toggle();
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key !== "\\") return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener("tacos:desktop-action", onDesktopAction);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("tacos:desktop-action", onDesktopAction);
      window.removeEventListener("keydown", onKey);
    };
  }, [railForced, toggleRail]);
  const [hiddenSections, setHiddenSections] = useState<string[]>(DEFAULT_HIDDEN);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [savedSidebarOrder, setSidebarOrder] = useStoredJson(
    `tacos.sidebar.order.${user.id}.${workspace.id}`, DEFAULT_SIDEBAR_ORDER
  );
  const sectionOrder = normalizeSidebarOrder(savedSidebarOrder);
  function dropSidebarGroup(source: SidebarGroup, target: SidebarDrop) {
    if (source === target.group) return;
    setSidebarOrder((stored) => {
      const next = normalizeSidebarOrder(stored).filter((key) => key !== source);
      const index = next.indexOf(target.group);
      next.splice(index + (target.after ? 1 : 0), 0, source);
      return next;
    });
  }
  function moveSidebarGroup(group: SidebarGroup, direction: -1 | 1) {
    setSidebarOrder((stored) => {
      const next = normalizeSidebarOrder(stored);
      const index = next.indexOf(group);
      const target = index + direction;
      if (target < 0 || target >= next.length) return next;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(HIDDEN_KEY);
      const saved = raw ? JSON.parse(raw) : null;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is read after hydration
      if (Array.isArray(saved)) setHiddenSections(saved.filter((key) => HIDEABLE.includes(key)));
    } catch {
      /* storage unavailable — keep the defaults */
    }
  }, []);

  function toggleSection(key: string) {
    setHiddenSections((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
      try {
        window.localStorage.setItem(HIDDEN_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable — the choice still applies to this page view */
      }
      return next;
    });
  }

  return (
    <div data-workspace-shell className="flex h-dvh min-h-0 flex-col overflow-clip">
      <DesktopOpenFiles workspaceId={workspace.id} />
      <div className="contents max-[600px]:hidden">
      <Suspense fallback={<div className="h-12 shrink-0 bg-surface" />}>
        <TabBar
          workspace={workspace}
          workspaces={workspaces}
          onInvite={() => setInviteOpen(true)}
          projects={projects}
          members={members}
          pages={pages}
          agents={sidebar.agents}
          skills={sidebar.skills}
          user={user}
          rail={rail}
          sidebarWidth={sidebarWidth}
          sidebarDragging={sidebarDragging}
          onToggleRail={railForced ? () => setDrawer(true) : toggleRail}
          narrow={railForced}
        />
      </Suspense>
      </div>

      <div className="flex min-h-0 flex-1 bg-surface">
        {/*
          One column, one handle: the same drag runs from the full sidebar down to the
          icon rail, so the <aside> and its resizer stay mounted while the contents swap
          between the two looks. Unmounting them would drop the pointer mid-drag.
        */}
        {drawerOpen && <div aria-hidden onClick={() => setDrawer(false)} className="tacos-scrim-enter fixed inset-0 z-[64] bg-[var(--color-scrim)]" />}
        <aside
          data-sidebar-density={rail ? "rail" : sidebarWidth < 108 ? "narrow" : "normal"}
          data-sidebar-drawer={drawerOpen ? "open" : railForced ? "closed" : undefined}
          onKeyDown={drawerOpen ? (event) => { if (event.key === "Escape") setDrawer(false); } : undefined}
          style={{
            width: sidebarWidth,
            "--sidebar-label-opacity": Math.max(0, Math.min(1, (sidebarWidth - SIDEBAR_MIN) / (SIDEBAR_FADE_START - SIDEBAR_MIN))),
          } as CSSProperties}
          className={`flex shrink-0 flex-col bg-surface max-[600px]:hidden ${!sidebarDragging && !drawerOpen ? "transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none" : ""} ${drawerOpen ? "tacos-drawer-enter fixed inset-y-0 left-0 z-[65] shadow-[var(--shadow-dialog)]" : railForced ? "hidden" : "relative"}`}
        >
          {drawerOpen && (
            <div className="app-windowbar flex h-12 shrink-0 items-center">
              <div className="app-windowbar-left flex min-w-0 flex-1 items-center self-stretch pl-4 pr-2.5">
                <WorkspaceSwitcher workspace={workspace} workspaces={workspaces} onInvite={() => setInviteOpen(true)} />
              </div>
            </div>
          )}
          {rail ? (
            <SidebarRail
              workspace={workspace}
              workspaces={workspaces}
              sidebar={{ ...sidebar, online: online ?? sidebar.online }}
              unread={unread}
              reviewTasks={activeReviewTasks}
              agentState={effectiveAgentState}
              hidden={hiddenSections}
              agentAllowed={agentAllowed}
              onCustomize={() => setCustomizeOpen(true)}
            />
          ) : (
            <>
              <Suspense fallback={<nav className="flex-1 px-2 py-3" />}>
                <SidebarNav
                  workspace={workspace}
                  sidebar={{ ...sidebar, online: online ?? sidebar.online }}
                  unread={unread}
                  reviewTasks={reviewTasks}
                  agentState={effectiveAgentState}
                  hidden={hiddenSections}
                  agentAllowed={agentAllowed}
                  sectionOrder={sectionOrder}
                  onReorder={dropSidebarGroup}
                  onCustomize={() => setCustomizeOpen(true)}
                />
              </Suspense>

              <SidebarFooter workspaceId={workspace.id} viewerId={user.id} online={online ?? sidebar.online}
                trashActive={pathname.endsWith("/trash")} settingsActive={pathname.startsWith(`/${workspace.id}/settings`)} />
            </>
          )}

          {/* The handle spans both looks and resets to whichever one is on screen. */}
          {!railForced && <SidebarResizer
            width={sidebarWidth}
            min={SIDEBAR_RAIL_MIN}
            max={SIDEBAR_MAX}
            resetTo={rail ? SIDEBAR_RAIL : SIDEBAR_DEFAULT}
            onWidth={resizeSidebar}
            onDone={commitSidebar}
            onDraggingChange={setSidebarDragging}
          />}
        </aside>

        <main id="main-content" tabIndex={-1} data-workspace-content className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-clip focus:outline-none ${onAgentRoute ? "bg-surface pb-2 pr-2 max-[600px]:p-0" : "rounded-xl"}`}>
          <ConnectionBanner />
          <DetailLayout detail={<><IssuePanelHost workspaceId={workspace.id} currentUserId={user.id} /><DocPanelHost workspaceId={workspace.id} /></>}>
            {children}
          </DetailLayout>
        </main>
      </div>

      <Suspense fallback={null}>
        <PhoneNav
          workspaceId={workspace.id}
          switcher={<WorkspaceSwitcher workspace={workspace} workspaces={workspaces} />}
          workspaceName={workspace.name}
          projects={projects}
          account={<UserMenu user={user} adminUrl={user.siteRole === "admin" ? "/admin" : workspace.role === "admin" ? `/admin/${workspace.id}` : null} />}
          accountName={user.displayName}
          accountHandle={user.username}
          unread={(unread ?? 0) + activeReviewTasks}
          agentAllowed={agentAllowed}
          hidden={hiddenSections}
        />
      </Suspense>

      <LiveRefresh workspaceId={workspace.id} />
      {customizeOpen && <CustomizeSidebarDialog teamShown={!hiddenSections.includes("team")} sectionOrder={sectionOrder}
        counts={{
          projects: t("{count} projects", { count: sidebar.projects.total }),
          documents: t("{count} pinned", { count: sidebar.docs.rows.filter((row) => row.pinned).length }),
          plugins: t("{count} installed", { count: pluginRows(workspace.id, sidebar.plugins).length }),
        }}
        onDrop={dropSidebarGroup} onMove={moveSidebarGroup}
        onReset={() => { setSidebarOrder(DEFAULT_SIDEBAR_ORDER); if (hiddenSections.includes("team")) toggleSection("team"); }}
        onToggleTeam={() => toggleSection("team")} onClose={() => setCustomizeOpen(false)} />}
      {inviteOpen && (
        <InviteDialog
          workspaceId={workspace.id}
          isAdmin={workspace.role === "admin"}
          invite={joinInvite}
          from={t("Invite teammates")}
          onClose={() => setInviteOpen(false)}
        />
      )}
    </div>
  );
}
