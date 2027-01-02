"use client";
import type { ReactNode } from "react";
import { useState } from "react";
import { Bell, CalendarDays } from "lucide-react";
import { Menu } from "@/components/menu";
import { useT } from "@/components/i18n-context";
import { REMINDER_PRESETS, REMINDER_META, type ReminderPreset } from "@/lib/constants";

export function DuePicker({value,reminder,onSave,triggerClassName,compact=false,label,showReminder=true,triggerContent}:{value:string|null;reminder:ReminderPreset|null;onSave:(date:string|null,reminder:ReminderPreset|null)=>Promise<boolean>;triggerClassName?:string;compact?:boolean;label?:string;showReminder?:boolean;/** Draw the trigger yourself, as the task panel's "Dec 5" (design-final p02). */triggerContent?:ReactNode}) {
  const t=useT();
  const [date,setDate]=useState(value??""),[draftReminder,setReminder]=useState<ReminderPreset|null>(reminder),[busy,setBusy]=useState(false),[error,setError]=useState(false);
  function preset(days:number){const next=new Date();next.setDate(next.getDate()+days);setDate(`${next.getFullYear()}-${String(next.getMonth()+1).padStart(2,"0")}-${String(next.getDate()).padStart(2,"0")}`);}
  const fieldLabel=label ?? t("Due date");
  const dateLabel=value??fieldLabel;
  const reminderLabel=showReminder&&reminder?t(REMINDER_META[reminder].label):null;
  const fullLabel=dateLabel+(reminderLabel?" · "+reminderLabel:"");
  return <Menu width={300} ariaLabel={label} triggerClassName={triggerClassName} onOpenChange={open=>{if(open){setDate(value??"");setReminder(reminder);setError(false);}}} trigger={triggerContent ?? (compact ? <span className="inline-flex items-center gap-1.5 whitespace-nowrap" title={fullLabel}>
    <CalendarDays size={13} className="shrink-0" aria-hidden/><span className="tabular-nums">{dateLabel}</span>
    {reminderLabel&&<><Bell size={11} className="shrink-0 text-faint" aria-hidden/><span className="sr-only"> · {reminderLabel}</span></>}
  </span> : <><CalendarDays size={13} aria-hidden/><span className="tabular-nums">{fullLabel}</span></>)}>
    {close=><form className="space-y-3 p-2 text-small" onSubmit={async event=>{event.preventDefault();if(busy)return;setBusy(true);try{if(await onSave(date||null,showReminder&&date?draftReminder:null))close();else setError(true);}catch{setError(true);}finally{setBusy(false);}}}>
      <label className="block">{fieldLabel}<input required={false} aria-label={fieldLabel} type="date" value={date} onChange={event=>setDate(event.target.value)} className="h-[34px] rounded-lg px-2.5 mt-1 w-full border border-border-strong bg-bg text-body tabular-nums"/></label>
      <div className="flex gap-2">{[["Today",0],["Tomorrow",1],["Next week",7]].map(([label,days])=><button type="button" key={label} onClick={()=>preset(Number(days))} className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border bg-bg text-text hover:bg-active">{t(String(label))}</button>)}<button type="button" onClick={()=>{setDate("");setReminder(null);}}>{t("Clear")}</button></div>
      {showReminder && <label className="block">{t("Remind me")}<select aria-label={t("Remind me")} disabled={!date} value={draftReminder??""} onChange={e=>setReminder((e.target.value||null) as ReminderPreset|null)} className="h-[34px] rounded-lg px-2.5 mt-1 w-full border border-border-strong bg-bg text-body"><option value="">{t("No reminder")}</option>{REMINDER_PRESETS.map(preset=><option key={preset} value={preset}>{t(REMINDER_META[preset].label)}</option>)}</select></label>}
      {error&&<p role="alert" className="text-danger">{t("Could not save. Retry.")}</p>}
      <div className="flex justify-end gap-3"><button type="button" disabled={busy} onClick={close}>{t("Cancel")}</button><button disabled={busy} type="submit">{t(busy?"Saving…":"Save")}</button></div>
    </form>}
  </Menu>;
}
