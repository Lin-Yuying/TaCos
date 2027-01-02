import type { ReactNode } from "react";

// The one shape for "nothing here": an optional state icon, a title, what to do next,
// and at most a couple of actions.
export function EmptyState({ icon, title, hint, children, className = "flex-1", boxed = false }: {
  icon?: ReactNode; title: ReactNode; hint?: ReactNode; children?: ReactNode; className?: string;
  /** Not found and load errors draw the icon in a 40px bordered tile (design-final p19/03–04). */
  boxed?: boolean;
}) {
  return (
    <div className={`flex flex-col items-center justify-center gap-1.5 px-5 py-12 text-center ${className}`}>
      {icon && (boxed
        ? <div aria-hidden className="mb-2.5 grid size-10 place-items-center rounded-[10px] border border-border bg-surface text-muted [&>svg]:size-[18px]">{icon}</div>
        : <div aria-hidden className="flex text-faint">{icon}</div>)}
      <h3 className="text-lead font-semibold text-text">{title}</h3>
      {hint && <p className="max-w-[420px] text-small leading-relaxed text-muted tacos-zh-punct-center">{hint}</p>}
      {children && <div className="mt-3 flex flex-wrap items-center justify-center gap-2">{children}</div>}
    </div>
  );
}
