"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  CalendarDays,
  Circle,
  CirclePause,
  ChevronRight,
  FileText,
  Link2,
  MoreHorizontal,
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
import { PROPERTY_DATE_TRIGGER, PROPERTY_TRIGGER } from "@/components/ui/property-control";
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
import { useT } from "@/components/i18n-context";

type OverviewRole = "view" | "comment" | "edit";
const OVERVIEW_LEVELS = [
  { level: "view", label: "View" },
  { level: "comment", label: "Comment" },
  { level: "edit", label: "Edit" },
] as const satisfies readonly { level: OverviewRole; label: string }[];

const PRIORITY_OPTIONS = [
  ["urgent", 4], ["high", 3], ["medium", 2], ["low", 1], [null, 0],
] as const;

function ProjectStatusGlyph({ status }: { status: ProjectProperties["status"] }) {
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

// Only the header menu changes visibility. Row captions remain stable.
function MetaLabel({ label }: { label: string }) {
  return <span className="text-small leading-7 text-muted">{label}</span>;
}

// The header overflow keeps secondary actions and row visibility in one place.
export function MetaRowsMenu({
  hidden,
  onToggle,
  onComments,
}: {
  hidden: MetaRowKey[];
  onToggle: (key: MetaRowKey) => void;
  onComments?: () => void;
}) {
  const t = useT();
  return (
    <Menu
      width={190}
      align="right"
      ariaLabel={t("Show project details")}
      triggerClassName="flex h-6 w-6 items-center justify-center rounded-md text-faint transition-colors hover:bg-elevated hover:text-text"
      trigger={
        <MoreHorizontal size={14} aria-hidden="true" />
      }
    >
      {(close) => (
        <>
          {onComments && <MenuItem onSelect={() => { close(); onComments(); }}>{t("Comments")}</MenuItem>}
          <div className="my-1 border-t border-border" />
          {META_ROWS.map(({ key, label }) => (
            <MenuItem key={key} active={!hidden.includes(key)} onSelect={() => onToggle(key)}>
              {t(label)}
            </MenuItem>
          ))}
        </>
      )}
    </Menu>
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
}) {
  const t = useT();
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

  async function importResource(file: File) {
    if (!access.canEdit || importing) return;
    setResourceError(null);
    setImporting(true);
    try {
      if (!/\.(md|markdown|mdx|txt)$/i.test(file.name)) {
        setResourceError("Choose a Markdown or plain text file.");
        return;
      }
      const parsed = await readImportedMarkdown(file.stream(), file.name.replace(/\.(md|markdown|mdx|txt)$/i, ""));
      const result = await importProjectMarkdownAction(workspaceId, projectId, parsed);
      if (!result.ok) { setResourceError(result.error); return; }
      if (result.data.resource) setResources((current) => [...current, result.data.resource!]);
      else setResourceError("Imported to Documents, but could not add it to Resources.");
      openPage(result.data.page.id);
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
    return role ? t(OVERVIEW_LEVELS.find((level) => level.level === role)!.label) : t("No Overview access");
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

  const linkResources = resources.filter((resource) => resource.kind === "link");
  const docResources = resources.filter((resource) => resource.kind === "doc");

  // A document's name and icon belong to the page, not to the attachment: deriving them
  // keeps the row in step with a rename made in the pane.
  function documentOf(resource: ProjectResource) {
    return resource.kind === "doc" && resource.pageId
      ? documents.find((document) => document.id === resource.pageId)
      : undefined;
  }

  const hasResourceRow = showResources;
  const showPropertyRow = showProperties;
  if (!showPropertyRow && !hasResourceRow) return null;

  return (
    <div data-testid="project-overview-metadata" className={`mb-3 flex min-w-0 flex-col gap-1.5 text-body ${access.canEdit ? "px-2" : ""}`}>
      {showPropertyRow && (
        <section data-testid="project-properties" className="flex min-w-0 items-start gap-2">
          <div className="w-24 shrink-0"><MetaLabel label={t("Properties")} /></div>
          <div className="flex min-w-0 flex-wrap items-center gap-0.5 text-small text-text">
            {(access.canEdit || properties.status) && (access.canEdit ? (
              <Menu ariaLabel={t("Project status")} width={180}
                triggerClassName={`${PROPERTY_TRIGGER} whitespace-nowrap`}
                trigger={<><ProjectStatusGlyph status={properties.status} />{properties.status ? t(PROJECT_PHASES[properties.status]) : t("Status")}</>}>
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
            ) : properties.status && (
              <span className={PROPERTY_TRIGGER}>
                <ProjectStatusGlyph status={properties.status} />{t(PROJECT_PHASES[properties.status])}
              </span>
            ))}
            {(access.canEdit || properties.priority) && (access.canEdit ? <Menu ariaLabel={t("Project priority")} width={180}
              triggerClassName={PROPERTY_TRIGGER}
              trigger={<><PriorityIcon priority={priority} size={13} />{t(PRIORITY_META[priority].label)}</>}>
              {(close) => PRIORITY_OPTIONS.map(([value, level]) => <MenuItem key={level} active={priority === level} disabled={Boolean(savingProperty)}
                onSelect={() => { close(); void changeProperty("priority", value); }}>
                <PriorityIcon priority={level} size={13} />{t(PRIORITY_META[level].label)}
              </MenuItem>)}
            </Menu> : <span className={PROPERTY_TRIGGER}><PriorityIcon priority={priority} size={13} />{t(PRIORITY_META[priority].label)}</span>)}
            <Menu ariaLabel={t("Project members")} width={285} openOnHover className="min-w-0 max-w-full"
              onOpenChange={(open) => {
                if (!open) { choosePerson(null); setPersonQuery(""); setError(null); }
              }}
              triggerClassName={`${PROPERTY_TRIGGER} min-w-0 max-w-full flex-wrap`}
              trigger={assigned.length ? <>
                <AssigneeStack assignees={assigned} size={16} max={3} />
                <span className="min-w-0 max-w-44 truncate text-left">{assigned.slice(0, 2).map((person) => person.displayName).join(", ")}</span>
              </> : t("Members") + "…"}>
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
            {(access.canEdit || properties.targetDate) && (access.canEdit ? <DuePicker label={t("Target date")}
              showReminder={false} value={properties.targetDate} reminder={null}
              onSave={(date) => changeProperty("targetDate", date)} triggerClassName={PROPERTY_DATE_TRIGGER}
            /> : <span className={PROPERTY_DATE_TRIGGER}><CalendarDays size={13} aria-hidden />
              <time dateTime={properties.targetDate ?? undefined}>{properties.targetDate}</time>
            </span>)}
            {propertyError && <span role="alert" className="text-caption text-danger">{t(propertyError)}</span>}
          </div>
        </section>
      )}
      {hasResourceRow && (
        <section data-testid="project-resources" className="min-w-0">
          {access.canEdit && <input hidden type="file" ref={fileInput} data-testid="project-resource-import"
            accept=".md,.markdown,.mdx,.txt,text/markdown,text/plain" onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void importResource(file);
            }} />}
          <div className="flex min-w-0 items-center gap-2">
            <div className="w-24 shrink-0"><MetaLabel label={t("Resources")} /></div>
            {resources.length > 0 && (
              <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
                {linkResources.map((resource) => {
                  const title = resource.title;
                  return (
                    <span
                      key={resource.id}
                      className="group flex max-w-52 shrink-0 items-center gap-1 rounded-md px-1 py-0.5 text-small text-text transition-colors hover:bg-elevated/60"
                    >
                      <a
                        href={resource.url ?? "#"}
                        target="_blank"
                        rel="noreferrer"
                        className="flex min-w-0 flex-1 items-center gap-2"
                      >
                        <Link2 size={13} className="shrink-0 text-muted" />
                        <span className="min-w-0 flex-1 truncate">{title}</span>
                      </a>
                      {access.canEdit && (
                        <button
                          type="button"
                          aria-label={t("Remove {name}", { name: title })}
                          title={t("Remove")}
                          onClick={() => void removeResource(resource.id)}
                          className="shrink-0 rounded-lg p-0.5 text-faint opacity-0 transition-opacity hover:bg-elevated hover:text-danger group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <X size={11} />
                        </button>
                      )}
                    </span>
                  );
                })}
                {docResources.map((resource) => {
                  const page = documentOf(resource);
                  const title = page?.title ?? resource.title;
                  const icon = page?.icon ? (
                    <span className="text-small leading-none">{page.icon}</span>
                  ) : (
                    <FileText size={13} className="shrink-0 text-muted" />
                  );
                  return (
                    <span
                      key={resource.id}
                      className="group flex max-w-52 shrink-0 items-center gap-1 rounded-md px-1 py-0.5 text-small text-text transition-colors hover:bg-elevated/60"
                    >
                      {page ? (
                        <Link
                          href={`/${workspaceId}/docs/${page.id}`}
                          onClick={(event) => {
                            if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                            event.preventDefault();
                            openPage(page.id);
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2"
                        >
                          {icon}
                          <span className="min-w-0 flex-1 truncate">{title}</span>
                        </Link>
                      ) : (
                        <span className="flex min-w-0 flex-1 items-center gap-2">
                          {icon}
                          <span className="min-w-0 flex-1 truncate">{title}</span>
                        </span>
                      )}
                      {access.canEdit && (
                        <button
                          type="button"
                          aria-label={t("Remove {name}", { name: title })}
                          title={t("Remove")}
                          onClick={() => void removeResource(resource.id)}
                          className="shrink-0 rounded-lg p-0.5 text-faint opacity-0 transition-opacity hover:bg-elevated hover:text-danger group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <X size={11} />
                        </button>
                      )}
                    </span>
                  );
                })}
              </div>
            )}
            {access.canEdit && (
              <Menu
                width={260}
                align="left"
                ariaLabel={t("Add resource")}
                triggerClassName="flex size-6 shrink-0 items-center justify-center rounded-md text-faint transition-colors hover:bg-elevated/60 hover:text-text"
                trigger={
                  <>
                    <Plus size={13} aria-hidden="true" />
                  </>
                }
              >
                {(close) => (
                  <>
                    <MenuItem
                      onSelect={() => {
                        close();
                        setResourceError(null);
                        setLinkOpen(true);
                      }}
                    >
                      <Link2 size={13} className="text-muted" />
                      {t("Link")}
                    </MenuItem>
                    <MenuItem
                      onSelect={() => {
                        close();
                        void createDocument();
                      }}
                    >
                      <FileText size={13} className="text-muted" />
                      {t("Document")}
                    </MenuItem>
                    <MenuItem disabled={importing} onSelect={() => { close(); fileInput.current?.click(); }}>
                      <Upload size={13} className="text-muted" />{t("Import")}
                    </MenuItem>
                    {attachableDocs.length > 0 && (
                      <>
                        <div className="my-1 border-t border-border" />
                        <div className="px-2 py-1 text-caption font-medium text-faint">
                          {t("Project documents")}
                        </div>
                        {attachableDocs.map((page) => (
                          <MenuItem
                            key={page.id}
                            onSelect={() => {
                              close();
                              void attachDocument(page.id);
                            }}
                          >
                            {page.icon ? (
                              <span className="text-body leading-none">{page.icon}</span>
                            ) : (
                              <FileText size={13} className="text-muted" />
                            )}
                            <span className="min-w-0 flex-1 truncate">
                              {page.title || t("Untitled")}
                            </span>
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
          {resourceError && (
            <span className="text-small text-danger">{t(resourceError)}</span>
          )}
          {linkOpen && access.canEdit && (
            <form
              onSubmit={addLink}
              className="mt-1 flex w-full max-w-md flex-col gap-2 rounded-lg border border-border bg-overlay p-2.5 shadow-sm"
            >
              <input
                autoFocus
                value={linkUrl}
                onChange={(event) => setLinkUrl(event.target.value)}
                placeholder={t("Paste a link")}
                className="h-[34px] rounded-lg px-2.5 w-full border border-border-strong bg-bg text-body text-text placeholder:text-faint focus:border-border-strong focus:outline-none"
              />
              <input
                value={linkTitle}
                onChange={(event) => setLinkTitle(event.target.value)}
                placeholder={t("Title (optional)")}
                className="h-[34px] rounded-lg px-2.5 w-full border border-border-strong bg-bg text-body text-text placeholder:text-faint focus:border-border-strong focus:outline-none"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setLinkOpen(false);
                    setLinkUrl("");
                    setLinkTitle("");
                    setResourceError(null);
                  }}
                  className="rounded-md px-2 py-1 text-small text-muted transition-colors hover:bg-elevated hover:text-text"
                >
                  {t("Cancel")}
                </button>
                <button
                  type="submit"
                  disabled={!linkUrl.trim() || resourceBusy}
                  className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small bg-accent font-medium text-white disabled:opacity-40 hover:bg-accent-hover"
                >
                  {resourceBusy ? t("Adding…") : t("Add link")}
                </button>
              </div>
            </form>
          )}
        </section>
      )}
      {error && <span className="text-small text-danger">{t(error)}</span>}
    </div>
  );
}
