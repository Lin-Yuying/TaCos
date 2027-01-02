"use client";
import { X } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { Modal } from "@/components/ui/modal";
import { useT } from "@/components/i18n-context";
export type ConfirmOptions = {
  // What happens, when the question alone doesn't say.
  body?: string;
  // The verb on the confirming button.
  action?: string;
  tone?: "danger" | "primary";
  // A small line above the question naming the kind of action ("Delete permanently", p17/02);
  // such a dialog is laid out as drawn there and centered on the window.
  eyebrow?: string;
};

// One shape for every "are you sure": the question is the title, and Esc or the X means no.
export function ConfirmDialog({ message, options, onFinish }: { message: string | null; options?: ConfirmOptions; onFinish: (ok: boolean) => void }) {
  const t = useT();
  if (options?.eyebrow) return (
    <Modal open={message !== null} title={message ?? t("Confirm")} className="!top-[min(220px,18dvh)] max-w-[440px] !p-0" onClose={() => onFinish(false)}>
      <div className="flex h-12 items-center pl-5 pr-2.5 text-small text-muted">
        <span className="flex-1">{options.eyebrow}</span>
        <button type="button" aria-label={t("Close")} onClick={() => onFinish(false)} className="grid size-[30px] place-items-center rounded-lg text-muted transition-colors hover:bg-active hover:text-text"><X size={16} /></button>
      </div>
      <h2 className="px-5 text-lead font-semibold text-text">{message}</h2>
      {options.body && <p className="whitespace-pre-line px-5 pb-4 pt-2 text-body leading-relaxed text-muted">{options.body}</p>}
      <div className="flex justify-end gap-2 border-t border-border-soft py-3 pl-5 pr-4">
        <button type="button" autoFocus onClick={() => onFinish(false)} className="inline-flex h-[30px] items-center whitespace-nowrap rounded-lg px-2.5 text-small text-muted transition-colors hover:bg-active hover:text-text">{t("Cancel")}</button>
        <button type="button" onClick={() => onFinish(true)} className={`inline-flex h-[30px] items-center whitespace-nowrap rounded-lg px-3 text-small font-medium text-white transition-opacity hover:opacity-90 ${options.tone === "primary" ? "bg-accent" : "bg-danger"}`}>{options.action ?? t("Confirm")}</button>
      </div>
    </Modal>
  );
  return (
    <Modal open={message !== null} title={message ?? t("Confirm")} className="max-w-[420px] !p-0" onClose={() => onFinish(false)}>
      <div className={`flex items-start gap-2 px-4 pt-3.5 ${options?.body ? "pb-1.5" : "pb-4"}`}>
        <h2 className="min-w-0 flex-1 text-lead font-semibold text-text">{message}</h2>
        <button type="button" aria-label={t("Close")} onClick={() => onFinish(false)} className="rounded-md p-1 text-faint transition-colors hover:bg-elevated hover:text-text">
          <X size={14} />
        </button>
      </div>
      {options?.body && <p className="whitespace-pre-line px-4 pb-4 text-body leading-relaxed text-muted">{options.body}</p>}
      <div className="flex justify-end gap-2 border-t border-border-soft px-4 py-3">
        <button type="button" autoFocus onClick={() => onFinish(false)} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border transition-colors bg-bg text-text hover:bg-active">
          {t("Cancel")}
        </button>
        <button type="button" onClick={() => onFinish(true)} className={`inline-flex h-[30px] items-center justify-center whitespace-nowrap rounded-lg px-3 text-small font-medium text-white transition-opacity hover:opacity-90 ${options?.tone === "primary" ? "bg-accent" : "bg-danger"}`}>
          {options?.action ?? t("Confirm")}
        </button>
      </div>
    </Modal>
  );
}

export function useConfirmation() {
  const resolver = useRef<((value: boolean) => void) | null>(null),
    [message, setMessage] = useState<string | null>(null),
    [options, setOptions] = useState<ConfirmOptions | undefined>();
  const confirm = useCallback(
    (text: string, next?: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        resolver.current?.(false);
        resolver.current = resolve;
        setOptions(next);
        setMessage(text);
      }),
    [],
  );
  function finish(value: boolean) {
    resolver.current?.(value);
    resolver.current = null;
    setMessage(null);
  }
  const dialog = <ConfirmDialog message={message} options={options} onFinish={finish} />;
  return { confirm, dialog };
}
