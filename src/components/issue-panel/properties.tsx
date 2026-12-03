"use client";
import { PROPERTY_TRIGGER } from "@/components/ui/property-control";
import { OptionSearch,matchesOption } from "@/components/ui/option-search";

import { useState } from "react";
import { Users } from "lucide-react";
import { Menu, MenuItem } from "@/components/menu";
import { LabelPill, PRIORITY_META, PriorityIcon } from "@/components/icons";
import { AssigneeAvatar, AssigneeStack } from "@/components/issue-table";
import type { Priority } from "@/lib/constants";
import type { Member } from "@/lib/issues";
import type { FlatDetail, IssueUpdate } from "./types";
import { useT } from "@/components/i18n-context";

export function PropertiesRow({
  detail,
  members,
  onUpdate,
  onCollection,
}: {
  detail: FlatDetail;
  members: Member[];
  onUpdate: IssueUpdate;
  onCollection: (change: {kind: "assignee" | "label"; value: string; selected: boolean}) => void;
}) {
  const t = useT();
  const [memberQuery,setMemberQuery]=useState("");

  const assigneeList = detail.assignees.map((assignee, index) => (
    <span key={assignee.id} className="inline-flex min-w-0 max-w-full items-center">
      <span title={assignee.displayName} className="min-w-0 max-w-[220px] truncate">
        {assignee.displayName}{index < detail.assignees.length - 1 ? "," : ""}
      </span>
    </span>
  ));
  const allAssigned = members.every((member) =>
    detail.assignees.some((assignee) => assignee.id === member.id)
  );

  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-0.5">
      <Menu
        width={180}
        className="max-w-full"
        triggerClassName={PROPERTY_TRIGGER}
        trigger={
          <>
            <PriorityIcon priority={detail.priority} size={13} />
            {t(PRIORITY_META[detail.priority].label)}
          </>
        }
      >
        {(close) => (
          <>
            {([4, 3, 2, 1, 0] as Priority[]).map((priority) => (
              <MenuItem
                key={priority}
                active={priority === detail.priority}
                onSelect={() => {
                  close();
                  void onUpdate({ priority });
                }}
              >
                <PriorityIcon priority={priority} size={13} />
                {t(PRIORITY_META[priority].label)}
              </MenuItem>
            ))}
          </>
        )}
      </Menu>

      {detail.reviewStatus !== "approved" ? (
        <span
          title={t("Assignees can change after the task is approved")}
          className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 rounded-md px-2 py-1 text-small text-faint"
        >
          {detail.assignees.length === 0 ? t("Unassigned") : assigneeList}
        </span>
      ) : (
      <Menu
        width={220}
        className="min-w-0 max-w-full"
        triggerClassName={`${PROPERTY_TRIGGER} min-w-0 max-w-full flex-wrap`}
        trigger={
          <>
            {detail.assignees.length === 0 ? (
              t("Assignee…")
            ) : (
              <>
                <AssigneeStack assignees={detail.assignees} size={16} max={3} />
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-0.5 text-left">
                  {assigneeList}
                </span>
              </>
            )}
          </>
        }
      >
        {(close) => (
          <>
            <MenuItem
              active={detail.assignees.length === 0}
              onSelect={() => {
                close();
                for(const assignee of detail.assignees)onCollection({kind:"assignee",value:assignee.id,selected:false});
              }}
            >
              <span className="text-faint">—</span> {t("Unassigned")}
            </MenuItem>
            <MenuItem
              active={members.length > 0 && allAssigned}
              onSelect={() => {
                close();
                for(const member of members)if(!detail.assignees.some(a=>a.id===member.id))onCollection({kind:"assignee",value:member.id,selected:true});
              }}
            >
              <Users size={14} className="text-muted" /> {t("Everyone")}
            </MenuItem>
            <div className="my-1 border-t border-border" />
            <OptionSearch value={memberQuery} onChange={setMemberQuery} selected={detail.assignees.length}/>{members.filter(member=>matchesOption(memberQuery,member.displayName,member.username)).map((member) => {
              const on = detail.assignees.some((assignee) => assignee.id === member.id);
              return (
                <MenuItem
                  key={member.id}
                  active={on}
                  onSelect={() => {
                    onCollection({kind:"assignee", value:member.id, selected:!on});
                  }}
                >
                  <AssigneeAvatar
                    displayName={member.displayName}
                    avatar={member.avatar}
                    size={16}
                  />
                  <span title={member.displayName} className="min-w-0 flex-1 truncate text-left">
                    {member.displayName}
                  </span>
                </MenuItem>
              );
            })}
          </>
        )}
      </Menu>
      )}

      {detail.labels.length > 0 && (
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 px-2 py-1 text-small text-muted"
          title={detail.labels.map((label) => label.name).join(", ")}>
          {detail.labels.slice(0, 2).map((label) => (
            <LabelPill key={label.id} name={label.name} color={label.color} small maxWidth={140} />
          ))}
          {detail.labels.length > 2 && <span className="text-faint">+{detail.labels.length - 2}</span>}
        </div>
      )}
    </div>
  );
}
