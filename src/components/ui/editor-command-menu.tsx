"use client";

import { useLayoutEffect, useRef } from "react";
import {
  CheckSquare, Code, Heading1, Heading2, Heading3, List, ListOrdered, Minus, Quote, Type,
  type LucideIcon,
} from "lucide-react";
import { useT } from "@/components/i18n-context";
import { SuggestionMenu } from "./suggestion-menu";

export type EditorCommand = { id: string; label: string; hint: string; keywords: string; icon: LucideIcon };

export const BASIC_EDITOR_COMMANDS = [
  { id: "paragraph", label: "Text", hint: "Plain paragraph", keywords: "plain body 正文 段落 文本", icon: Type },
  { id: "heading-1", label: "Heading 1", hint: "Large section title", keywords: "h1 # title 一级 标题", icon: Heading1 },
  { id: "heading-2", label: "Heading 2", hint: "Medium section title", keywords: "h2 ## subtitle 二级 标题", icon: Heading2 },
  { id: "heading-3", label: "Heading 3", hint: "Small section title", keywords: "h3 ### 三级 标题", icon: Heading3 },
  { id: "bullet", label: "Bulleted list", hint: "Unordered items", keywords: "bullet ul dash list 无序 列表", icon: List },
  { id: "ordered", label: "Numbered list", hint: "Ordered items", keywords: "num ordered ol number list 有序 编号 列表", icon: ListOrdered },
  { id: "task", label: "To-do list", hint: "Checkable items", keywords: "todo task checkbox check 待办 任务 清单", icon: CheckSquare },
  { id: "quote", label: "Quote", hint: "Set text apart", keywords: "blockquote citation 引用", icon: Quote },
  { id: "code", label: "Code", hint: "Fenced block", keywords: "code block pre 代码", icon: Code },
  { id: "divider", label: "Divider", hint: "Visual break", keywords: "div hr line rule separator 分割线", icon: Minus },
] as const satisfies readonly EditorCommand[];

export type BasicEditorCommand = (typeof BASIC_EDITOR_COMMANDS)[number]["id"];

export function filterEditorCommands<T extends EditorCommand>(commands: T[], query: string, translate: (label: string) => string) {
  const needle = query.trim().toLowerCase();
  return commands.filter((entry) => !needle ||
    [entry.id, entry.label, entry.keywords, translate(entry.label)].some((text) => text.toLowerCase().includes(needle)));
}

export const EDITOR_GUTTER_BUTTON = "inline-flex shrink-0 items-center justify-center rounded text-faint hover:bg-elevated hover:text-text focus-visible:text-text";

export function EditorCommandMenu<T extends EditorCommand>({ items, selected, rect, context, onPick, onHover }: {
  items: T[]; selected: number; rect: () => DOMRect | null; context?: Element;
  onPick: (item: T) => void; onHover?: (index: number) => void;
}) {
  const t = useT();
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = list.current?.closest<HTMLElement>('[role="listbox"]');
    const item = list.current?.children[selected];
    if (!panel || !item) return;
    const bounds = panel.getBoundingClientRect(), row = item.getBoundingClientRect();
    // Scroll only the floating menu, never the document or its side panel.
    if (row.bottom > bounds.bottom) panel.scrollTop += row.bottom - bounds.bottom;
    else if (row.top < bounds.top) panel.scrollTop -= bounds.top - row.top;
  }, [items, selected]);
  return <SuggestionMenu rect={rect} context={context} testId="editor-block-commands">
    <div className="px-2 pb-1 pt-1.5 text-meta font-medium text-faint">{t("Basic blocks")}</div>
    <div ref={list}>
      {items.map((entry, index) => <button key={entry.id} type="button" role="option"
        data-command-index={index} data-editor-command={entry.id}
        aria-selected={index === selected}
        onMouseDown={(event) => { event.preventDefault(); onPick(entry); }}
        onMouseEnter={() => onHover?.(index)}
        className={`flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-body ${index === selected ? "bg-active text-text" : "text-muted hover:bg-surface"}`}>
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border text-muted">
          <entry.icon size={14} aria-hidden />
        </span>
        <span className="min-w-0">
          <span className="block truncate">{t(entry.label)}</span>
          <span className="block truncate text-small text-faint">{t(entry.hint)}</span>
        </span>
      </button>)}
    </div>
  </SuggestionMenu>;
}
