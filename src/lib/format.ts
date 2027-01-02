import type { Locale } from "./i18n";

// In Chinese the relative time carries its own "ago" (前), so templates that say
// "{time} ago" in English translate without one.
export function timeAgo(iso: string, locale: Locale = "en"): string {
  const zh = locale === "zh";
  const seconds = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 45) return zh ? "刚刚" : "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return zh ? `${minutes}\u00A0分钟前` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return zh ? `${hours}\u00A0小时前` : `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 14) return zh ? `${days}\u00A0天前` : `${days}d`;
  return new Date(iso).toLocaleDateString(zh ? "zh-CN" : "en-US", { month: "short", day: "numeric" });
}

/** Words for a byline (design-final p03/01 "Rain Lam · 4 days ago"); the date after two weeks. */
export function agoWords(iso: string, locale: Locale = "en"): string {
  const zh = locale === "zh";
  const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return zh ? "刚刚" : "just now";
  if (minutes < 60) return zh ? `${minutes}\u00A0分钟前` : `${minutes}\u00A0min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return zh ? `${hours}\u00A0小时前` : `${hours}\u00A0${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  if (days < 14) return zh ? `${days}\u00A0天前` : `${days}\u00A0${days === 1 ? "day" : "days"} ago`;
  return new Date(iso).toLocaleDateString(zh ? "zh-CN" : "en-US", { month: "short", day: "numeric" });
}

export function formatDate(iso: string, locale: Locale = "en"): string {
  return new Date(iso).toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

// Recent dates read as words, older ones drop the year while it is still this year.
export function friendlyDate(iso: string, locale: Locale = "en"): string {
  const zh = locale === "zh";
  const tag = zh ? "zh-CN" : "en-US";
  const date = new Date(iso);
  const now = new Date();
  const dayStart = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((dayStart(now) - dayStart(date)) / 86_400_000);
  if (days === 0) return zh ? "今天" : "Today";
  if (days === 1) return zh ? "昨天" : "Yesterday";
  if (days > 1 && days < 7) return date.toLocaleDateString(tag, { weekday: zh ? "long" : "short" });
  return date.toLocaleDateString(tag, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" as const }),
  });
}

// A task reads as its project prefix and number, e.g. CORE-1: the prefix is chosen per
// project when it is created, and the same identifier is what REST, MCP and activity rows
// use, so the label and the lookup key never differ.
export function issueRef(issue: {
  projectName?: string | null;
  number?: number | null;
  identifier: string;
}): string {
  return issue.identifier;
}

export function fileSizeLabel(bytes: number): string {
  const mb = bytes / 1024 / 1024;
  return mb >= 1024 ? `${Number((mb / 1024).toFixed(1))}\u00A0GB` : `${Math.max(1, Math.round(mb))}\u00A0MB`;
}

/** The task list's time column (design-final p02, p05): minutes within the hour, the clock time
 * today, then Yesterday, days ago within a week, and the date after that. */
/** Activity in the task panel: the time today, otherwise the date ("09:31", "Nov 28"). */
export function activityTime(iso: string, locale: Locale = "en"): string {
  const at = new Date(iso);
  const now = new Date();
  if (at.toDateString() === now.toDateString()) return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  return at.toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

export function listTime(iso: string, locale: Locale = "en"): string {
  const zh = locale === "zh";
  const at = new Date(iso);
  const now = new Date();
  const minutes = Math.floor((now.getTime() - at.getTime()) / 60_000);
  if (minutes < 1) return zh ? "刚刚" : "now";
  if (minutes < 60) return zh ? `${minutes}\u00A0分钟` : `${minutes}\u00A0min`;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (at.getTime() >= startOfToday) return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  if (at.getTime() >= startOfToday - 86_400_000) return zh ? "昨天" : "Yesterday";
  const days = Math.ceil((startOfToday - at.getTime()) / 86_400_000);
  if (days < 7) return zh ? `${days}\u00A0天前` : `${days}d ago`;
  return at.toLocaleDateString(zh ? "zh-CN" : "en-US", { month: "short", day: "numeric" });
}
