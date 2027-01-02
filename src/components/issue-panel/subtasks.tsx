"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { STATUS_META } from "@/lib/constants";
import type { IssueChild } from "@/lib/issues";
import { useT } from "@/components/i18n-context";

export function Subtasks({
  tasks,
  busy,
  canEdit,
  adding,
  onAddingChange,
  onAdd,
}: {
  tasks: IssueChild[];
  busy: boolean;
  canEdit: boolean;
  adding: boolean;
  onAddingChange: (open: boolean) => void;
  onAdd: (title: string) => Promise<boolean>;
}) {
  const t = useT();
  const [title, setTitle] = useState("");

  async function submit() {
    const next = title.trim();
    if (!next || busy) return;
    const ok = await onAdd(next);
    if (ok) {
      setTitle("");
      onAddingChange(false);
    }
  }

  return (
    <div data-testid="subtasks">
      {tasks.length > 0 && <div className="mb-1.5 flex items-center gap-2 text-meta font-medium text-muted">
        <span>{t("Subtasks")}</span>
        <span className="text-faint tabular-nums">{tasks.length}</span>
        {canEdit && !adding && (
          <button
            type="button"
            data-testid="subtask-add-open"
            title={t("Add a subtask")}
            aria-label={t("Add a subtask")}
            onClick={() => onAddingChange(true)}
            className="ml-auto inline-flex items-center gap-1 rounded px-1 py-0.5 text-small text-faint hover:bg-elevated hover:text-text"
          >
            <Plus size={12} />
            {t("Add")}
          </button>
        )}
      </div>}
      {tasks.length > 0 && (
        <div className="space-y-1">
          {tasks.map((child) => (
            <div key={child.id} className="flex items-baseline gap-2 text-small">
              <span className="shrink-0 font-mono text-meta tabular-nums text-faint">{child.identifier}</span>
              <span className="min-w-0 flex-1 truncate text-text">{child.title}</span>
              <span className="shrink-0 text-faint">{t(STATUS_META[child.status].label)}</span>
            </div>
          ))}
        </div>
      )}
      {canEdit && adding && (
        <div className={`flex flex-wrap items-center gap-2${tasks.length > 0 ? " mt-2" : ""}`}>
          <input
            autoFocus
            value={title}
            aria-label={t("Subtask title")}
            placeholder={t("Subtask title")}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") {
                event.preventDefault();
                void submit();
              }
              if (event.key === "Escape") {
                onAddingChange(false);
                setTitle("");
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-small text-text placeholder:text-faint"
          />
          <button
            type="button"
            disabled={!title.trim() || busy}
            onClick={() => void submit()}
            className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small shrink-0 bg-accent font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-40"
          >
            {t("Add")}
          </button>
          <button
            type="button"
            onClick={() => { onAddingChange(false); setTitle(""); }}
            className="shrink-0 rounded px-1 py-1 text-small text-faint hover:text-text"
          >
            {t("Cancel")}
          </button>
        </div>
      )}
    </div>
  );
}
