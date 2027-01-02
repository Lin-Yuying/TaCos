"use client";

import { useState } from "react";
import Link from "next/link";
import { joinWorkspaceAction, logoutAction } from "@/app/auth-actions";
import { OtterMark, WorkspaceMark } from "@/components/icons";
import { AssigneeAvatar } from "@/components/issue-table";
import type { InviteSummary } from "@/lib/issues";
import { stopUserRunner } from "@/components/runner-bridge";
import { useT } from "@/components/i18n-context";
import { GATE, GATE_BTN, GATE_CARD, GATE_LINK, GATE_SMALL_BTN, GATE_TEXT, GATE_TITLE } from "@/lib/page-chrome";

export function JoinInvite({
  code,
  workspace,
  displayName,
  userId,
}: {
  code: string;
  workspace: InviteSummary | null;
  displayName: string;
  userId: string;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function join() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await joinWorkspaceAction({ code });
    setBusy(false);
    if (!result.ok) {
      setError(t(result.error));
      return;
    }
    window.location.href = `/${result.data.id}`;
  }

  // Signing out first: /login sends a signed-in visitor straight back to this invite.
  async function switchAccount() {
    if (busy) return;
    setBusy(true);
    await stopUserRunner(userId);
    await logoutAction();
    window.location.href = `/login?invite=${encodeURIComponent(code)}`;
  }

  return (
    <div className={GATE}>
      <div className="app-auth-titlebar" aria-hidden="true" />
      <div className={GATE_CARD}>
        <div className="flex items-center gap-2">
          <OtterMark className="h-7 w-7" />
          <span className="text-body font-semibold">TaCos</span>
        </div>
        {workspace ? (
          <>
            <h1 className={GATE_TITLE}>{t("Join {name}", { name: workspace.name })}</h1>
            <div className="flex items-center gap-3 rounded-xl border border-border px-3.5 py-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-[10px] border border-border bg-surface"><WorkspaceMark icon={workspace.icon} className="size-7" /></span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-body font-medium text-text">{workspace.name}</div>
                <div className="mt-0.5 text-small tabular-nums text-muted">
                  {workspace.members === 1 ? t("1 member") : t("{n} members", { n: workspace.members })} · {workspace.agents === 1 ? t("1 agent") : t("{n} agents", { n: workspace.agents })}
                </div>
              </div>
              <span className="flex pr-0.5" aria-hidden>
                {workspace.faces.map((face) => (
                  <span key={face.id} className="-ml-1.5 rounded-full shadow-[0_0_0_2px_var(--color-bg)] first:ml-0">
                    <AssigneeAvatar displayName={face.displayName} avatar={face.avatar} size={18} />
                  </span>
                ))}
              </span>
            </div>
            <p className={GATE_TEXT}>{t("You are signed in as {name}. You were invited to this workspace.", { name: displayName })}</p>
            <button type="button" data-testid="join-invite" disabled={busy} onClick={() => void join()} className={GATE_BTN}>
              {busy ? t("Joining…") : t("Join workspace")}
            </button>
            <div className="text-center text-small">
              <button type="button" disabled={busy} onClick={() => void switchAccount()} className={`${GATE_LINK} disabled:opacity-60`}>
                {t("Use a different account")}
              </button>
            </div>
          </>
        ) : (
          <>
            <h1 className={GATE_TITLE}>{t("This invite link no longer works")}</h1>
            <p className={`-mt-1 ${GATE_TEXT}`}>{t("Ask a workspace admin for a new link.")}</p>
            <div className="flex items-center gap-3">
              <button type="button" disabled={busy} onClick={() => void switchAccount()} className="text-small text-muted transition-colors hover:text-text disabled:opacity-60">
                {t("Use a different account")}
              </button>
              <span className="flex-1" />
              <Link href="/" className={GATE_SMALL_BTN}>{t("Go home")}</Link>
            </div>
          </>
        )}
        {error && <p className="text-small text-danger">{error}</p>}
      </div>
    </div>
  );
}
