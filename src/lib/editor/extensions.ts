import { imagePreviewUrl } from "@/lib/image-preview-url";
import {
  Extension,
  Node,
  wrappingInputRule,
  createBlockMarkdownSpec,
  mergeAttributes,
  type AnyExtension,
  type MarkdownLexerConfiguration,
  type MarkdownToken,
} from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Color from "@tiptap/extension-color";
import { TextStyle } from "@tiptap/extension-text-style";
import { Details, DetailsContent, DetailsSummary } from "@tiptap/extension-details";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { documentLowlight } from "@/lib/editor/lowlight";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Table, TableCell, TableHeader, TableRow, renderTableToMarkdown } from "@tiptap/extension-table";
import Image from "@tiptap/extension-image";
import Mention from "@tiptap/extension-mention";
import { deleteSelectedImage, DOC_IMAGE_CLASS } from "@/lib/editor/doc-image";
import { documentColor, pageReferenceAt, pageReferenceMarkdown } from "@/lib/markdown";
import { mentionText } from "@/lib/mentions";

export function safeEditorImageSrc(raw: string | null | undefined): string | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return null;
  if (/^\/api\/files\/[\w-]+(?:\?preview=1)?$/.test(value)) return value;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.toString();
  } catch {
    return null;
  }
  return null;
}

const MAX_BLOCK_DEPTH = 16;

const DocumentImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      src: {
        default: null,
        parseHTML: (element) =>
          safeEditorImageSrc(element.getAttribute("src")) ??
          safeEditorImageSrc(element.getAttribute("data-original-src")),
      },
    };
  },
  renderHTML({ HTMLAttributes }) {
    const safeSrc = safeEditorImageSrc(String(HTMLAttributes.src ?? ""));
    if (!safeSrc) return ["img", mergeAttributes(this.options.HTMLAttributes, { alt: String(HTMLAttributes.alt ?? ""), loading: "lazy", decoding: "async", referrerpolicy: "no-referrer" })];
    return ["img", mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, { src: imagePreviewUrl(safeSrc), "data-original-src": safeSrc, loading: "lazy", decoding: "async", referrerpolicy: "no-referrer" })];
  },
  // The original file is downloaded from the editor's right-click menu, so the image carries
  // its original address instead of a link under every picture.
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("span");
      const image = document.createElement("img");
      dom.contentEditable = "false";
      dom.className = "block";
      image.className = DOC_IMAGE_CLASS;
      image.loading = "lazy";
      image.decoding = "async";
      image.referrerPolicy = "no-referrer";
      const paint = (value: typeof node) => {
        const safeSrc = safeEditorImageSrc(String(value.attrs.src ?? ""));
        if (safeSrc) {
          image.src = imagePreviewUrl(safeSrc);
          image.dataset.originalSrc = safeSrc;
        } else {
          image.removeAttribute("src");
          delete image.dataset.originalSrc;
        }
        image.alt = String(value.attrs.alt ?? "");
        if (value.attrs.title) image.title = String(value.attrs.title);
      };
      paint(node);
      dom.append(image);
      return {
        dom,
        update(next) {
          if (next.type !== node.type) return false;
          paint(next);
          return true;
        },
      };
    };
  },
  addKeyboardShortcuts() {
    return {
      Backspace: ({ editor }) => deleteSelectedImage(editor.state, (tr) => editor.view.dispatch(tr)),
      Delete: ({ editor }) => deleteSelectedImage(editor.state, (tr) => editor.view.dispatch(tr)),
    };
  },
}).configure({ HTMLAttributes: { class: DOC_IMAGE_CLASS } });

// Stored documents stay Markdown. These nodes carry the three things TaCos adds to it,
// so `[[page]]`, `![[page]]` and `[PROJ-1](issue:id)` come back from the editor unchanged.

// A toggle is a details block. The summary stays on the opening line, and `{open}` records
// that the section is expanded. A callout is the same kind of fence with no summary.
function takeFence(src: string, name: string): { raw: string; header: string; body: string } | undefined {
  const opening = new RegExp(`^:::${name}([^\\n]*)\\n`).exec(src);
  if (!opening) return undefined;
  const rest = src.slice(opening[0].length);
  const lines = rest.split("\n");
  let depth = 1;
  let close = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^:::(?:toggle|callout)\b/.test(lines[i])) {
      depth += 1;
      if (depth > MAX_BLOCK_DEPTH) return undefined;
    } else if (/^:::\s*$/.test(lines[i])) {
      depth -= 1;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close < 0) return undefined;
  const consumed = lines.slice(0, close + 1).join("\n");
  let end = opening[0].length + consumed.length;
  if (src[end] === "\n") end += 1;
  return { raw: src.slice(0, end), header: opening[1], body: lines.slice(0, close).join("\n") };
}

function toggleHeader(header: string): { open: boolean; summary: string } {
  const trimmed = header.trim();
  const open = /^\{open\}(?:\s|$)/.test(trimmed);
  return { open, summary: (open ? trimmed.replace(/^\{open\}\s*/, "") : trimmed).trim() };
}

const DocToggle = Details.extend({
  markdownTokenName: "details",
  markdownTokenizer: {
    name: "details",
    level: "block",
    start: (src: string) => src.indexOf(":::toggle"),
    tokenize: (src: string, _tokens: MarkdownToken[], lexer: MarkdownLexerConfiguration) => {
      const taken = takeFence(src, "toggle");
      if (!taken) return undefined;
      const { open, summary } = toggleHeader(taken.header);
      const tokens = taken.body.trim() ? lexer.blockTokens(taken.body) : [];
      for (const token of tokens) {
        if (token.text && (!token.tokens || token.tokens.length === 0)) token.tokens = lexer.inlineTokens(token.text);
      }
      return { type: "details", raw: taken.raw, open, summary, tokens };
    },
  },
  parseMarkdown: (token, helpers) => {
    const tokenize = helpers.tokenizeInline;
    const summary = helpers.parseInline(tokenize ? tokenize(String(token.summary ?? "")) : []);
    const body = helpers.parseChildren(token.tokens || []);
    return helpers.createNode("details", { open: Boolean(token.open) }, [
      helpers.createNode("detailsSummary", undefined, summary),
      helpers.createNode("detailsContent", undefined, body.length > 0 ? body : [helpers.createNode("paragraph")]),
    ]);
  },
  renderMarkdown: (node, helpers) => {
    const [summary, content] = node.content ?? [];
    const title = helpers.renderChildren(summary?.content ?? []).replace(/\n/g, " ").trim();
    const body = helpers.renderChildren(content?.content ?? [], "\n\n").trim();
    const flag = node.attrs?.open ? " {open}" : "";
    const head = title ? `:::toggle${flag} ${title}` : `:::toggle${flag}`;
    return body ? `${head}\n\n${body}\n\n:::` : `${head}\n\n:::`;
  },
}).configure({ persist: true });

const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  parseHTML: () => [{ tag: "aside[data-callout]" }],
  renderHTML: ({ HTMLAttributes }) => ["aside", mergeAttributes(HTMLAttributes, { "data-callout": "" }), 0],
  ...createBlockMarkdownSpec({ nodeName: "callout" }),
});

// A text color is stored as `{color:#rrggbb}…{/color}`. The mark renders a CSS color in the
// editor, and this syntax is what gets written so the page stays Markdown.
const DocTextStyle = TextStyle.extend({
  priority: 200,
  markdownTokenName: "textColor",
  markdownTokenizer: {
    name: "textColor",
    level: "inline",
    start: (src: string) => src.indexOf("{color:"),
    tokenize: (src: string) => {
      if (!src.startsWith("{color:")) return undefined;
      const closeBrace = src.indexOf("}", 7);
      if (closeBrace < 0 || closeBrace > 14) return undefined;
      const color = documentColor(src.slice(7, closeBrace));
      if (!color) return undefined;
      const end = src.indexOf("{/color}", closeBrace + 1);
      const nl = src.indexOf("\n", closeBrace + 1);
      if (end < 0 || (nl >= 0 && nl < end)) return undefined;
      return { type: "textColor", raw: src.slice(0, end + 8), text: src.slice(closeBrace + 1, end), color };
    },
  },
  parseMarkdown: (token, helpers) => {
    const color = documentColor(String(token.color ?? ""));
    if (!color) return helpers.createTextNode(String(token.raw ?? token.text ?? ""));
    const tokenize = helpers.tokenizeInline;
    const inner = helpers.parseInline(tokenize ? tokenize(String(token.text ?? "")) : []);
    return helpers.applyMark("textStyle", inner.length > 0 ? inner : [helpers.createTextNode("")], { color });
  },
  renderMarkdown: (node, helpers) => {
    const color = documentColor(String(node.attrs?.color ?? ""));
    const inner = helpers.renderChildren(node);
    return color ? `{color:${color}}${inner}{/color}` : inner;
  },
});

export const PageRef = Node.create({
  name: "pageRef",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({ title: { default: "" }, pageId: { default: null } }),
  parseHTML: () => [{ tag: "a[data-page-ref]" }],
  renderHTML: ({ node, HTMLAttributes }) => [
    "a",
    mergeAttributes(HTMLAttributes, { "data-page-ref": node.attrs.pageId ?? node.attrs.title }),
    node.attrs.title,
  ],
  markdownTokenName: "pageRef",
  markdownTokenizer: {
    name: "pageRef",
    level: "inline",
    start: (src: string) => src.indexOf("[["),
    tokenize: (src: string) => {
      const reference = pageReferenceAt(src, 0);
      if (!reference || reference.embed) return undefined;
      return { type: "pageRef", raw: reference.raw, title: reference.title, pageId: reference.pageId };
    },
  },
  parseMarkdown: (token) => ({
    type: "pageRef",
    attrs: { title: token.title, pageId: token.pageId ?? null },
  }),
  renderMarkdown: (node) => pageReferenceMarkdown(String(node.attrs?.title ?? ""), node.attrs?.pageId ?? undefined),
});

export const IssueRef = Node.create({
  name: "issueRef",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({ label: { default: "" }, issueId: { default: "" } }),
  parseHTML: () => [{ tag: "a[data-issue-ref]" }],
  renderHTML: ({ node, HTMLAttributes }) => [
    "a",
    mergeAttributes(HTMLAttributes, { "data-issue-ref": node.attrs.issueId }),
    node.attrs.label,
  ],
  markdownTokenName: "issueRef",
  markdownTokenizer: {
    name: "issueRef",
    level: "inline",
    start: (src: string) => src.indexOf("]("),
    tokenize: (src: string) => {
      const match = /^\[([^\]\n]+)\]\(issue:([^)\s]+)\)/.exec(src);
      if (!match) return undefined;
      return { type: "issueRef", raw: match[0], label: match[1], issueId: match[2] };
    },
  },
  parseMarkdown: (token) => ({
    type: "issueRef",
    attrs: { label: token.label, issueId: token.issueId },
  }),
  renderMarkdown: (node) => {
    const label = String(node.attrs?.label ?? "").replace(/([\[\]\\])/g, "\\$1");
    const issueId = String(node.attrs?.issueId ?? "").replace(/([()\\\s])/g, "");
    return `[${label}](issue:${issueId})`;
  },
});

export const PageEmbed = Node.create({
  name: "pageEmbed",
  group: "block",
  atom: true,
  addAttributes: () => ({ title: { default: "" }, pageId: { default: null } }),
  parseHTML: () => [{ tag: "div[data-page-embed]" }],
  renderHTML: ({ node, HTMLAttributes }) => [
    "div",
    mergeAttributes(HTMLAttributes, { "data-page-embed": node.attrs.pageId ?? node.attrs.title }),
    node.attrs.title,
  ],
  markdownTokenName: "pageEmbed",
  markdownTokenizer: {
    name: "pageEmbed",
    level: "block",
    start: (src: string) => src.indexOf("![["),
    tokenize: (src: string) => {
      const reference = pageReferenceAt(src, 0);
      if (!reference?.embed) return undefined;
      const tail = src.slice(reference.end);
      if (!/^[ \t]*(?:\n|$)/.test(tail)) return undefined;
      return {
        type: "pageEmbed",
        raw: src.slice(0, reference.end) + (/^[ \t]*(?:\n|$)/.exec(tail)?.[0] ?? ""),
        title: reference.title,
        pageId: reference.pageId,
      };
    },
  },
  parseMarkdown: (token) => ({
    type: "pageEmbed",
    attrs: { title: token.title, pageId: token.pageId ?? null },
  }),
  renderMarkdown: (node) => pageReferenceMarkdown(String(node.attrs?.title ?? ""), node.attrs?.pageId ?? undefined, true),
});

// The stored form is plain `@username` or `@[any other name]`, the same words a comment uses,
// so anything reading the Markdown sees who is meant. An address such as a@b.com stays text.
const MENTION_BOUNDARY = /[A-Za-z0-9_.+\-/@]/;

export const DocMention = Mention.extend({
  markdownTokenName: "docMention",
  markdownTokenizer: {
    name: "docMention",
    level: "inline",
    start: (src: string) => {
      for (let at = src.indexOf("@"); at !== -1; at = src.indexOf("@", at + 1)) {
        if (at === 0 || !MENTION_BOUNDARY.test(src[at - 1])) return at;
      }
      return -1;
    },
    tokenize: (src: string, tokens: Array<{ raw?: string }>) => {
      const before = tokens?.at(-1)?.raw?.at(-1);
      if (before && MENTION_BOUNDARY.test(before)) return undefined;
      const match = /^@(?:\[([^\]\n]+)\]|([A-Za-z0-9][A-Za-z0-9_.-]*[A-Za-z0-9_]|[A-Za-z0-9]))/.exec(src);
      if (!match) return undefined;
      return { type: "docMention", raw: match[0], username: match[1] ?? match[2] };
    },
  },
  parseMarkdown: (token) => ({ type: "mention", attrs: { id: token.username, label: null } }),
  renderMarkdown: (node) => mentionText(String(node.attrs?.id)),
}).configure({ HTMLAttributes: { class: "doc-mention", "data-testid": "mention-chip" } });

// The stock rules cover #, lists and conventional Markdown quotes. Match the
// textarea editor's Notion shorthand without changing either storage format.
const NotionQuote = Extension.create({
  name: "notionQuoteInput",
  addInputRules() {
    return [wrappingInputRule({ find: /^\s*" $/, type: this.editor.schema.nodes.blockquote })];
  },
});
const NotionTaskItem = TaskItem.extend({
  addInputRules() {
    return [
      wrappingInputRule({
        find: /^\s*\[([ xX]?)\]$/,
        type: this.type,
        getAttributes: (match) => ({ checked: match[1].toLowerCase() === "x" }),
      }),
      ...(this.parent?.() ?? []),
    ];
  },
});

export function documentExtensions(
  options: { sharedHistory?: boolean; mention?: AnyExtension; embed?: AnyExtension; pageRef?: AnyExtension; codeBlock?: AnyExtension } = {}
): AnyExtension[] {
  return [
    options.mention ?? DocMention,
    DocTextStyle,
    Color,
    StarterKit.configure({
      link: { openOnClick: false, autolink: true },
      codeBlock: false,
      // A shared document undoes through its own history, one person's changes at a time.
      ...(options.sharedHistory ? { undoRedo: false as const } : {}),
    }),
    options.codeBlock ?? CodeBlockLowlight.configure({ lowlight: documentLowlight, defaultLanguage: null }),
    TaskList,
    NotionTaskItem.configure({ nested: true }),
    NotionQuote,
    // The stock table writes a leading blank line, which the reader takes as an empty block.
    // Inside a list item that blank line has to stay: a table cannot interrupt the item's
    // text, so without it the next parse reads the table as plain text.
    Table.extend({
      renderMarkdown: (node, helpers, context) => {
        const table = renderTableToMarkdown(node, helpers).trim();
        return context?.parentType === "listItem" || context?.parentType === "taskItem" ? `\n${table}` : table;
      },
    }),
    TableRow,
    TableHeader,
    TableCell,
    DocumentImage,
    DocToggle,
    DetailsSummary,
    DetailsContent,
    Callout,
    options.pageRef ?? PageRef,
    IssueRef,
    options.embed ?? PageEmbed,
  ];
}
