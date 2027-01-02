"use client";

import { SuggestionMenu } from "./ui/suggestion-menu";
import { SelectionFormatActions, SelectionTool, SELECTION_TOOLBAR_CLASS } from "./ui/selection-format";
import { AiEditPanel } from "./ai-assist";
import { useUIActions } from "./ui-context";
import { blockBoundaryAtY, blockDropLeftInset } from "@/lib/editor/block-drop";
import { entityHref } from "@/lib/ui/entity-actions";
import { readClipboardText, shouldTreatPasteAsFiles, triggerNativePaste } from "@/lib/ui/clipboard";
import type { OverviewBlockTurn } from "./markdown-editor";
import { BlockActions, type BlockActionsMode } from "./ui/block-actions";
import { BASIC_EDITOR_COMMANDS, EDITOR_GUTTER_BUTTON, EditorCommandMenu, filterEditorCommands, type BasicEditorCommand, type EditorCommand } from "./ui/editor-command-menu";
import { forwardRef, type RefObject, useEffect, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type Editor, type Range } from "@tiptap/react";
import type { NodeViewProps } from "@tiptap/react";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import { offset } from "@floating-ui/dom";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import * as Context from "@radix-ui/react-context-menu";
import type { EditorState } from "@tiptap/pm/state";
import { BubbleMenu } from "@tiptap/react/menus";
import { Extension } from "@tiptap/core";
import { AllSelection, Plugin, PluginKey, Selection } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import Placeholder from "@tiptap/extension-placeholder";
import Suggestion, { type SuggestionProps } from "@tiptap/suggestion";
import {
  ChevronRight,
  FileText,
  GripVertical,
  Info,
  Image as ImageIcon,
  Link as LinkIcon,
  MessageSquare,
  MessageSquarePlus,
  MousePointer2,
  SquareArrowOutUpRight,
  Plus,
  Strikethrough,
  Table as TableIcon,
  X,
} from "lucide-react";
import { AssigneeAvatar } from "@/components/issue-table";
import { DocMention, PageEmbed, PageRef, documentExtensions, safeEditorImageSrc } from "@/lib/editor/extensions";
import { embedPreview } from "@/lib/editor/page-embed";
import { Markdown, type PageContext, type PageRefEntry } from "@/components/markdown";
import { documentColor, documentLinkHref, type PassageStyle } from "@/lib/markdown";
import type { Member } from "@/lib/issues";
import { canTurnBlock, turnBlock, type BlockTurn } from "@/lib/editor/block-turn";
import { incrementalMarkdown } from "@/lib/editor/incremental-markdown";
import { documentMarkdown, markdownToDocument } from "@/lib/editor/document-markdown";
import { headingSlug, outlineHeadings } from "@/lib/doc-outline";
import { anchorFromSelection, anchorRanges } from "@/lib/editor/anchors";
import type { DocAnchor } from "@/lib/doc-anchor";
import { entityLinkMarkView } from "@/lib/editor/task-link";
import { resolveEntityHref } from "@/lib/editor/entity-link";
import { useEntityLinks } from "@/components/ui/use-entity-links";
import { insertStandalonePageRef } from "@/lib/editor/page-ref";
import type { DocCollab } from "@/components/use-doc-collab";
import { useLineNumbers } from "@/components/code-block-controls";
import { DocumentCodeBlock } from "@/components/document-code-block";
import { CodeView, codeViewKey } from "@/lib/editor/code-view";
import { useT } from "@/components/i18n-context";

type SlashCommand = EditorCommand & { run: (editor: Editor, range: Range) => void };

const uploadMarkersKey=new PluginKey<DecorationSet>("uploadMarkers");
const UploadMarkers=Extension.create({name:"uploadMarkers",addProseMirrorPlugins(){return [new Plugin<DecorationSet>({key:uploadMarkersKey,state:{init:()=>DecorationSet.empty,apply(tr,old){let next=old.map(tr.mapping,tr.doc);const meta=tr.getMeta(uploadMarkersKey) as {add?:{id:string;pos:number;name:string};remove?:string}|undefined;if(meta?.remove)next=next.remove(next.find(undefined,undefined,spec=>spec.id===meta.remove));if(meta?.add){const {id,pos,name}=meta.add;next=next.add(tr.doc,[Decoration.widget(pos,()=>{const span=document.createElement("span");span.className="rounded bg-elevated px-1 text-small text-muted";span.textContent=`[${name}]`;return span;},{id,side:1})]);}return next;}},props:{decorations:state=>uploadMarkersKey.getState(state)}})];}});
type UploadItem={id:string;file:File;progress:number;status:"queued"|"uploading"|"failed"|"done"|"cancelled";controller:AbortController;error?:string;url?:string};

const PICK_FILE_EVENT = "tacos:pick-file";
const documentSelectionMenu = new PluginKey("documentSelectionMenu");

const BASIC_RUN: Record<BasicEditorCommand, SlashCommand["run"]> = {
  paragraph: (e, r) => e.chain().focus().deleteRange(r).setParagraph().run(),
  "heading-1": (e, r) => e.chain().focus().deleteRange(r).setHeading({ level: 1 }).run(),
  "heading-2": (e, r) => e.chain().focus().deleteRange(r).setHeading({ level: 2 }).run(),
  "heading-3": (e, r) => e.chain().focus().deleteRange(r).setHeading({ level: 3 }).run(),
  bullet: (e, r) => { const chain = e.chain().focus().deleteRange(r); if (!e.isActive("bulletList")) chain.toggleBulletList(); chain.run(); },
  ordered: (e, r) => { const chain = e.chain().focus().deleteRange(r); if (!e.isActive("orderedList")) chain.toggleOrderedList(); chain.run(); },
  task: (e, r) => { const chain = e.chain().focus().deleteRange(r); if (!e.isActive("taskList")) chain.toggleTaskList(); chain.run(); },
  quote: (e, r) => e.chain().focus().deleteRange(r).setBlockquote().run(),
  code: (e, r) => e.chain().focus().deleteRange(r).setCodeBlock().run(),
  divider: (e, r) => e.chain().focus().deleteRange(r).setHorizontalRule().run(),
};
const COMMANDS: SlashCommand[] = [
  ...BASIC_EDITOR_COMMANDS.map((entry) => ({ ...entry, run: BASIC_RUN[entry.id] })),
  { id: "toggle", label: "Toggle", hint: "A section that opens", keywords: "toggle details collapse disclosure", icon: ChevronRight, run: (e, r) => e.chain().focus().deleteRange(r).setDetails().run() },
  { id: "callout", label: "Callout", hint: "Set a note apart", keywords: "callout note aside banner", icon: Info, run: (e, r) => e.chain().focus().insertContentAt(r, { type: "callout", content: [{ type: "paragraph" }] }).run() },
  { id: "table", label: "Table", hint: "Rows and columns", keywords: "table grid 表格", icon: TableIcon, run: (e, r) => e.chain().focus().deleteRange(r).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  { id: "image", label: "Image or file", hint: "Upload to this document", keywords: "image picture photo attachment upload file 图片 文件 附件 上传", icon: ImageIcon, run: (e, r) => {
    e.chain().focus().deleteRange(r).run();
    e.view.dom.dispatchEvent(new CustomEvent(PICK_FILE_EVENT));
  } },
];

function ContextItem({ children, onSelect, disabled }: { children: React.ReactNode; onSelect: () => void; disabled?: boolean }) {
  return (
    <Context.Item
      disabled={disabled}
      onSelect={onSelect}
      className="flex cursor-default items-center gap-2 rounded px-2 py-1.5 text-text outline-none data-[highlighted]:bg-elevated data-[disabled]:text-faint"
    >
      {children}
    </Context.Item>
  );
}

function Shortcut({ keys }: { keys: string }) {
  return <span className="ml-auto pl-4 font-mono text-caption tabular-nums text-faint">{keys}</span>;
}


type MenuState<T = SlashCommand> = { items: T[]; selected: number; x: number; y: number; rect:()=>DOMRect|null; pick: (item: T) => void };

// Arrow keys, Enter and Escape while a suggestion menu is open.
function menuKey<T>(event: KeyboardEvent, open: MenuState<T> | null, set: (next: MenuState<T> | null) => void): boolean {
  if (event.isComposing || event.keyCode===229 || !open || open.items.length === 0) return false;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    const step = event.key === "ArrowDown" ? 1 : open.items.length - 1;
    set({ ...open, selected: (open.selected + step) % open.items.length });
    return true;
  }
  if (event.key === "Enter") {
    open.pick(open.items[open.selected]);
    return true;
  }
  if (event.key === "Escape") {
    set(null);
    return true;
  }
  return false;
}

const TABLE_EDITS: { label: string; run: (editor: Editor) => void }[] = [
  { label: "Add a row below", run: (editor) => editor.chain().focus().addRowAfter().run() },
  { label: "Delete this row", run: (editor) => editor.chain().focus().deleteRow().run() },
  { label: "Add a column to the right", run: (editor) => editor.chain().focus().addColumnAfter().run() },
  { label: "Delete this column", run: (editor) => editor.chain().focus().deleteColumn().run() },
];

function TableEditButtons({ editor, vertical = false }: { editor: Editor; vertical?: boolean }) {
  const t = useT();
  if (vertical)
    return (
      <div data-testid="doc-table-actions" className="w-[196px] p-0.5">
        <div className="px-2 pb-1 pt-0.5 text-caption text-faint">{t("Table")}</div>
        {TABLE_EDITS.map((action) => (
          <button
            key={action.label}
            type="button"
            aria-label={t(action.label)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => action.run(editor)}
            className="flex w-full rounded px-2 py-1.5 text-left text-body text-text transition-colors hover:bg-elevated"
          >
            {t(action.label)}
          </button>
        ))}
      </div>
    );
  const groups = [TABLE_EDITS.slice(0, 2), TABLE_EDITS.slice(2)];
  return (
    <>
      {groups.map((group, index) => (
        <span key={group[0].label} className="flex items-center gap-0.5">
          {index > 0 && <span className="mx-0.5 h-4 w-px bg-border" />}
          {group.map((action) => (
            <button
              key={action.label}
              type="button"
              title={t(action.label)}
              aria-label={t(action.label)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => action.run(editor)}
              className="rounded px-1.5 py-1 text-small text-muted transition-colors hover:bg-elevated hover:text-text"
            >
              {t(action.label)}
            </button>
          ))}
        </span>
      ))}
    </>
  );
}


const TEXT_COLORS = [
  ["Red", "#b42318"],
  ["Orange", "#b54708"],
  ["Green", "#067647"],
  ["Blue", "#175cd3"],
  ["Purple", "#6941c6"],
] as const;

function TextColorIcon({ color }: { color?: string | null }) {
  return <span aria-hidden="true" className="inline-flex w-3.5 flex-col items-center text-small font-semibold leading-none">
    A<span className="mt-0.5 h-0.5 w-full rounded bg-current" style={color ? { backgroundColor: color } : undefined} />
  </span>;
}

function setSelectionColor(editor: Editor, color: string | null) {
  const chain = editor.chain().focus();
  return (color ? chain.setColor(color) : chain.unsetColor()).run();
}

const COLOR_OPTIONS = [["Default color", null], ...TEXT_COLORS] as const;
const COLOR_ITEM = "flex cursor-default items-center gap-2 rounded px-2 py-1.5 outline-none data-[highlighted]:bg-elevated";

function SelectionStyleButtons({ editor }: { editor: Editor }) {
  const t = useT();
  const [linkDraft, setLinkDraft] = useState<string | null>(null);
  const current = documentColor(String(editor.getAttributes("textStyle").color ?? ""));
  const applyLink = (value: string) => {
    const href = documentLinkHref(value);
    if (!href) return;
    editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    setLinkDraft(null);
  };
  return (
    <>
      <button
        type="button"
        title={t("Add link")}
        aria-label={t("Add link")}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          const href = editor.getAttributes("link").href;
          setLinkDraft(typeof href === "string" ? href : "");
        }}
        className={`rounded p-1 transition-colors hover:bg-elevated ${
          editor.isActive("link") || linkDraft !== null ? "text-text" : "text-muted"
        }`}
      >
        <LinkIcon size={14} />
      </button>
      <Dropdown.Root modal={false}>
        <Dropdown.Trigger asChild>
          <button type="button" aria-label={t("Text color")} title={t("Text color")}
            className="inline-flex items-center gap-0.5 rounded p-1 text-muted hover:bg-elevated hover:text-text">
            <TextColorIcon color={current} /><ChevronRight className="rotate-90" size={10} />
          </button>
        </Dropdown.Trigger>
        <Dropdown.Content align="start" collisionPadding={8} sideOffset={6}
          onCloseAutoFocus={(event) => { event.preventDefault(); editor.view.focus(); }}
          className="z-[91] min-w-36 rounded-lg border border-border bg-overlay p-1 text-body shadow-xl">
          <Dropdown.RadioGroup value={current ?? ""} onValueChange={(value) => setSelectionColor(editor, value || null)}>
            {COLOR_OPTIONS.map(([label, color]) => (
              <Dropdown.RadioItem className={COLOR_ITEM} key={label} value={color ?? ""}>
                <TextColorIcon color={color} />{t(label)}
                <Dropdown.ItemIndicator className="ml-auto" aria-hidden>✓</Dropdown.ItemIndicator>
              </Dropdown.RadioItem>
            ))}
          </Dropdown.RadioGroup>
        </Dropdown.Content>
      </Dropdown.Root>
      {linkDraft !== null && (
        <form
          className="order-last flex basis-full items-center gap-1 px-1 py-1"
          onSubmit={(event) => {
            event.preventDefault();
            applyLink(linkDraft);
          }}
        >
          <input
            data-testid="doc-link-field"
            autoFocus
            value={linkDraft}
            onChange={(event) => setLinkDraft(event.target.value)}
            placeholder="https://"
            aria-label={t("Web address")}
            className="h-[34px] rounded-lg px-2.5 min-w-0 flex-1 border border-border-strong bg-bg text-text text-body"
          />
          <button
            type="submit"
            disabled={documentLinkHref(linkDraft) === null}
            className="rounded px-1.5 py-1 text-small text-muted transition-colors hover:bg-elevated hover:text-text disabled:opacity-40"
          >
            {t("Add")}
          </button>
          {editor.isActive("link") && (
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                editor.chain().focus().extendMarkRange("link").unsetLink().run();
                setLinkDraft(null);
              }}
              aria-label={t("Remove link")}
              title={t("Remove link")}
              className="rounded p-1 text-muted transition-colors hover:bg-elevated hover:text-text"
            >
              <X size={13} />
            </button>
          )}
        </form>
      )}
    </>
  );
}

function dispatchTurn(editor: Editor, next: EditorState) {
  const size = editor.state.doc.content.size;
  editor.view.dispatch(editor.state.tr.replaceWith(0, size, next.doc.content));
}

const NO_MEMBERS: Member[] = [];

class EmbedPages {
  pages: PageContext | undefined;
  open = (_id: string) => {};
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = () => this.pages;
  update(pages: PageContext | undefined) {
    if (this.pages === pages) return;
    this.pages = pages;
    for (const listener of this.listeners) listener();
  }
}

function PageEmbedNode({ node, extension }: NodeViewProps) {
  const store = extension.storage as EmbedPages;
  const pages = useSyncExternalStore(store.subscribe, store.snapshot, () => undefined);
  const preview = embedPreview(pages, String(node.attrs.title ?? ""), (node.attrs.pageId as string | null) ?? null);
  const t = useT();
  return (
    <NodeViewWrapper
      data-page-embed={preview.id ?? ""}
      data-testid="doc-page-embed"
      className="my-2"
    >
      <button
        type="button"
        data-embed-title
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (preview.id) store.open(preview.id);
        }}
        className="text-body"
      >
        {preview.missing ? t("Missing page: {title}", { title: preview.label }) : preview.label}
      </button>
      {preview.body !== null &&
        (preview.body.trim() ? (
          <div className="mt-1.5">
            <Markdown source={preview.body} pages={pages ? { ...pages, embeds: {} } : undefined} />
          </div>
        ) : (
          <p className="mt-1 text-small text-faint">{t("This page is empty.")}</p>
        ))}
    </NodeViewWrapper>
  );
}

// `[[Page]]` in the document. The stored reference is the page id, so a renamed target
// keeps working; a page in the Trash renders as an unresolved, dashed mention.
function PageRefNode({ node, extension }: NodeViewProps) {
  const store = extension.storage as EmbedPages;
  const pages = useSyncExternalStore(store.subscribe, store.snapshot, () => undefined);
  const title = String(node.attrs.title ?? "");
  const preview = embedPreview(pages, title, (node.attrs.pageId as string | null) ?? null);
  const t = useT();
  return (
    <NodeViewWrapper
      as="span"
      data-page-ref={preview.id ?? ""}
      data-page-ref-missing={preview.missing ? title : undefined}
      className={`inline-flex max-w-full items-baseline gap-1 align-baseline ${
        preview.missing
          ? "text-muted underline decoration-dashed decoration-border-strong underline-offset-2"
          : "text-text"
      }`}
    >
      <span aria-hidden className="shrink-0 text-muted">
        <FileText size={13} className="inline align-[-2px]" />
      </span>
      <button
        type="button"
        title={preview.missing ? t("This document is in the Trash or not available") : undefined}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.stopPropagation();
          if (preview.id) store.open(preview.id);
        }}
        className={`max-w-full truncate text-left ${preview.id ? "underline decoration-border-strong underline-offset-2 hover:decoration-text" : "cursor-default"}`}
      >
        {preview.label}
      </button>
    </NodeViewWrapper>
  );
}

export type EditorAnchor = DocAnchor & { id: string };

const headingsKey = new PluginKey<DecorationSet>("documentHeadings");

// The same text the Markdown outline reads. Atom nodes (a page reference, a task or a
// mention) have no text content of their own, so their visible label fills in.
function headingText(node: PMNode): string {
  let out = "";
  node.forEach((child) => {
    if (child.isText) out += child.text ?? "";
    else if (child.type.name === "pageRef") out += String(child.attrs.title ?? "");
    else if (child.type.name === "issueRef") out += String(child.attrs.label ?? "");
    else if (child.type.name === "mention" || child.type.name === "docMention")
      out += `@${String(child.attrs.id ?? "")}`;
    else out += child.textContent;
  });
  return out;
}

function headingDecorations(doc: PMNode): DecorationSet {
  const headings: { level: number; text: string }[] = [];
  doc.descendants((node) => {
    if (node.type.name === "heading") {
      headings.push({ level: Number(node.attrs.level) || 1, text: headingText(node) });
    }
  });
  const outline = outlineHeadings(headings);
  const decorations: Decoration[] = [];
  let index = 0;
  doc.descendants((node, pos) => {
    if (node.type.name !== "heading") return;
    const heading = outline[index++];
    if (!heading) return;
    decorations.push(
      Decoration.node(pos, pos + node.nodeSize, {
        class: "doc-heading",
        id: heading.id,
        "data-doc-heading": heading.id,
      })
    );
  });
  return DecorationSet.create(doc, decorations);
}

/** Text from outside the editor, for a shared document where the page state cannot carry it. */
export type OutsideEdit = { at: "start" | "end" | "all"; text: string };

const NO_ANCHORS: EditorAnchor[] = [];

const anchorsKey = new PluginKey<DecorationSet>("commentAnchors");

// What the highlight plugin reads; the component keeps it current.
class AnchorStore {
  anchors: EditorAnchor[] = NO_ANCHORS;
  active: string | null = null;
  onClick: (id: string) => void = () => {};
  update(anchors: EditorAnchor[], active: string | null, onClick: (id: string) => void) {
    this.anchors = anchors;
    this.active = active;
    this.onClick = onClick;
  }
}

// Paints the passages comments are about.
const CommentAnchors = Extension.create<{ store: AnchorStore }>({
  name: "commentAnchors",
  addOptions() {
    return { store: new AnchorStore() };
  },
  addProseMirrorPlugins() {
    const storage = this.options.store;
    const build = (doc: Parameters<typeof anchorRanges>[0]) =>
      DecorationSet.create(
        doc,
        anchorRanges(doc, storage.anchors).map(({ anchor, from, to }) =>
          Decoration.inline(
            from,
            to,
            { class: anchor.id === storage.active ? "doc-comment-anchor is-active" : "doc-comment-anchor" },
            { id: anchor.id }
          )
        )
      );
    let knownAnchors=storage.anchors;
    return [
      new Plugin<DecorationSet>({
        key: anchorsKey,
        state: {
          init: (_, state) => build(state.doc),
          apply: (tr, set) => {
            const metadata=tr.getMeta(anchorsKey);
            if(metadata&&knownAnchors!==storage.anchors){knownAnchors=storage.anchors;return build(tr.doc);}
            if(!tr.docChanged&&!metadata)return set;
            let positions=set.find().map(mark=>({id:String(mark.spec.id),from:mark.from,to:mark.to,touched:false}));
            for(const map of tr.mapping.maps){positions=positions.map(range=>{let touched=range.touched;map.forEach((from,to)=>{if(range.from<=to&&range.to>=from)touched=true;});return {...range,from:map.map(range.from,1),to:map.map(range.to,-1),touched};});}
            const retained=positions.filter(range=>!range.touched&&range.to>range.from),ids=new Set(retained.map(range=>range.id));
            const relocated=tr.docChanged?anchorRanges(tr.doc,storage.anchors.filter(anchor=>!ids.has(anchor.id))):[];
            const ranges=[...retained,...relocated.map(range=>({id:range.anchor.id,from:range.from,to:range.to}))];
            return DecorationSet.create(tr.doc,ranges.map(range=>Decoration.inline(range.from,range.to,{class:range.id===storage.active?"doc-comment-anchor is-active":"doc-comment-anchor"},{id:range.id})));
          },
        },
        props: {
          decorations: (state) => anchorsKey.getState(state),
          handleClick: (view, pos) => {
            const hit = anchorsKey.getState(view.state)?.find(pos, pos)[0];
            if (hit) storage.onClick((hit.spec as { id: string }).id);
            return false;
          },
        },
      }),
    ];
  },
});

export type DocCommentPlacement = { rect: () => DOMRect | null; context: HTMLElement };

function commentPlacement(editor: Editor, pos: () => number | undefined): DocCommentPlacement {
  return {
    context: editor.view.dom,
    rect: () => {
      const at = pos();
      if (editor.isDestroyed || at === undefined || at > editor.state.doc.content.size) return null;
      const box = editor.view.coordsAtPos(at, -1);
      return new DOMRect(box.left, box.top, Math.max(1, box.right - box.left), box.bottom - box.top);
    },
  };
}

export type DocumentEditorHandle = {
  insertPageRef: (reference: Pick<PageRefEntry, "id" | "title">) => boolean;
};

export const DocumentEditor = forwardRef<DocumentEditorHandle, {
  value: string;
  workspaceId?: string;
  projectId?: string | null;
  aiReady?: boolean;
  onOpenTask?: (id: string) => void;
  onChange: (next: string) => void;
  placeholder?: string;
  pages?: PageContext;
  // A reader who cannot edit still sees the same page and can select text to comment on.
  editable?: boolean;
  // Set on a private document: whoever "@" picks other than the owner cannot read it.
  mentionWarning?: { ownerId: string; onShare?: () => void } | null;
  anchors?: EditorAnchor[];
  // Who "@" offers; the viewer comes last.
  members?: Member[];
  viewerId?: string | null;
  activeAnchor?: string | null;
  onComment?: (anchor: DocAnchor, placement: DocCommentPlacement) => void;
  onAnchorClick?: (id: string, placement: DocCommentPlacement) => void;
  onAnchorsLocated?: (ids: Set<string>) => void;
  // Sends a pasted, dropped or picked file and returns its address, or null when it failed.
  onUpload?: (file: File,controls?:{signal?:AbortSignal;onProgress?:(progress:number)=>void}) => Promise<string | null>;
  // A shared document; its text comes from here and not from `value`. Fixed for the editor's life.
  collab?: Extract<DocCollab, { doc: unknown }>;
  editorRef?: { current: Editor | null };
  onEditorReady?: (editor: Editor | null) => void;
  // Filled with the call that puts outside text into the editor and so into a shared document.
  outsideEditRef?: RefObject<((edit: OutsideEdit) => void) | null>;
}>(function DocumentEditor({
  value,
  workspaceId,
  projectId,
  aiReady,
  onOpenTask,
  onChange,
  placeholder,
  pages,
  editable = true,
  mentionWarning = null,
  anchors = NO_ANCHORS,
  members = NO_MEMBERS,
  viewerId = null,
  activeAnchor = null,
  onComment,
  onAnchorClick,
  onAnchorsLocated,
  onUpload,
  collab,
  editorRef,
  onEditorReady,
  outsideEditRef,
}, ref) {
  const t = useT();
  const { setComposerOpen, toast } = useUIActions();
  const [selectionAi, setSelectionAi] = useState<{ from: number; to: number; text: string; snapshot: PMNode; x: number; y: number } | null>(null);
  const router = useRouter();
  const markdown = useMemo(() => documentMarkdown(), []);
  const serialize=useMemo(()=>incrementalMarkdown(markdown),[markdown]);
  const emitted = useRef(value);
  const onChangeRef = useRef(onChange);
  const pagesRef = useRef(pages);
  const entityLinks = useEntityLinks(workspaceId);
  const openTaskRef = useRef(onOpenTask);
  useEffect(() => { openTaskRef.current = onOpenTask; }, [onOpenTask]);
  const linkMark = useMemo(() => entityLinks ? entityLinkMarkView({
    ...entityLinks, open: (target) => {
      if (target.kind === "task" && openTaskRef.current) openTaskRef.current(target.id);
      else if (target.kind === "document" && pagesRef.current?.onOpen) pagesRef.current.onOpen(target.id);
      else entityLinks.open(target);
    },
  }) : undefined, [entityLinks]);

  const [menu, setMenu] = useState<MenuState | null>(null);
  const translateCommands = useRef(t);
  useEffect(() => { translateCommands.current = t; }, [t]);
  const [handleBlock, setHandleBlock] = useState<{ pos: number; name: string } | null>(null);
  const handleTextElement = useRef<HTMLElement | null>(null);
  const handlePosition = useMemo(() => ({
    middleware: [offset(({ elements, rects }) => {
      const element = handleTextElement.current;
      if (!element) return 0;
      const toolbar = element.querySelector(":scope > [data-document-code] > [data-code-card-toolbar]");
      if (toolbar) {
        const box = toolbar.getBoundingClientRect();
        return { crossAxis: box.top - elements.reference.getBoundingClientRect().top + (box.height - rects.floating.height) / 2 };
      }
      const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
      if (!Number.isFinite(lineHeight)) return 0;
      // Align to line one, even when the paragraph wraps onto several lines.
      return { crossAxis: (Math.min(lineHeight, rects.reference.height) - rects.floating.height) / 2 };
    })],
  }), []);
  const [turnMenu, setTurnMenu] = useState<{ anchor: HTMLElement; pos: number; mode: BlockActionsMode } | null>(null);
  const menuRef = useRef<MenuState | null>(null);
  const [mentionMenu, setMentionMenu] = useState<MenuState<Member> | null>(null);
  const mentionMenuRef = useRef<MenuState<Member> | null>(null);
  const [pageMenu, setPageMenu] = useState<MenuState<PageRefEntry> | null>(null);
  const pageMenuRef = useRef<MenuState<PageRefEntry> | null>(null);
  const membersRef = useRef({ members, viewerId });
  // The text block under the pointer, for the comment button in the right margin.
  const [hovered, setHovered] = useState<{ from: number; to: number; top: number; block: number } | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const docDropLeft = useRef(0);
  const docBlockDrag = useRef<{ from: number; source: PMNode } | null>(null);
  const [docBlockDragging, setDocBlockDragging] = useState(false);
  const [docDropLine, setDocDropLine] = useState<{ y: number; left: number; right: number } | null>(null);

  const [marginCounts, setMarginCounts] = useState<{ from: number; top: number; count: number; ids: string[] }[]>([]);
  const [anchorStore] = useState(() => new AnchorStore());
  const [embedPages] = useState(() => new EmbedPages());
  const locatedRef = useRef(onAnchorsLocated);
  const anchorClickRef = useRef(onAnchorClick);
  const uploadRef = useRef(onUpload);
  const [uploads,setUploads]=useState<UploadItem[]>([]);
  // What the right-click landed on: an image to download, a table to edit, a selection to cut.
  const skipMenuRestore = useRef(false);
  const [contextAt,setContextAt]=useState<{image:string|null;table:boolean;range:boolean}|null>(null);
  const uploadsRef=useRef<UploadItem[]>([]);
  const uploadRuns=useRef(new Map<string,AbortController>());
  const runUpload=useRef<(item:UploadItem)=>Promise<void>>(async()=>{});
  useEffect(()=>()=>{for(const item of uploadsRef.current)item.controller.abort();},[]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // eslint-disable-next-line react-hooks/immutability -- the editor extension reads these live values outside React
  useEffect(() => {
    onChangeRef.current = onChange;
    pagesRef.current = pages;
    embedPages.update(pages);
    // eslint-disable-next-line react-hooks/immutability -- the editor extension reads these live values outside React
    embedPages.open = (id: string) => {
      const ctx = pagesRef.current;
      if (!ctx) return;
      if (ctx.onOpen) ctx.onOpen(id);
      else router.push(`${ctx.base}${id}`);
    };
    menuRef.current = menu;
    mentionMenuRef.current = mentionMenu;
    pageMenuRef.current = pageMenu;
    membersRef.current = { members, viewerId };
    anchorClickRef.current = onAnchorClick;
    locatedRef.current = onAnchorsLocated;
  });

  const slash = useMemo(
    () =>
      Extension.create({
        name: "slashCommands",
        addProseMirrorPlugins() {
          const show = (props: SuggestionProps<SlashCommand>, selected: number) => {
            const rect = props.clientRect?.();
            setMenu({
              items: props.items,
              selected,
              rect:()=>props.clientRect?.()??null,
              x: rect?.left ?? 0,
              y: rect?.bottom ?? 0,
              pick: (command) => props.command(command),
            });
          };
          return [
            Suggestion<SlashCommand>({
              editor: this.editor,
              char: "/",
              startOfLine: true,
              allow: ({ state }) => !state.selection.$from.parent.type.spec.code,
              items: ({ query }) => filterEditorCommands(COMMANDS, query, translateCommands.current),
              command: ({ editor, range, props }) => props.run(editor, range),
              render: () => ({
                onStart: (props) => show(props, 0),
                onUpdate: (props) => show(props, 0),
                onExit: () => setMenu(null),
                onKeyDown: ({ event }) => {
                  if (event.key === "Tab" && menuRef.current?.items.length && !event.isComposing) {
                    menuRef.current.pick(menuRef.current.items[menuRef.current.selected]);
                    return true;
                  }
                  return menuKey(event, menuRef.current, setMenu);
                },
              }),
            }),
          ];
        },
      }),
    []
  );

  const mention = useMemo(
    () =>
      // eslint-disable-next-line react-hooks/refs -- the editor extension reads these live values outside React
      DocMention.configure({
        suggestion: {
          char: "@",
          // Chinese text runs up to the "@" with no space before it.
          allowedPrefixes: null,
          items: ({ query }: { query: string }): Member[] => {
            const { members: everyone, viewerId: me } = membersRef.current;
            const needle = query.toLowerCase();
            return everyone
              .filter((m) => m.username.toLowerCase().startsWith(needle) || m.displayName.toLowerCase().includes(needle))
              .sort((a, b) => Number(a.id === me) - Number(b.id === me))
              .slice(0, 8);
          },
          render: () => {
            const show = (props: SuggestionProps<Member>) => {
              const rect = props.clientRect?.();
              setMentionMenu({
                items: props.items,
                selected: 0,
                rect:()=>props.clientRect?.()??null,
              x: rect?.left ?? 0,
                y: rect?.bottom ?? 0,
                pick: (member) => props.command({ id: member.username, label: null }),
              });
            };
            return {
              onStart: show,
              onUpdate: show,
              onExit: () => setMentionMenu(null),
              onKeyDown: ({ event }: { event: KeyboardEvent }) => menuKey(event, mentionMenuRef.current, setMentionMenu),
            };
          },
        },
      }),
    []
  );

  const pageLink = useMemo(
    () =>
      Extension.create({
        name: "pageLinkSuggestions",
        addProseMirrorPlugins() {
          const show = (props: SuggestionProps<PageRefEntry>, selected: number) => {
            const rect = props.clientRect?.();
            setPageMenu({
              items: props.items,
              selected,
              rect: () => props.clientRect?.() ?? null,
              x: rect?.left ?? 0,
              y: rect?.bottom ?? 0,
              pick: (page) => props.command(page),
            });
          };
          return [
            Suggestion<PageRefEntry>({
              editor: this.editor,
              pluginKey: new PluginKey("pageLinkSuggestion"),
              // Our own matcher below owns the two-character trigger; the built-in one
              // only understands one character.
              char: "[[",
              allowSpaces: true,
              findSuggestionMatch: ({ $position }) => {
                if ($position.parent.type.name === "codeBlock") return null;
                const before = $position.nodeBefore;
                if (!before?.isText || !before.text) return null;
                // Code spans parse before page references, so `[[` in one is not a link.
                if (before.marks.some((mark) => mark.type.name === "code")) return null;
                const match = /\[\[([^\]\n|]*)$/.exec(before.text);
                if (!match) return null;
                return {
                  range: {
                    from: $position.pos - before.text.length + match.index,
                    to: $position.pos,
                  },
                  query: match[1],
                  text: match[0],
                };
              },
              items: ({ query }) => {
                // The store is updated in an effect, so the picker always reads the
                // newest page list without closing over a ref during render.
                const allPages = embedPages.pages;
                const seen = new Set<string>();
                const all: PageRefEntry[] = [];
                for (const ref of Object.values(allPages?.lookup ?? {})) {
                  if (seen.has(ref.id)) continue;
                  seen.add(ref.id);
                  all.push(ref);
                }
                const needle = query.trim().toLowerCase();
                const found = needle
                  ? all.filter((ref) => `${ref.title} ${ref.path ?? ""}`.toLowerCase().includes(needle))
                  : all;
                return found.slice(0, 8);
              },
              command: ({ editor, range, props }) =>
                editor
                  .chain()
                  .focus()
                  .insertContentAt(range, {
                    type: "pageRef",
                    attrs: { title: props.title, pageId: props.id },
                  })
                  .run(),
              render: () => ({
                onStart: (props) => show(props, 0),
                onUpdate: (props) => show(props, 0),
                onExit: () => setPageMenu(null),
                onKeyDown: ({ event }) => menuKey(event, pageMenuRef.current, setPageMenu),
              }),
            }),
          ];
        },
      }),
    [embedPages]
  );

  const embed = useMemo(
    () =>
      PageEmbed.extend({
        addStorage() {
          return embedPages;
        },
        addNodeView() {
          return ReactNodeViewRenderer(PageEmbedNode);
        },
      }),
    [embedPages],
  );

  const pageRef = useMemo(
    () =>
      PageRef.extend({
        addStorage() {
          return embedPages;
        },
        addNodeView() {
          return ReactNodeViewRenderer(PageRefNode);
        },
      }),
    [embedPages],
  );

  const headings = useMemo(() => {
    return Extension.create({
      name: "documentHeadings",
      addProseMirrorPlugins() {
        return [
          new Plugin<DecorationSet>({
            key: headingsKey,
            state: {
              init: (_, state) => headingDecorations(state.doc),
              apply: (tr, set) =>
                tr.docChanged ? headingDecorations(tr.doc) : set,
            },
            props: {
              decorations: (state) => headingsKey.getState(state),
            },
          }),
        ];
      },
    });
  }, []);

  const insertRef = useRef<(files: File[], at?: number) => void>(() => {});
  const dropFiles = (files: FileList | undefined | null, at?: number) => {
    if (!files?.length || !uploadRef.current) return false;
    insertRef.current([...files], at);
    return true;
  };

  const selectionPointerDown = useRef(false);
  const showCodeNumbers = useLineNumbers();
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      ...documentExtensions({ sharedHistory: Boolean(collab), mention, embed, pageRef, codeBlock: DocumentCodeBlock }),
      Placeholder.configure({ placeholder: placeholder ?? "" }), UploadMarkers, CodeView, slash, pageLink, headings, CommentAnchors.configure({ store: anchorStore }),
      ...(collab
        ? [
            Collaboration.configure({ document: collab.doc }),
            CollaborationCaret.configure({ provider: collab.provider, user: collab.user }),
          ]
        : []),
    ],
    ...(collab ? {} : { content: markdownToDocument(markdown, value) }),
    editable,
    editorProps: {
      handleKeyDown: (view, event) => {
        if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey ||
            event.isComposing || event.key.toLowerCase() !== "a") return false;
        if ((event.target as Element | null)?.closest("input,textarea,select,button,[contenteditable=false]")) return false;
        if (!(view.state.selection instanceof AllSelection)) {
          view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
        }
        return true;
      },
      handleDOMEvents: {
        click: (view, event) => {
          if (event.button !== 0 || event.defaultPrevented) return false;
          const anchor = (event.target as Element | null)?.closest("a[href]") as HTMLAnchorElement | null;
          if (!anchor || anchor.hasAttribute("data-entity-reference") || anchor.hasAttribute("data-page-ref") || anchor.hasAttribute("data-issue-ref")) return false;
          const rawHref = anchor.getAttribute("href")?.trim() ?? "";
          if (rawHref.startsWith("#") && rawHref.length > 1) {
            if (!view.state.selection.empty) return false;
            const rawId = rawHref.slice(1);
            let decoded = rawId;
            try { decoded = decodeURIComponent(rawId); } catch { /* keep rawId */ }
            const scopeRoot = view.dom.closest("[data-document-root]") ?? view.dom.ownerDocument;
            const target =
              scopeRoot.querySelector<HTMLElement>(`[data-doc-heading="${CSS.escape(decoded)}"]`) ??
              scopeRoot.querySelector<HTMLElement>(`[data-doc-heading="${CSS.escape(headingSlug(decoded))}"]`);
            if (!target) return false;
            event.preventDefault();
            target.scrollIntoView({ behavior: "smooth", block: "start" });
            target.classList.add("doc-heading-flash");
            window.setTimeout(() => target.classList.remove("doc-heading-flash"), 1600);
            return true;
          }
          if (event.metaKey || event.ctrlKey) {
            const safe = documentLinkHref(rawHref);
            if (!safe) return false;
            event.preventDefault();
            window.open(safe, "_blank", "noopener,noreferrer");
            return true;
          }
          return false;
        },
        mousedown: (view, event) => {
          if (event.button !== 0) return false;
          if (event.target !== view.dom) {
            if (!(event.target as Element | null)?.closest("input,textarea,select,button,[contenteditable=false]")) {
              selectionPointerDown.current = true;
              view.dispatch(view.state.tr.setMeta(documentSelectionMenu, "hide"));
            }
            return false;
          }
          const tail = view.dom.lastElementChild;
          if (!tail || event.clientY <= tail.getBoundingClientRect().bottom) return false;
          // The padding after the document is not a block or a focus target.
          event.preventDefault();
          return true;
        },
      },
      markViews: linkMark ? { link: linkMark } : undefined,
      handlePaste: (view, event) => {
        if (shouldTreatPasteAsFiles(event.clipboardData) && dropFiles(event.clipboardData?.files)) return true;
        const href = event.clipboardData?.getData("text/plain").trim() ?? "";
        if (!href || !entityLinks || view.state.selection.$from.parent.type.spec.code ||
          !resolveEntityHref(href, entityLinks, view.dom.ownerDocument.location.origin)) return false;
        const mark = view.state.schema.marks.link.create({ href });
        view.dispatch(view.state.tr.replaceSelectionWith(view.state.schema.text(href, [mark]), false).scrollIntoView());
        return true;
      },
      handleDrop: (view, event) =>
        dropFiles(
          (event as DragEvent).dataTransfer?.files,
          view.posAtCoords({ left: (event as DragEvent).clientX, top: (event as DragEvent).clientY })?.pos
        ),
      handleClickOn: (_view, _pos, node) => {
        if (node.type.name !== "pageRef") return false;
        const ctx = pagesRef.current;
        const target = node.attrs.pageId ?? ctx?.lookup[String(node.attrs.title).toLowerCase()]?.id;
        if (!ctx || !target) return false;
        if (ctx.onOpen) ctx.onOpen(target);
        else router.push(`${ctx.base}${target}`);
        return true;
      },
    },
    onUpdate: ({ editor: current }) => {
      const next = serialize(current.state.doc);
      if (next === emitted.current) return;
      emitted.current = next;
      onChangeRef.current(next);
    },
  });

  useEffect(() => {
    if (!editor) return;
    let frame = 0;
    function finish() {
      if (!selectionPointerDown.current) return;
      selectionPointerDown.current = false;
      frame = requestAnimationFrame(() => {
        if (selectionPointerDown.current || !editor || editor.isDestroyed || contextAt ||
            editor.state.selection.empty || !editor.view.hasFocus() ||
            editor.isActive("codeBlock") || editor.isActive("image")) return;
        editor.view.dispatch(editor.state.tr.setMeta(documentSelectionMenu, "show"));
        editor.view.dispatch(editor.state.tr.setMeta(documentSelectionMenu, "updatePosition"));
      });
    }
    window.addEventListener("mouseup", finish);
    window.addEventListener("blur", finish);
    return () => {
      window.removeEventListener("mouseup", finish);
      window.removeEventListener("blur", finish);
      cancelAnimationFrame(frame);
    };
  }, [editor, contextAt]);

  // The block's numbers follow the same remembered choice as code in Markdown.
  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(codeViewKey, { lineNumbers: showCodeNumbers }));
  }, [editor, showCodeNumbers]);

  useEffect(() => { if (editorRef) editorRef.current = editor;onEditorReady?.(editor); return () => { if (editorRef) editorRef.current = null;onEditorReady?.(null); }; }, [editor, editorRef,onEditorReady]);

  useImperativeHandle(ref, () => ({
    insertPageRef(reference) {
      if (!editor || !editor.isEditable) return false;
      const tr = insertStandalonePageRef(editor.state, reference);
      if (!tr) return false;
      editor.view.dispatch(tr);
      editor.commands.focus();
      return true;
    },
  }), [editor]);

  useEffect(() => {
    uploadRef.current = onUpload;
    const change=(id:string,patch:Partial<UploadItem>)=>{uploadsRef.current=uploadsRef.current.map(item=>item.id===id?{...item,...patch}:item);setUploads(uploadsRef.current);};
    runUpload.current=async item=>{
      if(!editor||editor.isDestroyed)return;
      const previous=uploadRuns.current.get(item.id);previous?.abort();
      const controller=new AbortController();uploadRuns.current.set(item.id,controller);
      const update=(patch:Partial<UploadItem>)=>{if(uploadRuns.current.get(item.id)===controller)change(item.id,patch);};
      update({controller,status:"uploading",progress:0,error:undefined});
      try{
        const url=item.url??await uploadRef.current?.(item.file,{signal:controller.signal,onProgress:progress=>update({progress})});
        if(uploadRuns.current.get(item.id)!==controller)return;
        if(controller.signal.aborted){update({status:"cancelled"});return;}
        if(!url)throw new Error("Upload failed. Retry.");
        item.url=url;update({url});
        if(editor.isDestroyed)return;
        const marker=uploadMarkersKey.getState(editor.state)?.find(undefined,undefined,spec=>spec.id===item.id)[0];
        if(!marker||!editor.isEditable)throw new Error("Insertion is unavailable. Keep this window open and retry when editing is available.");
        const chain=editor.chain().focus().setTextSelection(marker.from);
        if(item.file.type.startsWith("image/"))chain.setImage({src:url,alt:item.file.name});else chain.insertContent({type:"text",text:item.file.name,marks:[{type:"link",attrs:{href:url}}]});
        if(!chain.run())throw new Error("Could not insert attachment. Retry.");
        editor.view.dispatch(editor.state.tr.setMeta(uploadMarkersKey,{remove:item.id}));
        uploadsRef.current=uploadsRef.current.filter(row=>row.id!==item.id);
        setUploads(uploadsRef.current);
      }catch(error){update({status:controller.signal.aborted?"cancelled":"failed",error:error instanceof Error?error.message:"Upload failed. Retry."});}finally{if(uploadRuns.current.get(item.id)===controller)uploadRuns.current.delete(item.id);}
    };
    insertRef.current=(files,at)=>{
      if(!editor?.isEditable)return;
      const position=at??editor.state.selection.from;
      const items=files.map(file=>({id:crypto.randomUUID(),file,progress:0,status:"queued" as const,controller:new AbortController()}));
      let transaction=editor.state.tr;
      // A separate marker for every file follows document mappings, including remote edits.
      for(const item of items){transaction=editor.state.tr.setMeta(uploadMarkersKey,{add:{id:item.id,pos:position,name:item.file.name}});editor.view.dispatch(transaction);}
      uploadsRef.current=[...uploadsRef.current,...items];setUploads(uploadsRef.current);
      void (async()=>{for(const item of items){const current=uploadsRef.current.find(row=>row.id===item.id);if(current&&current.status==="queued")await runUpload.current(current);}})();
    };
  });

  useEffect(() => {
    const dom = editor?.view.dom;
    if (!dom) return;
    const pick = () => fileInputRef.current?.click();
    dom.addEventListener(PICK_FILE_EVENT, pick);
    return () => dom.removeEventListener(PICK_FILE_EVENT, pick);
  }, [editor]);

  useEffect(() => {
    if (!editor || !outsideEditRef) return;
    outsideEditRef.current = ({ at, text }) => {
      const content = markdownToDocument(markdown, text);
      if (at === "all") editor.commands.setContent(content);
      else editor.commands.insertContentAt(at === "start" ? 0 : editor.state.doc.content.size, content.content ?? []);
    };
    return () => {
      outsideEditRef.current = null;
    };
  }, [editor, markdown, outsideEditRef]);

  // A change from outside the editor (a linked page, an accepted AI edit) replaces the text.
  // Typing never lands here because `emitted` already holds it. A shared document takes outside
  // text from the server; here `value` can be a moment behind what others just typed.
  const shared = Boolean(collab);
  useEffect(() => {
    if (!editor || shared || value === emitted.current) return;
    emitted.current = value;
    editor.commands.setContent(markdownToDocument(markdown, value), { emitUpdate: false });
  }, [editor, markdown, shared, value]);

  useEffect(() => {
    if (editor) editor.setEditable(editable, false);
  }, [editor, editable]);

  // New comments, or a comment picked in the panel: repaint, and bring the passage into view.
  useEffect(() => {
    if (!editor) return;
    anchorStore.update(anchors, activeAnchor, (id) => anchorClickRef.current?.(id, threadPlacement(editor, id)));
    editor.view.dispatch(editor.state.tr.setMeta(anchorsKey, true));
    const ranges = anchorsKey.getState(editor.state)?.find().map(mark=>({id:String(mark.spec.id),from:mark.from,to:mark.to}))??[];
    locatedRef.current?.(new Set(ranges.map((range) => range.id)));
    const root = frameRef.current?.getBoundingClientRect();
    const groups=new Map<number,string[]>();
    for(const range of ranges){const pos=editor.state.doc.resolve(range.from),from=pos.depth>=1?pos.before(1):0;const ids=groups.get(from)??[];ids.push(range.id);groups.set(from,ids);}
    setMarginCounts(
      root
        ? [...groups].map(([from,ids])=>({from,ids,count:ids.length})).sort((a,b)=>a.from-b.from).map((group) => ({
            ...group,
            top: editor.view.coordsAtPos(Math.min(group.from + 1, editor.state.doc.content.size)).top - root.top,
          }))
        : [],
    );
  }, [editor, anchorStore, anchors, activeAnchor, value]);

  const locatedSelection=useRef<{id:string|null;done:boolean}>({id:null,done:false});
  // Explicit selection scrolls once. Typing only repaints the anchor positions.
  useEffect(()=>{
    if(locatedSelection.current.id!==activeAnchor)locatedSelection.current={id:activeAnchor,done:false};
    if(!editor||!activeAnchor||locatedSelection.current.done)return;
    const active=anchorsKey.getState(editor.state)?.find(undefined,undefined,spec=>spec.id===activeAnchor)[0];
    if(active){locatedSelection.current.done=true;const {node}=editor.view.domAtPos(active.from);(node instanceof Element?node:node.parentElement)?.scrollIntoView({block:"center",behavior:"smooth"});}
  },[editor,activeAnchor,anchorStore,anchors,value]);

  function changeDocumentBlock(current: Editor, pos: number, action: BlockTurn | "duplicate" | "delete", mode: BlockActionsMode) {
    const { doc, schema } = current.state;
    const block = doc.nodeAt(pos);
    if (!block || doc.resolve(pos).depth !== 0) return;
    if (mode === "actions" && action !== "duplicate" && action !== "delete") {
      const next = turnBlock(current.state, pos, action);
      if (next) dispatchTurn(current, next);
      return;
    }

    const tr = current.state.tr;
    const after = pos + block.nodeSize;
    if (action === "duplicate") tr.insert(after, block);
    else if (action === "delete") tr.delete(pos, after);
    else {
      const nodes = schema.nodes;
      const paragraph = nodes.paragraph.create();
      let next = paragraph;
      switch (action) {
        case "heading-1": case "heading-2": case "heading-3":
          next = nodes.heading.create({ level: Number(action.at(-1)) }); break;
        case "bullet": next = nodes.bulletList.create(null, nodes.listItem.create(null, paragraph)); break;
        case "ordered": next = nodes.orderedList.create(null, nodes.listItem.create(null, paragraph)); break;
        case "task": next = nodes.taskList.create(null, nodes.taskItem.create({ checked: false }, paragraph)); break;
        case "quote": next = nodes.blockquote.create(null, paragraph); break;
        case "code": next = nodes.codeBlock.create(); break;
      }
      tr.insert(after, next);
      tr.setSelection(Selection.near(tr.doc.resolve(Math.min(after + 1, tr.doc.content.size))));
    }
    if (!tr.docChanged) return;
    current.view.dispatch(tr.scrollIntoView());
    current.view.focus();
  }

  function threadPlacement(current: Editor, id: string) {
    return commentPlacement(current, () => anchorsKey.getState(current.state)?.find(undefined, undefined, spec => spec.id === id)[0]?.to);
  }

  function commentOn(current: Editor, from: number, to: number) {
    const anchor = anchorFromSelection(current.state.doc, from, to);
    if (anchor) onComment?.(anchor, commentPlacement(current, () => to));
    return Boolean(anchor);
  }

  function formatSelection(current: Editor, style: PassageStyle) {
    const chain = current.chain().focus();
    switch (style) {
      case "bold": return chain.toggleBold().run();
      case "italic": return chain.toggleItalic().run();
      case "strike": return chain.toggleStrike().run();
      case "underline": return chain.toggleUnderline().run();
      case "code": return chain.toggleCode().run();
    }
  }

  function turnSelection(current: Editor, turn: OverviewBlockTurn) {
    const chain = current.chain().focus();
    switch (turn) {
      case "heading-1": return chain.setHeading({ level: 1 }).run();
      case "heading-2": return chain.setHeading({ level: 2 }).run();
      case "heading-3": return chain.setHeading({ level: 3 }).run();
      case "heading-4": return chain.setHeading({ level: 4 }).run();
      case "bullet": return chain.toggleBulletList().run();
      case "ordered": return chain.toggleOrderedList().run();
      case "task": return chain.toggleTaskList().run();
      case "quote": return chain.toggleBlockquote().run();
      case "code": return chain.toggleCodeBlock().run();
      case "toggle": return current.isActive("details") ? chain.unsetDetails().run() : chain.setDetails().run();
      default: return chain.setParagraph().run();
    }
  }

  function chosenPassage(current: Editor) {
    const { from, to } = current.state.selection;
    const snapshot = current.state.doc;
    const text = snapshot.textBetween(from, to, "\n", " ").trim();
    if (!text) return null;
    const startRect = current.view.coordsAtPos(from);
    const endRect = current.view.coordsAtPos(to);
    return {
      from,
      to,
      text,
      snapshot,
      x: Math.max(8, startRect.left),
      y: Math.max(12, Math.max(startRect.bottom, endRect.bottom) + 12),
    };
  }

  function taskFromDocument(current: Editor, workspace: string) {
    const passage = chosenPassage(current);
    if (!passage) return;
    const title = passage.text.replace(/\s+/g, " ");
    const short = title.length > 120 ? title.slice(0,119) + "…" : title;
    setComposerOpen(true, null, { title: short, description: short === passage.text ? "" : passage.text,
      projectId: projectId ?? undefined, preferDocked: true, onCreated: (task) => {
        if (current.isDestroyed || !current.isEditable || !current.state.doc.eq(passage.snapshot)) return;
        const href = new URL(entityHref(workspace, { kind: "task", id: task.id }), location.origin).href;
        current.commands.insertContentAt({ from: passage.from, to: passage.to },
          { type: "text", text: href, marks: [{ type: "link", attrs: { href } }] });
      },
    });
  }

  // Finds the text block level with the pointer, wherever across the row the pointer is.
  const trackBlock = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!editor || !onComment) return;
    const text = editor.view.dom.getBoundingClientRect();
    const left = Math.min(text.right - 1, Math.max(text.left + 1, event.clientX));
    const found = editor.view.posAtCoords({ left, top: event.clientY });
    const $pos = found ? editor.state.doc.resolve(found.pos) : null;
    if (!$pos || !$pos.parent.isTextblock || $pos.parent.content.size === 0) {
      setHovered(null);
      return;
    }
    const from = $pos.start();
    const to = $pos.end();
    const block = $pos.depth >= 1 ? $pos.before(1) : 0;
    const top = editor.view.coordsAtPos(from).top - event.currentTarget.getBoundingClientRect().top;
    setHovered((current) =>
      current?.from === from && current.to === to && current.top === top && current.block === block
        ? current
        : { from, to, top, block }
    );
  };

  function finishDocumentBlockDrag() {
    docBlockDrag.current = null;
    setDocBlockDragging(false);
    setDocDropLine(null);
  }

  function documentBlockDestination(y: number) {
    const frame = frameRef.current;
    if (!editor || !frame || !docBlockDrag.current || !editor.state.doc.eq(docBlockDrag.current.source)) return null;
    const view = editor.view;
    const topLevel: Array<{ pos: number; element: Element }> = [];
    view.state.doc.forEach((_node, pos) => {
      const element = view.nodeDOM(pos);
      if (element instanceof Element) topLevel.push({ pos, element });
    });
    if (!topLevel.length || topLevel.length !== view.state.doc.childCount) return null;
    const boundary = blockBoundaryAtY(y, topLevel.length, i => topLevel[i].element.getBoundingClientRect());
    const next = topLevel[boundary];
    const last = topLevel[topLevel.length - 1];
    const marker = (next ?? last).element.getBoundingClientRect();
    const box = frame.getBoundingClientRect();
    const target = view.dom.getBoundingClientRect();
    return {
      pos: next?.pos ?? view.state.doc.content.size,
      line: { y: (next ? marker.top : marker.bottom) - box.top, left: target.left + 8 - box.left, right: box.right - target.right + 8 },
    };
  }

  return (
    <div
      ref={frameRef}
      data-comment-gutter={onComment || marginCounts.length > 0 ? "" : undefined}
      className={`document-editor relative ${onComment || marginCounts.length > 0 ? "pr-7" : ""}`}
      onMouseMove={trackBlock}
      onMouseLeave={() => setHovered(null)}
    >
      {editor && editable && (
        <DragHandle
          editor={editor}
          className="drag-handle flex items-center"
          computePositionConfig={handlePosition}
          onNodeChange={({ editor: handleEditor, node, pos }) => {
            const element = node?.isTextblock ? handleEditor.view.nodeDOM(pos) : null;
            handleTextElement.current = element instanceof HTMLElement ? element : null;
            setHandleBlock(node ? { pos, name: node.type.name } : null);

          }}
          onElementDragStart={(event) => {
            setTurnMenu(null);
            if (!(event.target instanceof Element) || !event.target.closest("[data-testid=doc-block-handle], .drag-handle")) return;
            const from = handleBlock?.pos;
            if (from === undefined || from < 0) return;
            const { doc, selection } = editor.state;
            const node = doc.nodeAt(from);
            if (!node || doc.resolve(from).depth !== 0) return;
            // Whole-block moves use the gutter; leave multi-block and text drags to ProseMirror.
            if (!selection.empty && (selection.from < from || selection.to > from + node.nodeSize)) return;
            docBlockDrag.current = { from, source: doc };
            if (frameRef.current) docDropLeft.current = blockDropLeftInset(frameRef.current);
            setDocBlockDragging(true);
          }}
          onElementDragEnd={finishDocumentBlockDrag}
        >
          <button type="button" aria-label={t("Insert block")} title={t("Insert block")} data-testid="doc-add-block"
            onDragStart={(event) => { event.preventDefault(); event.stopPropagation(); }}
            onClick={(event) => {
              if (handleBlock) setTurnMenu({ anchor: event.currentTarget, pos: handleBlock.pos, mode: "insert" });
            }}
            className={`size-4 ${EDITOR_GUTTER_BUTTON}`}>
            <Plus size={14} aria-hidden />
          </button>
          <button type="button" data-testid="doc-block-handle"
            title={t("Drag to move. Click for actions.")} aria-label={t("Block actions")}
            onClick={(event) => {
              if (handleBlock) setTurnMenu({ anchor: event.currentTarget, pos: handleBlock.pos, mode: "actions" });
            }}
            className={`relative size-5 cursor-grab active:cursor-grabbing ${EDITOR_GUTTER_BUTTON} md-block-grab-target`}>
            <GripVertical size={14} aria-hidden />
          </button>
        </DragHandle>
      )}
      {docBlockDragging && <div
        aria-hidden
        data-document-block-drop-zone
        className="absolute -inset-y-1 right-0 z-20"
        style={{ left: docDropLeft.current }}
        onDragOver={(event) => {
          const dest = documentBlockDestination(event.clientY);
          if (!dest) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDocDropLine(previous => previous && previous.y === dest.line.y &&
            previous.left === dest.line.left && previous.right === dest.line.right ? previous : dest.line);
        }}
        onDragLeave={() => setDocDropLine(null)}
        onDrop={(event) => {
          const started = docBlockDrag.current;
          const dest = documentBlockDestination(event.clientY);
          event.preventDefault();
          event.stopPropagation();
          finishDocumentBlockDrag();
          if (!editor || !started || !dest) return;
          const { doc, tr } = editor.state;
          const node = doc.nodeAt(started.from);
          if (!node || dest.pos === started.from || dest.pos === started.from + node.nodeSize) return;
          tr.delete(started.from, started.from + node.nodeSize);
          tr.insert(tr.mapping.map(dest.pos), node);
          editor.view.dispatch(tr);
        }}
      />}
      {docDropLine && <div aria-hidden data-document-block-drop-indicator
        className="pointer-events-none absolute z-30 h-0.5 -translate-y-1/2 rounded bg-accent"
        style={{ top: docDropLine.y, left: docDropLine.left, right: docDropLine.right }} />}
      {editor && turnMenu && (
        <BlockActions key={`${turnMenu.mode}:${turnMenu.pos}`} anchor={turnMenu.anchor} mode={turnMenu.mode}
          onClose={() => setTurnMenu(null)} testId="doc-turn-into"
          onType={turnMenu.mode === "insert" || canTurnBlock(editor.state.doc.nodeAt(turnMenu.pos)?.type.name ?? "")
            ? (turn) => changeDocumentBlock(editor, turnMenu.pos, turn, turnMenu.mode) : undefined}
          onDuplicate={() => changeDocumentBlock(editor, turnMenu.pos, "duplicate", "actions")}
          onDelete={() => changeDocumentBlock(editor, turnMenu.pos, "delete", "actions")} />
      )}
      {editor && (
        <BubbleMenu
          editor={editor}
          pluginKey={documentSelectionMenu}
          shouldShow={({ editor: current, state, view, element }) =>
            !selectionPointerDown.current && !contextAt && !selectionAi &&
            !state.selection.empty &&
            !current.isActive("codeBlock") &&
            !current.isActive("image") &&
            (view.hasFocus() || element.contains(document.activeElement))
          }
          style={contextAt || selectionAi ? { display: "none" } : undefined}
        >
          {!contextAt && !selectionAi && (
            <div
              className={`max-w-[calc(100vw-16px)] ${SELECTION_TOOLBAR_CLASS}`}
              data-doc-selection-toolbar role="toolbar" aria-label={t("Selection formatting")}
            >
              {/* Annotation p09-4 (2026-12-05): the selection menu as redesigned in 3.0.0. */}
              {editable && <SelectionFormatActions onFormat={(style) => formatSelection(editor, style)}
                active={(style) => editor.isActive(style)} onTurn={(turn) => turnSelection(editor, turn)}
                linkControl={<SelectionStyleButtons editor={editor} />} />}
              {(editable || onComment) && <span className="mx-0.5 h-3.5 w-px bg-border" aria-hidden />}
              {editable && workspaceId && <SelectionTool label={t("Create task from selection")} onClick={() => taskFromDocument(editor, workspaceId)}>
                <SquareArrowOutUpRight size={14} />
              </SelectionTool>}
              {editable && workspaceId && aiReady && <SelectionTool label={t("Edit with AI")} onClick={() => setSelectionAi(chosenPassage(editor))}>
                <MousePointer2 size={14} />
              </SelectionTool>}
              {onComment && <SelectionTool label={t("Comment on selection")} onClick={() => {
                const { from, to } = editor.state.selection;
                commentOn(editor, from, to);
              }}><MessageSquare size={14} /></SelectionTool>}
              {editable && editor.isActive("table") && (
                <>
                  <span className="mx-0.5 h-4 w-px bg-border" />
                  <TableEditButtons editor={editor} />
                </>
              )}
            </div>
          )}
        </BubbleMenu>
      )}
      {editor && editable && (
        <BubbleMenu
          editor={editor}
          pluginKey="docTableMenu"
          shouldShow={({ editor: current, state, view }) =>
            state.selection.empty && current.isActive("table") && view.hasFocus()
          }
          className="rounded-md border border-border bg-overlay p-0.5 shadow-md"
          data-testid="doc-table-menu"
        >
          <TableEditButtons editor={editor} vertical />
        </BubbleMenu>
      )}
      {selectionAi && workspaceId && editor && <AiEditPanel workspaceId={workspaceId} x={selectionAi.x} y={selectionAi.y}
        target={{mode:"selection",text:selectionAi.text,context:selectionAi.snapshot.textContent,
          allowTasks:false,allowContinue:false,acceptLabel:t("Replace")}}
        onClose={() => setSelectionAi(null)}
        onAccept={(text) => {
          if (editor.isDestroyed || !editor.isEditable || !editor.state.doc.eq(selectionAi.snapshot)) {
            toast(t("The document changed. Generate the edit again before replacing it."));
            return;
          }
          editor.commands.insertContentAt({ from:selectionAi.from,to:selectionAi.to }, { type:"text",text });
          setSelectionAi(null);
        }} />}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        data-doc-file-input
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          if (files.length) insertRef.current(files);
        }}
      />
      {/* Blocks are inserted with "/" or from the right-click menu, and a table is edited from
          its bubble menu or the right-click menu, so the editor has no toolbar row above it. */}
      {uploads.some(item=>item.status!=="done")&&<div className="mb-2 space-y-1 text-small text-muted" aria-live="polite">{uploads.filter(item=>item.status!=="done").map(item=><div key={item.id} className="flex flex-wrap items-center gap-2"><span className="tabular-nums">{t(item.status==="uploading"?"Uploading {name} {progress}%":item.status==="queued"?"Waiting to upload {name}":item.status==="failed"?"Could not upload {name}":"Upload of {name} cancelled",{name:item.file.name,progress:String(item.progress)})}</span>{item.error&&<span role="alert" className="text-danger">{t(item.error)}</span>}{["queued","uploading"].includes(item.status)?<button type="button" onClick={()=>{item.controller.abort();uploadsRef.current=uploadsRef.current.map(row=>row.id===item.id?{...row,status:"cancelled"}:row);setUploads(uploadsRef.current);}}>{t("Cancel")}</button>:<><button type="button" onClick={()=>{if(editor&&!editor.isDestroyed)editor.view.dispatch(editor.state.tr.setMeta(uploadMarkersKey,{remove:item.id}));uploadsRef.current=uploadsRef.current.filter(row=>row.id!==item.id);setUploads(uploadsRef.current);}}>{t("Dismiss")}</button>{item.status!=="done"&&<button type="button" disabled={!editable} onClick={()=>void runUpload.current(item)}>{t("Retry")}</button>}</>}</div>)}</div>}
      <Context.Root onOpenChange={(open)=>{if(!open)setContextAt(null);}}>
        <Context.Trigger asChild disabled={!editable||!editor}>
          <div onContextMenuCapture={(event)=>{
            // Shift + right-click keeps the browser's own menu (spelling, inspect).
            if(event.shiftKey||!editor||!editable){event.stopPropagation();return;}
            const view=editor.view;
            const target=event.target as HTMLElement;
            const picture=target.closest("img");const image=picture?(picture.dataset.originalSrc||picture.getAttribute("src")):null;
            const at=view.posAtCoords({left:event.clientX,top:event.clientY});
            const {from,to}=editor.state.selection;
            if(at&&(from===to||at.pos<from||at.pos>to))editor.commands.setTextSelection(at.pos);
            skipMenuRestore.current = false;
            setContextAt({image,table:editor.isActive("table"),range:!editor.state.selection.empty});
          }}>
            <EditorContent editor={editor} />
          </div>
        </Context.Trigger>
        {editor&&contextAt&&(
          <Context.Portal>
            <Context.Content collisionPadding={8} onCloseAutoFocus={(event)=>{event.preventDefault();if(!skipMenuRestore.current)editor.view.focus();skipMenuRestore.current=false;}} className="z-[90] max-h-[80dvh] min-w-52 overflow-y-auto rounded-lg border border-border bg-overlay p-1 text-body shadow-xl" data-testid="doc-context-menu">
              <ContextItem disabled={!contextAt.range} onSelect={()=>{editor.view.focus();document.execCommand("cut");}}>{t("Cut")}<Shortcut keys="⌘X"/></ContextItem>
              <ContextItem disabled={!contextAt.range} onSelect={()=>{editor.view.focus();document.execCommand("copy");}}>{t("Copy")}<Shortcut keys="⌘C"/></ContextItem>
              <ContextItem onSelect={()=>void (async ()=>{await new Promise<void>((resolve)=>requestAnimationFrame(()=>resolve()));editor.view.focus();if(await triggerNativePaste(false))return;const text=await readClipboardText();if(text)editor.chain().focus().insertContent({type:"text",text}).run();})()}>{t("Paste")}<Shortcut keys="⌘V"/></ContextItem>
              <ContextItem onSelect={()=>void (async ()=>{await new Promise<void>((resolve)=>requestAnimationFrame(()=>resolve()));editor.view.focus();if(await triggerNativePaste(true))return;const text=await readClipboardText();if(text)editor.chain().focus().insertContent({type:"text",text}).run();})()}>{t("Paste as plain text")}<Shortcut keys="⌘⇧V"/></ContextItem>
              <ContextItem onSelect={()=>{editor.chain().focus().selectAll().run();}}>{t("Select all")}<Shortcut keys="⌘A"/></ContextItem>
              {contextAt.range && !editor.isActive("codeBlock") && !contextAt.image && (
                <>
                  <Context.Separator className="my-1 h-px bg-border"/>
                  <ContextItem onSelect={() => editor.chain().focus().toggleStrike().run()}>
                    <Strikethrough size={14} />{t("Strikethrough")}
                  </ContextItem>
                  <Context.Sub>
                    <Context.SubTrigger className={`${COLOR_ITEM} data-[state=open]:bg-elevated`}>
                      <TextColorIcon color={documentColor(String(editor.getAttributes("textStyle").color ?? ""))} />
                      {t("Text color")}<ChevronRight size={13} className="ml-auto text-faint" />
                    </Context.SubTrigger>
                    <Context.Portal>
                      <Context.SubContent collisionPadding={8} className="z-[91] min-w-36 rounded-lg border border-border bg-overlay p-1 text-body shadow-xl">
                        <Context.RadioGroup value={documentColor(String(editor.getAttributes("textStyle").color ?? "")) ?? ""}
                          onValueChange={(value) => setSelectionColor(editor, value || null)}>
                          {COLOR_OPTIONS.map(([label, color]) => (
                            <Context.RadioItem className={COLOR_ITEM} key={label} value={color ?? ""}>
                              <TextColorIcon color={color} />{t(label)}
                              <Context.ItemIndicator className="ml-auto" aria-hidden>✓</Context.ItemIndicator>
                            </Context.RadioItem>
                          ))}
                        </Context.RadioGroup>
                      </Context.SubContent>
                    </Context.Portal>
                  </Context.Sub>
                </>
              )}
              {onComment&&(
                <>
                  <Context.Separator className="my-1 h-px bg-border"/>
                  <ContextItem onSelect={()=>{
                    const {$from,from,to,empty}=editor.state.selection;
                    skipMenuRestore.current = commentOn(editor, empty ? $from.start() : from, empty ? $from.end() : to);
                  }}>{t("Comment")}</ContextItem>
                </>
              )}
              <Context.Separator className="my-1 h-px bg-border"/>
              <Context.Sub>
                <Context.SubTrigger className="flex cursor-default items-center gap-2 rounded px-2 py-1.5 outline-none data-[highlighted]:bg-elevated data-[state=open]:bg-elevated">{t("Insert")}<ChevronRight size={13} className="ml-auto text-faint"/></Context.SubTrigger>
                <Context.Portal>
                  <Context.SubContent collisionPadding={8} className="z-[91] max-h-[70dvh] min-w-48 overflow-y-auto rounded-lg border border-border bg-overlay p-1 text-body shadow-xl">
                    {COMMANDS.map(command=>(
                      <ContextItem key={command.label} onSelect={()=>window.setTimeout(()=>command.run(editor,{from:editor.state.selection.to,to:editor.state.selection.to}),20)}>
                        <command.icon size={14}/>{t(command.label)}
                      </ContextItem>
                    ))}
                  </Context.SubContent>
                </Context.Portal>
              </Context.Sub>
              {contextAt.table&&(
                <Context.Sub>
                  <Context.SubTrigger className="flex cursor-default items-center gap-2 rounded px-2 py-1.5 outline-none data-[highlighted]:bg-elevated data-[state=open]:bg-elevated">{t("Table")}<ChevronRight size={13} className="ml-auto text-faint"/></Context.SubTrigger>
                  <Context.Portal>
                    <Context.SubContent collisionPadding={8} className="z-[91] min-w-44 rounded-lg border border-border bg-overlay p-1 text-body shadow-xl">
                      {([["Add row",()=>editor.chain().focus().addRowAfter().run()],["Delete row",()=>editor.chain().focus().deleteRow().run()],["Add column",()=>editor.chain().focus().addColumnAfter().run()],["Delete column",()=>editor.chain().focus().deleteColumn().run()],["Toggle header",()=>editor.chain().focus().toggleHeaderRow().run()],["Delete table",()=>editor.chain().focus().deleteTable().run()]] as const).map(([label,run])=>(
                        <ContextItem key={label} onSelect={()=>window.setTimeout(()=>run(),20)}>{t(label)}</ContextItem>
                      ))}
                    </Context.SubContent>
                  </Context.Portal>
                </Context.Sub>
              )}
              {contextAt.image && safeEditorImageSrc(contextAt.image) && (
                <>
                  <Context.Separator className="my-1 h-px bg-border"/>
                  <ContextItem onSelect={()=>{const safe=safeEditorImageSrc(contextAt.image!);if(!safe)return;const link=document.createElement("a");link.href=safe;link.download="";link.rel="noopener noreferrer";link.click();}}>{t("Download original")}</ContextItem>
                </>
              )}
            </Context.Content>
          </Context.Portal>
        )}
      </Context.Root>
      {marginCounts.map((group) => (
        <button
          key={group.from}
          type="button"
          data-testid="doc-comment-count"
          title={t(group.count === 1 ? "{count} comment" : "{count} comments", { count: group.count })}
          aria-label={t(group.count === 1 ? "{count} comment" : "{count} comments", { count: group.count })}
          style={{ top: group.top }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => editor && onAnchorClick?.(group.ids[0], threadPlacement(editor, group.ids[0]))}
          className={`absolute right-0 flex h-6 min-w-6 items-center justify-center rounded px-1 text-small tabular-nums ${
            group.ids.includes(activeAnchor ?? "") ? "bg-elevated text-text" : "text-muted hover:bg-elevated hover:text-text"
          }`}
        >
          {group.count}
        </button>
      ))}
      {editor && onComment && hovered && !marginCounts.some((group) => group.from === hovered.block) && (
        <button
          type="button"
          data-testid="block-comment"
          title={t("Comment")}
          aria-label={t("Comment")}
          style={{ top: hovered.top }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            const end = Math.min(hovered.to, editor.state.doc.content.size);
            commentOn(editor, hovered.from, end);
          }}
          className="absolute right-0 flex h-6 w-6 items-center justify-center rounded text-faint transition-colors hover:bg-elevated hover:text-text"
        >
          <MessageSquarePlus size={14} />
        </button>
      )}
      {mentionMenu && mentionMenu.items.length > 0 && (
        <SuggestionMenu rect={mentionMenu.rect} context={editor?.view.dom} testId="doc-mention-menu">
          <div className="px-2 pb-1 pt-1 text-caption text-faint">{t("Mentions")}</div>
          {mentionMenu.items.map((member, index) => (
            <button
              key={member.id}
              type="button"
              role="option"
              aria-selected={index === mentionMenu.selected}
              onMouseDown={(event) => {
                event.preventDefault();
                mentionMenu.pick(member);
              }}
              className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-body ${
                index === mentionMenu.selected ? "bg-elevated text-text" : "text-muted"
              }`}
            >
              <AssigneeAvatar displayName={member.displayName} avatar={member.avatar} size={16} />
              <span className="min-w-0 flex-1 truncate">{member.displayName}</span>
              <span className="truncate text-small text-faint">@{member.username}</span>
            </button>
          ))}
          {mentionWarning && mentionMenu.items[mentionMenu.selected] && mentionMenu.items[mentionMenu.selected].id !== mentionWarning.ownerId && (
            <div className="mt-1 flex items-center gap-2 border-t border-border px-2 pb-1 pt-1.5 text-small text-muted">
              <span className="min-w-0 flex-1">{t("{names} cannot see this document.", { names: mentionMenu.items[mentionMenu.selected].displayName })}</span>
              {mentionWarning.onShare && (
                <button type="button" onMouseDown={(event) => { event.preventDefault(); mentionWarning.onShare?.(); }} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small shrink-0 border border-border font-medium text-text bg-bg hover:bg-active">
                  {t("Share with workspace")}
                </button>
              )}
            </div>
          )}
        </SuggestionMenu>
      )}
      {pageMenu && pageMenu.items.length > 0 && (
        <SuggestionMenu rect={pageMenu.rect} context={editor?.view.dom} testId="doc-page-link-menu">
          {pageMenu.items.map((page, index) => (
            <button
              key={page.id}
              type="button"
              role="option"
              aria-selected={index === pageMenu.selected}
              data-page-link-option={page.id}
              onMouseDown={(event) => {
                event.preventDefault();
                pageMenu.pick(page);
              }}
              className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-body ${
                index === pageMenu.selected ? "bg-elevated text-text" : "text-muted"
              }`}
            >
              <span className="shrink-0 text-lead leading-none">{page.icon ?? <FileText size={13} />}</span>
              <span className="min-w-0 flex-1 truncate">{page.title}</span>
              {page.path && <span className="max-w-40 truncate text-small text-faint">{page.path}</span>}
            </button>
          ))}
        </SuggestionMenu>
      )}
      {menu && menu.items.length > 0 && (
        <EditorCommandMenu items={menu.items} selected={menu.selected} rect={menu.rect}
          context={editor?.view.dom} onPick={menu.pick}
          onHover={(index) => setMenu((current) => current ? { ...current, selected: index } : current)} />
      )}
    </div>
  );
});
