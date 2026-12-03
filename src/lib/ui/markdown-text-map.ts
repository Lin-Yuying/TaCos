type TextChar = { node: Text; offset: number };

export function normalizeWithMap(root: HTMLElement): {
  text: string;
  chars: TextChar[];
  // Where a glyph-only node (bullet, tick) sat in the text, so a selection that starts
  // or ends on it still maps to the nearest real character.
  glyphs: Map<Text, number>;
} {
  const chars: TextChar[] = [];
  const glyphs = new Map<Text, number>();
  let text = "";
  let atSpace = false;
  // Blocks and lines are joined by a space in the stored Markdown (a line break reads as
  // one), but the editor renders them as separate elements with no whitespace between.
  let lastLine: Element | null = null;
  const spacer = (node: Text) => {
    if (atSpace || text.length === 0) return;
    text += " ";
    chars.push({ node, offset: 0 });
    atSpace = true;
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    // List bullets and checkbox ticks are chrome, not text: the stored Markdown has no
    // character for them, so counting them here would misalign every passage after.
    if (node.parentElement?.closest("[data-md-glyph]")) {
      glyphs.set(node, text.length);
      continue;
    }
    const line = node.parentElement?.closest("[data-block-index], p, li") ?? null;
    if (lastLine && line !== lastLine) spacer(node);
    lastLine = line;
    for (let offset = 0; offset < node.data.length; offset++) {
      const char = node.data[offset];
      if (/\s/.test(char)) {
        if (!atSpace && text.length > 0) {
          text += " ";
          chars.push({ node, offset });
          atSpace = true;
        }
      } else {
        text += char;
        chars.push({ node, offset });
        atSpace = false;
      }
    }
  }
  return { text, chars, glyphs };
}

// Index in the normalized text of the first character at or after a DOM boundary —
// which is the start for a selection and the exclusive end for the same selection.
// A selection that ends exactly at the end of a text node has no char at that offset,
// so fall through to the position right after the node's last character. A boundary
// inside a glyph node (the bullet a drag starts on) lands where that node sits.
export function indexAt(
  chars: TextChar[],
  glyphs: Map<Text, number>,
  container: Node,
  offset: number
): number | null {
  let last = -1;
  for (let i = 0; i < chars.length; i++) {
    if (chars[i].node !== container) continue;
    if (chars[i].offset >= offset) return i;
    last = i;
  }
  if (last >= 0) return last + 1;
  if (container instanceof Element && offset >= 0 && offset <= container.childNodes.length) {
    const boundary = container.ownerDocument.createRange();
    boundary.setStart(container, offset);
    boundary.collapse(true);
    const after = chars.findIndex((char) => boundary.comparePoint(char.node, char.offset) >= 0);
    return after >= 0 ? after : chars.length;
  }
  return glyphs.get(container as Text) ?? null;
}


/** Read the current native selection without crossing into another editor. */
export function readMarkdownSelection(root: HTMLElement) {
  const native = root.ownerDocument.getSelection();
  if (!native || native.isCollapsed || !native.rangeCount) return null;
  const range = native.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const blockOf = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>("[data-block-index]");
  const first = blockOf(range.startContainer);
  const last = blockOf(range.endContainer);
  if (!first || !last || first.closest("[data-page-embed]") || last.closest("[data-page-embed]")) return null;
  const normalized = normalizeWithMap(root);
  const lengthAt = (map: ReturnType<typeof normalizeWithMap>, end: boolean) =>
    indexAt(map.chars, map.glyphs, end ? range.endContainer : range.startContainer, end ? range.endOffset : range.startOffset);
  const start = lengthAt(normalized, false);
  const end = lengthAt(normalized, true);
  if (start === null || end === null || end <= start) return null;
  const raw = normalized.text.slice(start, end);
  const quote = raw.trim();
  if (!quote) return null;
  const occurrence = (text: string, before: number) => {
    let count = 1;
    for (let at = text.indexOf(quote); at >= 0 && at < before; at = text.indexOf(quote, at + quote.length)) count++;
    return count;
  };
  const parts = [...root.querySelectorAll<HTMLElement>("[data-block-index]")]
    .filter((block) => range.intersectsNode(block))
    .flatMap((block) => {
      const map = normalizeWithMap(block);
      const from = block === first ? lengthAt(map, false) : 0;
      const to = block === last ? lengthAt(map, true) : map.chars.length;
      return from !== null && to !== null && to > from ? [{ block: Number(block.dataset.blockIndex), from, to }] : [];
    });
  const local = first === last ? normalizeWithMap(first) : null;
  const localAt = local ? lengthAt(local, false) : null;
  const rect = range.getBoundingClientRect();
  return { anchor: { quote, occurrence: occurrence(normalized.text, start + raw.length - raw.trimStart().length) },
    parts, x: Math.max(8, rect.left), y: Math.max(8, rect.top - 39),
    local: local && localAt !== null ? { block: Number(first.dataset.blockIndex), text: local.text,
      anchor: { quote, occurrence: occurrence(local.text, localAt + raw.length - raw.trimStart().length) } } : null,
  };
}


/** Formatting changes markup but not these visible offsets. Rebuild the exact text selection. */
export function restoreMarkdownParts(root: HTMLElement, parts: Array<{ block: number; from: number; to: number }>) {
  const first = parts[0], last = parts.at(-1);
  if (!first || !last) return;
  const startEl = root.querySelector<HTMLElement>(`[data-block-index="${first.block}"]`);
  const endEl = root.querySelector<HTMLElement>(`[data-block-index="${last.block}"]`);
  if (!startEl || !endEl) return;
  const start = normalizeWithMap(startEl).chars[first.from];
  const end = normalizeWithMap(endEl).chars[last.to - 1];
  if (!start || !end) return;
  const range = root.ownerDocument.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset + 1);
  const selection = root.ownerDocument.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}
