"use client";
import type { ReactNode } from "react";

// Building blocks of a settings page (design-final p15): a field row with a 160px label column,
// a titled group card of rows, and a segmented control.

export const SETTINGS_INPUT = "h-9 w-full min-w-0 rounded-[9px] border border-border bg-bg px-3 text-body text-text placeholder:text-faint focus:border-border-strong focus:shadow-[0_0_0_3px_var(--color-active)] focus:outline-none disabled:text-muted";
export const SETTINGS_SELECT = `${SETTINGS_INPUT} appearance-none cursor-pointer bg-no-repeat pr-8`;
export const SETTINGS_GHOST_BTN = "inline-flex h-[30px] shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-bg px-2.5 text-small text-text transition-[color,background-color,border-color,opacity,scale] duration-120 ease-out hover:bg-active active:enabled:scale-[0.98] disabled:cursor-not-allowed disabled:border-border disabled:bg-surface disabled:text-faint [&>svg]:size-3.5";
// The snapshot's settings pages draw their main action white with a border, in medium weight.
export const SETTINGS_PRIMARY_BTN = `${SETTINGS_GHOST_BTN} font-medium`;

/** A label on the left (160px) and its control on the right. */
export function SettingsField({ label, htmlFor, children, align = "center" }: { label: string; htmlFor?: string; children: ReactNode; align?: "center" | "start" }) {
  return (
    <div className={`mb-3.5 grid grid-cols-[160px_1fr] gap-4 max-[600px]:grid-cols-1 max-[600px]:gap-1.5 ${align === "start" ? "items-start" : "items-center"}`}>
      <label htmlFor={htmlFor} className={`text-body text-text ${align === "start" ? "pt-2 max-[600px]:pt-0" : ""}`}>{label}</label>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** A 13px muted section title over a bordered card; internal rows breathe via proximity instead of dividers. */
export function SettingsGroup({ title, action, id, className, children, padded }: { title: string; action?: ReactNode; id?: string; className?: string; children: ReactNode; padded?: boolean }) {
  return (
    <section id={id} className={`scroll-mt-6 ${className ?? ""}`}>
      <div className="mb-2 flex items-center gap-2">
        <h2 className="m-0 text-small font-semibold text-muted">{title}</h2>
        {action && <span className="ml-auto">{action}</span>}
      </div>
      <div className={`rounded-xl border border-border bg-bg ${padded ? "p-4" : "space-y-1 p-2"}`}>{children}</div>
    </section>
  );
}

/** One row of a group: 4px title-to-description proximity, airy padding and soft hover surface. */
export function SettingsRow({ title, description, children }: { title: ReactNode; description?: ReactNode; children?: ReactNode }) {
  return (
    <div className="grid grid-cols-[1fr_auto] items-center gap-6 rounded-[6px] px-3 py-2.5 transition-colors hover:bg-surface max-[600px]:gap-3 max-[600px]:px-2">
      <div className="min-w-0">
        <div className="text-body text-text">{title}</div>
        {description && <div className="mt-1 max-w-[56ch] text-pretty text-small leading-relaxed text-faint">{description}</div>}
      </div>
      {children}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label, disabled, testId }: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (next: T) => void;
  label: string;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <span role="radiogroup" aria-label={label} data-testid={testId} className="inline-flex gap-px justify-self-start rounded-lg bg-elevated p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          className={`inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-small transition-[color,background-color,box-shadow,scale] duration-150 ease-out active:enabled:scale-[0.98] disabled:opacity-50 ${value === option.value ? "bg-bg font-medium text-text shadow-[0_1px_2px_rgba(0,0,0,0.08)]" : "text-muted hover:text-text"}`}
        >
          {option.label}
        </button>
      ))}
    </span>
  );
}
