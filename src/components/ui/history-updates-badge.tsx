"use client";

import { useT } from "@/components/i18n-context";

export function HistoryUpdatesBadge({ count }: { count: number }) {
  const t = useT();
  if (!count) return null;
  const label = t("{count} unread updates", { count });
  return (
    <>
      <span
        data-history-unread={count}
        title={label}
        aria-hidden
        className="pointer-events-none absolute right-0.5 top-0.5 size-[7px] rounded-full bg-accent ring-2 ring-bg"
      />
      <span className="sr-only">{label}</span>
    </>
  );
}
