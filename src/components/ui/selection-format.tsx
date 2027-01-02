"use client";

import { Bold, ChevronDown, ChevronsUpDown, Code, FileCode, Italic, Link2, List, Quote, Strikethrough, Underline } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useT } from "@/components/i18n-context";
import type { OverviewBlockTurn } from "@/components/markdown-editor";
import type { PassageStyle } from "@/lib/markdown";

const MARKS = [
  ["bold", "Bold", Bold], ["italic", "Italic", Italic],
  ["strike", "Strikethrough", Strikethrough], ["underline", "Underline", Underline],
] as const;
const TURNS = {
  type: [["paragraph", "Text"], ["heading-1", "Heading 1"], ["heading-2", "Heading 2"], ["heading-3", "Heading 3"], ["heading-4", "Heading 4"]],
  lists: [["bullet", "Bulleted list"], ["ordered", "Numbered list"], ["task", "To-do list"]],
} as const;

export const SELECTION_TOOLBAR_CLASS = "flex flex-wrap items-center gap-0.5 whitespace-nowrap rounded-md border border-border bg-overlay p-0.5 text-text shadow-[0_4px_14px_rgba(0,0,0,0.16)]";

export function SelectionTool({ label, onClick, children, pressed, expanded }: {
  label: string; onClick: () => void; children: ReactNode; pressed?: boolean; expanded?: boolean;
}) {
  return <button type="button" title={label} aria-label={label} aria-pressed={pressed} aria-expanded={expanded}
    onMouseDown={(event) => event.preventDefault()} onClick={onClick}
    className={`inline-flex h-7 min-w-7 items-center justify-center gap-0.5 rounded px-1 hover:bg-elevated focus-visible:bg-elevated ${pressed || expanded ? "bg-elevated" : ""}`}>
    {children}
  </button>;
}

// All editors share the order and controls. Commands still go through the owning
// editor (Markdown or collaborative ProseMirror) and its own access checks.
export function SelectionFormatActions({ onFormat, onTurn, onLink, linkControl, active, after }: {
  onFormat: (style: PassageStyle) => void;
  onTurn: (turn: OverviewBlockTurn) => void;
  onLink?: () => void;
  linkControl?: ReactNode;
  active?: (style: PassageStyle) => boolean;
  after?: ReactNode;
}) {
  const t = useT();
  const [menu, setMenu] = useState<keyof typeof TURNS | null>(null);
  const pick = (type: keyof typeof TURNS) => setMenu((previous) => previous === type ? null : type);
  const turn = (next: OverviewBlockTurn) => { setMenu(null); onTurn(next); };
  return <>
    <SelectionTool label={t("Text style")} expanded={menu === "type"} onClick={() => pick("type")}>
      <span className="text-small">Aa</span><ChevronDown size={10} />
    </SelectionTool>
    {MARKS.map(([style, label, Icon]) => <SelectionTool key={style} label={t(label)} pressed={active?.(style) ?? false} onClick={() => onFormat(style)}><Icon size={14} /></SelectionTool>)}
    {linkControl ?? (onLink && <SelectionTool label={t("Add link")} onClick={onLink}><Link2 size={14} /></SelectionTool>)}
    <SelectionTool label={t("Quote")} onClick={() => turn("quote")}><Quote size={14} /></SelectionTool>
    <SelectionTool label={t("Collapsible section")} onClick={() => turn("toggle")}><ChevronsUpDown size={14} /></SelectionTool>
    <SelectionTool label={t("Inline code")} pressed={active?.("code") ?? false} onClick={() => onFormat("code")}><Code size={14} /></SelectionTool>
    <SelectionTool label={t("Code block")} onClick={() => turn("code")}><FileCode size={14} /></SelectionTool>
    <SelectionTool label={t("Lists")} expanded={menu === "lists"} onClick={() => pick("lists")}><List size={14} /><ChevronDown size={10} /></SelectionTool>
    {after}
    {menu && <div onKeyDown={(event) => { if (event.key === "Escape") setMenu(null); }}
      className={`absolute top-full mt-1 min-w-36 rounded-md border border-border bg-overlay p-1 shadow-lg ${menu === "type" ? "left-0" : "right-0"}`}>
      {TURNS[menu].map(([value, label]) => <button key={value} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => turn(value)}
        className="block w-full whitespace-nowrap rounded px-2 py-1 text-left text-body hover:bg-elevated focus-visible:bg-elevated">{t(label)}</button>)}
    </div>}
  </>;
}
