"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { IssueContext } from "@/components/markdown";
import { MessageSquare, MousePointer2, SquareArrowOutUpRight, X } from "lucide-react";
import { MarkdownSelectionToolbar } from "@/components/ui/markdown-selection-toolbar";
import { SelectionFormatActions, SelectionTool, SELECTION_TOOLBAR_CLASS } from "@/components/ui/selection-format";
import { AiEditPanel } from "@/components/ai-assist";
import { issueReference, linkPassage, replacePassage, visiblePassage, type PassageStyle } from "@/lib/markdown";
import { readMarkdownSelection, restoreMarkdownParts } from "@/lib/ui/markdown-text-map";
import { MarkdownEditor, shortcutStyle, type MarkdownEditorHandle, type BlockSelection, type DraftSelection } from "@/components/markdown-editor";
import { updateIssueDetailAction } from "@/app/actions";
import { useDraft } from "@/lib/ui/draft-store";
import { useEntityLinks } from "@/components/ui/use-entity-links";
import { useUI } from "@/components/ui-context";
import { useT } from "@/components/i18n-context";
import { taskLinkTitles } from "@/lib/editor/task-link";
import type { IssueUpdate } from "./types";

export function DescriptionSection({workspaceId,issueId,projectId,description,onUpdate,onCommentSelection}:{
  workspaceId:string;issueId:string;projectId:string;description:string;onUpdate:IssueUpdate;
  onCommentSelection?: (quote: string, trigger: HTMLElement) => void;
}) {
  const t=useT();
  const [textSelection, setTextSelection] = useState<DraftSelection | null>(null);
  const [blockSelection, setBlockSelection] = useState<BlockSelection | null>(null);
  const [rendered, setRendered] = useState<ReturnType<typeof readMarkdownSelection>>(null);
  const selection = textSelection ?? blockSelection ?? rendered;
  const [action, setAction] = useState<{ kind: "link" | "ai"; source: string; anchor: {quote:string;occurrence:number}; x:number;y:number } | null>(null);
  const [address, setAddress] = useState("");
  const [linkError, setLinkError] = useState(false);
  const [doc,setDoc]=useDraft<string|null>("description",issueId,null);
  const {toast,openIssue,setComposerOpen,aiReady}=useUI();
  const entityLinks = useEntityLinks(workspaceId);
  const issues = useMemo<IssueContext>(() => ({
    lookup: {}, onOpen: openIssue, entityLinks, taskLinks: { workspaceId, load: taskLinkTitles(workspaceId) },
  }), [workspaceId, openIssue, entityLinks]);
  const editor=useRef<MarkdownEditorHandle>(null),box=useRef<HTMLDivElement>(null);
  const latest=useRef(doc);
  useEffect(()=>{latest.current=doc;},[doc]);
  const saving=useRef(false);
  async function save() {
    if(saving.current)return;
    const next=editor.current?.flush() ?? latest.current;
    if(next===null)return;
    if(next===description){if(latest.current!==null){latest.current=null;setDoc(null);}return;}
    setDoc(next);latest.current=next;saving.current=true;
    try {
      if(await onUpdate({description:next})){
        if(latest.current===next)latest.current=null;
        setDoc((current)=>current===next?null:current);
      }else toast(t("Could not save. Your draft is kept."));
    }catch{toast(t("Could not save. Your draft is kept."));}
    finally{saving.current=false;}
  }
  const saveRef=useRef(save);useEffect(()=>{saveRef.current=save;});
  useEffect(()=>{
    const outside=(event:PointerEvent)=>{if(!box.current?.contains(event.target as Node)&&!document.querySelector('[role="menu"][data-state="open"],[data-md-block-menu]'))void saveRef.current();};
    document.addEventListener("pointerdown",outside,true);return()=>document.removeEventListener("pointerdown",outside,true);
  },[]);
  useEffect(()=>()=>{
    const next=latest.current;
    if(next===null||saving.current)return;
    void updateIssueDetailAction(workspaceId,issueId,{description:next}).then((result)=>{if(result.ok)setDoc((current)=>current===next?null:current);}).catch(()=>{});
  },[workspaceId,issueId,setDoc]);
  const past = useRef<string[]>([]);
  const future = useRef<string[]>([]);
  function setContent(next: string, persist = true, history = true) {
    const previous = latest.current ?? description;
    if (next === previous) return;
    if (history) {
      past.current.push(previous);
      if (past.current.length > 100) past.current.shift();
      future.current = [];
    }
    latest.current = next;
    setDoc(next);
    if (persist) requestAnimationFrame(() => void saveRef.current());
  }

  function stepHistory(redo: boolean) {
    const next = (redo ? future : past).current.pop();
    if (next === undefined) return false;
    (redo ? past : future).current.push(latest.current ?? description);
    setContent(next, true, false);
    return true;
  }

  function readSelection() {
    if (!selection) return null;
    const picked = textSelection ? editor.current?.takeDraftSelection()
      : blockSelection ? editor.current?.takeBlockSelection()
      : rendered ? { source: latest.current ?? description, anchor: rendered.anchor } : null;
    if (!picked) return null;
    return { ...picked, x: selection.x, y: selection.y };
  }

  function clearSelection() {
    window.getSelection()?.removeAllRanges();
    setTextSelection(null);
    setBlockSelection(null);
    setRendered(null);
  }

  function openAction(kind: "link" | "ai") {
    const picked = readSelection();
    if (!picked) return;
    clearSelection();
    setAddress("");
    setLinkError(false);
    setAction({ ...picked, kind });
  }

  function makeTask() {
    const picked = readSelection();
    if (!picked) return;
    clearSelection();
    const full = picked.anchor.quote;
    const line = full.replace(/\s+/g, " ");
    const title = line.length > 120 ? line.slice(0,119) + "…" : line;
    setComposerOpen(true, null, { projectId, preferDocked: true, title, description: title === full ? "" : full,
      onCreated: (task) => {
        if ((latest.current ?? description) !== picked.source) return;
        const next = replacePassage(picked.source, picked.anchor, issueReference(task.identifier, task.id), true);
        if (next !== null) setContent(next);
      } });
  }

  const formatRevision = useRef(0);
  function formatRendered(picked: NonNullable<typeof rendered>, style: PassageStyle) {
    if (!editor.current?.formatParts(picked.parts, style)) return;
    const revision = ++formatRevision.current;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const root = box.current?.querySelector<HTMLElement>("[data-markdown-editor]");
      if (!root || formatRevision.current !== revision) return;
      restoreMarkdownParts(root, picked.parts);
      setRendered(readMarkdownSelection(root));
    }));
  }

  useEffect(() => {
    function mouseup(event: MouseEvent) {
      if ((event.target as Element)?.closest?.("[data-task-markdown-toolbar],[data-task-selection-link]")) return;
      const root = box.current?.querySelector<HTMLElement>("[data-markdown-editor]");
      setRendered(root ? readMarkdownSelection(root) : null);
    }
    document.addEventListener("mouseup", mouseup);
    return () => document.removeEventListener("mouseup", mouseup);
  }, []);

  useEffect(() => {
    function selectedNow() {
      const root = box.current?.querySelector<HTMLElement>("[data-markdown-editor]");
      return root ? readMarkdownSelection(root) : null;
    }
    function replaceSelected(selected: NonNullable<ReturnType<typeof readMarkdownSelection>>, replacement: string) {
      const { local } = selected;
      if (!local) return false;
      let changed: boolean | undefined;
      if (!replacement && local.text.trim() === local.anchor.quote) changed = editor.current?.deleteWholeBlock(local.block);
      else changed = editor.current?.replaceRenderedBlock(local.block, local.text, local.anchor, replacement);
      if (changed) { clearSelection(); requestAnimationFrame(() => void saveRef.current()); }
      return Boolean(changed);
    }
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      const target = event.target as Element | null;
      const fromInput = Boolean(target?.closest?.("textarea,input,[contenteditable]"));
      const inside = Boolean(box.current?.contains(target));
      const selected = fromInput ? null : selectedNow();
      if (!inside && !selected) return;
      const key = event.key.toLowerCase();
      const modifier = (event.metaKey || event.ctrlKey) && !event.altKey;
      if (modifier && !event.shiftKey && key === "k" && (selected?.local || textSelection)) {
        event.preventDefault(); event.stopPropagation(); openAction("link"); return;
      }
      if (fromInput) return;
      if (modifier && (key === "z" || event.ctrlKey && !event.metaKey && key === "y")) {
        if (stepHistory(event.shiftKey || key === "y")) event.preventDefault();
        return;
      }
      if (!selected) return;
      const style = shortcutStyle(event);
      if (style && selected.parts.length) {
        event.preventDefault();
        formatRendered(selected, style);
        return;
      }
      if (modifier && key === "a") {
        event.preventDefault(); editor.current?.selectAllBlocks(); setRendered(null); return;
      }
      if (modifier && key === "x" && !event.shiftKey && navigator.clipboard) {
        const current = latest.current ?? description;
        const text = window.getSelection()?.toString() ?? "";
        event.preventDefault();
        void navigator.clipboard.writeText(text).then(() => {
          const after = selectedNow();
          if (after && after.anchor.quote === selected.anchor.quote && after.anchor.occurrence === selected.anchor.occurrence &&
              (latest.current ?? description) === current) replaceSelected(after, "");
        }).catch(() => {});
        return;
      }
      if (!event.metaKey && !event.ctrlKey && !event.altKey && ["Backspace","Delete"].includes(event.key) && replaceSelected(selected, ""))
        event.preventDefault();
    }
    function clipboard(event: ClipboardEvent) {
      if (event.defaultPrevented || !event.clipboardData || (event.target as Element)?.closest?.("textarea,input,[contenteditable]")) return;
      const selected = selectedNow();
      if (!selected) return;
      const text = event.type === "paste" ? event.clipboardData.getData("text/plain") : "";
      const copy = event.type === "cut" ? window.getSelection()?.toString() ?? "" : "";
      if (event.type === "paste" && !text || !replaceSelected(selected, text)) return;
      if (copy) event.clipboardData.setData("text/plain", copy);
      event.preventDefault();
    }
    document.addEventListener("keydown", keydown, true);
    document.addEventListener("cut", clipboard);
    document.addEventListener("paste", clipboard);
    return () => {
      document.removeEventListener("keydown", keydown, true);
      document.removeEventListener("cut", clipboard);
      document.removeEventListener("paste", clipboard);
    };
  });

  // Use the same mounted block editor as Overview. Swapping the entire reader for
  // an editor on click changes the list's margins even when no text was changed.
  return <div ref={box} onPointerDown={(event) => {
      if (!(event.target as Element).closest("[data-task-markdown-toolbar]")) formatRevision.current++;
    }} data-testid="task-description" data-nested-bullets data-description-content className="min-h-[96px]"
    onBlur={(event)=>{
      const next=event.relatedTarget;
      if(next instanceof Node && !event.currentTarget.contains(next) && !document.querySelector('[role="menu"][data-state="open"],[data-md-block-menu]'))void saveRef.current();
    }}>
    <MarkdownEditor inputLabel={t("Task description")} emptyBlockLabel={t("Add a description…")}
      onBlockMove={() => requestAnimationFrame(() => void saveRef.current())}
      onTextSelection={setTextSelection} onBlockSelection={setBlockSelection}
      onUndo={() => stepHistory(false)} onRedo={() => stepHistory(true)}
      allowStandaloneBulletIndent reserveTrailingSpace={false} prose ref={editor} value={doc ?? description} issues={issues}
      onChange={(next) => setContent(next, false)} placeholder="" />
    {selection && <MarkdownSelectionToolbar editorRoot={box} selectionKey={selection} role="toolbar"
      aria-label={t("Selection formatting")} data-task-markdown-toolbar onMouseDown={(event) => event.preventDefault()}
      className={`fixed z-[80] ${SELECTION_TOOLBAR_CLASS}`}>
      <SelectionFormatActions
        onFormat={(style) => {
          if (textSelection) editor.current?.formatSelection(style);
          else if (blockSelection) editor.current?.formatRange(style);
          else if (rendered) formatRendered(rendered, style);
        }}
        onTurn={(turn) => {
          if (editor.current?.turnSelectionBlocks(turn, rendered?.parts.map((part) => part.block) ?? [])) {
            clearSelection(); requestAnimationFrame(() => void saveRef.current());
          }
        }}
        onLink={textSelection || rendered?.local ? () => openAction("link") : undefined}
      />
      <span className="mx-0.5 h-3.5 w-px bg-border" aria-hidden />
      <SelectionTool label={t("Create task from selection")} onClick={makeTask}><SquareArrowOutUpRight size={14} /></SelectionTool>
      {aiReady && <SelectionTool label={t("Edit with AI")} onClick={() => openAction("ai")}><MousePointer2 size={14} /></SelectionTool>}
      {onCommentSelection && <SelectionTool label={t("Comment on selection")} onClick={() => {
        const picked = readSelection();
        const trigger = box.current;
        if (picked && trigger) { clearSelection(); onCommentSelection(picked.anchor.quote, trigger); }
      }}><MessageSquare size={14} /></SelectionTool>}
    </MarkdownSelectionToolbar>}
    {action?.kind === "link" && <form data-task-selection-link role="dialog" aria-label={t("Add link")}
      style={{left:Math.min(action.x,Math.max(8,window.innerWidth-320)),top:action.y}}
      className="fixed z-[85] w-[310px] max-w-[calc(100vw-16px)] rounded-lg border border-border bg-overlay p-2 shadow-xl"
      onKeyDown={(event) => { if (event.key === "Escape") setAction(null); }}
      onSubmit={(event) => {
        event.preventDefault();
        const next = (latest.current ?? description) === action.source ? linkPassage(action.source, action.anchor, address) : null;
        if (next === null) { setLinkError(true); return; }
        setContent(next); setAction(null);
      }}>
      <div className="flex gap-1">
        <input autoFocus value={address} onChange={(event) => { setAddress(event.target.value); setLinkError(false); }} aria-label={t("Link")} placeholder="https://"
          className="min-w-0 flex-1 rounded border border-border px-2 py-1 text-small" />
        <button type="submit" className="rounded bg-elevated px-2 text-small">{t("Apply")}</button>
        <SelectionTool label={t("Close")} onClick={() => setAction(null)}><X size={14} /></SelectionTool>
      </div>
      {linkError && <p role="alert" className="mt-1 text-caption text-danger">{t("This selection cannot be linked. Select the text again.")}</p>}
    </form>}
    {action?.kind === "ai" && <AiEditPanel workspaceId={workspaceId} x={action.x} y={action.y}
      target={{ mode:"selection",text:action.anchor.quote,context:visiblePassage(action.source),allowTasks:false,allowContinue:false,acceptLabel:t("Replace") }}
      onClose={() => setAction(null)}
      onAccept={(text) => {
        if ((latest.current ?? description) !== action.source) { toast(t("The document changed. Generate the edit again before replacing it.")); return; }
        const next = replacePassage(action.source, action.anchor, text, true);
        if (next !== null) setContent(next);
        setAction(null);
      }} />}
  </div>;
}
