"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useLocale, useT } from "@/components/i18n-context";
import { splitAttachments } from "@/lib/agent-attachments.shared";

export type ScrubberSourceMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt?: string;
};

export type ScrubberTurn = {
  id: string;
  index: number;
  prompt: string;
  reply: string;
  createdAt?: string;
};

export type ScrubberGroup = {
  kind: "group";
  id: string;
  title: string;
  turns: ScrubberTurn[];
  startAt?: string;
  endAt?: string;
};

export type ScrubberItem =
  | ScrubberGroup
  | {
      kind: "turn";
      id: string;
      turn: ScrubberTurn;
    };

export type TurnScrubberModel = {
  turns: ScrubberTurn[];
  items: ScrubberItem[];
};

const MIN_TURNS_TO_SHOW = 2;
const MAX_FLAT_DOTS = 10;
const RECENT_DOT_COUNT = 8;
const SESSION_GAP_MS = 30 * 60_000;
const MAX_TURNS_PER_GROUP = 10;

/** Strips markdown formatting and attachment wrappers into clean single-paragraph preview prose. */
export function cleanTurnPreview(raw: string, isUser = false): string {
  let text = raw ?? "";
  if (isUser) {
    const split = splitAttachments(text);
    text = split.text.trim();
    if (!text && split.files.length > 0) {
      return split.files.map((item) => item.name).join(", ");
    }
  }
  return text
    .replace(/```[\s\S]*?```/g, " [code] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+>]\s+/gm, "")
    .replace(/(\*\*|__|\*|_|~~)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function sameCalendarDay(aIso?: string, bIso?: string): boolean {
  if (!aIso || !bIso) return true;
  const a = new Date(aIso);
  const b = new Date(bIso);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return true;
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function timestampMs(iso?: string): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function pickGroupTitle(turns: ScrubberTurn[], fallbackTitle?: string): string {
  const substantive = turns.find((turn) => turn.prompt.length >= 6);
  if (substantive) return substantive.prompt;
  return fallbackTitle?.trim() || turns[0]?.prompt || "";
}

/** Pairs user+assistant messages into turns and clusters older turns of long threads into capsules. */
export function buildTurnScrubberModel(
  messages: ScrubberSourceMessage[],
  liveMessage?: ScrubberSourceMessage | null,
  threadTitle?: string
): TurnScrubberModel {
  const all = liveMessage ? [...messages, liveMessage] : messages;
  const turns: ScrubberTurn[] = [];
  let current: ScrubberTurn | null = null;

  for (const message of all) {
    if (message.role === "user") {
      const prompt = cleanTurnPreview(message.content, true);
      current = {
        id: message.id,
        index: turns.length + 1,
        prompt,
        reply: "",
        createdAt: message.createdAt,
      };
      turns.push(current);
    } else if (message.role === "assistant" && current) {
      const cleaned = cleanTurnPreview(message.content, false);
      if (cleaned) {
        current.reply = current.reply ? `${current.reply} ${cleaned}` : cleaned;
      }
      if (!current.createdAt && message.createdAt) {
        current.createdAt = message.createdAt;
      }
    }
  }

  if (turns.length <= MAX_FLAT_DOTS) {
    return {
      turns,
      items: turns.map((turn) => ({ kind: "turn", id: `turn:${turn.id}`, turn })),
    };
  }

  const older = turns.slice(0, turns.length - RECENT_DOT_COUNT);
  const recent = turns.slice(turns.length - RECENT_DOT_COUNT);
  const groups: ScrubberGroup[] = [];

  for (const turn of older) {
    const prevGroup = groups[groups.length - 1];
    const prevTurn = prevGroup?.turns[prevGroup.turns.length - 1];
    const prevMs = timestampMs(prevTurn?.createdAt);
    const currMs = timestampMs(turn.createdAt);
    const gapExceeded = prevMs !== null && currMs !== null && currMs - prevMs >= SESSION_GAP_MS;
    const dayChanged = prevTurn ? !sameCalendarDay(prevTurn.createdAt, turn.createdAt) : false;

    if (!prevGroup || gapExceeded || dayChanged || prevGroup.turns.length >= MAX_TURNS_PER_GROUP) {
      groups.push({
        kind: "group",
        id: `group:${turn.id}`,
        title: turn.prompt,
        turns: [turn],
        startAt: turn.createdAt,
        endAt: turn.createdAt,
      });
    } else {
      prevGroup.turns.push(turn);
      if (turn.createdAt) prevGroup.endAt = turn.createdAt;
    }
  }

  for (const group of groups) {
    group.title = pickGroupTitle(group.turns, threadTitle);
  }

  const items: ScrubberItem[] = [
    ...groups,
    ...recent.map((turn): ScrubberItem => ({ kind: "turn", id: `turn:${turn.id}`, turn })),
  ];
  return { turns, items };
}

function formatClock(iso: string | undefined, locale: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: locale !== "zh",
  });
}

function formatGroupRange(group: ScrubberGroup, locale: string): string {
  const start = group.startAt ? new Date(group.startAt) : null;
  const end = group.endAt ? new Date(group.endAt) : null;
  if (!start || Number.isNaN(start.getTime())) return "";
  const dayLabel = start.toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  const startTime = formatClock(group.startAt, locale);
  const endTime = end && !Number.isNaN(end.getTime()) ? formatClock(group.endAt, locale) : "";
  if (endTime && endTime !== startTime) return `${dayLabel}, ${startTime} – ${endTime}`;
  return `${dayLabel}, ${startTime}`;
}

/**
 * Right-edge dot-and-capsule turn scrubber inside the My Agent white paper sheet.
 * Older turns in long conversations fold into vertical capsules (hover -> session turn list),
 * while recent turns stay individual dots (hover -> single-turn Q&A preview).
 */
export function AgentTurnScrubber({
  scrollRef,
  messages,
  liveMessage,
  threadTitle,
  onJump,
}: {
  scrollRef: RefObject<HTMLDivElement | null>;
  messages: ScrubberSourceMessage[];
  liveMessage?: ScrubberSourceMessage | null;
  threadTitle?: string;
  onJump?: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const model = useMemo(
    () => buildTurnScrubberModel(messages, liveMessage, threadTitle),
    [messages, liveMessage, threadTitle]
  );

  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [hovered, setHovered] = useState<{ itemId: string; anchorY: number } | null>(null);
  const [clampedTop, setClampedTop] = useState<number>(12);

  const hoveredItem = useMemo(
    () => (hovered ? model.items.find((item) => item.id === hovered.itemId) ?? null : null),
    [hovered, model.items]
  );

  const effectiveActiveTurnId = useMemo(() => {
    if (activeTurnId && model.turns.some((turn) => turn.id === activeTurnId)) return activeTurnId;
    return model.turns[model.turns.length - 1]?.id ?? null;
  }, [activeTurnId, model.turns]);

  const activeItemId = useMemo(() => {
    if (!effectiveActiveTurnId) return null;
    for (const item of model.items) {
      if (item.kind === "turn" && item.turn.id === effectiveActiveTurnId) return item.id;
      if (item.kind === "group" && item.turns.some((turn) => turn.id === effectiveActiveTurnId)) return item.id;
    }
    return null;
  }, [effectiveActiveTurnId, model.items]);

  const firstMessageId = messages[0]?.id ?? "";
  useEffect(() => {
    setHovered(null);
    setActiveTurnId(null);
  }, [firstMessageId]);

  // Clear timers on unmount
  useEffect(() => {
    return () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
  }, []);

  // Track which turn is currently in view inside the chat scroll container
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || model.turns.length < MIN_TURNS_TO_SHOW) return;

    let raf = 0;
    const syncActive = () => {
      raf = 0;
      const nodes = Array.from(scroller.querySelectorAll<HTMLElement>("[data-turn-id]"));
      if (nodes.length === 0) return;

      const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
      if (nearBottom) {
        const lastId = nodes[nodes.length - 1]?.dataset.turnId ?? null;
        if (lastId) setActiveTurnId((prev) => (prev === lastId ? prev : lastId));
        return;
      }

      const scrollerRect = scroller.getBoundingClientRect();
      const targetY = scrollerRect.top + scrollerRect.height * 0.35;
      let bestId = nodes[0]?.dataset.turnId ?? null;
      let bestDist = Infinity;

      for (const node of nodes) {
        const rect = node.getBoundingClientRect();
        const dist = Math.abs(rect.top - targetY);
        if (dist < bestDist) {
          bestDist = dist;
          bestId = node.dataset.turnId ?? bestId;
        }
      }
      if (bestId) setActiveTurnId((prev) => (prev === bestId ? prev : bestId));
    };

    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(syncActive);
    };

    syncActive();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      scroller.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [scrollRef, model.turns.length]);

  // Clamp the floating preview card vertically against the real overlay height & card height
  useLayoutEffect(() => {
    if (!hovered || !hoveredItem) return;
    const overlay = overlayRef.current;
    const popover = popoverRef.current;
    if (!overlay || !popover) return;
    const overlayHeight = overlay.clientHeight;
    const cardHeight = popover.offsetHeight;
    const pad = 12;
    const nextTop = Math.max(pad, Math.min(overlayHeight - cardHeight - pad, hovered.anchorY - cardHeight / 2));
    setClampedTop(nextTop);
  }, [hovered, hoveredItem]);

  const cancelHide = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    cancelHide();
    hideTimerRef.current = setTimeout(() => {
      setHovered(null);
    }, 160);
  }, [cancelHide]);

  const openForButton = useCallback(
    (itemId: string, buttonEl: HTMLElement) => {
      cancelHide();
      const overlay = overlayRef.current;
      if (!overlay) return;
      const overlayRect = overlay.getBoundingClientRect();
      const btnRect = buttonEl.getBoundingClientRect();
      const anchorY = btnRect.top - overlayRect.top + btnRect.height / 2;
      setHovered({ itemId, anchorY });
    },
    [cancelHide]
  );

  const jumpToTurn = useCallback(
    (turnId: string) => {
      const scroller = scrollRef.current;
      if (!scroller) return;
      const nodes = scroller.querySelectorAll<HTMLElement>("[data-turn-id]");
      let target: HTMLElement | null = null;
      for (const node of nodes) {
        if (node.dataset.turnId === turnId) {
          target = node;
          break;
        }
      }
      if (!target) return;
      onJump?.();
      setActiveTurnId(turnId);
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.classList.remove("tacos-turn-flash");
      void target.offsetWidth;
      target.classList.add("tacos-turn-flash");
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      flashTimerRef.current = setTimeout(() => {
        target?.classList.remove("tacos-turn-flash");
      }, 1250);
    },
    [scrollRef, onJump]
  );

  if (model.turns.length < MIN_TURNS_TO_SHOW) return null;

  const totalTurns = model.turns.length;

  return (
    <div
      ref={overlayRef}
      data-testid="agent-turn-scrubber"
      aria-label={t("Conversation outline")}
      className="pointer-events-none absolute inset-0 z-20 hidden @[540px]:block max-[600px]:hidden"
    >
      {/* Right-margin vertical spine, cleanly inset from the native scrollbar */}
      <div
        data-testid="agent-turn-scrubber-rail"
        onMouseEnter={cancelHide}
        onMouseLeave={scheduleHide}
        className="pointer-events-auto absolute right-[14px] top-1/2 flex max-h-[calc(100%-32px)] -translate-y-1/2 flex-col items-center overflow-y-auto py-1.5 select-none"
      >
        {model.items.map((item) => {
          const isCurrent = item.id === activeItemId;
          const isHovered = hovered?.itemId === item.id;
          if (item.kind === "group") {
            return (
              <button
                key={item.id}
                type="button"
                data-testid="scrubber-group"
                aria-label={item.title || t("Earlier conversation")}
                onMouseEnter={(e) => openForButton(item.id, e.currentTarget)}
                onFocus={(e) => openForButton(item.id, e.currentTarget)}
                onClick={() => {
                  const first = item.turns[0];
                  if (first) jumpToTurn(first.id);
                }}
                className="flex w-6 shrink-0 cursor-pointer items-center justify-center rounded-sm py-[3px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <span
                  aria-hidden
                  className={`block h-[14px] rounded-full transition-[width,height,background-color,opacity] duration-150 ${
                    isCurrent
                      ? "w-[4.5px] bg-text"
                      : isHovered
                        ? "w-[4.5px] bg-[#4a4a4a]"
                        : "w-[4px] bg-text/20 hover:bg-text/45"
                  }`}
                />
              </button>
            );
          }

          return (
            <button
              key={item.id}
              type="button"
              data-testid="scrubber-dot"
              aria-label={item.turn.prompt || t("Turn {index}", { index: String(item.turn.index) })}
              onMouseEnter={(e) => openForButton(item.id, e.currentTarget)}
              onFocus={(e) => openForButton(item.id, e.currentTarget)}
              onClick={() => jumpToTurn(item.turn.id)}
              className="flex w-6 shrink-0 cursor-pointer items-center justify-center rounded-sm py-[3.5px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <span
                aria-hidden
                className={`block rounded-full transition-[width,height,background-color,opacity] duration-150 ${
                  isHovered
                    ? "h-[7px] w-[7px] bg-[#4a4a4a]"
                    : isCurrent
                      ? "h-[6px] w-[6px] bg-text"
                      : "h-[5px] w-[5px] bg-text/20 hover:bg-text/45"
                }`}
              />
            </button>
          );
        })}
      </div>

      {/* Hover preview card anchored cleanly to the left of the right-edge spine with a zero-gap hover bridge */}
      {hovered && hoveredItem && (
        <div
          ref={popoverRef}
          data-testid="agent-turn-scrubber-popover"
          onMouseEnter={cancelHide}
          onMouseLeave={scheduleHide}
          style={{ top: clampedTop, right: 38 }}
          className="pointer-events-auto absolute z-30 max-w-[calc(100%-50px)] pr-2.5"
        >
          {hoveredItem.kind === "group" ? (
            <div className="w-[336px] max-w-full rounded-[14px] bg-overlay p-3.5 text-text shadow-[var(--shadow-popover)]">
              <div className="truncate text-body font-semibold leading-[1.45] text-text">
                {hoveredItem.title || t("Earlier conversation")}
              </div>
              <div className="mt-0.5 text-meta tabular-nums text-faint">
                {[
                  formatGroupRange(hoveredItem, locale),
                  t("{count} turns", { count: String(hoveredItem.turns.length) }),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
              <div className="mt-2.5 max-h-[228px] space-y-0.5 overflow-y-auto overscroll-contain pr-0.5">
                {hoveredItem.turns.map((turn) => {
                  const isTurnActive = turn.id === effectiveActiveTurnId;
                  return (
                    <button
                      key={turn.id}
                      type="button"
                      onClick={() => {
                        jumpToTurn(turn.id);
                        setHovered(null);
                      }}
                      className={`flex w-full items-baseline gap-2.5 rounded-[7px] px-1.5 py-1 text-left text-meta transition-colors ${
                        isTurnActive
                          ? "bg-active font-medium text-text"
                          : "text-text/85 hover:bg-surface"
                      }`}
                    >
                      <span className="min-w-[58px] shrink-0 whitespace-nowrap tabular-nums text-caption text-faint">
                        {formatClock(turn.createdAt, locale) || `#${turn.index}`}
                      </span>
                      <span className="min-w-0 flex-1 truncate">
                        {turn.prompt || t("Turn {index}", { index: String(turn.index) })}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                jumpToTurn(hoveredItem.turn.id);
                setHovered(null);
              }}
              className="block w-[308px] max-w-full rounded-[14px] bg-overlay p-3.5 text-left text-text shadow-[var(--shadow-popover)] transition-colors hover:bg-overlay"
            >
              <div className="line-clamp-2 text-small font-semibold leading-[1.45] text-text">
                {hoveredItem.turn.prompt || t("Turn {index}", { index: String(hoveredItem.turn.index) })}
              </div>
              <div className="mt-1.5 line-clamp-3 text-meta leading-[1.5] text-muted">
                {hoveredItem.turn.reply || t("Waiting for reply…")}
              </div>
              <div className="mt-2.5 flex items-center justify-between gap-2 text-caption tabular-nums text-faint">
                <span>
                  {t("{current} of {total}", {
                    current: String(hoveredItem.turn.index),
                    total: String(totalTurns),
                  })}
                </span>
                <span>{formatClock(hoveredItem.turn.createdAt, locale)}</span>
              </div>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
