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

function PostureIcon({ id, size = 12 }: { id: AgentApproval; size?: number }) {
  if (id === "auto") return <Zap size={size} className="shrink-0" aria-hidden />;
  if (id === "full") return <ShieldCheck size={size} className="shrink-0" aria-hidden />;
  return <Shield size={size} className="shrink-0" aria-hidden />;
}

/**
 * Inline permission-posture switcher inside the Agent composer toolbar,
 * backed directly by real AgentApproval ("ask" | "auto" | "full") on the thread.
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
  const toneClass =
    value === "auto"
      ? "bg-[#e7f4ee] text-[#17694a] hover:bg-[#d9eee3]"
      : value === "full"
        ? "bg-[#fdf1e0] text-[#955006] hover:bg-[#fae6c8]"
        : "text-muted hover:bg-elevated hover:text-text";

  return (
    <Menu
      width={256}
      align="left"
      disabled={disabled}
      ariaLabel={t("Write approval")}
      triggerClassName={`flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] px-2 text-small transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${toneClass}`}
      trigger={
        <span data-testid="composer-permission" className="flex items-center gap-1.5">
          <PostureIcon id={current.id} size={12} />
          <span className="whitespace-nowrap">{t(current.shortLabel)}</span>
          {!disabled && <ChevronDown size={11} className="shrink-0 opacity-60" aria-hidden />}
        </span>
      }
    >
      {(close) => (
        <div data-testid="composer-permission-menu">
          <p className="px-2 pb-1 pt-1.5 text-small text-muted">{t("Write approval")}</p>
          {POSTURES.map((item) => (
            <MenuItem
              key={item.id}
              active={item.id === value}
              onSelect={() => {
                close();
                if (item.id !== value) onChange(item.id);
              }}
            >
              <PostureIcon id={item.id} size={13} />
              <span className="min-w-0 flex-1 text-left">
                <span className="block truncate font-medium text-text">{t(item.label)}</span>
                <span className="block whitespace-normal text-caption leading-snug text-faint">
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
