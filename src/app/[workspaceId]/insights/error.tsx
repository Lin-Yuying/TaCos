"use client";

import { useT } from "@/components/i18n-context";
import { startTransition } from "react";
import { useRouter } from "next/navigation";
import { LoadError } from "@/components/ui/load-error";

export default function InsightsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useT();
  const router = useRouter();
  // reset() alone re-renders the client with the same failed server data; refresh fetches it again.
  const retry = () => startTransition(() => { router.refresh(); reset(); });
  return (
    <LoadError
      title={t("Insights could not load")}
      hint={t("The report query failed. Retry; if it keeps failing, narrow the date range.")}
      error={error.message}
      onRetry={retry}
      testId="insight-error"
      retryTestId="insight-error-retry"
    />
  );
}
