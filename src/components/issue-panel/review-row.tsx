"use client";

import { useState } from "react";
import { Check, MessageSquareWarning, ShieldCheck } from "lucide-react";
import { MentionBox } from "@/components/mention-box";
import { reviewCommentAction } from "@/app/actions";
import { reviewDelegationAction } from "@/app/agent-actions";
import type { IssueDetail, Member } from "@/lib/issues";

export type ReviewThreadStatus = "approved" | "pending" | "rejected" | "changes_requested";
import { useT } from "@/components/i18n-context";

/**
 * U-11 review thread. Request changes / Approve is one marked task comment, not a
 * separate review entity; the task's review status follows the decision and the comment
 * stays in the thread (and in Inbox for the people waiting on it).
 */
export function ReviewRow({
  workspaceId,
  issueId,
  status,
  members,
  delegation = false,
  onSaved,
  onDelegationReviewed,
  onError,
}: {
  workspaceId: string;
  issueId: string;
  status: ReviewThreadStatus;
  members: Member[];
  delegation?: boolean;
  onSaved: (detail: IssueDetail) => void;
  onDelegationReviewed?: () => void;
  onError: (message: string) => void;
}) {
  const t = useT();
  const [mode, setMode] = useState<"approve" | "request_changes" | null>(null);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(decision: "approve" | "request_changes", text: string) {
    if (busy) return;
    setBusy(true);
    try {
      if (delegation) {
        const result = await reviewDelegationAction(workspaceId, issueId, decision, text);
        if (result.ok) {
          setMode(null);
          setBody("");
          onDelegationReviewed?.();
        } else {
          onError(result.error);
        }
        return;
      }
      const result = await reviewCommentAction(workspaceId, issueId, decision, text);
      if (result.ok) {
        onSaved(result.data);
        setMode(null);
        setBody("");
      } else {
        onError(result.error);
      }
    } catch {
      onError(t("Could not save. Retry."));
    } finally {
      setBusy(false);
    }
  }

  const label =
    status === "approved"
      ? t("Approved")
      : status === "pending"
        ? t("Waiting for review")
        : t("Changes requested");

  return (
    <div className="space-y-2 rounded-lg border border-border px-3 py-2" data-testid="review-actions">
      <div className="flex items-center gap-2 text-small">
        <ShieldCheck size={13} className="text-faint" />
        <span className="text-muted">{t("Review status")}</span>
        <span
          className={`inline-flex h-[18px] items-center rounded-[5px] px-1.5 whitespace-nowrap border text-caption font-medium ${
            status === "approved"
              ? "border-transparent bg-[#e8f5ee] text-[#17694a]"
              : status === "pending"
                ? "border-border text-faint"
                : "border-[#f2994a]/50 text-[#f2994a]"
          }`}
        >
          {label}
        </span>
        <span className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => setMode(mode === "request_changes" ? null : "request_changes")}
            data-testid="review-request-changes"
            aria-pressed={mode === "request_changes"}
            className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border transition-colors bg-bg text-text hover:bg-active"
          >
            <MessageSquareWarning size={12} />
            {t("Request changes")}
          </button>
          <button
            type="button"
            onClick={() => void submit("approve", "")}
            disabled={busy}
            data-testid="review-approve"
            className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border transition-colors disabled:opacity-40 bg-bg text-text hover:bg-active"
          >
            <Check size={12} />
            {t("Approve")}
          </button>
        </span>
      </div>
      {mode && (
        <div data-testid="review-comment-box">
          <MentionBox
            value={body}
            members={members}
            busy={busy}
            onChange={setBody}
            onSubmit={() => {
              if (!body.trim()) {
                onError(t("Say what needs to change"));
                return;
              }
              void submit("request_changes", body);
            }}
          />
          <button
            type="button"
            onClick={() => {
              setMode(null);
              setBody("");
            }}
            className="mt-1 text-small text-muted hover:text-text"
          >
            {t("Cancel")}
          </button>
        </div>
      )}
    </div>
  );
}
