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

/**
 * Localizes stored English personal-automation thread titles such as
 * `"Every day at 9:00, sort my Inbox"` while leaving custom user titles intact.
 */
export function formatPersonalAutomationTitle(
  title: string,
  t: (text: string, vars?: Record<string, string | number>) => string
): string {
  const trimmed = title.trim();
  const everyDay = /^Every day at (\d{1,2}:\d{2}),\s*(.+)$/.exec(trimmed);
  if (everyDay) {
    return t("{schedule}, {task}", {
      schedule: t("Every day at {time}", { time: everyDay[1]! }),
      task: t(everyDay[2]!),
    });
  }
  const weekdays = /^Weekdays at (\d{1,2}:\d{2}),\s*(.+)$/.exec(trimmed);
  if (weekdays) {
    return t("{schedule}, {task}", {
      schedule: t("Weekdays at {time}", { time: weekdays[1]! }),
      task: t(weekdays[2]!),
    });
  }
  const byDays = /^((?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)(?:,\s*(?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday))*)\s+(\d{1,2}:\d{2}),\s*(.+)$/.exec(trimmed);
  if (byDays) {
    const localizedDays = byDays[1]!.split(/,\s*/).map((day) => t(day)).join(", ");
    return t("{schedule}, {task}", {
      schedule: `${localizedDays} ${byDays[2]!}`,
      task: t(byDays[3]!),
    });
  }
  if (trimmed === "Checked your Inbox") return t("Checked your Inbox");
  if (trimmed === "Daily briefing") return t("Daily briefing");
  return title;
}
