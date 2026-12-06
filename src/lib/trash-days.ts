// Tasks, documents and projects stay in the Trash for 30 days (design-final p17/01:
// "Restorable for 30 days", "N days left"). Shared by the page and the sweep in lib/trash.ts.
export const TRASH_DAYS = 30;

const dayStart = (time: number) => { const date = new Date(time); return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(); };

/** Calendar days until the item leaves the Trash; 0 means it goes at the end of today. */
export function trashDaysLeft(deletedAt: string, now = Date.now()): number {
  const elapsed = Math.round((dayStart(now) - dayStart(new Date(deletedAt).getTime())) / 86_400_000);
  return Math.max(0, TRASH_DAYS - elapsed);
}

/** Anything deleted before this instant has used up its days. */
export function trashCutoff(now = Date.now()): string {
  const today = new Date(dayStart(now));
  today.setDate(today.getDate() - TRASH_DAYS);
  return today.toISOString();
}
