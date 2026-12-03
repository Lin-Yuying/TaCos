"use client";
import { PROPERTY_DATE_TRIGGER } from "@/components/ui/property-control";
import { DuePicker } from "@/components/ui/due-picker";
import { ViaBadge } from "@/components/icons";
import { fullTimestamp,shortDate } from "./format";
import type { FlatDetail,IssueUpdate } from "./types";
import { useLocale,useT } from "@/components/i18n-context";
export function DueRow({detail,onUpdate}:{detail:FlatDetail;onUpdate:IssueUpdate}) {
  const t=useT(),locale=useLocale();
  const created=fullTimestamp(detail.createdAt,locale),updated=fullTimestamp(detail.updatedAt,locale);
  return <div className="inline-flex h-[30px] shrink-0 items-center gap-1 whitespace-nowrap text-small text-faint"><div className="flex items-center gap-1.5 rounded-md px-2" aria-label={`${t("Created {date}",{date:created})} · ${t("Updated {date}",{date:updated})}`} title={`${t("Created {date}",{date:created})} · ${t("Updated {date}",{date:updated})}`}><ViaBadge via={detail.createdVia}/><span>{shortDate(detail.createdAt,locale)} · {shortDate(detail.updatedAt,locale)}</span></div><DuePicker value={detail.dueDate} reminder={detail.reminder} onSave={(dueDate,reminder)=>onUpdate({dueDate,reminder})} triggerClassName={PROPERTY_DATE_TRIGGER}/></div>;
}
