import type { JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { documentExtensions } from "./extensions";
import { mentionText } from "@/lib/mentions";
import { splitBlocks } from "@/lib/markdown";

type TextEncoder = {
  encodeTextForMarkdown: (text: string, node: { marks?: unknown[] }, parent?: { type?: string }) => string;
  applyMarkToContent: (mark: string, content: JSONContent[], attrs?: unknown) => JSONContent[];
};

// The stock manager writes `&` as `&amp;` for readers that decode HTML entities. The TaCos
// reader treats Markdown as text and never decodes them, so `R&D` would come back as
// `R&amp;D` after one edit. `escapeMarkdownSyntax` still runs through the original method
// on a text with no `&`, `<` or `>` to encode.
export function documentMarkdown(): MarkdownManager {
  const manager = new MarkdownManager({ extensions: documentExtensions() });
  const target = manager as unknown as TextEncoder;
  const encode = target.encodeTextForMarkdown.bind(manager);
  target.encodeTextForMarkdown = (text, node, parent) => {
    const placeholders = ["\u0001", "\u0002", "\u0003"];
    const hidden = text.replace(/&/g, placeholders[0]).replace(/</g, placeholders[1]).replace(/>/g, placeholders[2]);
    return encode(hidden, node, parent)
      .replaceAll(placeholders[0], "&")
      .replaceAll(placeholders[1], "<")
      .replaceAll(placeholders[2], ">");
  };
  // The manager marks only text, so `**@sam**` would lose its bold as a chip. It stays text,
  // and a notice still goes out because the stored words are the same.
  const applyMark = target.applyMarkToContent.bind(manager);
  target.applyMarkToContent = (mark, content, attrs) =>
    applyMark(
      mark,
      content.map((node) => (node.type === "mention" ? { type: "text", text: mentionText(String(node.attrs?.id)) } : node)),
      attrs
    );
  // Tiptap's stock document serializer emits pairs of newlines or literal
  // &nbsp; for blank paragraphs. Use the reader's single-newline spacing
  // for top-level empty paragraphs, leaving all nested rendering untouched.
  const serialize = manager.serialize.bind(manager);
  const empty = (node: JSONContent) => node.type === "paragraph" && !node.content?.length;
  manager.serialize = (root) => {
    const nodes = root?.content;
    if (root?.type !== "doc" || !nodes?.some(empty)) return serialize(root);
    let result = "";
    let gap = 0;
    let run: JSONContent[] = [];
    function append() {
      if (!run.length) return;
      if (result) result += "\n".repeat(2 + gap);
      result += serialize({ ...root, content: run }).replace(/\n+$/, "");
      run = [];
      gap = 0;
    }
    for (const node of nodes) {
      if (empty(node)) { append(); gap++; }
      else run.push(node);
    }
    append();
    return result && gap ? result + "\n".repeat(gap + 1) : result;
  };
  return manager;
}

// A list item wrapped over several source lines is one item. The manager keeps the line
// break inside its text and then loses the indent on the way out, which breaks the list.
function joinWrappedListLines(node: JSONContent, inList = false): JSONContent {
  const here = inList || node.type === "listItem" || node.type === "taskItem";
  return {
    ...node,
    ...(node.type === "text" && here && node.text ? { text: node.text.replace(/\n[ \t]*/g, " ") } : {}),
    ...(node.content ? { content: node.content.map((child) => joinWrappedListLines(child, here)) } : {}),
  };
}

export function markdownToDocument(manager: MarkdownManager, source: string): JSONContent {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  // The reader already distinguishes blank blocks from whitespace inside fences.
  // Feed only those blocks to Tiptap as its built-in empty-paragraph marker.
  splitBlocks(source, (index) => { lines[index] = "&nbsp;\n"; });
  return joinWrappedListLines(manager.parse(lines.join("\n")));
}
