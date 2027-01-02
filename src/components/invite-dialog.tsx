"use client";

import { useState, useSyncExternalStore } from "react";
import { ChevronDown, Copy, Link2, RefreshCw } from "lucide-react";
import { useT } from "@/components/i18n-context";
import { Menu, MenuItem } from "@/components/menu";
import { DialogFrame, DIALOG_LABEL } from "@/components/ui/dialog-frame";
import { inviteTeammatesAction, rotateJoinInviteAction } from "@/app/auth-actions";
import type { JoinInvite } from "@/lib/issues";

// The invite URL is only knowable in the browser; useSyncExternalStore lets the server render
// the empty snapshot and the client swap in the real origin after hydration.
const NO_SUBSCRIBE = () => () => {};

const FIELD = "flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[9px] border border-border bg-bg px-3 text-body text-text";
const GHOST_BTN = "inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-small text-muted transition-colors hover:bg-active hover:text-text [&>svg]:size-3.5";
const PRIMARY = "inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-border-strong bg-bg px-3 text-small font-medium text-text transition-colors hover:bg-active disabled:opacity-50";

function entriesOf(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).map((entry) => entry.trim()).filter(Boolean))];
}

function expiryLabel(expiresAt: string | null, t: ReturnType<typeof useT>): string {
  if (!expiresAt) return t("Doesn’t expire");
  const left = new Date(expiresAt).getTime() - Date.now();
  if (left <= 0) return t("Expired");
  // Whole days left: a code made a minute ago "Expires in 7 days".
  const days = Math.floor(left / 86_400_000);
  if (days === 0) return t("Expires today");
  return days === 1 ? t("Expires tomorrow") : t("Expires in {n} days", { n: days });
}

/**
 * Invite teammates (design-final-20261204 p14/03): emails or user names with one role, the
 * invite link, and the join code with when it expires. TaCos sends no mail: an existing account
 * joins at once, and an address without an account is told to use the link.
 */
export function InviteDialog({
  workspaceId,
  isAdmin = false,
  invite: initialInvite,
  from,
  onClose,
}: {
  workspaceId: string;
  isAdmin?: boolean;
  invite: JoinInvite | null;
  /** The head text; the dialog is named by it. */
  from?: string;
  onClose: () => void;
}) {
  const t = useT();
  const origin = useSyncExternalStore(NO_SUBSCRIBE, () => window.location.origin, () => "");
  const [invite, setInvite] = useState(initialInvite);
  const [copied, setCopied] = useState(false);
  const [text, setText] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const link = invite && origin ? `${origin}/join/${invite.code}` : null;
  const entries = entriesOf(text);

  async function send() {
    if (!entries.length || busy) return;
    setBusy(true);
    setMessage(null);
    const result = await inviteTeammatesAction(workspaceId, entries, role);
    setBusy(false);
    if (!result.ok) {
      setMessage({ ok: false, text: t(result.error) });
      return;
    }
    const { added, already, noAccount } = result.data;
    const parts: string[] = [];
    if (added.length) parts.push(t("{names} joined the workspace.", { names: added.map((user) => user.displayName).join(", ") }));
    if (already.length) parts.push(t("{names} already in it.", { names: already.join(", ") }));
    if (noAccount.length) parts.push(t("No account for {names} yet: send them the invite link.", { names: noAccount.join(", ") }));
    setMessage({ ok: noAccount.length === 0, text: parts.join(" ") });
    setText(noAccount.join(", "));
  }

  async function newCode() {
    const result = await rotateJoinInviteAction(workspaceId);
    if (result.ok) setInvite(result.data);
  }

  async function copyLink() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      // Clipboard permission denied: the link is on screen to copy by hand.
    }
  }

  return (
    <DialogFrame
      onClose={onClose}
      from={from ?? t("Invite teammates")}
      top={150}
      footer={(
        <>
          <span className="text-small text-faint">{t("Invites are for this workspace only.")}</span>
          <span className="flex-1" />
          <button type="button" onClick={onClose} className={GHOST_BTN}>{t("Cancel")}</button>
          {isAdmin && (
            <button type="button" disabled={!entries.length || busy} onClick={() => void send()} className={`${PRIMARY} tabular-nums`} data-invite-send>
              {entries.length === 0 ? t("Send invites") : entries.length === 1 ? t("Send 1 invite") : t("Send {n} invites", { n: entries.length })}
            </button>
          )}
        </>
      )}
    >
      <div className="flex flex-col gap-3.5">
        {isAdmin && (
          <div>
            <div className={`${DIALOG_LABEL} mb-1.5`}>{t("Email")}</div>
            <div className="flex items-center gap-2">
              <input
                autoFocus
                value={text}
                onChange={(event) => { setText(event.target.value); setMessage(null); }}
                onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }}
                aria-label={t("Email")}
                placeholder={t("Emails or user names, separated by commas")}
                className={`${FIELD} outline-none placeholder:text-faint focus:border-border-strong focus:shadow-[0_0_0_3px_var(--color-active)]`}
              />
              <Menu
                align="right"
                width={160}
                ariaLabel={t("Role")}
                triggerClassName="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-bg px-[9px] text-small text-text hover:bg-active [&>svg]:size-[13px] [&>svg]:text-muted"
                trigger={<>{role === "admin" ? t("Co-admin") : t("Member")}<ChevronDown /></>}
              >
                {(close) => (
                  <>
                    <MenuItem active={role === "member"} onSelect={() => { setRole("member"); close(); }}>{t("Member")}</MenuItem>
                    <MenuItem active={role === "admin"} onSelect={() => { setRole("admin"); close(); }}>{t("Co-admin")}</MenuItem>
                  </>
                )}
              </Menu>
            </div>
            {message && <p className={`mt-1.5 text-small ${message.ok ? "text-muted" : "text-danger"}`} role="status">{message.text}</p>}
          </div>
        )}
        <div>
          <div className={`${DIALOG_LABEL} mb-1.5`}>{t("Invite link")}</div>
          <div className="flex items-center gap-2">
            <span className={`${FIELD} text-muted`}>
              <Link2 size={14} className="shrink-0 text-faint" aria-hidden />
              <span className="truncate font-mono text-small" data-testid="invite-link">{link ? link.replace(/^https?:\/\//, "") : t("No active code")}</span>
            </span>
            <button type="button" disabled={!link} onClick={() => void copyLink()} className={GHOST_BTN}>
              <Copy />{copied ? t("Copied") : t("Copy link")}
            </button>
          </div>
        </div>
        <div>
          <div className={`${DIALOG_LABEL} mb-1.5`}>{t("Join code")}</div>
          <div className="flex items-center gap-2">
            {invite ? (
              <>
                <span className="font-mono text-title font-semibold leading-none tracking-[.12em] text-text" data-testid="join-code">{invite.code}</span>
                <span className="ml-1.5 text-small tabular-nums text-faint">{expiryLabel(invite.expiresAt, t)}</span>
              </>
            ) : (
              <span className="text-small text-faint">{t("No active code")}</span>
            )}
            <span className="flex-1" />
            {isAdmin && (
              <button type="button" onClick={() => void newCode()} className="inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-small text-muted transition-colors hover:bg-active hover:text-text [&>svg]:size-3.5">
                <RefreshCw />{t("New code")}
              </button>
            )}
          </div>
        </div>
      </div>
    </DialogFrame>
  );
}
