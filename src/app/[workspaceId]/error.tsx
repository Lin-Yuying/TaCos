"use client";

import { useT } from "@/components/i18n-context";
import { usePathname } from "next/navigation";
import { startTransition } from "react";
import { useRouter } from "next/navigation";
import { LoadError } from "@/components/ui/load-error";
import { PageHead } from "@/components/ui/page-head";

// The page's own title stays over the error (p19/03 keeps "Tasks"); its tabs and counts need the
// data that failed to load, so only the title is drawn.
const TITLE: Record<string, string> = {
  "": "Tasks",
  docs: "Docs",
  projects: "Projects",
  team: "Team",
  agent: "My agent",
  settings: "Settings",
  planning: "Planning",
  search: "Search",
  trash: "Trash",
  activity: "Activity",
  notifications: "Inbox",
  review: "Review",
  help: "Help",
  start: "Start",
};

export default function WorkspaceError({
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
  const title = TITLE[usePathname().split("/")[2] ?? ""];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {title ? <PageHead title={t(title)} /> : null}
      <LoadError
        title={t("This page could not load")}
        hint={t("Retry; if it keeps failing, reload the page.")}
        error={error.message}
        onRetry={retry}
      />
    </div>
  );
}
