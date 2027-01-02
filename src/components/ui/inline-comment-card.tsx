"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { MessageSquare, Pencil, Trash2, X } from "lucide-react";
import { ReactionBar, ReactionPickerTrigger } from "@/components/ui/reaction-bar";
import type { ReactionSummary } from "@/lib/emojis";
import { useLocale, useT } from "@/components/i18n-context";

export const INLINE_COMMENT_FRAME = "z-[80] w-80 overflow-y-auto rounded-lg border border-border bg-bg shadow-xl";

export function InlineCommentCard({ children, composer, error, loading, onReply, onClose }: {
  children?: ReactNode;
  composer?: ReactNode;
  error?: string | null;
  loading?: boolean;
  onReply?: () => void;
  onClose: (reason?: "outside") => void;
}) {
  const t = useT();
  const card = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; }, [onClose]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || card.current?.contains(target) ||
          target.closest("[data-overview-pin],[data-testid=doc-comment-count],.doc-comment-anchor,[data-doc-selection-toolbar],[data-overview-toolbar]")) return;
      close.current("outside");
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.stopPropagation();
        close.current();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, []);
  return <div ref={card} data-inline-comment-card role="dialog" aria-label={t("Comment")} className="p-3 pr-9">
    <button type="button" onClick={() => onClose()} aria-label={t("Close comments")}
      className="absolute right-1.5 top-1.5 rounded p-1 text-faint hover:bg-elevated hover:text-text">
      <X size={14} aria-hidden />
    </button>
    {error && <p role="alert" className="mb-1 text-small text-danger">{t(error)}</p>}
    {loading && <p role="status" className="text-small text-muted">{t("Loading…")}</p>}
    {children && <div className="max-h-52 space-y-2 overflow-y-auto">{children}</div>}
    {composer ? <div className={children ? "mt-2" : ""}>{composer}</div> : onReply && <button type="button"
      onClick={onReply} className="mt-2 inline-flex items-center gap-1.5 rounded px-1 py-0.5 text-small text-muted hover:bg-elevated hover:text-text">
      <MessageSquare size={12} aria-hidden />{t("Reply")}
    </button>}
  </div>;
}

export function InlineCommentLine({ author, createdAt, children, body, onEdit, onDelete, reactions, onToggleReaction }: {
  author?: string;
  createdAt?: string;
  body?: string;
  children: ReactNode;
  onEdit?: (next: string) => Promise<boolean>;
  onDelete?: () => Promise<boolean>;
  reactions?: ReactionSummary[];
  onToggleReaction?: (emoji: string) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const when = createdAt ? new Date(createdAt) : null;
  const valid = when && Number.isFinite(when.getTime()) ? when : null;
  async function submit() {
    if (!onEdit || saving || !value.trim()) return;
    setSaving(true);
    try { if (await onEdit(value.trim())) setEditing(false); }
    finally { setSaving(false); }
  }
  async function remove() {
    if (!onDelete || saving) return;
    setSaving(true);
    try { if (await onDelete()) setConfirming(false); }
    finally { setSaving(false); }
  }
  return <div data-inline-comment-line className="min-w-0 text-small text-text">
    <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-caption">
      {author && <span className="max-w-full truncate font-medium text-muted">{author}</span>}
      {valid && <time dateTime={valid.toISOString()} suppressHydrationWarning
        title={valid.toLocaleString(locale, { dateStyle: "long", timeStyle: "long" })}
        className="whitespace-nowrap tabular-nums text-faint">
        {valid.toLocaleString(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
      </time>}
      {(onToggleReaction || onEdit || onDelete) && !editing && !confirming && <div className="ml-auto flex items-center gap-0.5">
        {onToggleReaction && <ReactionPickerTrigger compact showQuickStrip={false} onToggle={onToggleReaction} />}
        {onEdit && <button type="button" title={t("Edit comment")} aria-label={t("Edit comment")}
          onClick={() => { setValue(body ?? ""); setEditing(true); }}
          className="rounded p-1 text-faint hover:bg-elevated hover:text-text">
          <Pencil size={13} aria-hidden />
        </button>}
        {onDelete && <button type="button" title={t("Delete comment")} aria-label={t("Delete comment")}
          onClick={() => setConfirming(true)}
          className="rounded p-1 text-faint hover:bg-elevated hover:text-danger">
          <Trash2 size={13} aria-hidden />
        </button>}
      </div>}
    </div>
    {editing ? <div className="mt-1">
      <textarea autoFocus aria-label={t("Edit comment")} rows={2} maxLength={5000} value={value}
        disabled={saving} onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault(); event.stopPropagation();
            if (!saving) setEditing(false);
          } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault(); void submit();
          }
        }} className="w-full resize-y rounded-md border border-border bg-bg px-2 py-1 text-body" />
      <div className="flex gap-2">
        <button type="button" onClick={() => void submit()} disabled={saving || !value.trim()} className="rounded px-1.5 py-0.5 text-accent hover:bg-elevated disabled:opacity-50">{t("Save")}</button>
        <button type="button" onClick={() => setEditing(false)} disabled={saving} className="rounded px-1.5 py-0.5 text-muted hover:bg-elevated">{t("Cancel")}</button>
      </div>
    </div> : <div className="mt-0.5 break-words text-pretty leading-relaxed">{children}</div>}
    {reactions && reactions.length > 0 && onToggleReaction && !editing && !confirming && (
      <ReactionBar reactions={reactions} onToggle={onToggleReaction} compact />
    )}
    {confirming && <div className="mt-2 rounded-md border border-border p-2">
      <p>{t("Delete this comment?")}</p>
      <div className="mt-1 flex gap-2">
        <button type="button" disabled={saving} onClick={() => void remove()} className="rounded px-1.5 py-0.5 text-danger hover:bg-elevated disabled:opacity-50">{t("Delete")}</button>
        <button type="button" disabled={saving} onClick={() => setConfirming(false)} className="rounded px-1.5 py-0.5 text-muted hover:bg-elevated">{t("Cancel")}</button>
      </div>
    </div>}
  </div>;
}
