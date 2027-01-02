"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Check } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { updateIssueAction } from "@/app/actions";
import { StatusIcon, STATUS_META } from "@/components/icons";
import { interpolate, useT } from "@/components/i18n-context";
import type { Status } from "@/lib/issues";

// The sheet lists statuses in their lifecycle order (p21/05), not the list's grouping order.
const SHEET_ORDER: Status[] = ["todo", "in_progress", "done", "canceled"];

/** design-final p21/05: on a phone, a task's status changes from a sheet at the bottom. */
export function StatusSheet({ workspaceId, task, onClose }: {
  workspaceId: string; task: { id: string; ref: string; status: Status }; onClose: () => void;
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function choose(status: Status) {
    if (busy) return;
    if (status === task.status) { onClose(); return; }
    setBusy(true);
    const result = await updateIssueAction(workspaceId, task.id, { status }).catch(() => ({ ok: false as const }));
    setBusy(false);
    if (!result.ok) { setError(t("Could not save. Retry.")); return; }
    router.refresh();
    onClose();
  }
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-[rgba(13,13,13,.28)]" />
        <Dialog.Content aria-describedby={undefined} data-testid="status-sheet"
          className="fixed inset-x-0 bottom-0 z-[70] rounded-t-2xl bg-bg px-1.5 pb-[calc(12px+env(safe-area-inset-bottom))] pt-2 shadow-[0_-8px_24px_rgba(0,0,0,.08)]">
          <div className="mx-auto mb-2 h-1 w-9 rounded-full bg-border-strong" aria-hidden />
          <Dialog.Title className="px-2.5 pb-1.5 text-small font-normal text-muted">
            {interpolate(t("Status · {ref}"), { ref: <span className="font-mono tabular-nums">{task.ref}</span> })}
          </Dialog.Title>
          {error && <p role="alert" className="px-2.5 pb-1 text-small text-danger">{error}</p>}
          {SHEET_ORDER.map((status) => (
            <button key={status} type="button" disabled={busy} onClick={() => void choose(status)}
              className={`flex h-11 w-full items-center gap-3 rounded-lg px-2.5 text-left text-prose text-text disabled:opacity-60 ${status === task.status ? "bg-elevated" : ""}`}>
              <StatusIcon status={status} size={16} />
              {t(STATUS_META[status].label)}
              {status === task.status && <Check size={16} className="ml-auto text-muted" aria-label={t("Current")} />}
            </button>
          ))}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
