"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ListTodo } from "lucide-react";
import { listThreadTasksAction } from "@/app/agent-actions";
import type { ThreadTask } from "@/lib/agent-threads";
import { useUI } from "@/components/ui-context";
import { StatusIcon } from "@/components/icons";
import { useT } from "@/components/i18n-context";
import { Menu, MenuItem } from "@/components/menu";

export function ThreadGeneratedTasks({ workspaceId, threadId, busy }: {
  workspaceId: string;
  threadId: string;
  busy: boolean;
}) {
  const t = useT();
  const { openIssue } = useUI();
  const [tasks, setTasks] = useState<ThreadTask[]>([]);

  // A completed turn can publish more tasks; keep the previous list while it runs.
  useEffect(() => {
    if (busy) return;
    let cancelled = false;
    void listThreadTasksAction(workspaceId, threadId).then((result) => {
      if (!cancelled && result.ok) setTasks(result.data);
    }).catch(() => { /* Keep the previous list if the connection was interrupted. */ });
    return () => { cancelled = true; };
  }, [workspaceId, threadId, busy]);

  if (!tasks.length) return null;
  return (
    <div data-testid="thread-generated-tasks" className="shrink-0">
      <Menu
        openOnHover
        align="right"
        width={340}
        ariaLabel={t("Tasks generated")}
        triggerClassName="inline-flex h-[28px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-border px-2 text-small text-muted hover:bg-elevated hover:text-text"
        trigger={<>
          <ListTodo size={13} aria-hidden />
          {t("Tasks generated")}
          <span className="text-caption tabular-nums text-faint">{tasks.length}</span>
          <ChevronDown size={12} aria-hidden />
        </>}
      >
        {(close) => tasks.map((task) => (
          <MenuItem key={task.id} onSelect={() => { close(); openIssue(task.id); }}>
            <span className="shrink-0"><StatusIcon status={task.status} size={12} /></span>
            <span className="max-w-[34%] shrink-0 truncate text-small text-muted" title={task.ref}>{task.ref}</span>
            <span className="min-w-0 break-words">{task.title}</span>
          </MenuItem>
        ))}
      </Menu>
    </div>
  );
}
