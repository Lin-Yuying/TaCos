"use client";

import { useScrollMemory } from "@/lib/ui/scroll-memory";
import { useDetailSource } from "@/components/detail-navigation";
import { EntityRow } from "@/components/ui/entity-row";
import { readImportedMarkdown } from "@/lib/import-markdown-stream";
import { importMarkdownAction } from "@/app/pages-actions";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownUp,
  BotOff,
  Download,
  ExternalLink,
  File,
  FileSpreadsheet,
  FileText,
  Filter,
  FolderOpen,
  Image as ImageIcon,
  Lock,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { createPortal } from "react-dom";
import { AssigneeAvatar } from "@/components/issue-table";
import { AgentFace } from "@/components/team-view";
import { ICON_BTN, PRIMARY_BTN } from "@/components/ui/page-head";
import { Menu, MenuItem } from "@/components/menu";
import { EmptyState } from "@/components/ui/empty-state";
import { NewPageMenu } from "@/components/new-page-menu";
import type { PageEditor, PageSummary } from "@/lib/pages";
import type { ProjectResource } from "@/lib/resources";
import { useLocale, useT } from "@/components/i18n-context";
import { PROJECT_TOOLBAR_SEARCH } from "@/lib/page-chrome";
import { useUI } from "@/components/ui-context";

const FILTERS = [
  ["all", "All"],
  ["private", "Private"],
  ["shared", "Shared"],
] as const;
const SORTS = [
  ["original", "Default order"],
  ["updated", "Recently updated"],
  ["created", "Recently created"],
  ["title", "Title"],
] as const;
type DocFilter = (typeof FILTERS)[number][0];
type DocSort = (typeof SORTS)[number][0];

const MARKDOWN_FILE = /\.(md|markdown|mdx|txt)$/i;
const PROJECT_IMPORT_ACCEPT =
  ".md,.markdown,.mdx,.txt,.pdf,.doc,.docx,.xls,.xlsx,.csv,.tsv,.ppt,.pptx,.png,.jpg,.jpeg,.webp,.gif,.json,.yaml,.yml,.zip";
const INLINE_PREVIEW_EXT = /\.(pdf|png|jpe?g|webp|gif|txt|csv|tsv|json)$/i;

function relativePath(file: File): string {
  return (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
}

function junkPath(filePath: string): boolean {
  return filePath
    .split("/")
    .some((part) => part.startsWith(".") || part === "node_modules" || part === "__MACOSX");
}

function formatBytes(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes}\u00A0B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}\u00A0KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}\u00A0MB`;
}

function fileIcon(name: string, mime?: string) {
  const lower = name.toLowerCase();
  if (/\.(xlsx?|csv|tsv|ods)$/.test(lower) || mime?.includes("spreadsheet") || mime === "text/csv") {
    return <FileSpreadsheet size={16} className="text-muted" aria-hidden />;
  }
  if (/\.(png|jpe?g|webp|gif|svg)$/.test(lower) || mime?.startsWith("image/")) {
    return <ImageIcon size={16} className="text-muted" aria-hidden />;
  }
  if (/\.(pdf|docx?|pptx?|odt|odp)$/.test(lower) || mime === "application/pdf") {
    return <FileText size={16} className="text-muted" aria-hidden />;
  }
  return <File size={16} className="text-muted" aria-hidden />;
}

function sortSiblings(pages: PageSummary[], sort: DocSort, locale: string): PageSummary[] {
  if (sort === "original") return pages;
  const ids = new Set(pages.map((page) => page.id));
  const branches = new Map<string | null, PageSummary[]>();
  for (const page of pages) {
    const parent = page.parentId && ids.has(page.parentId) ? page.parentId : null;
    const siblings = branches.get(parent) ?? [];
    siblings.push(page);
    branches.set(parent, siblings);
  }
  for (const siblings of branches.values()) {
    siblings.sort((a, b) =>
      sort === "title"
        ? a.title.localeCompare(b.title, locale)
        : sort === "created"
          ? b.createdAt.localeCompare(a.createdAt)
          : b.updatedAt.localeCompare(a.updatedAt)
    );
  }
  const result: PageSummary[] = [];
  const stack = [...(branches.get(null) ?? [])].reverse();
  while (stack.length) {
    const page = stack.pop()!;
    result.push(page);
    const children = branches.get(page.id) ?? [];
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return result;
}

const SORT_LABEL: Record<DocSort, string> = {
  original: "Default order",
  updated: "Last edited",
  created: "Created",
  title: "Title",
};

/** design-final p07/03: "Today 09:12", "Yesterday", then the date. */
function editedLabel(iso: string, locale: string, t: (text: string) => string) {
  const at = new Date(iso);
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const clock = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  if (at.getTime() >= start) return `${t("Today")} ${clock}`;
  if (at.getTime() >= start - 86_400_000) return t("Yesterday");
  return at.toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", {
    month: "short",
    day: "numeric",
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

export function ProjectDocuments({
  workspaceId,
  projectId,
  projectName,
  pages,
  files: initialFiles = [],
  canEdit = true,
  owners,
  currentUserId,
  headSlot,
}: {
  workspaceId: string;
  projectId: string;
  projectName: string;
  pages: PageSummary[];
  files?: ProjectResource[];
  canEdit?: boolean;
  /** Who created each document: the "Owner" column (annotations 2026-12-05, p09). */
  owners: Record<string, PageEditor>;
  currentUserId: string;
  /** The project's tabs row, where the sort, search and New document go (design-final p07/03). */
  headSlot: HTMLElement | null;
}) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const { openPage } = useUI();
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [filter, setFilter] = useState<DocFilter>("all");
  const [sort, setSort] = useState<DocSort>("updated");
  const [files, setFiles] = useState<ProjectResource[]>(initialFiles);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [importNote, setImportNote] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const filesInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const importingRef = useRef(false);

  useEffect(() => {
    setFiles(initialFiles);
  }, [initialFiles]);

  const needle = query.trim().toLocaleLowerCase();
  const ordered = useMemo(() => sortSiblings(pages, sort, locale), [pages, sort, locale]);
  const shown = ordered.filter(
    (page) =>
      (filter === "all" || page.shared === (filter === "shared")) &&
      (!needle || page.title.toLocaleLowerCase().includes(needle))
  );
  const shownFiles = useMemo(
    () =>
      files.filter((file) => !needle || file.title.toLocaleLowerCase().includes(needle)),
    [files, needle]
  );
  const resultsFiltered = Boolean(needle || filter !== "all");

  const scroller = useRef<HTMLDivElement>(null);
  useScrollMemory(scroller, `project-documents.${projectId}`);

  useDetailSource(
    "document",
    shown.map((page) => page.id),
    [projectName]
  );

  async function importProjectFiles(picked: File[], stripRoot: boolean) {
    if (importingRef.current) return;
    const valid = picked.filter((file) => file.size > 0 && !junkPath(relativePath(file)));
    if (valid.length === 0) {
      setImportError(t("No supported non-empty files were selected."));
      return;
    }
    importingRef.current = true;
    setImportError(null);
    setImportNote(null);
    let importedCount = 0;
    let skippedCount = 0;
    const errors: string[] = [];
    const addedFiles: ProjectResource[] = [];

    try {
      for (const [index, file] of valid.entries()) {
        setProgress({ done: index, total: valid.length });
        const raw = relativePath(file);
        const relPath = stripRoot && raw.includes("/") ? raw.slice(raw.indexOf("/") + 1) : raw;
        if (MARKDOWN_FILE.test(file.name)) {
          try {
            const parsed = await readImportedMarkdown(
              file.stream(),
              file.name.replace(MARKDOWN_FILE, "")
            );
            const result = await importMarkdownAction(workspaceId, {
              path: relPath,
              parsed,
              projectId,
            });
            if (result.ok) {
              if (result.data.created) importedCount += 1;
              else skippedCount += 1;
            } else {
              errors.push(`${file.name}: ${result.error}`);
            }
          } catch (err) {
            errors.push(`${file.name}: ${err instanceof Error ? err.message : t("Import failed")}`);
          }
          continue;
        }

        try {
          const form = new FormData();
          form.append("workspaceId", workspaceId);
          form.append("projectId", projectId);
          form.append("relativePath", relPath);
          form.append("file", file);
          const response = await fetch("/api/files/artifacts/upload", {
            method: "POST",
            body: form,
          });
          const data = (await response.json()) as {
            ok?: boolean;
            error?: string;
            artifact?: {
              id: string;
              name: string;
              mime: string;
              sizeBytes: number;
              createdBy: string | null;
              createdAt: string;
              downloadUrl: string;
              deduplicated?: boolean;
            };
          };
          if (!response.ok || !data.ok || !data.artifact) {
            errors.push(`${file.name}: ${data.error ?? t("Upload failed")}`);
          } else {
            if (data.artifact.deduplicated) {
              skippedCount += 1;
            } else {
              importedCount += 1;
              addedFiles.push({
                id: `artifact:${data.artifact.id}`,
                kind: "artifact",
                title: data.artifact.name,
                url: data.artifact.downloadUrl,
                pageId: null,
                icon: null,
                createdBy: data.artifact.createdBy ?? currentUserId,
                createdAt: data.artifact.createdAt,
                sizeBytes: data.artifact.sizeBytes,
                mime: data.artifact.mime,
                artifactId: data.artifact.id,
              });
            }
          }
        } catch (err) {
          errors.push(`${file.name}: ${err instanceof Error ? err.message : t("Upload failed")}`);
        }
      }

      if (addedFiles.length > 0) {
        setFiles((prev) => {
          const existingIds = new Set(prev.map((item) => item.id));
          return [...addedFiles.filter((item) => !existingIds.has(item.id)), ...prev];
        });
      }
      if (importedCount > 0 || skippedCount > 0) {
        setImportNote(
          skippedCount > 0
            ? t("{imported} imported, {skipped} already existed", {
                imported: importedCount,
                skipped: skippedCount,
              })
            : t("{count} imported", { count: importedCount })
        );
      }
      if (errors.length > 0) {
        setImportError(errors.slice(0, 3).join(" · "));
      }
    } finally {
      importingRef.current = false;
      setProgress(null);
      router.refresh();
    }
  }

  async function removeFile(file: ProjectResource) {
    const artifactId = file.artifactId ?? (file.id.startsWith("artifact:") ? file.id.slice(9) : file.id);
    if (!artifactId || deletingId) return;
    setDeletingId(artifactId);
    setImportError(null);
    try {
      const res = await fetch(`/api/files/artifacts/${encodeURIComponent(artifactId)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setImportError(data.error ?? t("Could not delete file"));
        return;
      }
      setFiles((prev) => prev.filter((item) => item.id !== file.id));
      router.refresh();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : t("Could not delete file"));
    } finally {
      setDeletingId(null);
    }
  }

  const tools = (
    <div data-project-doc-toolbar className="flex min-w-0 items-center gap-1">
      {searching || query ? (
        <label className={`${PROJECT_TOOLBAR_SEARCH} w-[190px]`}>
          <Search size={13} className="shrink-0 text-faint" aria-hidden />
          <input
            autoFocus={!query}
            aria-label={t("Search documents")}
            placeholder={t("Search documents")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !query) setSearching(false);
            }}
            className="min-w-0 flex-1 bg-transparent text-small text-text placeholder:text-faint outline-none"
          />
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setSearching(false);
            }}
            aria-label={t("Clear search")}
            className="shrink-0 text-faint hover:text-text"
          >
            <X size={12} />
          </button>
        </label>
      ) : (
        <button
          type="button"
          aria-label={t("Search documents")}
          title={t("Search documents")}
          onClick={() => setSearching(true)}
          className={ICON_BTN}
        >
          <Search />
        </button>
      )}
      <Menu
        width={200}
        align="right"
        ariaLabel={t("Show")}
        triggerClassName={`flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-small hover:bg-elevated hover:text-text ${filter !== "all" ? "bg-elevated text-text" : "text-muted"}`}
        trigger={
          <>
            <Filter size={14} aria-hidden />
            <span className="sr-only">{t("Filter")}</span>
            {filter !== "all" && <span>{t(FILTERS.find(([value]) => value === filter)![1])}</span>}
          </>
        }
      >
        {(close) =>
          FILTERS.map(([value, label]) => (
            <MenuItem
              key={value}
              active={filter === value}
              onSelect={() => {
                setFilter(value);
                close();
              }}
            >
              {t(label)}
            </MenuItem>
          ))
        }
      </Menu>
      <Menu
        width={200}
        align="right"
        ariaLabel={t("Sort")}
        triggerClassName="flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-small text-muted hover:bg-elevated hover:text-text"
        trigger={
          <>
            <ArrowDownUp size={14} aria-hidden />
            {t(SORT_LABEL[sort])}
          </>
        }
      >
        {(close) =>
          SORTS.map(([value]) => (
            <MenuItem
              key={value}
              active={sort === value}
              onSelect={() => {
                setSort(value);
                close();
              }}
            >
              {t(SORT_LABEL[value])}
            </MenuItem>
          ))
        }
      </Menu>
      {canEdit && (
        <Menu
          width={220}
          align="right"
          ariaLabel={t("Import")}
          triggerClassName="flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-small text-muted hover:bg-elevated hover:text-text"
          trigger={
            <>
              <Upload size={14} aria-hidden />
              {t("Import")}
            </>
          }
        >
          {(close) => (
            <>
              <MenuItem
                disabled={progress !== null}
                onSelect={() => {
                  close();
                  filesInputRef.current?.click();
                }}
              >
                <FileText size={13} />
                {t("Import files…")}
              </MenuItem>
              <MenuItem
                disabled={progress !== null}
                onSelect={() => {
                  close();
                  folderInputRef.current?.click();
                }}
              >
                <FolderOpen size={13} />
                {t("Import folder…")}
              </MenuItem>
            </>
          )}
        </Menu>
      )}
      {canEdit && (
        <span className="ml-1">
          <NewPageMenu workspaceId={workspaceId} projectId={projectId} onCreated={openPage} className={PRIMARY_BTN} />
        </span>
      )}
    </div>
  );

  return (
    <div
      className={`flex min-h-0 min-w-0 flex-1 flex-col ${dragging ? "ring-2 ring-inset ring-accent/40 bg-accent-soft/20" : ""}`}
      onDragOver={(event) => {
        if (!canEdit) return;
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setDragging(false);
      }}
      onDrop={(event) => {
        if (!canEdit) return;
        event.preventDefault();
        setDragging(false);
        const dropped = Array.from(event.dataTransfer.files ?? []);
        if (dropped.length > 0) void importProjectFiles(dropped, false);
      }}
    >
      {headSlot && createPortal(tools, headSlot)}
      <input
        ref={filesInputRef}
        type="file"
        multiple
        accept={PROJECT_IMPORT_ACCEPT}
        className="hidden"
        data-testid="project-import-files-input"
        onChange={(event) => {
          const list = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (list.length > 0) void importProjectFiles(list, false);
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
        className="hidden"
        data-testid="project-import-folder-input"
        onChange={(event) => {
          const list = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (list.length > 0) void importProjectFiles(list, true);
        }}
      />
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2">
        {(progress || importNote || importError) && (
          <div className="mx-3 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-elevated/70 px-3 py-2 text-small">
            <div className="min-w-0 flex-1">
              {progress && (
                <span role="status" className="tabular-nums text-muted">
                  {t("Importing {done}/{total}", { done: progress.done + 1, total: progress.total })}
                </span>
              )}
              {!progress && importNote && <span className="tabular-nums text-text">{importNote}</span>}
              {importError && <span className="ml-2 text-danger">{importError}</span>}
            </div>
            {!progress && (
              <button
                type="button"
                aria-label={t("Close")}
                onClick={() => {
                  setImportNote(null);
                  setImportError(null);
                }}
                className="rounded p-0.5 text-faint hover:text-text"
              >
                <X size={12} />
              </button>
            )}
          </div>
        )}

        {shown.length === 0 && shownFiles.length === 0 ? (
          <EmptyState
            icon={<FileText size={16} />}
            title={t(resultsFiltered ? "No matching documents" : "No documents yet")}
            hint={
              resultsFiltered
                ? undefined
                : t("Create a document, or import Markdown, PDF, spreadsheets, Word files, or a whole folder.")
            }
          >
            {!resultsFiltered && canEdit && (
              <div className="mt-1 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => filesInputRef.current?.click()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-bg px-3 text-small text-text transition-colors hover:bg-active"
                >
                  <Upload size={13} aria-hidden />
                  {t("Import files…")}
                </button>
                <button
                  type="button"
                  onClick={() => folderInputRef.current?.click()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-bg px-3 text-small text-muted transition-colors hover:bg-active hover:text-text"
                >
                  <FolderOpen size={13} aria-hidden />
                  {t("Import folder…")}
                </button>
              </div>
            )}
          </EmptyState>
        ) : (
          <div className="pb-8 pt-3">
            {shown.length > 0 && (
              <>
                <div aria-hidden className="flex h-[30px] items-center gap-2.5 pl-[44px] pr-[52px] text-meta font-medium text-faint max-[600px]:hidden">
                  <span className="min-w-0 flex-1">{t("Name")}</span>
                  <span className="w-[200px] shrink-0">{t("Owner")}</span>
                  <span className="w-[100px] shrink-0 text-right">{t("Edited")}</span>
                </div>
                <div className="mt-1 flex flex-col [--page-gutter:10px]">
                  {shown.map((page) => {
                    const editor = owners[page.id];
                    return (
                      <EntityRow key={page.id} kind="document" id={page.id} title={page.title} placement="directory">
                        <Link
                          href={`/${workspaceId}/docs/${page.id}`}
                          data-testid="project-document-row"
                          onClick={(event) => {
                            if (
                              event.defaultPrevented ||
                              event.button !== 0 ||
                              event.metaKey ||
                              event.ctrlKey ||
                              event.altKey ||
                              event.shiftKey
                            )
                              return;
                            event.preventDefault();
                            openPage(page.id);
                          }}
                          style={{ paddingLeft: 12 + page.depth * 18 }}
                          className="flex h-11 items-center gap-2.5 rounded-lg pr-[52px] text-body text-text transition-colors hover:bg-active"
                        >
                          <span className="flex w-4 shrink-0 justify-center text-body">
                            {page.icon ?? <FileText size={16} className="text-muted" />}
                          </span>
                          <span className="ml-2 min-w-0 flex-1 truncate">{page.title}</span>
                          {!page.shared && (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded bg-surface px-1.5 py-0.5 text-caption text-faint">
                              <Lock size={11} aria-hidden />
                              {t("Private")}
                            </span>
                          )}
                          {!page.agentReadable && (
                            <span title={t("Agents blocked")} className="inline-flex shrink-0 items-center text-faint">
                              <BotOff size={12} aria-label={t("Agents blocked")} />
                            </span>
                          )}
                          <span className="flex w-[200px] shrink-0 items-center gap-2 text-small text-muted max-[600px]:hidden">
                            {editor && (
                              <>
                                {editor.agent ? (
                                  <AgentFace size={18} />
                                ) : (
                                  <AssigneeAvatar displayName={editor.displayName} avatar={editor.avatar} size={18} />
                                )}
                                <span className="truncate">
                                  {editor.id === currentUserId ? t("You") : editor.displayName}
                                </span>
                              </>
                            )}
                          </span>
                          <time
                            dateTime={page.updatedAt}
                            data-project-doc-updated
                            className="w-[100px] shrink-0 whitespace-nowrap text-right text-small tabular-nums text-muted"
                            suppressHydrationWarning
                          >
                            {editedLabel(page.updatedAt, locale, t)}
                          </time>
                        </Link>
                      </EntityRow>
                    );
                  })}
                </div>
              </>
            )}

            {shownFiles.length > 0 && (
              <section className={shown.length > 0 ? "mt-7" : ""} data-testid="project-files-section">
                <div className="mb-1 flex h-[30px] items-center gap-2.5 px-3 text-meta font-medium text-faint">
                  <h2 className="m-0 min-w-0 flex-1 text-meta font-medium text-faint">{t("Project files")}</h2>
                  <span className="w-[90px] shrink-0 text-right max-[600px]:hidden">{t("Size")}</span>
                  <span className="w-[100px] shrink-0 text-right max-[600px]:hidden">{t("Uploaded")}</span>
                  <span className="w-[68px] shrink-0 max-[600px]:hidden" />
                </div>
                <div className="flex flex-col">
                  {shownFiles.map((file) => {
                    const artifactId =
                      file.artifactId ?? (file.id.startsWith("artifact:") ? file.id.slice(9) : file.id);
                    const downloadHref = file.url ?? `/api/files/artifacts/${artifactId}`;
                    const canPreview = INLINE_PREVIEW_EXT.test(file.title);
                    const openHref = canPreview ? `${downloadHref}?inline=1` : downloadHref;
                    return (
                      <div
                        key={file.id}
                        data-testid="project-file-row"
                        className="group flex h-11 items-center gap-2.5 rounded-lg px-3 text-body text-text transition-colors hover:bg-active"
                      >
                        <span className="flex w-4 shrink-0 justify-center">{fileIcon(file.title, file.mime)}</span>
                        <a
                          href={openHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="ml-2 min-w-0 flex-1 truncate hover:underline"
                          title={file.title}
                        >
                          {file.title}
                        </a>
                        <span className="w-[90px] shrink-0 whitespace-nowrap text-right text-small tabular-nums text-faint max-[600px]:hidden">
                          {formatBytes(file.sizeBytes)}
                        </span>
                        <time
                          dateTime={file.createdAt}
                          className="w-[100px] shrink-0 whitespace-nowrap text-right text-small tabular-nums text-muted"
                          suppressHydrationWarning
                        >
                          {editedLabel(file.createdAt, locale, t)}
                        </time>
                        <span className="flex w-[68px] shrink-0 items-center justify-end gap-1">
                          {canPreview && (
                            <a
                              href={openHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={t("Preview")}
                              title={t("Preview")}
                              className="rounded p-1 text-faint opacity-0 transition-opacity hover:bg-elevated hover:text-text group-hover:opacity-100 focus-visible:opacity-100"
                            >
                              <ExternalLink size={13} />
                            </a>
                          )}
                          <a
                            href={downloadHref}
                            download
                            aria-label={t("Download")}
                            title={t("Download")}
                            className="rounded p-1 text-faint opacity-0 transition-opacity hover:bg-elevated hover:text-text group-hover:opacity-100 focus-visible:opacity-100"
                          >
                            <Download size={13} />
                          </a>
                          {canEdit && (
                            <button
                              type="button"
                              disabled={deletingId === artifactId}
                              aria-label={t("Delete")}
                              title={t("Delete")}
                              onClick={() => void removeFile(file)}
                              className="rounded p-1 text-faint opacity-0 transition-opacity hover:bg-elevated hover:text-danger group-hover:opacity-100 focus-visible:opacity-100 disabled:opacity-40"
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
