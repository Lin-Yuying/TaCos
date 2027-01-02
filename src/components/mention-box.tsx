"use client";

import { useEffect, useRef, useState } from "react";
import { AssigneeAvatar } from "@/components/issue-table";
import type { Member } from "@/lib/issues";
import { useT } from "@/components/i18n-context";
import { DocMentionWarning } from "@/components/doc-mention-warning";
import { mentionText, mentionedMembersWithoutAccess, type MentionPerson } from "@/lib/mentions";

/** The comment composer: "@" opens a member list, Cmd or Ctrl + Enter submits. */
export function MentionBox({
  value,
  members = [],
  busy,
  onChange,
  onSubmit,
  focusOn,
  page,
  isOwner,
  onShare,
  placeholder,
}: {
  value: string;
  members?: Member[];
  busy: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
  // The caret comes here each time this changes to something.
  focusOn?: unknown;
  page?: { shared: boolean; createdBy: string };
  isOwner?: boolean;
  onShare?: () => void;
  placeholder?: string;
}) {
  const t = useT();
  const box = useRef<HTMLTextAreaElement>(null);
  // H-COLLAB-10: "@" opens a member list. The query is the text after "@" up to the caret.
  const [query, setQuery] = useState<string | null>(null);
  const [pick, setPick] = useState(0);

  useEffect(() => {
    if (focusOn) box.current?.focus();
  }, [focusOn]);

  const blocked = page
    ? mentionedMembersWithoutAccess(page, members as MentionPerson[], value)
    : [];

  const matches =
    query === null
      ? []
      : members
          .filter(
            (m) =>
              m.username.toLowerCase().startsWith(query.toLowerCase()) ||
              m.displayName.toLowerCase().includes(query.toLowerCase())
          )
          .slice(0, 6);

  function track(next: string, caret: number) {
    const found = /(^|[^A-Za-z0-9_.+\-/@])@([^\s@[\]]*)$/.exec(next.slice(0, caret));
    setQuery(found ? found[2] : null);
    setPick(0);
  }

  function insert(member: Member) {
    const el = box.current;
    const caret = el?.selectionStart ?? value.length;
    const head = value.slice(0, caret).replace(/@([^\s@[\]]*)$/, () => `${mentionText(member.username)} `);
    const next = head + value.slice(caret);
    onChange(next);
    setQuery(null);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(head.length, head.length);
    });
  }

  return (
    <div className="relative rounded-lg border border-border bg-elevated/40 p-2 focus-within:border-border-strong">
      {blocked.length > 0 && (
        <div className="mb-2">
          <DocMentionWarning
            members={blocked}
            shared={page!.shared}
            isOwner={Boolean(isOwner)}
            onShare={onShare}
          />
        </div>
      )}
      {matches.length > 0 && (
        <div
          data-testid="mention-menu"
          className="tacos-popover-enter origin-bottom absolute bottom-full left-2 z-20 mb-1.5 w-60 overflow-hidden rounded-xl bg-overlay p-1.5 shadow-[var(--shadow-popover)]"
        >
          {matches.map((m, i) => (
            <button
              key={m.id}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                insert(m);
              }}
              className={`flex h-8 w-full items-center gap-2 rounded-[6px] px-2 text-left text-small transition-colors duration-75 ${
                i === pick ? "bg-active text-text" : "text-muted hover:bg-active hover:text-text"
              }`}
            >
              <AssigneeAvatar displayName={m.displayName} avatar={m.avatar} size={16} />
              <span className="truncate">{m.displayName}</span>
              <span className="ml-auto font-mono text-caption text-faint">@{m.username}</span>
            </button>
          ))}
        </div>
      )}
      <textarea
        ref={box}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          track(e.target.value, e.target.selectionStart ?? e.target.value.length);
        }}
        onBlur={() => setQuery(null)}
        onKeyDown={(e) => {
          if(e.nativeEvent.isComposing||e.nativeEvent.keyCode===229)return;
          if (matches.length > 0) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setPick((p) => (p + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              insert(matches[pick]);
              return;
            }
            if (e.key === "Escape") {
              setQuery(null);
              return;
            }
          }
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            onSubmit();
          }
        }}
        placeholder={placeholder ?? t("Leave a comment… Type @ to mention someone")}
        rows={2}
        className="w-full resize-none bg-transparent text-body leading-relaxed text-text outline-none placeholder:text-faint"
      />
      <div className="flex justify-end pt-1">
        <button
          type="button"
          disabled={!value.trim() || busy}
          onClick={onSubmit}
          className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small bg-accent font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-40"
        >
          {t("Comment")}
        </button>
      </div>
    </div>
  );
}
