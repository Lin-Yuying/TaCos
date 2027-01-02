"use client";

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronRight, Link2 } from "lucide-react";
import { useUIActions } from "@/components/ui-context";
import { DailyPaperFigureContext } from "@/components/daily-paper-figure";
import { Markdown } from "@/components/markdown";
import type { DailyPaperEntry } from "@/lib/daily-papers";

const MAX_PREVIEW = 84;

export function DailyPaperCard({ entry, actions, preprint, articleUrl, paperHref, linked, chinese }: {
  entry: DailyPaperEntry; actions?: ReactNode; preprint?: boolean; articleUrl: string | null;
  paperHref: string; linked: boolean; chinese: Pick<DailyPaperEntry, "body" | "preview"> | null;
}) {
  const bodyId = useId();
  const { toast } = useUIActions();
  const [copied, setCopied] = useState(false);
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(new URL(paperHref, window.location.origin).href);
      setCopied(true);
      toast("Card link copied");
    } catch { toast("Could not copy the card link."); }
  }
  const card = useRef<HTMLElement>(null);
  const details = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(linked);
  const [language, setLanguage] = useState<"en" | "zh">("en");
  const section = language === "zh" && chinese ? chinese : entry;
  useLayoutEffect(() => {
    if (!linked) return;
    const frame = requestAnimationFrame(() => card.current?.scrollIntoView({ block: "start" }));
    return () => cancelAnimationFrame(frame);
  }, [linked]);
  const [sizes, setSizes] = useState({ full: 0, preview: MAX_PREVIEW, fading: true });
  useLayoutEffect(() => {
    const fullNode = details.current, excerptNode = preview.current;
    if (!fullNode || !excerptNode) return;
    const measure = () => {
      const full = fullNode.offsetHeight, excerpt = excerptNode.offsetHeight;
      const next = { full, preview: Math.min(excerpt, MAX_PREVIEW), fading: excerpt > MAX_PREVIEW };
      setSizes(old => old.full === next.full && old.preview === next.preview && old.fading === next.fading ? old : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(fullNode);
    observer.observe(excerptNode);
    return () => observer.disconnect();
  }, [section.body, section.preview]);
  const hasBody = !!section.body.trim();
  const height = !hasBody ? 0 : open ? sizes.full : sizes.preview;
  return <article ref={card} data-testid="daily-paper-card" data-paper-date={entry.date}
    className="min-w-0 rounded-xl border border-border bg-surface px-5 py-4">
    <div className="mb-3 flex items-center justify-between gap-2">
    <div className="flex min-w-0 flex-wrap items-center gap-x-3">
    <button type="button" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(value => !value)}
      className="-ml-1 inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-meta font-medium tabular-nums text-muted hover:bg-elevated hover:text-text focus-visible:outline-2">
      <time dateTime={entry.date}>{entry.date}</time>
      <ChevronRight size={12} aria-hidden="true" className={`transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
    </button>
    {chinese && <div role="group" aria-label="Paper language" className="flex shrink-0 items-center gap-1 text-caption text-muted">
      <button type="button" aria-pressed={language === "en"} aria-label="English" onClick={() => setLanguage("en")}
        className="rounded px-1.5 py-0.5 tracking-[0.08em] hover:bg-elevated aria-pressed:bg-elevated aria-pressed:font-semibold aria-pressed:text-text">ENG</button>
      <span aria-hidden="true">|</span>
      <button type="button" aria-pressed={language === "zh"} aria-label="中文" onClick={() => setLanguage("zh")}
        className="rounded px-1.5 py-0.5 tracking-[0.08em] hover:bg-elevated aria-pressed:bg-elevated aria-pressed:font-semibold aria-pressed:text-text">CH</button>
    </div>}
    </div>
    <div className="flex shrink-0 items-center gap-1">
      {actions}
      <button type="button" className="flex size-8 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-text"
        aria-label="Copy card link" title={copied ? "Copied" : "Copy card link"}
        onBlur={() => setCopied(false)} onClick={() => void copyLink()}>
        {copied ? <Check size={16} aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />}
      </button>
    </div>
    </div>
    <h2 className="min-w-0 max-w-[680px] break-words text-lead font-semibold text-text">{entry.title}{preprint && <span className="ml-2 inline-block whitespace-nowrap align-middle rounded border border-border px-1.5 py-0.5 text-caption font-normal text-muted">Preprint</span>}</h2>
    <div className="relative overflow-hidden transition-[height] duration-200 ease-out motion-reduce:transition-none" style={{ height }}>
      <div id={bodyId} ref={details} aria-hidden={!open || undefined} inert={!open || undefined}
        className={`flow-root max-w-[680px] pt-1.5 [&>div>:first-child]:mt-0 transition-opacity duration-150 motion-reduce:transition-none ${open ? "opacity-100" : "opacity-0"}`}>
        {articleUrl && <a className="text-small text-accent hover:underline" href={articleUrl} target="_blank" rel="noreferrer">
          {articleUrl.startsWith("https://doi.org/") ? "DOI" : "Original paper"}
        </a>}
        <DailyPaperFigureContext.Provider value><Markdown source={section.body} prose /></DailyPaperFigureContext.Provider>
      </div>
      <div aria-hidden="true" inert className={`pointer-events-none absolute inset-x-0 top-0 max-w-[680px] overflow-hidden text-muted transition-opacity duration-150 motion-reduce:transition-none ${open ? "opacity-0" : "opacity-100"}`}
        style={{ maxHeight: MAX_PREVIEW, maskImage: sizes.fading ? "linear-gradient(to bottom, black 30%, transparent 100%)" : undefined }}>
        <div ref={preview} className="flow-root pt-1.5 [&>div>:first-child]:mt-0"><Markdown source={section.preview} prose /></div>
      </div>
    </div>
  </article>;
}
