"use client";
import { OptionSearch,matchesOption } from "@/components/ui/option-search";

import { Fragment, useState, type ReactNode } from "react";
import { Users } from "lucide-react";
import { Menu, MenuItem } from "@/components/menu";
import { LabelPill, PRIORITY_META, PriorityIcon, STATUS_META, StatusIcon } from "@/components/icons";
import { AssigneeAvatar, AssigneeStack } from "@/components/issue-table";
import { AgentFace } from "@/components/team-view";
import { DuePicker } from "@/components/ui/due-picker";
import { STATUS_ORDER, type Priority } from "@/lib/constants";
import type { Member } from "@/lib/issues";
import type { AssigneeCandidates, Candidate } from "@/lib/org/assignees";
import { translateCandidateName, translateCandidateNote } from "@/lib/org/candidate-i18n";
import type { FlatDetail, IssueUpdate } from "./types";
import { useLocale, useT } from "@/components/i18n-context";
import { SquadFace } from "@/components/squads-view";

/** A value you can click; the cell is pulled left so the text lines up with the column and the hover box reaches past it. */
const VALUE = "flex min-h-7 min-w-0 max-w-full items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 text-body text-text transition-colors hover:bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring";

function Field({ name, children }: { name: string; children: ReactNode }) {
  return <>
    <span className="text-small text-faint">{name}</span>
    <div className="-ml-1.5 flex min-h-7 min-w-0 items-center">{children}</div>
  </>;
}

function dueText(date: string, locale: string): string {
  const [year, month, day] = date.split("-").map(Number);
  const at = new Date(year, month - 1, day);
  return at.toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric", ...(year === new Date().getFullYear() ? {} : { year: "numeric" }) });
}

/**
 * The task's properties as two columns of name and value (design-final p02/01, p02/03):
 * Status, Priority, Assignee, Reviewer (a squad task: who gave it to the squad), Due, Labels.
 */
export function PropertiesGrid({
  detail,
  members,
  assigneeCandidates,
  canChangeStatus,
  onUpdate,
  onCollection,
  onAssignSquad,
  squad,
  reviewer,
  more,
  recurrence,
}: {
  detail: FlatDetail;
  members: Member[];
  assigneeCandidates?: AssigneeCandidates | null;
  canChangeStatus: boolean;
  onUpdate: IssueUpdate;
  onCollection: (change: {kind: "assignee" | "label"; value: string; selected: boolean}) => void;
  onAssignSquad?: (squadId: string | null) => void;
  /** The squad the task is given to: the assignee line when no one else is on it (p22/02). */
  squad?: { id?: string; name: string; leaderName: string } | null;
  /** Who reviews the result of a squad task. */
  reviewer?: { name: string; avatar: string | null } | null;
  /** The 3.0 controls the design does not draw (labels, claim, recurrence); shown on hover. */
  more?: ReactNode;
  /** A repeating task shows its cadence as a field. */
  recurrence?: ReactNode;
}) {
  const t = useT();
  const locale = useLocale();
  const [memberQuery,setMemberQuery]=useState("");

  const agentIds = new Set([
    ...(assigneeCandidates?.sharedAgents.map((a) => a.id) ?? []),
    ...(assigneeCandidates?.mine ? [assigneeCandidates.mine.id] : []),
  ]);
  const isAgentAssignee = (a: { id: string; kind?: string }) => a.kind === "agent" || agentIds.has(a.id);

  const names = detail.assignees.map((assignee) => assignee.displayName).join(", ");
  const allAssigned = members.length > 0 && members.every((member) =>
    detail.assignees.some((assignee) => assignee.id === member.id)
  );
  const status = <><StatusIcon status={detail.status} size={14} />{t(STATUS_META[detail.status].label)}</>;
  const assignee = detail.assignees.length === 0
    ? squad
      ? <><SquadFace size={20} /><span className="truncate">{squad.name}</span><span className="text-faint">{t("· leader {name}", { name: squad.leaderName })}</span></>
      : <span className="text-faint">{t("Unassigned")}</span>
    : <>
        {detail.assignees.length === 1
          ? isAgentAssignee(detail.assignees[0])
            ? <AgentFace size={20} />
            : <AssigneeAvatar displayName={detail.assignees[0].displayName} avatar={detail.assignees[0].avatar} size={20} />
          : <AssigneeStack assignees={detail.assignees} size={20} max={3} />}
        <span title={names} className="min-w-0 truncate">{names}</span>
      </>;

  const fitsCandidate = (c: Candidate) => matchesOption(memberQuery, c.name, c.note);
  const candidateGroups: { title: string; picks: Candidate[] }[] = assigneeCandidates
    ? [
        { title: t("People"), picks: assigneeCandidates.people.filter(fitsCandidate) },
        { title: t("Shared agents"), picks: assigneeCandidates.sharedAgents.filter(fitsCandidate) },
        { title: t("Squads"), picks: onAssignSquad ? assigneeCandidates.squads.filter(fitsCandidate) : [] },
        { title: t("Only you see this"), picks: assigneeCandidates.mine && fitsCandidate(assigneeCandidates.mine) ? [assigneeCandidates.mine] : [] },
      ].filter((group) => group.picks.length > 0)
    : [];

  return (
    <div className="group/props relative grid grid-cols-[64px_minmax(0,1fr)_64px_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5" data-testid="task-toolbar">
      <Field name={t("Status")}>
        {canChangeStatus ? (
          <Menu width={180} className="min-w-0" triggerClassName={VALUE} trigger={status}>
            {(close) => STATUS_ORDER.map((next) => (
              <MenuItem key={next} active={next === detail.status} onSelect={() => { close(); void onUpdate({ status: next }); }}>
                <StatusIcon status={next} size={13} />{t(STATUS_META[next].label)}
              </MenuItem>
            ))}
          </Menu>
        ) : (
          <span title={t("Only assignees can change a task's status")} className={VALUE.replace(" hover:bg-elevated", "")} data-testid="task-status-locked">{status}</span>
        )}
      </Field>

      <Field name={t("Priority")}>
        <Menu width={180} className="min-w-0" triggerClassName={VALUE}
          trigger={detail.priority ? <><PriorityIcon priority={detail.priority} size={14} />{t(PRIORITY_META[detail.priority].label)}</> : <span className="text-faint">{t("No priority")}</span>}>
          {(close) => ([4, 3, 2, 1, 0] as Priority[]).map((priority) => (
            <MenuItem key={priority} active={priority === detail.priority} onSelect={() => { close(); void onUpdate({ priority }); }}>
              <PriorityIcon priority={priority} size={13} />{t(PRIORITY_META[priority].label)}
            </MenuItem>
          ))}
        </Menu>
      </Field>

      <Field name={t("Assignee")}>
        {detail.reviewStatus !== "approved" ? (
          <span title={t("Assignees can change after the task is approved")} className={VALUE.replace(" hover:bg-elevated", "")}>{assignee}</span>
        ) : (
          <Menu width={300} className="min-w-0 max-w-full" triggerClassName={VALUE} trigger={assignee}>
            {(close) => (
              <>
                <MenuItem active={detail.assignees.length === 0 && !detail.squadId} onSelect={() => {
                  close();
                  for (const one of detail.assignees) onCollection({ kind: "assignee", value: one.id, selected: false });
                  if (detail.squadId && onAssignSquad) onAssignSquad(null);
                }}>
                  <span className="text-faint">—</span> {t("Unassigned")}
                </MenuItem>
                <MenuItem active={members.length > 0 && allAssigned} onSelect={() => {
                  close();
                  for (const member of members) if (!detail.assignees.some((a) => a.id === member.id)) onCollection({ kind: "assignee", value: member.id, selected: true });
                }}>
                  <Users size={14} className="text-muted" /> {t("Everyone")}
                </MenuItem>
                <div className="my-1 border-t border-border" />
                <OptionSearch value={memberQuery} onChange={setMemberQuery} selected={detail.assignees.length + (detail.squadId ? 1 : 0)}/>
                {assigneeCandidates ? (
                  candidateGroups.map((group, index) => (
                    <Fragment key={group.title}>
                      {index > 0 && <div className="my-1 border-t border-border-soft" />}
                      <div className="px-2 pt-1.5 pb-1 text-meta font-medium text-faint">{group.title}</div>
                      {group.picks.map((candidate) => {
                        const on = candidate.kind === "squad"
                          ? detail.squadId === candidate.id
                          : detail.assignees.some((one) => one.id === candidate.id);
                        return (
                          <MenuItem
                            key={`${candidate.kind}:${candidate.id}`}
                            active={on}
                            onSelect={() => {
                              if (candidate.kind === "squad") {
                                close();
                                onAssignSquad?.(on ? null : candidate.id);
                              } else {
                                onCollection({ kind: "assignee", value: candidate.id, selected: !on });
                              }
                            }}
                          >
                            {candidate.kind === "squad"
                              ? <SquadFace size={18} />
                              : candidate.kind === "agent"
                                ? <AgentFace size={18} />
                                : <AssigneeAvatar displayName={candidate.name} avatar={candidate.avatar} size={18} />}
                            <span title={translateCandidateName(candidate, t)} className="min-w-0 flex-1 truncate text-left">
                              {translateCandidateName(candidate, t)}
                            </span>
                            {candidate.note && (
                              <span className="ml-auto max-w-[130px] shrink-0 truncate pl-2 text-caption text-faint">
                                {translateCandidateNote(candidate.note, t)}
                              </span>
                            )}
                          </MenuItem>
                        );
                      })}
                    </Fragment>
                  ))
                ) : (
                  members.filter(member=>matchesOption(memberQuery,member.displayName,member.username)).map((member) => {
                    const on = detail.assignees.some((one) => one.id === member.id);
                    return (
                      <MenuItem key={member.id} active={on} onSelect={() => onCollection({ kind: "assignee", value: member.id, selected: !on })}>
                        <AssigneeAvatar displayName={member.displayName} avatar={member.avatar} size={16} />
                        <span title={member.displayName} className="min-w-0 flex-1 truncate text-left">{member.displayName}</span>
                      </MenuItem>
                    );
                  })
                )}
              </>
            )}
          </Menu>
        )}
      </Field>

      {reviewer && (
        <Field name={t("Reviewer")}>
          <span className={VALUE.replace(" hover:bg-elevated", "")} data-testid="task-reviewer">
            <AssigneeAvatar displayName={reviewer.name} avatar={reviewer.avatar} size={20} />{reviewer.name}
          </span>
        </Field>
      )}

      <Field name={t("Due")}>
        <DuePicker value={detail.dueDate} reminder={detail.reminder} onSave={(dueDate, reminder) => onUpdate({ dueDate, reminder })} triggerClassName={VALUE}
          triggerContent={detail.dueDate ? <span className="tabular-nums">{dueText(detail.dueDate, locale)}</span> : <span className="text-faint">{t("No due date")}</span>} />
      </Field>

      {detail.labels.length > 0 && (
        <Field name={t("Labels")}>
          <div className="flex min-w-0 items-center gap-1.5 px-1.5" title={detail.labels.map((label) => label.name).join(", ")}>
            {detail.labels.slice(0, 2).map((label) => (
              <LabelPill key={label.id} name={label.name} color={label.color} small maxWidth={120} />
            ))}
            {detail.labels.length > 2 && <span className="text-small text-faint">+{detail.labels.length - 2}</span>}
          </div>
        </Field>
      )}

      {detail.recurrence && recurrence && <Field name={t("Repeats")}>{recurrence}</Field>}

      {more && (
        <div className="absolute -top-1 right-0 flex items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/props:opacity-100 has-[[aria-expanded=true]]:opacity-100" data-testid="task-more-properties">
          {more}
        </div>
      )}
    </div>
  );
}
