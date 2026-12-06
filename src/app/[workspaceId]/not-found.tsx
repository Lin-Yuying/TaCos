"use client";

import Link from "next/link";
import { FileQuestion, Trash2 } from "lucide-react";
import { useParams, usePathname } from "next/navigation";
import { PageHead, PRIMARY_BTN } from "@/components/ui/page-head";
import { useT } from "@/components/i18n-context";
import { EmptyState } from "@/components/ui/empty-state";

// The first path segment names the section a missing page was in ("Docs › Not found", p19/04).
const SECTION: Record<string, string> = { docs: "Docs", projects: "Projects", team: "Team", agent: "My agent", settings: "Settings", planning: "Planning", search: "Search" };

export default function WorkspaceNotFound() {
  const t = useT();
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const section = SECTION[usePathname().split("/")[2] ?? ""];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHead crumbs={[...(section ? [{ label: t(section), href: section === "Docs" ? `/${workspaceId}/docs` : undefined }] : []), { label: t("Not found") }]} />
      <EmptyState
        boxed
        className="flex-none pt-[170px]"
        icon={<FileQuestion />}
        title={t("This page could not be found")}
        hint={<span className="block max-w-[360px] text-body">{t("It may have been deleted, the link may be wrong, or it may not be shared with you.")}</span>}
      >
        <Link href={`/${workspaceId}/trash`} className="inline-flex h-[30px] items-center gap-1.5 rounded-lg px-2.5 text-small text-muted transition-colors hover:bg-active hover:text-text [&>svg]:size-3.5">
          <Trash2 aria-hidden />{t("Open Trash")}
        </Link>
        <Link href={`/${workspaceId}/start`} className={PRIMARY_BTN}>
          {t("Back to Start")}
        </Link>
      </EmptyState>
    </div>
  );
}
