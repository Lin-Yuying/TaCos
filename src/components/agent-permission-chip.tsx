"use client";

import { ChevronDown, Shield, ShieldCheck, Zap } from "lucide-react";
import { Menu, MenuItem } from "@/components/menu";
import { useT } from "@/components/i18n-context";
import type { AgentApproval } from "@/lib/agent-threads";

const POSTURES: {
  id: AgentApproval;
  shortLabel: string;
  label: string;
  detail: string;
}[] = [
  {
    id: "ask",
    shortLabel: "Ask each write",
    label: "Ask for approval",
    detail: "Every TaCos write waits for a card.",
  },
  {
    id: "auto",
    shortLabel: "Auto-approve",
    label: "Approve for me",
    detail: "Writes go through; risky ones still ask.",
  },
  {
    id: "full",
    shortLabel: "Full access",
    label: "Full access",
    detail: "The agent may touch the machine. Delete actions still ask.",
  },
];

function PostureIcon({ id, size = 12, tinted = false }: { id: AgentApproval; size?: number; tinted?: boolean }) {
  if (id === "auto") {
    return <Zap size={size} className={`shrink-0 ${tinted ? "text-[#17694a]" : ""}`} aria-hidden />;
  }
  if (id === "full") {
    return <ShieldCheck size={size} className={`shrink-0 ${tinted ? "text-[#9a5b13]" : ""}`} aria-hidden />;
  }
  return <Shield size={size} className="shrink-0" aria-hidden />;
}

/**
 * Inline permission-posture switcher inside the Agent composer toolbar,
 * harmonized with the neutral ghost-chip aesthetic of the composer.
 */
export function PermissionModeChip({
  value,
  onChange,
  disabled,
}: {
  value: AgentApproval;
  onChange: (next: AgentApproval) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const current = POSTURES.find((p) => p.id === value) ?? POSTURES[0];

  return (
    <Menu
      width={256}
      align="left"
      disabled={disabled}
      ariaLabel={t("Write approval")}
      triggerClassName="flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] px-2 text-small text-muted transition-colors hover:bg-elevated hover:text-text disabled:cursor-not-allowed disabled:opacity-50"
      trigger={
        <span data-testid="composer-permission" className="flex items-center gap-1.5">
          <PostureIcon id={current.id} size={12} tinted />
          <span className="whitespace-nowrap">{t(current.shortLabel)}</span>
          {!disabled && <ChevronDown size={11} className="shrink-0 opacity-60" aria-hidden />}
        </span>
      }
    >
      {(close) => (
        <div data-testid="composer-permission-menu">
          <p className="px-2 pb-1 pt-1.5 text-caption font-medium text-faint">{t("Write approval")}</p>
          {POSTURES.map((item) => (
            <MenuItem
              key={item.id}
              active={item.id === value}
              onSelect={() => {
                close();
                if (item.id !== value) onChange(item.id);
              }}
            >
              <PostureIcon id={item.id} size={13} tinted={item.id === value} />
              <span className="min-w-0 flex-1 text-left">
                <span className="block truncate font-medium text-text">{t(item.label)}</span>
                <span className="mt-0.5 block whitespace-normal text-meta leading-[1.45] text-faint">
                  {t(item.detail)}
                </span>
              </span>
            </MenuItem>
          ))}
        </div>
      )}
    </Menu>
  );
}
