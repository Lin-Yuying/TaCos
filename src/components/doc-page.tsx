"use client";
import { ICON_BTN, READING_PAGE_STYLE } from "@/lib/page-chrome";
import { SafeImage } from "./safe-image";

import { useMatchingDetailSource } from "@/components/detail-navigation";
import { useScrollMemory } from "@/lib/ui/scroll-memory";
import { DocFindBar, DocumentTools } from "@/components/document-tools";
import { MoveDocument } from "@/components/ui/move-document";
import { Modal } from "@/components/ui/modal";
import { useStoredJson } from "@/lib/use-stored-json";
import Link from "next/link";
import type { Editor } from "@tiptap/react";
import { documentMarkdown, markdownToDocument } from "@/lib/editor/document-markdown";
import { useDraft } from "@/lib/ui/draft-store";
import { useRouter,useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  History,
  FileText,
  Maximize2,
  Minimize2,
  Link2,
  Trash2,
  Plus,
  Sparkles,
  Image as ImageIcon,
  X,
  ArrowLeft,
  ChevronRight,
  MessageSquare,
} from "lucide-react";
import { Menu, MenuItem } from "@/components/menu";
import { EmojiPickerPanel } from "@/components/ui/emoji-picker";
import type { PageContext, PageRefEntry } from "@/components/markdown";
import {
  DocumentEditor,
  type DocumentEditorHandle,
  type DocCommentPlacement,
  type EditorAnchor,
  type OutsideEdit,
} from "@/components/document-editor";
import { useDocCollab } from "@/components/use-doc-collab";
import { DocCommentsPanel } from "@/components/doc-comments";
import { FloatingPanel } from "@/components/ui/suggestion-menu";
import { INLINE_COMMENT_FRAME } from "@/components/ui/inline-comment-card";
import { DocLinksPanel } from "@/components/doc-links";
import { DocOutlineColumn, DocOutlinePanel } from "@/components/doc-outline";
import type { PageByline } from "@/lib/page-links";
import { AgentFace } from "@/components/team-view";
import { editedWords } from "@/components/docs-index";
import { ProjectIcon } from "@/components/icons";
import { DocReadersMenu, DocShareMenu } from "@/components/doc-share";
import { WatchControl } from "@/components/watch-control";
import { AssigneeAvatar } from "@/components/issue-table";
import { AiEditPanel, AiTaskDialog } from "@/components/ai-assist";
import { DiffLines, DocUpdatesPanel } from "@/components/doc-updates";
import { HistoryUpdatesBadge } from "@/components/ui/history-updates-badge";
import { LIVE_EVENT } from "@/components/live-refresh";
import { useHistoryUnread, type HistoryUpdate } from "@/lib/ui/use-history-unread";
import { useUI } from "@/components/ui-context";
import { entityHref } from "@/lib/ui/entity-actions";
import {
  addPageCommentAction,
  deletePageAction,
  listPageCommentsAction,
  listPageVersionsAction,
  recordPageReadAction,
  removePageCommentAction,
  restorePageAction,
  savePageDocAction,
  setPageAgentReadableAction,
  setPageCommentResolvedAction,
  setPageCoverAction,
  setPageSharedAction,
  togglePageFavoriteAction,
  updatePageAction,
} from "@/app/pages-actions";
import { announceDocsDeleted } from "@/components/tab-events";
import type { DocAnchor } from "@/lib/doc-anchor";
import { docOutline } from "@/lib/doc-outline";
import { levelAllows, type PageLevel } from "@/lib/page-level";
import type { Member } from "@/lib/issues";
import type { PageComment } from "@/lib/page-comments";
import type { DocPage, PageAuthor, PageRef, PageSummary, PageVersion, PageVersionChange } from "@/lib/pages";
import { DocMentionWarning } from "@/components/doc-mention-warning";
import { useLocale, useT } from "@/components/i18n-context";
import { mentionedMembersWithoutAccess } from "@/lib/mentions";
import { pageReferences } from "@/lib/markdown";

const ICONS = ["📄", "📘", "📝", "🗂️", "🧭", "🚀", "🧪", "🌱", "🍅", "✨", "🐙", "🔭"];

// A subpage is only listed above the text while the text does not mention it. Once a
// `[[Page]]` line exists that line is where the subpage sits, so moving the line moves
// the subpage; deleting the line puts it back in the list.
/** design-final p09/02: 680px of text (the "Narrow" reading width) with 40px either side. */
const READING_DEFAULT = 680;
const READING_PAD = 40;

function placedPageKeys(doc: string): Set<string> {
  const keys = new Set<string>();
  for (const reference of pageReferences(doc)) {
    const title = reference.title.trim().toLowerCase();
    if (title) keys.add(title);
    const id = reference.pageId?.trim();
    if (id) keys.add(id);
  }
  return keys;
}

function pageHistoryUpdates(versions: readonly PageVersion[]): HistoryUpdate[] {
  return versions.filter((version) => version.reason !== "unsaved").map((version) => ({
    actorId: version.actor?.id, at: version.updatedAt,
  }));
}

export function DocPageView({
  workspaceId,
  page,
  author,
  level,
  ancestors,
  favorite: initialFavorite,
  byline,
  isOwner,
  viewerId,
  subpages,
  ctx,
  onClose,
  onOpenPage,
  onDeleted,
  expanded,
  onToggleExpanded,
}: {
  workspaceId: string;
  page: DocPage;
  author?: PageAuthor | null;
  level: PageLevel;
  ancestors: PageRef[];
  favorite: boolean;
  /** design-final p09/02: last editor, project and backlinks for the line under the title. */
  byline?: PageByline;
  isOwner: boolean;
  viewerId: string;
  subpages: PageSummary[];
  ctx: PageContext;
  refs: PageRefEntry[];
  // Set when the page sits in the side pane instead of its own tab: the header gains a
  // close button, and page references swap the pane's content instead of navigating.
  onClose?: () => void;
  onOpenPage?: (id: string) => void;
  // Same controls as a task's pane, in the same order: delete, expand, close.
  expanded?: boolean;
  onToggleExpanded?: () => void;
  // A page deleted from the pane must close it, but the event that drops dead tabs
  // would also navigate away from the page the pane is sitting beside.
  onDeleted?: (pageIds: string[]) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const params=useSearchParams(),requestedComment=params.get("comment"),requestedHeading=params.get("heading");
  const { aiReady, confirm, scope, openIssue, toast } = useUI();
  const [readingWidth, setReadingWidth] = useStoredJson<number | null>(`tacos.document.reading-width.${scope}`, READING_DEFAULT);
  const [lastReadingWidth, setLastReadingWidth] = useStoredJson<number | null>(`tacos.document.last-reading-width.${scope}`, null);
  const [proposal,setProposal]=useState<{before:string;after:string}|null>(null);
  const editorRef = useRef<Editor | null>(null);
  const [activeEditor,setActiveEditor]=useState<Editor|null>(null);
  const [finding,setFinding]=useState(false),[moving,setMoving]=useState(false),[aiTasks,setAiTasks]=useState(false);
  const [preview,setPreview]=useState<PageVersionChange|null>(null);
  const markdown = useMemo(() => documentMarkdown(), []);
  const [recovery, setRecovery] = useDraft<{body:string;revision:number;token:string}|null>("document",page.id,null);
  const recoveryRef = useRef(recovery); recoveryRef.current = recovery;
  const [favorite, setFavorite] = useState(initialFavorite);
  const [cover, setCover] = useState(page.cover);
  const [uploading, setUploading] = useState(0);
  const coverInput = useRef<HTMLInputElement>(null);
  const canEdit = level === "edit";
  const canComment = levelAllows(level, "comment");
  const [title, setTitle] = useState(page.title);
  const [icon, setIcon] = useState(page.icon);
  const [shared, setShared] = useState(page.shared);
  const [agentReadable, setAgentReadable] = useState(page.agentReadable);
  const [doc, setDoc] = useState(page.doc);

  useEffect(() => {
    setAgentReadable(page.agentReadable);
  }, [page.agentReadable]);

  useEffect(() => {
    void recordPageReadAction(workspaceId, page.id).catch(() => {});
  }, [workspaceId, page.id]);
  const contentRef = useRef(doc); contentRef.current = doc;
  const subpageEditorRef = useRef<DocumentEditorHandle>(null);
  const [editorReady, setEditorReady] = useState(false);
  const attachEditor = useCallback((editor: DocumentEditorHandle | null) => {
    subpageEditorRef.current = editor;
    setEditorReady(Boolean(editor));
  }, []);
  const [aiPanel, setAiPanel] = useState<{ x: number; y: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [side, setSide] = useState<"updates" | "comments" | "links" | "outline" | null>(null);
  const [historyUpdates, setHistoryUpdates] = useState<HistoryUpdate[]>([]);
  const { count: unreadHistory, markRead: markHistoryRead } =
    useHistoryUnread(scope, "document", page.id, viewerId, historyUpdates);
  const viewedHistory = useCallback((versions: PageVersion[]) => {
    const updates = pageHistoryUpdates(versions);
    setHistoryUpdates(updates);
    markHistoryRead(updates);
  }, [markHistoryRead]);
  useEffect(() => {
    let live = true;
    let running = false;
    let queued = false;
    async function loadHistoryIndex() {
      if (!live) return;
      if (running) { queued = true; return; }
      running = true;
      try {
        const result = await listPageVersionsAction(workspaceId, page.id);
        if (live && result.ok) setHistoryUpdates(pageHistoryUpdates(result.data));
      } catch { /* The Updates panel still reports loading errors if opened. */ }
      finally {
        running = false;
        if (queued) { queued = false; void loadHistoryIndex(); }
      }
    }
    function onLive(event: Event) {
      const domains = (event as CustomEvent<{ domains?: string[] | null }>).detail?.domains;
      if (!domains || domains.includes("documents") || domains.includes("permissions")) void loadHistoryIndex();
    }
    void loadHistoryIndex();
    window.addEventListener(LIVE_EVENT, onLive);
    return () => { live = false; window.removeEventListener(LIVE_EVENT, onLive); };
  }, [workspaceId, page.id]);

  const [comments, setComments] = useState<PageComment[]>([]);
  const mergeComments=(patch:PageComment[],bodyOnly=false)=>setComments(previous=>{const byId=new Map(previous.map(row=>[row.id,row]));for(const row of patch){const current=byId.get(row.id);if(bodyOnly){if(current&&current.editedAt===row.editedAt&&current.deletedAt===row.deletedAt)byId.set(row.id,{...current,body:row.body,bodyLoaded:true});}else byId.set(row.id,row);}return [...byId.values()].sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id));});
  const refreshCommentIndex=(index:PageComment[])=>setComments(previous=>{const old=new Map(previous.map(row=>[row.id,row]));return index.map(row=>{const cached=old.get(row.id);return cached&&cached.editedAt===row.editedAt&&cached.deletedAt===row.deletedAt?{...row,body:cached.body,bodyLoaded:cached.bodyLoaded}:row;});});
  const [members, setMembers] = useState<Member[]>([]);
  const [located, setLocated] = useState<Set<string>>(new Set());
  const [draftAnchor, setDraftAnchor] = useDraft<DocAnchor | null>("document-comment-anchor",page.id,null);
  const [inlineComment, setInlineComment] = useState<{
    placement: DocCommentPlacement;
    anchor?: DocAnchor;
    id?: string;
  } | null>(null);
  const [activeComment, setActiveComment] = useState<string | null>(null);
  const [commentsLoading,setCommentsLoading]=useState(true),[commentsError,setCommentsError]=useState<string|null>(null);
  const commentRunning=useRef(false);
  const [commentBusy, setCommentBusy] = useState(false);
  const [conflict, setConflict] = useState<{ doc: string; revision: number; by: string | null } | null>(null);
  const collab = useDocCollab(workspaceId, page.id);
  const sharing = collab.status === "live" || collab.status === "reconnecting";
  const canEditBody = canEdit && collab.status !== "connecting";
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Saves run one at a time: each one names the revision the one before it produced.
  const revision = useRef(page.revision);
  const saves = useRef<Promise<void>>(Promise.resolve());
  const conflicted = useRef(false);
  const [saving, setSaving] = useState(false);

  function flushDoc() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (conflicted.current) return;
    const next = pending.current;
    const token = recoveryRef.current?.token;
    pending.current = null;
    if (next === null) return;
    setSaving(true);
    saves.current = saves.current.then(async () => {
      if (conflicted.current) return;
      const result = await savePageDocAction(workspaceId, page.id, next, revision.current).catch(() => null);
      setSaving(pending.current !== null);
      if (!result || !result.ok) { if (contentRef.current === next) pending.current ??= next; setError(result && !result.ok ? result.error : "Could not save. Retry."); }
      else if (result.data.kind === "saved") {
        revision.current = result.data.revision;
        const confirmed = contentRef.current === next && pending.current === null;
        if (confirmed) {setRecovery((current)=>current?.token === token ? null : current);setError(null);}
      } else {
        // Hold the text: newer typing wins over it, and leaving the page still keeps it.
        pending.current ??= next;
        conflicted.current = true;
        setConflict(result.data);
      }
    });
  }

  function keepMine() {
    if (!conflict) return;
    revision.current = conflict.revision;
    conflicted.current = false;
    setConflict(null);
    pending.current = doc;
    flushDoc();
  }

  async function useTheirs() {
    if (!conflict) return;
    if (!(await confirm(t("Discard your unsaved text?"), { action: t("Discard") }))) return;
    revision.current = conflict.revision;
    conflicted.current = false;
    pending.current = null;
    setRecovery(null);
    setDoc(conflict.doc);
    setConflict(null);
  }

  // Typing schedules a write; the unmount path writes whatever is still pending so
  // leaving the page never costs the last keystrokes.
  const outsideEdit = useRef<((edit: OutsideEdit) => void) | null>(null);

  function editDoc(next: string) {
    setDoc(next);
    contentRef.current = next;
    // The socket stores a shared document.
    if (sharing) return;
    pending.current = next;
    const snapshot = {body:next,revision:revision.current,token:crypto.randomUUID()};
    recoveryRef.current = snapshot; setRecovery(snapshot);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flushDoc, 700);
  }

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      const next = pending.current;
      const token = recoveryRef.current?.token;
      pending.current = null;
      if (next === null) return;
      saves.current = saves.current.then(async () => {
        const result = await savePageDocAction(workspaceId, page.id, next, revision.current, { keepOnConflict: true }).catch(() => null);
        if (result?.ok && result.data.kind === "saved") setRecovery((current)=>current?.token === token ? null : current);
      });
    },
    [workspaceId, page.id]
  );

  // Text not saved yet belongs in the history before a restore replaces it.
  async function beforeRestore() {
    if (!canEditBody) throw new Error("Save or synchronize your current text before restoring a version");
    flushDoc();
    await saves.current;
    if (pending.current !== null || conflicted.current || sharing && collab.provider.hasUnsyncedChanges) throw new Error("Save or synchronize your current text before restoring a version");
  }

  function restored(next: DocPage) {
    revision.current = next.revision;
    conflicted.current = false;
    pending.current = null;
    setConflict(null);
    // A shared document already took the restored text from the server.
    if (!sharing) setDoc(next.doc);
    setTitle(next.title);
    router.refresh();
  }

  useEffect(() => {
    let live = true;
    void listPageCommentsAction(workspaceId, page.id).then((result) => {
      if (!live) return;
      setCommentsLoading(false);
      if (!result.ok) {setCommentsError(result.error);return;}
      setCommentsError(null);refreshCommentIndex(result.data.comments);
      setMembers(result.data.members);
      if(requestedComment&&result.data.comments.some(comment=>comment.id===requestedComment)){setActiveComment(requestedComment);setSide("comments");}
    });
    return () => {
      live = false;
    };
  }, [workspaceId, page.id,requestedComment]);

  const inlineRows = useMemo(() => {
    if (!inlineComment?.id) return [];
    const root = comments.find((row) => row.id === inlineComment.id);
    if (!root) return [];
    const ids = new Set(comments.filter(row => !row.parentId && row.quote === root.quote &&
      row.prefix === root.prefix && row.suffix === root.suffix).map(row => row.id));
    // Comments are in creation order, so parents precede their replies.
    for (const row of comments) if (row.parentId && ids.has(row.parentId)) ids.add(row.id);
    return comments.filter((row) => ids.has(row.id));
  }, [comments, inlineComment?.id]);

  function closeInlineComment(reason?: "outside") {
    setInlineComment(null);
    if (reason !== "outside") editorRef.current?.view.focus();
  }

  const anchors = useMemo<EditorAnchor[]>(
    () =>
      comments.flatMap((comment) =>
        comment.quote && !comment.resolvedAt && !comment.deletedAt
          ? [{ id: comment.id, quote: comment.quote, prefix: comment.prefix, suffix: comment.suffix }]
          : []
      ),
    [comments]
  );

  async function reloadComments(){setCommentsLoading(true);try{const result=await listPageCommentsAction(workspaceId,page.id);if(result.ok){refreshCommentIndex(result.data.comments);setCommentsError(null);}else setCommentsError(result.error);}catch{setCommentsError("Could not load comments. Retry.");}finally{setCommentsLoading(false);}}
  async function commentAction(work:()=>Promise<{ok:boolean;data?:PageComment[];error?:string}>):Promise<boolean>{if(commentRunning.current)return false;commentRunning.current=true;setCommentBusy(true);try{const result=await work();if(!result.ok){setCommentsError(result.error??"Could not save. Retry.");return false;}if(result.data)mergeComments(result.data);setCommentsError(null);return true;}catch{setCommentsError("Could not save. Retry.");return false;}finally{commentRunning.current=false;setCommentBusy(false);}}
  async function addComment(body:string,parentId?:string){if(!body.trim())return false;const ok=await commentAction(()=>addPageCommentAction(workspaceId,page.id,{body,anchor:parentId?null:draftAnchor,parentId}));if(ok)setDraftAnchor(null);return ok;}
  async function resolveComment(id:string,resolved:boolean){await commentAction(()=>setPageCommentResolvedAction(workspaceId,page.id,id,resolved));}
  async function removeComment(id:string){if(!await confirm(t("Delete this comment?"), { body: t("You can restore it here."), action: t("Delete") }))return;await commentAction(()=>removePageCommentAction(workspaceId,page.id,id));}

  async function saveTitle() {
    const next = title.trim();
    if (!next || next === page.title) {
      setTitle(page.title);
      return;
    }
    const result = await updatePageAction(workspaceId, page.id, { title: next });
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setTitle(result.data.title);
    router.refresh();
  }

  async function pickIcon(next: string | null) {
    if (!canEdit) return;
    const previous = icon;
    const value = next ?? "";
    setIcon(value || null);
    const result = await updatePageAction(workspaceId, page.id, { icon: value });
    if (!result.ok) {setIcon(previous);setError(result.error);}
    else router.refresh();
  }

  async function uploadFile(file: File,controls?:{signal?:AbortSignal;onProgress?:(progress:number)=>void}): Promise<string | null> {
    setUploading((count) => count + 1);
    try {
      const { uploadPageFile } = await import("@/lib/upload-client");
      return (await uploadPageFile(workspaceId, page.id, file,controls)).url;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
      return null;
    } finally {
      setUploading((count) => count - 1);
    }
  }

  async function pickCover(file: File) {
    const url = await uploadFile(file);
    if (url) await saveCover(url.split("/").pop() ?? null);
  }

  async function saveCover(next: string | null) {
    const result = await setPageCoverAction(workspaceId, page.id, next);
    if (result.ok) setCover(next);
    else setError(result.error);
  }

  async function toggleFavorite() {
    const result = await togglePageFavoriteAction(workspaceId, page.id);
    if (result.ok) {
      setFavorite(result.data);
      router.refresh();
    } else {
      setError(result.error);
    }
  }

  async function toggleShared() {
    if(subpages.length > 0 && !await confirm(t("Change sharing for this document and all its children?"), { action: t("Change sharing"), tone: "primary" }))return;
    try {
      const result = await setPageSharedAction(workspaceId, page.id, !shared);
      if (!result.ok) { setError(result.error); return; }
      setError(null);
      setShared(result.data.shared);
      router.refresh();
    } catch {
      setError(t("Could not save. Retry."));
    }
  }

  async function toggleAgentReadable(next: boolean) {
    try {
      const result = await setPageAgentReadableAction(workspaceId, page.id, next);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setError(null);
      setAgentReadable(result.data.agentReadable);
      router.refresh();
    } catch {
      setError(t("Could not save. Retry."));
    }
  }

  async function copyLink() {
    try {
      const url = new URL(entityHref(workspaceId, { kind: "document", id: page.id }), location.origin).href;
      await navigator.clipboard.writeText(url);
      toast(t("Copied"));
    } catch {
      toast(t("Could not copy. Retry."));
    }
  }

  async function removePage() {
    if (!isOwner) return;
    if (!(await confirm(t("Move “{title}” to Trash?", { title }), { body: t("Child pages move with it. You can restore it from the Trash."), action: t("Move to Trash") }))) return;
    const result = await deletePageAction(workspaceId, page.id);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    toast(t("Moved to Trash"), {
      label: t("Undo"),
      run: async () => {
        const restored = await restorePageAction(workspaceId, page.id);
        if (!restored.ok) toast(t(restored.error));
        else router.refresh();
      },
    });
    if (onDeleted) onDeleted(result.data);
    else announceDocsDeleted(result.data);
  }

  function placeSubpage(child: PageSummary) {
    setError(null);
    if (!subpageEditorRef.current?.insertPageRef(child)) {
      setError(t("Click a text block in the document, then place the subpage there."));
    }
  }

  function openAi(origin: HTMLElement) {
    const rect = origin.getBoundingClientRect();
    setAiPanel({
      x: Math.min(rect.left, Math.max(12, window.innerWidth - 420)),
      y: rect.bottom + 6,
    });
  }

  function acceptAi(text: string, action: string, source:string) {
    if (!canEditBody || !editorRef.current?.isEditable) return;
    if(contentRef.current!==source){setError("The document changed. Generate the edit again before replacing it.");return;}
    const next = action === "continue" && doc.trim() ? `${doc.replace(/\s+$/, "")}\n\n${text}` : text;
    setProposal({before:doc,after:next});
    setAiPanel(null);
  }

  const docSource = useMatchingDetailSource("document");
  const projectName = onClose && docSource?.url.startsWith(`/${workspaceId}/projects/`) ? docSource.breadcrumb?.[0] : undefined;
  const docsBack = projectName && docSource ? docSource.url : `/${workspaceId}/docs`;
  const base = `/${workspaceId}/docs/`;
  // A pane is a narrow column: the header drops its labels and keeps the glyphs, or the
  // row wraps and the buttons lose their words.
  const root=useRef<HTMLDivElement>(null);
  const sizingExpanded = onToggleExpanded ? Boolean(expanded) : readingWidth === null;
  const sizingLabel = onToggleExpanded
    ? t(sizingExpanded ? "Shrink panel" : "Expand panel")
    : t(sizingExpanded ? "Narrow the document" : "Expand the document");
  function toggleDocumentWidth() {
    if (onToggleExpanded) { onToggleExpanded(); return; }
    if (readingWidth !== null) {
      setLastReadingWidth(readingWidth);
      setReadingWidth(null);
    } else {
      const available = root.current?.clientWidth ?? 1100;
      setReadingWidth(lastReadingWidth && lastReadingWidth < available
        ? lastReadingWidth : Math.min(880, Math.round(available * 0.8)));
    }
  }
  useScrollMemory(root,`document.${page.id}`,"[data-document-scroll]",!requestedComment);
  const [compact,setCompact]=useState(Boolean(onClose));
  const [phoneSharing,setPhoneSharing]=useState(false);
  useEffect(()=>{const observer=new ResizeObserver(([entry])=>setCompact(entry.contentRect.width<850));if(root.current)observer.observe(root.current);return()=>observer.disconnect();},[]);
  // References inside the pane open in the pane, so following one never loses the page
  // you were reading.
  const pageCtx = useMemo<PageContext>(
    () => ({ ...ctx, ...(onOpenPage ? { onOpen: onOpenPage } : {}) }),
    [ctx, onOpenPage]
  );
  const placed = useMemo(() => placedPageKeys(doc), [doc]);
  const outline = useMemo(() => docOutline(doc), [doc]);
  const scrollToTitle = useCallback(() => {
    root.current?.querySelector<HTMLElement>("[data-document-scroll]")?.scrollTo({ top: 0 });
  }, []);
  const scrollToHeading = useCallback((id: string) => {
    const heading = root.current?.querySelector<HTMLElement>(
      `[data-doc-heading="${CSS.escape(id)}"]`
    );
    if (!heading) return;
    heading.scrollIntoView({ block: "start" });
    heading.classList.add("doc-heading-flash");
    window.setTimeout(() => heading.classList.remove("doc-heading-flash"), 1600);
  }, []);
  // A copied "link to heading" opens this page with ?heading=<id>. Scroll once the editor
  // has drawn the headings; a heading that no longer exists is a harmless no-op.
  useEffect(() => {
    if (!requestedHeading) return;
    const frame = requestAnimationFrame(() => scrollToHeading(requestedHeading));
    return () => cancelAnimationFrame(frame);
  }, [requestedHeading, activeEditor, page.id, scrollToHeading]);
  const blockedDocMentions = useMemo(
    () => mentionedMembersWithoutAccess({ shared, createdBy: page.createdBy }, members, doc, { doc: true }),
    [shared, page.createdBy, members, doc]
  );
  const openComments = comments.filter((comment) => !comment.resolvedAt).length;
  const unplaced = subpages.filter(
    (child) => !placed.has(child.id) && !placed.has(child.title.toLowerCase())
  );

  return (
    <div ref={root} data-document-root className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-[52px] shrink-0 items-center gap-1 border-b border-border pl-5 pr-3 text-small text-muted max-[600px]:min-h-11 max-[600px]:pl-2">
        {onClose ? (
          <button type="button" onClick={onClose} aria-label={t("Back")} title={t("Back")} className="hidden size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-text max-[600px]:flex"><ArrowLeft size={15} /></button>
        ) : (
          <Link href={`/${workspaceId}/docs`} aria-label={t("Back")} title={t("Back")} className="hidden size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-text max-[600px]:flex"><ArrowLeft size={15} /></Link>
        )}
        <h1 className="hidden min-w-0 flex-1 truncate text-lead font-semibold text-text max-[600px]:block">{!title || title === "Untitled" ? t("Untitled") : /^Untitled (\d+)$/.test(title) ? `${t("Untitled")} ${title.slice(9)}` : title}</h1>
        {/* design-final p09/02: Documents › project › parent pages › this document. */}
        <nav data-doc-breadcrumb className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-body text-faint max-[600px]:hidden">
          <Link href={docsBack} onClick={(event) => {
            if (!projectName || !onClose || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
            event.preventDefault();
            onClose();
          }} className="shrink-0 hover:text-text">{t("Documents")}</Link>
          {byline?.project && <>
            <ChevronRight size={14} aria-hidden className="shrink-0 text-border-strong" />
            <Link href={`/${workspaceId}/projects/${byline.project.id}?tab=documents`} className="min-w-0 max-w-[30%] shrink truncate hover:text-text">{byline.project.name}</Link>
          </>}
          {ancestors.map((ancestor) => (
            <span key={ancestor.id} className="flex min-w-0 items-center gap-1.5">
              <ChevronRight size={14} aria-hidden className="shrink-0 text-border-strong" />
              <Link href={`/${workspaceId}/docs/${ancestor.id}`} onClick={(event) => {
                if (!onOpenPage) return;
                event.preventDefault();
                onOpenPage(ancestor.id);
              }} className="min-w-0 truncate hover:text-text">{ancestor.title}</Link>
            </span>
          ))}
          <ChevronRight size={14} aria-hidden className="shrink-0 text-border-strong" />
          <b data-doc-current-title className="min-w-0 truncate font-semibold text-text">{!title || title === "Untitled" ? t("Untitled") : /^Untitled (\d+)$/.test(title) ? `${t("Untitled")} ${title.slice(9)}` : title}</b>
        </nav>
        <div data-testid="doc-header-actions" className="ml-auto flex shrink-0 items-center gap-1">
          {sharing && collab.storageError && <p role="alert" className="text-small text-danger">{t(collab.storageError)}</p>}
          {collab.status === "reconnecting" && (
            <span data-doc-reconnecting role="status" className="fixed left-1/2 top-16 z-40 -translate-x-1/2 rounded-lg border border-border bg-bg px-3 py-2 text-small text-text shadow-sm">
              {t("Reconnecting… your changes are saved on this device")}
            </span>
          )}
          {sharing && collab.peers.length > 0 && (
            <span data-doc-presence className="flex items-center -space-x-1 max-[600px]:hidden">
              {collab.peers.slice(0, 5).map((peer) => (
                <span
                  key={peer.clientId}
                  title={peer.name}
                  style={{ backgroundColor: peer.color }}
                  className="flex size-[18px] items-center justify-center rounded-full border border-surface text-caption font-medium text-white"
                >
                  {peer.name.slice(0, 1).toUpperCase()}
                </span>
              ))}
            </span>
          )}
          {canEditBody && !error && !conflict && (
            <span data-doc-saved role="status" className="mr-2 text-small text-faint max-[600px]:hidden">
              {t((sharing ? collab.pending : saving) ? "Saving…" : "Saved")}
            </span>
          )}
          <DocShareMenu
            workspaceId={workspaceId}
            pageId={page.id}
            ownerId={page.createdBy}
            isOwner={isOwner}
            canManageAccess={isOwner}
            projectName={byline?.project?.name ?? null}
            shared={shared}
            agentReadable={agentReadable}
            canEdit={canEdit}
            canComment={canComment}
            members={members}
            onToggleShared={toggleShared}
            onToggleAgentReadable={toggleAgentReadable}
          />
          <DocReadersMenu workspaceId={workspaceId} pageId={page.id} currentUserId={viewerId} />
          <button type="button" onClick={() => { setInlineComment(null); setSide((open) => open === "comments" ? null : "comments"); }}
            title={t("Comments")} aria-label={openComments ? t("Comments, {count} open", { count: openComments }) : t("Comments")} aria-pressed={side === "comments"}
            data-doc-comments-toggle
            className={`${ICON_BTN} !size-7 ${side === "comments" ? "bg-elevated text-text" : ""}`}>
            <MessageSquare size={15} aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => setSide((open) => (open === "updates" ? null : "updates"))}
            title={t("Updates")}
            aria-label={t("Updates")}
            aria-pressed={side === "updates"}
            aria-description={unreadHistory && side !== "updates" ? t("{count} unread updates", { count: unreadHistory }) : undefined}
            className={`relative ${ICON_BTN} !size-7 max-[600px]:hidden ${side === "updates" ? "bg-elevated text-text" : ""}`}
          >
            <History size={15} aria-hidden />
            <HistoryUpdatesBadge count={side === "updates" ? 0 : unreadHistory} />
          </button>
          <DocumentTools
            title={title}
            doc={doc}
            editor={activeEditor}
            width={readingWidth}
            onWidth={setReadingWidth}
            onOutline={() => setSide("outline")}
            onLinks={() => setSide("links")}
            onFind={() => setFinding(true)}
          >
            {(close) => (
              <>
                <div data-doc-follow className="px-1 py-0.5"><WatchControl workspaceId={workspaceId} scopeType="page" scopeId={page.id} /></div>
                {canEdit && aiReady && <MenuItem onSelect={() => { close(); const actions = root.current?.querySelector<HTMLElement>("[data-testid=doc-header-actions]"); if (actions) openAi(actions); }}><Sparkles size={13} aria-hidden />{t("Edit with AI")}</MenuItem>}
                <MenuItem onSelect={() => { close(); void toggleFavorite(); }}>{favorite ? t("Unpin from sidebar") : t("Pin to sidebar")}</MenuItem>
                <MenuItem onSelect={() => { close(); void copyLink(); }}><Link2 size={13} aria-hidden />{t("Copy link")}</MenuItem>
                {onToggleExpanded && <MenuItem onSelect={() => { close(); toggleDocumentWidth(); }}>{sizingExpanded ? <Minimize2 size={13} aria-hidden /> : <Maximize2 size={13} aria-hidden />}{sizingLabel}</MenuItem>}
                <div className="hidden max-[600px]:block">
                  <div className="my-1 h-px bg-border" />
                  <p className="px-2 py-1 text-caption text-faint">
                    {[
                      !shared ? t("Private") : byline?.project?.name ? t("Project shared") : t("Workspace shared"),
                      !agentReadable ? t("Agents blocked") : null,
                      author ? (isOwner ? t("by you") : t("by {name}", { name: author.displayName })) : null,
                      !isOwner && !canEdit ? t(canComment ? "Can comment" : "Can view") : null,
                      sharing && (collab.pending || collab.status === "reconnecting") ? t("Offline changes are kept on this device") : null,
                    ].filter(Boolean).join(" · ")}
                  </p>
                  <MenuItem onSelect={() => { close(); setSide("updates"); }}>{t("Updates")}{unreadHistory && side !== "updates" ? ` · ${t("{count} unread updates", { count: unreadHistory })}` : ""}</MenuItem>
                  <MenuItem active={phoneSharing} onSelect={() => { close(); setPhoneSharing((open) => !open); }}>{t("Watch")}</MenuItem>
                </div>
                {canEdit && (
                  <>
                    <div className="my-1 h-px bg-border" />
                    <MenuItem onSelect={() => { close(); setMoving(true); }}>{t("Move document")}</MenuItem>
                  </>
                )}
                {isOwner && <MenuItem onSelect={() => { close(); void removePage(); }}><Trash2 size={13} aria-hidden />{t("Move to Trash")}</MenuItem>}
              </>
            )}
          </DocumentTools>
          {onClose && <button type="button" onClick={onClose}
            aria-label={t("Close document")} title={t("Close document")}
            className={`${ICON_BTN} !size-7 max-[600px]:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring`}>
            <X size={15} aria-hidden />
          </button>}
        </div>
      </header>

      {moving && <MoveDocument workspaceId={workspaceId} id={page.id} onClose={() => setMoving(false)} />}
      <Modal open={!!proposal} title={t("Review changes")} className="max-w-[620px]" onClose={()=>setProposal(null)}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-title font-semibold text-text">{t("Review changes")}</h2>
          <button type="button" aria-label={t("Close")} title={t("Close")} onClick={()=>setProposal(null)} className="rounded p-1 text-muted hover:bg-elevated hover:text-text"><X size={14}/></button>
        </div>
        {error&&<p role="alert" className="mt-2 text-small text-danger">{t(error)}</p>}
        {proposal&&<div className="my-3 max-h-[60dvh] overflow-auto rounded-lg border border-border p-3"><DiffLines before={proposal.before} after={proposal.after}/></div>}
        <p className="text-small text-muted">{t("If the document changes in the meantime, generate the edit again.")}</p>
        <div className="mt-3 flex justify-end gap-2">
          <button type="button" onClick={()=>setProposal(null)} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border font-medium bg-bg text-text hover:bg-active">{t("Discard")}</button>
          <button type="button" disabled={!canEditBody} onClick={()=>{if(!proposal||!editorRef.current?.isEditable)return;if(contentRef.current!==proposal.before){setError("The document changed. Generate the edit again before replacing it.");return;}editorRef.current.commands.setContent(markdownToDocument(markdown,proposal.after));setProposal(null);}} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small bg-accent font-medium text-white hover:bg-accent-hover disabled:opacity-40">{t("Replace document")}</button>
        </div>
      </Modal>
      {aiPanel && (
        <AiEditPanel
          workspaceId={workspaceId}
          x={aiPanel.x}
          y={aiPanel.y}
          target={{
            mode: "document",
            text: doc,
            allowContinue: true,
            allowTasks: true,
            acceptLabel: doc.trim() ? t("Replace document") : t("Insert"),
          }}
          onClose={() => setAiPanel(null)}
          onTasks={page.projectId ? () => { setAiPanel(null); setAiTasks(true); } : undefined}
          onAccept={acceptAi}
        />
      )}

      {aiTasks && page.projectId && (
        <AiTaskDialog
          workspaceId={workspaceId}
          projectId={page.projectId}
          initialPrompt={t("Turn this document into tasks")}
          context={doc}
          onClose={() => setAiTasks(false)}
        />
      )}

      <div className="relative flex min-h-0 flex-1">
      {(error || conflict || (collab.status === "connecting" && collab.error) || (recovery && recovery.body !== doc && !sharing)) && (
        <div className="absolute right-3 top-2 z-30 w-[min(440px,calc(100%-24px))] space-y-2" data-document-save-notices>
          {error && <div role="alert" className="rounded-lg border border-border bg-bg p-3 text-small text-danger shadow-md">{t(error)} <button onClick={flushDoc}>{t("Retry")}</button> <button onClick={()=>void navigator.clipboard.writeText(doc)}>{t("Copy draft")}</button></div>}
          {collab.status === "connecting" && collab.error && <p role="alert" className="rounded-lg border border-border bg-bg p-3 text-small text-danger shadow-md">{t(collab.error)} <button onClick={()=>location.reload()}>{t("Retry")}</button></p>}
          {recovery && recovery.body !== doc && !sharing && <div role="status" className="flex flex-wrap gap-3 rounded-lg border border-border bg-bg p-3 text-small text-muted shadow-md">{t("A local draft is kept until saving succeeds.")}<button disabled={!canEditBody} onClick={()=>{if(!canEditBody)return;revision.current=recovery.revision;setDoc(recovery.body);contentRef.current=recovery.body;pending.current=recovery.body;flushDoc();}}>{t("Restore draft")}</button><button onClick={()=>void navigator.clipboard.writeText(recovery.body)}>{t("Copy draft")}</button></div>}

          {conflict && (
            <div data-doc-conflict className="rounded-lg border border-border-strong bg-surface p-3 text-body shadow-md">
              <div className="font-medium text-text">
                {conflict.by
                  ? t("{name} changed this document while you were editing it", { name: conflict.by })
                  : t("This document changed while you were editing it")}
              </div>
              <div className="mt-1 text-small text-muted">
                {t("Your text is not saved yet. Keeping it adds a new version; the other text stays in Updates.")}
              </div>
              <div className="mt-2 max-h-48 overflow-y-auto rounded border border-border bg-bg p-2">
                <DiffLines before={conflict.doc} after={doc} />
              </div>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={keepMine}
                  className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small bg-accent font-medium text-white hover:bg-accent-hover"
                >
                  {t("Keep my text")}
                </button>
                <button
                  type="button"
                  onClick={useTheirs}
                  className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border font-medium bg-bg text-text hover:bg-active"
                >
                  {t("Use the other text")}
                </button>
              </div>
            </div>
          )}

        </div>
      )}
      {!compact && outline.length > 0 && (
        <div className="hidden min-[1200px]:flex">
          <DocOutlineColumn headings={outline} onSelect={scrollToHeading} />
        </div>
      )}
      {preview && !compact && (
        <div data-doc-version-preview className="@container min-w-0 flex-1 overflow-y-auto">
          <div data-reading-sheet="document" data-doc-reading-column className="mx-auto w-full pt-7" style={{ ...READING_PAGE_STYLE, paddingInline: READING_PAD, maxWidth: readingWidth === null ? undefined : readingWidth + 2 * READING_PAD }}>
            <h1 className="mb-3 text-heading font-semibold text-text">{preview.title}</h1>
            {preview.beforeTitle !== preview.title && (
              <p className="pb-2 text-small text-muted">{t("Title: {before} → {after}", { before: preview.beforeTitle, after: preview.title })}</p>
            )}
            <DiffLines before={preview.beforeDoc} after={preview.doc} />
          </div>
        </div>
      )}
      <div data-document-scroll className={`@container min-w-0 flex-1 overflow-y-auto overflow-x-hidden ${preview && !compact ? "hidden" : ""}`}>
        {finding && (
          <div className="sticky top-2 z-30 flex h-0 justify-end pr-4">
            <div><DocFindBar editor={activeEditor} onClose={() => setFinding(false)} /></div>
          </div>
        )}
        {/* A pane is measured by its own width, not the window's, so the reading
            margins scale smoothly down to 24px without ever dropping to 0 or overflowing. */}
        <div
          data-reading-sheet="document"
          data-doc-reading-column
          data-comments-open={side === "comments" ? "" : undefined}
          className="doc-reading group/sheet mx-auto w-full pt-7 max-[600px]:pt-5"
          style={{
            ...READING_PAGE_STYLE,
            "--doc-pad-x": compact ? "clamp(24px, 5cqw, 40px)" : `${READING_PAD}px`,
            paddingInline: "var(--doc-pad-x)",
            maxWidth: readingWidth === null ? undefined : readingWidth + 2 * READING_PAD,
          } as CSSProperties}
        >
          <input
            ref={coverInput}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            hidden
            data-doc-cover-input
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void pickCover(file);
            }}
          />
          {cover && (
            <div data-doc-cover className="group relative mb-4 h-40 overflow-hidden rounded-lg">
              {/* eslint-disable-next-line @next/next/no-img-element -- served by our own route, with its session check */}
              <SafeImage src={`/api/files/${cover}`} alt="" className="h-full w-full object-cover" />
              {canEdit && (
                <div className="absolute right-2 top-2 flex gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                  <button
                    type="button"
                    onClick={() => coverInput.current?.click()}
                    className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border bg-bg text-text hover:bg-active"
                  >
                    {t("Change cover")}
                  </button>
                  <button
                    type="button"
                    onClick={() => void saveCover(null)}
                    className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border bg-bg text-text hover:bg-active"
                  >
                    {t("Remove cover")}
                  </button>
                </div>
              )}
            </div>
          )}
          {(uploading > 0 || (canEdit && !cover)) && (
            <div className={`-mt-6 flex h-6 items-center gap-3 text-small text-faint transition-opacity focus-within:opacity-100 group-hover/sheet:opacity-100 max-[600px]:-mt-5 max-[600px]:h-5 ${uploading > 0 ? "" : "opacity-0"}`}>
              {canEdit && !icon && (
                <button type="button" data-doc-add-icon onClick={() => void pickIcon(ICONS[0])}
                  className="flex items-center gap-1 rounded px-1 py-0.5 hover:bg-elevated hover:text-text">
                  <FileText size={12} /> {t("Add icon")}
                </button>
              )}
              {canEdit && !cover && (
                <button
                  type="button"
                  data-doc-add-cover
                  onClick={() => coverInput.current?.click()}
                  className="flex items-center gap-1 rounded px-1 py-0.5 hover:bg-elevated hover:text-text"
                >
                  <ImageIcon size={12} /> {t("Add cover")}
                </button>
              )}
              {uploading > 0 && <span data-doc-uploading>{t("Uploading…")}</span>}
            </div>
          )}
          <div data-document-title-row className="flex min-w-0 items-start gap-1.5">
            {icon && (canEdit ? (
            <Menu
              width={304}
              ariaLabel={t("Change icon")}
              triggerClassName="shrink-0 rounded-md p-1 text-display leading-none transition-colors hover:bg-elevated"
              trigger={
                <span title={t("Change icon")}>
                  {icon}
                </span>
              }
            >
              {(close) => (
                <EmojiPickerPanel
                  selectedEmoji={icon}
                  onSelect={(emoji) => {
                    close();
                    void pickIcon(emoji);
                  }}
                  onClear={() => {
                    close();
                    void pickIcon(null);
                  }}
                  clearLabel={t("Remove")}
                />
              )}
            </Menu>
            ) : <span className="shrink-0 text-display leading-none">{icon}</span>)}
            <div className={`relative -my-0.5 min-w-0 flex-1 rounded-md font-semibold text-text ${compact ? "text-heading" : "text-display"}`}>
              <span aria-hidden="true" className="invisible block min-w-0 whitespace-pre-wrap break-words py-0.5">{((title === "Untitled" ? "" : title) || t("Untitled")) + "\u200b"}</span>
              <textarea
                rows={1}
                value={title === "Untitled" ? "" : title}
                onChange={(event) => setTitle(event.target.value.replace(/[\r\n]+/g, ""))}
                onBlur={() => void saveTitle()}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                    if (canEditBody && editorRef.current?.isEditable) {
                      editorRef.current.commands.focus("start");
                    } else {
                      event.currentTarget.blur();
                    }
                  }
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    setTitle(page.title);
                  }
                }}
                readOnly={!canEdit}
                aria-label={t("Document title")}
                style={{ fontSize: "inherit" }}
                className="absolute inset-0 h-full min-h-0 w-full min-w-0 resize-none overflow-hidden whitespace-pre-wrap break-words rounded-md bg-transparent py-0.5 font-[inherit] placeholder:text-faint hover:bg-elevated/40 focus:bg-bg focus:outline-none"
                placeholder={t("Untitled")}
              />
            </div>
          </div>
          {/* design-final p09/02: who saved it last and when, its project, and what links here. */}
          <div data-doc-byline className="mb-7 mt-2.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-meta tabular-nums text-faint">
            {byline?.editor && <>
              {byline.editor.agent ? <AgentFace size={18} /> : <AssigneeAvatar displayName={byline.editor.displayName} avatar={byline.editor.avatar} size={18} />}
              <span>{byline.editor.id === viewerId ? t("You") : byline.editor.displayName}</span><span aria-hidden>·</span>
            </>}
            <span suppressHydrationWarning>{t("Edited {when}", { when: editedWords(page.updatedAt, locale, t).replace(/^Yesterday$/, t("yesterday")) })}</span>
            {byline?.project && <>
              <span aria-hidden>·</span>
              <ProjectIcon color={byline.project.color} icon={byline.project.icon} size={13} />
              <Link href={`/${workspaceId}/projects/${byline.project.id}?tab=documents`} className="hover:text-text">{byline.project.name}</Link>
            </>}
            {byline && byline.linkedFrom > 0 && <>
              <span aria-hidden>·</span>
              <button type="button" onClick={() => setSide("links")} className="hover:text-text">{t("Linked from {count}", { count: byline.linkedFrom })}</button>
            </>}
          </div>

          <div>
            {unplaced.length > 0 && (
              <div className="mb-4 space-y-0.5">
                {unplaced.length < subpages.length && (
                  <div className="px-1 pb-0.5 text-small text-faint">{t("Not placed in the page")}</div>
                )}
                {unplaced.map((child) => (
                  <div
                    key={child.id}
                    className="group flex items-center gap-2 rounded px-1 py-0.5 text-body text-text hover:bg-elevated/60"
                  >
                    <Link
                      href={`${base}${child.id}`}
                      onClick={(event) => {
                        if (!onOpenPage) return;
                        event.preventDefault();
                        onOpenPage(child.id);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2"
                    >
                      <span className="shrink-0">{child.icon ?? <FileText size={14} className="text-muted" />}</span>
                      <span className="truncate underline decoration-border-strong underline-offset-2">
                        {child.title}
                      </span>
                    </Link>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => placeSubpage(child)}
                        onMouseDown={(event) => event.preventDefault()}
                        disabled={!editorReady || collab.status === "connecting"}
                        title={t("Place at the cursor")}
                        aria-label={t("Place {title} at the cursor", { title: child.title })}
                        className="rounded p-0.5 text-faint opacity-0 transition-opacity hover:bg-elevated hover:text-text focus-visible:opacity-100 group-hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-30"
                      >
                        <Plus size={13} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Anything you can edit opens in the editor directly — there is no
                read/edit toggle to switch out of, so the caret is where you click. */}
            {canEdit && blockedDocMentions.length > 0 && (
              <div className="mb-3">
                <DocMentionWarning
                  members={blockedDocMentions}
                  shared={shared}
                  isOwner={isOwner}
                  onShare={() => void toggleShared()}
                />
              </div>
            )}
            {!canEdit && !doc.trim() && <p className="text-body text-faint">{t("This page is empty.")}</p>}
            {(canEdit || doc.trim()) && (
              <DocumentEditor
                editorRef={editorRef}
                onEditorReady={setActiveEditor}
                key={sharing ? collab.doc.guid : "alone"}
                ref={attachEditor}
                collab={sharing ? collab : undefined}
                value={doc}
                workspaceId={workspaceId}
                projectId={page.projectId}
                aiReady={aiReady}
                onOpenTask={openIssue}
                onChange={editDoc}
                outsideEditRef={outsideEdit}
                pages={pageCtx}
                editable={canEditBody}
                placeholder={t("Write something, or type / for commands…")}
                anchors={anchors}
                members={members}
                mentionWarning={shared ? null : { ownerId: page.createdBy, onShare: isOwner ? () => void toggleShared() : undefined }}
                viewerId={viewerId}
                activeAnchor={activeComment}
                // With the comments panel open (design-final p09/02–03) a new comment and a click on a
                // commented passage stay in the panel; otherwise they open the floating card.
                onComment={canComment ? (anchor, placement) => {
                  setCommentsError(null);
                  if (side === "comments") { setDraftAnchor(anchor); return; }
                  setInlineComment({ anchor, placement });
                } : undefined}
                onAnchorClick={(id, placement) => {
                  setCommentsError(null);
                  if (side === "comments") { setActiveComment(id); return; }
                  setInlineComment({ id, placement });
                }}
                onAnchorsLocated={setLocated}
                onUpload={uploadFile}
              />
            )}
          </div>
        </div>
      </div>
      {inlineComment && (
        <FloatingPanel key={inlineComment.id ?? JSON.stringify(inlineComment.anchor)}
          {...inlineComment.placement} testId="doc-inline-comment"
          initialFocus={inlineComment.anchor ? "textarea" : undefined}
          className={INLINE_COMMENT_FRAME}>
          <DocCommentsPanel
            key={inlineComment.id ?? JSON.stringify(inlineComment.anchor)}
            inline
            workspaceId={workspaceId} pageId={page.id}
            onChanged={mergeComments} onReload={() => void reloadComments()}
            loading={false} loadError={commentsError} comments={inlineRows}
            members={members} userId={viewerId} isOwner={isOwner} canComment={canComment}
            compact={compact} located={located} draftAnchor={inlineComment.anchor ?? null}
            active={inlineComment.id ?? null} busy={commentBusy}
            onAdd={(body, parentId) => {
              if (!body.trim() || (!parentId && !inlineComment.anchor)) return Promise.resolve(false);
              return commentAction(() => addPageCommentAction(workspaceId, page.id, {
                body, anchor: parentId ? null : inlineComment.anchor, parentId,
              }));
            }}
            onSent={inlineComment.anchor ? closeInlineComment : undefined}
            onResolve={(id, resolved) => void resolveComment(id, resolved)}
            onRemove={(id) => void removeComment(id)}
            onSelect={() => {}} onClearDraft={() => {}} onClose={closeInlineComment}
            page={{ shared, createdBy: page.createdBy }}
            onShare={() => void toggleShared()}
          />
        </FloatingPanel>
      )}
      {side === "updates" && (
        <DocUpdatesPanel
          workspaceId={workspaceId}
          pageId={page.id}
          canEdit={canEditBody}
          compact={compact}
          beforeRestore={beforeRestore}
          onRestored={restored}
          onPreview={setPreview}
          onViewed={viewedHistory}
          onClose={() => setSide(null)}
        />
      )}
      {side === "comments" && (
        <DocCommentsPanel
          workspaceId={workspaceId} onChanged={mergeComments} onReload={()=>void reloadComments()} loading={commentsLoading} loadError={commentsError}
          pageId={page.id}
          comments={comments}
          members={members}
          userId={viewerId}
          isOwner={isOwner}
          canComment={canComment}
          compact={compact}
          located={located}
          draftAnchor={draftAnchor}
          active={activeComment}
          busy={commentBusy}
          onAdd={addComment}
          onResolve={(id, resolved) => void resolveComment(id, resolved)}
          onRemove={(id) => void removeComment(id)}
          onSelect={setActiveComment}
          onClearDraft={() => setDraftAnchor(null)}
          onClose={() => setSide(null)}
          page={{ shared, createdBy: page.createdBy }}
          onShare={() => void toggleShared()}
        />
      )}
      {side === "links" && (
        <DocLinksPanel
          workspaceId={workspaceId}
          pageId={page.id}
          compact={compact}
          onOpen={onOpenPage}
          onClose={() => setSide(null)}
        />
      )}
      {side === "outline" && (
        <DocOutlinePanel
          headings={outline}
          title={title || t("Untitled")}
          compact={compact}
          linkBase={`/${workspaceId}/docs/${page.id}`}
          onSelect={scrollToHeading}
          onSelectTitle={scrollToTitle}
          onClose={() => setSide(null)}
        />
      )}
      </div>
    </div>
  );
}
