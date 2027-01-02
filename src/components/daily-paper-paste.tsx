"use client";

import { useActionState, useEffect, useRef, useState, type ChangeEvent } from "react";
import { FileUp, Plus } from "lucide-react";
import { useT } from "@/components/i18n-context";
import { BTN, BTN_PRIMARY } from "@/lib/page-chrome";

export type DailyPaperPasteState = { error?: string };

export function DailyPaperPaste({ action, buttonClass }: {
  action: (previous: DailyPaperPasteState, form: FormData) => Promise<DailyPaperPasteState>;
  buttonClass: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [paste, setPaste] = useState("");
  const [state, submit, pending] = useActionState(action, {});
  const [fileError, setFileError] = useState("");
  const [reading, setReading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open]);

  async function importMarkdown(event: ChangeEvent<HTMLInputElement>) {
    const picker = event.currentTarget;
    const file = picker.files?.[0];
    picker.value = "";
    if (!file) return;
    setFileError("");
    if (!/\.md$/i.test(file.name)) { setFileError(t("Choose a .md file.")); return; }
    if (file.size > 244003) { setFileError(t("The Markdown file is too long.")); return; }
    setReading(true);
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (text.length > 61000) { setFileError(t("The Markdown file is too long.")); return; }
      if (!text.trim()) { setFileError(t("The Markdown file is empty.")); return; }
      setPaste(text);
    } catch { setFileError(t("Could not read the file. Use a UTF-8 Markdown file.")); }
    finally { setReading(false); }
  }
  return <div ref={root} className="relative shrink-0">
    <button type="button" className={buttonClass} title={t("Add paper")} aria-label={t("Add paper")}
      aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <Plus size={16} aria-hidden="true" />
    </button>
    {open && <form action={submit} aria-label={t("Add paper")}
      className="tacos-popover-enter origin-top-right absolute right-0 top-full z-30 mt-2 w-[24rem] max-w-[calc(100vw-24px)] space-y-3 rounded-xl bg-overlay p-3.5 shadow-[var(--shadow-popover)]"
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setOpen(false); } }}>
      <div className="space-y-1.5">
        <label className="block text-small font-medium text-text" htmlFor="paper-paste">{t("Paste a TaCos document link or Markdown")}</label>
        <textarea id="paper-paste" name="paste" rows={5} required maxLength={61000} value={paste} autoFocus
          disabled={reading} onChange={event => { setFileError(""); setPaste(event.currentTarget.value); }}
          placeholder={t("Paste a TaCos document link or Markdown")}
          className="w-full resize-y rounded-[9px] border border-border bg-bg p-2.5 text-small text-text outline-none placeholder:text-faint transition-[border-color,box-shadow] duration-150 focus:border-border-strong focus:shadow-[0_0_0_3px_var(--color-active)]" />
      </div>
      {(fileError || state.error) && <p role="alert" className="text-small text-danger">{fileError || (state.error ? t(state.error) : "")}</p>}
      <input ref={input} type="file" accept=".md,text/markdown" hidden onChange={event => void importMarkdown(event)} />
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <button type="button" disabled={pending || reading} className={BTN} onClick={() => input.current?.click()}>
          <FileUp size={14} aria-hidden="true" /> {t("Import Markdown")}
        </button>
        <button type="submit" disabled={pending || reading || !paste.trim()} className={BTN_PRIMARY}>{pending ? t("Saving…") : t("Save paper")}</button>
      </div>
    </form>}
  </div>;
}
