"use client";
import { readImportedMarkdown } from "@/lib/import-markdown-stream";

import { useDetailSource } from "@/components/detail-navigation";
import { EntityRow } from "@/components/ui/entity-row";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useScrollMemory } from "@/lib/ui/scroll-memory";
import { useMemo, useRef, useState } from "react";
import { ArrowDownUp, BotOff, Check, ChevronDown, ChevronRight, FileText, FolderOpen, Globe, Link2, Lock, Search, Upload, X } from "lucide-react";
import { importMarkdownAction } from "@/app/pages-actions";
import { Menu, MenuItem } from "@/components/menu";
import { NewPageMenu } from "@/components/new-page-menu";
import { documentIndex } from "@/lib/ui/document-index";
import type { PageEditor, PageMetadata } from "@/lib/pages";
import type { Project } from "@/lib/issues";
import { AssigneeAvatar } from "@/components/issue-table";
import { OtterMark, ProjectIcon } from "@/components/icons";
import { AgentFace } from "@/components/team-view";
import type { UnresolvedPageLink } from "@/lib/page-links";
import { useLocale, useT } from "@/components/i18n-context";
import { Modal } from "@/components/ui/modal";
import { ICON_BTN, PageHead, PRIMARY_BTN } from "@/components/ui/page-head";
import { BADGE_ORANGE, BOX, LINE, SEARCH_FIELD, SEC_TITLE } from "@/lib/page-chrome";

const GRID = "grid grid-cols-[20px_minmax(0,1fr)_150px_130px_110px] items-center gap-3 @max-[760px]:grid-cols-[20px_minmax(0,1fr)_110px] max-[600px]:grid-cols-[20px_minmax(0,1fr)_auto] max-[600px]:gap-2";
const WIDE = "@max-[760px]:hidden";
const TOOL = "flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-small text-muted hover:bg-elevated hover:text-text [&>svg]:size-3.5";
const GHOST_BTN = "inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-small text-muted transition-colors hover:bg-active hover:text-text [&>svg]:size-3.5";

const MARKDOWN_FILE = /\.(md|markdown|mdx|txt)$/i;

type Sort = "updated" | "title" | "created";
const SORTS: [Sort, string][] = [["updated", "Recently updated"], ["title", "Title"], ["created", "Created"]];

function relativePath(file: File): string {
  return (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
}

// Hidden files and dependency folders are never notes; a folder import skips them.
function junkPath(path: string): boolean {
  return path.split("/").some((part) => part.startsWith(".") || part === "node_modules");
}

// Older SQLite timestamps have no explicit timezone; SQLite stored them in UTC.
function toIso(value: string) {
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? value.replace(" ", "T") + "Z" : value;
}

/** "Just now", "12m ago", "2h ago" today; "Yesterday"; then "Nov 30" (with the year when not this year). */
export function editedWords(value: string, locale: string, t: (text: string, vars?: Record<string, string | number>) => string) {
  const at = new Date(toIso(value));
  const now = new Date();
  const minutes = Math.floor((now.getTime() - at.getTime()) / 60_000);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (at.getTime() >= today) {
    if (minutes < 1) return t("Just now");
    if (minutes < 60) return t("{count}m ago", { count: minutes });
    return t("{count}h ago", { count: Math.floor(minutes / 60) });
  }
  if (at.getTime() >= today - 86_400_000) return t("Yesterday");
  return at.toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

export function DocsIndex({
  workspaceId,
  pages,
  projects,
  editors,
  owners,
  currentUserId,
  unresolvedLinks,
}: {
  workspaceId: string;
  pages: PageMetadata[];
  /** Who saved each document last (design-final p09/01 "Edited by"). */
  editors: Record<string, PageEditor>;
  /** Who created each document: the list's "Owner" column (annotations 2026-12-05, p09). */
  owners: Record<string, PageEditor>;
  currentUserId: string;
  projects: Pick<Project, "id" | "name" | "color" | "icon">[];
  unresolvedLinks: UnresolvedPageLink[];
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
  const scroller=useRef<HTMLDivElement>(null);useScrollMemory(scroller,"documents-index");
  const [query,setQuery]=useState("");
  const [searching, setSearching] = useState(false);
  const [sort, setSort] = useState<Sort>("updated");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [importResults,setImportResults]=useState<{file:File;stripRoot:boolean;status:string;error?:string}[]>([]);
  const index=useMemo(()=>documentIndex(pages),[pages]);
  const projectById = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
  const byId = useMemo(() => new Map(pages.map((page) => [page.id, page])), [pages]);
  const needle = query.trim().toLocaleLowerCase();
  const order = (a: PageMetadata, b: PageMetadata) => sort === "title" ? a.title.localeCompare(b.title)
    : sort === "created" ? b.createdAt.localeCompare(a.createdAt) : b.updatedAt.localeCompare(a.updatedAt);
  // design-final p09/01: subpages sit under their parent, indented, and the parent folds them away.
  // A search lists every match flat.
  const rows = useMemo(() => {
    if (needle) return pages.filter((page) => index.search.get(page.id)?.includes(needle)
      || (page.projectId && projectById.get(page.projectId)?.name.toLocaleLowerCase().includes(needle)))
      .sort(order).map((page) => ({ page, depth: 0, children: 0 }));
    const kids = new Map<string | null, PageMetadata[]>();
    for (const page of pages) {
      const parent = page.parentId && byId.has(page.parentId) ? page.parentId : null;
      kids.set(parent, [...(kids.get(parent) ?? []), page]);
    }
    const out: { page: PageMetadata; depth: number; children: number }[] = [];
    const walk = (parent: string | null, depth: number) => {
      for (const page of [...(kids.get(parent) ?? [])].sort(order)) {
        const children = kids.get(page.id)?.length ?? 0;
        out.push({ page, depth, children });
        if (children && !collapsed.has(page.id)) walk(page.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- order follows sort
  }, [pages, index, needle, projectById, byId, sort, collapsed]);
  // Top-level documents only; a subpage shows under its parent in the list below.
  const recent = useMemo(() => pages.filter((page) => !page.parentId || !byId.has(page.parentId)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 4), [pages, byId]);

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

  useDetailSource("document",rows.map((row)=>row.page.id));

  function editor(page: PageMetadata, size: number, from: Record<string, PageEditor> = editors) {
    const who = from[page.id];
    if (!who) return <span className="text-faint">–</span>;
    return <>
      <span aria-hidden className="shrink-0">{who.agent ? <AgentFace size={size} /> : <AssigneeAvatar displayName={who.displayName} avatar={who.avatar} size={size} />}</span>
      <span className="min-w-0 truncate">{who.id === currentUserId ? t("You") : who.agent ? who.displayName : who.displayName.split(" ")[0]}</span>
    </>;
  }

  // Visibility column: Private, Project-shared (with project icon), or Workspace-shared.
  function where(page: PageMetadata) {
    if (!page.shared) return <><Lock size={12} aria-hidden className="shrink-0" /><span>{t("Private")}</span></>;
    // A subpage sits in its parent's project.
    let owner: PageMetadata | undefined = page;
    for (let hops = 0; owner && !owner.projectId && owner.parentId && hops < 20; hops++) owner = byId.get(owner.parentId);
    const projectId = owner?.projectId ?? page.projectId;
    const project = projectId ? projectById.get(projectId) : undefined;
    if (project) return <><span className="shrink-0"><ProjectIcon color={project.color} icon={project.icon} size={13} /></span><span className="truncate">{project.name}</span></>;
    return <><Globe size={12} aria-hidden className="shrink-0" /><span>{t("Workspace shared")}</span></>;
  }

  const icon = (page: PageMetadata) => page.icon ? <span className="text-body leading-none">{page.icon}</span> : <FileText size={16} aria-hidden className="text-muted" />;

  function docRow({ page, depth, children }: { page: PageMetadata; depth: number; children: number }) {
    const open = !collapsed.has(page.id);
    return (
      <EntityRow key={page.id} kind="document" id={page.id} title={page.title} placement="overlay">
        <Link href={`/${workspaceId}/docs/${page.id}`} data-doc-row={page.id} data-doc-depth={depth}
          className={`${GRID} -mx-3 h-11 rounded-lg px-3 text-body text-text transition-colors hover:bg-active`}>
          {children > 0 && depth === 0 ? (
            <button type="button" aria-label={t(open ? "Collapse" : "Expand")} aria-expanded={open}
              onClick={(event) => { event.preventDefault(); event.stopPropagation(); setCollapsed((all) => { const next = new Set(all); if (open) next.add(page.id); else next.delete(page.id); return next; }); }}
              className="grid size-5 place-items-center rounded text-muted hover:bg-elevated">
              {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>
          ) : depth > 0 ? <span /> : <span className="grid place-items-center">{icon(page)}</span>}
          <span className="flex min-w-0 items-center gap-2" style={depth > 0 ? { paddingLeft: 22 * depth } : undefined}>
            {depth > 0 && <span className="grid w-4 shrink-0 place-items-center">{icon(page)}</span>}
            <span className="truncate">{!page.title || page.title === "Untitled" ? t("Untitled") : /^Untitled (\d+)$/.test(page.title) ? `${t("Untitled")} ${page.title.slice(9)}` : page.title}</span>
            {!page.shared && <Lock size={11} className="hidden shrink-0 text-faint @max-[760px]:inline" aria-label={t("Private")} />}
            {!page.agentReadable && <BotOff size={12} className="shrink-0 text-faint" aria-label={t("Agents blocked")} />}
          </span>
          <span data-doc-where className={`flex min-w-0 items-center gap-1.5 text-small text-faint ${WIDE}`}>{where(page)}</span>
          <span data-doc-editor className={`flex min-w-0 items-center gap-1.5 text-small text-faint ${WIDE}`}>{editor(page, 18, owners)}</span>
          <time dateTime={toIso(page.updatedAt)} data-doc-edited className="whitespace-nowrap text-right text-small tabular-nums text-faint" suppressHydrationWarning>
            {editedWords(page.updatedAt, locale, t)}
          </time>
        </Link>
      </EntityRow>
    );
  }

  const importMenu = (trigger: React.ReactNode, className: string) => (
    <Menu ariaLabel={t("Import")} align="right" width={200} triggerClassName={className} trigger={trigger}>
      {(close) => <>
        <MenuItem disabled={progress !== null} onSelect={() => { close(); filesRef.current?.click(); }}><FileText size={13} />{t("Markdown files…")}</MenuItem>
        <MenuItem disabled={progress !== null} onSelect={() => { close(); folderRef.current?.click(); }}><FolderOpen size={13} />{t("Folder…")}</MenuItem>
      </>}
    </Menu>
  );
  const empty = pages.length === 0;

  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <PageHead title={t("Documents")} actions={<>
        {!empty && (searching || query ? (
          <label className={`${SEARCH_FIELD} w-[220px] max-[600px]:w-28`}>
            <Search size={13} className="shrink-0" aria-hidden />
            <input autoFocus={!query} aria-label={t("Search documents")} placeholder={t("Search documents")} value={query} onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Escape" && !query) setSearching(false); }}
              className="min-w-0 flex-1 border-0 bg-transparent text-small text-text outline-none placeholder:text-faint" />
            <button type="button" aria-label={t("Clear search")} onClick={() => { setQuery(""); setSearching(false); }} className="shrink-0 text-faint hover:text-text"><X size={12} /></button>
          </label>
        ) : <button type="button" aria-label={t("Search documents")} title={t("Search documents")} onClick={() => setSearching(true)} className={ICON_BTN}><Search /></button>)}
        {importMenu(<><Upload aria-hidden /><span className="max-[600px]:hidden">{t("Import")}</span></>, `${TOOL} mx-1 max-[600px]:mx-0`)}
        <NewPageMenu workspaceId={workspaceId} className={PRIMARY_BTN} />
      </>} />
      <div ref={scroller} data-doc-index-scroll className="min-h-0 w-full flex-1 overflow-y-auto overscroll-contain px-8 pb-8 pt-6 max-[600px]:px-4 max-[600px]:pb-5 max-[600px]:pt-3">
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
        <div className="mx-auto max-w-[880px]">
        {progress && <p role="status" className="pb-2 text-small tabular-nums text-muted">{t("Importing {done}/{total}", { done: progress.done + 1, total: progress.total })}</p>}
          <Modal open={importResults.length>0&&!progress} onClose={()=>setImportResults([])} title={t("Import results")} className="max-w-[480px] !p-0">
          <div>
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <h2 className="text-lead font-semibold text-text">{t("Import results")}</h2>
              <button type="button" aria-label={t("Close")} onClick={()=>setImportResults([])} className="rounded p-1 text-faint transition-colors hover:bg-elevated hover:text-text"><X size={14} /></button>
            </div>
            <div className="p-4">
              <ul className="max-h-[50dvh] space-y-0.5 overflow-auto rounded-xl border border-border bg-bg p-1.5">
                {importResults.map((result, index) => (
                  <li key={index} className="flex items-center gap-2 rounded-lg px-2.5 py-2 transition-colors hover:bg-surface">
                    <span className={`flex w-4 shrink-0 justify-center ${result.status === "Failed" ? "text-danger" : "text-muted"}`} aria-hidden>
                      {result.status === "Failed" ? <X size={13} /> : <Check size={13} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-meta text-text">{relativePath(result.file)}</span>
                      {result.error && <span className="mt-0.5 block text-caption text-faint">{t(result.error)}</span>}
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
        {error && <div className="pb-3 text-small text-danger">{t(error)}</div>}
        {!error && note && <div className="pb-3 text-small text-muted">{note}</div>}
        {empty ? (
          <div data-testid="docs-empty" className="mx-auto mt-[146px] flex max-w-[420px] flex-col items-center text-center">
            <OtterMark className="mb-4 size-[72px] opacity-90" />
            <h2 className="m-0 mb-1.5 text-lead font-semibold text-text">{t("No documents yet")}</h2>
            <p className="m-0 mb-5 text-pretty text-body leading-[1.65] text-muted">{t("Write a plan, a protocol or meeting notes. Agents can read them when they work on tasks.")}</p>
            <div className="flex gap-2">
              {importMenu(<><Upload aria-hidden />{t("Import Markdown")}</>, GHOST_BTN)}
              <NewPageMenu workspaceId={workspaceId} className={PRIMARY_BTN} />
            </div>
          </div>
        ) : <>
          {!needle && <>
            <h2 className="m-0 text-meta font-medium text-faint">{t("Recent documents")}</h2>
            <div data-testid="docs-recent" className="mb-8 mt-2.5 grid grid-cols-4 gap-3 @max-[760px]:grid-cols-2 max-[600px]:mb-6 max-[600px]:gap-2">
              {recent.map((page) => (
                <Link key={page.id} href={`/${workspaceId}/docs/${page.id}`} data-doc-recent={page.id}
                  className="flex min-h-[120px] min-w-0 flex-col gap-2 rounded-xl border border-border p-3.5 transition-colors hover:bg-surface max-[600px]:min-h-[96px] max-[600px]:p-2.5">
                  <span className="grid size-7 place-items-center rounded-lg bg-surface text-muted [&>svg]:size-[15px]">{page.icon ? <span className="text-body leading-none">{page.icon}</span> : <FileText aria-hidden />}</span>
                  <span className="line-clamp-2 text-body leading-[1.45] text-text">{!page.title || page.title === "Untitled" ? t("Untitled") : /^Untitled (\d+)$/.test(page.title) ? `${t("Untitled")} ${page.title.slice(9)}` : page.title}</span>
                  <span className="mt-auto flex min-w-0 items-center gap-1.5 text-meta tabular-nums text-faint">
                    {editor(page, 18)}<span className="shrink-0">· {editedWords(page.updatedAt, locale, t)}</span>
                  </span>
                </Link>
              ))}
            </div>
          </>}
          <div className="mb-1 flex items-center">
            <h2 className="m-0 text-meta font-medium text-faint">{t(needle ? "Matching documents" : "All documents")}</h2>
            <span className="flex-1" />
            <Menu ariaLabel={t("Sort")} width={200} align="right" triggerClassName={TOOL}
              trigger={<><ArrowDownUp aria-hidden />{t(SORTS.find(([value]) => value === sort)![1])}</>}>
              {(close) => SORTS.map(([value, label]) => <MenuItem key={value} active={sort === value} onSelect={() => { setSort(value); close(); }}>{t(label)}</MenuItem>)}
            </Menu>
          </div>
          <div aria-hidden className={`${GRID} h-8 text-meta font-medium text-faint`}>
            <span /><span>{t("Title")}</span><span className={WIDE}>{t("Project")}</span><span className={WIDE}>{t("Owner")}</span><span className="text-right">{t("Edited")}</span>
          </div>
          {rows.length === 0
            ? <p className="py-3 text-small text-muted">{t("No matching documents")}</p>
            : <div data-doc-index className="flex flex-col">{rows.map(docRow)}</div>}
        </>}
        {unresolvedLinks.length > 0 && (
          <section data-doc-unresolved className="flex flex-col gap-3 pt-8">
            <div>
              <h2 className={SEC_TITLE}>{t("Unresolved links")}</h2>
              <p className="mt-1 max-w-[58ch] text-small leading-relaxed text-faint">
                {t("These references point at a document in the Trash or one that is no longer available.")}
              </p>
            </div>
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
    </div>
  );
}
