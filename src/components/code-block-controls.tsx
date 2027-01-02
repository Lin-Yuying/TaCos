"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import { Check, ChevronDown, ChevronRight, Copy, ListOrdered } from "lucide-react";
import { tokenize, type CodeToken } from "@/lib/code-highlight";
import { FadedPreview } from "@/components/ui/faded-preview";
import { useT } from "@/components/i18n-context";

// The languages a fence may carry. The ids stay word-only because the Markdown
// parser reads the info string with `^```(\w*)`.
export const CODE_LANGUAGES: { id: string; label: string }[] = [
  { id: "", label: "plain text" },
  { id: "python", label: "Python" },
  { id: "bash", label: "Bash" },
  { id: "shell", label: "Shell" },
  { id: "javascript", label: "JavaScript" },
  { id: "typescript", label: "TypeScript" },
  { id: "jsx", label: "JSX" },
  { id: "tsx", label: "TSX" },
  { id: "json", label: "JSON" },
  { id: "sql", label: "SQL" },
  { id: "yaml", label: "YAML" },
  { id: "html", label: "HTML" },
  { id: "css", label: "CSS" },
  { id: "markdown", label: "Markdown" },
  { id: "go", label: "Go" },
  { id: "rust", label: "Rust" },
  { id: "java", label: "Java" },
  { id: "kotlin", label: "Kotlin" },
  { id: "swift", label: "Swift" },
  { id: "ruby", label: "Ruby" },
  { id: "php", label: "PHP" },
  { id: "c", label: "C" },
  { id: "cpp", label: "C++" },
  { id: "csharp", label: "C#" },
  { id: "lua", label: "Lua" },
  { id: "r", label: "R" },
  { id: "diff", label: "Diff" },
  { id: "graphql", label: "GraphQL" },
  { id: "dockerfile", label: "Dockerfile" },
  { id: "ini", label: "INI" },
  { id: "toml", label: "TOML" },
  { id: "xml", label: "XML" },
];

// Fences written by other tools (```js, ```py) keep their own spelling in the source;
// only the label is normalized.
const LANGUAGE_ALIASES: Record<string, string> = {
  js: "JavaScript",
  ts: "TypeScript",
  py: "Python",
  rb: "Ruby",
  sh: "Shell",
  zsh: "Shell",
  yml: "YAML",
  plaintext: "plain text",
  text: "plain text",
  txt: "plain text",
};

export function languageLabel(lang: string): string {
  if (!lang) return "plain text";
  const known = CODE_LANGUAGES.find((entry) => entry.id === lang);
  return known ? known.label : (LANGUAGE_ALIASES[lang] ?? lang);
}

// Line numbers are a reading preference, not document content: they stay out of the
// Markdown source so the importer and the API keep seeing the same fence. One store for
// the whole page keeps a toggle in one block in step with every other block, including
// the block that is currently open for editing.
const LINE_NUMBERS_KEY = "tacos.code.lineNumbers";

let lineNumbers: boolean | null = null;
const prefListeners = new Set<() => void>();

function readLineNumbers(): boolean {
  try {
    return window.localStorage.getItem(LINE_NUMBERS_KEY) !== "0";
  } catch {
    return true;
  }
}

function lineNumbersSnapshot(): boolean {
  if (lineNumbers === null) lineNumbers = readLineNumbers();
  return lineNumbers;
}

function subscribeLineNumbers(listener: () => void) {
  prefListeners.add(listener);
  return () => {
    prefListeners.delete(listener);
  };
}

export function setLineNumbers(next: boolean) {
  lineNumbers = next;
  try {
    window.localStorage.setItem(LINE_NUMBERS_KEY, next ? "1" : "0");
  } catch {
    // A blocked localStorage only costs the remembered choice.
  }
  for (const listener of prefListeners) listener();
}

export function useLineNumbers(): boolean {
  return useSyncExternalStore(subscribeLineNumbers, lineNumbersSnapshot, () => true);
}

// Colours only — no weight or style — because the editor draws this text in the ghost
// layer underneath a transparent textarea, and any metric change would move the caret.
const TOKEN_CLASS: Record<Exclude<CodeToken["kind"], "plain">, string> = {
  keyword: "text-code-keyword",
  builtin: "text-code-builtin",
  string: "text-code-string",
  number: "text-code-number",
  comment: "text-code-comment",
};

export function CodeTokens({ tokens }: { tokens: CodeToken[] }) {
  return (
    <>
      {tokens.map((token, i) =>
        token.kind === "plain" ? (
          <span key={i}>{token.text}</span>
        ) : (
          <span key={i} className={TOKEN_CLASS[token.kind]}>
            {token.text}
          </span>
        ),
      )}
    </>
  );
}

/** The header's copy control. Always on screen, in both the read and the edit header. */
export function CodeCopyButton({ code }: { code: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const reset = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (reset.current) clearTimeout(reset.current); }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      if (reset.current) clearTimeout(reset.current);
      reset.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      // A denied clipboard only costs the shortcut; the text stays selectable.
    }
  };
  return (
    <button
      type="button"
      // Reading the code is not opening the block, and copying must not blur an open line.
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onClick={(event) => {
        event.stopPropagation();
        void copy();
      }}
      title={t(copied ? "Copied" : "Copy code")}
      aria-label={t(copied ? "Copied" : "Copy code")}
      data-code-copied={copied ? "" : undefined}
      className={`inline-flex size-5 items-center justify-center rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring max-[600px]:size-8 ${copied ? "text-control-accent" : "text-faint hover:bg-elevated hover:text-text"}`}
    >
      {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
    </button>
  );
}

/** Folds the code away so a long block leaves room for the text around it. */
export function CodeCollapseButton({
  collapsed,
  onToggle,
}: {
  collapsed: boolean;
  onToggle: () => void;
}) {
  const t = useT();
  const label = collapsed ? t("Expand code") : t("Collapse code");
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-expanded={!collapsed}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className="flex h-5 w-5 items-center justify-center rounded text-faint transition-colors hover:bg-elevated hover:text-text max-[600px]:size-8"
    >
      {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
    </button>
  );
}

function useOutsideClose(open: boolean, ref: RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Node && ref.current?.contains(target)) return;
      close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, ref, close]);
}

/**
 * The fence's language. Without `onChange` this is just the label the header has always
 * shown; with it, the label opens a Notion-style picker.
 */
export function CodeLanguageMenu({
  lang,
  onChange,
}: {
  lang: string;
  onChange?: (lang: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  useOutsideClose(open, rootRef, () => setOpen(false));

  const label = languageLabel(lang);
  if (!onChange) return <span className="font-mono text-meta text-faint">{label}</span>;

  // A code block opens for editing on a plain click, and in edit mode a mousedown
  // outside the textarea would blur — and so close — the line. The picker is neither.
  const keep = (event: ReactMouseEvent) => event.stopPropagation();
  return (
    <div ref={rootRef} className="relative" onMouseDown={keep} onClick={keep}>
      <button
        type="button"
        title={t("Change language")}
        aria-haspopup="menu"
        aria-expanded={open}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((value) => !value)}
        className={`group/lang flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-meta text-faint transition-colors hover:bg-elevated hover:text-text max-[600px]:h-8 max-[600px]:px-2 ${
          open ? "bg-elevated text-text" : ""
        }`}
      >
        {label}
        <ChevronDown
          size={10}
          className={open ? "" : "opacity-0 transition-opacity group-hover/lang:opacity-100"}
        />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-30 mt-1 max-h-60 w-44 overflow-y-auto rounded-lg border border-border bg-overlay p-1 shadow-lg shadow-black/10"
        >
          {CODE_LANGUAGES.map((option) => (
            <button
              key={option.id || "plain"}
              type="button"
              role="menuitemradio"
              aria-checked={option.id === lang}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setOpen(false);
                onChange(option.id);
              }}
              className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-small hover:bg-elevated"
            >
              <span className="truncate">{option.label}</span>
              {option.id === lang ? <Check size={11} className="shrink-0 text-accent" /> : null}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** One click for one preference. Keep focus in the open code editor. */
export function CodeLineNumbersButton() {
  const t = useT();
  const showNumbers = useLineNumbers();
  return <button type="button" data-code-line-numbers
    aria-label={t("Show line numbers")} aria-pressed={showNumbers}
    title={t(showNumbers ? "Hide line numbers" : "Show line numbers")}
    onMouseDown={(event) => event.preventDefault()}
    onClick={() => setLineNumbers(!showNumbers)}
    className={`inline-flex size-5 items-center justify-center rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring max-[600px]:size-8 ${showNumbers
      ? "bg-elevated text-text" : "text-faint hover:bg-elevated hover:text-text"}`}>
    <ListOrdered size={13} aria-hidden />
  </button>;
}

export function codeCardFrame(collapsed: boolean) {
  return collapsed
    ? "group/code my-2 min-w-0 rounded-lg border border-border bg-surface"
    : "group/code my-2 rounded-lg border border-border bg-surface";
}

export function CodeFoldPreview({ code, lang }: { code: string; lang: string }) {
  // Keep highlighting work bounded even when the entire file remains copyable.
  const tokens = useMemo(() => tokenize(code.slice(0, 8192).split("\n").slice(0, 8).join("\n"), lang), [code, lang]);
  if (!code.trim()) return null;
  return <div data-code-preview contentEditable={false} className="select-none">
    <FadedPreview folded height={56}>
      <div className="whitespace-pre-wrap break-words px-3 pb-1 pt-1 font-mono text-small leading-relaxed text-text">
        <CodeTokens tokens={tokens} />
      </div>
    </FadedPreview>
  </div>;
}

/** Stable header for a fenced code block, both in reading and editing mode. */
export function CodeCardToolbar({ lang, code, collapsed, onToggle, onLanguageChange }: {
  lang: string; code: string; collapsed: boolean;
  onToggle: () => void; onLanguageChange?: (lang: string) => void;
}) {
  const t = useT();
  if (collapsed) {
    const count = code ? code.split("\n").length : 0;
    return <div data-code-card-toolbar contentEditable={false} data-code-summary
      onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}
      className="flex h-7 min-w-0 items-center justify-between gap-1 px-1 pr-1.5 max-[600px]:h-9">
      <button type="button" aria-label={t("Expand code")} title={t("Expand code")} aria-expanded={false}
        onMouseDown={(event) => event.preventDefault()} onClick={onToggle}
        className="inline-flex h-6 min-w-0 items-center gap-1 rounded px-1 text-small text-muted hover:bg-elevated hover:text-text max-[600px]:h-8">
        <ChevronRight size={12} className="shrink-0" aria-hidden />
        <span className="min-w-0 truncate font-mono text-meta">{t(languageLabel(lang))}</span>
        <span aria-hidden="true" className="text-faint">·</span>
        <span className="shrink-0 whitespace-nowrap text-caption tabular-nums text-faint">{t(count === 1 ? "{count} line" : "{count} lines", { count })}</span>
      </button>
      <CodeCopyButton code={code} />
    </div>;
  }
  return <div data-code-card-toolbar contentEditable={false}
    onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}
    className="flex h-7 items-center gap-1 border-b border-border/70 px-1 max-[600px]:h-9">
    <CodeCollapseButton collapsed={collapsed} onToggle={onToggle} />
    <div className="ml-auto flex items-center gap-1">
      <CodeLanguageMenu lang={lang} onChange={onLanguageChange} />
      <CodeLineNumbersButton />
      <CodeCopyButton code={code} />
    </div>
  </div>;
}
