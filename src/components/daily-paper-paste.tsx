"use client";

import { useActionState, useRef, useState, type ChangeEvent } from "react";
import { FileUp, Plus } from "lucide-react";

export type DailyPaperPasteState = { error?: string };

export function DailyPaperPaste({ action, buttonClass }: {
  action: (previous: DailyPaperPasteState, form: FormData) => Promise<DailyPaperPasteState>;
  buttonClass: string;
}) {
  const [open, setOpen] = useState(false);
  const [paste, setPaste] = useState("");
  const [state, submit, pending] = useActionState(action, {});
  const [fileError, setFileError] = useState("");
  const [reading, setReading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  async function importMarkdown(event: ChangeEvent<HTMLInputElement>) {
    const picker = event.currentTarget;
    const file = picker.files?.[0];
    picker.value = "";
    if (!file) return;
    setFileError("");
    if (!/\.md$/i.test(file.name)) { setFileError("Choose a .md file."); return; }
    if (file.size > 244003) { setFileError("The Markdown file is too long."); return; }
    setReading(true);
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (text.length > 61000) { setFileError("The Markdown file is too long."); return; }
      if (!text.trim()) { setFileError("The Markdown file is empty."); return; }
      setPaste(text);
    } catch { setFileError("Could not read the file. Use a UTF-8 Markdown file."); }
    finally { setReading(false); }
  }
  return <div className="shrink-0">
    <button type="button" className={buttonClass} title="Add paper" aria-label="Add paper"
      aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <Plus size={16} aria-hidden="true" />
    </button>
    {open && <form action={submit} aria-label="Add paper"
      className="absolute right-0 top-full z-10 mt-2 w-full max-w-[26rem] space-y-2 rounded-lg border border-border bg-surface p-3 shadow-lg"
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setOpen(false); } }}>
      <label className="block text-small font-medium" htmlFor="paper-paste">Paste a TaCos document link or Markdown</label>
      <textarea id="paper-paste" name="paste" rows={5} required maxLength={61000} value={paste}
        disabled={reading} onChange={event => { setFileError(""); setPaste(event.currentTarget.value); }}
        className="w-full rounded-md border border-border bg-bg p-2 text-small" />
      {(fileError || state.error) && <p role="alert" className="text-small text-danger">{fileError || state.error}</p>}
      <input ref={input} type="file" accept=".md,text/markdown" hidden onChange={event => void importMarkdown(event)} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" disabled={pending || reading} className={buttonClass} onClick={() => input.current?.click()}>
          <FileUp size={15} aria-hidden="true" /> Import Markdown
        </button>
        <button type="submit" disabled={pending || reading || !paste.trim()} className={buttonClass}>{pending ? "Saving…" : "Save paper"}</button>
      </div>
    </form>}
  </div>;
}
