"use client";

import { useState, type CSSProperties } from "react";
import { SmilePlus } from "lucide-react";
import { Menu } from "@/components/menu";
import { EmojiPickerPanel } from "@/components/ui/emoji-picker";
import { emojiLabel, formatReactorNames, QUICK_REACTIONS, type ReactionSummary } from "@/lib/emojis";
import { useLocale, useT } from "@/components/i18n-context";

const SPARK_VECTORS: ReadonlyArray<[number, number, string]> = [
  [-14, -12, "#245bdb"],
  [0, -16, "#4cb782"],
  [14, -12, "#f2994a"],
  [-15, 6, "#8b5cf6"],
  [15, 6, "#ec4899"],
  [0, 14, "#3b82f6"],
];

/**
 * Hover/toolbar trigger with quick-5 emoji strip + full 48+ searchable EmojiPickerPanel.
 * Reused across Message Board, Task comments, Document comments, and Overview comments.
 */
export function ReactionPickerTrigger({
  onToggle,
  disabled,
  triggerTestId,
  itemTestIdPrefix,
  showQuickStrip = true,
  align = "right",
  compact = false,
}: {
  onToggle: (emoji: string) => void;
  disabled?: boolean;
  triggerTestId?: string;
  itemTestIdPrefix?: string;
  showQuickStrip?: boolean;
  align?: "left" | "right";
  compact?: boolean;
}) {
  const t = useT();
  const pick = (emoji: string, close: () => void) => {
    close();
    if (!disabled) onToggle(emoji);
  };
  return (
    <span className="inline-flex items-center gap-0.5" onClick={(event) => event.stopPropagation()}>
      {showQuickStrip && !compact && QUICK_REACTIONS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          disabled={disabled}
          title={t(emojiLabel(emoji))}
          aria-label={t(emojiLabel(emoji))}
          data-testid={itemTestIdPrefix ? `${itemTestIdPrefix}-${emoji}` : undefined}
          onClick={() => onToggle(emoji)}
          className="grid size-6 place-items-center rounded-md text-body leading-none transition-transform duration-150 hover:scale-125 hover:bg-elevated active:scale-95 disabled:opacity-50"
        >
          {emoji}
        </button>
      ))}
      <Menu
        width={304}
        align={align}
        trigger={
          <span
            className="inline-flex items-center justify-center rounded p-1"
            title={t("React")}
            aria-label={t("React")}
            data-testid={triggerTestId}
          >
            <SmilePlus size={13} aria-hidden />
          </span>
        }
        triggerClassName="rounded-md p-0.5 text-faint transition-colors hover:bg-elevated hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        {(close) => (
          <EmojiPickerPanel
            testIdPrefix={itemTestIdPrefix}
            onSelect={(emoji) => pick(emoji, close)}
          />
        )}
      </Menu>
    </span>
  );
}

/**
 * Feishu / Lark-style borderless inline-names reaction capsules:
 *   [ ✅ | Alex Chen, 文献审查官, 订阅补漏手 ]
 * Zero black borders; soft neutral/blue wash; Discord-smooth spring pop + spark burst + hover roster.
 */
export function ReactionBar({
  reactions,
  onToggle,
  disabled,
  compact = false,
  showAddButton = true,
  summaryTestId,
  itemTestIdPrefix,
  className = "",
}: {
  reactions: ReactionSummary[];
  onToggle: (emoji: string) => void;
  disabled?: boolean;
  compact?: boolean;
  showAddButton?: boolean;
  summaryTestId?: string;
  itemTestIdPrefix?: string;
  className?: string;
}) {
  const t = useT();
  const locale = useLocale();
  const [bursting, setBursting] = useState<string | null>(null);
  const [hoveredEmoji, setHoveredEmoji] = useState<string | null>(null);

  if (reactions.length === 0) return null;

  function trigger(reaction: ReactionSummary) {
    if (disabled) return;
    if (!reaction.mine) {
      setBursting(reaction.emoji);
      setTimeout(() => setBursting((current) => (current === reaction.emoji ? null : current)), 480);
    }
    onToggle(reaction.emoji);
  }

  return (
    <div
      className={`mt-1.5 flex flex-wrap items-center gap-1.5 ${className}`}
      data-testid={summaryTestId}
      onClick={(event) => event.stopPropagation()}
    >
      {reactions.map((reaction) => {
        const namesText = formatReactorNames(reaction.users, {
          maxInline: compact ? 2 : 4,
          locale,
        });
        const fullRoster = reaction.users.map((u) => u.name).join(", ");
        const isBurst = bursting === reaction.emoji;
        return (
          <div
            key={reaction.emoji}
            className="relative inline-flex"
            onMouseEnter={() => setHoveredEmoji(reaction.emoji)}
            onMouseLeave={() => setHoveredEmoji((current) => (current === reaction.emoji ? null : current))}
          >
            <button
              type="button"
              disabled={disabled}
              aria-pressed={reaction.mine}
              aria-label={`${t(emojiLabel(reaction.emoji))}: ${fullRoster || reaction.count}`}
              onClick={() => trigger(reaction)}
              className={`group/pill relative inline-flex h-[26px] max-w-full items-center gap-1.5 rounded-full px-2.5 text-caption transition-[background-color,color,transform] duration-150 ease-out active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-60 ${
                reaction.mine
                  ? "bg-reaction-mine font-medium text-reaction-mine-text hover:bg-reaction-mine-hover"
                  : "bg-reaction-idle text-[#373c43] hover:bg-reaction-idle-hover"
              } ${isBurst ? "tacos-rx-pop" : ""}`}
            >
              <span className={`text-body leading-none ${isBurst ? "tacos-rx-wiggle" : ""}`}>{reaction.emoji}</span>
              <span aria-hidden className="h-3 w-px shrink-0 bg-current opacity-20" />
              <span className="tacos-rx-name-in max-w-[260px] truncate text-caption leading-[1.36] tabular-nums">
                {namesText || reaction.count}
              </span>
              {isBurst && (
                <span aria-hidden className="pointer-events-none absolute left-3.5 top-1/2">
                  {SPARK_VECTORS.map(([dx, dy, color], idx) => (
                    <span
                      key={idx}
                      className="tacos-rx-spark absolute size-1.5 rounded-full"
                      style={
                        {
                          backgroundColor: color,
                          "--rx-dx": `${dx}px`,
                          "--rx-dy": `${dy}px`,
                        } as CSSProperties
                      }
                    />
                  ))}
                </span>
              )}
            </button>

            {hoveredEmoji === reaction.emoji && reaction.users.length > 0 && (
              <div
                role="tooltip"
                className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-1.5 flex w-max max-w-[240px] -translate-x-1/2 items-center gap-2 rounded-xl bg-[#1f2329] px-2.5 py-1.5 text-caption text-white shadow-lg"
              >
                <span className="shrink-0 text-title leading-none">{reaction.emoji}</span>
                <div className="min-w-0">
                  <div className="break-words text-pretty leading-snug text-white/95">{fullRoster}</div>
                  <div className="text-caption text-white/60">
                    {t(reaction.mine ? "Click to remove" : "Click to react")}
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {showAddButton && (
        <Menu
          width={304}
          align="left"
          trigger={
            <span
              className="inline-flex h-[26px] items-center gap-0.5 rounded-full bg-reaction-idle px-2 text-muted transition-colors hover:bg-reaction-idle-hover hover:text-text"
              title={t("Add reaction")}
              aria-label={t("Add reaction")}
            >
              <SmilePlus size={13} aria-hidden />
            </span>
          }
          triggerClassName="inline-flex rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          {(close) => (
            <EmojiPickerPanel
              testIdPrefix={itemTestIdPrefix}
              onSelect={(emoji) => {
                close();
                if (!disabled) onToggle(emoji);
              }}
            />
          )}
        </Menu>
      )}
    </div>
  );
}
