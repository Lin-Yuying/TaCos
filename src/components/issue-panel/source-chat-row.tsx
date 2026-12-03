"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { MessageSquare } from "lucide-react";
import { getSourceThreadAction } from "@/app/agent-actions";
import type { SourceThread } from "@/lib/agent-threads";
import { useT } from "@/components/i18n-context";

// A task that an agent chat published links back to that chat (H-COLLAB-07).
// A private chat of another person stays hidden; the row then says only that it exists.
export function SourceChatRow({ workspaceId, threadId }: { workspaceId: string; threadId: string | null }) {
  const t = useT();
  const [thread, setThread] = useState<SourceThread | null | undefined>(undefined);

  useEffect(() => {
    if (!threadId) return;
    let cancelled = false;
    void getSourceThreadAction(workspaceId, threadId).then((result) => {
      if (!cancelled) setThread(result.ok ? result.data : null);
    });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, threadId]);

  if (!threadId || thread === undefined) return null;
  if (!thread) {
    return (
      <span
        className="inline-flex h-[30px] max-w-[220px] shrink-0 items-center gap-1.5 rounded-md px-2 text-small text-faint"
        data-testid="source-chat-row"
        title={t("Made in a private chat")}
      >
        <MessageSquare size={13} className="shrink-0" />
        <span className="truncate">{t("Made in a private chat")}</span>
      </span>
    );
  }
  return (
    <Link
      href={`/${workspaceId}/agent?thread=${thread.id}`}
      className="inline-flex h-[30px] max-w-[240px] shrink-0 items-center gap-1.5 rounded-md px-2 text-small text-muted transition-colors hover:bg-elevated hover:text-text"
      data-testid="source-chat-row"
      title={t("Source chat: {title}", { title: thread.title || t("New conversation") })}
    >
      <MessageSquare size={13} className="shrink-0 text-faint" />
      <span className="truncate">{thread.title || t("New conversation")}</span>
    </Link>
  );
}
