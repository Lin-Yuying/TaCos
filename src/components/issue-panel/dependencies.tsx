"use client";

import { useState } from "react";
import { Plus, X } from "lucide-react";
import { STATUS_META } from "@/lib/constants";
import type { TaskDependency } from "@/lib/issues";
import { useT } from "@/components/i18n-context";

export function Dependencies({
  dependencies,
  blocked,
  busy,
  canEdit,
  adding,
  onAddingChange,
  onAdd,
  onRemove,
}: {
  dependencies: TaskDependency[];
  blocked: boolean;
  busy: boolean;
  canEdit: boolean;
  adding: boolean;
  onAddingChange: (open: boolean) => void;
  onAdd: (identifier: string) => Promise<boolean>;
  onRemove: (identifier: string) => Promise<boolean>;
}) {
  const t = useT();
  const [identifier, setIdentifier] = useState("");

  async function submit() {
    const next = identifier.trim();
    if (!next || busy) return;
    const ok = await onAdd(next);
    if (ok) {
      setIdentifier("");
      onAddingChange(false);
    }
  }

  return (
    <div data-testid="task-dependencies" tabIndex={-1}>
      {dependencies.length > 0 && <div className="mb-1.5 flex items-center gap-2 text-meta font-medium text-muted">
        <span>{t("Dependencies")}</span>
        <span className="text-faint tabular-nums">{dependencies.length}</span>
        {blocked ? (
          <span data-testid="task-blocked" className="inline-flex h-[18px] items-center rounded-[5px] px-1.5 whitespace-nowrap bg-elevated text-caption font-medium text-danger">
            {t("Blocked")}
          </span>
        ) : null}
        {canEdit && !adding && (
          <button
            type="button"
            data-testid="dependency-add-open"
            title={t("Add a dependency")}
            aria-label={t("Add a dependency")}
            onClick={() => onAddingChange(true)}
            className="ml-auto inline-flex items-center gap-1 rounded px-1 py-0.5 text-small text-faint hover:bg-elevated hover:text-text"
          >
            <Plus size={12} />
            {t("Add")}
          </button>
        )}
      </div>}
      {dependencies.length > 0 && (
        <div className="space-y-1">
          {dependencies.map((item) => (
            <div key={item.id} className="flex items-center gap-2 text-small">
              <span className="shrink-0 font-mono text-meta tabular-nums text-faint">{item.identifier}</span>
              <span className="min-w-0 flex-1 truncate text-text">{item.title}</span>
              <span className="shrink-0 text-faint">{t(STATUS_META[item.status].label)}</span>
              {canEdit && <button
                type="button"
                aria-label={t("no longer blocked by {task}", { task: item.identifier })}
                onClick={() => void onRemove(item.identifier)}
                className="shrink-0 rounded p-1 text-faint hover:text-text"
              >
                <X size={12} />
              </button>}
            </div>
          ))}
        </div>
      )}
      {canEdit && adding && (
        <div className={`flex flex-wrap items-center gap-2${dependencies.length > 0 ? " mt-2" : ""}`}>
          <input
            autoFocus
            value={identifier}
            aria-label={t("Task identifier")}
            placeholder={t("Task identifier")}
            onChange={(event) => setIdentifier(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") {
                event.preventDefault();
                void submit();
              }
              if (event.key === "Escape") {
                onAddingChange(false);
                setIdentifier("");
              }
            }}
            className="min-w-0 flex-1 bg-transparent font-mono text-small tabular-nums text-text placeholder:font-sans placeholder:text-faint"
          />
          <button
            type="button"
            disabled={!identifier.trim() || busy}
            onClick={() => void submit()}
            className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small shrink-0 bg-accent font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-40"
          >
            {t("Add")}
          </button>
          <button
            type="button"
            onClick={() => { onAddingChange(false); setIdentifier(""); }}
            className="shrink-0 rounded px-1 py-1 text-small text-faint hover:text-text"
          >
            {t("Cancel")}
          </button>
        </div>
      )}
    </div>
  );
}
