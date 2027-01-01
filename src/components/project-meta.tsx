"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  Circle,
  CirclePause,
  ChevronRight,
  FileText,
  Link2,
  Upload,
  Plus,
  X,
} from "lucide-react";
import {
  addProjectDocAction,
  addProjectLinkAction,
  importProjectMarkdownAction,
  removeProjectResourceAction,
  setProjectCollaboratorAction,
} from "@/app/actions";
import { createPageAction } from "@/app/pages-actions";
import { PriorityIcon, PRIORITY_META, StatusIcon } from "@/components/icons";
import { AssigneeAvatar, AssigneeStack } from "@/components/issue-table";
import { DuePicker } from "@/components/ui/due-picker";
import { OptionSearch, matchesOption } from "@/components/ui/option-search";
import { Menu, MenuItem, MenuSub } from "@/components/menu";
import { useUI } from "@/components/ui-context";
import type { PageSummary } from "@/lib/pages";
import { saveProjectOverviewProperty } from "@/app/project-overview-actions";
import { PROJECT_PHASES, type ProjectProperties } from "@/lib/project-overview-details";
import { readImportedMarkdown } from "@/lib/import-markdown-stream";
import type { ProjectResource } from "@/lib/resources";
import type {
  Member,
  OverviewAccess,
  OverviewGrant,
  ProjectMember,
} from "@/lib/issues";
import { useLocale, useT } from "@/components/i18n-context";

type OverviewRole = "view" | "comment" | "edit";
const OVERVIEW_LEVELS = [
  { level: "view", label: "View" },
  { level: "comment", label: "Comment" },
  { level: "edit", label: "Edit" },
] as const satisfies readonly { level: OverviewRole; label: string }[];

const PRIORITY_OPTIONS = [
  ["urgent", 4], ["high", 3], ["medium", 2], ["low", 1], [null, 0],
] as const;

export function ProjectStatusGlyph({ status }: { status: ProjectProperties["status"] }) {
  if (status === "paused") return <CirclePause size={14} className="shrink-0 text-faint" aria-hidden />;
  if (status === null) return <Circle size={14} className="shrink-0 text-faint" aria-hidden />;
  return <StatusIcon size={14} status={status === "planned" ? "todo" : status === "active" ? "in_progress" : "done"} />;
}

// Which Overview sections the reader hid on this device. The project header
// overflow menu can restore any of them without changing shared data.
const META_HIDDEN_KEY = "tacos.projectMeta.hidden";

export const META_ROWS = [
  { key: "properties", label: "Properties" },
  { key: "resources", label: "Resources" },
  { key: "latest-update", label: "Latest update" },
] as const;

export type MetaRowKey = (typeof META_ROWS)[number]["key"];

export function useMetaRows() {
  const [hidden, setHidden] = useState<MetaRowKey[]>([]);

  // Restored after mount so the server markup and the first client render agree.
  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(META_HIDDEN_KEY) ?? "[]");
      if (Array.isArray(saved)) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is read after hydration
        setHidden(META_ROWS.filter((row) => saved.includes(row.key)).map((row) => row.key));
      }
    } catch {
      /* unreadable storage — show all sections */
    }
  }, []);

  function toggle(key: MetaRowKey) {
    const next = hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key];
    setHidden(next);
    try {
      window.localStorage.setItem(META_HIDDEN_KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable — the row still folds for this page view */
    }
  }

  return { hidden, toggle };
}

// The header's "…" menu ends with the Overview's secondary actions and row visibility.
export function MetaRowsItems({
  hidden,
  onToggle,
  onComments,
  onWriteUpdate,
  showSectionToggles = true,
  mcpAutoApprove,
  onToggleMcpAutoApprove,
  close,
}: {
  hidden: MetaRowKey[];
  onToggle: (key: MetaRowKey) => void;
  onComments?: () => void;
  /** design-final p03/02 draws the composer but no button for it; the header menu opens it. */
  onWriteUpdate?: () => void;
  showSectionToggles?: boolean;
  mcpAutoApprove?: boolean;
  onToggleMcpAutoApprove?: () => void;
  close: () => void;
}) {
  const t = useT();
  return (
    <>
      {onWriteUpdate && <MenuItem onSelect={() => { close(); onWriteUpdate(); }}>{t("Write a project update")}</MenuItem>}
      {onComments && <MenuItem onSelect={() => { close(); onComments(); }}>{t("Comments")}</MenuItem>}
      {onToggleMcpAutoApprove && (
        <>
          <div className="my-1 border-t border-border" />
          <MenuItem active={Boolean(mcpAutoApprove)} onSelect={() => { close(); onToggleMcpAutoApprove(); }}>
            {t("Agents create tasks without review")}
          </MenuItem>
        </>
      )}
      {showSectionToggles && (
        <>
          <div className="my-1 border-t border-border" />
          {META_ROWS.map(({ key, label }) => (
            <MenuItem key={key} active={!hidden.includes(key)} onSelect={() => onToggle(key)}>
              {t(label)}
            </MenuItem>
          ))}
        </>
      )}
    </>
  );
}

// Compact metadata scrolls with the Overview. Sharing tools stay out of view
// until explicitly opened from the header menu.
export function ProjectMeta({
  workspaceId,
  projectId,
  createdBy,
  members,
  workspaceMembers,
  documents,
  resources: initialResources,
  properties,
  access,
  grants,
  rows,
  part,
  progress,
  currentUserId,
}: {
  workspaceId: string;
  projectId: string;
  createdBy: string | null;
  members: ProjectMember[];
  workspaceMembers: Member[];
  documents: PageSummary[];
  resources: ProjectResource[];
  properties: ProjectProperties;
  access: OverviewAccess;
  grants: OverviewGrant[];
  rows: ReturnType<typeof useMetaRows>;
  /** design-final p03/01: the properties grid under the title, or the Resources block after the latest update. */
  part: "properties" | "resources";
  /** Done tasks of all tasks in the project, for "5 of 12". */
  progress: { done: number; total: number };
  currentUserId: string;
}) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const { openPage, confirm } = useUI();
  // Resources are read with the page, then kept locally so adding one lands in the row
  // without waiting for a full refresh.
  const [resources, setResources] = useState(initialResources);
  const fileInput = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const [linkTitle, setLinkTitle] = useState("");
  const [resourceBusy, setResourceBusy] = useState(false);
  const [resourceError, setResourceError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [personQuery, setPersonQuery] = useState("");
  const [chosenPersonId, choosePerson] = useState<string | null>(null);
  const [savingProperty, setSavingProperty] = useState<keyof ProjectProperties | null>(null);
  const [propertyError, setPropertyError] = useState<string | null>(null);

  async function changeProperty(key: keyof ProjectProperties, value: string | null) {
    if (!access.canEdit || savingProperty) return false;
    setSavingProperty(key);
    setPropertyError(null);
    try {
      const result = await saveProjectOverviewProperty(workspaceId, projectId, key, value);
      if (!result.ok) { setPropertyError(result.error); return false; }
      router.refresh();
      return true;
    } catch { setPropertyError("Could not save. Retry."); return false; }
    finally { setSavingProperty(null); }
  }

  const showProperties = !rows.hidden.includes("properties");
  const showResources = !rows.hidden.includes("resources");

  const attachableDocs = useMemo(
    () => documents.filter((page) => !resources.some((resource) => resource.pageId === page.id)),
    [documents, resources]
  );

  async function attachDocument(pageId: string) {
    setResourceError(null);
    const result = await addProjectDocAction(workspaceId, projectId, pageId);
    if (!result.ok) {
      setResourceError(result.error);
      return;
    }
    setResources((prev) => [...prev, result.data]);
  }

  async function createDocument() {
    setResourceError(null);
    const page = await createPageAction(workspaceId, { projectId });
    if (!page.ok) {
      setResourceError(page.error);
      return;
    }
    const attached = await addProjectDocAction(workspaceId, projectId, page.data.id);
    if (!attached.ok) {
      setResourceError(attached.error);
      return;
    }
    openPage(page.data.id);
    router.refresh();
  }

  async function addLink(event: FormEvent) {
    event.preventDefault();
    if (!linkUrl.trim() || resourceBusy) return;
    setResourceBusy(true);
    setResourceError(null);
    const result = await addProjectLinkAction(workspaceId, projectId, {
      url: linkUrl,
      title: linkTitle,
    });
    setResourceBusy(false);
    if (!result.ok) {
      setResourceError(result.error);
      return;
    }
    setResources((prev) => [...prev, result.data]);
    setLinkUrl("");
    setLinkTitle("");
    setLinkOpen(false);
  }

  async function importResources(picked: File[]) {
    if (!access.canEdit || importing || picked.length === 0) return;
    setResourceError(null);
    setImporting(true);
    try {
      let lastPageId: string | null = null;
      for (const file of picked) {
        if (/\.(md|markdown|mdx|txt)$/i.test(file.name)) {
          const parsed = await readImportedMarkdown(file.stream(), file.name.replace(/\.(md|markdown|mdx|txt)$/i, ""));
          const result = await importProjectMarkdownAction(workspaceId, projectId, parsed);
          if (!result.ok) { setResourceError(result.error); continue; }
          if (result.data.resource) setResources((current) => [...current, result.data.resource!]);
          else setResourceError("Imported to Documents, but could not add it to Resources.");
          lastPageId = result.data.page.id;
          continue;
        }
        const form = new FormData();
        form.append("workspaceId", workspaceId);
        form.append("projectId", projectId);
        form.append("file", file);
        const response = await fetch("/api/files/artifacts/upload", { method: "POST", body: form });
        const data = (await response.json()) as {
          ok?: boolean;
          error?: string;
          artifact?: { id: string; name: string; mime: string; sizeBytes: number; createdBy: string | null; createdAt: string; downloadUrl: string };
        };
        if (!response.ok || !data.ok || !data.artifact) {
          setResourceError(data.error ?? "Could not import. Retry.");
          continue;
        }
        const art = data.artifact;
        setResources((current) =>
          current.some((item) => item.id === `artifact:${art.id}`)
            ? current
            : [
                ...current,
                {
                  id: `artifact:${art.id}`,
                  kind: "artifact",
                  title: art.name,
                  url: art.downloadUrl,
                  pageId: null,
                  icon: null,
                  createdBy: art.createdBy ?? "",
                  createdAt: art.createdAt,
                  sizeBytes: art.sizeBytes,
                  mime: art.mime,
                  artifactId: art.id,
                },
              ]
        );
      }
      if (picked.length === 1 && lastPageId) openPage(lastPageId);
      router.refresh();
    } catch (error) { setResourceError(error instanceof Error ? error.message : "Could not import. Retry."); }
    finally { setImporting(false); }
  }

  async function removeResource(id: string) {
    setResourceError(null);
    const result = await removeProjectResourceAction(workspaceId, projectId, id);
    if (!result.ok) {
      setResourceError(result.error);
      return;
    }
    setResources((prev) => prev.filter((resource) => resource.id !== id));
  }

  const lead = members.find((member) => member.role === "lead") ?? null;
  const grantRoleByUser = new Map(grants.map((grant) => [grant.userId, grant.role]));
  // One chip per person: project members, plus people who only hold overview access.
  const roster = [
    ...members.filter((member) => member.role !== "lead"),
    ...grants
      .filter((grant) => !members.some((m) => m.id === grant.userId))
      .map((grant) => ({
        id: grant.userId,
        displayName: grant.displayName,
        avatar: grant.avatar,
      })),
  ];
  const candidates = workspaceMembers.filter(
    (member) =>
      member.id !== createdBy && !roster.some((entry) => entry.id === member.id)
  );

  const assigned = lead ? [lead, ...roster] : roster;
  const priority = PRIORITY_OPTIONS.find(([value]) => value === properties.priority)?.[1] ?? 0;
  const adminIds = new Set(workspaceMembers.filter((person) => person.role === "admin").map((person) => person.id));
  const roleLabel = (id: string) => {
    if (id === createdBy || adminIds.has(id)) return t("Edit");
    const role = grantRoleByUser.get(id);
    return role ? t(OVERVIEW_LEVELS.find((level) => level.level === role)!.label) : t("Comment");
  };

  const [changingMember, setChangingMember] = useState<string | null>(null);
  const memberWrite = useRef(false);

  async function changeCollaborator(userId: string, role: OverviewRole | null) {
    if (!access.manage || memberWrite.current) return;
    if (role === null && !await confirm(t("Remove project member?"), {
      body: t("They will lose their access to the project overview."),
      action: t("Remove"), tone: "danger",
    })) return;
    if (memberWrite.current) return;
    memberWrite.current = true;
    setChangingMember(userId);
    setError(null);
    try {
      const result = await setProjectCollaboratorAction(workspaceId, projectId, userId, role);
      if (!result.ok) { setError(result.error); return; }
      if (role === null) choosePerson(null);
      router.refresh();
    } catch {
      setError("Could not save. Retry.");
    } finally { memberWrite.current = false; setChangingMember(null); }
  }

  function personMenu(person: { id: string; displayName: string; avatar: string | null }, existing: boolean) {
    if (adminIds.has(person.id)) {
      return (
        <div key={person.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-small text-text">
          <AssigneeAvatar displayName={person.displayName} avatar={person.avatar} size={16} />
          <span className="min-w-0 flex-1 truncate">{person.displayName}</span>
          <span className="shrink-0 text-caption text-faint">{t("Admin")}</span>
        </div>
      );
    }
    return (
      <MenuSub key={person.id} open={chosenPersonId === person.id}
        onOpenChange={(open) => {
          choosePerson((current) => open ? person.id : current === person.id ? null : current);
        }}
        ariaLabel={existing ? person.displayName : t("Add {name} as Edit", { name: person.displayName })}
        onClick={existing ? undefined : () => void changeCollaborator(person.id, "edit")}
        trigger={<>
          <AssigneeAvatar displayName={person.displayName} avatar={person.avatar} size={16} />
          <span className="min-w-0 flex-1 truncate">{person.displayName}</span>
          <span className="shrink-0 text-caption text-faint">{existing ? roleLabel(person.id) : t("Edit")}</span>
          <ChevronRight size={13} className="shrink-0 text-faint" aria-hidden />
        </>}>
        <div data-testid="project-member-permissions" className="min-w-0">
          {OVERVIEW_LEVELS.map(({ level, label }) => (
            <MenuItem key={level} active={existing && roleLabel(person.id) === t(label)}
              disabled={Boolean(changingMember)} onSelect={() => void changeCollaborator(person.id, level)}>
              {t(label)}
            </MenuItem>
          ))}
          {existing && <>
            <div className="my-1 border-t border-border" />
            <MenuItem danger disabled={Boolean(changingMember)} onSelect={() => void changeCollaborator(person.id, null)}>{t("Remove")}</MenuItem>
          </>}
          {changingMember === person.id && <p role="status" className="px-2 py-1 text-caption text-faint">{t("Saving…")}</p>}
        </div>
      </MenuSub>
    );
  }

  // Overview Resources focuses on pinned key docs & external links; uploaded files/artifacts
  // live in the dedicated Documents tab so the overview stays uncluttered.
  const linkResources = resources.filter((resource) => resource.kind === "link");
  const docResources = resources.filter((resource) => resource.kind === "doc");
  const pinnedResources = [...docResources, ...linkResources];

  // A document's name and icon belong to the page, not to the attachment: deriving them
  // keeps the row in step with a rename made in the pane.
  function documentOf(resource: ProjectResource) {
    return resource.kind === "doc" && resource.pageId
      ? documents.find((document) => document.id === resource.pageId)
      : undefined;
  }

  const cell = "flex min-h-[30px] min-w-0 items-center gap-1.5 whitespace-nowrap text-body text-text";
  // Annotation p03-1 (2026-12-05): one row of values; a label is read out and shown on hover.
  const setNamed = (name: string) => <span className="inline-flex items-center gap-1 text-small text-faint"><Plus size={13} aria-hidden />{name}</span>;
  const plain = "-mx-1.5 inline-flex h-[28px] min-w-0 items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 text-body text-text transition-colors hover:bg-elevated";
  const key = "sr-only";
  const targetText = properties.targetDate
    ? new Date(`${properties.targetDate}T00:00:00`).toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric", year: "numeric" })
    : null;
  const resourceMeta = (resource: ProjectResource) => {
    if (resource.kind === "artifact") {
      const sz = typeof resource.sizeBytes === "number"
        ? (resource.sizeBytes < 1024 ? `${resource.sizeBytes} B` : resource.sizeBytes < 1024 * 1024 ? `${(resource.sizeBytes / 1024).toFixed(1)} KB` : `${(resource.sizeBytes / 1024 / 1024).toFixed(2)} MB`)
        : "";
      const parts = [resource.agentLabel, sz].filter(Boolean);
      return parts.join(" · ");
    }
    if (resource.kind === "link" && resource.url) {
      try { return new URL(resource.url).hostname.replace(/^www\./, ""); } catch { return ""; }
    }
    const who = resource.createdBy === currentUserId ? t("You") : workspaceMembers.find((person) => person.id === resource.createdBy)?.displayName ?? "";
    const when = new Date(resource.createdAt).toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric" });
    return who ? `${who} · ${when}` : when;
  };

  if (part === "properties") {
    if (!showProperties) return null;
    return (
      // design-final p03/01 drew six properties in two labelled columns; annotation p03-1
      // (2026-12-05) asked for a shorter top, so they sit in one row that wraps when narrow.
      <div data-testid="project-properties" className="mt-3 flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1">
        <span className={key}>{t("Status")}</span>
        <span className={cell}>
          {access.canEdit ? (
            <Menu ariaLabel={t("Project status")} width={180} triggerClassName={plain}
              trigger={properties.status ? <><ProjectStatusGlyph status={properties.status} />{t(PROJECT_PHASES[properties.status])}</> : setNamed(t("Status"))}>
              {(close) => <>
                {(Object.entries(PROJECT_PHASES) as [Exclude<ProjectProperties["status"], null>, string][]).map(([value, label]) => (
                  <MenuItem key={value} active={properties.status === value} disabled={Boolean(savingProperty)}
                    onSelect={() => { close(); void changeProperty("status", value); }}>
                    <ProjectStatusGlyph status={value} />{t(label)}
                  </MenuItem>
                ))}
                <MenuItem active={!properties.status} disabled={Boolean(savingProperty)}
                  onSelect={() => { close(); void changeProperty("status", null); }}>
                  <ProjectStatusGlyph status={null} />{t("No status")}
                </MenuItem>
              </>}
            </Menu>
          ) : properties.status ? <><ProjectStatusGlyph status={properties.status} />{t(PROJECT_PHASES[properties.status])}</> : <span className="text-faint">—</span>}
        </span>
        <span className={key}>{t("Lead")}</span>
        <span className={cell} data-testid="project-lead" title={t("Lead")}>
          {lead ? <><AssigneeAvatar displayName={lead.displayName} avatar={lead.avatar} size={20} />{lead.displayName}</> : <span className="text-faint">—</span>}
        </span>
        <span className={key}>{t("Target")}</span>
        <span className={cell}>
          {access.canEdit ? (
            <DuePicker label={t("Target date")} showReminder={false} value={properties.targetDate} reminder={null}
              onSave={(date) => changeProperty("targetDate", date)} triggerClassName={plain}
              triggerContent={targetText ? <span className="tabular-nums" title={t("Target")}>{targetText}</span> : setNamed(t("Target"))} />
          ) : targetText ? <time dateTime={properties.targetDate ?? undefined}>{targetText}</time> : <span className="text-faint">—</span>}
        </span>
        <span className={key}>{t("Priority")}</span>
        <span className={cell}>
          {access.canEdit ? (
            <Menu ariaLabel={t("Project priority")} width={180} triggerClassName={plain}
              trigger={properties.priority ? <><PriorityIcon priority={priority} size={13} />{t(PRIORITY_META[priority].label)}</> : setNamed(t("Priority"))}>
              {(close) => PRIORITY_OPTIONS.map(([value, level]) => <MenuItem key={level} active={priority === level} disabled={Boolean(savingProperty)}
                onSelect={() => { close(); void changeProperty("priority", value); }}>
                <PriorityIcon priority={level} size={13} />{t(PRIORITY_META[level].label)}
              </MenuItem>)}
            </Menu>
          ) : properties.priority ? <><PriorityIcon priority={priority} size={13} />{t(PRIORITY_META[priority].label)}</> : <span className="text-faint">—</span>}
        </span>
        <span className={key}>{t("Members")}</span>
        <span className={cell}>
          <Menu ariaLabel={t("Project members")} width={285} openOnHover className="min-w-0 max-w-full"
            onOpenChange={(open) => {
              if (!open) { choosePerson(null); setPersonQuery(""); setError(null); }
            }}
            triggerClassName={plain}
            trigger={assigned.length ? <>
              <AssigneeStack assignees={assigned} size={20} max={4} />
              <span className="text-faint tabular-nums">{assigned.length}</span>
            </> : setNamed(t("Members"))}>
            {() => <div data-testid="project-overview-access">
              <OptionSearch value={personQuery} onChange={setPersonQuery} selected={assigned.length} />
              {lead && matchesOption(personQuery, lead.displayName, lead.username) &&
                <div className="flex min-w-0 items-center gap-2 px-2 py-1.5 text-body text-muted">
                  <AssigneeAvatar displayName={lead.displayName} avatar={lead.avatar} size={16} />
                  <span className="min-w-0 flex-1 truncate">{lead.displayName}</span>
                  <span className="shrink-0 text-caption text-faint">{t("Project lead")} · {roleLabel(lead.id)}</span>
                </div>}
              {roster.filter((person) => matchesOption(personQuery, person.displayName)).map((person) =>
                access.manage ? personMenu(person, true) : (
                  <div key={person.id} className="flex min-w-0 items-center gap-2 px-2 py-1.5 text-body">
                    <AssigneeAvatar displayName={person.displayName} avatar={person.avatar} size={16} />
                    <span className="min-w-0 flex-1 truncate">{person.displayName}</span>
                    <span className="shrink-0 text-caption text-faint">{roleLabel(person.id)}</span>
                  </div>
                )
              )}
              {access.manage && candidates.some((person) => matchesOption(personQuery, person.displayName, person.username)) && <>
                <div className="my-1 border-t border-border" />
                <p className="px-2 pt-1 text-caption text-faint">{t("Add project member")}</p>
                {candidates.filter((person) => matchesOption(personQuery, person.displayName, person.username)).map((person) => personMenu(person, false))}
              </>}
              {error && <p role="alert" className="px-2 py-1 text-caption text-danger">{t(error)}</p>}
            </div>}
          </Menu>
        </span>
        {progress.total > 0 && (
          <>
            <span className={key}>{t("Progress")}</span>
            <span className={cell} data-testid="project-progress" title={t("Progress")}>
              <span className="relative inline-block h-1 w-24 rounded-sm bg-elevated">
                <i className="absolute inset-y-0 left-0 rounded-sm bg-[#4cb782]" style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} />
              </span>
              <span className="text-faint tabular-nums">{t("{done} of {total}", { done: String(progress.done), total: String(progress.total) })}</span>
            </span>
          </>
        )}
        {propertyError && <span role="alert" className="basis-full text-small text-danger">{t(propertyError)}</span>}
      </div>
    );
  }

  if (!showResources) return null;
  if (!access.canEdit && pinnedResources.length === 0) return null;
  const rowClass = "group -mx-2 flex h-9 min-w-0 items-center gap-2.5 rounded-lg px-2 text-body text-text transition-colors hover:bg-active";
  const remove = (resource: ProjectResource, title: string) => access.canEdit && (
    <button type="button" aria-label={t("Remove {name}", { name: title })} title={t("Remove")}
      onClick={() => void removeResource(resource.id)}
      className="shrink-0 rounded-md p-1 text-faint opacity-0 transition-opacity hover:bg-elevated hover:text-danger group-hover:opacity-100 focus-visible:opacity-100">
      <X size={12} />
    </button>
  );
  return (
    // Overview Resources: pinned key docs & external links (uploaded files live in Documents tab).
    <section data-testid="project-resources" className="min-w-0">
      {access.canEdit && <input hidden type="file" multiple ref={fileInput} data-testid="project-resource-import"
        accept=".md,.markdown,.mdx,.txt,.pdf,.doc,.docx,.xls,.xlsx,.csv,.tsv,.ppt,.pptx,.png,.jpg,.jpeg,.webp,.gif,.json,.yaml,.yml,.zip" onChange={(event) => {
          const picked = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (picked.length > 0) void importResources(picked);
        }} />}
      <h2 className="mb-2 text-small font-semibold text-muted">{t("Key resources")}</h2>
      <div className="flex flex-col gap-0.5">
        {pinnedResources.map((resource) => {
          const page = documentOf(resource);
          const title = page?.title ?? resource.title;
          const icon = resource.kind === "link" ? <Link2 size={16} className="shrink-0 text-muted" aria-hidden />
            : page?.icon ? <span className="w-4 shrink-0 text-center text-body leading-none">{page.icon}</span>
            : <FileText size={16} className="shrink-0 text-muted" aria-hidden />;
          const label = <><span className="min-w-0 truncate">{title}</span><span className="ml-auto shrink-0 text-meta tabular-nums text-faint">{resourceMeta(resource)}</span></>;
          return (
            <div key={resource.id} data-testid="project-resource" className={rowClass}>
              {icon}
              {resource.kind === "link" ? (
                <a href={resource.url ?? "#"} target="_blank" rel="noreferrer" className="flex min-w-0 flex-1 items-center gap-2.5">{label}</a>
              ) : page ? (
                <Link href={`/${workspaceId}/docs/${page.id}`} className="flex min-w-0 flex-1 items-center gap-2.5"
                  onClick={(event) => {
                    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                    event.preventDefault();
                    openPage(page.id);
                  }}>{label}</Link>
              ) : <span className="flex min-w-0 flex-1 items-center gap-2.5">{label}</span>}
              {remove(resource, title)}
            </div>
          );
        })}
        {access.canEdit && (
          <Menu
            width={260}
            align="left"
            ariaLabel={t("Add resource")}
            triggerClassName={`${rowClass.replace(" text-text ", " text-faint ")} w-[calc(100%+16px)] hover:text-text`}
            trigger={<><Plus size={16} aria-hidden />{t("Add resource")}</>}
          >
            {(close) => (
              <>
                <MenuItem onSelect={() => { close(); setResourceError(null); setLinkOpen(true); }}>
                  <Link2 size={13} className="text-muted" />{t("Link")}
                </MenuItem>
                <MenuItem onSelect={() => { close(); void createDocument(); }}>
                  <FileText size={13} className="text-muted" />{t("Document")}
                </MenuItem>
                <MenuItem disabled={importing} onSelect={() => { close(); fileInput.current?.click(); }}>
                  <Upload size={13} className="text-muted" />{t("Import")}
                </MenuItem>
                {attachableDocs.length > 0 && (
                  <>
                    <div className="my-1 border-t border-border" />
                    <div className="px-2 py-1 text-caption font-medium text-faint">{t("Project documents")}</div>
                    {attachableDocs.map((page) => (
                      <MenuItem key={page.id} onSelect={() => { close(); void attachDocument(page.id); }}>
                        {page.icon ? <span className="text-body leading-none">{page.icon}</span> : <FileText size={13} className="text-muted" />}
                        <span className="min-w-0 flex-1 truncate">{page.title || t("Untitled")}</span>
                      </MenuItem>
                    ))}
                  </>
                )}
              </>
            )}
          </Menu>
        )}
        {!access.canEdit && resources.length === 0 && <span className="text-small text-muted">{t("No resources yet")}</span>}
      </div>
      {resourceError && <span className="text-small text-danger">{t(resourceError)}</span>}
      {linkOpen && access.canEdit && (
        <form onSubmit={addLink} className="mt-1 flex w-full max-w-md flex-col gap-2 rounded-lg border border-border bg-overlay p-2.5 shadow-sm">
          <input autoFocus value={linkUrl} onChange={(event) => setLinkUrl(event.target.value)} placeholder={t("Paste a link")}
            className="h-[34px] w-full rounded-lg border border-border-strong bg-bg px-2.5 text-body text-text placeholder:text-faint focus:border-border-strong focus:outline-none" />
          <input value={linkTitle} onChange={(event) => setLinkTitle(event.target.value)} placeholder={t("Title (optional)")}
            className="h-[34px] w-full rounded-lg border border-border-strong bg-bg px-2.5 text-body text-text placeholder:text-faint focus:border-border-strong focus:outline-none" />
          <div className="flex items-center justify-end gap-2">
            <button type="button" onClick={() => { setLinkOpen(false); setLinkUrl(""); setLinkTitle(""); setResourceError(null); }}
              className="rounded-md px-2 py-1 text-small text-muted transition-colors hover:bg-elevated hover:text-text">{t("Cancel")}</button>
            <button type="submit" disabled={!linkUrl.trim() || resourceBusy}
              className="inline-flex h-[30px] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border-strong bg-bg px-3 text-small font-medium text-text hover:bg-active disabled:opacity-40">
              {resourceBusy ? t("Adding…") : t("Add link")}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
