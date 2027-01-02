"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, CircleDot, Plus, Search, Trash2, User, X } from "lucide-react";
import { AssigneeAvatar } from "@/components/issue-table";
import { Menu, MenuItem } from "@/components/menu";
import { ICON_BTN, PageHead, PRIMARY_BTN, type PageTab } from "@/components/ui/page-head";
import { ProjectIcon } from "@/components/icons";
import { Modal } from "@/components/ui/modal";
import { useT, useLocale } from "@/components/i18n-context";
import { useUI } from "@/components/ui-context";
import {
  INITIATIVE_STATUSES,
  INITIATIVE_STATUS_META,
  PRIORITY_META,
  type InitiativeStatus,
  type Priority,
} from "@/lib/constants";
import type { Label } from "@/lib/issues";
import type { Initiative, InitiativeInput } from "@/lib/planning/initiatives";
import { formatDay } from "@/lib/planning/dates";
import {
  FieldLabel,
  inputClass,
  primaryButton,
  quietButton,
} from "@/components/planning-ui";
import {
  createInitiativeAction,
  deleteInitiativeAction,
  updateInitiativeAction,
} from "@/app/planning-actions";

type MemberOption = { id: string; displayName: string; avatar: string | null };
type ProjectOption = { id: string; name: string; key: string; color: string; icon: string | null };

type Draft = {
  id: string | null;
  name: string;
  description: string;
  status: InitiativeStatus;
  priority: Priority;
  ownerId: string;
  targetDate: string;
  labelIds: string[];
  projectIds: string[];
  resources: Array<{ title: string; url: string }>;
};

// design-final p12/03: Name / Projects / Owner / Target date / Progress.
const ROW_GRID = "grid grid-cols-[1fr_150px_120px_110px_80px] items-center gap-4 rounded-lg px-3 max-[600px]:grid-cols-[minmax(0,1fr)_auto] max-[600px]:gap-2 max-[600px]:px-2";

const COMPACT_FIELD =
  "rounded-md border border-border bg-bg px-2 py-1 text-small text-text";

function emptyDraft(): Draft {
  return {
    id: null,
    name: "",
    description: "",
    status: "proposed",
    priority: 0,
    ownerId: "",
    targetDate: "",
    labelIds: [],
    projectIds: [],
    resources: [],
  };
}

function draftFrom(initiative: Initiative): Draft {
  return {
    id: initiative.id,
    name: initiative.name,
    description: initiative.description,
    status: initiative.status,
    priority: initiative.priority,
    ownerId: initiative.ownerId ?? "",
    targetDate: initiative.targetDate ?? "",
    labelIds: initiative.labels.map((label) => label.id),
    projectIds: initiative.projects.map((project) => project.id),
    resources: initiative.resources.map((resource) => ({ ...resource })),
  };
}

export function PlanningInitiatives({
  workspaceId,
  currentUserId,
  isAdmin,
  initiatives,
  members,
  projects,
  labels,
  tabs,
}: {
  workspaceId: string;
  tabs: PageTab[];
  currentUserId: string;
  isAdmin: boolean;
  initiatives: Initiative[];
  members: MemberOption[];
  projects: ProjectOption[];
  labels: Label[];
}) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const { confirm } = useUI();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<InitiativeStatus | "all">("all");
  const [owner, setOwner] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return initiatives.filter(
      (initiative) =>
        (status === "all" || initiative.status === status) &&
        (!owner || initiative.ownerId === owner) &&
        (!needle ||
          initiative.name.toLowerCase().includes(needle) ||
          initiative.description.toLowerCase().includes(needle))
    );
  }, [initiatives, query, status, owner]);

  async function save() {
    if (!draft) return;
    if (!draft.name.trim()) {
      setError(t("Name is required"));
      return;
    }
    setSaving(true);
    const input: InitiativeInput = {
      name: draft.name,
      description: draft.description,
      status: draft.status,
      priority: draft.priority,
      ownerId: draft.ownerId || null,
      targetDate: draft.targetDate || null,
      labelIds: draft.labelIds,
      resources: draft.resources.filter((resource) => resource.url.trim()),
    };
    const result = draft.id
      ? await updateInitiativeAction(workspaceId, draft.id, input, draft.projectIds)
      : await createInitiativeAction(workspaceId, input, draft.projectIds);
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setDraft(null);
    setError(null);
    router.refresh();
  }


  async function remove() {
    if (!draft?.id) return;
    const ok = await confirm(t("Delete this initiative? Its projects and tasks stay."), { action: t("Delete") });
    if (!ok) return;
    setSaving(true);
    const result = await deleteInitiativeAction(workspaceId, draft.id);
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setDraft(null);
    setError(null);
    router.refresh();
  }


  const ownerOf = members.find((member) => member.id === owner);
  const firstName = (initiative: Initiative) =>
    initiative.ownerId === currentUserId ? t("You") : (initiative.ownerName ?? "").split(" ")[0];
  const filterTrigger = "inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-small text-muted transition-colors hover:bg-active hover:text-text [&>svg]:size-3.5";

  return (
    <>
      <PageHead
        title={t("Planning")}
        tabs={tabs}
        actions={
          <>
            {searchOpen ? (
              <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} onBlur={() => { if (!query) setSearchOpen(false); }}
                onKeyDown={(event) => { if (event.key === "Escape") { setQuery(""); setSearchOpen(false); } }}
                placeholder={t("Search initiatives…")} aria-label={t("Search initiatives")} data-testid="initiative-search"
                className="h-[30px] w-[220px] rounded-lg border border-border-strong bg-bg px-2.5 text-small text-text placeholder:text-faint" />
            ) : (
              <button type="button" onClick={() => setSearchOpen(true)} aria-label={t("Search initiatives")} className={ICON_BTN} data-testid="initiative-search-open"><Search aria-hidden /></button>
            )}
            <button type="button" onClick={() => { setDraft(emptyDraft()); setError(null); }} className={PRIMARY_BTN} data-testid="initiative-new"><Plus />{t("New initiative")}</button>
          </>
        }
        tabsRight={
          <>
            <Menu width={220} align="right" ariaLabel={t("Filter by owner")} triggerClassName={filterTrigger}
              trigger={<span className="inline-flex items-center gap-1.5" data-testid="initiative-owner-filter"><User size={14} aria-hidden />{ownerOf ? ownerOf.displayName : t("All owners")}<ChevronDown size={12} className="text-faint" aria-hidden /></span>}>
              {(close) => (
                <>
                  <MenuItem active={!owner} onSelect={() => { setOwner(""); close(); }}>{t("All owners")}</MenuItem>
                  {members.map((member) => (
                    <MenuItem key={member.id} active={owner === member.id} onSelect={() => { setOwner(member.id); close(); }}>
                      <AssigneeAvatar displayName={member.displayName} avatar={member.avatar} size={18} />{member.id === currentUserId ? t("You") : member.displayName}
                    </MenuItem>
                  ))}
                </>
              )}
            </Menu>
            <Menu width={200} align="right" ariaLabel={t("Filter by status")} triggerClassName={filterTrigger}
              trigger={<span className="inline-flex items-center gap-1.5" data-testid="initiative-status-filter"><CircleDot size={14} aria-hidden />{status === "all" ? t("All statuses") : t(INITIATIVE_STATUS_META[status].label)}<ChevronDown size={12} className="text-faint" aria-hidden /></span>}>
              {(close) => (
                <>
                  <MenuItem active={status === "all"} onSelect={() => { setStatus("all"); close(); }}>{t("All statuses")}</MenuItem>
                  {INITIATIVE_STATUSES.map((value) => (
                    <MenuItem key={value} active={status === value} onSelect={() => { setStatus(value); close(); }}>{t(INITIATIVE_STATUS_META[value].label)}</MenuItem>
                  ))}
                </>
              )}
            </Menu>
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-2" data-testid="initiative-list">
        {shown.length === 0 ? (
          <div className="mx-auto mt-[120px] max-w-[420px] px-6 text-center" data-testid="initiative-empty">
            <p className="text-body text-faint">
              {initiatives.length === 0
                ? t("No initiatives yet. Group projects under one objective to report progress upward.")
                : t("No initiatives match these filters.")}
            </p>
          </div>
        ) : (
          <>
            <div className={`${ROW_GRID} h-9 text-meta font-medium text-faint max-[600px]:hidden`}>
              <span>{t("Name")}</span><span>{t("Projects")}</span><span>{t("Owner")}</span><span>{t("Target date")}</span><span className="text-right">{t("Progress")}</span>
            </div>
            {shown.map((initiative) => (
              <button key={initiative.id} type="button" data-testid="initiative-row" onClick={() => { setDraft(draftFrom(initiative)); setError(null); }}
                aria-label={t("Edit {name}", { name: initiative.name })}
                className={`${ROW_GRID} h-14 w-full text-left text-body hover:bg-active`}>
                <span className="min-w-0">
                  <span className="block truncate font-medium text-text">{initiative.name}</span>
                  {initiative.description && <span className="block truncate text-small text-faint">{initiative.description}</span>}
                </span>
                {initiative.projects.length === 0 ? (
                  <span className="text-small text-faint max-[600px]:hidden">{t("No projects linked")}</span>
                ) : (
                  <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-small tabular-nums text-muted max-[600px]:hidden">
                    {initiative.projects.slice(0, 3).map((project) => <ProjectIcon key={project.id} color={project.color} icon={project.icon} size={13} />)}
                    {initiative.projects.length === 1 ? t("1 project") : t("{count} projects", { count: initiative.projects.length })}
                  </span>
                )}
                <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-small text-muted max-[600px]:hidden">
                  {initiative.ownerName ? <><AssigneeAvatar displayName={initiative.ownerName} avatar={initiative.ownerAvatar} size={20} /><span className="truncate">{firstName(initiative)}</span></> : <span className="text-faint">{t("No owner")}</span>}
                </span>
                <span className={`whitespace-nowrap text-small tabular-nums max-[600px]:hidden ${initiative.targetDate ? "text-muted" : "text-faint"}`}>
                  {initiative.targetDate ? formatDay(initiative.targetDate, locale) : t("No target date")}
                </span>
                <span className={`text-right text-small tabular-nums ${initiative.projects.length ? "text-muted" : "text-faint"}`}>
                  {initiative.projects.length ? `${initiative.progress.percent}%` : "—"}
                </span>
              </button>
            ))}
          </>
        )}
      </div>

      <Modal
        open={draft !== null}
        onClose={() => {
          if (!saving) setDraft(null);
        }}
        title={draft?.id ? t("Edit initiative") : t("New initiative")}
        className="max-w-[480px] !p-0"
      >
        {draft && (
          <div data-testid="initiative-editor">
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
              <h2 className="text-lead font-semibold">
                {draft.id ? t("Edit initiative") : t("New initiative")}
              </h2>
              <button
                type="button"
                onClick={() => setDraft(null)}
                aria-label={t("Close")}
                className="rounded p-1 text-faint transition-colors hover:bg-elevated hover:text-text"
              >
                <X size={14} />
              </button>
            </div>
            <div className="space-y-4 p-4">
            {error && <div className="rounded border border-danger/40 p-2 text-small text-danger">{error}</div>}
            <label className="block space-y-1">
              <FieldLabel>{t("Name")}</FieldLabel>
              <input
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                className={inputClass}
                data-testid="initiative-name"
                autoFocus
              />
            </label>
            <label className="block space-y-1">
              <FieldLabel>{t("Description")}</FieldLabel>
              <textarea
                value={draft.description}
                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                rows={2}
                className={inputClass}
              />
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
                <select
                  value={draft.status}
                  onChange={(event) =>
                    setDraft({ ...draft, status: event.target.value as InitiativeStatus })
                  }
                  aria-label={t("Status")}
                  className={COMPACT_FIELD}
                  data-testid="initiative-status"
                >
                  {INITIATIVE_STATUSES.map((value) => (
                    <option key={value} value={value}>
                      {t(INITIATIVE_STATUS_META[value].label)}
                    </option>
                  ))}
                </select>
                <select
                  value={draft.priority}
                  onChange={(event) =>
                    setDraft({ ...draft, priority: Number(event.target.value) as Priority })
                  }
                  aria-label={t("Priority")}
                  className={COMPACT_FIELD}
                >
                  {[0, 1, 2, 3, 4].map((value) => (
                    <option key={value} value={value}>
                      {t(PRIORITY_META[value as Priority].label)}
                    </option>
                  ))}
                </select>
                <select
                  value={draft.ownerId}
                  onChange={(event) => setDraft({ ...draft, ownerId: event.target.value })}
                  aria-label={t("Owner")}
                  className={COMPACT_FIELD}
                >
                  <option value="">{t("No owner")}</option>
                  {members.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.displayName}
                    </option>
                  ))}
                </select>
                <input
                  type="date"
                  value={draft.targetDate}
                  onChange={(event) => setDraft({ ...draft, targetDate: event.target.value })}
                  aria-label={t("Target date")}
                  className={`${COMPACT_FIELD} tabular-nums`}
                />
            </div>
            <div className="space-y-1">
              <FieldLabel>{t("Projects")}</FieldLabel>
              <div className="max-h-40 space-y-0.5 overflow-y-auto rounded-lg border border-border p-1" data-testid="initiative-projects">
                {projects.length === 0 ? (
                  <p className="px-3 py-2 text-small text-faint">{t("No projects yet.")}</p>
                ) : (
                  projects.map((project) => (
                    <label key={project.id} className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-body hover:bg-elevated/50">
                      <input
                        type="checkbox"
                        data-testid="initiative-project"
                        checked={draft.projectIds.includes(project.id)}
                        onChange={() =>
                          setDraft({
                            ...draft,
                            projectIds: draft.projectIds.includes(project.id)
                              ? draft.projectIds.filter((id) => id !== project.id)
                              : [...draft.projectIds, project.id],
                          })
                        }
                      />
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: project.color }}
                      />
                      {project.name}
                    </label>
                  ))
                )}
              </div>
            </div>
            <div className="space-y-1">
              <FieldLabel>{t("Labels")}</FieldLabel>
              <div className="flex flex-wrap gap-1.5" data-testid="initiative-labels">
                {labels.length === 0 ? (
                  <span className="text-small text-faint">{t("No labels in this workspace.")}</span>
                ) : (
                  labels.map((label) => {
                    const on = draft.labelIds.includes(label.id);
                    return (
                      <button
                        key={label.id}
                        type="button"
                        aria-pressed={on}
                        onClick={() =>
                          setDraft({
                            ...draft,
                            labelIds: on
                              ? draft.labelIds.filter((id) => id !== label.id)
                              : [...draft.labelIds, label.id],
                          })
                        }
                        className={`rounded-lg border px-2 py-0.5 text-caption transition-colors ${
                          on ? "border-border-strong bg-elevated text-text" : "border-border text-muted"
                        }`}
                      >
                        {label.name}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
            <div className="space-y-1">
              <FieldLabel>{t("Resources")}</FieldLabel>
              <div className="space-y-1.5">
                {draft.resources.map((resource, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <input
                      value={resource.title}
                      onChange={(event) => {
                        const next = [...draft.resources];
                        next[index] = { ...resource, title: event.target.value };
                        setDraft({ ...draft, resources: next });
                      }}
                      placeholder={t("Title")}
                      aria-label={t("Resource title")}
                      className={`${inputClass} max-w-[200px]`}
                    />
                    <input
                      value={resource.url}
                      onChange={(event) => {
                        const next = [...draft.resources];
                        next[index] = { ...resource, url: event.target.value };
                        setDraft({ ...draft, resources: next });
                      }}
                      placeholder="https://"
                      aria-label={t("Resource link")}
                      className={inputClass}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          resources: draft.resources.filter((_, at) => at !== index),
                        })
                      }
                      aria-label={t("Remove resource")}
                      className="rounded p-1 text-faint hover:bg-elevated hover:text-danger"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setDraft({ ...draft, resources: [...draft.resources, { title: "", url: "" }] })
                  }
                  className="text-small text-muted hover:text-text"
                >
                  {t("Add resource")}
                </button>
              </div>
            </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
              {draft.id && (isAdmin || initiatives.find((row) => row.id === draft.id)?.createdBy === currentUserId) && (
                <button
                  type="button"
                  onClick={remove}
                  disabled={saving}
                  className="mr-auto flex items-center gap-1 rounded-md px-2 py-1.5 text-small text-faint transition-colors hover:bg-elevated hover:text-danger"
                  data-testid="initiative-delete"
                >
                  {t("Delete")}
                </button>
              )}
              <button type="button" onClick={() => setDraft(null)} className={quietButton} disabled={saving}>
                {t("Cancel")}
              </button>
              <button
                type="button"
                onClick={save}
                disabled={saving}
                className={primaryButton}
                data-testid="initiative-save"
              >
                {saving ? t("Saving…") : t("Save")}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
