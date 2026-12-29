"use client";

import type { ProjectLinkEntry } from "@/lib/ui/entity-actions";
import { indexAt, normalizeWithMap } from "@/lib/ui/markdown-text-map";


import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { FadedPreview } from "./ui/faded-preview";
import { FloatingPanel } from "./ui/suggestion-menu";
import { saveProjectOverviewSpacing } from "@/app/project-overview-actions";
import { isParagraphSpacing, OVERVIEW_LINE_HEIGHTS, type OverviewSpacing, type ParagraphSpacing } from "@/lib/overview-paragraph-spacing";
import { MarkdownSelectionToolbar } from "./ui/markdown-selection-toolbar";
import { SelectionFormatActions, SelectionTool, SELECTION_TOOLBAR_CLASS } from "./ui/selection-format";
import { OverviewOutline } from "./overview-outline";
import { ProjectIcon } from "@/components/icons";
import { HistoryUpdatesBadge } from "@/components/ui/history-updates-badge";
import { historyWatermarks } from "@/lib/ui/use-history-unread";
import { INLINE_COMMENT_FRAME, InlineCommentCard, InlineCommentLine } from "./ui/inline-comment-card";
import { ReactionBar, ReactionPickerTrigger } from "./ui/reaction-bar";
import { useRouter } from "next/navigation";
import { useEntityLinks } from "@/components/ui/use-entity-links";
import {
  ChevronDown,
  ChevronRight,
  MousePointer2,
  History,
  MessageSquare,
  RotateCcw,
  Sparkles,
  SquareArrowOutUpRight,
  X,
} from "lucide-react";
import {
  addOverviewCommentAction,
  editOverviewCommentAction,
  markDocEditsSeenAction,
  removeOverviewCommentAction,
  restoreDocEditAction,
  toggleOverviewCommentReactionAction,
  updateProjectAction,
} from "@/app/actions";
import { useDetailSource } from "@/components/detail-navigation";
import { AssigneeAvatar } from "@/components/issue-table";
import { AiEditPanel, AiTaskDialog } from "@/components/ai-assist";
import {
  Markdown,
  type IssueContext,
  type IssueRefEntry,
  type PageContext,
} from "@/components/markdown";
import { MarkdownEditor, type MarkdownEditorHandle, type OverviewBlockTurn, shortcutStyle } from "@/components/markdown-editor";
import { ISSUE_DELETED, useUI, type DeletedIssue } from "@/components/ui-context";
import { timeAgo } from "@/lib/format";
import {
  formatPassage,
  documentLinkHref,
  linkPassage,
  issueReference,
  referencedIssueLabels,
  replaceIssueReference,
  visiblePassage,
  replacePassage,
  type BlockSpan,
  type PassageStyle,
} from "@/lib/markdown";
import type { AiEditAction } from "@/lib/ai-constants";
import type {
  IssueWithLabels,
  OverviewAccess,
  OverviewComment,
  OverviewDocEdit,
  Project,
} from "@/lib/issues";
import { useLocale, useT } from "@/components/i18n-context";

type ProjectDetail = Project & { doc: string; createdBy: string | null };
type CommentAnchor = { quote: string; occurrence: number };

type CommentThread = { anchor: CommentAnchor; comments: OverviewComment[] };
// A comment marker parked at the top-right corner of a highlighted passage. Coordinates
// are relative to the editor wrapper so they scroll with the document.
type CommentPin = { key: string; anchor: CommentAnchor; top: number; left: number };

// Comments are pinned to a passage the way Google Docs pins them: the quote plus which
// occurrence of it. Offsets would drift on the next edit; text that no longer exists
// simply stops being highlighted.
const HEADER_TOOL = "inline-flex size-[30px] shrink-0 items-center justify-center gap-1 rounded-lg text-muted transition-colors hover:bg-active hover:text-text";

function nthIndexOf(text: string, quote: string, occurrence: number): number {
  if (!quote) return -1;
  let index = -1;
  let from = 0;
  for (let i = 0; i < occurrence; i++) {
    index = text.indexOf(quote, from);
    if (index < 0) return -1;
    from = index + quote.length;
  }
  return index;
}

function countBefore(text: string, quote: string, end: number): number {
  let count = 0;
  let from = 0;
  while (true) {
    const index = text.indexOf(quote, from);
    if (index < 0 || index >= end) return count;
    count += 1;
    from = index + quote.length;
  }
}

function anchorKey(anchor: CommentAnchor): string {
  return `${anchor.occurrence}\u0000${anchor.quote}`;
}

// Styles already present where the selection starts, so the toolbar can show which
// button would be a toggle-off rather than an addition.
function stylesAt(node: Node): PassageStyle[] {
  const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element | null);
  if (!element) return [];
  const styles: PassageStyle[] = [];
  if (element.closest("strong")) styles.push("bold");
  if (element.closest("em")) styles.push("italic");
  if (element.closest("s")) styles.push("strike");
  if (element.closest("u")) styles.push("underline");
  if (element.closest("code")) styles.push("code");
  return styles;
}

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  return a.size === b.size && [...a].every((key) => b.has(key));
}

// Opening a page linked from the document unmounts the Overview, so the offset has to
// live outside the component. Per window, not per server: a fresh load starts at the top.
const scrollOffsets = new Map<string, number>();

// Repainting moves the markers by a fraction of a pixel on some layouts; ignore those
// so the paint loop does not re-render on every frame.
function samePins(a: CommentPin[], b: CommentPin[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (pin, i) =>
      pin.key === b[i].key &&
      Math.abs(pin.top - b[i].top) < 1 &&
      Math.abs(pin.left - b[i].left) < 1
  );
}

function CommentComposer({
  draft,
  posting,
  placeholder,
  onDraft,
  onPost,
}: {
  draft: string;
  posting: boolean;
  placeholder: string;
  onDraft: (next: string) => void;
  onPost: () => void;
}) {
  const t = useT();
  return (
    <div className="flex items-start gap-2">
      <textarea
        autoFocus
        value={draft}
        onChange={(event) => onDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            onPost();
          }
        }}
        rows={2}
        placeholder={placeholder}
        className="min-h-[38px] flex-1 resize-y rounded-lg border border-border-strong bg-bg px-2.5 py-2 text-body text-text placeholder:text-faint focus:border-border-strong focus:outline-none"
      />
      <button
        type="button"
        onClick={onPost}
        disabled={!draft.trim() || posting}
        className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small bg-accent font-medium text-white disabled:opacity-40 hover:bg-accent-hover"
      >
        {t("Comment")}
      </button>
    </div>
  );
}

const subscribeToOrigin = () => () => {};
const readOrigin = () => location.origin;
const serverOrigin = () => null;

export type ProjectOverviewControls = { openComments: () => void; showComments: (rows: OverviewComment[]) => void };

export function ProjectOverview({
  workspaceId,
  project,
  projectLinks,
  shareOrigin,
  issues,
  pages,
  access,
  comments,
  targetCommentId,
  edits,
  unseenDocEdits,
  currentUserId,
  metadata,
  resources,
  cover,
  latestUpdate,
  controlsRef,
  trashedTitles,
  savedParagraphSpacing,
}: {
  workspaceId: string;
  project: ProjectDetail;
  projectLinks: ProjectLinkEntry[];
  shareOrigin?: string;
  issues: IssueWithLabels[];
  pages: PageContext;
  access: OverviewAccess;
  comments: OverviewComment[];
  targetCommentId?: string | null;
  edits: OverviewDocEdit[];
  unseenDocEdits: number;
  currentUserId: string;
  metadata?: ReactNode;
  /** design-final p03/01: the Resources block, between the latest update and the description. */
  resources?: ReactNode;
  cover?: ReactNode;
  latestUpdate?: ReactNode;
  controlsRef?: Ref<ProjectOverviewControls>;
  trashedTitles: Record<string, string>;
  savedParagraphSpacing: OverviewSpacing;
}) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const { setComposerOpen, openIssue, openPage, aiReady } = useUI();
  const descriptionId = useId();
  const [descriptionFolded, setDescriptionFolded] = useState(false);
  const [foldedScrollFloor, setFoldedScrollFloor] = useState<number | undefined>();
  const toggleScrollTop = useRef<number | null>(null);
  const [doc, setDoc] = useState(project.doc);
  const [paragraphSpacing, setParagraphSpacing] = useState(savedParagraphSpacing);
  const [spacingMenu, setSpacingMenu] = useState<{ keys: string[]; value: ParagraphSpacing } | null>(null);
  const [spacingSaving, setSpacingSaving] = useState(false);
  const [spacingError, setSpacingError] = useState(false);
  useEffect(() => setParagraphSpacing(savedParagraphSpacing), [savedParagraphSpacing]);
  async function applySpacing(value: ParagraphSpacing | null) {
    if (!spacingMenu || spacingSaving || (value && !isParagraphSpacing(value))) return;
    setSpacingSaving(true);
    setSpacingError(false);
    try {
      const result = await saveProjectOverviewSpacing(workspaceId, project.id, spacingMenu.keys, value);
      if (!result.ok) { setSpacingError(true); return; }
      setParagraphSpacing(result.data);
      setSpacingMenu(null);
    } catch { setSpacingError(true); }
    finally { setSpacingSaving(false); }
  }
  // Document history for ⌘Z / ⌘⇧Z. Snapshots are whole strings: the document is small,
  // and a string cannot drift the way per-keystroke operation records can.
  const historyPast = useRef<string[]>([]);
  const historyFuture = useRef<string[]>([]);
  const docRef = useRef(project.doc);
  // Tasks made from a passage may belong to another project; keep them for the chip
  // even though this page only loaded its own tasks. Fresh task rows win over that
  // snapshot so edits made in the side panel (priority, status, title) reach the chip.
  const [createdIssues, setCreatedIssues] = useState<Record<string, IssueRefEntry>>({});
  // Tasks trashed while this page is open. The page's own task list only loses them
  // after the server re-render, so the reference would keep drawing a live chip until
  // then; these titles let it read as the words it replaced immediately.
  const [deletedNow, setDeletedNow] = useState<Record<string, string>>({});
  useDetailSource("document", [], [project.name]);
  useDetailSource(
    "task",
    [...issues.map((issue) => issue.id), ...Object.keys(createdIssues).filter((id) => !(id in deletedNow))],
    [project.name, t("Overview")]
  );
  const [error, setError] = useState<string | null>(null);
  const [thread, setThread] = useState(comments);
  const openedNotice = useRef<string | null>(null);
  const targetCommentRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    // Server refreshes also bring in another collaborator's new comments.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setThread(comments);
  }, [comments]);
  const [draft, setDraft] = useState("");
  const [posting, setPosting] = useState(false);
  // A selection offers t("Comment"); the marker sits at the corner of the highlighted text
  // and clicking it opens that thread in a small card. Nothing lives in a side panel.
  const [selectionLink, setSelectionLink] = useState<{ anchor: CommentAnchor; source: string; x: number; y: number } | null>(null);
  const [linkAddress, setLinkAddress] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);
  const [selection, setSelection] = useState<{
    anchor: CommentAnchor;
    x: number;
    y: number;
    // A passage spanning several blocks can only take inline styles here: swapping it
    // for one task reference or one comment marker would rewrite every block it covers.
    multiLine?: boolean;
    // Set when the passage sits inside a trashed task's fallback text, whose visible
    // title is not what the markdown stores; the reference is swapped by id instead.
    refId?: string;
    // Where the passage sits in the editor's own blocks. Formatting edits these spans
    // directly, so a repeated phrase elsewhere can never be styled by accident.
    parts?: BlockSpan[];
    active?: PassageStyle[];
  } | null>(null);
  // Text highlighted inside the line that is currently open for editing. It only lives
  // in the editor's draft, so the toolbar asks the editor for a committed anchor.
  const [draftSelection, setDraftSelection] = useState<{
    text: string;
    x: number;
    y: number;
  } | null>(null);
  // Blocks picked by dragging down the document. There is no text range to anchor, so
  // the toolbar only offers inline styles, applied to every selected line.
  const [rangeSelection, setRangeSelection] = useState<{ x: number; y: number } | null>(null);
  const [composer, setComposer] = useState<{
    anchor: CommentAnchor;
    x: number;
    y: number;
  } | null>(null);
  const [inlineCommentError, setInlineCommentError] = useState<string | null>(null);
  const [inlineThread, setInlineThread] = useState<{ key: string; trigger: HTMLButtonElement } | null>(null);
  const [replyKey, setReplyKey] = useState<string | null>(null);
  // Anthropic-style fallback: threads whose quoted text was edited away have no marker
  // on the page, so the count next to t("Description") opens them.
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [toolsHost, setToolsHost] = useState<HTMLElement | null>(null);
  const [pins, setPins] = useState<CommentPin[]>([]);
  // Editing column width, measured during the paint pass so the popover can stay inside it.
  // Anchors whose quoted passage no longer exists in the document.
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [historyOpen, setHistoryOpen] = useState(false);
  const [localHistorySeenAt, setLocalHistorySeenAt] = useState(0);
  const historyRows = [
    ...edits.map((edit) => ({ kind: "edit" as const, entry: edit })),
    ...thread.filter((comment) => comment.quote).map((comment) => ({ kind: "comment" as const, entry: comment })),
  ].sort((a, b) => b.entry.createdAt.localeCompare(a.entry.createdAt));
  const otherHistory = historyWatermarks(historyRows.map(({ entry }) => ({ actorId: entry.author?.id, at: entry.createdAt })), currentUserId);
  const [historyJump, setHistoryJump] = useState<
    { kind: "comment"; entry: OverviewComment } | { kind: "edit"; entry: OverviewDocEdit } | null
  >(null);
  const unseen = localHistorySeenAt ? otherHistory.filter((at) => at > localHistorySeenAt).length : unseenDocEdits;
  const [confirmRestore, setConfirmRestore] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollKey = `${workspaceId}:${project.id}`;
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const descRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<MarkdownEditorHandle | null>(null);
  const anchorRanges = useRef<{ anchor: CommentAnchor; range: Range }[]>([]);
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bumped whenever the reader clicks elsewhere, so a formatting finish cannot re-select
  // a passage after they have moved on.
  const restoreToken = useRef(0);
  // AI panel opened from a passage or from the document header. A passage keeps the
  // anchor it was picked with, so the accepted rewrite lands where the reader selected,
  // even across blocks; the document mode replaces (or appends to) the whole doc.
  const [aiPanel, setAiPanel] = useState<{
    kind: "selection" | "document";
    x: number;
    y: number;
    text: string;
    context?: string;
    anchor?: CommentAnchor;
    source?: string;
  } | null>(null);
  const [aiTasks, setAiTasks] = useState<{ prompt: string; context?: string } | null>(null);

  // Following a page link leaves this component behind; coming back should land where the
  // reader left off. Restore before paint, or the document is seen jumping to the top.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const offset = scrollOffsets.get(scrollKey);
    if (!el || !offset) return;
    el.scrollTop = offset;
    // Tall blocks settle a frame later; a clamped offset would otherwise stay near the top.
    const frame = requestAnimationFrame(() => {
      if (el.scrollTop !== offset) el.scrollTop = offset;
    });
    return () => cancelAnimationFrame(frame);
  }, [scrollKey]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // The offset is read while scrolling, never on unmount: by then the node is detached
    // and reports 0, which would wipe the position it is meant to keep.
    const onScroll = () => {
      scrollOffsets.set(scrollKey, el.scrollTop);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
    };
  }, [scrollKey]);

  // A task made from a passage is kept in `createdIssues` so its chip survives even
  // when the task lives in another project. Deleting it must drop that copy too —
  // otherwise the chip outlives the task and keeps opening a row that is now in Trash.
  useEffect(() => {
    const onDeleted = (event: Event) => {
      const detail = (event as CustomEvent<DeletedIssue>).detail;
      if (!detail?.id) return;
      setDeletedNow((prev) => ({ ...prev, [detail.id]: detail.title }));
      setCreatedIssues((prev) => {
        if (!(detail.id in prev)) return prev;
        const next = { ...prev };
        delete next[detail.id];
        return next;
      });
    };
    window.addEventListener(ISSUE_DELETED, onDeleted);
    return () => window.removeEventListener(ISSUE_DELETED, onDeleted);
  }, []);

  const origin = useSyncExternalStore(subscribeToOrigin, readOrigin, serverOrigin);
  const linkedProjects = useMemo(() => ({
    workspaceId, origin, shareOrigin,
    lookup: new Map(projectLinks.map((entry) => [entry.id, entry.id === project.id ? { ...entry, icon: project.icon } : entry])),
  }), [projectLinks, workspaceId, origin, shareOrigin, project.id, project.icon]);

  // Task references read their priority and title live from the project's task list.
  const entityLinks = useEntityLinks(workspaceId);
  const issueContext: IssueContext = useMemo(() => {
    const lookup: Record<string, IssueRefEntry> = {};
    for (const issue of issues) {
      lookup[issue.id] = {
        id: issue.id,
        identifier: issue.identifier,
        title: issue.title,
        priority: issue.priority,
        status: issue.status,
      };
    }
    const resolved = { ...createdIssues, ...lookup };
    for (const id of Object.keys(deletedNow)) delete resolved[id];
    // A reference can outlive its task: trashed tasks keep their title, but one purged
    // from the Trash leaves no row behind. Both read as plain text, so a dead reference
    // never looks like a live chip — here and inside the editor, which opens it.
    const gone: Record<string, string> = { ...trashedTitles, ...deletedNow };
    for (const [id, label] of Object.entries(referencedIssueLabels(doc))) {
      if (!(id in resolved) && !(id in gone)) gone[id] = label;
    }
    return { lookup: resolved, deleted: gone, onOpen: (id) => openIssue(id, undefined, { preferDocked: true }), draggableChips: access.canEdit, projectLinks: linkedProjects, entityLinks };
  }, [issues, createdIssues, openIssue, trashedTitles, doc, deletedNow, access.canEdit, linkedProjects, entityLinks]);

  // A page referenced from the Overview opens beside it, the same way a task does,
  // instead of replacing the tab you were reading.
  const pageContext: PageContext = useMemo(
    () => ({ ...pages, onOpen: openPage }),
    [pages, openPage]
  );

  async function save(patch: { description?: string; doc?: string }) {
    setError(null);
    const result = await updateProjectAction(workspaceId, project.id, patch);
    if (!result.ok) setError(result.error);
    return result.ok;
  }

  function flushDoc() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const next = pending.current;
    if (next === null) return;
    pending.current = null;
    void save({ doc: next });
  }

  function scheduleDoc(next: string) {
    pending.current = next;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flushDoc, 700);
  }

  // Notion writes quietly in the background. One request per keystroke would make the
  // document feel like it was fighting the network, so typing only schedules a write.
  // Every document change goes through here, which is also what feeds undo/redo.
  function editDoc(next: string) {
    if (next === docRef.current) return;
    historyPast.current.push(docRef.current);
    if (historyPast.current.length > 200) historyPast.current.shift();
    historyFuture.current = [];
    docRef.current = next;
    setDoc(next);
    scheduleDoc(next);
  }

  // ⌘Z steps back one committed change (a line blur, a format, a task reference…).
  // The editor's open line keeps its own snapshots for programmatic formatting and asks
  // for these only when it has nothing left to undo.
  function undoDoc(): boolean {
    const previous = historyPast.current.pop();
    if (previous === undefined) return false;
    historyFuture.current.push(docRef.current);
    docRef.current = previous;
    setDoc(previous);
    scheduleDoc(previous);
    return true;
  }

  function redoDoc(): boolean {
    const next = historyFuture.current.pop();
    if (next === undefined) return false;
    historyPast.current.push(docRef.current);
    docRef.current = next;
    setDoc(next);
    scheduleDoc(next);
    return true;
  }

  // The keydown listener is registered once, so it reaches the current undo/redo through
  // a ref instead of capturing the first render's closures.
  const historyActions = useRef<{ undo: () => boolean; redo: () => boolean }>({
    undo: () => false,
    redo: () => false,
  });
  useEffect(() => {
    historyActions.current = { undo: undoDoc, redo: redoDoc };
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      const redo = (key === "z" && event.shiftKey) || (key === "y" && event.ctrlKey && !event.metaKey);
      if (key !== "z" && !redo) return;
      const target = event.target as HTMLElement | null;
      // Inputs keep the browser's own undo; the editor hands control back when its
      // draft has nothing left, so ⌘Z reaches the document from there too.
      if (target?.closest("textarea, input, [contenteditable='true']")) return;
      const root = descRef.current;
      const anchor = window.getSelection()?.anchorNode;
      if (!root || (!root.contains(target) && (!anchor || !root.contains(anchor)))) return;
      if (redo ? historyActions.current.redo() : historyActions.current.undo()) event.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Leaving the page inside the debounce window must not lose the last edit, so the
  // unmount path writes whatever is still pending straight through, and warn on unload.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (pending.current !== null) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      const next = pending.current;
      pending.current = null;
      if (next !== null) void updateProjectAction(workspaceId, project.id, { doc: next });
    };
  }, [workspaceId, project.id]);

  // Sync incoming server doc only when there is no unsaved local draft.
  useEffect(() => {
    if (pending.current !== null || timer.current !== null) return;
    if (project.doc === docRef.current) return;
    docRef.current = project.doc;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync external server refresh when clean
    setDoc(project.doc);
  }, [project.doc]);

  function closePopovers() {
    setInlineThread(null);
    setReplyKey(null);
    setComposer(null);
  }

  function openComposer(anchor: CommentAnchor, x: number, y: number) {
    closePopovers();
    setDraft("");
    setInlineCommentError(null);
    setComposer({
      anchor,
      x: Math.min(Math.max(8, x), Math.max(8, window.innerWidth - 336)),
      y: Math.min(Math.max(8, y + 30), Math.max(8, window.innerHeight - 190)),
    });
    setSelection(null);
    window.getSelection()?.removeAllRanges();
  }

  // Linear's "turn the passage into an issue": the first line becomes the task title,
  // the full passage rides along as its description, and once the task exists the
  // passage itself is replaced by an inline reference to it. `source` is the document
  // the anchor was measured against — the current draft line when it came from the editor.
  function taskFromSelection(anchor: CommentAnchor, source = doc, refId?: string) {
    const text = anchor.quote.trim();
    const flat = text.replace(/\s+/g, " ");
    const title = flat.length > 120 ? `${flat.slice(0, 119)}…` : flat;
    closePopovers();
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    setComposerOpen(true, null, {
      projectId: project.id,
      preferDocked: true,
      title,
      description: text === title ? "" : text,
      onCreated: (issue) => {
        setCreatedIssues((prev) => ({
          ...prev,
          [issue.id]: {
            id: issue.id,
            identifier: issue.identifier,
            title: issue.title,
            priority: issue.priority,
            status: issue.status,
          },
        }));
        // A reader who may not edit still gets the task; the document stays untouched.
        if (!access.canEdit) return;
        if (docRef.current !== source) {
          setError(t("Could not find that passage any more — the document may have changed."));
          return;
        }
        const replacement = issueReference(issue.identifier, issue.id);
        const next = refId
          ? replaceIssueReference(source, refId, replacement)
          : replacePassage(source, anchor, replacement);
        if (next === null || next === source) return;
        editDoc(next);
        router.refresh();
      },
    });
  }

  // A highlight inside the open line has no stored passage yet: commit that line first,
  // then run the same task/comment flow on the plain-text anchor the editor measured.
  function taskFromDraft() {
    if (!draftSelection || !access.canEdit) return;
    const taken = editorRef.current?.takeDraftSelection() ?? null;
    setDraftSelection(null);
    if (!taken) return;
    taskFromSelection(taken.anchor, taken.source);
  }

  function commentOnDraft() {
    if (!draftSelection || !access.canComment) return;
    const spot = draftSelection;
    const taken = editorRef.current?.takeDraftSelection() ?? null;
    setDraftSelection(null);
    if (!taken) return;
    openComposer(taken.anchor, spot.x, spot.y);
  }

  // The AI panel works from the same anchors as tasks and comments: the visible passage
  // plus the document it was measured against. Replacing through `replacePassage` keeps
  // cross-line selections intact, unlike a DOM-range edit.
  function openAiForSelection() {
    if (!aiReady || !access.canEdit) return;
    if (draftSelection) {
      const spot = draftSelection;
      const taken = editorRef.current?.takeDraftSelection() ?? null;
      setDraftSelection(null);
      setSelection(null);
      if (!taken) return;
      setAiPanel({
        kind: "selection",
        x: spot.x,
        y: spot.y + 34,
        text: taken.anchor.quote,
        context: taken.source,
        anchor: taken.anchor,
        source: taken.source,
      });
      return;
    }
    if (rangeSelection) {
      const taken = editorRef.current?.takeBlockSelection() ?? null;
      if (!taken) return;
      setAiPanel({
        kind: "selection",
        x: rangeSelection.x,
        y: rangeSelection.y + 34,
        text: taken.anchor.quote,
        context: taken.source,
        anchor: taken.anchor,
        source: taken.source,
      });
      return;
    }
    if (!selection) return;
    setAiPanel({
      kind: "selection",
      x: selection.x,
      y: selection.y + 34,
      text: selection.anchor.quote,
      context: docRef.current,
      anchor: selection.anchor,
      source: docRef.current,
    });
    setSelection(null);
  }

  useLayoutEffect(() => {
    if (toggleScrollTop.current === null || !scrollRef.current) return;
    scrollRef.current.scrollTop = toggleScrollTop.current;
    toggleScrollTop.current = null;
  }, [descriptionFolded]);

  function openAiForDocument(origin: HTMLElement) {
    if (!aiReady || !access.canEdit) return;
    setDescriptionFolded(false);
    const rect = origin.getBoundingClientRect();
    // The button sits in the bottom-right corner, so the panel opens above it rather than
    // growing past the window edge.
    const below = rect.bottom + 6;
    const y = below > window.innerHeight - 400 ? Math.max(12, rect.top - 396) : below;
    setSelection(null);
    setDraftSelection(null);
    setAiPanel({
      kind: "document",
      x: rect.right - 400,
      y,
      text: docRef.current,
    });
  }

  function acceptAi(text: string, action: AiEditAction) {
    const panel = aiPanel;
    setAiPanel(null);
    if (!panel) return;
    if (panel.kind === "document") {
      const next =
        action === "continue"
          ? docRef.current.trim()
            ? `${docRef.current.replace(/\s+$/, "")}\n\n${text}`
            : text
          : text;
      editDoc(next);
      return;
    }
    if (!panel.anchor || !panel.source) return;
    if (docRef.current !== panel.source) {
      setError(t("Could not find that passage any more — the document may have changed."));
      return;
    }
    const next = replacePassage(panel.source, panel.anchor, text);
    if (next === null) {
      setError(t("Could not find that passage any more — the document may have changed."));
      return;
    }
    if (next === panel.source) return;
    editDoc(next);
  }

  function openAiTasks() {
    if (!aiPanel) return;
    const passage = aiPanel.text;
    setAiPanel(null);
    setAiTasks({
      prompt: `Break this passage into concrete tasks:\n\n${passage}`,
      context: passage,
    });
    window.getSelection()?.removeAllRanges();
  }

  function turnOverviewSelection(turn: OverviewBlockTurn) {
    if (!access.canEdit) return;
    if (!editorRef.current?.turnSelectionBlocks(turn, (selection?.parts ?? []).map((part) => part.block))) return;
    window.getSelection()?.removeAllRanges();
    setSelection(null);
    setDraftSelection(null);
  }

  function openSelectionLink() {
    if (!access.canEdit || (!selection && !draftSelection)) return;
    const spot = selection ?? draftSelection!;
    const picked = draftSelection ? editorRef.current?.takeDraftSelection() : selection ? { source: docRef.current, anchor: selection.anchor } : null;
    if (!picked) return;
    setSelectionLink({ ...picked, x: spot.x, y: spot.y });
    setLinkAddress("");
    setLinkError(null);
    setSelection(null);
    setDraftSelection(null);
    window.getSelection()?.removeAllRanges();
  }

  function saveSelectionLink() {
    if (!selectionLink || !access.canEdit) return;
    const href = documentLinkHref(linkAddress);
    if (!href) { setLinkError("Enter an http, https, or mailto link."); return; }
    if (docRef.current !== selectionLink.source) {
      setLinkError("This selection cannot be linked. Select the text again.");
      return;
    }
    const next = linkPassage(selectionLink.source, selectionLink.anchor, href);
    if (next === null) { setLinkError("This selection cannot be linked. Select the text again."); return; }
    editDoc(next);
    setSelectionLink(null);
  }

  useEffect(() => {
    if (!access.canEdit || (!selection && !draftSelection)) return;
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return;
      if (selection?.multiLine) return;
      if (!descRef.current?.contains(event.target as Node) && !descRef.current?.contains(window.getSelection()?.anchorNode ?? null)) return;
      event.preventDefault();
      event.stopPropagation();
      openSelectionLink();
    };
    document.addEventListener("keydown", shortcut, true);
    return () => document.removeEventListener("keydown", shortcut, true);
  });

  // The toolbar acts on the stored Markdown, not on the highlighted DOM. A passage that
  // sits in known blocks is edited through its block-local offsets; the anchor fallback
  // only remains for selections made before an external document change.
  function applyFormat(style: PassageStyle) {
    if (!access.canEdit) return;
    // Text picked inside the open line only exists in the editor's draft until blur,
    // so its markers are written there instead of into the saved document.
    if (draftSelection) {
      editorRef.current?.formatSelection(style);
      return;
    }
    // A drag across blocks is the editor's own block selection: it knows which lines to
    // wrap, so it writes those markers itself.
    if (rangeSelection) {
      editorRef.current?.formatRange(style);
      return;
    }
    if (!selection) return;
    const parts = selection.parts ?? [];
    if (parts.length > 0) {
      editorRef.current?.formatParts(parts, style);
      // Formatting only adds or removes markers, so the visible text keeps its offsets.
      // Re-select the same passage after the re-render: the toolbar stays up and the
      // same button toggles the style off again.
      const token = ++restoreToken.current;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (restoreToken.current !== token) return;
          restoreSelection(parts);
        });
      });
      return;
    }
    const next = formatPassage(docRef.current, selection.anchor, style);
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    if (next === null || next === docRef.current) return;
    editDoc(next);
  }

  // Rebuilds the browser selection from block-local offsets after the editor rewrote
  // markers. `parts` index the editor's own blocks, which the re-render preserves.
  function restoreSelection(parts: BlockSpan[]) {
    const root = descRef.current;
    if (!root || parts.length === 0) return;
    const first = parts[0];
    const last = parts[parts.length - 1];
    const startEl = root.querySelector<HTMLElement>(`[data-block-index="${first.block}"]`);
    const endEl = root.querySelector<HTMLElement>(`[data-block-index="${last.block}"]`);
    if (!startEl || !endEl) return;
    const startMap = normalizeWithMap(startEl);
    const endMap = normalizeWithMap(endEl);
    const startChar = startMap.chars[Math.min(first.from, startMap.chars.length - 1)];
    const endChar = endMap.chars[Math.max(0, Math.min(last.to - 1, endMap.chars.length - 1))];
    if (!startChar || !endChar) return;
    const range = document.createRange();
    try {
      range.setStart(startChar.node, Math.min(startChar.offset, startChar.node.data.length));
      range.setEnd(endChar.node, Math.min(endChar.node.data.length, endChar.offset + 1));
    } catch {
      return;
    }
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    const active = stylesAt(range.startContainer);
    setSelection((prev) => (prev ? { ...prev, active } : prev));
  }

  // A drag inside a rendered block is a passage; a drag across blocks stays the editor's
  // own block selection (copy/delete), but still offers per-line inline styles.
  const pickSelection = useCallback(() => {
    const root = descRef.current;
    if (!root || composer) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelection(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) {
      setSelection(null);
      return;
    }
    const blockOf = (node: Node) =>
      (node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element))?.closest(
        "[data-block-index]"
      );
    const startBlock = blockOf(range.startContainer);
    const endBlock = blockOf(range.endContainer);
    const multiLine = Boolean(startBlock && endBlock && startBlock !== endBlock);
    const { text, chars, glyphs } = normalizeWithMap(root);
    const from = indexAt(chars, glyphs, range.startContainer, range.startOffset);
    const to = indexAt(chars, glyphs, range.endContainer, range.endOffset);
    if (from == null || to == null || to <= from) {
      setSelection(null);
      return;
    }
    const raw = text.slice(from, to);
    const quote = raw.trim();
    if (!quote) {
      setSelection(null);
      return;
    }
    const start = from + (raw.length - raw.trimStart().length);
    // Block-local spans for formatting. A quote can repeat elsewhere in the document,
    // but an offset inside one known block cannot; this is what makes repeated phrases
    // and cross-line passages format in the right place.
    const parts: BlockSpan[] = [];
    if (startBlock && endBlock) {
      const blocks = Array.from(root.querySelectorAll<HTMLElement>("[data-block-index]"));
      const first = blocks.indexOf(startBlock as HTMLElement);
      const last = blocks.indexOf(endBlock as HTMLElement);
      if (first >= 0 && last >= first) {
        for (let i = first; i <= last; i++) {
          const element = blocks[i];
          const index = Number(element.getAttribute("data-block-index"));
          if (!Number.isFinite(index)) continue;
          const map = normalizeWithMap(element);
          if (map.chars.length === 0) continue;
          const partFrom =
            i === first
              ? indexAt(map.chars, map.glyphs, range.startContainer, range.startOffset)
              : 0;
          const partTo =
            i === last ? indexAt(map.chars, map.glyphs, range.endContainer, range.endOffset) : map.chars.length;
          if (partFrom === null || partTo === null || partTo <= partFrom) continue;
          parts.push({ block: index, from: partFrom, to: partTo });
        }
      }
    }
    const rect = range.getBoundingClientRect();
    // Text that belongs to a trashed task's reference is displayed as its title while
    // the markdown keeps the identifier, so remember the task it came from.
    const elementOf = (node: Node) =>
      node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element);
    const startRef = elementOf(range.startContainer)?.closest("[data-issue-ref]");
    const endRef = elementOf(range.endContainer)?.closest("[data-issue-ref]");
    const refId =
      startRef && startRef === endRef ? startRef.getAttribute("data-issue-ref") ?? undefined : undefined;
    setSelection({
      anchor: { quote: quote.slice(0, 1_000), occurrence: countBefore(text, quote, start) + 1 },
      x: Math.min(Math.max(12, rect.left), window.innerWidth - 120),
      y: Math.max(8, rect.top - 34),
      multiLine,
      refId,
      parts,
      active: stylesAt(range.startContainer),
    });
  }, [composer]);

  // Rendered text is not contenteditable: keyboard deletions and clipboard edits
  // must replace the matching Markdown, not just the selected DOM text.
  function editRenderedSelection(event: ClipboardEvent | KeyboardEvent, copiedForKeyboard = false) {
    if (!access.canEdit || (event.defaultPrevented && !copiedForKeyboard)) return;
    const keyboard = event instanceof KeyboardEvent;
    const modifier = keyboard && (event.metaKey || event.ctrlKey) && !event.altKey;
    const selectAll = modifier && event.key.toLowerCase() === "a";
    const cutWithKeyboard = modifier && !event.shiftKey && event.key.toLowerCase() === "x";
    if (keyboard && !selectAll && !cutWithKeyboard && (event.key !== "Backspace" && event.key !== "Delete" || event.metaKey || event.ctrlKey || event.altKey)) return;
    if (!keyboard && !event.clipboardData) return;
    if ((event.target as HTMLElement | null)?.closest("textarea,input,[contenteditable]")) return;
    const native = window.getSelection();
    const anchor = native?.anchorNode;
    const focus = native?.focusNode;
    const root = descRef.current;
    if (!native || native.type !== "Range" || !anchor || !focus || !root?.contains(anchor) || !root.contains(focus)) return;
    if (selectAll) {
      if (!editorRef.current) return;
      event.preventDefault();
      editorRef.current.selectAllBlocks();
      setSelection(null);
      return;
    }
    const range = native.getRangeAt(0);
    if ([anchor, focus].some((node) => (node instanceof Element ? node : node.parentElement)?.closest("[data-page-embed]"))) return;
    if (cutWithKeyboard && !copiedForKeyboard) {
      if (!navigator.clipboard) return; // Native clipboard event may still be available.
      const text = native.toString();
      const snapshot = docRef.current;
      const from = range.startOffset;
      const to = range.endOffset;
      const startNode = range.startContainer;
      const endNode = range.endContainer;
      event.preventDefault();
      void navigator.clipboard.writeText(text).then(() => {
        const selected = window.getSelection();
        const current = selected?.rangeCount ? selected.getRangeAt(0) : null;
        if (docRef.current === snapshot && selected?.toString() === text &&
            current?.startContainer === startNode && current.startOffset === from &&
            current.endContainer === endNode && current.endOffset === to) editRenderedSelection(event, true);
      }).catch(() => {});
      return;
    }
    const map = normalizeWithMap(root);
    const start = indexAt(map.chars, map.glyphs, range.startContainer, range.startOffset);
    const end = indexAt(map.chars, map.glyphs, range.endContainer, range.endOffset);
    if (start === null || end === null || start >= end) return;
    const selected = map.text.slice(start, end);
    if (!selected.trim()) return;
    const cut = !keyboard && event.type === "cut";
    const pasted = keyboard || cut ? "" : event.clipboardData?.getData("text/plain") ?? "";
    if (!keyboard && !cut && !pasted) return;
    const copied = cut ? native.toString() : "";
    const blockOf = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>("[data-block-index]");
    const block = blockOf(anchor);
    if (block && block === blockOf(focus)) {
      const local = normalizeWithMap(block);
      const from = indexAt(local.chars, local.glyphs, range.startContainer, range.startOffset);
      if (from === null) return;
      const blockIndex = Number(block.dataset.blockIndex);
      if (!pasted && local.text.trim() === selected.trim()) {
        if (!editorRef.current?.deleteWholeBlock(blockIndex)) return;
      } else if (!editorRef.current?.replaceRenderedBlock(blockIndex, local.text, {
        quote: selected,
        occurrence: countBefore(local.text, selected, from) + 1,
      }, pasted)) return;
    } else {
      if (visiblePassage(docRef.current).trim() !== map.text.trim()) return;
      const next = replacePassage(docRef.current, {
        quote: selected,
        occurrence: countBefore(map.text, selected, start) + 1,
      }, pasted, true);
      if (next === null || next === docRef.current) return;
      editDoc(next);
      root.querySelector<HTMLElement>("[data-markdown-editor]")?.focus({ preventScroll: true });
    }
    if (!keyboard && cut) event.clipboardData?.setData("text/plain", copied);
    event.preventDefault();
    native.removeAllRanges();
    setSelection(null);
  }

  useEffect(() => {
    const clipboard = (event: ClipboardEvent) => editRenderedSelection(event);
    const keydown = (event: KeyboardEvent) => editRenderedSelection(event);
    document.addEventListener("cut", clipboard);
    document.addEventListener("paste", clipboard);
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("cut", clipboard);
      document.removeEventListener("paste", clipboard);
      document.removeEventListener("keydown", keydown);
    };
  });

  // Release outside the editor still counts: dragging past the last word (or off the
  // wrapping div) is how people select a trailing line. Listening on the document also
  // catches releases over the toolbar or a pin, which must not reset the passage.
  useEffect(() => {
    const onUp = (event: Event) => {
      const target = event.target as Element | null;
      if (target?.closest("[data-overview-toolbar], [data-overview-pop], [data-overview-pin]")) {
        return;
      }
      if (!target?.closest("textarea[data-md-draft]")) setDraftSelection(null);
        pickSelection();
    };
    document.addEventListener("mouseup", onUp);
    return () => document.removeEventListener("mouseup", onUp);
  }, [pickSelection]);

  // The shortcut listener subscribes when a passage exists, but it must always run the
  // latest formatter (it closes over the document, permissions and the live selection).
  const formatAction = useRef<(style: PassageStyle) => void>(() => {});
  useEffect(() => {
    formatAction.current = applyFormat;
  });

  // ⌘B / ⌘I / ⇧⌘X / ⌘E also act on a passage picked in the rendered document, the way
  // Notion and Linear do, without having to reach for the floating toolbar. Anything in
  // the editor handles its own shortcuts (textarea draft and block range alike).
  useEffect(() => {
    if (!selection) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !access.canEdit) return;
      const style = shortcutStyle(event);
      const target = event.target as Element | null;
      const selected = window.getSelection();
      if (!style || target?.closest("input,textarea,[contenteditable='true']") ||
          selected?.isCollapsed !== false || !descRef.current?.contains(selected.anchorNode)) return;
      event.preventDefault();
      formatAction.current(style);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selection, access.canEdit]);

  // Paint existing annotations with the CSS Custom Highlight API: the markdown tree is
  // React-managed (and editable), so wrapping the text in <mark> elements would fight
  // every keystroke. The same pass parks a comment marker at each passage's top-right.
  useEffect(() => {
    const root = descRef.current;
    const wrap = wrapRef.current;
    if (!root || !wrap) return;
    const api = window as unknown as {
      CSS?: { highlights?: Map<string, unknown> };
      Highlight?: new (...ranges: Range[]) => unknown;
    };
    const highlights = api.CSS?.highlights;
    const HighlightCtor = api.Highlight;
    if (!highlights || !HighlightCtor) return;
    let frame = 0;

    let contentDirty=true;
    const paint = () => {
      if(contentDirty){contentDirty=false;
      const { text, chars } = normalizeWithMap(root);
      const unique = new Map<string, { anchor: CommentAnchor; range: Range }>();
      const nextMissing = new Set<string>();
      for (const comment of thread) {
        if (!comment.quote) continue;
        const anchor = { quote: comment.quote, occurrence: comment.occurrence };
        const key = anchorKey(anchor);
        if (unique.has(key)) continue;
        const index = nthIndexOf(text, anchor.quote, anchor.occurrence);
        if (index < 0) {
          nextMissing.add(key);
          continue;
        }
        const first = chars[index];
        const last = chars[index + anchor.quote.length - 1];
        if (!first || !last) continue;
        const range = document.createRange();
        range.setStart(first.node, first.offset);
        range.setEnd(last.node, last.offset + 1);
        unique.set(key, { anchor, range });
      }
      anchorRanges.current = [...unique.values()];
      setMissing((prev) => (setsEqual(prev, nextMissing) ? prev : nextMissing));
      }
      const wrapRect = wrap.getBoundingClientRect();
      const width = wrap.clientWidth;
      const nextPins = anchorRanges.current.map(({ anchor, range }) => {
        const rect = range.getBoundingClientRect();
        return {
          key: anchorKey(anchor),
          anchor,
          top: Math.max(0, Math.round(rect.top - wrapRect.top) - 9),
          left: Math.max(0, Math.round(Math.min(rect.right - wrapRect.left - 1, width - 21))),
        };
      });
      setPins((prev) => (samePins(prev, nextPins) ? prev : nextPins));
      if (anchorRanges.current.length === 0) {
        highlights.delete("overview-comment");
        return;
      }
      highlights.set(
        "overview-comment",
        new HighlightCtor(...anchorRanges.current.map((entry) => entry.range))
      );
    };

    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(paint);
    };
    paint();
    const observer = new MutationObserver(()=>{contentDirty=true;schedule();});
    observer.observe(root, { subtree: true, childList: true, characterData: true });
    // Widening the column (history drawer, window resize) reflows every line; the
    // markers have to follow or they float over the wrong passage.
    const resize = new ResizeObserver(schedule);
    resize.observe(wrap);
    window.addEventListener("resize", schedule);
    return () => {
      observer.disconnect();
      resize.disconnect();
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
      highlights.delete("overview-comment");
    };
  }, [thread]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setToolsHost(document.getElementById("project-header-tools"));
  }, []);

  async function postComment(anchor: CommentAnchor, mode: "new" | "reply") {
    const body = draft.trim();
    if (!body || posting) return;
    const setPostError = composer || inlineThread ? setInlineCommentError : setError;
    setPosting(true);
    setPostError(null);
    try {
      const result = await addOverviewCommentAction(workspaceId, project.id, body, anchor, mode === "reply");
      if (!result.ok) { setPostError(result.error); return; }
      setThread(result.data);
      setDraft("");
      setReplyKey(null);
      if (mode === "new") setComposer(null);
      setSelection(null);
      window.getSelection()?.removeAllRanges();
    } catch {
      setPostError("Could not save. Retry.");
    } finally {
      setPosting(false);
    }
  }

  async function editInlineComment(commentId: string, body: string) {
    setInlineCommentError(null);
    try {
      const result = await editOverviewCommentAction(workspaceId, project.id, commentId, body);
      if (!result.ok) { setInlineCommentError(result.error); return false; }
      setThread(result.data);
      return true;
    } catch {
      setInlineCommentError("Could not save. Retry.");
      return false;
    }
  }

  async function toggleOverviewReaction(commentId: string, emoji: string, inline = false) {
    const setErr = inline ? setInlineCommentError : setError;
    setErr(null);
    try {
      const result = await toggleOverviewCommentReactionAction(workspaceId, project.id, commentId, emoji);
      if (!result.ok) { setErr(result.error); return; }
      setThread(result.data);
    } catch {
      setErr("Could not save. Retry.");
    }
  }

  async function deleteComment(commentId: string, inline = false) {
    const setDeleteError = inline ? setInlineCommentError : setError;
    setDeleteError(null);
    try {
      const result = await removeOverviewCommentAction(workspaceId, project.id, commentId);
      if (!result.ok) { setDeleteError(result.error); return false; }
      setThread(result.data);
      if (inline && inlineThread && !result.data.some((comment) => comment.quote && anchorKey({quote: comment.quote, occurrence: comment.occurrence}) === inlineThread.key)) {
        setInlineThread(null);
        setReplyKey(null);
      }
      return true;
    } catch {
      setDeleteError("Could not save. Retry.");
      return false;
    }
  }

  // The Inbox reuses the same passage locator as History, without editing the source.
  useEffect(() => {
    if (!targetCommentId) { openedNotice.current = null; return; }
    if (openedNotice.current === targetCommentId) return;
    const entry = comments.find((comment) => comment.id === targetCommentId);
    if (!entry) return;
    const frame = requestAnimationFrame(() => {
      openedNotice.current = targetCommentId;
      if (entry.quote) {
        setDescriptionFolded(false);
        setHistoryJump({ kind: "comment", entry });
      } else {
        setCommentsOpen(true);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [targetCommentId, comments]);

  useEffect(() => {
    if (!targetCommentId || (!inlineThread && !commentsOpen)) return;
    const frame = requestAnimationFrame(() => targetCommentRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [targetCommentId, inlineThread, commentsOpen]);

  // Opening a History row reveals the source text without editing it.
  useEffect(() => {
    if (!historyJump || descriptionFolded) return;
    const frame = requestAnimationFrame(() => {
      if (historyJump.kind === "comment") {
        const { quote, occurrence } = historyJump.entry;
        if (!quote) return;
        const key = anchorKey({ quote, occurrence });
        const marker = [...(wrapRef.current?.querySelectorAll<HTMLButtonElement>("[data-overview-pin]") ?? [])]
          .find((node) => node.dataset.overviewPinKey === encodeURIComponent(key));
        if (!marker) return;
        setHistoryOpen(false);
        marker.scrollIntoView({ block: "center", inline: "nearest" });
        marker.focus({ preventScroll: true });
        setInlineCommentError(null);
        setReplyKey(null);
        setInlineThread({ key, trigger: marker });
        setHistoryJump(null);
      } else if (descRef.current) {
        const editableBlocks = [...descRef.current.querySelectorAll<HTMLElement>("[data-block-index]")];
        const blocks = editableBlocks.length ? editableBlocks
          : Array.from(descRef.current.firstElementChild?.children ?? []).filter((node): node is HTMLElement => node instanceof HTMLElement);
        const rendered = blocks.map((node) => ({ node, text: normalizeWithMap(node).text.trim() }));
        let repeated = false;
        for (const line of historyJump.entry.addedLines) {
          const candidate = line.trim().replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s*|\d+\.\s+)/, "")
            .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*_`]/g, "").replace(/\s+/g, " ");
          if (!candidate) continue;
          const exact = rendered.filter(({ text }) => text === candidate);
          const matches = exact.length ? exact : rendered.filter(({ text }) => (" " + text + " ").includes(" " + candidate + " "));
          if (matches.length > 1) repeated = true;
          if (matches.length !== 1) continue;
          const block = matches[0].node;
          setHistoryOpen(false);
          block.scrollIntoView({ block: "center", inline: "nearest" });
          block.animate([{ backgroundColor: "var(--color-update-bg)" }, { backgroundColor: "transparent" }], { duration: 1800 });
          setHistoryJump(null);
          return;
        }
        setHistoryJump(null);
        setHistoryJumpError(repeated ? "The changed text appears in more than one place." : "The changed text is no longer in this version.");
      }
    });
    const timeout = window.setTimeout(() => {
      if (historyJump.kind === "comment" && historyJump.entry.id === targetCommentId) setCommentsOpen(true);
      setHistoryJump(null);
      setHistoryJumpError("The quoted text has changed.");
    }, 900);
    return () => { cancelAnimationFrame(frame); window.clearTimeout(timeout); };
  }, [historyJump, descriptionFolded, pins, targetCommentId]);
  const [historyJumpError, setHistoryJumpError] = useState<string | null>(null);
  function revealHistory(entry: NonNullable<typeof historyJump>) {
    setHistoryJumpError(null);
    setDescriptionFolded(false);
    setHistoryJump(entry);
  }

  function toggleHistory() {
    const next = !historyOpen;
    setCommentsOpen(false);
    setHistoryOpen(next);
    setHistoryJumpError(null);
    closePopovers();
    // Opening the log is reading it: clear the badge and remember the moment, so edits
    // made after this point are the next unread ones.
    if (next && unseen > 0) {
      setLocalHistorySeenAt(Math.max(0, ...otherHistory));
      void markDocEditsSeenAction(workspaceId, project.id);
    }
  }

  useImperativeHandle(controlsRef, () => ({
    showComments(rows) {
      setThread(rows);
      setHistoryOpen(false);
      setCommentsOpen(true);
    },
    openComments() {
      setHistoryOpen(false);
      setCommentsOpen(true);
      setInlineThread(null);
      setReplyKey(null);
      setComposer(null);
    },
  }), []);

  async function postGeneralComment() {
    const body = draft.trim();
    if (!body || posting) return;
    setPosting(true);
    setError(null);
    const result = await addOverviewCommentAction(workspaceId, project.id, body);
    setPosting(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setThread(result.data);
    setDraft("");
  }

  async function restoreEdit(edit: OverviewDocEdit) {
    if (restoring) return;
    setRestoring(edit.id);
    setError(null);
    // Drop an unsaved keystroke so the debounce cannot land right after the restore.
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
    const result = await restoreDocEditAction(workspaceId, project.id, edit.id);
    setRestoring(null);
    setConfirmRestore(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    // The server already persisted the restored doc; update local state without a redundant save.
    if (result.data.doc !== docRef.current) {
      historyPast.current.push(docRef.current);
      if (historyPast.current.length > 200) historyPast.current.shift();
      historyFuture.current = [];
      docRef.current = result.data.doc;
      setDoc(result.data.doc);
    }
    router.refresh();
  }

  // One card per anchored passage; a null quote is legacy data and groups as t("General").
  const threads = useMemo(() => {
    const groups = new Map<string, CommentThread>();
    for (const comment of thread) {
      const anchor = comment.quote
        ? { quote: comment.quote, occurrence: comment.occurrence }
        : { quote: "", occurrence: 1 };
      const key = anchorKey(anchor);
      const group = groups.get(key);
      if (group) group.comments.push(comment);
      else groups.set(key, { anchor, comments: [comment] });
    }
    return [...groups.values()].sort((a, b) =>
      a.comments[0].createdAt.localeCompare(b.comments[0].createdAt)
    );
  }, [thread]);

  const focusedThread = inlineThread ? threads.find((group) => anchorKey(group.anchor) === inlineThread.key) : undefined;

  // Threads whose passage is gone have no marker on the page. A comment that was never
  // anchored (posted from the latest update's composer) is a plain comment, not one of these.
  const orphanThreads = useMemo(
    () =>
      threads.filter(
        ({ anchor }) => Boolean(anchor.quote) && missing.has(anchorKey(anchor))
      ),
    [threads, missing]
  );

  function threadBody(group: CommentThread) {
    const key = anchorKey(group.anchor);
    const editedAway = Boolean(group.anchor.quote) && missing.has(key);
    return (
      <div>
        {group.anchor.quote && (
          <p className="text-small leading-snug text-muted">“{group.anchor.quote}”</p>
        )}
        {editedAway && (
          <p className="mt-0.5 text-caption text-faint">{t("The highlighted text has changed.")}</p>
        )}
        <ul className={`${group.anchor.quote ? "mt-2 " : ""}space-y-2.5`}>
          {group.comments.map((comment, index) => (
            <li key={comment.id} ref={comment.id === targetCommentId ? (node) => { targetCommentRef.current = node; } : undefined}
              className={`flex items-start gap-2 ${comment.id === targetCommentId ? "rounded bg-elevated" : ""}`}>
              <AssigneeAvatar
                displayName={comment.author?.displayName ?? t("Unknown")}
                avatar={comment.author?.avatar ?? null}
                size={20}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-small font-medium text-text">
                    {comment.author?.displayName ?? t("Unknown")}
                  </span>
                  <span className="shrink-0 text-caption text-faint">
                    {timeAgo(comment.createdAt, locale)}
                  </span>
                </div>
                <p className="whitespace-pre-wrap text-small leading-relaxed text-text">
                  {comment.body}
                </p>
                {comment.reactions?.length > 0 && (
                  <ReactionBar
                    reactions={comment.reactions}
                    compact
                    onToggle={(emoji) => void toggleOverviewReaction(comment.id, emoji, false)}
                  />
                )}
                <div className="-ml-1.5 mt-0.5 flex items-center gap-1">
                  <ReactionPickerTrigger
                    compact
                    showQuickStrip={false}
                    align="left"
                    onToggle={(emoji) => void toggleOverviewReaction(comment.id, emoji, false)}
                  />
                  {index === group.comments.length - 1 && access.canComment && replyKey !== key && (
                    <button
                      type="button"
                      onClick={() => {
                        setReplyKey(key);
                        setDraft("");
                      }}
                      className="rounded px-1.5 py-0.5 text-caption text-muted transition-colors hover:bg-elevated hover:text-text"
                    >
                      {t("Reply")}
                    </button>
                  )}
                  {(access.manage || comment.author?.id === currentUserId) && (
                    <button
                      type="button"
                      onClick={() => void deleteComment(comment.id)}
                      className="rounded px-1.5 py-0.5 text-caption text-muted transition-colors hover:bg-elevated hover:text-text"
                    >
                      {t("Delete comment")}
                    </button>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
        {replyKey === key && access.canComment && (
          <div className="mt-2">
            <CommentComposer
              draft={draft}
              posting={posting}
              placeholder={t("Reply…")}
              onDraft={setDraft}
              onPost={() => void postComment(group.anchor, "reply")}
            />
          </div>
        )}
      </div>
    );
  }

  return (
    // The scroll box and the floating History/AI dock are siblings, so the dock stays in
    // the corner instead of scrolling away with the document (Linear's arrangement).
    <div className="@container relative min-h-0 min-w-0 flex-1">
      {!descriptionFolded && <OverviewOutline content={descRef} scroll={scrollRef} dockOpen={commentsOpen || historyOpen} />}
      <div ref={scrollRef} className={`@container h-full overflow-y-auto ${commentsOpen || historyOpen ? "@min-[800px]:pr-[420px]" : ""}`}>
        {/* design-final p03/01: one 760 px column, every block on the same left edge, 28 px apart;
            "On this page" sits in the 160 px beside it. */}
        <div data-reading-sheet="overview" className="relative pb-12 pl-14 pr-8 pt-7 @min-[1100px]:pr-[216px]" style={{ minHeight: descriptionFolded ? foldedScrollFloor : undefined }}>
          <div className="flex max-w-[760px] flex-col gap-8">
          {cover}
          <header className="min-w-0">
            <h1 data-testid="project-overview-title" className="m-0 flex min-w-0 items-center gap-2.5 break-words text-heading font-semibold text-text">
              <ProjectIcon color={project.color} icon={project.icon} size={22} />{project.name}
            </h1>
            {metadata}
          </header>
          {latestUpdate}
          {resources}
          <div data-testid="project-description-heading" className="relative">
            {descriptionFolded && <div aria-hidden className="pointer-events-none absolute -inset-x-1 -top-1 bottom-0 rounded-lg bg-elevated/60" />}
            <h2 className="relative m-0 mb-2 text-small font-semibold text-muted">
              <button type="button" data-testid="project-description-toggle" aria-controls={descriptionId}
                aria-expanded={!descriptionFolded} className="group/fold inline-flex items-center gap-1.5 rounded"
                onClick={() => {
                  const scroll = scrollRef.current;
                  if (scroll) toggleScrollTop.current = scroll.scrollTop;
                  if (!descriptionFolded) {
                    // When a long description collapses, preserve the scroll range already
                    // used, so the browser cannot clamp the header to a different screen position.
                    setFoldedScrollFloor(scroll && scroll.scrollTop > 0 ? scroll.scrollTop + scroll.clientHeight : undefined);
                    editorRef.current?.flush();
                    window.getSelection()?.removeAllRanges();
                    setSelection(null);
                    setDraftSelection(null);
                    setRangeSelection(null);
                  }
                  setDescriptionFolded(!descriptionFolded);
                }}>
                {t("Description")}{descriptionFolded ? <ChevronRight size={12} aria-hidden className="text-faint" /> : <ChevronDown size={12} aria-hidden className="text-faint opacity-0 transition-opacity group-hover/fold:opacity-100 group-focus-visible/fold:opacity-100" />}
              </button>
            </h2>
            {error && <div className="relative mb-2 text-small text-danger">{t(error)}</div>}
            <div id={descriptionId} className="relative">
              {/* The preview clips the same body instead of re-rendering it with
                  the standalone reader's different block spacing. */}
              <FadedPreview folded={descriptionFolded} height={104}>
                <div className="relative flex items-start gap-6">
                  <div ref={wrapRef} className={`relative min-w-0 flex-1 ${access.canEdit ? "-ml-2" : ""}`}>
                    <div
                      ref={descRef}
                      data-overview-typography
                      data-overview-selection={selection || draftSelection || rangeSelection ? "" : undefined}
                      className="min-w-0"
                      onMouseDown={() => {
                        restoreToken.current += 1;
                        setSelection(null);
                        setDraftSelection(null);
                        setSpacingMenu(null);
                      }}
                    >
                      {access.canEdit ? (
                        <MarkdownEditor
                          ref={editorRef}
                          value={doc}
                          reserveTrailingSpace={!descriptionFolded}
                          overviewSpacing={paragraphSpacing}
                          allowStandaloneBulletIndent
                          onChange={editDoc}
                          onTextSelection={setDraftSelection}
                          onBlockSelection={setRangeSelection}
                          onUndo={undoDoc}
                          onRedo={redoDoc}
                          placeholder={t("Add a description…")}
                          inputLabel={t("Description")}
                          issues={issueContext}
                          pages={pageContext}
                        />
                      ) : doc.trim() ? (
                        <Markdown
                          source={doc}
                          issues={issueContext}
                          pages={pageContext}
                          storageId={`project:${project.id}`}
                          preserveStandaloneBulletShape
                          overviewSpacing={paragraphSpacing}
                        />
                      ) : (
                        <p className="text-body text-faint">{t("Nothing has been written here yet.")}</p>
                      )}
                    </div>

                    {!descriptionFolded && pins.map((pin) => {
                      const count = threads.find((group) => anchorKey(group.anchor) === pin.key)
                        ?.comments.length ?? 0;
                      return (
                        <button
                          key={pin.key}
                          type="button"
                          data-overview-pin
                          data-overview-pin-key={encodeURIComponent(pin.key)}
                          aria-label={t("Open comments")}
                          title={t(count === 1 ? "{count} comment" : "{count} comments", { count })}
                          onClick={(event) => {
                            const trigger = event.currentTarget;
                            setInlineCommentError(null);
                            setInlineThread((current) => current?.key === pin.key ? null : { key: pin.key, trigger });
                            setCommentsOpen(false);
                            setHistoryOpen(false);
                            setReplyKey(null);
                            setDraft("");
                            setComposer(null);
                          }}
                          style={{ top: pin.top, left: pin.left }}
                          className="absolute z-20 flex h-[22px] min-w-[22px] items-center justify-center gap-0.5 rounded-full border border-[#ecd28a] bg-[#fdf3c7] px-1 text-caption font-medium text-[#8a6d1a] shadow-[0_1px_2px_rgba(0,0,0,0.08)] transition-colors hover:border-[#d9b64e] hover:bg-[#fbeaa9]"
                        >
                          <MessageSquare size={11} />
                          {count > 1 && <span>{count}</span>}
                        </button>
                      );
                    })}

                  </div>

                </div>
              </FadedPreview>
              {!descriptionFolded && aiPanel && aiPanel.kind === "document" && (
                <AiEditPanel
                  inline
                  placeholder={t("Edit this document with AI")}
                  workspaceId={workspaceId}
                  x={aiPanel.x}
                  y={aiPanel.y}
                  target={{
                    mode: "document",
                    text: aiPanel.text,
                    context: aiPanel.context,
                    allowTasks: false,
                    allowContinue: true,
                    acceptLabel: t("Replace document"),
                  }}
                  onClose={() => setAiPanel(null)}
                  onAccept={acceptAi}
                />
              )}
            </div>

          </div>
          </div>
          {(selection || draftSelection || rangeSelection || spacingMenu) && (
            <MarkdownSelectionToolbar editorRoot={descRef} keepAnchor={!!spacingMenu} selectionKey={draftSelection ?? rangeSelection ?? selection}
              data-overview-toolbar role="toolbar" aria-label={t("Selection formatting")}
              onMouseDown={(event) => {
                if (!(event.target as HTMLElement).closest("input,select")) event.preventDefault();
              }}
              className={`fixed z-40 ${SELECTION_TOOLBAR_CLASS}`}
            >
              {access.canEdit && (
                <>
                  <SelectionFormatActions onFormat={applyFormat} onTurn={turnOverviewSelection}
                    onLink={!rangeSelection && !selection?.multiLine ? openSelectionLink : undefined}
                    active={(style) => selection?.active?.includes(style) ?? false} />
                  <SelectionTool label={locale === "zh" ? "行距与段距" : "Line and paragraph spacing"} expanded={!!spacingMenu} onClick={() => {
                    if (spacingMenu) { setSpacingMenu(null); return; }
                    const keys = editorRef.current?.paragraphSpacingKeys(selection?.parts?.map((p) => p.block)) ?? [];
                    if (keys.length) {
                      setSpacingError(false);
                      setSpacingMenu({ keys, value: paragraphSpacing[keys[0]] ?? { line: 1.5, before: 0, after: 0 } });
                    }
                  }}><span aria-hidden>↕</span></SelectionTool>
                  <span className="mx-0.5 h-3.5 w-px bg-border" aria-hidden />
                </>
              )}
              {!(selection?.multiLine || rangeSelection) && (
                <SelectionTool label={t("Create task from selection")} onClick={() => {
                  if (selection) taskFromSelection(selection.anchor, doc, selection.refId);
                  else taskFromDraft();
                }}><SquareArrowOutUpRight size={14} /></SelectionTool>
              )}
              {access.canEdit && aiReady && <SelectionTool label={t("Edit with AI")} onClick={openAiForSelection}><MousePointer2 size={14} /></SelectionTool>}
              {access.canComment && !(selection?.multiLine || rangeSelection) && (
                <SelectionTool label={t("Comment on selection")} onClick={() => {
                  if (selection) openComposer(selection.anchor, selection.x, selection.y);
                  else commentOnDraft();
                }}><MessageSquare size={14} /></SelectionTool>
              )}
              {spacingMenu && <form className="flex w-full flex-wrap items-end gap-2 border-t border-border p-1.5"
                onSubmit={(event) => { event.preventDefault(); void applySpacing(spacingMenu.value); }}
                onKeyDown={(event) => { if (event.key === "Escape") setSpacingMenu(null); }}>
                <label className="grid gap-0.5 text-small">
                  {locale === "zh" ? "行距" : "Line spacing"}
                  <select className="rounded border border-border bg-surface px-1" value={spacingMenu.value.line}
                    onChange={(event) => setSpacingMenu({ ...spacingMenu, value: { ...spacingMenu.value, line: Number(event.target.value) } })}>
                    {OVERVIEW_LINE_HEIGHTS.map((n) => <option key={n} value={n}>{n}×</option>)}
                  </select>
                </label>
                {(["before", "after"] as const).map((side) => <label key={side} className="grid gap-0.5 text-small">
                  {locale === "zh" ? (side === "before" ? "段前 (pt)" : "段后 (pt)") : (side === "before" ? "Before (pt)" : "After (pt)")}
                  <input type="number" min={0} max={48} step={0.5} className="w-16 rounded border border-border bg-surface px-1"
                    value={spacingMenu.value[side]} onChange={(event) => setSpacingMenu({ ...spacingMenu, value: { ...spacingMenu.value, [side]: Number(event.target.value) } })} />
                </label>)}
                <button disabled={spacingSaving} className="rounded px-2 py-0.5 text-small hover:bg-elevated" type="submit">{t("Apply")}</button>
                <button disabled={spacingSaving} className="rounded px-2 py-0.5 text-small hover:bg-elevated" type="button" onClick={() => void applySpacing(null)}>{t("Reset")}</button>
                {spacingError && <span role="alert" className="text-small">{locale === "zh" ? "未能保存间距，请重试。" : "Could not save spacing. Retry."}</span>}
              </form>}
            </MarkdownSelectionToolbar>
          )}

          {selectionLink && (
            <form data-overview-pop role="dialog" aria-label={t("Add link")}
              onSubmit={(event) => { event.preventDefault(); saveSelectionLink(); }}
              onKeyDown={(event) => { if (event.key === "Escape") setSelectionLink(null); }}
              style={{ left: Math.min(selectionLink.x, Math.max(8, window.innerWidth - 320)), top: selectionLink.y }}
              className="fixed z-50 w-[310px] max-w-[calc(100vw-16px)] rounded-lg border border-border bg-overlay p-2 shadow-xl">
              <div className="flex items-center gap-1">
                <input type="text" autoFocus value={linkAddress} onChange={(event) => { setLinkAddress(event.target.value); setLinkError(null); }}
                  placeholder="https://" aria-label={t("Link")} className="min-w-0 flex-1 rounded border border-border px-2 py-1 text-small outline-none" />
                <button type="submit" className="rounded bg-elevated px-2 py-1 text-small hover:bg-active">{t("Apply")}</button>
                <SelectionTool label={t("Close")} onClick={() => setSelectionLink(null)}><X size={14} /></SelectionTool>
              </div>
              {linkError && <p role="alert" className="mt-1 text-caption text-danger">{t(linkError)}</p>}
            </form>
          )}

          {aiPanel && aiPanel.kind === "selection" && (
            <AiEditPanel
              workspaceId={workspaceId}
              x={aiPanel.x}
              y={aiPanel.y}
              target={{
                mode: "selection",
                text: aiPanel.text,
                context: aiPanel.context,
                allowTasks: true,
                allowContinue: false,
                acceptLabel: t("Replace"),
              }}
              onClose={() => setAiPanel(null)}
              onAccept={acceptAi}
              onTasks={openAiTasks}
            />
          )}

          {aiTasks && (
            <AiTaskDialog
              workspaceId={workspaceId}
              projectId={project.id}
              initialPrompt={aiTasks.prompt}
              context={aiTasks.context}
              onClose={() => setAiTasks(null)}
            />
          )}

          {inlineThread && focusedThread && (
            <FloatingPanel rect={() => inlineThread.trigger.getBoundingClientRect()}
              context={inlineThread.trigger} testId="overview-inline-comment"
              className={INLINE_COMMENT_FRAME}>
              <InlineCommentCard error={inlineCommentError} onClose={() => { setInlineThread(null); setReplyKey(null); }}
                onReply={access.canComment ? () => { setReplyKey(inlineThread.key); setDraft(""); } : undefined}
                composer={access.canComment && replyKey === inlineThread.key ? <CommentComposer
                  draft={draft} posting={posting} placeholder={t("Reply…")} onDraft={setDraft}
                  onPost={() => void postComment(focusedThread.anchor, "reply")}
                /> : undefined}>
                {focusedThread.comments.map((comment) => <div key={comment.id}
                  ref={comment.id === targetCommentId ? (node) => { targetCommentRef.current = node; } : undefined}
                  className={comment.id === targetCommentId ? "rounded bg-elevated" : undefined}>
                  <InlineCommentLine author={comment.author?.displayName}
                  createdAt={comment.createdAt} body={comment.body}
                  reactions={comment.reactions}
                  onToggleReaction={(emoji) => void toggleOverviewReaction(comment.id, emoji, true)}
                  onDelete={access.manage || comment.author?.id === currentUserId ? () => deleteComment(comment.id, true) : undefined}
                  onEdit={access.canComment && comment.author?.id === currentUserId
                    ? (body) => editInlineComment(comment.id, body) : undefined}>
                  <p className="whitespace-pre-wrap">{comment.body}</p>
                </InlineCommentLine></div>)}
              </InlineCommentCard>
            </FloatingPanel>
          )}

          {composer && access.canComment && (
            <FloatingPanel rect={()=>new DOMRect(composer.x,composer.y,0,0)}
              className={INLINE_COMMENT_FRAME} initialFocus="textarea" testId="overview-inline-comment">
              <InlineCommentCard error={inlineCommentError} onClose={() => setComposer(null)}
                composer={<CommentComposer
                  draft={draft}
                  posting={posting}
                  placeholder={t("Leave a comment…")}
                  onDraft={setDraft}
                  onPost={() => void postComment(composer.anchor, "new")}
                />}
              />
            </FloatingPanel>
          )}

        </div>
      </div>
      {historyOpen && (
        <aside data-overview-history className="absolute inset-y-0 right-0 z-30 flex w-full flex-col border-l border-border bg-bg @min-[800px]:w-[420px]">
          <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
            <h2 className="text-body font-semibold text-text">{t("Document history")}</h2>
            <span className="text-caption text-faint">
              {t(historyRows.length === 1 ? "{count} change" : "{count} changes", { count: historyRows.length })}
            </span>
            <button
              type="button"
              aria-label={t("Close history")}
              onClick={() => setHistoryOpen(false)}
              className="ml-auto rounded p-1 text-faint transition-colors hover:bg-elevated hover:text-text"
            >
              <X size={14} />
            </button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {historyJumpError && <p role="status" className="mb-2 text-small text-faint">{t(historyJumpError)}</p>}
            {historyRows.length === 0 ? (
              <p className="text-small text-faint">
                {t("No changes yet. Edits to this document will show up here.")}
              </p>
            ) : (
              <ul className="space-y-3">
                {historyRows.map((item) => {
                  if (item.kind === "comment") {
                    const comment = item.entry;
                    return <li key={comment.id} className="rounded-lg border border-border">
                      <button type="button" data-history-source-comment={comment.id} onClick={() => revealHistory(item)}
                        className="block w-full rounded-lg px-2.5 py-2 text-left hover:bg-elevated">
                        <span className="flex items-center gap-1.5 text-small text-text">
                          <MessageSquare size={13} aria-hidden />
                          <span className="font-medium">{comment.author?.displayName ?? t("Unknown")}</span>
                          <span className="text-caption text-faint">{timeAgo(comment.createdAt, locale)}</span>
                        </span>
                        <span className="mt-1 block truncate border-l-2 border-border-strong pl-2 text-caption text-muted">{comment.quote}</span>
                        <span className="mt-1 block whitespace-pre-wrap break-words text-small text-text">{comment.body}</span>
                      </button>
                    </li>;
                  }
                  const edit = item.entry;
                  return (
                  <li key={edit.id} className={`rounded-lg border border-border px-2.5 py-2 ${confirmRestore === edit.id ? "bg-elevated" : ""}`}>
                    <div className="flex items-start gap-2">
                      <AssigneeAvatar
                        displayName={edit.author?.displayName ?? t("Unknown")}
                        avatar={edit.author?.avatar ?? null}
                        size={20}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-small font-medium text-text">
                            {edit.author?.displayName ?? t("Unknown")}
                          </span>
                          <span className="shrink-0 text-caption text-faint">
                            {timeAgo(edit.createdAt, locale)}
                          </span>
                          <span className="ml-auto shrink-0 text-caption">
                            {edit.added > 0 && (
                              <span className="text-[#2da44e]">+{edit.added} </span>
                            )}
                            {edit.removed > 0 && (
                              <span className="text-danger">−{edit.removed}</span>
                            )}
                            {edit.added === 0 && edit.removed === 0 && (
                              <span className="text-faint">no text change</span>
                            )}
                          </span>
                        </div>

                        {(edit.removedLines.length > 0 || edit.addedLines.length > 0) && (
                          <div className="mt-1.5 space-y-0.5 rounded-md border border-border/70 bg-surface/60 px-1.5 py-1 font-mono text-caption leading-relaxed">
                            {edit.removedLines.map((line, i) => (
                              <div key={`r${i}`} className="flex gap-1.5 text-danger">
                                <span className="select-none opacity-70">−</span>
                                <span
                                  className="min-w-0 flex-1 truncate"
                                  title={line}
                                >
                                  {line.trim() === "" ? "⏎" : line}
                                </span>
                              </div>
                            ))}
                            {edit.addedLines.map((line, i) => (
                              <div
                                key={`a${i}`}
                                className="flex gap-1.5 text-[#2da44e]"
                              >
                                <span className="select-none opacity-70">+</span>
                                <span
                                  className="min-w-0 flex-1 truncate"
                                  title={line}
                                >
                                  {line.trim() === "" ? "⏎" : line}
                                </span>
                              </div>
                            ))}
                            {(edit.added > edit.addedLines.length ||
                              edit.removed > edit.removedLines.length) && (
                              <div className="pt-0.5 text-caption text-faint">
                                …and more
                              </div>
                            )}
                          </div>
                        )}

                        {edit.addedLines.length > 0 && <button type="button" data-history-source-edit={edit.id}
                          onClick={() => revealHistory(item)} className="mt-1.5 rounded px-1.5 py-0.5 text-caption text-muted hover:bg-elevated hover:text-text">
                          {t("Go to change")}
                        </button>}
                        {access.canEdit && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-2">
                            {confirmRestore === edit.id ? (
                              <>
                                <button
                                  type="button"
                                  disabled={restoring === edit.id}
                                  onClick={() => void restoreEdit(edit)}
                                  className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small bg-accent font-medium text-white disabled:opacity-50 hover:bg-accent-hover"
                                >
                                  {restoring === edit.id ? t("Restoring…") : t("Confirm restore")}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRestore(null)}
                                  className="rounded px-1.5 py-0.5 text-caption text-muted transition-colors hover:bg-elevated hover:text-text"
                                >
                                  {t("Cancel")}
                                </button>
                                <span className="text-caption text-faint">
                                  {t("Replaces the current document")}
                                </span>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmRestore(edit.id)}
                                title={t("Restore the document to how it was before this change")}
                                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border transition-colors bg-bg text-text hover:bg-active"
                              >
                                <RotateCcw size={11} /> {t("Restore")}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>
      )}
      {commentsOpen && (
        <aside data-overview-comments className="absolute inset-y-0 right-0 z-30 flex w-full flex-col border-l border-border bg-bg @min-[800px]:w-[420px]">
          <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
            <h2 className="text-body font-semibold text-text">{t("Comments")}</h2>
            <button
              type="button"
              aria-label={t("Close comments")}
              onClick={() => setCommentsOpen(false)}
              className="ml-auto rounded p-1 text-faint transition-colors hover:bg-elevated hover:text-text"
            >
              <X size={14} />
            </button>
          </header>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
            {threads.length === 0 && <p className="text-small text-faint">{t("No comments yet.")}</p>}
            {threads.filter((group) => !orphanThreads.includes(group)).map((group) => (
              <div
                key={anchorKey(group.anchor)}
                data-comment-thread={anchorKey(group.anchor)}
                className="rounded-lg border border-border p-2.5"
              >
                {threadBody(group)}
              </div>
            ))}
            {orphanThreads.length > 0 && <p className="pt-2 text-small text-faint">{t("Comments on changed text")}</p>}
            {orphanThreads.map((group) => (
              <div
                key={anchorKey(group.anchor)}
                data-comment-thread={anchorKey(group.anchor)}
                className="rounded-lg border border-border p-2.5"
              >
                {threadBody(group)}
              </div>
            ))}
          </div>
          {access.canComment && !replyKey && !composer && (
            <div className="shrink-0 border-t border-border p-3">
              <CommentComposer
                draft={draft}
                posting={posting}
                placeholder={t("Leave a comment…")}
                onDraft={setDraft}
                onPost={() => void postGeneralComment()}
              />
            </div>
          )}
        </aside>
      )}
      {toolsHost && createPortal(
        <>
          <button
            type="button"
            onClick={toggleHistory}
            aria-label={t("Document history")}
            aria-description={unseen && !historyOpen ? t("{count} unread updates", { count: unseen }) : undefined}
            aria-pressed={historyOpen}
            title={t("Document history")}
            className={`relative ${HEADER_TOOL} ${historyOpen ? "bg-elevated text-text" : ""}`}
          >
            <History size={15} />
            <HistoryUpdatesBadge count={historyOpen ? 0 : unseen} />
          </button>
          {aiReady && access.canEdit && (
            <button
              type="button"
              onClick={(event) => openAiForDocument(event.currentTarget)}
              aria-label={t("Edit with AI")}
              title={t("Edit this document with AI")}
              className={HEADER_TOOL}
            >
              <Sparkles size={15} />
            </button>
          )}
        </>,
        toolsHost,
      )}
    </div>
  );
}
