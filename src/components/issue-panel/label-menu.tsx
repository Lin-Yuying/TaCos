"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, MoreHorizontal, Plus } from "lucide-react";
import { Menu, MenuItem } from "@/components/menu";
import { LabelPill } from "@/components/icons";
import { OptionSearch, matchesOption } from "@/components/ui/option-search";
import { useT } from "@/components/i18n-context";
import type { Label } from "@/lib/issues";

export function TaskLabelMenu({ availableLabels, selected, onToggle, onCreate, claimItems }: {
  claimItems?: (close: () => void) => ReactNode;
  availableLabels: Label[];
  selected: Label[];
  onToggle: (name: string, on: boolean) => Promise<boolean>;
  onCreate: (name: string) => Promise<boolean>;
}) {
  const t = useT();
  const [labelsOpen, setLabelsOpen] = useState(false);
  const options = useRef<HTMLDivElement>(null);
  const entry = useRef<HTMLSpanElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function cancelHover() {
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  }
  useEffect(() => cancelHover, []);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState(false);
  const name = query.trim();
  const labels = [...new Map([...availableLabels, ...selected].map((label) => [label.id, label])).values()];
  const active = new Set(selected.map((label) => label.id));

  async function run(update: () => Promise<boolean>, creating = false) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(false);
    try {
      const ok = await update();
      setError(!ok);
      if (ok && creating) setQuery("");
    } catch {
      setError(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function openLabels() {
    cancelHover();
    setQuery("");
    setError(false);
    setLabelsOpen(true);
    requestAnimationFrame(() => options.current?.querySelector("input")?.focus());
  }

  function back() {
    setLabelsOpen(false);
    requestAnimationFrame(() => entry.current?.closest<HTMLElement>('[role="menuitem"]')?.focus());
  }

  return (
    <Menu width={labelsOpen ? 236 : 176} align="right" className="shrink-0"
      onOpenChange={(open) => {
        if (!open) { cancelHover(); setLabelsOpen(false); }
      }}
      triggerClassName="inline-flex h-[30px] w-7 items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      trigger={<span title={t("More properties")} data-testid="task-label-menu"><MoreHorizontal size={16} aria-hidden /><span className="sr-only">{t("More properties")}</span></span>}
    >
      {(close) => labelsOpen ? (
        <div ref={options} data-testid="task-label-options" onKeyDown={(event) => {
          const target = event.target as HTMLElement;
          if (target.matches("input")) {
            if (event.key !== "ArrowDown") return;
            const item = options.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([data-disabled])')[1];
            if (!item) return;
            event.preventDefault();
            item.focus();
          } else if (event.key === "ArrowLeft") {
            event.preventDefault();
            back();
          }
        }}>
          <MenuItem onSelect={back}>
            <ChevronLeft size={14} aria-hidden /><span className="sr-only">{t("Back")}: </span>{t("Add label")}
          </MenuItem>
          <OptionSearch value={query} onChange={setQuery} selected={selected.length} />
          {labels.filter((label) => matchesOption(query, label.name)).map((label) => (
            <MenuItem key={label.id} active={active.has(label.id)} disabled={busy}
              onSelect={() => void run(() => onToggle(label.name, !active.has(label.id)))}>
              <LabelPill name={label.name} color={label.color} small maxWidth={164} />
            </MenuItem>
          ))}
          {name && name.length <= 50 && !labels.some((label) => label.name.toLocaleLowerCase() === name.toLocaleLowerCase()) && (
            <MenuItem disabled={busy} onSelect={() => void run(() => onCreate(name), true)}>
              <Plus size={13} aria-hidden /><span className="min-w-0 truncate">{t("Create label “{name}”", { name })}</span>
            </MenuItem>
          )}
          {!labels.length && !name && <p className="px-2 py-1.5 text-small text-faint">{t("Type a name to create a label.")}</p>}
          {error && <p role="alert" className="px-2 py-1 text-small text-danger">{t("Could not save. Retry.")}</p>}
        </div>
      ) : (
        <div onKeyDown={(event) => {
          if (event.key === "ArrowRight" && entry.current?.closest('[role="menuitem"]') === event.target) {
            event.preventDefault();
            openLabels();
          }
        }}>
          {claimItems?.(close)}
          <div onPointerEnter={(event) => {
            if (event.pointerType !== "mouse") return;
            cancelHover();
            hoverTimer.current = setTimeout(openLabels, 160);
          }} onPointerLeave={cancelHover}>
            <MenuItem onSelect={openLabels}>
              <span ref={entry}>{t("Add label")}</span><ChevronRight size={14} aria-hidden className="ml-auto text-faint" />
            </MenuItem>
          </div>
        </div>
      )}
    </Menu>
  );
}
