"use client";

import type { ReactNode } from "react";

/** Shared planning glyphs and form button/input tokens. */
export function ProgressBar({
  percent,
  className = "",
}: {
  percent: number;
  className?: string;
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div
      role="progressbar"
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={100}
      className={`h-1.5 overflow-hidden rounded-full bg-elevated ${className}`}
    >
      <div
        className="h-full rounded-full bg-accent transition-[width]"
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

export function FieldLabel({ children }: { children: ReactNode }) {
  return <span className="text-small font-medium text-muted">{children}</span>;
}

export const inputClass =
  "w-full rounded-md border border-border bg-bg px-2 py-1.5 text-body text-text placeholder:text-faint focus:border-border-strong";
export const primaryButton =
  "rounded-md bg-accent px-3 py-1.5 text-small font-medium text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50";
export const quietButton =
  "rounded-md border border-border px-2.5 py-1.5 text-small text-muted transition-colors hover:border-border-strong hover:text-text disabled:cursor-not-allowed disabled:opacity-50";
