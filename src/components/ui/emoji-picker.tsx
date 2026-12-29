"use client";

import { useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { ALL_EMOJI_ENTRIES, EMOJI_CATEGORIES, type EmojiEntry } from "@/lib/emojis";
import { useT } from "@/components/i18n-context";

/**
 * Shared borderless, searchable, categorized 48+ Emoji Picker panel.
 * Reused across Message Board, Task comments, Document comments, Overview comments,
 * and Project/Document icon pickers.
 */
export function EmojiPickerPanel({
  onSelect,
  onClear,
  clearLabel,
  selectedEmoji,
  testIdPrefix,
}: {
  onSelect: (emoji: string) => void;
  onClear?: () => void;
  clearLabel?: string;
  selectedEmoji?: string | null;
  testIdPrefix?: string;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState(EMOJI_CATEGORIES[0].id);
  const [hovered, setHovered] = useState<EmojiEntry | null>(null);

  const trimmed = query.trim().toLowerCase();
  const items = useMemo(() => {
    if (trimmed) {
      return ALL_EMOJI_ENTRIES.filter(
        (entry) =>
          entry.emoji.includes(trimmed) ||
          entry.label.toLowerCase().includes(trimmed) ||
          entry.keywords.toLowerCase().includes(trimmed)
      );
    }
    return EMOJI_CATEGORIES.find((cat) => cat.id === categoryId)?.items ?? EMOJI_CATEGORIES[0].items;
  }, [trimmed, categoryId]);

  return (
    <div
      className="flex w-[304px] flex-col overflow-hidden rounded-2xl bg-overlay p-2 text-text select-none"
      onClick={(event) => event.stopPropagation()}
      data-testid="emoji-picker-panel"
    >
      <div className="flex items-center gap-1.5 rounded-xl bg-surface px-2.5 py-1.5 text-small">
        <Search size={13} className="shrink-0 text-faint" aria-hidden />
        <input
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("Search emoji…")}
          aria-label={t("Search emoji…")}
          className="min-w-0 flex-1 bg-transparent text-small text-text placeholder:text-faint focus:outline-none"
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery("")}
            aria-label={t("Clear")}
            className="rounded p-0.5 text-faint hover:bg-elevated hover:text-text"
          >
            <X size={12} aria-hidden />
          </button>
        )}
      </div>

      {!trimmed && (
        <div className="mt-1.5 flex items-center gap-0.5 overflow-x-auto pb-1">
          {EMOJI_CATEGORIES.map((category) => {
            const active = category.id === categoryId;
            return (
              <button
                key={category.id}
                type="button"
                title={t(category.label)}
                aria-label={t(category.label)}
                onClick={() => setCategoryId(category.id)}
                className={`flex h-7 flex-1 items-center justify-center rounded-lg text-base transition-colors ${
                  active ? "bg-reaction-mine" : "hover:bg-surface"
                }`}
              >
                {category.icon}
              </button>
            );
          })}
        </div>
      )}

      <div className="mt-1 grid max-h-[188px] grid-cols-6 gap-1 overflow-y-auto py-0.5">
        {items.length === 0 ? (
          <p className="col-span-6 py-6 text-center text-small text-faint">{t("No matching emoji")}</p>
        ) : (
          items.map((entry) => {
            const active = selectedEmoji === entry.emoji;
            return (
              <button
                key={entry.emoji}
                type="button"
                title={t(entry.label)}
                aria-label={t(entry.label)}
                data-testid={testIdPrefix ? `${testIdPrefix}-${entry.emoji}` : undefined}
                onMouseEnter={() => setHovered(entry)}
                onMouseLeave={() => setHovered((cur) => (cur?.emoji === entry.emoji ? null : cur))}
                onClick={() => onSelect(entry.emoji)}
                className={`grid h-9 w-full place-items-center rounded-xl text-title transition-transform duration-150 ease-out hover:scale-125 hover:bg-surface active:scale-95 ${
                  active ? "bg-reaction-mine" : ""
                }`}
              >
                {entry.emoji}
              </button>
            );
          })
        )}
      </div>

      <div className="mt-1.5 flex h-7 items-center justify-between border-t border-border-soft px-1 pt-1 text-caption text-faint">
        {hovered ? (
          <span className="flex min-w-0 items-center gap-1.5 truncate text-muted">
            <span className="text-base leading-none">{hovered.emoji}</span>
            <span className="truncate font-medium">{t(hovered.label)}</span>
          </span>
        ) : (
          <span className="truncate">{t(EMOJI_CATEGORIES.find((c) => c.id === categoryId)?.label ?? "Collaboration")}</span>
        )}
        {onClear && (
          <button
            type="button"
            onClick={onClear}
            className="shrink-0 rounded-md px-1.5 py-0.5 text-caption text-muted transition-colors hover:bg-elevated hover:text-text"
          >
            {clearLabel ?? t("Remove")}
          </button>
        )}
      </div>
    </div>
  );
}
