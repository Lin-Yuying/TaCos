"use client";

import { ChevronDown, Repeat } from "lucide-react";
import { Menu, MenuItem } from "@/components/menu";
import { RECURRENCE_META, RECURRENCES } from "@/lib/constants";
import type { FlatDetail, IssueUpdate } from "./types";
import { useT } from "@/components/i18n-context";

export function RecurrenceRow({ detail, onUpdate }: { detail: FlatDetail; onUpdate: IssueUpdate }) {
  const t = useT();
  const cadence = detail.recurrence;
  const label = cadence ? t(RECURRENCE_META[cadence].label) : t("No recurrence");
  const title = `${t("Recurrence")}: ${label}`;
  return (
    <Menu align="right" width={164} className="shrink-0"
      triggerClassName={`inline-flex h-[30px] items-center justify-center whitespace-nowrap rounded-md text-small text-muted transition-colors hover:bg-elevated hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${cadence ? "px-2" : "w-[30px]"}`}
      trigger={<span data-testid="recurrence" title={title} className="inline-flex items-center gap-1.5">
        <Repeat size={13} aria-hidden className="shrink-0 text-faint" />
        <span className={cadence ? undefined : "sr-only"}>
          {cadence ? <><span className="sr-only">{t("Recurrence")}: </span>{label}</> : title}
        </span>
        {cadence && <ChevronDown size={12} className="text-faint" aria-hidden />}
      </span>}
    >
      {(close) => <>
        <MenuItem active={!detail.recurrence} onSelect={() => { close(); void onUpdate({ recurrence: null }); }}>
          {t("No recurrence")}
        </MenuItem>
        {RECURRENCES.map((cadence) => (
          <MenuItem key={cadence} active={detail.recurrence === cadence} onSelect={() => { close(); void onUpdate({ recurrence: cadence }); }}>
            {t(RECURRENCE_META[cadence].label)}
          </MenuItem>
        ))}
      </>}
    </Menu>
  );
}
