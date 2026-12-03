"use client";
import { readImportedMarkdown } from "@/lib/import-markdown-stream";

import { useDetailSource } from "@/components/detail-navigation";
import { EntityRow } from "@/components/ui/entity-row";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useScrollMemory } from "@/lib/ui/scroll-memory";
import { useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, FileText, FolderOpen, Link2, Lock, MoreHorizontal, Plus, Search, Upload, X } from "lucide-react";
import { PinnedIcon } from "@/components/ui/pinned-icon";
import { importMarkdownAction } from "@/app/pages-actions";
import { Menu, MenuItem } from "@/components/menu";
import { TemplateChoices, useCreateDocument } from "@/components/new-page-menu";
import { documentIndex } from "@/lib/ui/document-index";
import { usePins } from "@/components/ui-context";
import type { PageAuthor, PageMetadata } from "@/lib/pages";
import type { Project } from "@/lib/issues";
import { AssigneeAvatar } from "@/components/issue-table";
import { ProjectIcon } from "@/components/icons";
import type { UnresolvedPageLink } from "@/lib/page-links";
import { useLocale, useT } from "@/components/i18n-context";
import { Modal } from "@/components/ui/modal";
import { BADGE_ORANGE, BOX, LINE, LINE_NO_DIVIDER, LINE_SUB, PAGE_HEADER, PAGE_INSET, PAGE_LEFT, PAGE_TITLE, SEARCH_FIELD, SEC, SEGMENTED, SEC_TITLE, segment } from "@/lib/page-chrome";

const DOC_COLUMNS = "min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-0.5 @max-[420px]:grid-cols-2 @min-[640px]:grid-cols-[minmax(0,1fr)_minmax(0,21%)_minmax(0,16%)_94px_94px]";
const DOC_DATE = "min-w-0 whitespace-nowrap text-small tabular-nums text-faint";
const COMPACT_LABEL = "text-caption @max-[420px]:block @min-[640px]:sr-only";

const MARKDOWN_FILE = /\.(md|markdown|mdx|txt)$/i;

const VISIBILITY = [
  { key: "private", label: "Private" },
  { key: "shared", label: "Shared" },
] as const;
type DocumentVisibility = "all" | typeof VISIBILITY[number]["key"];

function relativePath(file: File): string {
  return (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
}

// Hidden files and dependency folders are never notes; a folder import skips them.
function junkPath(path: string): boolean {
  return path.split("/").some((part) => part.startsWith(".") || part === "node_modules");
}

export function DocsIndex({
  workspaceId,
  pages,
  projects,
  ownerProfiles,
  unresolvedLinks,
  backlinkCounts,
}: {
  workspaceId: string;
  pages: PageMetadata[];
  ownerProfiles: Record<string, Pick<PageAuthor, "displayName" | "avatar">>;
  projects: Pick<Project, "id" | "name" | "color" | "icon">[];
  unresolvedLinks: UnresolvedPageLink[];
  backlinkCounts: Record<string, number>;
}) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const filesRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const importing = useRef(false);
  const { pins } = usePins();
  const [actionView, setActionView] = useState<"root" | "new" | "import">("root");
  const actionTrigger = useRef<HTMLButtonElement>(null);
  function changeActionView(view: typeof actionView) {
    const index = view === "root" && actionView === "new" ? 0 : 1;
    setActionView(view);
    requestAnimationFrame(() => {
      const menuId = actionTrigger.current?.getAttribute("aria-controls");
      if (menuId) document.getElementById(menuId)?.querySelectorAll<HTMLElement>('[role="menuitem"]')[index]?.focus();
    });
  }
  const creation = useCreateDocument({ workspaceId });
  const scroller=useRef<HTMLDivElement>(null);useScrollMemory(scroller,"documents-index");
  const [query,setQuery]=useState("");
  const [visibility, setVisibility] = useState<DocumentVisibility>("all");
  const [importResults,setImportResults]=useState<{file:File;stripRoot:boolean;status:string;error?:string}[]>([]);
  const index=useMemo(()=>documentIndex(pages),[pages]);
  const documentPins = useMemo(() => new Map(pins.filter((pin) => pin.kind === "document").map((pin) => [pin.id, pin.pinnedAt])), [pins]);
  const projectById = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
  const visibleGroups = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const sorted = pages.filter((page) => (visibility === "all" || page.shared === (visibility === "shared"))
      && (!needle || index.search.get(page.id)?.includes(needle)
        || (page.projectId && projectById.get(page.projectId)?.name.toLocaleLowerCase().includes(needle))))
      .sort((a, b) => (documentPins.get(b.id) ?? "").localeCompare(documentPins.get(a.id) ?? "")
        || b.updatedAt.localeCompare(a.updatedAt));
    if (visibility !== "all") return [{ key: visibility, title: visibility === "shared" ? "Shared" : "Private", pages: sorted }];
    // Keep Private and Shared separate underneath the top set, without duplicating pins.
    return [
      { key: "pinned", title: "Pinned", pages: sorted.filter((page) => documentPins.has(page.id)) },
      { key: "private", title: "Private", pages: sorted.filter((page) => !page.shared && !documentPins.has(page.id)) },
      { key: "shared", title: "Shared", pages: sorted.filter((page) => page.shared && !documentPins.has(page.id)) },
    ];
  }, [pages, index, query, documentPins, projectById, visibility]);
  const shown = useMemo(() => visibleGroups.flatMap((group) => group.pages), [visibleGroups]);

  async function importFiles(picked: File[], stripRoot: boolean) {
    if (importing.current) return;
    const files = picked.filter(
      (file) => MARKDOWN_FILE.test(file.name) && !junkPath(relativePath(file))
    );
    if (files.length === 0) {
      setNote(t("That selection had no Markdown files."));
      return;
    }
    importing.current = true;
    setError(null);
    setNote(null);
    const results:{file:File;stripRoot:boolean;status:string;error?:string}[]=[];
    try {
      for(const [index,file] of files.entries()) {
        setProgress({done:index,total:files.length});
        const raw=relativePath(file),path=stripRoot&&raw.includes("/")?raw.slice(raw.indexOf("/")+1):raw;
        try{const result=await importMarkdownAction(workspaceId,{path,parsed:await readImportedMarkdown(file.stream(),file.name.replace(/\.(md|markdown|txt)$/i,""))});results.push(result.ok?{file,stripRoot,status:result.data.created?"Imported":"Already existed"}:{file,stripRoot,status:"Failed",error:result.error});}
        catch(error){results.push({file,stripRoot,status:"Failed",error:error instanceof Error?error.message:"Could not import. Retry."});}
        setImportResults([...results]);
      }
      setNote(t("{count} imported",{count:results.filter(result=>result.status==="Imported").length}));
    }finally{importing.current=false;setProgress(null);}

    router.refresh();
  }

  useDetailSource("document",shown.map(page=>page.id));

  function docDate(value: string, field: "Created" | "Updated") {
    // Older SQLite timestamps have no explicit timezone; SQLite stored them in UTC.
    const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? value.replace(" ", "T") + "Z" : value;
    const date = new Date(iso);
    const tag = locale === "zh" ? "zh-CN" : "en";
    const dateParts = { year: "numeric", month: "short", day: "numeric" } as const;
    return (
      <time dateTime={iso} title={`${t(field)}: ${date.toLocaleString(tag, { ...dateParts, hour: "numeric", minute: "2-digit" })}`}
        data-doc-created-date={field === "Created" ? "" : undefined}
        data-doc-updated-date={field === "Updated" ? "" : undefined}
        className={DOC_DATE} suppressHydrationWarning>
        <span className={COMPACT_LABEL}>{t(field)} </span>{date.toLocaleDateString(tag, dateParts)}
      </time>
    );
  }

  function docRow(page: PageMetadata) {
    const project = page.projectId ? projectById.get(page.projectId) : undefined;
    const path = index.paths.get(page.id);
    const owner = ownerProfiles[page.createdBy];
    return (
      <EntityRow key={page.id} kind="document" id={page.id} title={page.title} inlinePin>
        <Link href={`/${workspaceId}/docs/${page.id}`} className={`${LINE_NO_DIVIDER} ${PAGE_INSET} text-text`}>
          <span className={`${DOC_COLUMNS} grid flex-1`}>
            <span className="relative col-span-full flex min-w-0 items-center gap-2.5 @min-[640px]:col-span-1">
              {documentPins.has(page.id) && (
                <span data-document-pin role="img" aria-label={t("Pinned")} className="pointer-events-none absolute -left-4 top-1/2 -translate-y-1/2">
                  <PinnedIcon />
                </span>
              )}
              <span className="shrink-0">{page.icon ?? (page.shared ? <FileText size={14} className="text-muted" /> : <Lock size={14} className="text-muted" />)}</span>
              <span className="min-w-0">
                <span className="block truncate">{page.title}</span>
                {path && path !== page.title && <span className={`block truncate ${LINE_SUB}`}>{path}</span>}
                {backlinkCounts[page.id] > 0 && (
                  <span data-doc-backlink-count={backlinkCounts[page.id]} title={t("Linked from")} className={`block truncate ${LINE_SUB}`}>
                    {t("Linked from {count}", { count: backlinkCounts[page.id] })}
                  </span>
                )}
              </span>
            </span>
            {project ? (
              <span data-doc-project className="col-span-full flex min-w-0 items-center gap-1.5 text-small text-muted @min-[640px]:col-span-1" title={project.name}>
                <span className="shrink-0"><ProjectIcon color={project.color} icon={project.icon} size={13} /></span>
                <span className="truncate">{project.name}</span>
              </span>
            ) : <span aria-hidden className="hidden @min-[640px]:block" />}
            <span data-doc-owner title={owner ? `${t("Owner")}: ${owner.displayName}` : t("Owner")} className="flex min-w-0 items-center gap-1.5 text-small text-muted @max-[420px]:col-span-full">
              <span className="sr-only">{t("Owner")} </span>
              {owner ? <>
                <span aria-hidden="true" className="shrink-0"><AssigneeAvatar displayName={owner.displayName} avatar={owner.avatar} size={16} /></span>
                <span className="min-w-0 truncate">{owner.displayName}</span>
              </> : <span>–</span>}
            </span>
            {docDate(page.createdAt, "Created")}
            {docDate(page.updatedAt, "Updated")}
          </span>
        </Link>
      </EntityRow>
    );
  }

  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <header className={PAGE_HEADER}>
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className={PAGE_TITLE}>
              <button type="button" aria-pressed={visibility === "all"} onClick={() => setVisibility("all")}
                className="block truncate rounded-sm text-left focus-visible:outline-2 focus-visible:outline-accent">
                {t("All documents")}
              </button>
            </h1>
            <span className="tabular-nums text-small text-faint">{pages.length}</span>
          </div>
          <div role="group" aria-label={t("Document visibility")} className={`${SEGMENTED} max-[460px]:[&>button]:px-1.5`}>
            {VISIBILITY.map(({key, label}) => (
              <button key={key} type="button" aria-pressed={visibility === key} onClick={() => setVisibility((current) => current === key ? "all" : key)} className={segment(visibility === key)}>
                {t(label)}
              </button>
            ))}
          </div>
        </div>
        <div className="ml-auto flex min-w-0 max-w-full items-center gap-2">
          <label className={`${SEARCH_FIELD} w-[260px] flex-1 max-[600px]:w-[132px]`}>
            <Search size={13} className="shrink-0" aria-hidden />
            <input aria-label={t("Search documents")} placeholder={t("Search documents")} value={query} onChange={(event) => setQuery(event.target.value)} className="min-w-0 flex-1 border-0 bg-transparent text-small text-text outline-none placeholder:text-faint" />
          </label>
          <Menu ariaLabel={t("Document actions")} triggerRef={actionTrigger} align="right" width={230}
            onOpenChange={(open) => { if (!open) setActionView("root"); }}
            triggerClassName="inline-flex size-[30px] items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-text focus-visible:outline-2 focus-visible:outline-accent"
            trigger={<MoreHorizontal size={15} aria-hidden />}>
            {(close) => actionView === "new" ? (
              <>
                <MenuItem onSelect={() => changeActionView("root")}><ChevronLeft size={13} aria-hidden />{t("Back")}</MenuItem>
                <TemplateChoices workspaceId={workspaceId} busy={creation.busy} onClose={close}
                  onPick={(templateId) => { close(); void creation.create(templateId); }} />
              </>
            ) : actionView === "import" ? (
              <>
                <MenuItem onSelect={() => changeActionView("root")}><ChevronLeft size={13} aria-hidden />{t("Back")}</MenuItem>
                <MenuItem onSelect={() => { close(); filesRef.current?.click(); }}><FileText size={13} />{t("Markdown files…")}</MenuItem>
                <MenuItem onSelect={() => { close(); folderRef.current?.click(); }}><FolderOpen size={13} />{t("Folder…")}</MenuItem>
              </>
            ) : (
              <>
                <MenuItem disabled={creation.busy} onSelect={() => changeActionView("new")}><Plus size={13} />{t("New document")}<ChevronRight size={13} className="ml-auto text-faint" aria-hidden /></MenuItem>
                <MenuItem disabled={progress !== null} onSelect={() => changeActionView("import")}><Upload size={13} />{t("Import")}<ChevronRight size={13} className="ml-auto text-faint" aria-hidden /></MenuItem>
              </>
            )}
          </Menu>
        </div>
      </header>
      <div ref={scroller} data-doc-index-scroll className="min-h-0 w-full flex-1 overflow-y-auto overscroll-contain pb-6">
        {/* Folder structure becomes the page tree, so subfolders arrive as subpages. */}
        <input
          ref={filesRef}
          type="file"
          multiple
          accept=".md,.markdown,.mdx,.txt,text/markdown"
          className="hidden"
          onChange={(event) => {
            const list = Array.from(event.target.files ?? []);
            event.target.value = "";
            void importFiles(list, false);
          }}
        />
        <input
          ref={folderRef}
          type="file"
          multiple
          // Chromium-only; the only way a page can receive a whole folder at all.
          {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
          className="hidden"
          onChange={(event) => {
            const list = Array.from(event.target.files ?? []);
            event.target.value = "";
            void importFiles(list, true);
          }}
        />
        {progress && <p role="status" className={`py-2 text-small text-muted ${PAGE_INSET}`}>{t("Importing {done}/{total}", { done: progress.done + 1, total: progress.total })}</p>}
        {creation.error && <p role="alert" className={`py-2 text-small text-danger ${PAGE_INSET}`}>{t(creation.error)}</p>}
        <Modal open={importResults.length>0&&!progress} onClose={()=>setImportResults([])} title={t("Import results")} className="max-w-[480px] !p-0">
          <div>
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <h2 className="text-lead font-semibold text-text">{t("Import results")}</h2>
              <button type="button" aria-label={t("Close")} onClick={()=>setImportResults([])} className="rounded p-1 text-faint transition-colors hover:bg-elevated hover:text-text"><X size={14} /></button>
            </div>
            <div className="p-4">
              <ul className="max-h-[50dvh] divide-y divide-border overflow-auto rounded-lg border border-border">
                {importResults.map((result, index) => (
                  <li key={index} className="flex items-center gap-2 px-3 py-2">
                    <span className={`flex w-4 shrink-0 justify-center ${result.status === "Failed" ? "text-danger" : "text-muted"}`} aria-hidden>
                      {result.status === "Failed" ? <X size={13} /> : <Check size={13} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-small text-text">{relativePath(result.file)}</span>
                      {result.error && <span className="block text-caption text-faint">{t(result.error)}</span>}
                    </span>
                    <span className={`shrink-0 rounded-full border px-1.5 text-caption ${result.status === "Failed" ? "border-danger/30 text-danger" : "border-border text-muted"}`}>{t(result.status)}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex justify-end gap-2 border-t border-border px-4 py-3">
              {importResults.some((result) => result.status === "Failed") && (
                <button
                  type="button"
                  disabled={!!progress}
                  onClick={() => {
                    const failed = importResults.filter((result) => result.status === "Failed");
                    void importFiles(failed.map((result) => result.file), failed[0]?.stripRoot ?? false);
                  }}
                  className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border text-text transition-colors bg-bg hover:bg-active"
                >
                  {t("Retry failed files")}
                </button>
              )}
              <button
                type="button"
                onClick={() => setImportResults([])}
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small bg-accent font-medium text-white transition-colors hover:bg-accent-hover"
              >
                {t("Finish")}
              </button>
            </div>
          </div>
        </Modal>
        {error && <div className={`pt-3 text-small text-danger ${PAGE_INSET}`}>{t(error)}</div>}
        {!error && note && <div className={`pt-3 text-small text-muted ${PAGE_INSET}`}>{note}</div>}
        {shown.length > 0 && (
          <div aria-hidden className={`${DOC_COLUMNS} ${PAGE_LEFT} grid border-b border-border py-2 pr-[calc(var(--page-gutter,24px)+32px)] text-small text-muted @max-[640px]:hidden`} data-doc-columns>
            <span>{t("Document")}</span>
            <span>{t("Project")}</span>
            <span>{t("Owner")}</span>
            <span>{t("Created")}</span>
            <span>{t("Updated")}</span>
          </div>
        )}
        {shown.length === 0 ? (
          <p className={`py-3 text-small text-muted ${PAGE_INSET}`}>{t(query.trim() ? "No matching documents" : visibility === "private" ? "No private documents." : visibility === "shared" ? "No shared documents." : "No documents yet")}</p>
        ) : visibleGroups.filter((group) => group.pages.length > 0).map((group) => (
          <section key={group.key} data-doc-index data-doc-visibility={group.key} aria-labelledby={`doc-group-${group.key}`}>
            <div className={`flex items-center gap-2 border-b border-border bg-elevated/45 py-2 ${PAGE_INSET}`}>
              <h2 id={`doc-group-${group.key}`} className="text-small font-semibold text-text">{t(group.title)}</h2>
              <span className="text-caption tabular-nums text-faint">{group.pages.length}</span>
            </div>
            <div className="flex flex-col gap-[2px]" data-doc-group-rows>{group.pages.map(docRow)}</div>
          </section>
        ))}
        {unresolvedLinks.length > 0 && (
          <section data-doc-unresolved className={`${SEC} pt-6 ${PAGE_INSET}`}>
            <h2 className={SEC_TITLE}>{t("Unresolved links")}</h2>
            <p className="text-small text-faint">
              {t("These references point at a document in the Trash or one that is no longer available.")}
            </p>
            <div className={BOX}>
              {unresolvedLinks.map((link) => (
                <div
                  key={`${link.sourceId}:${link.targetPageId}`}
                  data-doc-unresolved-link={`${link.sourceId}:${link.targetPageId}`}
                  className={LINE}
                >
                  <Link2 size={14} className="shrink-0 text-muted" aria-hidden />
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <Link href={`/${workspaceId}/docs/${link.sourceId}`} className="min-w-0 truncate text-text underline decoration-border-strong underline-offset-2">
                      {link.sourceTitle}
                    </Link>
                    <span className="text-faint">→</span>
                    <span className="min-w-0 truncate text-muted">{link.targetTitle || t("Untitled")}</span>
                  </span>
                  <span className={BADGE_ORANGE}>{t("Unresolved")}</span>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
