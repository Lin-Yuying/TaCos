// Personal automations as the My agent settings dialog shows them (design-final p16/05), free of
// server imports so the dialog can use them too.
export type PersonalAutomation = {
  id: string;
  name: string;
  detail: string;
  /** "09:00", local time on the server. */
  at: string;
  /** 0 = Sunday … 6 = Saturday. */
  days: number[];
  enabled: boolean;
  /** "sort-inbox" for the built-in template, null for one the person added. */
  template: string | null;
  lastRunAt: string | null;
};

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "Every day at 9:00", "Weekdays at 9:00", "Friday 16:00", "Monday, Thursday 8:30". */
export function automationSchedule(at: string, days: number[]): string {
  const time = at.replace(/^0(\d):/, "$1:");
  const sorted = [...days].sort();
  if (sorted.length === 7) return `Every day at ${time}`;
  if (sorted.join() === "1,2,3,4,5") return `Weekdays at ${time}`;
  return `${sorted.map((day) => WEEKDAY_NAMES[day]).join(", ")} ${time}`;
}

export function formatAutomationSchedule(
  at: string,
  days: number[],
  t: (text: string, vars?: Record<string, string | number>) => string
): string {
  const time = at.replace(/^0(\d):/, "$1:");
  const sorted = [...days].sort();
  if (sorted.length === 7) return t("Every day at {time}", { time });
  if (sorted.join() === "1,2,3,4,5") return t("Weekdays at {time}", { time });
  return `${sorted.map((day) => t(WEEKDAY_NAMES[day])).join(", ")} ${time}`;
}
