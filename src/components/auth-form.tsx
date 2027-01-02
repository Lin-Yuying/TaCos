"use client";

import { useState } from "react";
import Link from "next/link";
import { loginAction, registerAction } from "@/app/auth-actions";
import { CircleAlert } from "lucide-react";
import { OtterMark } from "@/components/icons";
import { useT } from "@/components/i18n-context";
import { GATE, GATE_BTN, GATE_CARD, GATE_INPUT, GATE_LABEL, GATE_LINK, GATE_TEXT, GATE_TITLE } from "@/lib/page-chrome";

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
  // design-final p18/03: a password that is too short is marked on the field itself.
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const recoveryHref = invite
    ? `/forgot-password?invite=${encodeURIComponent(invite)}`
    : addAccountBackHref ? "/forgot-password?add_account=1" : "/forgot-password";

  async function submit() {
    if (busy) return;
    setError(null);
    setPasswordError(null);
    if (mode === "register" && password.length < 8) {
      setPasswordError(t("At least 8 characters"));
      return;
    }
    setBusy(true);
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
          <span translate="no" className="text-body font-semibold">TaCos</span>
        </div>
        <h1 className={GATE_TITLE}>
          {addAccountBackHref ? t("Add account") : mode === "login" ? t("Sign in") : t("Create your account")}
        </h1>
        {addAccountBackHref && <p className={`-mt-1 ${GATE_TEXT}`}>{t("Sign in to another account to add it to the account switcher.")}</p>}
        {mode === "register" && (
          <p className={`-mt-1 ${GATE_TEXT}`}>{t("Open registration. Join an existing workspace with a code, or create your own.")}</p>
        )}

        <form
          className="flex flex-col gap-3.5"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <label className="block">
            <span className={GATE_LABEL}>{t("Username")}</span>
            <input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" spellCheck={false} autoCapitalize="none" className={GATE_INPUT} placeholder={t("e.g. alex")} />
          </label>
          {mode === "register" && (
            <label className="block">
              <span className={GATE_LABEL}>{t("Display name")}</span>
              <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} className={GATE_INPUT} placeholder={t("e.g. Alex Chen")} />
            </label>
          )}
          <div>
            <label htmlFor="auth-password" className={GATE_LABEL}>{t("Password")}</label>
            <input
              id="auth-password"
              type="password"
              value={password}
              onChange={(e) => { setPassword(e.target.value); setPasswordError(null); }}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              aria-invalid={passwordError ? true : undefined}
              aria-describedby={passwordError ? "auth-password-error" : undefined}
              className={GATE_INPUT}
            />
            {passwordError && <FieldError id="auth-password-error">{passwordError}</FieldError>}
          </div>

          {error && <FieldError>{t(error)}</FieldError>}

          <button type="submit" disabled={busy || !username.trim() || !password} className={`mt-1 ${GATE_BTN}`}>
            {addAccountBackHref ? t("Add account") : mode === "login" ? t("Sign in") : t("Create account")}
          </button>
        </form>

        <div className="mt-1 text-center text-small text-muted">
          {addAccountBackHref ? (
            <Link href={addAccountBackHref} className={GATE_LINK}>{t("Back to current account")}</Link>
          ) : mode === "login" ? (
            <>
              <Link href={recoveryHref} className={GATE_LINK}>{t("Forgot password?")}</Link>
              {" · "}{t("No account yet?")}{" "}
              <Link href={invite ? `/register?invite=${encodeURIComponent(invite)}` : "/register"} className={GATE_LINK}>{t("Register")}</Link>
            </>
          ) : (
            <>
              {t("Already registered?")}{" "}
              <Link href={invite ? `/login?invite=${encodeURIComponent(invite)}` : "/login"} className={GATE_LINK}>{t("Sign in")}</Link>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** A red line with an alert icon under a field (design-final p18/03, p18/05). */
export function FieldError({ id, children }: { id?: string; children: React.ReactNode }) {
  return (
    <p id={id} role="alert" className="mt-1.5 flex items-start gap-1.5 text-small text-danger">
      <CircleAlert size={14} aria-hidden className="mt-[3px] shrink-0" />{children}
    </p>
  );
}
