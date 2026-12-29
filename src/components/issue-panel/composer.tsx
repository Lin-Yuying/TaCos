"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { CornerDownLeft, X } from "lucide-react";
import { AgentFace } from "@/components/team-view";
import { AssigneeAvatar } from "@/components/issue-table";
import { SquadFace } from "@/components/squads-view";
import { useT } from "@/components/i18n-context";
import { mentionText } from "@/lib/mentions";
import { readJson } from "@/lib/ui/request";
import type { Member } from "@/lib/issues";
import type { Candidate, MentionCandidates } from "@/lib/org/assignees";
import { translateCandidateName, translateCandidateNote } from "@/lib/org/candidate-i18n";

type Pick = { key: string; text: string; candidate: Candidate; dim?: boolean };
type Group = { title: string | null; picks: Pick[] };

/**
 * The comment box at the foot of the task panel (design-final p02/02–03). "@" opens one menu
 * with shared agents (starts a run), squads (wakes the leader), people, and teammates' personal
 * agents (notifies the person, no run). Enter sends; Shift + Enter is a new line.
 */
export function TaskComposer({
  workspaceId,
  members,
  value,
  busy,
  replyTo,
  onCancelReply,
  onChange,
  onSubmit,
  focusOn,
}: {
  workspaceId: string;
  members: Member[];
  value: string;
  busy: boolean;
  replyTo: string | null;
  onCancelReply: () => void;
  onChange: (value: string) => void;
  onSubmit: () => void;
  focusOn?: unknown;
}) {
  const t = useT();
  const box = useRef<HTMLTextAreaElement>(null);
  const [candidates, setCandidates] = useState<MentionCandidates | null>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [pick, setPick] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (focusOn) box.current?.focus();
  }, [focusOn]);

  // The list loads the first time "@" is typed.
  useEffect(() => {
    if (query === null || candidates) return;
    const controller = new AbortController();
    readJson(`/api/internal/${workspaceId}/members?for=mention`, (data): data is MentionCandidates => !!data && typeof data === "object" && Array.isArray((data as MentionCandidates).people), controller.signal)
      .then(setCandidates)
      .catch((err) => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Could not load"); });
    return () => controller.abort();
  }, [query, candidates, workspaceId]);

  // Grow with the text, from one line (44px box) to about eight.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [value]);

  const usernames = new Map(members.map((member) => [member.id, member.username]));
  const q = (query ?? "").toLowerCase();
  const match = (candidate: Candidate) => !q || candidate.name.toLowerCase().includes(q) || (usernames.get(candidate.id) ?? "").toLowerCase().startsWith(q);
  const groups: Group[] = candidates
    ? [
        { title: t("Shared agents · starts a run"), picks: candidates.sharedAgents.filter(match).map((c) => ({ key: c.id, text: mentionText(c.name), candidate: c })) },
        { title: t("Squads · wakes the leader"), picks: candidates.squads.filter(match).map((c) => ({ key: c.id, text: mentionText(c.name), candidate: c })) },
        { title: t("People"), picks: candidates.people.filter(match).map((c) => ({ key: c.id, text: mentionText(usernames.get(c.id) ?? c.name), candidate: c })) },
        { title: null, picks: candidates.personalAgents.filter(match).map((c) => ({ key: c.id, text: mentionText(c.name), candidate: c, dim: true })) },
      ].filter((group) => group.picks.length > 0)
    : [];
  const flat = groups.flatMap((group) => group.picks);
  const open = query !== null && flat.length > 0;

  function track(next: string, caret: number) {
    const found = /(^|[^A-Za-z0-9_.+\-/@])@([^\s@[\]]*)$/.exec(next.slice(0, caret));
    setQuery(found ? found[2] : null);
    setPick(0);
  }

  function insert(choice: Pick) {
    const el = box.current;
    const caret = el?.selectionStart ?? value.length;
    const head = value.slice(0, caret).replace(/@([^\s@[\]]*)$/, () => `${choice.text} `);
    const next = head + value.slice(caret);
    onChange(next);
    setQuery(null);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(head.length, head.length);
    });
  }

  let index = -1;
  return (
    <div className="relative mt-3 mr-5 mb-4 ml-[60px] shrink-0" data-testid="comment-composer">
      {open && (
        <div data-testid="mention-menu" role="listbox" aria-label={t("Mention")}
          className="tacos-popover-enter origin-bottom absolute bottom-full left-0 z-30 mb-3 w-[400px] max-w-full rounded-xl bg-overlay p-1.5 text-body shadow-[var(--shadow-popover)]">
          {groups.map((group, groupIndex) => (
            <Fragment key={group.title ?? "personal"}>
              {groupIndex > 0 && <div className="-mx-1.5 my-1.5 h-px bg-border-soft" />}
              {group.title && <div className="px-2 pt-1.5 pb-1 text-meta font-medium text-faint">{group.title}</div>}
              {group.picks.map((choice) => {
                index += 1;
                const at = index;
                const { candidate } = choice;
                return (
                  <button key={choice.key} type="button" role="option" aria-selected={at === pick} data-mention-kind={choice.dim ? "personal" : candidate.kind}
                    onMouseDown={(event) => { event.preventDefault(); insert(choice); }}
                    onMouseEnter={() => setPick(at)}
                    className={`flex h-8 w-full items-center gap-2.5 whitespace-nowrap rounded-[6px] px-2 text-left transition-colors duration-75 ${at === pick ? "bg-active" : ""} ${choice.dim ? "text-muted" : "text-text"}`}>
                    {candidate.kind === "squad" ? <SquadFace size={20} /> : candidate.kind === "agent" ? <AgentFace size={20} /> : <AssigneeAvatar displayName={candidate.name} avatar={candidate.avatar} size={20} />}
                    <span className="min-w-0 truncate">{translateCandidateName(candidate, t)}</span>
                    {candidate.note && <span className="ml-auto pl-3 text-small text-faint">{translateCandidateNote(candidate.note, t)}</span>}
                  </button>
                );
              })}
            </Fragment>
          ))}
        </div>
      )}
      {replyTo && (
        <div className="mb-1.5 flex items-center gap-1 text-small text-faint">
          <span className="truncate">{t("Replying to {name}", { name: replyTo })}</span>
          <button type="button" aria-label={t("Cancel reply")} onClick={onCancelReply} className="rounded p-0.5 hover:bg-elevated hover:text-text"><X size={13} aria-hidden /></button>
        </div>
      )}
      {error && <p role="alert" className="mb-1 text-small text-danger">{t(error)}</p>}
      <div className="flex min-h-11 items-end gap-2 rounded-xl border border-border bg-bg py-[7px] pr-2 pl-3.5 shadow-[0_1px_2px_rgba(0,0,0,.04)] transition-[border-color,box-shadow] duration-150 ease-out focus-within:border-border-strong focus-within:shadow-[0_0_0_3px_rgba(13,13,13,0.06)]">
        <textarea
          ref={box}
          value={value}
          rows={1}
          aria-label={t("Comment")}
          placeholder={t("Leave a comment, type @ to mention a person or agent")}
          onChange={(event) => {
            onChange(event.target.value);
            track(event.target.value, event.target.selectionStart ?? event.target.value.length);
          }}
          onBlur={() => setQuery(null)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            if (open) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setPick((p) => (p + (event.key === "ArrowDown" ? 1 : flat.length - 1)) % flat.length);
                return;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                event.preventDefault();
                insert(flat[pick]);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setQuery(null);
                return;
              }
            }
            if (event.key === "Escape" && replyTo) { onCancelReply(); return; }
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              if (value.trim() && !busy) onSubmit();
            }
          }}
          className="max-h-[180px] min-h-7 flex-1 resize-none self-center bg-transparent py-[3px] text-body leading-[1.55] text-text placeholder:text-faint focus:outline-none"
        />
        <button type="button" aria-label={t("Send comment")} title={t("Send")} disabled={!value.trim() || busy} onClick={onSubmit}
          className="grid size-7 shrink-0 place-items-center rounded-lg bg-elevated text-muted transition-[color,background-color,scale] duration-120 ease-out hover:text-text active:enabled:scale-[0.95] disabled:cursor-default disabled:opacity-60 enabled:hover:bg-active">
          <CornerDownLeft size={14} aria-hidden />
        </button>
      </div>
    </div>
  );
}
