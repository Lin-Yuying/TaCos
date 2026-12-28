"use client";

export function Switch({ checked, disabled, onChange, label }: {
  checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void; label: string;
}) {
  return <input
    type="checkbox"
    role="switch"
    aria-label={label}
    checked={checked}
    disabled={disabled}
    onChange={(event) => onChange(event.target.checked)}
    className="relative h-4 w-7 shrink-0 cursor-pointer appearance-none rounded-full bg-border transition-[background-color,scale] duration-150 ease-out active:enabled:scale-[0.96] before:absolute before:left-0.5 before:top-0.5 before:h-3 before:w-3 before:rounded-full before:bg-white before:shadow-[0_1px_2px_rgba(0,0,0,.18)] before:transition-transform before:duration-180 before:ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:before:transition-none checked:bg-accent checked:before:translate-x-3 disabled:cursor-default disabled:opacity-40"
  />;
}
