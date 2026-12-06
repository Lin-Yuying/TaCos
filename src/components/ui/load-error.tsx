"use client";

import { useState } from "react";
import { CloudOff, RefreshCw } from "lucide-react";
import { useT } from "@/components/i18n-context";
import { EmptyState } from "@/components/ui/empty-state";
import { PRIMARY_BTN } from "@/components/ui/page-head";

// The one shape for "this did not load" (design-final p19/03): what failed, Reload and Retry,
// and the raw error with the time it happened on one quiet line under them.
export function LoadError({ title, hint, error, onRetry, testId, retryTestId }: {
  title: string; hint: string; error?: string; onRetry: () => void; testId?: string; retryTestId?: string;
}) {
  const t = useT();
  const [at] = useState(() => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }));
  const detail = error?.split("\n")[0]?.trim();
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid={testId}>
      <EmptyState boxed className="flex-none pt-[150px]" icon={<CloudOff />} title={title} hint={<span className="text-body">{hint}</span>}>
        <button type="button" onClick={() => window.location.reload()} className="inline-flex h-[30px] items-center rounded-lg px-2.5 text-small text-muted transition-colors hover:bg-active hover:text-text">
          {t("Reload")}
        </button>
        <button type="button" onClick={onRetry} data-testid={retryTestId} className={PRIMARY_BTN}>
          <RefreshCw aria-hidden />{t("Retry")}
        </button>
        {detail ? (
          <p className="mt-2 w-full max-w-[460px] truncate font-mono text-small text-faint" title={error}>{detail} · {at}</p>
        ) : null}
      </EmptyState>
    </div>
  );
}
