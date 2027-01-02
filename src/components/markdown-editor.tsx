"use client";

import { blockBoundaryAtY, blockDropLeftInset } from "@/lib/editor/block-drop";
import { resolveEntityHref } from "@/lib/editor/entity-link";
import { resolveProjectLink } from "@/lib/ui/entity-actions";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  FileText,
  GripVertical,
  Plus,
} from "lucide-react";
import {
  MarkdownBlock,
  IssueChip,
  EntityReferenceLink,
  ProjectReferenceChip,
  type IssueContext,
  type PageContext,
  type PageRefEntry,
} from "@/components/markdown";
import {
  CodeCardToolbar,
  CodeTokens,
  useLineNumbers,
} from "@/components/code-block-controls";
import { overviewSpacingKeys, paragraphSpacingVariables, type OverviewSpacing } from "@/lib/overview-paragraph-spacing";
import { tokenize } from "@/lib/code-highlight";
import { indexAt, normalizeWithMap } from "@/lib/ui/markdown-text-map";
import {
  applyInlineStyle,
  bulletMarkerLevels,
  ESCAPABLE,
  formatBlockSpan,
  tokenizeInline,
  INDENT,
  occurrenceAt,
  moveInlineTask,
  replacePassage,
  pageReferenceMarkdown,
  parseBlock,
  safeHref,
  setCodeLang,
  setTodoChecked,
  splitBlocks,
  visiblePassage,
  type BlockSpan,
  type PassageAnchor,
  type PassageStyle,
} from "@/lib/markdown";
import { BlockActions, type BlockActionsMode } from "./ui/block-actions";
import { BASIC_EDITOR_COMMANDS, EDITOR_GUTTER_BUTTON, EditorCommandMenu, filterEditorCommands, type BasicEditorCommand, type EditorCommand } from "./ui/editor-command-menu";
import type { BlockTurn } from "@/lib/editor/block-turn";
import { useT } from "@/components/i18n-context";

type Marker =
  | { kind: "none"; depth: number }
  | { kind: "heading"; depth: number; level: number }
  | { kind: "bullet"; depth: number }
  | { kind: "ordered"; depth: number; n: number }
  | { kind: "todo"; depth: number; checked: boolean }
  | { kind: "quote"; depth: number }
  | { kind: "code"; depth: number; lang: string }
  | { kind: "divider"; depth: number };

type Command = EditorCommand & { insert: string; stage?: "pages" };
const MARKDOWN_INSERT: Record<BasicEditorCommand, string> = {
  paragraph: "", "heading-1": "# ", "heading-2": "## ", "heading-3": "### ",
  bullet: "- ", ordered: "1. ", task: "- [ ] ", quote: "> ", code: "```", divider: "---",
};
const COMMANDS: Command[] = [
  ...BASIC_EDITOR_COMMANDS.map((entry) => ({ ...entry, insert: MARKDOWN_INSERT[entry.id] })),
  { id: "document", label: "Document", hint: "Link a doc from this workspace", keywords: "doc page embed link reference", insert: "", icon: FileText, stage: "pages" },
];

const SLASH = /^\/([^\n]*)$/;
const FENCE = "```";
// Notion opens a code block on the space after the fence; the language is optional,
// so both "``` " and "```ts " land here.
const FENCE_OPEN = /^```([\w+#.-]*)\s$/;
const FENCE_ONLY = /^```([\w+#.-]*)$/;
const HEADING = /^(#{1,6})\s(.*)$/;
const TODO = /^([-*+])\s\[([ xX])\]\s?(.*)$/;
const BULLET = /^([-*+])\s(.*)$/;
const ORDERED = /^(\d+)([.)])\s(.*)$/;
const QUOTE = /^>\s?(.*)$/;
const DIVIDER = /^(-{3,}|\*{3,}|_{3,})$/;
// Notion lets you open a to-do by typing the brackets alone.
const TODO_SHORTHAND = /^\[([ xX]?)\]\s?(.*)$/;

const HEADING_SIZE = [
  "text-heading",
  "text-title",
  "text-lead leading-[1.38]",
  "text-body leading-[1.45]",
  "text-body leading-[1.45]",
  "text-body leading-[1.45]",
];

const PROSE_HEADING_SIZE = [
  "text-heading",
  "text-title",
  "text-lead leading-[1.38]",
  "text-prose leading-[1.42]",
  "text-prose leading-[1.42]",
  "text-prose leading-[1.42]",
];

const MAX_DEPTH = 4;
const INDENT_PX = 20;

function depthOfIndent(indent: string): number {
  return Math.min(MAX_DEPTH, Math.floor(indent.length / INDENT.length));
}

// A block is stored as Markdown but edited as the text you actually want to see: the
// marker (`# `, `- `, the ``` fences) is peeled off into `marker` and rendered as the
// glyph or style it stands for, so it never shows up in the caret's way. Multi-line
// bodies keep their source — a per-line gutter would drift as soon as an item wraps.
function splitMarker(raw: string): { marker: Marker; body: string } {
  const lines = raw.split("\n");
  if (lines[0].startsWith(FENCE)) {
    const last = lines[lines.length - 1];
    const closing = lines.length > 1 && last.trimStart().startsWith(FENCE);
    return {
      marker: { kind: "code", depth: 0, lang: lines[0].slice(FENCE.length).trim() },
      body: (closing ? lines.slice(1, -1) : lines.slice(1)).join("\n"),
    };
  }

  const first = lines[0];
  const depth = depthOfIndent(/^\s*/.exec(first)![0]);
  const text = first.slice(/^\s*/.exec(first)![0].length);

  if (lines.length > 1) {
    // A soft-broken block keeps its source verbatim, or a two-line quote would lose
    // the `>` on the second line when it is written back. Only the first line's indent
    // is moved into `depth`, because `joinMarker` puts it back from there.
    return { marker: { kind: "none", depth }, body: raw.slice(first.length - text.length) };
  }
  if (DIVIDER.test(text)) return { marker: { kind: "divider", depth }, body: "" };
  const todo = TODO.exec(text);
  if (todo) return { marker: { kind: "todo", depth, checked: todo[2] !== " " }, body: todo[3] };
  const heading = HEADING.exec(text);
  if (heading) return { marker: { kind: "heading", depth, level: heading[1].length }, body: heading[2] };
  const bullet = BULLET.exec(text);
  if (bullet) return { marker: { kind: "bullet", depth }, body: bullet[2] };
  const ordered = ORDERED.exec(text);
  if (ordered) return { marker: { kind: "ordered", depth, n: Number(ordered[1]) }, body: ordered[3] };
  const quote = QUOTE.exec(text);
  if (quote) return { marker: { kind: "quote", depth }, body: quote[1] };
  // The first line's indent lives in `depth` (drawn as a margin) and must not also stay
  // in the body: `joinMarker` writes the padding back, so keeping both added a level of
  // spaces on every Enter.
  return { marker: { kind: "none", depth }, body: text };
}

function joinMarker(marker: Marker, body: string): string {
  if (marker.kind === "code") return `${FENCE}${marker.lang}\n${body}\n${FENCE}`;
  if (marker.kind === "divider") return "---";
  const pad = INDENT.repeat(marker.depth);
  switch (marker.kind) {
    case "heading":
      return `${pad}${"#".repeat(marker.level)} ${body}`;
    case "bullet":
      return `${pad}- ${body}`;
    case "ordered":
      return `${pad}${marker.n}. ${body}`;
    case "todo":
      return `${pad}- [${marker.checked ? "x" : " "}] ${body}`;
    case "quote":
      return `${pad}> ${body}`;
    default:
      // A soft-broken paragraph keeps its extra lines flush; only the block indents.
      return body.includes("\n") ? body.split("\n").map((l, i) => (i ? l : `${pad}${l}`)).join("\n") : `${pad}${body}`;
  }
}

function markdownTurn(turn: BlockTurn, depth = 0): Marker {
  switch (turn) {
    case "heading-1": return { kind: "heading", level: 1, depth };
    case "heading-2": return { kind: "heading", level: 2, depth };
    case "heading-3": return { kind: "heading", level: 3, depth };
    case "bullet": return { kind: "bullet", depth };
    case "ordered": return { kind: "ordered", depth, n: 1 };
    case "task": return { kind: "todo", depth, checked: false };
    case "quote": return { kind: "quote", depth };
    case "code": return { kind: "code", depth: 0, lang: "" };
    default: return { kind: "none", depth };
  }
}

function isBlank(marker: Marker, body: string) {
  return body.trim() === "" && marker.kind !== "code" && marker.kind !== "divider";
}

const LIST_KINDS = new Set(["bullet", "ordered", "todo"]);

// `splitBlocks` keeps a list run as one block, but Notion edits one item at a time, so
// the editor breaks such a run into single-line blocks and glues them back with a bare
// newline on save — which is what keeps `- a` / `- b` a single list in stored Markdown.
function editBlocks(src: string): string[] {
  return splitBlocks(src).flatMap((block) => {
    const lines = block.split("\n");
    if (lines.length < 2) return [block];
    const kinds = lines.map((line) => splitMarker(line).marker.kind);
    return kinds.every((kind) => kind === kinds[0] && LIST_KINDS.has(kind)) ? lines : [block];
  });
}

function joinBlocks(blocks: string[]): string {
  let out = "";
  let prev: string | null = null;
  let blanks = 0;
  for (const block of blocks) {
    // An empty block is a line the author left blank; it is written as one extra
    // newline on top of the ordinary blank-line separator, which is what `splitBlocks`
    // reads back as an empty block.
    if (block.trim() === "") {
      blanks += 1;
      continue;
    }
    const kind = block.includes("\n") ? null : splitMarker(block).marker.kind;
    const continues = blanks === 0 && kind !== null && LIST_KINDS.has(kind) && kind === prev;
    if (out === "") out = block;
    else if (continues) out += `\n${block}`;
    else out += `\n\n${"\n".repeat(blanks)}${block}`;
    blanks = 0;
    prev = kind;
  }
  // A document that ends on a blank line keeps it: two newlines per trailing empty
  // block, the same count `splitBlocks` reads back as one. A document with no lines at
  // all stays empty instead of becoming whitespace.
  const tail = blanks > 0 && out !== "" ? "\n".repeat(blanks + 1) : "";
  return out.replace(/\s+$/, "") + tail;
}

// Same indentation rule for a block that is not currently open in the textarea. Code
// gets leading spaces on each line; everything with a marker nests one level.
function indentRaw(raw: string, out: boolean): string {
  const parsed = splitMarker(raw);
  if (parsed.marker.kind === "divider") return raw;
  if (parsed.marker.kind === "code") {
    const body = parsed.body
      .split("\n")
      .map((line) => {
        if (out) return line.startsWith(INDENT) ? line.slice(INDENT.length) : line.replace(/^\t/, "");
        return line.trim() === "" ? line : `${INDENT}${line}`;
      })
      .join("\n");
    return joinMarker(parsed.marker, body);
  }
  const depth = Math.min(MAX_DEPTH, Math.max(0, parsed.marker.depth + (out ? -1 : 1)));
  return depth === parsed.marker.depth ? raw : joinMarker({ ...parsed.marker, depth }, parsed.body);
}

// Notion-style input rules: the marker is recognised the moment it is complete, so
// typing "# " turns the line into a heading and "``` " opens a code block. A bare
// fence waits for the space (or Enter) so the user can still type a language after it.
function adoptMarker(body: string): { marker: Marker; body: string } | null {
  if (!body.includes("\n")) {
    const fence = FENCE_OPEN.exec(body);
    if (fence) return { marker: { kind: "code", depth: 0, lang: fence[1] }, body: "" };
  }
  const indent = /^\s*/.exec(body)![0];
  const text = body.slice(indent.length);
  // Notion opens a quote when a straight quotation mark is followed by a space.
  if (text === '" ') {
    return { marker: { kind: "quote", depth: depthOfIndent(indent) }, body: "" };
  }
  const shorthand = TODO_SHORTHAND.exec(text);
  if (shorthand && shorthand[2] === "") {
    return {
      marker: {
        kind: "todo",
        depth: depthOfIndent(indent),
        checked: shorthand[1] === "x" || shorthand[1] === "X",
      },
      body: "",
    };
  }
  const marker = splitMarker(body);
  return marker.marker.kind === "none" ? null : marker;
}

/* ------------------------------------------------------------------ *
 * Live inline styling
 *
 * The caret lives in a transparent <textarea>; everything you read on screen is this
 * mirror layer painted underneath it. Because the mirror has to keep the textarea's
 * exact character advances, styles are limited to ones that do not change glyph
 * widths on an ordinary line; formatted text uses the reader’s typography and a
 * mapped caret. The source is retained inside the edit buffer; every recognized
 * delimiter has a zero-width position in the visual layer, even beside the caret.
 * ------------------------------------------------------------------ */

type GhostNode =
  | { type: "text"; text: string; start: number }
  | { type: "styled"; kind: string; pre: string; inner: string; post: string; start: number; color?: string };

function ghostNodes(src: string): GhostNode[] {
  return tokenizeInline(src).flatMap<GhostNode>((token) => {
    if (token.type !== "text") {
      // A label-less link displays its URL, whose raw location follows the empty label.
      const startOfText = token.type === "link" && src[token.inner] === "]" && src[token.inner + 1] === "("
        ? token.inner + 2 : token.inner;
      const inner = src.slice(startOfText, startOfText + token.text.length);
      return [{ type: "styled", kind: token.type === "issue" ? "link" : token.type, start: token.start,
        pre: src.slice(token.start, startOfText), inner, post: src.slice(startOfText + inner.length, token.end), color: token.color }];
    }
    const parts: GhostNode[] = [];
    let start = token.start;
    for (let i = start; i < token.end - 1; i++) {
      if (src[i] !== "\\" || !ESCAPABLE.test(src[i + 1])) continue;
      if (i > start) parts.push({ type: "text", text: src.slice(start, i), start });
      parts.push({ type: "styled", kind: "escape", pre: "\\", inner: src[i + 1], post: "", start: i });
      start = i + 2;
      i++;
    }
    if (start < token.end) parts.push({ type: "text", text: src.slice(start, token.end), start });
    return parts;
  });
}

// The open line is a transparent textarea over an inert mirror, so a link there has no
// anchor to catch the click. Reading the same inline pass that draws the mirror lets a
// click on a link's label behave the way it does in a finished block.
function linkHrefAt(src: string, at: number): string | null {
  if (at < 0) return null;
  for (const node of ghostNodes(src)) {
    if (node.type !== "styled" || node.kind !== "link" || node.inner.length === 0) continue;
    const from = node.start + node.pre.length;
    if (at < from || at > from + node.inner.length) continue;
    const href = /^\]\(([^)\s]+)\)$/.exec(node.post)?.[1];
    if (!href) return null;
    const safe = safeHref(href);
    return safe === "#" ? null : safe;
  }
  return null;
}

// The text a reader can see between two textarea offsets: emphasis markers are hidden
// by the ghost layer, so a quote taken here is the same one a rendered selection gives.
function visibleFragments(src: string, offset = 0, depth = 0): Array<{ text: string; start: number }> {
  return ghostNodes(src).flatMap((node) => {
    if (node.type === "text") return [{ text: node.text, start: offset + node.start }];
    const start = offset + node.start + node.pre.length;
    return node.kind === "color" && depth < 6 ? visibleFragments(node.inner, start, depth + 1) : [{ text: node.inner, start }];
  });
}

function visibleSlice(src: string, from: number, to: number): string {
  return visibleFragments(src).map(({ text, start }) => {
    const low = Math.max(0, from - start), high = Math.min(text.length, to - start);
    return high > low ? text.slice(low, high) : "";
  }).join("");
}

function visibleToRaw(src: string, at: number): number {
  let left = at;
  for (const { text, start } of visibleFragments(src)) {
    if (left <= text.length) return start + left;
    left -= text.length;
  }
  return src.length;
}

// Close and reopen formatting across an explicit break or edit. At a hidden
// delimiter's either edge, keep the full run on one side rather than exposing half.
function splitFormattedDraft(src: string, from: number, to = from, depth = 0) {
  function part(at: number, left: boolean): string {
    const node = depth < 6 && ghostNodes(src).find((n): n is Extract<GhostNode, { type: "styled" }> =>
      n.type === "styled" && n.start < at && at < n.start + n.pre.length + n.inner.length + n.post.length);
    if (!node) return left ? src.slice(0, at) : src.slice(at);
    const start = node.start;
    const innerFrom = start + node.pre.length;
    const innerTo = innerFrom + node.inner.length;
    const end = innerTo + node.post.length;
    if (node.kind === "escape" || node.kind === "page" || (!node.pre && !node.post)) {
      const edge = at - start <= end - at ? start : end;
      return left ? src.slice(0, edge) : src.slice(edge);
    }
    if (left) {
      if (at <= innerFrom) return src.slice(0, start);
      if (at >= innerTo) return src.slice(0, end);
      const inside = node.kind === "color" ? splitFormattedDraft(node.inner, at - innerFrom, at - innerFrom, depth + 1).head : src.slice(innerFrom, at);
      return src.slice(0, start) + (inside ? node.pre + inside + node.post : "");
    }
    if (at >= innerTo) return src.slice(end);
    if (at <= innerFrom) return src.slice(start);
    const inside = node.kind === "color" ? splitFormattedDraft(node.inner, at - innerFrom, at - innerFrom, depth + 1).tail : src.slice(at, innerTo);
    return (inside ? node.pre + inside + node.post : "") + src.slice(end);
  }
  return { head: part(from, true), tail: part(to, false) };
}

function ghostTask(node: GhostNode, issues?: IssueContext) {
  if (!issues?.draggableChips || node.type !== "styled" || node.kind !== "link") return null;
  const id = /^\]\(issue:([^)\s]+)\)$/.exec(node.post)?.[1];
  return id && issues.lookup[id] ? id : null;
}

function ghostProject(node: GhostNode, issues?: IssueContext) {
  if (node.type !== "styled" || node.kind !== "link" || !issues?.projectLinks) return undefined;
  if (node.post && node.post !== ">" && node.post !== `](${node.inner})`) return undefined;
  return resolveProjectLink(node.inner, issues.projectLinks);
}

function ghostEntity(node: GhostNode, issues?: IssueContext) {
  const links = issues?.entityLinks;
  if (!links || node.type !== "styled" || node.kind !== "link" || typeof location === "undefined") return null;
  if (node.post && node.post !== ">" && node.post !== `](${node.inner})`) return null;
  return resolveEntityHref(node.inner, links, location.origin);
}

function Ghost({ src, codeLang, issues, depth = 0 }: { src: string; codeLang?: string; issues?: IssueContext; depth?: number }) {
  // Code is highlighted the same way in the editor and the finished block; only colours
  // are applied, so the mirror keeps the textarea's metrics and the caret stays put.
  const tokens = useMemo(() => (codeLang === undefined ? null : tokenize(src, codeLang)), [src, codeLang]);
  if (tokens) return <CodeTokens tokens={tokens} />;
  return (
    <>
      {ghostNodes(src).map((node, i) => {
        if (node.type === "text") return <span key={i}>{node.text}</span>;
        const end = node.start + node.pre.length + node.inner.length + node.post.length;
        const project = ghostProject(node, issues);
        if (project && issues?.projectLinks) return (
          <span key={i} data-draft-project={project.id} data-draft-atom-length={end - node.start}>
            <ProjectReferenceChip project={project} workspaceId={issues.projectLinks.workspaceId} draft />
          </span>
        );
        const taskId = ghostTask(node, issues);
        if (taskId) return (
          <span key={i} data-draft-task={taskId} data-draft-task-length={end - node.start} data-draft-atom-length={end - node.start}
            data-draggable-task={taskId} draggable className="cursor-grab active:cursor-grabbing">
            <IssueChip issueId={taskId} fallback={node.inner} ctx={issues} decoration />
          </span>
        );
        if (issues?.entityLinks && ghostEntity(node, issues)) return (
          <span key={i} data-draft-atom-length={end - node.start}>
            <EntityReferenceLink href={node.inner} context={issues.entityLinks} fallback={node.inner} draft />
          </span>
        );
        const content = node.kind === "bold" ? <strong className="font-semibold">{node.inner}</strong>
          : node.kind === "bolditalic" ? <strong className="font-semibold"><em>{node.inner}</em></strong>
          : node.kind === "italic" ? <em>{node.inner}</em>
          : node.kind === "strike" ? <s>{node.inner}</s>
          : node.kind === "underline" ? <u>{node.inner}</u>
          : node.kind === "code" ? <code className="rounded bg-elevated px-1 py-0.5 font-mono text-[0.875em] text-text">{node.inner}</code>
          : node.kind === "color" && depth < 6 ? <span style={{ color: node.color }}><Ghost src={node.inner} issues={issues} depth={depth + 1} /></span>
          : node.kind === "link" || node.kind === "page" ? <span className="text-accent underline decoration-accent/40 underline-offset-2">{node.inner}</span>
          : node.inner;
        return <span key={i}>
          {node.pre && <span data-draft-syntax data-draft-atom-length={node.pre.length} />}
          {content}
          {node.post && <span data-draft-syntax data-draft-atom-length={node.post.length} />}
        </span>;
      })}
    </>
  );
}

/** Character offset inside `root`'s text content that a click landed on. */
function offsetAtPoint(root: HTMLElement, x: number, y: number): number | null {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  const point = doc.caretPositionFromPoint?.(x, y);
  if (point) {
    // The mirror layer is pointer-events-none, so hit-testing lands on the textarea
    // behind it; for form controls the reported offset is already a value index.
    if (point.offsetNode instanceof HTMLTextAreaElement) return point.offset;
    if (point.offsetNode === root) return null;
    return textOffsetIn(root, point.offsetNode, point.offset);
  }
  const range = doc.caretRangeFromPoint?.(x, y);
  if (!range) return null;
  if (range.startContainer instanceof HTMLTextAreaElement) return range.startOffset;
  if (range.startContainer === root) return null;
  return textOffsetIn(root, range.startContainer, range.startOffset);
}

function textOffsetIn(root: HTMLElement, container: Node, offsetInNode: number): number | null {
  let total = 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node === container) return total + offsetInNode;
    total += node.textContent?.length ?? 0;
  }
  return null;
}

type DraftVisualPart = { node: Text | HTMLElement; from: number; to: number };

function draftVisualParts(root: HTMLElement): DraftVisualPart[] {
  let at = 0;
  const parts: DraftVisualPart[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (node) => {
      if (node instanceof HTMLElement && node.hasAttribute("data-draft-atom-length")) return NodeFilter.FILTER_ACCEPT;
      if (node instanceof Text && !node.parentElement?.closest("[data-draft-atom-length]")) return NodeFilter.FILTER_ACCEPT;
      return NodeFilter.FILTER_SKIP;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const count = node instanceof Text ? node.length : Number((node as HTMLElement).dataset.draftAtomLength);
    if (count > 0) { parts.push({ node: node as Text | HTMLElement, from: at, to: at + count }); at += count; }
  }
  return parts;
}

function pointInTaskDraft(root: HTMLElement, x: number, y: number): number | null {
  const point = root.ownerDocument.caretRangeFromPoint?.(x, y);
  if (!point) return null;
  const parts = draftVisualParts(root);
  for (const { node, from, to } of parts) {
    if (node instanceof Text && node === point.startContainer) return from + point.startOffset;
    if (node instanceof HTMLElement && node.contains(point.startContainer)) {
      const box = node.getBoundingClientRect();
      return x < box.left + box.width / 2 ? from : to;
    }
  }
  const target = root.ownerDocument.elementFromPoint(x, y)?.closest("[data-draft-atom-length]");
  const atom = parts.find((part) => part.node === target);
  if (atom && atom.node instanceof HTMLElement) {
    const box = atom.node.getBoundingClientRect();
    return x < box.left + box.width / 2 ? atom.from : atom.to;
  }
  return null;
}

function taskDraftRects(root: HTMLElement, from: number, to: number): DOMRect[] {
  const parts = draftVisualParts(root);
  if (from === to) {
    const visible = parts.filter(({ node }) => !(node instanceof HTMLElement && node.hasAttribute("data-draft-syntax")));
    const part = visible.find((entry) => from >= entry.from && from <= entry.to)
      ?? visible.find((entry) => entry.from > from) ?? visible.at(-1);
    if (!part) return [];
    const { node } = part;
    if (node instanceof HTMLElement) {
      const rect = node.getBoundingClientRect();
      return [new DOMRect(from <= part.from ? rect.left : rect.right, rect.top, 1, rect.height)];
    }
    const range = root.ownerDocument.createRange();
    range.setStart(node, Math.max(0, Math.min(node.length, from - part.from)));
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    return rect.height > 0 ? [rect] : [];
  }
  return parts.flatMap(({ node, from: start, to: end }) => {
    const low = Math.max(start, from);
    const high = Math.min(end, to);
    if (high <= low) return [];
    if (node instanceof HTMLElement) return node.hasAttribute("data-draft-syntax") ? [] : [node.getBoundingClientRect()];
    const range = root.ownerDocument.createRange();
    range.setStart(node, low - start);
    range.setEnd(node, high - start);
    return [...range.getClientRects()];
  });
}

/** The nearest ancestor that actually scrolls the page content. */
function scrollParent(node: HTMLElement | null): HTMLElement | null {
  let el = node?.parentElement ?? null;
  while (el) {
    const { overflowY } = getComputedStyle(el);
    if ((overflowY === "auto" || overflowY === "scroll") && el.scrollHeight > el.clientHeight) {
      return el;
    }
    el = el.parentElement;
  }
  return null;
}

/** Where a collapsed caret at `offset` sits inside the mirror, in viewport coordinates. */
function caretRectIn(root: HTMLElement, offset: number): DOMRect | null {
  // A caret parked on a line break has no glyph, so a Range there reports 0×0 — which
  // would read as the top of the page and scroll the wrong way. Measure a throwaway copy
  // of the mirror instead: same classes, same width, ending in a zero-width character at
  // the caret, whose box is the caret's own line.
  const text = root.textContent ?? "";
  const mirror = root.cloneNode(false) as HTMLElement;
  mirror.style.visibility = "hidden";
  mirror.textContent = text.slice(0, Math.max(0, Math.min(text.length, offset)));
  const marker = document.createElement("span");
  marker.textContent = "\u200b";
  mirror.appendChild(marker);
  root.parentElement?.appendChild(mirror);
  const rect = marker.getBoundingClientRect();
  mirror.remove();
  return rect.height > 0 ? rect : null;
}

const PLACEHOLDER: Record<Exclude<Marker["kind"], "heading">, string> = {
  none: "Type / for commands",
  bullet: "List item",
  ordered: "List item",
  todo: "To-do",
  quote: "Quote",
  code: "Code",
  divider: "Divider",
};

// Same metrics on both layers is the whole trick: anything the textarea gets by
// default (padding, border) has to be given to the mirror as well.
const TEXT_BASE = "m-0 border-0 p-0";
const BLANK_BLOCK_BOX = "my-1.5 min-h-[22px] rounded-md px-2 transition-colors";
const PROSE_BLANK_BLOCK_BOX = "my-2 min-h-[24px] rounded-md px-2 transition-colors";

function textClass(marker: Marker, prose = false): string {
  if (marker.kind === "code") return `${TEXT_BASE} font-mono text-small leading-relaxed`;
  if (marker.kind === "heading")
    return `${TEXT_BASE} font-semibold ${(prose ? PROSE_HEADING_SIZE : HEADING_SIZE)[marker.level - 1]}`;
  return prose ? `${TEXT_BASE} text-prose` : `${TEXT_BASE} text-body leading-relaxed`;
}

// A finished line draws its own vertical margins — a paragraph sits in a `my-1.5` <p>,
// a heading carries `mb-1.5` (its `first:` top margin always applies here, since every
// block is its own wrapper). The editable line has to reserve the same space, empty or
// not: if the open line is a different height from the one it replaced, everything under
// it slides on every click. A finished list row is 24px tall — a 13.5px line next to a
// `min-h-[24px]` glyph column — so a list's editable row keeps that same `min-h`.
function alignMarkdownGrip(row: HTMLElement) {
  const blank = row.querySelector(":scope > [data-markdown-empty-block]");
  if (blank) {
    const box = blank.getBoundingClientRect();
    row.style.setProperty("--markdown-grip-y", `${box.top + box.height / 2 - row.getBoundingClientRect().top}px`);
    return;
  }
  // A code card's controls belong beside its top toolbar, not its first code line.
  const toolbar = row.querySelector(":scope > [data-block-index] > div > [data-code-card-toolbar]");
  if (toolbar) {
    const box = toolbar.getBoundingClientRect();
    row.style.setProperty("--markdown-grip-y", `${box.top + box.height / 2 - row.getBoundingClientRect().top}px`);
    return;
  }
  row.style.removeProperty("--markdown-grip-y");
  const field = row.querySelector<HTMLElement>("[data-md-draft]");
  const mirror = field?.parentElement?.querySelector<HTMLElement>(".md-ghost");
  const line = mirror ?? row.querySelector<HTMLElement>("h1,h2,h3,h4,h5,h6,p,li,blockquote,summary") ?? field;
  if (!line) return;
  // Measure the first rendered character in both modes. A list glyph has its own
  // minimum height and isn't a text baseline; using it makes the grip jump on focus.
  const doc = line.ownerDocument;
  const walker = doc.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  const text = doc.createRange();
  let center: number | undefined;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (node.parentElement?.closest("[data-md-glyph],[data-draft-syntax],button")) continue;
    const offset = node.data.search(/\S/);
    if (offset < 0) continue;
    text.setStart(node, offset);
    text.setEnd(node, offset + 1);
    const first = Array.from(text.getClientRects()).find((r) => r.height > 0);
    if (!first) continue;
    center = first.top + first.height / 2;
    break;
  }
  if (center === undefined) {
    const box = line.getBoundingClientRect();
    const height = Number.parseFloat(getComputedStyle(field ?? line).lineHeight);
    center = box.top + (Number.isFinite(height) ? height : box.height) / 2;
  }
  row.style.setProperty("--markdown-grip-y", `${center - row.getBoundingClientRect().top}px`);
}

function editRhythm(marker: Marker, prose = false): string {
  if (marker.kind === "heading") return prose && marker.level <= 2 ? "mb-2" : "mb-1.5";
  if (marker.kind === "bullet" || marker.kind === "ordered") return prose ? "my-2.5" : "my-1.5 min-h-[24px]";
  if (marker.kind === "todo") return prose ? "my-2.5" : "my-1.5";
  if (marker.kind === "quote" || marker.kind === "code" || marker.kind === "divider") return "";
  return prose ? "my-3" : "my-2";
}

// A reference to a trashed task is dead: the page already reads it as the words it
// replaced, and opening that line must not put the raw `[TEST-21](issue:…)` back on
// screen. Editing the words then replaces the dead reference for good.
function plainTrashedRefs(src: string, deleted?: Record<string, string>): string {
  if (!deleted) return src;
  return src.replace(/\[[^\]\n]*\]\(issue:([^)\s]+)\)/g, (whole, id: string) => deleted[id] ?? whole);
}

const STYLE_SHORTCUTS: Record<string, PassageStyle> = {
  b: "bold",
  i: "italic",
  e: "code",
  x: "strike",
  u: "underline",
};

export function shortcutStyle(event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "key" | "isComposing">): PassageStyle | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.isComposing) return null;
  const style = STYLE_SHORTCUTS[event.key.toLowerCase()];
  if (!style) return null;
  // Strikethrough lives on ⌘⇧X; ⌘X must stay Cut.
  if ((style === "strike") !== event.shiftKey) return null;
  return style;
}

// The slash menu's second step. It lives outside the editor so the picker's buttons
// are plain props: the parent's handlers are the ones that touch the line being typed.
function PagePickerMenu({
  docs,
  emptyHint,
  selected,
  onPick,
  onHover,
}: {
  docs: PageRefEntry[];
  emptyHint: string;
  selected: number;
  onPick: (entry: PageRefEntry) => void;
  onHover: (index: number) => void;
}) {
  const t = useT();
  return (
    <div className="absolute left-2 top-full z-20 mt-1 max-h-[min(60vh,360px)] w-72 max-w-[calc(100%-1rem)] overflow-y-auto rounded-lg border border-border bg-overlay shadow-lg shadow-black/10">
      <div className="border-b border-border-soft px-2.5 py-1.5 text-caption font-medium text-faint">
        {t("Documents")}
      </div>
      {docs.length === 0 ? (
        <div className="px-2.5 py-2 text-small text-faint">{emptyHint}</div>
      ) : (
        docs.map((entry, i) => (
          <button
            key={entry.id}
            type="button"
            // mousedown fires before the textarea's blur, which would close the editor
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(entry);
            }}
            onMouseEnter={() => onHover(i)}
            className={`flex w-full items-center gap-2.5 px-2.5 py-1.5 text-left text-body ${
              selected === i ? "bg-elevated" : ""
            }`}
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border text-lead text-muted">
              {entry.icon || <FileText size={14} />}
            </span>
            <span className="min-w-0 truncate">{entry.title}</span>
          </button>
        ))
      )}
    </div>
  );
}

export type OverviewBlockTurn = BlockTurn | "heading-4" | "toggle";

export type MarkdownEditorHandle = {
  formatSelection: (style: PassageStyle) => void;
  // Inline style over a whole-block selection: the toolbar's Bold/Italic buttons on a
  // drag that never became a text selection.
  formatRange: (style: PassageStyle) => void;
  // Style applied to passages picked in the rendered document. Each span carries its
  // block index and visible offsets inside that block, so no text search is involved.
  formatParts: (parts: BlockSpan[], style: PassageStyle) => boolean;
  paragraphSpacingKeys: (indices?: number[]) => string[];
  // Commit the open line and hand back the resulting document plus the visible passage
  // under the caret, so the page can create a task or a comment from uncommitted text.
  takeDraftSelection: () => { source: string; anchor: PassageAnchor } | null;
  // Whole blocks picked by a drag across lines, projected to the visible text an AI
  // rewrite can be anchored to.
  takeBlockSelection: () => { source: string; anchor: PassageAnchor } | null;
  // Commit the open line and hand back the document. The page needs this before it
  // unmounts the editor on an outside click: without it, the line still being typed
  // never reaches onChange and is lost.
  flush: () => string;
  deleteWholeBlock: (index: number) => boolean;
  replaceRenderedBlock: (index: number, projection: string, anchor: PassageAnchor, replacement: string) => boolean;
  selectAllBlocks: () => void;
  turnSelectionBlocks: (turn: OverviewBlockTurn, indexes: number[]) => boolean;
};

export type DraftSelection = { text: string; x: number; y: number };
export type BlockSelection = { x: number; y: number };

// Selecting inside the open textarea is invisible to `window.getSelection()`: the browser
// keeps a collapsed document selection for form fields. The editor therefore reports the
// textarea's own range upwards so the page can show the same floating toolbar.
export const MarkdownEditor = forwardRef<
  MarkdownEditorHandle,
  {
    value: string;
    onChange: (next: string) => void;
    placeholder?: string;
    autoFocusEmpty?: boolean;
    emptyBlockLabel?: string;
    titleFirst?: boolean;
    onBlockMove?: () => void;
    inputLabel?: string;
    reserveTrailingSpace?: boolean;
    overviewSpacing?: OverviewSpacing;
    allowStandaloneBulletIndent?: boolean;
    /** Align task descriptions with their read-mode text, including a newly typed slash. */
    alignWithReader?: boolean;
    /** Reading prose scale (15px text-prose / 12px paragraph rhythm, Linear benchmark). */
    prose?: boolean;
    issues?: IssueContext;
    // Docs the page may insert: `[[title|id]]` renders a link, `![[title|id]]` embeds.
    pages?: PageContext;
    onTextSelection?: (selection: DraftSelection | null) => void;
    // A drag across blocks selects the blocks themselves, not a text range, so the page
    // needs its own signal to float the formatting toolbar over them.
    onBlockSelection?: (selection: BlockSelection | null) => void;
    // Document-level history lives in the page. The editor only asks for it when the
    // open line has nothing of its own left to undo.
    onUndo?: () => boolean;
    onRedo?: () => boolean;
  }
>(function MarkdownEditor(
  { value, onChange, placeholder, autoFocusEmpty = false, emptyBlockLabel, titleFirst = false, onBlockMove, inputLabel, reserveTrailingSpace = true, alignWithReader = false, prose = false, issues, pages, onTextSelection, onBlockSelection, onUndo, onRedo, overviewSpacing, allowStandaloneBulletIndent = false },
  ref
) {
  const t = useT();
  const startsInEmptyBlock = autoFocusEmpty && !value.trim();
  const [blocks, setBlocks] = useState<string[]>(() => editBlocks(value));
  const [editing, setEditing] = useState<number | null>(startsInEmptyBlock ? 0 : null);
  const [marker, setMarker] = useState<Marker>({ kind: "none", depth: 0 });
  const [draft, setDraft] = useState("");
  const [openedSize, setOpenedSize] = useState<{
    index: number; height: number; width: number; text: string; marker: Marker;
  } | null>(null);
  const [caret, setCaret] = useState(0);
  const [menu, setMenu] = useState<{
    query: string;
    selected: number;
    stage: "blocks" | "pages";
    // Where the doc picker's filter text starts on the line, so Escape can take it back.
    filterFrom?: number;
  } | null>(null);
  // Index of the block whose grip is being dragged, plus the gap it would land in.
  type TaskDrop = { boundary: number; y: number } | { block: number; offset: number; x: number; y: number; height: number };
  const taskDrag = useRef<{ block: number; issueId: string; occurrence: number; raw: string } | null>(null);
  const [taskDrop, setTaskDrop] = useState<TaskDrop | null>(null);
  const blockDropLeft = useRef(0);
  const blockDrag = useRef<{ from: number; source: string } | null>(null);
  const [blockDragging, setBlockDragging] = useState(false);
  const [actions, setActions] = useState<{ index: number; mode: BlockActionsMode; anchor: HTMLElement } | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [collapsedCode, setCollapsedCode] = useState<Set<number>>(new Set());
  function toggleCode(index: number) {
    setCollapsedCode((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index); else next.add(index);
      return next;
    });
  }
  // Block range picked by dragging across the document, or by a second ⌘A. While it is
  // set nothing is being edited, so the keystrokes below act on whole blocks.
  const [range, setRange] = useState<{ from: number; to: number } | null>(null);
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const draftTaskPaint = useRef<HTMLDivElement | null>(null);
  const draftPointerStart = useRef<number | null>(null);
  const mappedDraft = useMemo(() => marker.kind !== "code" && ghostNodes(draft).some((node) =>
    node.type === "styled" && (!!node.pre || !!node.post || !!ghostTask(node, issues) || !!ghostProject(node, issues) || !!ghostEntity(node, issues))),
    [draft, marker.kind, issues]);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  // The line-number column drawn beside the open code block.
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  // Opening a tall block (a code card) swaps it for a one-row textarea for a single
  // frame. The page content briefly shrinks, the scroll container clamps its offset and
  // never gets it back — remember where it was so the layout effect below can undo that.
  const openScroll = useRef<{ el: HTMLElement; top: number } | null>(null);
  // Same preference the finished blocks read, so numbers do not vanish on click.
  const showLineNumbers = useLineNumbers();
  const caretRef = useRef<number | null>(startsInEmptyBlock ? 0 : null);
  // Line indentation has to keep a multi-line selection selected, so it queues the
  // replacement range the same way a keystroke queues a caret position.
  const selectRef = useRef<{ start: number; end: number } | null>(null);
  const clickPoint = useRef<{ x: number; y: number } | null>(null);
  const openedByPointer = useRef(false);
  const drag = useRef<{ from: number; to: number; selecting: boolean } | null>(null);
  const [rangeDragging, setRangeDragging] = useState(false);
  const suppressClick = useRef(false);
  // A drag that turns into a block selection unmounts the textarea on purpose. The blur
  // it fires on the way out must not run the normal "save this line" path again.
  const skipBlur = useRef(false);
  const emitted = useRef(value);
  // What the open line showed the moment it was opened. A dead reference is spelled out
  // as plain text there, so "nothing typed" is a comparison against this, not the source.
  const untouched = useRef<string | null>(startsInEmptyBlock ? "" : null);
  // Once locally committed, `emitted` matches the value coming back from the page, so
  // this only re-seeds on a genuinely external change (undo/redo, task replacement).
  // Toolbar formatting inside the open line rewrites the textarea value programmatically,
  // which the browser's native undo stack does not record. These snapshots make ⌘Z step
  // back through those rewrites before falling through to the document history.
  const draftPast = useRef<{ value: string; start: number; end: number }[]>([]);
  const draftFuture = useRef<{ value: string; start: number; end: number }[]>([]);

  useEffect(() => {
    if (value === emitted.current) return;
    emitted.current = value;
    setBlocks(editBlocks(value));
    setEditing(null);
    setRange(null);
    setMenu(null);
    draftPast.current = [];
    draftFuture.current = [];
  }, [value]);

  // A block range has no text selection behind it, so the page cannot see where to float
  // its toolbar. Report the top-left corner of the first selected block instead.
  useEffect(() => {
    if (!onBlockSelection) return;
    if (!range || rangeDragging) {
      onBlockSelection(null);
      return;
    }
    const el = wrapRef.current?.querySelector(`[data-block-index="${range.from}"]`);
    const rect = el?.getBoundingClientRect();
    if (!rect) return;
    onBlockSelection({
      x: Math.min(Math.max(12, rect.left), window.innerWidth - 120),
      y: Math.max(8, rect.top - 34),
    });
  }, [range, rangeDragging, onBlockSelection]);

  function paintTaskDraft() {
    const area = areaRef.current;
    const root = ghostRef.current?.querySelector<HTMLElement>("[data-draft-ghost-content]");
    const paint = draftTaskPaint.current;
    if (!root || !paint || !area) return;
    paint.replaceChildren();
    if (document.activeElement !== area) return;
    const box = paint.getBoundingClientRect();
    const from = area.selectionStart;
    const to = area.selectionEnd;
    for (const rect of taskDraftRects(root, from, to)) {
      const mark = paint.ownerDocument.createElement("span");
      mark.className = from === to ? "absolute bg-text" : "absolute rounded-sm md-painted-selection";
      mark.style.cssText = `left:${rect.left - box.left}px;top:${rect.top - box.top}px;width:${Math.max(1, rect.width)}px;height:${rect.height}px`;
      paint.appendChild(mark);
    }
  }

  function selectInTaskDraft(from: number, to = from) {
    const area = areaRef.current;
    if (!area) return;
    area.focus({ preventScroll: true });
    area.setSelectionRange(Math.min(from, to), Math.max(from, to), to < from ? "backward" : "forward");
    setCaret(to);
    paintTaskDraft();
  }

  useLayoutEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    const visual = mappedDraft && ghostRef.current?.querySelector<HTMLElement>("[data-draft-ghost-content]");
    if (visual) {
      const fit = () => { area.style.height = `${visual.getBoundingClientRect().height}px`; paintTaskDraft(); };
      fit();
      const observer = new ResizeObserver(fit);
      observer.observe(visual);
      return () => observer.disconnect();
    }
    area.style.height = "0px";
    // scrollHeight is integer-rounded; fractional line heights would shift every block below.
    const lineHeight = Number.parseFloat(getComputedStyle(area).lineHeight);
    const rows = lineHeight > 0 ? Math.max(1, Math.round(area.scrollHeight / lineHeight)) : 1;
    area.style.height = `${lineHeight > 0 ? rows * lineHeight : area.scrollHeight}px`;
  }, [draft, editing, marker, mappedDraft, overviewSpacing]);

  useLayoutEffect(() => {
    if (!openedSize || editing !== openedSize.index) return;
    const block = areaRef.current?.closest<HTMLElement>("[data-block-index]");
    if (!block) return;
    const observer = new ResizeObserver(() => {
      if (Math.abs(block.getBoundingClientRect().width - openedSize.width) > 1) setOpenedSize(null);
    });
    observer.observe(block);
    return () => observer.disconnect();
  }, [editing, openedSize]);

  // The one-row first frame above clamps the page's scroll offset; put it back before
  // the click point is mapped onto the mirror layer, or the caret lands on line 1.
  useLayoutEffect(() => {
    const saved = openScroll.current;
    if (!saved) return;
    openScroll.current = null;
    if (saved.el.scrollTop !== saved.top) saved.el.scrollTop = saved.top;
  }, [editing, draft, marker]);

  // The open code block keeps the gutter the finished block has. The mirror layer
  // already lays the text out, so a line's first character says where its number goes;
  // a blank line takes the row after the previous one, and a long line that wraps keeps
  // one number on its first row — the same rule the finished block follows.
  useLayoutEffect(() => {
    if (editing === null || marker.kind !== "code" || !showLineNumbers) return;
    const ghost = ghostRef.current;
    const gutter = gutterRef.current;
    if (!ghost || !gutter) return;

    const place = () => {
      const numbers = Array.from(gutter.querySelectorAll<HTMLElement>("[data-code-line]"));
      if (numbers.length === 0) return;
      const nodes: { node: Text; start: number }[] = [];
      const walker = document.createTreeWalker(ghost, NodeFilter.SHOW_TEXT);
      let total = 0;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const length = node.textContent?.length ?? 0;
        if (length > 0) nodes.push({ node: node as Text, start: total });
        total += length;
      }
      if (nodes.length === 0) return;

      const lineHeight = Number.parseFloat(getComputedStyle(ghost).lineHeight) || 20;
      const ghostTop = ghost.getBoundingClientRect().top;
      // A glyph's rect starts below its line box by the font's ascent offset. The finished
      // block draws numbers on the line box, so drop that offset here too — otherwise every
      // number hops down a couple of pixels the moment the block opens for editing.
      const numberBox = numbers[0].getBoundingClientRect();
      const glyphProbe = document.createRange();
      glyphProbe.selectNodeContents(numbers[0]);
      const glyphOffset = glyphProbe.getBoundingClientRect().top - numberBox.top;
      const range = document.createRange();
      const locate = (offset: number, from: number) => {
        let index = Math.min(from, nodes.length - 1);
        while (index + 1 < nodes.length && nodes[index + 1].start <= offset) index += 1;
        return index;
      };

      const lines = draft.split("\n");
      const starts: number[] = [];
      let running = 0;
      for (const line of lines) {
        starts.push(running);
        running += line.length + 1;
      }

      let cursor = 0;
      let previousTop = 0;
      let previousRows = 1;
      for (let i = 0; i < numbers.length; i += 1) {
        const line = lines[i] ?? "";
        if (line.length === 0) {
          const top = i === 0 ? 0 : previousTop + previousRows * lineHeight;
          numbers[i].style.top = `${top}px`;
          previousTop = top;
          previousRows = 1;
          continue;
        }
        const start = starts[i] ?? 0;
        cursor = locate(start, cursor);
        const startNode = nodes[cursor].node;
        const startLocal = Math.min(start - nodes[cursor].start, startNode.length - 1);
        const endOffset = start + line.length - 1;
        const endCursor = locate(endOffset, cursor);
        const endNode = nodes[endCursor].node;
        const endLocal = Math.min(endOffset - nodes[endCursor].start + 1, endNode.length);

        range.setStart(startNode, startLocal);
        range.setEnd(startNode, Math.min(startLocal + 1, startNode.length));
        const first = range.getBoundingClientRect();
        range.setEnd(endNode, endLocal);
        // Inline styling splits a line across spans; the distinct row tops are what
        // tells the next blank line how far down to start.
        const rows = Math.max(
          1,
          new Set(
            Array.from(range.getClientRects()).map((rect) => Math.round(rect.top - ghostTop))
          ).size
        );
        const top = first.top - ghostTop - glyphOffset;
        numbers[i].style.top = `${top}px`;
        previousTop = top;
        previousRows = rows;
        cursor = endCursor;
      }
    };

    place();
    // Wrapping changes with the column's width, so the numbers have to follow a resize.
    const observer = new ResizeObserver(place);
    observer.observe(ghost);
    return () => observer.disconnect();
  }, [draft, editing, marker, showLineNumbers]);

  useLayoutEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    if (selectRef.current) {
      const { start, end } = selectRef.current;
      selectRef.current = null;
      area.focus({ preventScroll: true });
      area.setSelectionRange(start, end);
      setCaret(start);
      return;
    }
    if (caretRef.current == null) return;
    area.focus({ preventScroll: true });
    area.setSelectionRange(caretRef.current, caretRef.current);
    setCaret(caretRef.current);
    caretRef.current = null;
  }, [editing, draft, marker]);

  // The first click on a finished block only swaps it for the textarea, so the spot the
  // user aimed at is recovered from the mirror layer, which has identical geometry.
  useLayoutEffect(() => {
    const point = clickPoint.current;
    const area = areaRef.current;
    const ghost = ghostRef.current;
    if (!point || !area || !ghost) return;
    clickPoint.current = null;
    const rect = area.getBoundingClientRect();
    // Clicks outside the mirrored text (bullet glyphs, trailing space) still land on
    // the line: left of the text is column 0, anything else is the end of the line.
    const offset =
      (mappedDraft ? pointInTaskDraft(ghost, point.x, point.y) : offsetAtPoint(ghost, point.x, point.y)) ??
      (point.x <= rect.left ? 0 : draft.length);
    const clamped = Math.max(0, Math.min(draft.length, offset));
    area.focus({ preventScroll: true });
    area.setSelectionRange(clamped, clamped);
    setCaret(clamped);
    if (mappedDraft) paintTaskDraft();
  }, [editing, draft, mappedDraft]);

  // A line typed past the fold has nowhere to go on its own: the open textarea is
  // already as tall as its text, so the browser has no scrollbar of its own to move and
  // the page stays put. Walk the page's scroll container by hand whenever the caret
  // leaves the visible band, keeping a line of air under it.
  function revealCaret() {
    const area = areaRef.current;
    const ghost = ghostRef.current;
    if (!area || !ghost || document.activeElement !== area) return;
    const scroller = scrollParent(wrapRef.current);
    if (!scroller) return;
    const view = scroller.getBoundingClientRect();
    const box = (mappedDraft ? taskDraftRects(ghost, area.selectionStart, area.selectionStart)[0]
      : caretRectIn(ghost, area.selectionStart ?? 0)) ?? ghost.getBoundingClientRect();
    const margin = 1;
    if (box.bottom > view.bottom - margin) {
      scroller.scrollTop += box.bottom - (view.bottom - margin);
    } else if (box.top < view.top + margin) {
      scroller.scrollTop -= view.top + margin - box.top;
    }
  }

  // Every way the caret moves — typing, Enter growing the block, arrows between lines,
  // a click — ends here. Follow it, or a line typed past the fold keeps running out of
  // sight while the page sits still.
  useLayoutEffect(() => {
    if (openedByPointer.current && draft === untouched.current) return;
    revealCaret();
    // A wrapped line settles a frame after its height is written; look again once it has.
    const frame = requestAnimationFrame(revealCaret);
    return () => cancelAnimationFrame(frame);
  }, [editing, draft, marker, caret]);

  // A drag can end outside the document, so the mouse is tracked on the window.
  useEffect(() => {
    const stop = () => {
      const selecting = drag.current?.selecting;
      drag.current = null;
      if (selecting) setRangeDragging(false);
    };
    window.addEventListener("mouseup", stop);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("mouseup", stop);
      window.removeEventListener("blur", stop);
    };
  }, []);

  // Empty documents still show one line to work on.
  const doc = useMemo(() => (blocks.length > 0 ? blocks : [""]), [blocks]);
  const hasFixedTitle = useMemo(() => {
    if (!titleFirst) return false;
    const lead = parseBlock(doc[0]);
    return !doc[0].trim() || (lead.kind === "heading" && lead.level === 1) ||
      (lead.kind === "paragraph" && lead.lines.length === 1);
  }, [doc, titleFirst]);
  // A numbered item is drawn on its own here, so it takes its number from its place in
  // the run: the `n` stored in the source goes stale as soon as an item above is added
  // or removed, while the finished list always counts from 1.
  const orderedRun = useMemo(() => {
    const runs: number[] = [];
    let count = 0;
    for (const block of doc) {
      const kind = block.includes("\n") ? null : splitMarker(block).marker.kind;
      count = kind === "ordered" ? count + 1 : 0;
      runs.push(count);
    }
    return runs;
  }, [doc]);

  // A selection inside the textarea never reaches `window.getSelection()`, so the page
  // gets the range (and a spot for the toolbar) from the field itself.
  function reportDraftSelection(area: HTMLTextAreaElement, point?: { x: number; y: number }) {
    if (!onTextSelection) return;
    const start = area.selectionStart ?? 0;
    const end = area.selectionEnd ?? 0;
    const text = end > start ? draft.slice(start, end) : "";
    if (!text.trim()) {
      onTextSelection(null);
      return;
    }
    const rect = area.getBoundingClientRect();
    const projected = mappedDraft && ghostRef.current ? taskDraftRects(ghostRef.current, start, end)[0] : null;
    const anchor = projected ? { x: projected.left, y: projected.top } : point ?? { x: rect.left + 12, y: rect.top };
    onTextSelection({
      text: text.slice(0, 1_000),
      x: Math.min(Math.max(12, anchor.x), window.innerWidth - 120),
      y: Math.max(8, anchor.y - 39),
    });
  }

  function commit(next: string[]) {
    emitted.current = joinBlocks(next);
    setBlocks(next);
    onChange(emitted.current);
  }

  function closeBlockActions() { setActions(null); }

  function applyBlockAction(index: number, action: BlockTurn | "duplicate" | "delete", mode: BlockActionsMode) {
    if (hasFixedTitle && index === 0) return;
    const next = doc.slice();
    if (editing !== null && draft !== untouched.current) {
      next[editing] = isBlank(marker, draft) ? "" : joinMarker(marker, draft);
    }
    const raw = next[index] ?? "";
    const starting = splitMarker(raw);
    let focus: { index: number; marker: Marker; text: string } | null = null;
    if (action === "duplicate") next.splice(index + 1, 0, raw);
    else if (action === "delete") next.splice(index, 1);
    else {
      const target = markdownTurn(action, mode === "insert" ? 0 : starting.marker.depth);
      if (mode === "insert") {
        next.splice(index + 1, 0, joinMarker(target, ""));
        focus = { index: index + 1, marker: target, text: "" };
      } else {
        next[index] = joinMarker(target, starting.body);
        focus = { index, marker: target, text: starting.body };
      }
    }
    commit(next);
    setCollapsedCode(new Set());
    setRange(null);
    setMenu(null);
    if (focus) {
      untouched.current = focus.text;
      caretRef.current = focus.text.length;
      setMarker(focus.marker);
      setDraft(focus.text);
      setEditing(focus.index);
    } else setEditing(null);
    // Existing callers persist structural changes the same way as a drag.
    onBlockMove?.();
  }

  function finishTaskDrag() {
    taskDrag.current = null;
    setTaskDrop(null);
  }

  function beginTaskDrag(event: React.DragEvent<HTMLDivElement>) {
    const chip = (event.target as Element).closest<HTMLElement>("[data-draggable-task]");
    const row = chip?.closest<HTMLElement>("[data-markdown-block-shell]");
    const line = chip?.closest<HTMLElement>("[data-block-index]");
    if (!chip || !line || row?.parentElement !== event.currentTarget) return;
    const block = Number(line.dataset.blockIndex);
    const issueId = chip.dataset.draggableTask;
    if (!issueId || doc[block] === undefined) return;
    const chips = [...line.querySelectorAll<HTMLElement>("[data-draggable-task]")]
      .filter((node) => node.dataset.draggableTask === issueId);
    taskDrag.current = { block, issueId, occurrence: chips.indexOf(chip), raw: doc[block] };
    drag.current = null;
    setRange(null);
    setMenu(null);
    window.getSelection()?.removeAllRanges();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-tacos-inline-task", issueId);
  }

  function locateTaskDrop(event: React.DragEvent<HTMLDivElement>): TaskDrop | null {
    const wrap = event.currentTarget;
    const box = wrap.getBoundingClientRect();
    const x = event.clientX;
    const y = event.clientY;
    const rows = Array.from(wrap.querySelectorAll<HTMLElement>(":scope > [data-markdown-block-shell]"));
    const edge = (boundary: number, top: number): TaskDrop => ({ boundary, y: top - box.top });
    let row: HTMLElement | null = null;
    for (let i = 0; i < rows.length; i++) {
      const rect = rows[i].getBoundingClientRect();
      if (y < rect.top + 4) return edge(i, rect.top);
      if (y <= rect.bottom) {
        if (y >= rect.bottom - 4) return edge(i + 1, rect.bottom);
        row = rows[i];
        break;
      }
    }
    if (!row) return edge(doc.length, rows.at(-1)?.getBoundingClientRect().bottom ?? box.top);
    const line = row.querySelector<HTMLElement>(":scope > [data-block-index]");
    if (!line || line.querySelector("textarea")) return null;
    const block = Number(line.dataset.blockIndex);
    const raw = doc[block] ?? "";
    const rect = line.getBoundingClientRect();
    if (!raw.trim()) return { block, offset: 0, x: rect.left + 8 - box.left, y: rect.top - box.top, height: rect.height };
    if (!["heading", "paragraph", "quote", "list", "todo"].includes(parseBlock(raw).kind)) {
      const bottom = y >= rect.top + rect.height / 2;
      return edge(block + Number(bottom), bottom ? rect.bottom : rect.top);
    }
    const caret = document.caretRangeFromPoint?.(x, y);
    if (!caret || !line.contains(caret.startContainer)) return null;
    const map = normalizeWithMap(line);
    const visible = map.text.trimEnd();
    // Only use a DOM projection that matches the actual Markdown (no embedded text).
    if (visible !== visiblePassage(raw).trimEnd()) return null;
    let offset = indexAt(map.chars, map.glyphs, caret.startContainer, caret.startOffset);
    let at = caret.getBoundingClientRect();
    const chip = caret.startContainer.parentElement?.closest("[data-draggable-task]");
    if (chip && line.contains(chip)) {
      const r = chip.getBoundingClientRect();
      const after = x >= r.left + r.width / 2;
      const chars = map.chars.map((char, index) => chip.contains(char.node) ? index : -1).filter((index) => index >= 0);
      if (chars.length > 0) {
        offset = after ? chars[chars.length - 1] + 1 : chars[0];
        at = new DOMRect(after ? r.right : r.left, r.top, 0, r.height);
      }
    }
    if (offset === null || at.height === 0) return null;
    return { block, offset: Math.min(offset, visible.length), x: at.left - box.left, y: at.top - box.top, height: at.height };
  }

  function dropTask(event: React.DragEvent<HTMLDivElement>) {
    const from = taskDrag.current;
    if (!from) return;
    event.preventDefault();
    const to = locateTaskDrop(event);
    finishTaskDrag();
    if (!to || doc[from.block] !== from.raw) return;
    const blocks = doc.slice();
    if (editing !== null && draft !== untouched.current) blocks[editing] = joinMarker(marker, draft);
    const moved = moveInlineTask(blocks, from, to);
    if (!moved) return;
    setEditing(null);
    setRange(null);
    onTextSelection?.(null);
    setCollapsedCode((current) => {
      const next = new Set<number>();
      for (let index of current) {
        if (moved.removedAt !== undefined && index > moved.removedAt) index -= 1;
        if (moved.insertedAt !== undefined && index >= moved.insertedAt) index += 1;
        next.add(index);
      }
      return next;
    });
    commit(moved.blocks);
    onBlockMove?.();
  }

  function finishBlockDrag() {
    blockDrag.current = null;
    setBlockDragging(false);
    setDropAt(null);
  }

  function blockDropBoundary(y: number) {
    const rows = wrapRef.current?.querySelectorAll<HTMLElement>(":scope > [data-markdown-block-shell]");
    if (!rows?.length) return null;
    return Math.max(hasFixedTitle ? 1 : 0, blockBoundaryAtY(y, rows.length, i => rows[i].getBoundingClientRect()));
  }

  function moveBlock(from: number, boundary: number) {
    const to = boundary - Number(from < boundary);
    if (hasFixedTitle && (from === 0 || to === 0)) return;
    if (from === to || from < 0 || from >= doc.length || to < 0 || to >= doc.length) return;
    const order = doc.map((_, index) => index);
    order.splice(from, 1);
    order.splice(to, 0, from);
    const next = doc.slice();
    if (editing !== null && draft !== untouched.current) {
      next[editing] = isBlank(marker, draft) ? "" : joinMarker(marker, draft);
    }
    setEditing(null);
    setRange(null);
    setMenu(null);
    onTextSelection?.(null);
    setCollapsedCode((current) => new Set(order.flatMap((old, index) => current.has(old) ? [index] : [])));
    commit(order.map((index) => next[index]));
    onBlockMove?.();
  }

  function rememberScroll() {
    const el = scrollParent(wrapRef.current);
    openScroll.current = el ? { el, top: el.scrollTop } : null;
  }

  function openBlock(index: number, text: string) {
    rememberScroll();
    const parsed = splitMarker(text);
    if (titleFirst && index === 0 && !text.trim()) parsed.marker = { kind: "heading", depth: 0, level: 1 };
    // Code is shown exactly as written, even if it happens to look like a reference.
    const shown =
      parsed.marker.kind === "code" ? parsed.body : plainTrashedRefs(parsed.body, issues?.deleted);
    untouched.current = shown;
    draftPast.current = [];
    draftFuture.current = [];
    setEditing(index);
    setMarker(parsed.marker);
    setDraft(shown);
    return { marker: parsed.marker, shown };
  }

  function startEdit(index: number, text: string, block?: HTMLElement) {
    // Preserve the closed block's footprint until actual input changes it.
    const size = block?.getBoundingClientRect();
    // Pointer focus on an empty row is deferred until its textarea is mounted.
    // Save the previous draft explicitly rather than relying on the native blur.
    if (editing !== null && editing !== index) commitBlock(editing);
    const { marker: opened, shown } = openBlock(index, text);
    openedByPointer.current = Boolean(block && (clickPoint.current || !text.trim()));
    setOpenedSize(size ? { index, height: size.height, width: size.width, text: shown, marker: opened } : null);
    setMenu(null);
    caretRef.current = opened.kind === "code" && shown === "" ? 0 : shown.length;
  }

  // A drag that ends on the same block still fires a click. Swapping the block for a
  // textarea would wipe the selection and the formatting toolbar that hangs off it.
  function holdingSelection() {
    const sel = window.getSelection();
    return !!sel && !sel.isCollapsed;
  }

  // Leaving a line without touching it leaves the document alone. Rebuilding it would
  // re-serialize every separator, silently dropping the blank lines the author put
  // between paragraphs or list runs — just clicking around must never re-flow the page.
  function commitBlock(index: number) {
    // The line can be open with a dead reference already spelled out as text. If the
    // words on screen were not touched, the stored reference stays — restoring the task
    // from the Trash brings its chip back.
    if (draft === untouched.current) return;
    const raw = isBlank(marker, draft) ? "" : joinMarker(marker, draft);
    if ((doc[index] ?? "") === raw) return;
    const next = doc.slice();
    // A line emptied and then left behind stays as a blank line; only Backspace at the
    // start of a line removes one, so clicking away never eats what the author typed.
    next[index] = raw;
    commit(next);
  }

  // A marker is the block's type, and it lives outside `draft`: adopting one ("# ", "```",
  // "- ") leaves the words untouched even though the block has changed. Store it right
  // away, or an empty code block or list row has nothing to save when the line closes —
  // clicking another line then quietly turned it back into a plain blank line.
  function commitMarker(nextMarker: Marker, body: string) {
    if (editing === null) return;
    const list = doc.slice();
    list[editing] = joinMarker(nextMarker, body);
    commit(list);
    untouched.current = body;
  }

  function closeEdit(index: number) {
    rememberScroll();
    commitBlock(index);
    setEditing(null);
    setMenu(null);
  }

  // Enter after a styled line keeps the style and starts a fresh block, which is how
  // a list grows one item at a time in Notion. Headings and quotes go back to text.
  function continueBlock(index: number, selectionStart = draft.length, selectionEnd = selectionStart) {
    const carried: Marker =
      marker.kind === "bullet"
        ? { kind: "bullet", depth: marker.depth }
        : marker.kind === "ordered"
          ? { kind: "ordered", depth: marker.depth, n: marker.n + 1 }
          : marker.kind === "todo"
            ? { kind: "todo", depth: marker.depth, checked: false }
            : { kind: "none", depth: marker.kind === "heading" || marker.kind === "quote" ? marker.depth : 0 };
    const { head, tail } = splitFormattedDraft(draft, selectionStart, selectionEnd);
    const next = doc.slice();
    next[index] = joinMarker(marker, head);
    next.splice(index + 1, 0, joinMarker(carried, tail));
    shiftCollapsedBlocks(index + 1, 0, 1);
    commit(next);
    setEditing(index + 1);
    setMarker(carried);
    setDraft(tail);
    untouched.current = tail;
    caretRef.current = visibleToRaw(tail, 0);
  }

  function splitBlock(index: number) {
    const next = doc.slice();
    next[index] = joinMarker(marker, draft);
    next.splice(index + 1, 0, joinMarker({ kind: "none", depth: marker.depth }, ""));
    commit(next);
    setEditing(index + 1);
    setMarker({ kind: "none", depth: marker.depth });
    setDraft("");
    untouched.current = "";
    caretRef.current = 0;
  }

  function moveCaretToBlock(index: number, atEnd: boolean) {
    // Stepping to another line writes the one being left first. Leaving the draft in the
    // textarea drops it instead: the block falls back to its stored text, so words deleted
    // in the open line come back and words typed there disappear.
    let list = doc;
    const target = index;
    if (editing !== null && draft !== untouched.current) {
      const raw = isBlank(marker, draft) ? "" : joinMarker(marker, draft);
      if ((list[editing] ?? "") !== raw) {
        list = list.slice();
        list[editing] = raw;
        commit(list);
      }
    }
    const raw = list[target];
    if (raw === undefined) return;
    const box = wrapRef.current?.querySelector<HTMLElement>(`[data-block-index="${target}"]`)?.getBoundingClientRect();
    const { shown, marker: opened } = openBlock(target, raw);
    setOpenedSize(box ? { index: target, height: box.height, width: box.width, text: shown, marker: opened } : null);
    caretRef.current = atEnd ? shown.length : 0;
  }

  function onEnter(area: HTMLTextAreaElement) {
    // Enter finishes a shortcut that has no space to trigger it: "```" opens a code
    // block and a lone dash becomes a bullet, the way Notion commits those markers.
    if (marker.kind === "none") {
      const fence = FENCE_ONLY.exec(draft);
      if (fence) {
        const opened: Marker = { kind: "code", depth: 0, lang: fence[1] };
        setMarker(opened);
        setDraft("");
        commitMarker(opened, "");
        caretRef.current = 0;
        return;
      }
      if (/^\s*[-*+]\s*$/.test(draft)) {
        const bullet: Marker = { kind: "bullet", depth: depthOfIndent(/^\s*/.exec(draft)![0]) };
        setMarker(bullet);
        setDraft("");
        commitMarker(bullet, "");
        caretRef.current = 0;
        return;
      }
    }
    // Inside a code block Enter is part of the code, not a new document block.
    if (marker.kind === "code") {
      const pos = area.selectionStart ?? draft.length;
      setDraft(`${draft.slice(0, pos)}\n${draft.slice(area.selectionEnd ?? pos)}`);
      caretRef.current = pos + 1;
      return;
    }
    const pos = area.selectionStart ?? draft.length;
    const lineStart = draft.lastIndexOf("\n", pos - 1) + 1;
    const lineEnd = draft.indexOf("\n", pos);
    const lineStop = lineEnd === -1 ? draft.length : lineEnd;
    const line = draft.slice(lineStart, lineStop);

    // An empty item steps out one level first, and only ends the list at the margin.
    if (line.trim() === "" && marker.kind !== "none") {
      if (marker.depth > 0) {
        const outdented = { ...marker, depth: marker.depth - 1 };
        setMarker(outdented);
        const next = doc.slice();
        next[editing!] = joinMarker(outdented, "");
        commit(next);
        setDraft("");
        caretRef.current = 0;
        return;
      }
      const next = doc.slice();
      next.splice(editing!, 1, "");
      commit(next);
      setMarker({ kind: "none", depth: 0 });
      setDraft("");
      caretRef.current = 0;
      return;
    }
    if (marker.kind === "divider") {
      splitBlock(editing!);
      return;
    }
    if (marker.kind === "bullet" || marker.kind === "ordered" || marker.kind === "todo") {
      continueBlock(editing!, pos, area.selectionEnd ?? pos);
      return;
    }
    if (pos < draft.length) {
      // Splitting mid-text keeps the tail in the same block.
      const parts = splitFormattedDraft(draft, pos, area.selectionEnd ?? pos);
      const head = parts.head;
      const tail = parts.tail.trimStart();
      const next = doc.slice();
      next[editing!] = joinMarker(marker, head);
      next.splice(editing! + 1, 0, joinMarker({ kind: "none", depth: marker.depth }, tail));
      shiftCollapsedBlocks(editing! + 1, 0, 1);
      commit(next);
      setEditing(editing! + 1);
      setMarker({ kind: "none", depth: marker.depth });
      setDraft(tail);
      untouched.current = tail;
      caretRef.current = visibleToRaw(tail, 0);
      return;
    }
    if (marker.kind === "heading" || marker.kind === "quote") {
      continueBlock(editing!);
      return;
    }
    splitBlock(editing!);
  }

  function inlineCodeOpen(text: string, at: number): boolean {
    let ticks = 0;
    for (let i = 0; i < at; i += 1) if (text[i] === "`" && text[i - 1] !== "\\") ticks += 1;
    return ticks % 2 === 1;
  }

  function updateMenu(area: HTMLTextAreaElement, text: string) {
    if (marker.kind === "code") { setMenu(null); return; }
    const pos = area.selectionStart ?? text.length;
    const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
    // The doc picker stays open while you type: what is typed after the trigger filters it.
    if (menu?.stage === "pages") {
      const from = menu.filterFrom ?? lineStart;
      let query = text.slice(from, pos);
      if (query.startsWith("[[")) query = query.slice(2);
      if (query.includes("]") || query.includes("\n")) {
        setMenu(null);
        return;
      }
      setMenu({ query: query.toLowerCase(), selected: 0, stage: "pages", filterFrom: from });
      return;
    }
    const line = text.slice(lineStart, pos);
    const match = SLASH.exec(line);
    if (match) {
      setMenu({ query: match[1].toLowerCase(), selected: 0, stage: "blocks" });
      return;
    }
    // `[[` opens the same page picker. It stays off inside a code block or inline code,
    // where the characters are text rather than a reference.
    if (pages) {
      const bracket = /\[\[([^\]\n|]*)$/.exec(line);
      if (bracket && !inlineCodeOpen(line, bracket.index)) {
        setMenu({
          query: bracket[1].toLowerCase(),
          selected: 0,
          stage: "pages",
          filterFrom: lineStart + bracket.index,
        });
        return;
      }
    }
    setMenu(null);
  }

  function visibleCommands() {
    if (!menu || menu.stage !== "blocks") return [];
    // The doc picker needs a page set to pick from, and a code block has no blocks
    // inside it to insert into.
    const commands =
      pages && marker.kind !== "code" ? COMMANDS : COMMANDS.filter((c) => !c.stage);
    return filterEditorCommands(commands, menu.query, t);
  }

  // One entry per doc: `lookup` holds each page twice (by id and by bare title).
  function pageChoices(): PageRefEntry[] {
    if (!menu || menu.stage !== "pages") return [];
    const seen = new Set<string>();
    const all: PageRefEntry[] = [];
    for (const ref of Object.values(pages?.lookup ?? {})) {
      if (seen.has(ref.id)) continue;
      seen.add(ref.id);
      all.push(ref);
    }
    const query = menu.query.trim();
    const found = query ? all.filter((ref) => ref.title.toLowerCase().includes(query)) : all;
    return found.slice(0, 8);
  }

  function applyCommand(command: Command) {
    if (command.stage === "pages") {
      const area = areaRef.current;
      const pos = area?.selectionStart ?? draft.length;
      const lineStart = draft.lastIndexOf("\n", pos - 1) + 1;
      const lineEnd = draft.indexOf("\n", pos);
      const end = lineEnd === -1 ? draft.length : lineEnd;
      // Take "/document" off the line; the next keystrokes filter the picker instead.
      const next = `${draft.slice(0, lineStart)}${draft.slice(pos, end)}${draft.slice(end)}`;
      setDraft(next);
      setMenu({ query: "", selected: 0, stage: "pages", filterFrom: lineStart });
      caretRef.current = lineStart;
      return;
    }
    const area = areaRef.current;
    const pos = area?.selectionStart ?? draft.length;
    const lineStart = draft.lastIndexOf("\n", pos - 1) + 1;
    const lineEnd = draft.indexOf("\n", pos);
    const end = lineEnd === -1 ? draft.length : lineEnd;
    // The slash query is only the text before the caret; the rest of the line stays, or
    // picking Quote on `/quote` in front of a sentence would delete that sentence.
    const head = draft.slice(lineStart, pos).replace(SLASH, "");
    const line = `${head}${command.insert}${draft.slice(pos, end)}`;
    const body = `${draft.slice(0, lineStart)}${line}${draft.slice(end)}`;
    const parsed = splitMarker(body);
    setMarker(parsed.marker);
    setDraft(parsed.body);
    setMenu(null);
    // The block's type lives outside `draft`, so a command that only changes the marker
    // (Quote on a line whose text stays the same) looks untouched when it closes. Save it
    // now, the same way the code-language picker does.
    if (editing !== null) {
      const list = doc.slice();
      list[editing] = joinMarker(parsed.marker, parsed.body);
      commit(list);
      untouched.current = parsed.body;
    }
    // The caret stays between the new marker and the text it was put in front of.
    const caretInBody = lineStart + head.length + command.insert.length;
    caretRef.current = Math.max(0, parsed.body.length - (body.length - caretInBody));
  }

  // The text the picker filtered on becomes the reference itself; `[[title|id]]` is the
  // same form the docs page's "Link a page" button writes. Only the trigger and its
  // query are replaced, so anything after the caret survives.
  function insertPage(ref: PageRefEntry) {
    const area = areaRef.current;
    const pos = area?.selectionStart ?? draft.length;
    const anchor = Math.min(menu?.filterFrom ?? draft.lastIndexOf("\n", pos - 1) + 1, pos);
    const link = pageReferenceMarkdown(ref.title, ref.id);
    const body = `${draft.slice(0, anchor)}${link}${draft.slice(pos)}`;
    const parsed = splitMarker(body);
    setMarker(parsed.marker);
    setDraft(parsed.body);
    setMenu(null);
    caretRef.current = Math.max(0, Math.min(parsed.body.length, anchor + link.length));
    if (editing !== null) {
      const list = doc.slice();
      list[editing] = joinMarker(parsed.marker, parsed.body);
      commit(list);
      untouched.current = parsed.body;
    }
  }

  // Escape leaves the line as it was before the picker opened: the words typed while
  // filtering were a search, not prose.
  function cancelPagePicker() {
    const anchor = menu?.filterFrom ?? null;
    setMenu(null);
    if (anchor === null) return;
    const area = areaRef.current;
    const pos = area?.selectionStart ?? draft.length;
    if (pos <= anchor) return;
    setDraft(`${draft.slice(0, anchor)}${draft.slice(pos)}`);
    caretRef.current = anchor;
  }


  // received, then fall through to the page's document history.
  function stepDraft(redo: boolean): boolean {
    const area = areaRef.current;
    const source = redo ? draftFuture : draftPast;
    const target = source.current.pop();
    if (!target) return false;
    const start = area?.selectionStart ?? 0;
    const end = area?.selectionEnd ?? 0;
    (redo ? draftPast : draftFuture).current.push({ value: draft, start, end });
    setDraft(target.value);
    setMenu(null);
    selectRef.current = { start: target.start, end: target.end };
    return true;
  }

  // ⌘B / ⌘I / ⌘E / ⌘⇧X apply the same canonical formatter the toolbar uses, so the
  // selection stays put and pressing the shortcut again removes the style.
  function applyDraftStyle(style: PassageStyle): boolean {
    const area = areaRef.current;
    if (!area || editing === null) return false;
    const from = area.selectionStart ?? 0;
    const to = area.selectionEnd ?? 0;
    if (to <= from) return false;
    // Textarea offsets count the hidden markers; the formatter speaks visible text.
    const visibleFrom = visibleSlice(draft, 0, from).length;
    const visibleTo = visibleSlice(draft, 0, to).length;
    const next = applyInlineStyle(draft, visibleFrom, visibleTo, style);
    if (next === null || next === draft) return false;
    draftPast.current.push({ value: draft, start: from, end: to });
    if (draftPast.current.length > 100) draftPast.current.shift();
    draftFuture.current = [];
    setDraft(next);
    setMenu(null);
    selectRef.current = {
      start: visibleToRaw(next, visibleFrom),
      end: visibleToRaw(next, visibleTo),
    };
    return true;
  }

  // A block-range drag has no text offsets, so every covered line is styled as a whole.
  function formatSelectedBlocks(style: PassageStyle) {
    if (!range) return;
    const next = doc.slice();
    let changed = false;
    for (let i = range.from; i <= range.to; i++) {
      const raw = next[i];
      if (raw === undefined) continue;
      const formatted = formatBlockSpan(raw, 0, Number.MAX_SAFE_INTEGER, style);
      if (formatted === null || formatted === raw) continue;
      next[i] = formatted;
      changed = true;
    }
    if (!changed) return;
    commit(next);
    // The range stays selected, so the same button toggles the style back off.
  }

  function canIndentListItem(blocks: string[], index: number, current: Marker) {
    if (!LIST_KINDS.has(current.kind)) return true;
    if (current.kind === "bullet" && current.depth >= 3) return false;
    // The first unordered item may start indented in Overview and Task.
    // This is a visual indent of that one item, not a synthetic parent.
    if (allowStandaloneBulletIndent && current.kind === "bullet" && current.depth === 0 &&
        (index === 0 || splitMarker(blocks[index - 1]).marker.kind !== "bullet")) return true;
    for (let i = index - 1; i >= 0; i--) {
      const previous = splitMarker(blocks[i]).marker;
      if (previous.kind !== current.kind) return false;
      if (previous.depth === current.depth) return true;
      if (previous.depth < current.depth) return false;
    }
    return false;
  }

  function shiftDepth(out: boolean) {
    if (marker.kind === "divider") return false;
    const depth = marker.depth + (out ? -1 : 1);
    if (depth < 0 || depth > MAX_DEPTH || (!out && !canIndentListItem(doc, editing!, marker))) return false;
    if (allowStandaloneBulletIndent && marker.kind === "bullet") rememberScroll();
    const next = { ...marker, depth };
    setMarker(next);
    const list = doc.slice();
    list[editing!] = joinMarker(next, draft);
    commit(list);
    return true;
  }

  // A code block has no marker to nest, so Tab writes real leading spaces on every
  // selected line — exactly what Notion does inside a code block (and in any editor).
  function indentCodeLines(area: HTMLTextAreaElement, out: boolean): boolean {
    const from = area.selectionStart ?? 0;
    const to = area.selectionEnd ?? 0;
    const start = draft.lastIndexOf("\n", Math.max(0, from - 1)) + 1;
    const probe = to > from ? to - 1 : to;
    const stop = draft.indexOf("\n", probe);
    const end = stop === -1 ? draft.length : stop;
    let firstDelta = 0;
    let changed = false;
    const shifted = draft
      .slice(start, end)
      .split("\n")
      .map((line, i) => {
        let next = line;
        if (out) {
          if (line.startsWith(INDENT)) next = line.slice(INDENT.length);
          else if (line.startsWith("\t")) next = line.slice(1);
        } else if (line.trim() !== "") {
          next = `${INDENT}${line}`;
        }
        if (i === 0) firstDelta = next.length - line.length;
        if (next !== line) changed = true;
        return next;
      });
    if (!changed) return false;
    const segment = shifted.join("\n");
    if (from === to) caretRef.current = Math.max(start, from + firstDelta);
    else selectRef.current = { start, end: end + segment.length - (end - start) };
    setDraft(draft.slice(0, start) + segment + draft.slice(end));
    return true;
  }

  function indentSelection(area: HTMLTextAreaElement, out: boolean) {
    if (marker.kind === "divider") return false;
    return marker.kind === "code" ? indentCodeLines(area, out) : shiftDepth(out);
  }

  // The same Tab rule for a whole-block selection: lists move a level, paragraphs gain
  // an indent, and code lines inside the picked blocks each get their own spaces.
  function indentRange(out: boolean) {
    if (!range) return;
    const next = doc.slice();
    for (let i = range.from; i <= range.to; i++) {
      const parsed = splitMarker(doc[i]).marker;
      if (out || canIndentListItem(doc, i, parsed)) next[i] = indentRaw(doc[i], out);
    }
    if (next.some((raw, i) => raw !== doc[i])) commit(next);
  }

  function selectedSource() {
    if (!range) return "";
    return joinBlocks(doc.slice(range.from, range.to + 1));
  }

  function shiftCollapsedBlocks(start: number, removed: number, added: number) {
    const end = start + removed;
    setCollapsedCode((current) => new Set([...current].flatMap((index) =>
      index < start ? [index] : index >= end ? [index + added - removed] : []
    )));
  }

  function deleteRange() {
    if (!range) return;
    const next = doc.slice();
    const count = range.to - range.from + 1;
    next.splice(range.from, count, "");
    shiftCollapsedBlocks(range.from, count, 1);
    commit(next);
    setRange(null);
    startEdit(range.from, "");
  }

  function copyBlockRange(event: React.ClipboardEvent<HTMLDivElement>, cut: boolean) {
    if (event.defaultPrevented || !range || (event.target as HTMLElement).closest("textarea,input,[contenteditable]")) return;
    event.clipboardData.setData("text/plain", selectedSource());
    event.preventDefault();
    if (cut) deleteRange();
  }

  function pasteBlocks(event: React.ClipboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || (event.target as HTMLElement).closest("textarea,input,[contenteditable]")) return;
    // A native text selection in rendered content is handled by its owning page.
    if (!range && window.getSelection()?.type === "Range") return;
    const text = event.clipboardData.getData("text/plain");
    if (!text) return;
    const incoming = editBlocks(text.replace(/\r\n/g, "\n"));
    if (!incoming.some((block) => block.trim())) return;
    const focused = blockIndexAt(event.target);
    const at = range?.from ?? (focused !== null ? focused + 1 : doc.length);
    const replace = range ? range.to - range.from + 1 : 0;
    const next = doc.slice();
    next.splice(at, replace, ...incoming);
    shiftCollapsedBlocks(at, replace, incoming.length);
    commit(next);
    setRange(null);
    setMenu(null);
    event.preventDefault();
  }

  function selectAllBlocks() {
    if (editing !== null) {
      rememberScroll();
      commitBlock(editing);
      onTextSelection?.(null);
      if (areaRef.current === document.activeElement) skipBlur.current = true;
      setEditing(null);
      setMenu(null);
    }
    window.getSelection()?.removeAllRanges();
    setRange({ from: 0, to: doc.length - 1 });
    wrapRef.current?.focus({ preventScroll: true });
  }

  function onRangeKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const key = e.key.toLowerCase();
    const target = e.target as HTMLElement;
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && !e.nativeEvent.isComposing && key === "a" &&
        !target.closest("textarea,input,[contenteditable]") && (range || target === e.currentTarget || blockIndexAt(target) !== null)) {
      e.preventDefault();
      selectAllBlocks();
      return;
    }
    if (!range) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (key === "c" || key === "x") && navigator.clipboard) {
      const text = selectedSource();
      if (!text) return;
      e.preventDefault();
      const snapshot = emitted.current;
      const wrap = e.currentTarget;
      void navigator.clipboard.writeText(text).then(() => {
        if (key === "x" && snapshot === emitted.current && document.activeElement === wrap &&
            wrap.querySelectorAll(".md-block-selected").length === range.to - range.from + 1 &&
            wrap.querySelector(`[data-block-index="${range.from}"].md-block-selected`)) deleteRange();
      }).catch(() => {});
      return;
    }
    const style = shortcutStyle(e.nativeEvent);
    if (style) {
      // Every covered line gets its own marker pair; the range stays selected so the
      // same shortcut (or toolbar button) can take the style off again.
      e.preventDefault();
      formatSelectedBlocks(style);
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      indentRange(e.shiftKey);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      setRange(null);
      return;
    }
    if (e.key === "Backspace" || e.key === "Delete" || e.key === "Enter") {
      e.preventDefault();
      deleteRange();
      return;
    }
    if (e.key === "ArrowUp" || e.key === "ArrowLeft" || e.key === "Home") {
      e.preventDefault();
      setRange(null);
      moveCaretToBlock(range.from, false);
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowRight" || e.key === "End") {
      e.preventDefault();
      setRange(null);
      moveCaretToBlock(range.to, true);
      return;
    }
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // Typing over a selection replaces it, exactly like Notion.
      e.preventDefault();
      const next = doc.slice();
      next.splice(range.from, range.to - range.from + 1, "");
      commit(next);
      setRange(null);
      setEditing(range.from);
      setMarker({ kind: "none", depth: 0 });
      setDraft(e.key);
      caretRef.current = 1;
    }
  }

  function blockIndexAt(target: EventTarget | null): number | null {
    const el = (target as HTMLElement | null)?.closest?.("[data-block-index]");
    if (!el || el.closest("textarea")) return null;
    const raw = el.getAttribute("data-block-index");
    return raw === null ? null : Number(raw);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    // The IME owns the keyboard until the text candidate has been committed.
    // Some browsers report the final composition key as 229 instead.
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    const area = e.currentTarget;
    openedByPointer.current = false;
    const visible = visibleCommands();

    if (menu?.stage === "pages") {
      const choices = pageChoices();
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (choices.length === 0) return;
        const step = e.key === "ArrowDown" ? 1 : -1;
        setMenu({ ...menu, selected: (menu.selected + step + choices.length) % choices.length });
        return;
      }
      if (choices.length > 0 && (e.key === "Enter" || e.key === "Tab")) {
        e.preventDefault();
        insertPage(choices[menu.selected] ?? choices[0]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        cancelPagePicker();
        return;
      }
    }

    if (menu && visible.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMenu({ ...menu, selected: (menu.selected + 1) % visible.length });
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMenu({ ...menu, selected: (menu.selected - 1 + visible.length) % visible.length });
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        applyCommand(visible[menu.selected]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMenu(null);
        return;
      }
    }

    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      closeEdit(editing!);
      return;
    }
    if (mappedDraft && !e.nativeEvent.isComposing && !e.metaKey && !e.ctrlKey && !e.altKey &&
        area.selectionStart < area.selectionEnd && (e.key === "Backspace" || e.key === "Delete")) {
      e.preventDefault();
      rememberScroll();
      const { head, tail } = splitFormattedDraft(draft, area.selectionStart, area.selectionEnd);
      if (head + tail === draft) return;
      draftPast.current.push({ value: draft, start: area.selectionStart, end: area.selectionEnd });
      if (draftPast.current.length > 100) draftPast.current.shift();
      draftFuture.current = [];
      caretRef.current = head.length;
      setDraft(head + tail);
      return;
    }
    if (mappedDraft && !e.nativeEvent.isComposing && !e.metaKey && !e.ctrlKey && !e.altKey &&
        area.selectionStart === area.selectionEnd && ["ArrowLeft", "ArrowRight", "Backspace", "Delete"].includes(e.key)) {
      const at = area.selectionStart;
      const backwards = e.key === "ArrowLeft" || e.key === "Backspace";
      const atom = ghostRef.current && draftVisualParts(ghostRef.current).find((part) =>
        part.node instanceof HTMLElement && (backwards ? part.from < at && at <= part.to : part.from <= at && at < part.to)
      );
      if (atom) {
        e.preventDefault();
        const to = backwards ? atom.from : atom.to;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") selectInTaskDraft(e.shiftKey ? at : to, to);
        else if (atom.node instanceof HTMLElement && atom.node.hasAttribute("data-draft-syntax")) {
          // Move over hidden formatting rather than leaving half a delimiter visible.
          selectInTaskDraft(to);
        } else {
          caretRef.current = atom.from;
          setDraft(draft.slice(0, atom.from) + draft.slice(atom.to));
        }
        return;
      }
    }
    const undoKey = e.key.toLowerCase();
    if (!e.altKey && ((e.metaKey || e.ctrlKey) && undoKey === "z" || e.ctrlKey && !e.metaKey && undoKey === "y")) {
      const redo = e.shiftKey || undoKey === "y";
      if (stepDraft(redo)) {
        e.preventDefault();
        return;
      }
      // With nothing typed on this line, the last change was somewhere else in the
      // document; hand the keystroke to the page's history. Otherwise let the browser
      // run its native undo over the typing in this textarea.
      if (draft === untouched.current) {
        const handled = redo ? onRedo?.() : onUndo?.();
        if (handled) {
          e.preventDefault();
          return;
        }
      }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && !e.nativeEvent.isComposing && e.key.toLowerCase() === "a") {
      e.preventDefault();
      selectAllBlocks();
      return;
    }
    const style = shortcutStyle(e.nativeEvent);
    if (style) {
      e.preventDefault();
      applyDraftStyle(style);
      return;
    }
    if (e.key === "Tab" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      indentSelection(area, e.shiftKey);
      return;
    }
    // Block-to-block caret travel, so you never have to reach for the mouse. While an
    // input method is composing, arrows move inside its candidate list instead — taking
    // them here would break the IME and abandon the line being typed.
    if (
      e.key === "ArrowUp" &&
      !e.nativeEvent.isComposing &&
      ((area.selectionStart ?? 0) === 0 || mappedDraft && !visibleSlice(draft, 0, area.selectionStart)) &&
      area.selectionStart === area.selectionEnd && editing! > 0
    ) {
      e.preventDefault();
      setRange(null);
      moveCaretToBlock(editing! - 1, true);
      return;
    }
    if (
      e.key === "ArrowDown" &&
      !e.nativeEvent.isComposing &&
      ((area.selectionStart ?? 0) === draft.length || mappedDraft && !visibleSlice(draft, area.selectionStart, draft.length)) &&
      area.selectionStart === area.selectionEnd && editing! < doc.length - 1
    ) {
      e.preventDefault();
      setRange(null);
      moveCaretToBlock(editing! + 1, false);
      return;
    }
    // Shift+Enter is only a soft line break where Markdown keeps one — a paragraph or
    // code. A single-line marker would silently drop everything after the newline.
    const softBreak = marker.kind === "none" || marker.kind === "code";
    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      rememberScroll();
      if (!e.shiftKey || !softBreak || marker.kind === "code") {
        e.preventDefault();
        onEnter(area);
      } else {
        e.preventDefault();
        const { head, tail } = splitFormattedDraft(draft, area.selectionStart, area.selectionEnd);
        draftPast.current.push({ value: draft, start: area.selectionStart, end: area.selectionEnd });
        if (draftPast.current.length > 100) draftPast.current.shift();
        draftFuture.current = [];
        setDraft(`${head}\n${tail}`);
        caretRef.current = head.length + 1;
      }
      return;
    }
    // Backspace at the very start of a plain line reaches into the block above: an empty
    // line is dropped, and typed text is glued onto the previous block instead. Without
    // this the caret stops dead at column 0 and the line above cannot be deleted.
    if (
      e.key === "Backspace" &&
      marker.kind === "none" &&
      (area.selectionStart ?? 0) === 0 &&
      area.selectionEnd === 0 &&
      editing! > 0
    ) {
      e.preventDefault();
      const index = editing!;
      const prevIndex = index - 1;
      const parsed = splitMarker(doc[prevIndex]);
      if (draft === "") {
        const next = doc.slice();
        next.splice(index, 1);
        commit(next);
        if (parsed.marker.kind === "divider") {
          setEditing(null);
          return;
        }
        moveCaretToBlock(prevIndex, true);
        return;
      }
      if (parsed.marker.kind === "code" || parsed.marker.kind === "divider") {
        moveCaretToBlock(prevIndex, true);
        return;
      }
      const merged = `${parsed.body}${draft}`;
      const next = doc.slice();
      next.splice(prevIndex, 2, joinMarker(parsed.marker, merged));
      commit(next);
      setEditing(prevIndex);
      setMarker(parsed.marker);
      setDraft(merged);
      caretRef.current = parsed.body.length;
      return;
    }
    // Backspace at the margin gives the line back: one level out first, then plain text.
    if (
      e.key === "Backspace" &&
      marker.kind !== "none" &&
      marker.kind !== "code" &&
      (area.selectionStart ?? 0) === 0 &&
      area.selectionEnd === 0
    ) {
      e.preventDefault();
      if (marker.depth > 0) {
        const outdented = { ...marker, depth: marker.depth - 1 };
        setMarker(outdented);
        const next = doc.slice();
        next[editing!] = joinMarker(outdented, draft);
        commit(next);
        return;
      }
      if (marker.kind === "divider") {
        setMarker({ kind: "none", depth: 0 });
        setDraft("");
        const next = doc.slice();
        next[editing!] = "";
        commit(next);
        caretRef.current = 0;
        return;
      }
      // The marker is chrome, not text: Backspace at the margin turns the line back into
      // a plain paragraph. Writing the raw marker into the draft (that is what
      // `joinMarker` here would do) prints a stray "-" or ">" into the document — a
      // character nobody typed. The line itself stays put so the caret keeps its place;
      // a second Backspace on the now empty paragraph reaches into the block above,
      // exactly like any other plain line.
      const index = editing!;
      setMarker({ kind: "none", depth: 0 });
      const next = doc.slice();
      next[index] = draft;
      commit(next);
      caretRef.current = 0;
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      closeEdit(editing!);
    }
  }

  function onInput(area: HTMLTextAreaElement, value: string) {
    const pos = area.selectionStart ?? value.length;
    setCaret(pos);
    if (marker.kind === "divider") {
      setMarker({ kind: "none", depth: 0 });
      setDraft(value);
      return;
    }
    if (marker.kind === "none") {
      const adopted = adoptMarker(value);
      if (adopted) {
        const stripped = value.length - adopted.body.length;
        setMarker(adopted.marker);
        setDraft(adopted.body);
        commitMarker(adopted.marker, adopted.body);
        caretRef.current = Math.max(0, pos - stripped);
        return;
      }
    }
    setDraft(value);
  }

  function onPaste(area: HTMLTextAreaElement, pasted: string) {
    // Inside a code block a newline is code, not a block break: the clipboard goes in
    // exactly as typed, the way the textarea would insert it.
    if (marker.kind === "code") return false;
    const copied = pasted.trim();
    if (issues?.entityLinks && resolveEntityHref(copied, issues.entityLinks, location.origin)) {
      const href = new URL(copied, location.origin).href;
      const from = area.selectionStart ?? draft.length;
      const to = area.selectionEnd ?? from;
      const link = `<${href}>`;
      caretRef.current = from + link.length;
      setDraft(draft.slice(0, from) + link + draft.slice(to));
      return true;
    }
    const text = pasted.replace(/\r\n/g, "\n").replace(/\t/g, INDENT);
    if (!text.includes("\n")) return false;
    // Multi-line Markdown lands as real blocks instead of one paragraph with newlines.
    const pos = area.selectionStart ?? draft.length;
    const head = draft.slice(0, pos);
    const tail = draft.slice(area.selectionEnd ?? pos);
    const incoming = editBlocks(text);
    const out: string[] = [];
    if (head) out.push(joinMarker(marker, head));
    out.push(...incoming);
    if (tail) out.push(joinMarker({ kind: "none", depth: 0 }, tail));
    const next = doc.slice();
    const at = editing!;
    next.splice(at, 1, ...out);
    commit(next);
    // Land in the last pasted block, which is where Notion leaves the caret.
    const focus = at + (head ? incoming.length : incoming.length - 1);
    const parsed = splitMarker(next[focus] ?? "");
    setEditing(focus);
    setMarker(parsed.marker);
    setDraft(parsed.body);
    caretRef.current = parsed.body.length;
    return true;
  }

  // The toolbar's format buttons edit the open line directly. Its text is local until
  // blur, so rewriting the stored document here would be overwritten by the draft.
  useImperativeHandle(
    ref,
    () => ({
      turnSelectionBlocks(turn, indexes) {
        const selected = editing !== null ? [editing] : range
          ? Array.from({ length: range.to - range.from + 1 }, (_, i) => range.from + i)
          : [...new Set(indexes)];
        if (!selected.length) return false;
        const next = doc.slice();
        if (editing !== null) next[editing] = joinMarker(marker, draft);
        let changed = false;
        for (const index of selected) {
          const raw = next[index];
          if (raw === undefined || (hasFixedTitle && index === 0)) continue;
          const kind = parseBlock(raw).kind;
          if (!["paragraph", "heading", "list", "todo", "quote", "code", "toggle"].includes(kind)) continue;
          if (kind === "toggle" && turn !== "toggle" && turn !== "paragraph") continue;
          const current = splitMarker(raw);
          let converted: string;
          if (kind === "toggle") {
            const [title, ...body] = raw.split("\n");
            converted = [title.replace(/^:::toggle(?:\s+\{open\})?\s*/, ""), ...body.slice(0, -1)].filter(Boolean).join("\n");
          } else if (turn === "toggle") {
            const [summary, ...body] = current.body.split("\n");
            converted = `:::toggle {open} ${summary}\n${body.join("\n")}\n:::`;
          } else if (turn === "code") {
            converted = current.marker.kind === "code"
              ? current.body : joinMarker(markdownTurn("code"), current.body);
          } else {
            converted = current.body.split("\n").map((line, offset) => {
              const token = turn === "heading-4" ? { kind: "heading", level: 4, depth: current.marker.depth } as const
                : markdownTurn(turn, current.marker.depth);
              if (token.kind === "ordered") token.n = offset + 1;
              return joinMarker(token, line);
            }).join("\n");
          }
          if (converted !== raw) { next[index] = converted; changed = true; }
        }
        if (!changed) return false;
        if (areaRef.current === document.activeElement) skipBlur.current = true;
        setEditing(null);
        setRange(null);
        setMenu(null);
        setCollapsedCode((current) => new Set([...current].filter((index) => !selected.includes(index))));
        commit(next);
        return true;
      },
      selectAllBlocks,
      replaceRenderedBlock(index, projection, anchor, replacement) {
        const raw = doc[index];
        if (raw === undefined || visiblePassage(raw).trim() !== projection.trim()) return false;
        const updated = replacePassage(raw, anchor, replacement, true);
        if (updated === null || updated === raw) return false;
        const next = doc.slice();
        const incoming = editBlocks(updated);
        next.splice(index, 1, ...incoming);
        shiftCollapsedBlocks(index, 1, incoming.length);
        commit(next);
        wrapRef.current?.focus({ preventScroll: true });
        return true;
      },
      deleteWholeBlock(index) {
        if (index < 0 || index >= doc.length || (hasFixedTitle && index === 0)) return false;
        const next = doc.slice();
        next.splice(index, 1);
        shiftCollapsedBlocks(index, 1, 0);
        commit(next.length ? next : [""]);
        setRange(null);
        wrapRef.current?.focus({ preventScroll: true });
        return true;
      },
      formatSelection(style: PassageStyle) {
        applyDraftStyle(style);
      },
      formatRange(style: PassageStyle) {
        formatSelectedBlocks(style);
      },
      formatParts(parts: BlockSpan[], style: PassageStyle) {
        const next = doc.slice();
        let changed = false;
        for (const part of parts) {
          const raw = next[part.block];
          if (raw === undefined) continue;
          const formatted = formatBlockSpan(raw, part.from, part.to, style);
          if (formatted === null || formatted === raw) continue;
          next[part.block] = formatted;
          changed = true;
        }
        if (changed) commit(next);
        return changed;
      },
      paragraphSpacingKeys(indices) {
        const keys = overviewSpacingKeys(doc);
        const ids = indices?.length ? indices : editing !== null && !range ? [editing] :
          range ? Array.from({ length: range.to - range.from + 1 }, (_, n) => range.from + n) : [];
        return ids.flatMap((index) => {
          const raw = doc[index];
          if (!raw || !keys[index]) return [];
          const kind = parseBlock(raw).kind;
          return kind === "paragraph" || kind === "list" || kind === "heading" ? [keys[index]] : [];
        });
      },
      takeDraftSelection() {
        const area = areaRef.current;
        if (!area || editing === null) return null;
        const from = area.selectionStart ?? 0;
        const to = area.selectionEnd ?? 0;
        if (to <= from) return null;
        const quote = visibleSlice(draft, from, to).trim();
        if (!quote) return null;

        const raw = isBlank(marker, draft) ? "" : joinMarker(marker, draft);
        const willWrite = draft !== untouched.current && (doc[editing] ?? "") !== raw;
        let blocks = doc;
        let source = emitted.current;
        if (willWrite) {
          blocks = doc.slice();
          blocks[editing] = raw;
          source = joinBlocks(blocks);
        }
        // Same numbering a rendered selection uses: count the quote in the visible text
        // that precedes the selection, then hand the page a plain-text anchor.
        const prefix = [
          ...blocks.slice(0, editing),
          joinMarker(marker, draft.slice(0, from)),
        ].join("\n");

        commitBlock(editing);
        if (area === document.activeElement) skipBlur.current = true;
        setEditing(null);
        setMenu(null);
        onTextSelection?.(null);
        return { source, anchor: { quote: quote.slice(0, 1_000), occurrence: occurrenceAt(prefix, quote) } };
      },
      takeBlockSelection() {
        if (!range) return null;
        const source = emitted.current;
        const quote = visiblePassage(doc.slice(range.from, range.to + 1).join("\n")).trim();
        if (!quote) return null;
        const prefix = doc.slice(0, range.from).join("\n");
        return {
          source,
          anchor: { quote: quote.slice(0, 1_000), occurrence: occurrenceAt(prefix, quote) },
        };
      },
      flush() {
        if (editing !== null) commitBlock(editing);
        return emitted.current;
      },
    }),
    [commitBlock, doc, draft, editing, marker, onTextSelection, range, hasFixedTitle]
  );

  // Hover may stay in the same place as a row opens or closes. Re-measure its
  // gutter without waiting for another pointer event.
  const previousGripEdit = useRef<number | null>(null);
  const draftIsEmpty = !draft.trim();
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const affected = new Set([previousGripEdit.current, editing]);
    previousGripEdit.current = editing;
    for (const index of affected) {
      if (!wrap || index === null) continue;
      const row = wrap.querySelector(`:scope > [data-markdown-block-shell] > [data-block-index="${index}"]`)?.parentElement;
      if (row) alignMarkdownGrip(row);
    }
  }, [editing, marker.kind, draftIsEmpty]);

  const bulletLevels = useMemo(() => allowStandaloneBulletIndent ? bulletMarkerLevels(doc.map((raw, index) => {
    const item = index === editing ? marker : splitMarker(raw).marker;
    return item.kind === "bullet" ? item.depth : null;
  })) : undefined, [allowStandaloneBulletIndent, doc, editing, marker]);
  const layoutKeys = useMemo(() => overviewSpacing ? overviewSpacingKeys(doc) : [], [doc, overviewSpacing]);
  const selected = (index: number) => !!range && index >= range.from && index <= range.to;

  return (
    <div
      ref={wrapRef}
      data-markdown-editor
      tabIndex={-1}
      onKeyDown={onRangeKeyDown}
      onCopy={(event) => copyBlockRange(event, false)}
      onCut={(event) => copyBlockRange(event, true)}
      onPaste={pasteBlocks}
      onDragStart={beginTaskDrag}
      onDragEnd={() => { if (taskDrag.current) finishTaskDrag(); }}
      onDragOver={(event) => {
        if (!taskDrag.current) return;
        const target = locateTaskDrop(event);
        setTaskDrop(target);
        if (!target) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      }}
      onDragLeave={(event) => {
        if (taskDrag.current && (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))) setTaskDrop(null);
      }}
      onDrop={dropTask}
      onMouseDown={(e) => {
        const target = e.target as Element;
        const point = e.currentTarget.ownerDocument.caretRangeFromPoint?.(e.clientX, e.clientY);
        const node = point?.startContainer;
        let overText = false;
        if (node instanceof Text && node.length && !node.parentElement?.closest("[data-md-glyph]") && target.contains(node)) {
          const char = node.ownerDocument.createRange();
          for (const offset of [point!.startOffset, point!.startOffset - 1]) {
            if (offset < 0 || offset >= node.length) continue;
            char.setStart(node, offset);
            char.setEnd(node, offset + 1);
            overText ||= Array.from(char.getClientRects()).some((r) =>
              e.clientX >= r.left - 1 && e.clientX <= r.right + 1 && e.clientY >= r.top && e.clientY <= r.bottom);
          }
        }
        const index = e.button !== 0 || overText || target.closest?.("[data-draggable-task]") ? null : blockIndexAt(target);
        drag.current = index === null ? null : { from: index, to: index, selecting: false };
        if (range) setRange(null);
      }}
      onMouseMove={(e) => {
        if (!drag.current) return;
        const index = blockIndexAt(e.target);
        if (index === null || index === drag.current.to) return;
        drag.current.to = index;
        if (!drag.current.selecting) {
          drag.current.selecting = true;
          setRangeDragging(true);
          // Leaving the open line ends its edit. Keep what was typed first: a drag that
          // becomes a selection should never swallow the last keystrokes.
          if (editing !== null) {
            commitBlock(editing);
            onTextSelection?.(null);
            if (areaRef.current === document.activeElement) skipBlur.current = true;
            setEditing(null);
          }
          setMenu(null);
          // Backspace/Delete and typing belong to the block selection from here on, so
          // the wrapper has to own the keyboard before the textarea disappears.
          wrapRef.current?.focus({ preventScroll: true });
        }
        suppressClick.current = true;
        setRange({ from: Math.min(drag.current.from, index), to: Math.max(drag.current.from, index) });
      }}
      className="relative space-y-0.5 outline-none"
    >
      {doc.map((block, index) => {
        const renderBlock = () => {
        if (editing === index) {
          const visible = visibleCommands();
          // The open line keeps the vertical rhythm of the line it replaced — even while
          // it is empty — so clicking into a line never moves the document under it.
          // A blank line closes as a short row rather than as a paragraph with its own
          // margins, so the open line has to draw that same row: opening a blank line at
          // paragraph height shoved everything below it down a line.
          const lead = titleFirst && index === 0 && (marker.kind === "heading" && marker.level === 1 ||
            marker.kind === "none" && !draft.includes("\n"));
          const compactBlank = !lead && marker.kind === "none" && isBlank(marker, draft);
          const rhythm = lead ? "mb-1.5" : compactBlank ? "" : editRhythm(marker, prose);
          const metrics = lead ? `${TEXT_BASE} text-display font-semibold`
            : compactBlank ? `${TEXT_BASE} ${prose ? "text-prose" : "text-body leading-[1.55]"}` : textClass(marker, prose);
          const height = openedSize?.index === index && openedSize.text === draft && openedSize.marker === marker ? openedSize.height : undefined;
          const area = (
            <div className="relative">
              <div
                ref={ghostRef}
                aria-hidden
                className={`md-ghost absolute inset-0 whitespace-pre-wrap [overflow-wrap:break-word] text-text ${mappedDraft ? "z-10 cursor-text select-none" : "pointer-events-none"} ${metrics}`}
                onPointerDown={mappedDraft ? (event) => {
                  if (event.button !== 0 || (event.target as Element).closest("[data-draft-atom-length]")) return;
                  event.preventDefault();
                  event.stopPropagation();
                  const at = pointInTaskDraft(event.currentTarget, event.clientX, event.clientY) ??
                    (event.clientX <= event.currentTarget.getBoundingClientRect().left ? 0 : draft.length);
                  draftPointerStart.current = event.shiftKey ? areaRef.current?.selectionStart ?? at : at;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  selectInTaskDraft(draftPointerStart.current, at);
                } : undefined}
                onPointerMove={mappedDraft ? (event) => {
                  if (draftPointerStart.current === null) return;
                  const at = pointInTaskDraft(event.currentTarget, event.clientX, event.clientY);
                  if (at === null) return;
                  const area = areaRef.current;
                  if (area?.selectionStart === Math.min(draftPointerStart.current, at) &&
                      area.selectionEnd === Math.max(draftPointerStart.current, at)) return;
                  selectInTaskDraft(draftPointerStart.current, at);
                } : undefined}
                onPointerUp={mappedDraft ? (event) => {
                  if (draftPointerStart.current === null) return;
                  draftPointerStart.current = null;
                  if (areaRef.current) reportDraftSelection(areaRef.current, { x: event.clientX, y: event.clientY });
                } : undefined}
                onPointerCancel={() => { draftPointerStart.current = null; }}
                onClick={mappedDraft ? (event) => {
                  const task = (event.target as Element).closest<HTMLElement>("[data-draft-task]")?.dataset.draftTask;
                  if (task) { event.stopPropagation(); issues?.onOpen?.(task); return; }
                  if ((event.metaKey || event.ctrlKey) && areaRef.current?.selectionStart === areaRef.current?.selectionEnd) {
                    const href = linkHrefAt(draft, areaRef.current?.selectionStart ?? 0);
                    if (href) { event.stopPropagation(); window.open(href, "_blank", "noopener,noreferrer"); }
                  }
                } : undefined}
              >
                {mappedDraft
                  ? <div data-draft-ghost-content><Ghost src={draft} issues={issues} /></div>
                  : <Ghost src={draft} codeLang={marker.kind === "code" ? marker.lang : undefined} />}
              </div>
              {mappedDraft && <div ref={draftTaskPaint} aria-hidden className="pointer-events-none absolute inset-0 z-20" />}

              <textarea
                ref={areaRef}
                value={draft}
                spellCheck={false}
                data-md-draft
                aria-label={inputLabel}
                onChange={(e) => {
                  onInput(e.currentTarget, e.target.value);
                  updateMenu(e.currentTarget, e.target.value);
                }}
                onSelect={(e) => {
                  setCaret(e.currentTarget.selectionStart ?? 0);
                  reportDraftSelection(e.currentTarget);
                  if (mappedDraft) paintTaskDraft();
                }}
                onMouseUp={(e) => reportDraftSelection(e.currentTarget, { x: e.clientX, y: e.clientY })}
                onPaste={(e) => {
                  if (onPaste(e.currentTarget, e.clipboardData.getData("text"))) e.preventDefault();
                }}
                onKeyDown={onKeyDown}
                onClick={(e) => {
                  // A finished block opens its links on a plain click; the open line has
                  // to answer the same way, or a document is only half usable while its
                  // text is being edited. A drag that selected text still wins.
                  const at = e.currentTarget.selectionStart ?? 0;
                  if (at === (e.currentTarget.selectionEnd ?? 0)) {
                    const href = linkHrefAt(draft, at);
                    if (href) window.open(href, "_blank", "noopener,noreferrer");
                  }
                  updateMenu(e.currentTarget, draft);
                  setCaret(at);
                }}
                onBlur={() => {
                  onTextSelection?.(null);
                  if (skipBlur.current) {
                    skipBlur.current = false;
                    return;
                  }
                  closeEdit(index);
                }}
                placeholder={
                  // Only the opening line invites you to write; every other empty line
                  // stays quiet, the way Notion keeps placeholders out of the body.
                  index !== 0 || marker.kind === "code"
                    ? ""
                    : lead ? t("Title")
                    : marker.kind === "heading" ? ""
                    : marker.kind === "none"
                      ? (placeholder ?? t(PLACEHOLDER.none))
                      : t(PLACEHOLDER[marker.kind])
                }
                rows={1}
                className={`md-ghost-input relative block w-full resize-none overflow-hidden bg-transparent text-transparent outline-none placeholder:text-faint ${mappedDraft ? "md-task-draft" : "caret-text"} ${metrics}`}
              />
            </div>
          );

          const docs = pageChoices();
          const menuNode = menu?.stage === "pages" ? (
            <PagePickerMenu
              docs={docs}
              emptyHint={t(menu.query.trim() ? "No matching documents" : "No documents yet")}
              selected={menu.selected}
              onPick={insertPage}
              onHover={(i) =>
                setMenu((m) => (m && m.stage === "pages" ? { ...m, selected: i } : m))
              }
            />
          ) : menu && visible.length > 0 && (
            <EditorCommandMenu items={visible} selected={menu.selected}
              rect={() => {
                const ghost = ghostRef.current;
                const area = areaRef.current;
                if (!area) return null;
                return (ghost && (mappedDraft ? taskDraftRects(ghost, caret, caret)[0] : caretRectIn(ghost, caret))) || area.getBoundingClientRect();
              }}
              context={areaRef.current ?? undefined} onPick={applyCommand}
              onHover={(i) => setMenu((m) => m ? { ...m, selected: i } : m)}
            />
          );

          if (marker.kind === "divider") {
            return (
              <div key={index} data-block-index={index} style={{ height }} className="relative px-2 py-0.5">
                <hr className="my-4 border-border" />
                {menuNode}
              </div>
            );
          }
          if (marker.kind === "code") {
            // The language is part of the fence, so picking one while the block is open
            // writes it straight into the source — closing the line keeps it.
            const setLanguage = (lang: string) => {
              const next = { ...marker, lang };
              const list = doc.slice();
              list[index] = joinMarker(next, draft);
              setMarker(next);
              commit(list);
              untouched.current = draft;
            };
            return (
              <div key={index} data-block-index={index} style={{ height }} className="relative px-2 py-0.5">
                {/* Same header and gutter the finished block draws, so opening a code
                    block neither shrinks it nor makes its line numbers vanish. */}
                <div className="group/code my-2 rounded-lg border border-border bg-surface">
                  <CodeCardToolbar code={draft} lang={marker.lang} collapsed={false} onLanguageChange={setLanguage}
                    onToggle={() => { closeEdit(index); toggleCode(index); }} />
                  <div className="flex p-3">
                    {showLineNumbers && (
                      <div
                        ref={gutterRef}
                        aria-hidden
                        className="relative w-10 shrink-0 select-none font-mono text-small leading-relaxed text-faint tabular-nums"
                      >
                        {draft.split("\n").map((_, line) => (
                          <span key={line} data-code-line className="absolute right-4 top-0">
                            {line + 1}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">{area}</div>
                  </div>
                </div>
                {menuNode}
              </div>
            );
          }
          if (marker.kind === "quote") {
            return (
              <div key={index} data-block-index={index} style={{ height }} className="relative px-2 py-0.5">
                <div
                  className="my-2 border-l-2 border-border-strong pl-3"
                  style={{ marginLeft: marker.depth * INDENT_PX }}
                >
                  {area}
                </div>
                {menuNode}
              </div>
            );
          }
          const glyph =
            marker.kind === "bullet"
              ? "•"
              : marker.kind === "ordered"
                ? `${(index > 0 ? orderedRun[index - 1] : 0) + 1}.`
                : marker.kind === "todo"
                  ? ""
                  : null;
          return (
            <div
              key={index}
              data-block-index={index}
              data-markdown-empty-block={compactBlank ? "" : undefined}
              data-md-edit-kind={marker.kind}
              className={`relative flex items-start gap-2 ${compactBlank ? (prose ? PROSE_BLANK_BLOCK_BOX : BLANK_BLOCK_BOX) : alignWithReader ? "" : "px-2 py-0.5"}`}
              style={{ marginLeft: marker.depth * INDENT_PX, height }}
            >
              {glyph !== null && (
                // The dot starts on the line's own left edge (the same place the text
                // began before the marker was typed); numbers stay right-aligned so
                // 9. and 10. line up the way Notion does.
                // Glyph and body share font metrics, so their baselines meet; the open
                // line's text column carries `my-1.5`, and the glyph gets that same 6px,
                // which is also where a finished list's `my-1.5` puts its first row.
                // A to-do's box is centered on the first line instead, as it is when the
                // row is finished.
                <span
                  data-md-glyph
                  data-md-bullet-depth={marker.kind === "bullet" ? (bulletLevels?.[index] ?? Math.min(marker.depth, 3)) : undefined}
                  aria-hidden={marker.kind === "bullet" ? true : undefined}
                  className={`flex w-4 shrink-0 select-none ${prose ? "text-prose" : "text-body leading-relaxed"} ${
                    marker.kind === "todo"
                      ? (prose ? "pt-[15px]" : "pt-[9px]")
                      : (prose ? "pt-[10px]" : "pt-[6px]")
                  } ${marker.kind === "ordered" ? "justify-end tabular-nums text-muted" : "justify-start text-faint"}`}
                >
                  {marker.kind === "todo" ? (
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={marker.checked}
                      aria-label={t(marker.checked ? "Mark as not done" : "Mark as done")}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        const next = { ...marker, checked: !marker.checked };
                        setMarker(next);
                        const list = doc.slice();
                        list[index] = joinMarker(next, draft);
                        commit(list);
                      }}
                      className={`flex h-3.5 w-3.5 items-center justify-center rounded border text-caption transition-colors hover:border-border-strong ${
                        marker.checked ? "border-control-accent bg-control-accent text-white" : "border-border-strong bg-bg"
                      }`}
                    >
                      {marker.checked ? "✓" : ""}
                    </button>
                  ) : (
                    glyph
                  )}
                </span>
              )}
              <div data-md-edit-rhythm className={`min-w-0 flex-1 ${rhythm}`}>{area}</div>
              {menuNode}
            </div>
          );
        }

        if (block.trim() === "") {
          const emptyTitle = titleFirst && index === 0;
          return (
            <div
              key={index}
              data-block-index={index}
              data-markdown-range={selected(index) ? "" : undefined}
              data-markdown-empty-block={emptyTitle ? undefined : ""}
              role="button"
              tabIndex={0}
              onMouseDown={(event) => {
                // Focusing the old tab stop can scroll the page before startEdit
                // captures its position. The real input focuses with preventScroll.
                if (event.button === 0) event.preventDefault();
              }}
              onClick={(e) => {
                if (suppressClick.current) {
                  suppressClick.current = false;
                  return;
                }
                if (holdingSelection()) return;
                startEdit(index, "", e.currentTarget);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || (e.key !== "Enter" && e.key !== " ")) return;
                e.preventDefault();
                startEdit(index, "", e.currentTarget);
              }}
              className={`w-full cursor-text text-left text-faint ${emptyTitle
                ? "mb-1.5 min-h-[22px] rounded-md px-2 py-0.5 text-display font-semibold transition-colors"
                : `${prose ? PROSE_BLANK_BLOCK_BOX : BLANK_BLOCK_BOX} ${prose ? "text-prose" : "text-body leading-[1.55]"}`
              } ${selected(index) ? "md-block-selected" : ""}`}
            >
              {index === 0 ? (titleFirst ? t("Title") : emptyBlockLabel ?? placeholder ?? t(PLACEHOLDER.none)) : ""}
            </div>
          );
        }

        return (
          <div
            key={index}
            data-block-index={index}
            data-markdown-range={selected(index) ? "" : undefined}
            role="button"
            tabIndex={0}
            onClick={(e) => {
              if (suppressClick.current) {
                suppressClick.current = false;
                return;
              }
              if (holdingSelection() || (parseBlock(block).kind === "code" && collapsedCode.has(index))) return;
              // A link inside the finished line is a link, not a way into edit mode.
              if (e.target instanceof Element && e.target.closest("a")) return;
              clickPoint.current = { x: e.clientX, y: e.clientY };
              startEdit(index, block, e.currentTarget);
            }}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 ||
                  (e.key !== "Enter" && e.key !== " ") ||
                  (parseBlock(block).kind === "code" && collapsedCode.has(index))) return;
              // Space opens the block, rather than also scrolling its containing page.
              e.preventDefault();
              startEdit(index, block, e.currentTarget);
            }}
            className={`w-full cursor-text rounded-md text-left transition-colors ${alignWithReader ? "flow-root" : "px-2 py-0.5"} ${
              selected(index) ? "md-block-selected" : ""
            }`}
          >
            <MarkdownBlock
              block={parseBlock(block)}
              leadTitle={titleFirst && index === 0}
              prose={prose}
              issues={issues}
              pages={pages}
              listStart={Math.max(0, (orderedRun[index] ?? 1) - 1)}
              standaloneBulletLevel={bulletLevels?.[index]}
              codeCollapsed={collapsedCode.has(index)}
              onToggleCodeCollapsed={() => toggleCode(index)}
              onToggleTodo={(item, checked) => {
                // Ticking a box from the finished document is one character of Markdown.
                const next = doc.slice();
                next[index] = setTodoChecked(block, item, checked);
                commit(next);
              }}
              onCodeLangChange={(lang) => {
                const next = doc.slice();
                next[index] = setCodeLang(block, 0, lang);
                commit(next);
              }}
            />
          </div>
        );
        };
        const style = overviewSpacing?.[layoutKeys[index]];
        return (
          <div key={index} data-markdown-block-shell data-overview-spaced={style ? "" : undefined}
            style={{ ...paragraphSpacingVariables(style), "--markdown-bullet-inset": alignWithReader ? "0px" : "2px" } as React.CSSProperties} data-markdown-title={hasFixedTitle && index === 0 ? "" : undefined}
            className="group/md-row relative"
            onPointerEnter={(event) => alignMarkdownGrip(event.currentTarget)}
            onFocusCapture={(event) => alignMarkdownGrip(event.currentTarget)}
            >
            {!(hasFixedTitle && index === 0) && <>
            <button type="button" data-markdown-add-block={index} title={t("Insert block")} aria-label={t("Insert block")}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => { event.stopPropagation(); setActions({ index, mode: "insert", anchor: event.currentTarget }); }}
              className={`absolute -left-8 top-[var(--markdown-grip-y,19px)] z-10 size-4 -translate-y-1/2 opacity-0 focus-visible:opacity-100 group-hover/md-row:opacity-100 ${EDITOR_GUTTER_BUTTON}`}>
              <Plus size={14} aria-hidden />
            </button>
            <button type="button" draggable={doc.length > 1}
              data-markdown-grip={index}
              aria-label={t("Block actions")} title={t("Drag to move. Click for actions.")}
              className={`absolute -left-4 top-[var(--markdown-grip-y,19px)] z-10 size-5 -translate-y-1/2 cursor-grab opacity-0 transition-opacity focus-visible:opacity-100 group-hover/md-row:opacity-100 active:cursor-grabbing ${EDITOR_GUTTER_BUTTON} md-block-grab-target`}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => { event.stopPropagation(); setActions({ index, mode: "actions", anchor: event.currentTarget }); }}
              onDragStart={(event) => {
                setActions(null);
                blockDrag.current = { from: index, source: emitted.current };
                if (wrapRef.current) blockDropLeft.current = blockDropLeftInset(wrapRef.current);
                setBlockDragging(true);
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("application/x-tacos-markdown-block", String(index));
              }}
              onDragEnd={finishBlockDrag}
              onKeyDown={(event) => {
                if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                event.preventDefault();
                event.stopPropagation();
                const direction = event.key === "ArrowUp" ? -1 : 1;
                const nextIndex = index + direction;
                if (nextIndex < (hasFixedTitle ? 1 : 0) || nextIndex >= doc.length) return;
                moveBlock(index, index + (direction > 0 ? 2 : -1));
                requestAnimationFrame(() => wrapRef.current?.querySelector<HTMLElement>(`[data-markdown-grip="${nextIndex}"]`)?.focus());
              }}>
              <GripVertical size={14} aria-hidden />
            </button></>}
            {dropAt === index && <div data-markdown-drop-indicator className="pointer-events-none absolute -top-0.5 inset-x-0 z-20 h-0.5 rounded bg-accent" />}
            {dropAt === doc.length && index === doc.length - 1 && <div data-markdown-drop-indicator className="pointer-events-none absolute -bottom-0.5 inset-x-0 z-20 h-0.5 rounded bg-accent" />}
            {renderBlock()}
          </div>
        );
      })}
      {blockDragging && <div
        aria-hidden
        data-markdown-block-drop-zone
        className="absolute -inset-y-1 right-0 z-20"
        style={{ left: blockDropLeft.current }}
        onDragOver={(event) => {
          const started = blockDrag.current;
          if (!started || started.source !== emitted.current) return;
          const boundary = blockDropBoundary(event.clientY);
          if (boundary === null) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDropAt(previous => previous === boundary ? previous : boundary);
        }}
        onDragLeave={() => setDropAt(null)}
        onDrop={(event) => {
          const started = blockDrag.current;
          const boundary = blockDropBoundary(event.clientY);
          event.preventDefault();
          event.stopPropagation();
          finishBlockDrag();
          if (started && started.source === emitted.current && boundary !== null) moveBlock(started.from, boundary);
        }}
      />}
      {actions && <BlockActions key={`${actions.mode}:${actions.index}`} mode={actions.mode} anchor={actions.anchor} onClose={closeBlockActions}
        testId="markdown-block-actions"
        onType={actions.mode === "insert" || (["paragraph", "heading", "list", "todo", "quote", "code"].includes(parseBlock(doc[actions.index] ?? "").kind) &&
          (!(doc[actions.index] ?? "").includes("\n") || splitMarker(doc[actions.index] ?? "").marker.kind === "code"))
          ? (turn) => applyBlockAction(actions.index, turn, actions.mode) : undefined}
        onDuplicate={() => applyBlockAction(actions.index, "duplicate", "actions")}
        onDelete={() => applyBlockAction(actions.index, "delete", "actions")} />}
      {taskDrop && ("boundary" in taskDrop
        ? <div data-task-drop-guide className="pointer-events-none absolute inset-x-0 z-20 h-0.5 rounded bg-accent" style={{ top: taskDrop.y }} />
        : <div data-task-drop-guide className="pointer-events-none absolute z-20 w-0.5 rounded bg-accent" style={{ left: taskDrop.x, top: taskDrop.y, height: taskDrop.height }} />)}
      {/* Blank space reserves geometry without turning a click into a document edit. */}
      {reserveTrailingSpace && (
        <div
          aria-hidden
          data-markdown-trailing-space
          onMouseDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            wrapRef.current?.focus({ preventScroll: true });
          }}
          className="min-h-[80px] w-full cursor-text"
        />
      )}
    </div>
  );
});
