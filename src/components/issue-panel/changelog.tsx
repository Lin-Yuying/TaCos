"use client";

import { useEffect, useRef, useState } from "react";
import { History, X } from "lucide-react";
import { timeAgo } from "@/lib/format";
import type { ActivityEvent } from "@/lib/issues";
import { MODAL_BODY, MODAL_HEAD, MODAL_TITLE, Modal } from "@/components/ui/modal";
import { actorName, eventText } from "./format";
import { useLocale, useT } from "@/components/i18n-context";
import { useUI } from "@/components/ui-context";
import { useHistoryUnread } from "@/lib/ui/use-history-unread";
import { HistoryUpdatesBadge } from "@/components/ui/history-updates-badge";

/**
 * The task's change history. In the task panel the trigger is the "…" menu's History item
 * (design-final p02 draws no history button), so the panel opens it with `open`.
 */
export function ChangelogButton({ events, issueId, viewerId, open: openProp, onOpenChange }: {
  events: ActivityEvent[]; issueId: string; viewerId: string;
  /** Controlled from outside; the button is then not drawn. */
  open?: boolean; onOpenChange?: (open: boolean) => void;
}) {
  const { scope } = useUI();
  const t = useT();
  const locale = useLocale();
  const [ownOpen, setOwnOpen] = useState(false);
  const controlled = openProp !== undefined;
  const open = controlled ? openProp : ownOpen;
  const setOpen = (next: boolean) => { if (controlled) onOpenChange?.(next); else setOwnOpen(next); };
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  };
  const entries = events.flatMap((event) => {
    const text = eventText(event, t, locale);
    return text ? [{ event, text }] : [];
  });
  const updates = entries.map(({ event }) => ({ actorId: event.actor?.id, at: event.createdAt }));
  const { count, markRead } = useHistoryUnread(scope, "task", issueId, viewerId, updates);
  const opened = controlled && openProp;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (opened) markRead(updates); }, [opened]);

  return (
    <>
      {!controlled && <button
        ref={trigger}
        type="button"
        aria-label={t("Changelog")}
        aria-description={count && !open ? t("{count} unread updates", { count }) : undefined}
        title={t("Changelog")}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="task-changelog-trigger"
        onClick={() => { markRead(updates); setOpen(true); }}
        className="relative inline-flex shrink-0 items-center justify-center rounded-md p-1.5 text-muted transition-colors hover:bg-elevated hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <History size={15} aria-hidden />
        <HistoryUpdatesBadge count={open ? 0 : count} />
      </button>}
      <Modal open={open} onClose={close} title={t("Changelog")} bare className="max-w-[480px]">
        <div className={MODAL_HEAD}>
          <h2 className={MODAL_TITLE}>{t("Changelog")}</h2>
          <button type="button" aria-label={t("Close")} onClick={close} className="rounded-md p-1.5 text-muted hover:bg-elevated">
            <X size={15} aria-hidden />
          </button>
        </div>
        <div className={MODAL_BODY}>
          {entries.length ? (
            <>
              <p className="text-small text-faint">{t(entries.length === 1 ? "{count} update" : "{count} updates", { count: entries.length })}</p>
              <ol className="divide-y divide-border" data-testid="task-changelog-entries">
                {entries.map(({ event, text }) => (
                  <li key={event.id} className="flex items-baseline gap-2 py-1.5">
                    <span className="min-w-0 flex-1 break-words text-small text-muted">
                      <span className="font-medium text-text">{actorName(event, t)}</span> {text}
                    </span>
                    <span suppressHydrationWarning className="shrink-0 text-caption text-faint">
                      {timeAgo(event.createdAt, locale)}
                    </span>
                  </li>
                ))}
              </ol>
            </>
          ) : <p className="text-small text-muted">{t("No changes yet.")}</p>}
        </div>
      </Modal>
    </>
  );
}
