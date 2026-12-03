"use client";

import { HEADER_INSET } from "@/lib/page-chrome";

import { Link2, Lock, Maximize2, Minimize2, Trash2, X } from "lucide-react";
import type { ReactNode } from "react";
import { Menu, MenuItem } from "@/components/menu";
import { STATUS_META, StatusIcon } from "@/components/icons";
import { STATUS_ORDER } from "@/lib/constants";
import type { FlatDetail, IssueUpdate } from "./types";
import { useUI } from "@/components/ui-context";
import { useParams } from "next/navigation";
import { entityHref } from "@/lib/ui/entity-actions";
import { useT } from "@/components/i18n-context";

export function PanelHeader({
  detail,
  canChangeStatus,
  onUpdate,
  onRemove,
  onClose,
  expanded,
  onToggleExpanded,
  navigation,
  breadcrumb,
  watch,
  blocker,
}: {
  detail: FlatDetail;
  canChangeStatus: boolean;
  onUpdate: IssueUpdate;
  onRemove: () => void;
  onClose: () => void;
  expanded: boolean;
  onToggleExpanded: () => void;
  navigation: ReactNode;
  breadcrumb: ReactNode;
  watch: ReactNode;
  blocker?: ReactNode;
}) {
  const t = useT();
  const {workspaceId}=useParams<{workspaceId:string}>();
  const {toast}=useUI();
  const copyLink = () => {
    void navigator.clipboard.writeText(new URL(entityHref(workspaceId,{kind:"task",id:detail.id}),location.origin).href).then(()=>toast(t("Copied"))).catch(()=>toast(t("Could not copy. Retry.")));
  };
  const iconClass = "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-elevated hover:text-text focus-visible:outline-2 focus-visible:outline-accent";
  const statusClass = "inline-flex min-h-[33px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-1 text-small text-muted";
  const sizeLabel = t(expanded ? "Shrink panel" : "Expand panel");
  return (
    <div className={`flex min-h-[52px] shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border py-1.5 ${HEADER_INSET}`}>
      <div className="flex min-w-0 flex-[1_1_16rem] items-center gap-2">
        <span className="contents max-[600px]:hidden">{navigation}</span>
        {breadcrumb}
      </div>
      {canChangeStatus ? (
        <Menu
          width={180}
          triggerClassName={statusClass + " hover:bg-elevated hover:text-text focus-visible:outline-2 focus-visible:outline-accent"}
          trigger={
            <>
              <StatusIcon status={detail.status} size={11} />
              {t(STATUS_META[detail.status].label)}
            </>
          }
        >
          {(close) => (
            <>
              {STATUS_ORDER.map((status) => (
                <MenuItem
                  key={status}
                  active={status === detail.status}
                  onSelect={() => {
                    close();
                    void onUpdate({ status });
                  }}
                >
                  <StatusIcon status={status} size={13} />
                  {t(STATUS_META[status].label)}
                </MenuItem>
              ))}
            </>
          )}
        </Menu>
      ) : (
        <span
          title={t("Only assignees can change a task's status")}
          className={statusClass}
        >
          <StatusIcon status={detail.status} size={11} />
          {t(STATUS_META[detail.status].label)}
          <Lock size={11} className="text-faint" />
        </span>
      )}
      {blocker}
      <div className="ml-auto flex shrink-0 items-center gap-1" data-testid="task-header-actions">
        {watch}
        <button type="button" aria-label={t("Copy link")} title={t("Copy link")} onClick={copyLink} className={iconClass}>
          <Link2 size={15} aria-hidden />
        </button>
        <button type="button" aria-label={t("Move to Trash")} title={t("Move to Trash")} onClick={onRemove} className={iconClass + " mx-1 hover:!text-danger"}>
          <Trash2 size={15} aria-hidden />
        </button>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" aria-label={sizeLabel} title={sizeLabel} onClick={onToggleExpanded} className={iconClass}>
            {expanded ? <Minimize2 size={15} aria-hidden /> : <Maximize2 size={15} aria-hidden />}
          </button>
          <button type="button" onClick={onClose} className={iconClass}
            aria-label={t("Close panel")} title={t("Close panel")}>
            <X size={15} aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );
}
