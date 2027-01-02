"use client";

import { useEffect, useState } from "react";
import { Check, ChevronDown, ChevronRight, Copy, ExternalLink, Plug, Terminal, X } from "lucide-react";
import type { HarnessAcpStatusView, HarnessLoginLaunchResult, HarnessProbeResult } from "@/app/ai-actions";
import { HARNESS_META } from "@/lib/harness/meta";
import type { HarnessStatus } from "@/lib/harness/types";
import { useT } from "@/components/i18n-context";
import { Modal, MODAL_BODY, MODAL_FOOT, MODAL_HEAD, MODAL_TITLE } from "@/components/ui/modal";
import { Switch } from "@/components/ui/switch";
import { SETTINGS_GHOST_BTN, SETTINGS_PRIMARY_BTN } from "@/components/settings-parts";

const MONO_INPUT = "h-9 w-full min-w-0 rounded-[9px] border border-border bg-bg px-3 font-mono text-small text-text placeholder:text-faint focus:border-border-strong focus:shadow-[0_0_0_3px_var(--color-active)] focus:outline-none disabled:text-muted";

function InlineCopyButton({ text }: { text: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      className={SETTINGS_GHOST_BTN}
    >
      {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      {copied ? t("Copied") : t("Copy")}
    </button>
  );
}

export function HarnessLoginModal({
  row,
  launch,
  busy,
  waiting,
  error,
  onStart,
  onCheckNow,
  onClose,
}: {
  row: HarnessStatus;
  launch: HarnessLoginLaunchResult | null;
  busy: boolean;
  waiting: boolean;
  error: string | null;
  onStart: () => void;
  onCheckNow: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const meta = HARNESS_META[row.id];
  const vendor = meta.ownAccount ?? row.label;
  const cmd = launch?.command ?? meta.loginCommand ?? "";
  const authFile = launch?.authFile ?? meta.authFile;
  const isTerminal = (launch?.loginKind ?? meta.loginKind) === "terminal";

  // Poll silently every 2.5s while waiting for OAuth sign-in to complete.
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => onCheckNow(), 2500);
    return () => window.clearInterval(timer);
  }, [waiting, onCheckNow]);

  return (
    <Modal open onClose={onClose} title={t("Sign in to {name} ({vendor})", { name: row.label, vendor })} className="max-w-[440px]" bare>
      <div className={MODAL_HEAD}>
        <span className={MODAL_TITLE}>{t("Sign in to {name} ({vendor})", { name: row.label, vendor })}</span>
        <button type="button" onClick={onClose} aria-label={t("Close")} className="rounded-md p-1 text-faint hover:bg-elevated hover:text-text">
          <X size={16} aria-hidden />
        </button>
      </div>
      <div className={`${MODAL_BODY} space-y-3`}>
        <p className="text-small leading-relaxed text-faint">
          {authFile
            ? t("TaCos uses your local CLI sign-in and checks {file} automatically. You never enter passwords in TaCos.", { file: authFile })
            : t("Complete sign-in using the local CLI, then click check now.")}
        </p>

        {waiting ? (
          <div className="space-y-2 rounded-lg border border-border bg-surface p-3">
            <div className="flex items-center gap-2 text-small text-text">
              <span className="inline-block size-2 animate-pulse rounded-full bg-text" aria-hidden />
              <span>{t("Waiting for sign-in to finish. Checking automatically…")}</span>
            </div>
            {launch?.url && (
              <a
                href={launch.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 break-all font-mono text-meta text-muted underline hover:text-text"
              >
                {launch.url}
                <ExternalLink size={12} aria-hidden />
              </a>
            )}
            {launch?.code && (
              <div className="flex items-center gap-2 text-small text-muted">
                <span>{t("Code:")}</span>
                <code className="rounded bg-elevated px-1.5 py-0.5 font-mono text-[0.9em] tracking-[0.04em] tabular-nums text-text">{launch.code}</code>
              </div>
            )}
          </div>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={onStart}
            className={`${SETTINGS_PRIMARY_BTN} h-9 w-full justify-center`}
          >
            {isTerminal ? <Terminal aria-hidden /> : <ExternalLink aria-hidden />}
            {busy
              ? t("Starting…")
              : isTerminal
                ? t("Show terminal command")
                : t("Sign in with {vendor}", { vendor })}
          </button>
        )}

        {cmd && (
          <div className="space-y-1.5 pt-2">
            <div className="text-small text-faint">{t("Or run directly in Terminal:")}</div>
            <div className="flex items-center gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5">
              <code className="min-w-0 flex-1 truncate font-mono text-meta text-text">{cmd}</code>
              <InlineCopyButton text={cmd} />
            </div>
          </div>
        )}

        {error && <div className="text-small text-danger">{t(error)}</div>}
      </div>
      <div className={MODAL_FOOT}>
        <button type="button" onClick={onClose} className={SETTINGS_GHOST_BTN}>{t("Cancel")}</button>
        <button type="button" onClick={onCheckNow} className="inline-flex h-[30px] shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-small font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-40">{t("I've signed in — check now")}</button>
      </div>
    </Modal>
  );
}

export function HarnessConfigModal({
  row,
  canEditBinary,
  serverMode,
  busy,
  error,
  onSave,
  onClose,
}: {
  row: HarnessStatus;
  canEditBinary: boolean;
  serverMode: boolean;
  busy: boolean;
  error: string | null;
  onSave: (patch: { allowApi?: boolean; customBinary?: string | null }) => void;
  onClose: () => void;
}) {
  const t = useT();
  const meta = HARNESS_META[row.id];
  const [customBinary, setCustomBinary] = useState(row.customBinary ?? "");
  const [allowApi, setAllowApi] = useState(row.allowApi !== false);
  const effectivePath = row.customBinary || row.binary;

  return (
    <Modal open onClose={onClose} title={t("{name} · Path and options", { name: row.label })} className="max-w-[460px]" bare>
      <div className={MODAL_HEAD}>
        <span className={MODAL_TITLE}>{t("{name} · Path and options", { name: row.label })}</span>
        <button type="button" onClick={onClose} aria-label={t("Close")} className="rounded-md p-1 text-faint hover:bg-elevated hover:text-text">
          <X size={16} aria-hidden />
        </button>
      </div>
      <div className={`${MODAL_BODY} space-y-4`}>
        <div className="space-y-1.5">
          <div className="text-small text-faint">{t("Detected binary path")}</div>
          <div className="flex items-center gap-2 rounded-lg border border-border bg-surface px-2.5 py-2">
            <code className="min-w-0 flex-1 break-all font-mono text-meta text-text">
              {effectivePath || t("Not found on PATH or standard directories")}
            </code>
            {effectivePath && <InlineCopyButton text={effectivePath} />}
          </div>
        </div>

        {!serverMode && canEditBinary && (
          <div className="space-y-1.5">
            <label htmlFor={`harness-bin-${row.id}`} className="block text-small text-faint">
              {t("Custom binary path")}
            </label>
            <div className="flex items-center gap-2">
              <input
                id={`harness-bin-${row.id}`}
                value={customBinary}
                onChange={(e) => setCustomBinary(e.target.value)}
                placeholder={t("Leave empty for auto-detect")}
                spellCheck={false}
                className={MONO_INPUT}
              />
              {customBinary && (
                <button type="button" onClick={() => setCustomBinary("")} className={SETTINGS_GHOST_BTN}>
                  {t("Reset")}
                </button>
              )}
            </div>
          </div>
        )}

        {meta.authType === "dual" && (
          <div className="flex items-start justify-between gap-4 border-t border-border-soft pt-3.5">
            <div className="min-w-0">
              <div className="text-body text-text">{t("Allow my Model API")}</div>
              <div className="mt-1 text-small leading-relaxed text-faint">
                {t("Turn off to keep this engine strictly on its own sign-in.")}
              </div>
            </div>
            <Switch
              checked={allowApi}
              disabled={busy}
              onChange={setAllowApi}
              label={t("Allow my Model API")}
            />
          </div>
        )}

        {meta.id === "claude" && (
          <p className="text-small leading-relaxed text-faint">
            {t("Claude Code runs only with your Anthropic-format API key. TaCos never drives a Claude subscription.")}
          </p>
        )}
        {meta.id === "pi" && (
          <p className="text-small leading-relaxed text-faint">
            {t("Pi runs only with your own API key from Settings → Model API.")}
          </p>
        )}
        {meta.id === "agy" && (
          <p className="text-small leading-relaxed text-faint">
            {t("Antigravity uses its own Google sign-in only and updates with agy update.")}
          </p>
        )}

        {error && <div className="text-small text-danger">{t(error)}</div>}
      </div>
      <div className={MODAL_FOOT}>
        <button type="button" onClick={onClose} className={SETTINGS_GHOST_BTN}>{t("Cancel")}</button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            const patch: { allowApi?: boolean; customBinary?: string | null } = {};
            if (meta.authType === "dual" && allowApi !== (row.allowApi !== false)) {
              patch.allowApi = allowApi;
            }
            if (!serverMode && canEditBinary && customBinary.trim() !== (row.customBinary ?? "")) {
              patch.customBinary = customBinary.trim() || null;
            }
            onSave(patch);
          }}
          className={SETTINGS_PRIMARY_BTN}
        >
          {busy ? t("Saving…") : t("Save")}
        </button>
      </div>
    </Modal>
  );
}

export function HarnessAcpDisclosure({
  status,
  canEditBinary,
  serverMode,
  offline,
  busy,
  probe,
  error,
  onToggle,
  onSaveBinary,
  onTest,
}: {
  status: HarnessAcpStatusView;
  canEditBinary: boolean;
  serverMode: boolean;
  offline: boolean;
  busy: boolean;
  probe: HarnessProbeResult | null;
  error: string | null;
  onToggle: (enabled: boolean) => void;
  onSaveBinary: (binary: string | null) => void;
  onTest: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [bin, setBin] = useState(status.customBinary ?? "");

  useEffect(() => {
    setBin(status.customBinary ?? "");
  }, [status.customBinary]);

  const configured = Boolean(status.envSet || status.customBinary || status.detect?.installed);
  const activePath = status.customBinary || status.detect?.binary || "";

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 py-1 text-small font-medium text-muted hover:text-text"
      >
        {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        <span>{t("Custom ACP agent")}</span>
        {configured && status.detect?.ready && <span className="inline-block size-[6px] rounded-full bg-[#4cb782]" aria-hidden />}
      </button>
      {open && (
        <div className="mt-1.5 space-y-3 rounded-xl border border-border bg-bg p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="grid size-7 shrink-0 place-items-center rounded-lg border border-border bg-surface text-muted">
                <Plug size={14} aria-hidden />
              </span>
              <div className="min-w-0">
                <div className="text-body font-medium text-text">{t("ACP agent")}</div>
                <div className="truncate font-mono text-meta text-faint">
                  {activePath || t("Not configured (set TACOS_ACP_BIN or a custom path)")}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy || offline || !configured}
                onClick={onTest}
                className={SETTINGS_GHOST_BTN}
              >
                {t("Test")}
              </button>
              <Switch
                checked={status.enabled}
                disabled={busy}
                onChange={onToggle}
                label={t("Custom ACP agent")}
              />
            </div>
          </div>

          {!serverMode && canEditBinary && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={bin}
                onChange={(e) => setBin(e.target.value)}
                placeholder="/usr/local/bin/my-acp-agent"
                spellCheck={false}
                aria-label={t("Custom binary path")}
                className={`${MONO_INPUT} flex-1`}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => onSaveBinary(bin.trim() || null)}
                className={SETTINGS_GHOST_BTN}
              >
                {t("Save")}
              </button>
            </div>
          )}

          {probe && (
            <div className={`text-small tabular-nums ${probe.ok ? "text-[#17694a]" : "text-danger"}`}>
              {probe.ok
                ? t("Binary executable · {ms} ms", { ms: String(probe.ms) })
                : t(probe.error ?? "Not configured")}
            </div>
          )}
          {error && <div className="text-small text-danger">{t(error)}</div>}
        </div>
      )}
    </div>
  );
}
