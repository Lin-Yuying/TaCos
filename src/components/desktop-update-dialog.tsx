"use client";

import { Download, RotateCw, ShieldCheck, ShieldAlert, X } from "lucide-react";
import { useLocale, useT } from "@/components/i18n-context";
import { Modal } from "@/components/ui/modal";
import { ICON_BTN, PRIMARY_BTN } from "@/components/ui/page-head";
import type { AppUpdateStatus } from "./desktop-app-update-button";

const TEXT_BTN = "inline-flex h-[30px] items-center rounded-lg px-2.5 text-small text-muted transition-colors hover:bg-active hover:text-text";

// Release notes arrive as plain text or simple markdown; each non-empty line becomes a bullet.
function noteLines(notes: string | null | undefined): string[] {
  return (notes ?? "")
    .replace(/<[^>]+>/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+\.)\s*/, "").trim())
    .filter((line) => line && !/^#+\s/.test(line));
}

/**
 * design-final p20/04: what the new desktop version is — versions, release date, signature,
 * release notes — with Close updates and Install and restart.
 */
export function DesktopUpdateDialog({ open, onClose, status, onInstall }: {
  open: boolean; onClose: () => void; status: AppUpdateStatus | null; onInstall: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const released = status?.releaseDate
    ? new Date(status.releaseDate).toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric" })
    : null;
  const notes = noteLines(status?.releaseNotes);
  const ready = status?.state === "downloaded";
  const row = (label: string, value: React.ReactNode) => (
    <><dt className="text-small text-muted">{label}</dt><dd className="text-body text-text">{value}</dd></>
  );
  return (
    <Modal open={open} onClose={onClose} title={t("New version available")} className="max-w-[520px] !top-[120px]" bare>
      <div data-testid="desktop-update-dialog">
        <div className="flex h-12 items-center gap-1.5 pl-5 pr-2.5 text-small text-muted">
          <span>{t("Desktop app")}</span>
          <button type="button" onClick={onClose} aria-label={t("Close")} className={`${ICON_BTN} ml-auto`}><X size={16} /></button>
        </div>
        <div className="px-5 pb-4">
          <h2 className="text-lead font-semibold text-text">{ready ? t("Ready to install") : t("New version available")}</h2>
          <dl className="mt-3 grid grid-cols-[130px_1fr] items-baseline gap-y-2">
            {row(t("Current version"), status?.currentVersion ? <span className="font-mono text-[0.875em] tabular-nums">{status.currentVersion}</span> : "—")}
            {row(t("Available version"), status?.availableVersion ? <><span className="font-mono text-[0.875em] tabular-nums">{status.availableVersion}</span> · {t("Stable channel")}</> : "—")}
            {released ? row(t("Released"), <span className="tabular-nums">{released}</span>) : null}
            {row(t("Signature"), status?.unsigned
              ? <span className="inline-flex items-center gap-1.5 text-update-text"><ShieldAlert size={14} />{t("Unsigned build")}</span>
              : status?.unsigned === false
                ? <span className="inline-flex items-center gap-1.5 text-[#2f7d5b]"><ShieldCheck size={14} />{t("Signed build")}</span>
                : <span className="text-muted">{t("Not packaged")}</span>)}
          </dl>
          {notes.length > 0 && (
            <div className="mt-3 rounded-[10px] border border-border px-3.5 py-3">
              <h3 className="text-body font-semibold text-text">{t("Release notes")}</h3>
              <ul className="mt-1.5 max-h-48 list-disc space-y-0.5 overflow-y-auto pl-[18px] text-body text-text">
                {notes.map((line, index) => <li key={index}>{line}</li>)}
              </ul>
            </div>
          )}
          {status?.unsigned === true && (
            <p className="mt-3 text-small text-update-text">{t("This build is not signed. Updates open the GitHub download page instead of installing in place.")}</p>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-border-soft py-3 pl-5 pr-4">
          <button type="button" onClick={onClose} className={TEXT_BTN}>{t("Close updates")}</button>
          <button type="button" onClick={onInstall} className={PRIMARY_BTN} data-testid="desktop-update-install"><Download aria-hidden />{t("Install and restart")}</button>
        </div>
      </div>
    </Modal>
  );
}

/** design-final p20/05: the download is done; a card at the bottom right offers the restart. */
export function DesktopUpdateReady({ version, unsigned, onDismiss, onNotes, onInstall }: {
  version: string | null; unsigned: boolean; onDismiss: () => void; onNotes: () => void; onInstall: () => void;
}) {
  const t = useT();
  return (
    <div role="status" data-testid="desktop-update-ready"
      className="fixed bottom-6 right-6 z-[55] w-[360px] rounded-[14px] bg-bg px-4 pb-3.5 pt-4 shadow-[0_8px_24px_rgba(0,0,0,.08),0_0_0_1px_var(--color-border)]">
      <div className="flex items-center gap-2">
        <RotateCw size={15} className="shrink-0 text-muted" aria-hidden />
        <h3 className="text-body font-medium text-text">{t("Ready to install")}</h3>
        <button type="button" onClick={onDismiss} aria-label={t("Dismiss")} className={`${ICON_BTN} -my-1 ml-auto`}><X size={16} /></button>
      </div>
      <p className="mt-2.5 text-small tabular-nums text-faint">
        {version && !unsigned ? t("{version} is downloaded and signed. Restart TaCos to finish.", { version })
          : version ? t("{version} is downloaded. Restart TaCos to finish.", { version }) : t("The update is downloaded. Restart TaCos to finish.")}
      </p>
      <div className="mt-2.5 flex items-center justify-end gap-2">
        <button type="button" onClick={onNotes} className={TEXT_BTN}>{t("Release notes")}</button>
        <button type="button" onClick={onInstall} className={PRIMARY_BTN} data-testid="desktop-update-ready-install">{t("Install and restart")}</button>
      </div>
    </div>
  );
}
