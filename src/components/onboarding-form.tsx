"use client";

import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, LogIn, Plus, ShieldCheck } from "lucide-react";
import { UserMenu, type UserInfo } from "@/components/user-menu";
import { WorkspaceTrashList } from "@/components/workspace-trash-list";
import { createWorkspaceAction, joinWorkspaceAction } from "@/app/auth-actions";
import { markWorkspaceNoticeReadAction } from "@/app/workspace-misc-actions";
import type { DeletedWorkspace, WorkspaceDeletionNotice } from "@/lib/issues";
import { useT } from "@/components/i18n-context";
import { OtterMark } from "@/components/icons";
import { GATE, GATE_CARD, GATE_INPUT, GATE_LABEL, GATE_SMALL_BTN, GATE_TEXT, GATE_TITLE } from "@/lib/page-chrome";
import { FieldError } from "@/components/auth-form";

export function OnboardingForm({
  displayName,
  hasWorkspaces = false,
  siteAdmin = false,
  homeUrl,
  workspaceUrl,
  user,
  deletedWorkspaces = [],
  deletionNotices = [],
}: {
  displayName: string;
  hasWorkspaces?: boolean;
  siteAdmin?: boolean;
  homeUrl?: string;
  workspaceUrl?: string;
  user: UserInfo;
  deletedWorkspaces?: DeletedWorkspace[];
  deletionNotices?: WorkspaceDeletionNotice[];
}) {
  const t = useT();
  const router = useRouter();
  const [notices, setNotices] = useState(deletionNotices);
  const [tab, setTab] = useState<"create" | "join">("create");
  const [wsName, setWsName] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await createWorkspaceAction({ name: wsName, key: "" });
    setBusy(false);
    if (!result.ok) {
      setError(t(result.error));
      return;
    }
    router.push(`/${result.data.id}`);
    router.refresh();
  }

  async function join() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const code = joinCode.replace(/[^A-Z0-9]/g, "");
    if (code.length < 6) {
      setBusy(false);
      setError(t("Invalid join code"));
      return;
    }
    const result = await joinWorkspaceAction({ code: `${code.slice(0, 3)}-${code.slice(3, 6)}` });
    setBusy(false);
    if (!result.ok) {
      setError(t(result.error));
      return;
    }
    router.push(`/${result.data.id}`);
    router.refresh();
  }

  function dismissNotice(id: string) {
    setNotices((prev) => prev.filter((notice) => notice.id !== id));
    void markWorkspaceNoticeReadAction(id);
  }

  const header = (
    <div className="flex items-center gap-2">
      <OtterMark className="h-7 w-7" />
      <span className="text-body font-semibold">TaCos</span>
    </div>
  );

  return (
    <div className={`relative ${GATE}`}>
      <div className="app-auth-titlebar" aria-hidden="true" />
      <div className="app-auth-menu absolute right-4 top-3">
        <UserMenu user={user} workspaceUrl={workspaceUrl} />
      </div>
      {tab === "join" ? (
        // design-final p18/05: joining is its own card, with the code in six boxes.
        <form
          className={`${GATE_CARD} max-w-[520px]`}
          onSubmit={(e) => {
            e.preventDefault();
            void join();
          }}
        >
          {header}
          <h1 className={GATE_TITLE}>{t("Join workspace")}</h1>
          <p className={`-mt-1 ${GATE_TEXT}`}>{t("Any workspace admin can find the code in Settings → Members.")}</p>
          <div className="mt-1">
            <span id="join-code-label" className={GATE_LABEL}>{t("Join code")}</span>
            <CodeBoxes value={joinCode} onChange={(next) => { setJoinCode(next); setError(null); }} invalid={Boolean(error)} labelledBy="join-code-label" />
            {error && <FieldError>{error}</FieldError>}
          </div>
          <div className="mt-1 flex items-center gap-3">
            <button type="button" onClick={() => { setTab("create"); setError(null); }} className="inline-flex items-center gap-1.5 text-small text-muted transition-colors hover:text-text">
              <ArrowLeft size={14} aria-hidden />{t("Back")}
            </button>
            <span className="flex-1" />
            <button type="submit" disabled={busy || joinCode.replace(/[^A-Z0-9]/g, "").length === 0} className={GATE_SMALL_BTN} data-testid="join-code-submit">
              {t("Join workspace")}
            </button>
          </div>
        </form>
      ) : (
      <div className={`${GATE_CARD} max-w-[520px]`}>
        {header}
        <h1 className={GATE_TITLE}>
          {hasWorkspaces ? t("Add a workspace") : t("Welcome, {name}", { name: displayName.split(" ")[0] || displayName })}
        </h1>
        <p className={`-mt-1 ${GATE_TEXT}`}>
          {hasWorkspaces
            ? t("Create another workspace, or join a teammate's with a code.")
            : t("Create a workspace for your team, or join an existing one with a code from a teammate.")}
        </p>

        {notices.length > 0 && (
          <div className="space-y-2">
            {notices.map((notice) => (
              <div
                key={notice.id}
                className="flex items-start gap-2 rounded-lg border border-border bg-elevated/50 px-3 py-2 text-small leading-relaxed text-muted"
              >
                <span className="min-w-0 flex-1 text-pretty">
                  {notice.data?.workspaceName
                    ? t("{name} deleted the workspace “{workspace}”", {
                        name: notice.data.ownerName ?? t("The owner"),
                        workspace: notice.data.workspaceName,
                      })
                    : notice.body}
                </span>
                <button
                  type="button"
                  onClick={() => dismissNotice(notice.id)}
                  className="shrink-0 text-caption text-faint transition-colors hover:text-text"
                >
                  {t("Dismiss")}
                </button>
              </div>
            ))}
          </div>
        )}

        <div role="group" aria-label={t("Add a workspace")} className="grid grid-cols-2 gap-3">
          <Choice on icon={<Plus />} title={t("Create workspace")} body={t("You are the owner and can invite people later.")} onClick={() => setError(null)} />
          <Choice icon={<LogIn />} title={t("Join with code")} body={t("Any workspace admin can find the code in Settings → Members.")} onClick={() => { setTab("join"); setError(null); }} />
        </div>

        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <div>
            <div className="space-y-1.5">
              <label className="block">
                <span className={GATE_LABEL}>{t("Workspace name")}</span>
                <input autoFocus spellCheck={false} value={wsName} onChange={(e) => setWsName(e.target.value)} className={GATE_INPUT} placeholder={t("e.g. Acme Inc")} />
              </label>
              <p className="text-small leading-relaxed text-faint">{t("Each project gets its own task prefix, like CORE-1. You choose it when you create the project.")}</p>
            </div>
            {error && <FieldError>{error}</FieldError>}
          </div>
          <div className="flex items-center gap-4">
            <p className="min-w-0 flex-1 text-small leading-relaxed text-faint">
              {t("Wrong account? Switch back from the avatar menu at the top right.")}
              {siteAdmin && homeUrl !== "/admin" && (
                <Link href="/admin" className="ml-2 inline-flex items-center gap-1 text-muted transition-colors hover:text-text">
                  <ShieldCheck size={13} /> {t("Admin console")}
                </Link>
              )}
            </p>
            {hasWorkspaces && (
              <button type="button" onClick={() => router.back()} className="text-small text-muted transition-colors hover:text-text">{t("Back")}</button>
            )}
            <button type="submit" disabled={busy || !wsName.trim()} className={GATE_SMALL_BTN}>{t("Create workspace")}</button>
          </div>
        </form>

        {deletedWorkspaces.length > 0 && (
          <div className="text-left">
            <WorkspaceTrashList items={deletedWorkspaces} />
          </div>
        )}
      </div>
      )}
    </div>
  );
}

function Choice({ on = false, icon, title, body, onClick }: { on?: boolean; icon: ReactNode; title: string; body: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`flex flex-col items-start rounded-xl border bg-bg px-3.5 pb-3.5 pt-3 text-left transition-colors ${on ? "border-border-strong shadow-[0_1px_3px_rgba(0,0,0,0.08)]" : "border-border hover:border-border-strong"}`}
    >
      <span className="mb-2.5 grid size-8 place-items-center rounded-lg border border-border bg-surface text-muted [&>svg]:size-4" aria-hidden>{icon}</span>
      <span className="text-balance text-body font-medium text-text">{title}</span>
      <span className="mt-1 text-pretty text-small leading-normal text-muted">{body}</span>
    </button>
  );
}

// Six boxes for a join code (ABC-123): typing moves on, Backspace moves back, a pasted
// code fills every box.
function CodeBoxes({ value, onChange, invalid, labelledBy }: { value: string; onChange: (next: string) => void; invalid: boolean; labelledBy: string }) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const chars = value.replace(/[^A-Z0-9]/g, "").slice(0, 6).padEnd(6, " ").split("");
  const set = (index: number, text: string) => {
    const clean = text.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const next = [...chars];
    if (clean.length > 1) {
      clean.slice(0, 6 - index).split("").forEach((char, offset) => { next[index + offset] = char; });
      onChange(next.join("").replace(/ /g, ""));
      refs.current[Math.min(5, index + clean.length)]?.focus();
      return;
    }
    next[index] = clean || " ";
    onChange(next.join("").trimEnd().replace(/ /g, ""));
    if (clean && index < 5) refs.current[index + 1]?.focus();
  };
  const box = (index: number) => (
    <input
      key={index}
      ref={(node) => { refs.current[index] = node; }}
      value={chars[index].trim()}
      onChange={(e) => set(index, e.target.value.slice(-1) || "")}
      onPaste={(e) => { e.preventDefault(); set(index, e.clipboardData.getData("text")); }}
      onKeyDown={(e) => { if (e.key === "Backspace" && !chars[index].trim() && index > 0) refs.current[index - 1]?.focus(); }}
      aria-label={`${index + 1}`}
      aria-invalid={invalid || undefined}
      autoFocus={index === 0}
      inputMode="text"
      autoComplete="off"
      maxLength={2}
      className={`h-11 w-full min-w-0 rounded-[9px] border border-border bg-bg text-center font-mono text-lead font-semibold uppercase tabular-nums text-text focus:border-border-strong focus:shadow-[0_0_0_3px_var(--color-active)] focus:outline-none`}
      data-testid="join-code-box"
    />
  );
  return (
    <div role="group" aria-labelledby={labelledBy} className="grid grid-cols-[1fr_1fr_1fr_auto_1fr_1fr_1fr] items-center gap-2">
      {[0, 1, 2].map(box)}
      <span className="px-0.5 text-faint" aria-hidden>–</span>
      {[3, 4, 5].map(box)}
    </div>
  );
}
