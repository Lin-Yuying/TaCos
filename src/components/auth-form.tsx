"use client";

import { useState } from "react";
import Link from "next/link";
import { loginAction, registerAction } from "@/app/auth-actions";
import { OtterMark } from "@/components/icons";
import { useT } from "@/components/i18n-context";
import { GATE, GATE_CARD, GATE_INPUT } from "@/lib/page-chrome";

// invite: H-COLLAB-12 join code from an invite link; after sign-in the user goes back
// to /join/<code>.
export function AuthForm({ mode, invite, addAccountBackHref }: {
  mode: "login" | "register";
  invite?: string;
  addAccountBackHref?: string;
}) {
  const t = useT();
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const recoveryHref = invite
    ? `/forgot-password?invite=${encodeURIComponent(invite)}`
    : addAccountBackHref ? "/forgot-password?add_account=1" : "/forgot-password";

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result =
        mode === "login"
          ? await loginAction({ username, password, addingAccount: Boolean(addAccountBackHref) })
          : await registerAction({ username, displayName, password });
      if (!result.ok) {
        setError(t(result.error));
        return;
      }
      // Server-picked: the account's own last workspace, never the previous account's.
      const next = invite ? `/join/${encodeURIComponent(invite)}` : result.data.next;
      if (addAccountBackHref) window.location.replace(next);
      else window.location.href = next;
    } catch {
      setError(t("Could not reach the server. Reload the page and try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={GATE}>
      <div className="app-auth-titlebar" aria-hidden="true" />
      <div className={GATE_CARD}>
        <div className="flex items-center gap-2">
          <OtterMark className="h-7 w-7" />
          <span className="text-body font-semibold">TaCos</span>
        </div>
        <h1 className="text-title font-semibold">
          {addAccountBackHref ? t("Add account") : mode === "login" ? t("Sign in") : t("Create your account")}
        </h1>
        {addAccountBackHref && (
          <p className="text-body text-muted">{t("Sign in to another account to add it to the account switcher.")}</p>
        )}
        {mode === "register" && (
          <p className="text-body text-muted">
            {t("Open registration. Join an existing workspace with a code, or create your own.")}
          </p>
        )}

        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <label className="block">
            <span className="mb-1 block text-small font-medium text-muted">{t("Username")}</span>
            <input
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              className={GATE_INPUT}
              placeholder={t("e.g. alex")}
            />
          </label>
          {mode === "register" && (
            <label className="block">
              <span className="mb-1 block text-small font-medium text-muted">{t("Display name")}</span>
              <input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className={GATE_INPUT}
                placeholder={t("e.g. Alex Chen")}
              />
            </label>
          )}
          <div>
            <div className="mb-1 flex items-baseline justify-between gap-2 text-small">
              <label htmlFor="auth-password" className="font-medium text-muted">{t("Password")}</label>
              {mode === "login" && (
                <Link href={recoveryHref} className="text-accent hover:underline">
                  {t("Forgot password?")}
                </Link>
              )}
            </div>
            <input
              id="auth-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              className={GATE_INPUT}
              placeholder={mode === "register" ? t("At least 8 characters") : ""}
            />
          </div>

          {error && <div className="text-small text-danger">{t(error)}</div>}

          <button
            type="submit"
            disabled={busy || !username.trim() || !password}
            className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small w-full bg-accent font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-40"
          >
            {addAccountBackHref ? t("Add account") : mode === "login" ? t("Sign in") : t("Create account")}
          </button>
        </form>

        <div className="text-center text-small text-muted">
          {addAccountBackHref ? (
            <Link href={addAccountBackHref} className="text-accent hover:underline">
              {t("Back to current account")}
            </Link>
          ) : mode === "login" ? (
            <>
              {t("No account yet?")}{" "}
              <Link href={invite ? `/register?invite=${encodeURIComponent(invite)}` : "/register"} className="text-accent hover:underline">
                {t("Register")}
              </Link>
            </>
          ) : (
            <>
              {t("Already registered?")}{" "}
              <Link href={invite ? `/login?invite=${encodeURIComponent(invite)}` : "/login"} className="text-accent hover:underline">
                {t("Sign in")}
              </Link>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
