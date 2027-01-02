"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { listPinsAction, setTaskFavoriteAction } from "@/app/entity-actions";
import { ENTITY_RENAMED, PERSONAL_STATE_CHANGED, type PersonalPin, type TaskFavorite } from "@/lib/ui/entity-actions";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { exportLocalDrafts, useStoredJson } from "@/lib/use-stored-json";
import { recentWorkHrefs, recentWorkStorageKey } from "@/lib/ui/recent-work";
import { installClipboardShim } from "@/lib/ui/clipboard";
import { ConfirmDialog, type ConfirmOptions } from "@/components/ui/confirmation";
import { X } from "lucide-react";
import { useT } from "@/components/i18n-context";
import type { Priority, Status } from "@/lib/constants";

// Fired on `window` after notifications are read so the sidebar badge and the bell
// refresh without waiting for their next poll.
export const NOTIFICATIONS_READ = "tacos:notifications-read";

// Fired on `window` when a task lands in the Trash. A project Overview keeps the tasks
// it has already rendered, so it has to hear about the deletion directly: its page
// props arrive only after the server re-render finishes.
export const ISSUE_DELETED = "tacos:issue-deleted";

export type DeletedIssue = { id: string; identifier: string; title: string };

export type FocusRef = {
  id: string;
  identifier: string;
  ref: string;
  title: string;
  status: string;
} | null;

export type IssueLayout = "list" | "board" | "table" | "calendar";

// Multi-select state shared by the list, board and table so one bulk bar drives all three.
export type TaskSelection = {
  mode: boolean;
  selected: Set<string>;
  toggle: (id: string) => void;
};

export type CreatedProject = {
  id: string;
  name: string;
  key: string;
  color: string;
};

// The composer can be opened from a passage in a document; `onCreated` lets that page
// put the new task's reference where the passage was.
export type ComposerSeed = {
  projectId?: string;
  preferDocked?: boolean;
  dueDate?: string;
  title?: string;
  description?: string;
  onCreated?: (issue: {
    id: string;
    identifier: string;
    title: string;
    priority: Priority;
    status: Status;
  }) => void;
};

const LAYOUT_KEY = "tacos.issues.layout";
const EMPTY_TASK_FAVORITES: TaskFavorite[] = [];

export type ToastAction = { label: string; run: () => void | Promise<void> };
export type ToastOptions = { icon?: ReactNode; tag?: string };
export const TOAST_DISMISS = "tacos:toast-dismiss";
type UIState = {
  scope: string;
  entityShareOrigin?: string;
  pins: PersonalPin[];
  taskFavorites: TaskFavorite[];
  setTaskFavorite: (id: string, favorite: boolean) => Promise<void>;
  density:"compact"|"comfortable";
  setDensity:(density:"compact"|"comfortable")=>void;
  refreshPins: () => void;
  confirm: (message: string, options?: ConfirmOptions) => Promise<boolean>;
  openIssueId: string | null;
  openIssue: (id: string, commentId?: string, options?: { preferDocked?: boolean }) => void;
  closeIssue: () => void;
  // A document opened beside the page you were reading, the way a task opens in the
  // same right-hand pane. Only one of the two panes is up at a time.
  openPageId: string | null;
  openPage: (id: string,commentId?:string) => void;
  closePage: () => void;
  // The detail panel floats over the list; expanded hides the list so the issue takes
  // the whole workspace.
  panelExpanded: boolean;
  setPanelExpanded: (expanded: boolean) => void;
  composerOpen: boolean;
  // Set when the composer is opened from a status header: the draft starts in that status.
  composerStatus: Status | null;
  // Set when the composer is opened from a passage in a document.
  composerSeed: ComposerSeed | null;
  setComposerOpen: (open: boolean, status?: Status | null, seed?: ComposerSeed | null) => void;
  projectComposerOpen: boolean;
  // The Agent tab reuses the dialog to create a project without leaving the conversation;
  // when `onCreated` is set the new project is handed back instead of opened.
  setProjectComposerOpen: (open: boolean, onCreated?: ((project: CreatedProject) => void) | null) => void;
  projectComposerOnCreated: ((project: CreatedProject) => void) | null;
  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;
  focused: FocusRef;
  setFocused: (focused: FocusRef) => void;
  layout: IssueLayout;
  phoneTaskToolsOpen: boolean;
  setPhoneTaskToolsOpen: (open: boolean) => void;
  setLayout: (layout: IssueLayout) => void;
  rememberLayoutDefault: (layout: IssueLayout) => void;
  // True when this workspace has an enabled AI provider; drives the sparkle buttons.
  aiReady: boolean;
  // Short-lived confirmations ("Task deleted") that replace dialogs for actions whose
  // outcome is otherwise invisible once the surrounding UI has already moved on.
  toast: (message: string, action?: ToastAction, options?: ToastOptions) => void;
};

type UIActions = Pick<UIState,"scope"|"entityShareOrigin"|"confirm"|"toast"|"openIssue"|"closeIssue"|"openPage"|"closePage"|"setFocused"|"setComposerOpen">;
const ActionsContext=createContext<UIActions|null>(null);
const PinsContext=createContext<{pins:PersonalPin[];keys:Set<string>} | null>(null);
export function useUIActions(){const value=useContext(ActionsContext);if(!value)throw new Error("UIProvider missing");return value;}
export function usePins(){const value=useContext(PinsContext);if(!value)throw new Error("UIProvider missing");return value;}
const UIContext = createContext<UIState | null>(null);

export function useUI(): UIState {
  const ctx = useContext(UIContext);
  if (!ctx) throw new Error("useUI must be used inside UIProvider");
  return ctx;
}

export function isTyping(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null;
  if (!target) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

export function UIProvider({
  children,
  userId, workspaceId, entityShareOrigin,
  aiReady = false,
  initialTaskFavorites = EMPTY_TASK_FAVORITES,
}: {
  children: ReactNode;
  userId: string; workspaceId: string;
  entityShareOrigin?: string;
  aiReady?: boolean;
  initialTaskFavorites?: TaskFavorite[];
}) {
  const t = useT();
  const pathname = usePathname();
  const router = useRouter();
  const params = useSearchParams();
  const scope = `${userId}.${workspaceId}`;
  const [, setRecentWork] = useStoredJson<string[]>(recentWorkStorageKey(scope), []);
  const rememberWork = useCallback((href: string) => {
    setRecentWork((previous) => recentWorkHrefs(workspaceId, [href, ...(Array.isArray(previous) ? previous : [])]));
  }, [setRecentWork, workspaceId]);
  const [density,setDensity]=useStoredJson<"compact"|"comfortable">(`tacos.density.${scope}`,"comfortable");
  useEffect(()=>{document.documentElement.dataset.density=density;return()=>{delete document.documentElement.dataset.density;};},[density]);
  const [taskFavorites, setTaskFavorites] = useState(initialTaskFavorites);
  const seenTaskFavorites = useRef(initialTaskFavorites);
  useEffect(() => {
    if (seenTaskFavorites.current === initialTaskFavorites) return;
    seenTaskFavorites.current = initialTaskFavorites;
    setTaskFavorites(initialTaskFavorites);
  }, [initialTaskFavorites]);
  const setTaskFavorite = useCallback(async (id: string, favorite: boolean) => {
    const result = await setTaskFavoriteAction(workspaceId, id, favorite);
    if (!result.ok) throw new Error(result.error);
    const saved = result.data;
    setTaskFavorites((items) => saved ? [saved, ...items.filter((item) => item.id !== id)] : items.filter((item) => item.id !== id));
  }, [workspaceId]);
  useEffect(() => {
    const remove = (event: Event) => {
      const { id } = (event as CustomEvent<DeletedIssue>).detail;
      setTaskFavorites((items) => items.filter((item) => item.id !== id));
    };
    const rename = (event: Event) => {
      const { kind, id, title } = (event as CustomEvent<{ kind: string; id: string; title: string }>).detail;
      if (kind === "task") setTaskFavorites((items) => items.map((item) => item.id === id ? { ...item, title } : item));
    };
    window.addEventListener(ISSUE_DELETED, remove);
    window.addEventListener(ENTITY_RENAMED, rename);
    return () => {
      window.removeEventListener(ISSUE_DELETED, remove);
      window.removeEventListener(ENTITY_RENAMED, rename);
    };
  }, []);
  const [pins, setPins] = useState<PersonalPin[]>([]);
  const refreshPins = useCallback(() => { void listPinsAction(workspaceId).then((result) => { if (result.ok) setPins(result.data); }); }, [workspaceId]);
  useEffect(() => { refreshPins(); window.addEventListener(PERSONAL_STATE_CHANGED, refreshPins); return () => window.removeEventListener(PERSONAL_STATE_CHANGED, refreshPins); }, [refreshPins]);
  const [confirmation, setConfirmation] = useState<{message: string; options?: ConfirmOptions; resolve: (ok: boolean) => void} | null>(null);
  const confirm = useCallback((message: string, options?: ConfirmOptions) => new Promise<boolean>((resolve) => setConfirmation({message, options, resolve})), []);
  const [openIssueId, setOpenIssueId] = useState<string | null>(null);
  const [openPageId, setOpenPageId] = useState<string | null>(null);
  const [savedPanelExpanded, setPanelExpandedState] = useStoredJson(`tacos.panel.expanded.${scope}`, false);
  const [dockedPanel, setDockedPanel] = useState<{ kind: "issue" | "doc"; id: string } | null>(null);
  const forceDocked = dockedPanel && (dockedPanel.kind === "issue" ? openIssueId : openPageId) === dockedPanel.id;
  const panelExpanded = savedPanelExpanded && !forceDocked;
  const openIssue: UIState["openIssue"] = useCallback((id, commentId, options) => {
    const url = new URL(window.location.href); url.searchParams.set("issue", id);url.searchParams.delete("doc");if(commentId)url.searchParams.set("comment",commentId);else url.searchParams.delete("comment");
    window.history.pushState(null, "", url);
    setOpenIssueId(id);
    setOpenPageId(null);
    setDockedPanel(options?.preferDocked ? { kind: "issue", id } : null);
  }, []);
  const closeIssue = useCallback(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has("issue")) rememberWork(url.pathname + url.search);
    url.searchParams.delete("issue");url.searchParams.delete("comment");
    window.history.pushState(null, "", url);
    setOpenIssueId(null);
    setDockedPanel(null);
  }, [rememberWork]);
  const openPage = useCallback((id: string,commentId?:string) => {
    const url=new URL(window.location.href);url.searchParams.set("doc",id);url.searchParams.delete("issue");if(commentId)url.searchParams.set("comment",commentId);else url.searchParams.delete("comment");window.history.pushState(null,"",url);
    setOpenPageId(id);
    setOpenIssueId(null);
    // Project documents should leave the project visible, even after another pane was expanded.
    setDockedPanel(/^\/[^/]+\/projects\/[^/]+(?:\/|$)/.test(url.pathname) ? { kind: "doc", id } : null);
  }, []);
  const closePage = useCallback(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has("doc")) rememberWork(url.pathname + url.search);
    url.searchParams.delete("doc");url.searchParams.delete("comment");window.history.pushState(null,"",url);
    setOpenPageId(null);
    setDockedPanel(null);
    // An expanded pane is the only thing on screen; closing it must bring the page back.
  }, [rememberWork]);
  const setPanelExpanded = useCallback((expanded: boolean) => {
    setDockedPanel(null);
    setPanelExpandedState(expanded);
  }, []);
  const [composer, setComposer] = useState<{
    open: boolean;
    status: Status | null;
    seed: ComposerSeed | null;
  }>({ open: false, status: null, seed: null });
  const setComposerOpen = useCallback(
    (open: boolean, status: Status | null = null, seed: ComposerSeed | null = null) => {
      setComposer(open ? { open: true, status, seed } : { open: false, status: null, seed: null });
    },
    []
  );
  const [projectComposerOpen, setProjectComposerOpenState] = useState(false);
  const [projectComposerOnCreated, setProjectComposerOnCreated] = useState<
    ((project: CreatedProject) => void) | null
  >(null);
  const setProjectComposerOpen = useCallback(
    (open: boolean, onCreated: ((project: CreatedProject) => void) | null = null) => {
      setProjectComposerOpenState(open);
      // Wrapped in an updater because a bare function argument would be invoked by React.
      setProjectComposerOnCreated(() => (open ? onCreated : null));
    },
    []
  );
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [focused, setFocused] = useState<FocusRef>(null);
  // Task scope filters share one layout per page. Reuse the old All Tasks key
  // so the existing layout preference for that page is not lost.
  const layoutKey = `${LAYOUT_KEY}.v2.${scope}.${pathname}.view=all.assignee=`;
  const [storedLayout, setLayoutState] = useStoredJson<IssueLayout | null>(layoutKey, null);
  const layout = storedLayout ?? "list";
  const rememberLayoutDefault = useCallback((next: IssueLayout) => {
    setLayoutState((current) => current ?? next);
  }, [setLayoutState]);
  const [toasts, setToasts] = useState<{ id: number; message: string; action?: ToastAction; icon?: ReactNode; tag?: string; leaving?: boolean }[]>([]);
  const toastSeq = useRef(0);
  const [storageFull, setStorageFull] = useState(false);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.map((entry) => (entry.id === id ? { ...entry, leaving: true } : entry)));
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((entry) => entry.id !== id));
    }, 135);
  }, []);

  useEffect(() => {
    const onDismiss = (event: Event) => {
      const tag = (event as CustomEvent<{ tag?: string }>).detail?.tag;
      if (!tag) return;
      setToasts((prev) => prev.filter((entry) => entry.tag !== tag));
    };
    window.addEventListener(TOAST_DISMISS, onDismiss);
    return () => window.removeEventListener(TOAST_DISMISS, onDismiss);
  }, []);

  const toast = useCallback((message: string, action?: ToastAction, options?: ToastOptions) => {
    const id = ++toastSeq.current;
    setToasts((prev) => [
      ...(options?.tag ? prev.filter((entry) => entry.tag !== options.tag) : prev),
      { id, message, action, icon: options?.icon, tag: options?.tag },
    ].slice(-3));
    window.setTimeout(() => dismissToast(id), action ? 8000 : 5000);
  }, [dismissToast]);

  function setLayout(next: IssueLayout) { setLayoutState(next); }
  const [phoneTaskToolsOpen, setPhoneTaskToolsOpen] = useState(false);
  // Native history participates in Next navigation without reloading the list.
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the URL drives which panel is open
  useEffect(() => { setOpenIssueId(params.get("issue"));setOpenPageId(params.get("issue")?null:params.get("doc")); }, [params]);
  useEffect(() => {
    installClipboardShim();
    const failed = () => setStorageFull(true);
    window.addEventListener("tacos:storage-error", failed);
    return () => window.removeEventListener("tacos:storage-error", failed);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      // design-final p10/03: Cmd/Ctrl J starts a chat with My agent, Cmd/Ctrl , opens Settings.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === "j" || e.key === ",")) {
        e.preventDefault();
        setPaletteOpen(false);
        router.push(`/${workspaceId}/${e.key === "," ? "settings" : "agent"}`);
        return;
      }
      if (e.defaultPrevented || document.querySelector('[role="dialog"], [role="menu"][data-state="open"]') || isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      // One search entry per surface: / is the search page, Cmd/Ctrl K is the palette.
      if (e.key === "/") {
        e.preventDefault();
        if (paletteOpen) return;
        const taskSearch = document.querySelector<HTMLInputElement>("[data-task-search] input");
        if (taskSearch && taskSearch.offsetParent) {
          taskSearch.focus();
          taskSearch.select();
          return;
        }
        const searchInput = document.querySelector<HTMLInputElement>('[data-testid="search-input"]');
        if (searchInput && pathname.endsWith("/search")) {
          searchInput.focus();
          searchInput.select();
          return;
        }
        router.push(`/${workspaceId}/search`);
        return;
      }
      if (e.key === "c" && !e.shiftKey) {
        e.preventDefault();
        if (e.repeat) return;
        let opened = false;
        const open = () => {
          if (opened) return;
          opened = true;
          window.removeEventListener("keyup", onUp);
          window.removeEventListener("keydown", onRepeat);
          window.clearTimeout(fallback);
          setComposerOpen(true);
        };
        const onUp = (up: KeyboardEvent) => {
          if (up.key.toLowerCase() === "c") open();
        };
        const onRepeat = (next: KeyboardEvent) => {
          if (next.key.toLowerCase() === "c" && next.repeat) {
            next.preventDefault();
            window.clearTimeout(fallback);
          }
        };
        // Open after keyup so character/IME events from the `c` press finish before the title input focuses.
        const fallback = window.setTimeout(open, 140);
        window.addEventListener("keyup", onUp);
        window.addEventListener("keydown", onRepeat);
      }
    };
    window.addEventListener("keydown", onKey);
    const onDesktopAction = (event: Event) => {
      const detail = (event as CustomEvent<{ action?: string }>).detail;
      if (detail?.action === "new-task") {
        event.preventDefault();
        setComposerOpen(true);
      } else if (detail?.action === "open-settings") {
        event.preventDefault();
        router.push(`/${workspaceId}/settings`);
      }
    };
    window.addEventListener("tacos:desktop-action", onDesktopAction);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("tacos:desktop-action", onDesktopAction);
    };
  }, [paletteOpen, pathname, router, workspaceId, setComposerOpen]);

  const actions=useMemo(()=>({scope,entityShareOrigin,confirm,toast,openIssue,closeIssue,openPage,closePage,setFocused,setComposerOpen}),[scope,entityShareOrigin,confirm,toast,openIssue,closeIssue,openPage,closePage,setComposerOpen]);
  const pinState=useMemo(()=>({pins,keys:new Set(pins.map(pin=>`${pin.kind}:${pin.id}`))}),[pins]);
  return (
    <ActionsContext.Provider value={actions}><PinsContext.Provider value={pinState}>
    <UIContext.Provider
      value={{
        scope, entityShareOrigin, confirm, pins, refreshPins, taskFavorites, setTaskFavorite, density,setDensity,
        openIssueId,
        openIssue,
        closeIssue,
        openPageId,
        openPage,
        closePage,
        panelExpanded,
        setPanelExpanded,
        composerOpen: composer.open,
        composerStatus: composer.status,
        composerSeed: composer.seed,
        setComposerOpen,
        projectComposerOpen,
        setProjectComposerOpen,
        projectComposerOnCreated,
        paletteOpen,
        setPaletteOpen,
        focused,
        setFocused,
        layout,
        setLayout,
        rememberLayoutDefault,
        phoneTaskToolsOpen,
        setPhoneTaskToolsOpen,
        aiReady,
        toast,
      }}
    >
      {children}
      <ConfirmDialog message={confirmation?.message ?? null} options={confirmation?.options} onFinish={(ok) => { confirmation?.resolve(ok); setConfirmation(null); }} />
      <div
        aria-live="polite"
        aria-atomic="true"
        className="pointer-events-none fixed bottom-6 left-1/2 z-[95] flex -translate-x-1/2 flex-col items-center gap-1.5 max-[600px]:bottom-[calc(58px+env(safe-area-inset-bottom))]"
      >
        {storageFull && (
          <div role="alert" className="pointer-events-auto flex w-max max-w-[92vw] items-center gap-2 rounded-lg border border-border bg-bg px-3 py-2 text-small text-text shadow-[var(--shadow-popover)]">
            <span className="min-w-0 flex-1">{t("Local storage is full. Keep this page open and copy your draft.")}</span>
            <button type="button" onClick={() => exportLocalDrafts(scope)} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small shrink-0 border border-border transition-colors bg-bg text-text hover:bg-active">{t("Export")}</button>
            <button type="button" aria-label={t("Close")} onClick={() => setStorageFull(false)} className="shrink-0 rounded-md p-1 text-faint transition-colors hover:bg-elevated hover:text-text"><X size={13} /></button>
          </div>
        )}
        {toasts.map((entry) => (
          <div
            key={entry.id}
            role="status"
            // design-final p17/03: a white pill with a border, an optional icon and the action as a soft button.
            className={`${entry.leaving ? "tacos-toast-exit" : "tacos-toast-enter"} flex items-center gap-2.5 rounded-[10px] bg-bg py-1.5 text-body text-text shadow-[var(--shadow-popover)] [&>svg]:size-3.5 [&>svg]:text-muted ${entry.action ? "pl-3.5 pr-1.5" : "px-3.5"}`}
          >
            {entry.icon}
            {entry.message}
            {entry.action && <button className="pointer-events-auto rounded-md bg-elevated px-2 py-0.5 font-medium transition-[color,background-color,scale] duration-120 ease-out hover:bg-active active:scale-[0.97]" onClick={() => { void entry.action!.run(); dismissToast(entry.id); }}>{entry.action.label}</button>}
          </div>
        ))}
      </div>
    </UIContext.Provider></PinsContext.Provider></ActionsContext.Provider>
  );
}
