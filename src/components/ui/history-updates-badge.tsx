"use client";

import { useT } from "@/components/i18n-context";

export function HistoryUpdatesBadge({ count }: { count: number }) {
  const t = useT();
  if (!count) return null;
  return <>
    <span data-history-unread={count} aria-hidden
      className="pointer-events-none absolute -right-0.5 -top-0.5 grid h-[15px] min-w-[15px] place-items-center rounded-full bg-accent px-0.5 text-caption text-white tabular-nums">
      {count > 9 ? "9+" : count}
    </span>
    <span className="sr-only">{t("{count} unread updates", { count })}</span>
  </>;
}
