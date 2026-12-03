"use client";

import { useRef, useState, type ReactNode } from "react";
import { Check, Search, X } from "lucide-react";
import { MenuItem } from "@/components/menu";
import { AssigneeAvatar } from "@/components/issue-table";
import { MODAL_BODY, MODAL_HEAD, MODAL_TITLE, Modal } from "@/components/ui/modal";
import { claimIssueAction, releaseIssueAction, transferClaimAction } from "@/app/actions";
import type { IssueDetail, Member } from "@/lib/issues";
import type { FlatDetail } from "./types";
import { useT } from "@/components/i18n-context";

type Result = { ok: true; data: IssueDetail } | { ok: false; error: string };

// Claim actions live in the task properties menu. Anyone in the workspace can claim an
// approved, open task. Only the claimer can release it or hand it to another member.
export function ClaimActions({
  workspaceId,
  detail,
  members,
  currentUserId,
  onDetail,
  onError,
  children,
}: {
  children: (items: (close: () => void) => ReactNode) => ReactNode;
  workspaceId: string;
  detail: FlatDetail;
  members: Member[];
  currentUserId: string;
  onDetail: (detail: IssueDetail) => void;
  onError: (message: string) => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [handOverOpen, setHandOverOpen] = useState(false);
  const [memberQuery, setMemberQuery] = useState("");
  const claimer = detail.claimedBy ? members.find((m) => m.id === detail.claimedBy) : undefined;
  const mine = detail.claimedBy === currentUserId;
  const closed = detail.status === "done" || detail.status === "canceled";

  async function act(call: () => Promise<Result>, onSuccess?: () => void) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const result = await call();
      if (result.ok) {
        onDetail(result.data);
        onSuccess?.();
      } else {
        onError(result.error);
      }
    } catch {
      onError("Could not save. Retry.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const query = memberQuery.trim().toLowerCase();
  const candidates = members.filter(
    (member) =>
      member.id !== currentUserId &&
      (!query ||
        member.displayName.toLowerCase().includes(query) ||
        member.username.toLowerCase().includes(query))
  );

  function closeHandOver() {
    if (busy) return;
    setHandOverOpen(false);
    setMemberQuery("");
  }

  function handOver(toUserId: string) {
    return act(() => transferClaimAction(workspaceId, detail.id, toUserId), () => {
      setHandOverOpen(false);
      setMemberQuery("");
    });
  }

  const name = claimer?.displayName ?? t("Unknown member");

  function items(close: () => void) {
    if (closed && !detail.claimedBy && detail.reviewStatus === "approved") return null;
    return (
      <div data-testid="claim-row" aria-busy={busy}>
        {detail.reviewStatus !== "approved" ? (
          <p className="px-2 py-1.5 text-small text-muted" title={t("Waiting for review — no one can claim it yet")}>
            {t("Waiting for review")}
          </p>
        ) : detail.claimedBy ? (
          mine ? (
            <>
              <p className="flex items-center gap-2 px-2 py-1 text-small text-muted">
                <Check size={13} aria-hidden />{t("Claimed by you")}
              </p>
              {members.some((member) => member.id !== currentUserId) && (
                <MenuItem disabled={busy} onSelect={() => { close(); setHandOverOpen(true); }}>
                  <span data-testid="hand-over-open">{t("Hand over…")}</span>
                </MenuItem>
              )}
              <MenuItem disabled={busy} onSelect={() => {
                close();
                void act(() => releaseIssueAction(workspaceId, detail.id));
              }}>{t("Release")}</MenuItem>
            </>
          ) : (
            <p className="flex min-w-0 items-center gap-2 px-2 py-1.5 text-small text-muted">
              <AssigneeAvatar displayName={name} avatar={claimer?.avatar} size={16} />
              <span className="truncate"><span className="sr-only">{t("Claimer")}: </span>{name}</span>
            </p>
          )
        ) : (
          <MenuItem disabled={busy} onSelect={() => {
            close();
            void act(() => claimIssueAction(workspaceId, detail.id));
          }}>{t("Claim")}</MenuItem>
        )}
        <div className="my-1 border-t border-border" />
      </div>
    );
  }

  return (
    <>
      {children(items)}

      <Modal
        open={handOverOpen}
        bare
        onClose={closeHandOver}
        title={t("Hand over task")}
        className="max-w-[420px]"
      >
        <div className={MODAL_HEAD}>
          <h2 className={MODAL_TITLE}>{t("Hand over task")}</h2>
          <button
            type="button"
            onClick={closeHandOver}
            aria-label={t("Close")}
            className="flex size-[26px] items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-text"
          >
            <X size={14} />
          </button>
        </div>
        <div className={MODAL_BODY}>
          <p className="text-small text-muted">
            {t("After the hand-over the other person becomes the claimer, and you are no longer responsible for this task.")}
          </p>
          <div className="search-field relative">
            <Search
              size={14}
              aria-hidden
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint"
            />
            <input
              autoFocus
              value={memberQuery}
              onChange={(event) => setMemberQuery(event.target.value)}
              aria-label={t("Search members")}
              placeholder={t("Search members")}
              className="h-[34px] w-full rounded-lg border border-border-strong bg-bg pl-8 pr-2.5 text-body outline-none placeholder:text-faint focus:border-border-strong focus-visible:outline-none"
            />
          </div>
          <div className="overflow-hidden rounded-lg border border-border" data-testid="hand-over-members">
            {candidates.map((member) => (
              <button
                key={member.id}
                type="button"
                disabled={busy}
                onClick={() => void handOver(member.id)}
                className="flex h-10 w-full items-center gap-2.5 border-b border-border px-3 text-left text-body text-text transition-colors last:border-b-0 hover:bg-elevated disabled:opacity-50"
              >
                <AssigneeAvatar displayName={member.displayName} avatar={member.avatar} size={20} />
                <span className="min-w-0 flex-1 truncate">{member.displayName}</span>
              </button>
            ))}
            {candidates.length === 0 && (
              <p className="px-3 py-2 text-small text-faint">{t("No matches.")}</p>
            )}
          </div>
        </div>
      </Modal>
    </>
  );
}
