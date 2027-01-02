"use client";
import { SafeImage } from "./safe-image";
import { DailyPaperFigure, DailyPaperFigureContext } from "./daily-paper-figure";
import { memo } from "react";

import Link from "next/link";
import { ArrowUpRight, FileText, Folder, Globe, Package } from "lucide-react";
import { splitMentions } from "@/lib/mentions";
import {
  useEffect,
  useContext,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  CodeCardToolbar,
  CodeFoldPreview,
  codeCardFrame,
  CodeTokens,
  useLineNumbers,
} from "@/components/code-block-controls";
import { splitTokensByLine, tokenize } from "@/lib/code-highlight";
import { PriorityIcon, ProjectIcon } from "@/components/icons";
import { entityHref, resolveProjectLink, type ProjectLinkContext, type ProjectLinkEntry } from "@/lib/ui/entity-actions";
import { resolveEntityHref, type EntityLinkContext, type EntityLinkInfo } from "@/lib/editor/entity-link";
import { taskIdFromLink, type TaskLinkTitle } from "@/lib/editor/task-link";
import { TASK_CHIP_FRAME, TASK_CHIP_HOVER } from "@/lib/ui/task-chip";
import type { Priority, Status } from "@/lib/constants";
import {
  bulletMarkerLevels,
  parseBlocks,
  parseInline,
  splitBlocks,
  setCodeLang,
  setTodoChecked,
  type Block,
  type Inline,
  type TableAlign,
} from "@/lib/markdown";
import { overviewSpacingKeys, paragraphSpacingVariables, type OverviewSpacing, type ParagraphSpacing } from "@/lib/overview-paragraph-spacing";
import { useT } from "@/components/i18n-context";

export type PageRefEntry = { id: string; title: string; icon: string | null;path?:string };

export type ArtifactRefEntry = {
  id: string;
  name: string;
  mime?: string;
  sizeBytes?: number;
  downloadUrl: string;
};

export type ArtifactContext = {
  /** Keyed by artifact id AND lowercased filename for exact lookup. */
  lookup: Record<string, ArtifactRefEntry>;
  onOpen?: (artifact: ArtifactRefEntry) => void;
};

export type MarkdownPreset = "default" | "chat" | "thinking";

/** Everything needed to draw an inline task reference with its live priority. */
export type IssueRefEntry = {
  id: string;
  identifier: string;
  title: string;
  priority: Priority;
  status: Status;
};

export type IssueContext = {
  lookup: Record<string, IssueRefEntry>;
  // Titles of referenced tasks that were deleted and therefore left the lookup. They
  // read as ordinary text again instead of a dead chip.
  deleted?: Record<string, string>;
  onOpen?: (id: string) => void;
  draggableChips?: boolean;
  projectLinks?: ProjectLinkContext;
  entityLinks?: EntityLinkContext;
  taskLinks?: { workspaceId: string; load: (id: string) => Promise<TaskLinkTitle | null> };
};

/**
 * Everything the reader needs to turn [[Page]] / ![[Page]] into links: the pages it
 * may see (keyed by id and by lowercase title), how to link to one, and the bodies of
 * the pages embedded in this document.
 */
export type PageContext = {
  lookup: Record<string, PageRefEntry>;
  // prefix for a page URL, e.g. "/<workspace>/docs/" — kept as data so the context
  // can cross the server/client boundary
  base: string;
  embeds?: Record<string, string>;
  // Set where a page is better read beside the current one (a project Overview, a
  // document open in the split pane) than on its own tab: the reference becomes a
  // button that opens the page there instead of navigating away.
  onOpen?: (id: string) => void;
};

function findPage(ctx: PageContext | undefined, title: string, id?: string) {
  if (!ctx) return null;
  return (id ? ctx.lookup[id] : undefined) ?? ctx.lookup[title.trim().toLowerCase()] ?? null;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function formatWebLabel(href: string): string {
  try {
    const url = new URL(href);
    const host = url.hostname.replace(/^www\./i, "");
    const rawPath = url.pathname.replace(/\/+$/, "");
    if (!rawPath || rawPath === "/") return host;
    const compact = `${host}${rawPath}`;
    return compact.length > 44 ? `${compact.slice(0, 42)}…` : compact;
  } catch {
    return href.length > 44 ? `${href.slice(0, 42)}…` : href;
  }
}

function MinimalDocRef({
  target,
  ctx,
  label,
  href,
}: {
  target: PageRefEntry;
  ctx?: PageContext;
  label?: string;
  href?: string;
}) {
  const text = label || target.title;
  const inner = (
    <>
      <span className="tc-ref-ico" aria-hidden>
        <FileText size={12.5} />
      </span>
      <span className="break-words">{text}</span>
    </>
  );
  if (ctx?.onOpen) {
    return (
      <button
        type="button"
        data-ref-kind="doc"
        data-page-ref={target.id}
        title={text}
        onClick={(event) => {
          event.stopPropagation();
          ctx.onOpen?.(target.id);
        }}
        className="tc-ref"
      >
        {inner}
      </button>
    );
  }
  const to = href ?? (ctx ? `${ctx.base}${target.id}` : `/${target.id}`);
  return (
    <Link
      href={to}
      data-ref-kind="doc"
      data-page-ref={target.id}
      title={text}
      onClick={(event) => event.stopPropagation()}
      className="tc-ref"
    >
      {inner}
    </Link>
  );
}

function MinimalProjectRef({
  href,
  projectId,
  label,
  project,
}: {
  href: string;
  projectId: string;
  label: string;
  project?: ProjectLinkEntry;
}) {
  const text = label || project?.name || projectId;
  return (
    <Link
      href={href}
      data-ref-kind="project"
      data-project-ref={projectId}
      title={text}
      onClick={(event) => event.stopPropagation()}
      className="tc-ref"
    >
      <span className="tc-ref-ico" aria-hidden>
        {project ? <ProjectIcon color={project.color} icon={project.icon} size={12.5} /> : <Folder size={12.5} />}
      </span>
      <span className="break-words">{text}</span>
    </Link>
  );
}

function MinimalInternalTaskRef({
  href,
  issueId,
  label,
  canOpenById,
  ctx,
}: {
  href: string;
  issueId: string;
  label: string;
  canOpenById: boolean;
  ctx?: IssueContext;
}) {
  const text = label || issueId;
  const inner = (
    <>
      <span className="tc-ref-ico" aria-hidden>
        <PriorityIcon priority={0} size={12} />
      </span>
      <span className="break-words">{text}</span>
    </>
  );
  if (canOpenById && ctx?.onOpen) {
    return (
      <button
        type="button"
        data-ref-kind="task"
        data-issue-ref={issueId}
        title={text}
        onClick={(event) => {
          event.stopPropagation();
          ctx.onOpen?.(issueId);
        }}
        className="tc-ref"
      >
        {inner}
      </button>
    );
  }
  return (
    <Link
      href={href}
      data-ref-kind="task"
      data-issue-ref={issueId}
      title={text}
      onClick={(event) => event.stopPropagation()}
      className="tc-ref"
    >
      {inner}
    </Link>
  );
}

function MinimalWebRef({ href, label }: { href: string; label?: string }) {
  const text = label && label !== href ? label : formatWebLabel(href);
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      data-ref-kind="web"
      title={href}
      onClick={(event) => event.stopPropagation()}
      className="tc-ref"
    >
      <span className="tc-ref-ico" aria-hidden>
        <Globe size={12.5} />
      </span>
      <span className="break-words">{text}</span>
      <span className="tc-ref-ext" aria-hidden>
        <ArrowUpRight size={10} />
      </span>
    </a>
  );
}

function MinimalArtifactRef({ entry, ctx }: { entry: ArtifactRefEntry; ctx?: ArtifactContext }) {
  return (
    <a
      href={entry.downloadUrl}
      target="_blank"
      rel="noopener noreferrer"
      data-ref-kind="artifact"
      data-artifact-ref={entry.id}
      title={entry.name}
      onClick={(event) => {
        event.stopPropagation();
        if (ctx?.onOpen) {
          event.preventDefault();
          ctx.onOpen(entry);
        }
      }}
      className="tc-ref"
    >
      <span className="tc-ref-ico" aria-hidden>
        <Package size={12.5} />
      </span>
      <span className="break-words">{entry.name}</span>
    </a>
  );
}

function MinimalTaskRef({ entry, ctx, showTitle = false }: { entry: IssueRefEntry; ctx?: IssueContext; showTitle?: boolean }) {
  const inner = (
    <>
      <span className="tc-ref-ico" aria-hidden>
        <PriorityIcon priority={entry.priority} size={12} />
      </span>
      <span className="font-mono text-[0.88em] font-normal tabular-nums text-faint">{entry.identifier}</span>
      {showTitle && entry.title && <span className="break-words">{entry.title}</span>}
    </>
  );
  if (ctx?.onOpen) {
    return (
      <button
        type="button"
        data-ref-kind="task"
        data-issue-ref={entry.id}
        title={`${entry.identifier} ${entry.title}`.trim()}
        onClick={(event) => {
          event.stopPropagation();
          ctx.onOpen?.(entry.id);
        }}
        className="tc-ref"
      >
        {inner}
      </button>
    );
  }
  return (
    <span data-ref-kind="task" data-issue-ref={entry.id} title={`${entry.identifier} ${entry.title}`.trim()} className="tc-ref cursor-default">
      {inner}
    </span>
  );
}

type AutoRefIndex = {
  regex: RegExp | null;
  artifactsByLower: Map<string, ArtifactRefEntry>;
  pagesByLower: Map<string, PageRefEntry>;
  issuesByUpper: Map<string, IssueRefEntry>;
};

function buildAutoRefIndex(
  pages?: PageContext,
  issues?: IssueContext,
  artifacts?: ArtifactContext
): AutoRefIndex {
  const artifactsByLower = new Map<string, ArtifactRefEntry>();
  const pagesByLower = new Map<string, PageRefEntry>();
  const issuesByUpper = new Map<string, IssueRefEntry>();
  const tokens: string[] = [];
  const seenTokens = new Set<string>();

  const addToken = (raw: string) => {
    const k = raw.toLowerCase();
    if (seenTokens.has(k)) return;
    seenTokens.add(k);
    tokens.push(raw);
  };

  if (artifacts) {
    for (const entry of Object.values(artifacts.lookup)) {
      const name = entry.name.trim();
      if (name.length < 3) continue;
      const lower = name.toLowerCase();
      if (!artifactsByLower.has(lower)) {
        artifactsByLower.set(lower, entry);
        addToken(name);
      }
    }
  }
  if (pages) {
    for (const entry of Object.values(pages.lookup)) {
      const title = entry.title.trim();
      // Require >= 3 chars (or >= 4 for pure ASCII) so ordinary words never false-match.
      const isAsciiOnly = /^[\x00-\x7F]+$/.test(title);
      if (title.length < (isAsciiOnly ? 4 : 3) || title.length > 80) continue;
      const lower = title.toLowerCase();
      if (!pagesByLower.has(lower) && !artifactsByLower.has(lower)) {
        pagesByLower.set(lower, entry);
        addToken(title);
      }
    }
  }
  if (issues) {
    for (const entry of Object.values(issues.lookup)) {
      const ident = entry.identifier.trim().toUpperCase();
      if (!/^[A-Z][A-Z0-9]{1,11}-\d+$/.test(ident)) continue;
      if (!issuesByUpper.has(ident)) {
        issuesByUpper.set(ident, entry);
        addToken(`#${ident}`);
        addToken(ident);
      }
    }
  }

  // Always match raw http(s) URLs in chat/thinking prose even when no local entities exist.
  tokens.sort((a, b) => b.length - a.length);
  const parts: string[] = ["https?:\\/\\/[^\\s<>()\\[\\]{}\"'，。；！？、]+"];
  for (const token of tokens.slice(0, 140)) {
    const escaped = escapeRegex(token);
    if (/^[#]?[A-Za-z0-9_-]+$/.test(token)) {
      parts.push(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`);
    } else {
      parts.push(escaped);
    }
  }
  return {
    regex: new RegExp(parts.join("|"), "gi"),
    artifactsByLower,
    pagesByLower,
    issuesByUpper,
  };
}

function matchArtifactUrl(href: string, artifacts?: ArtifactContext): ArtifactRefEntry | null {
  const m = /\/api\/files\/artifacts\/([A-Za-z0-9_-]+)/.exec(href);
  if (!m) return null;
  const id = m[1]!;
  return artifacts?.lookup[id] ?? { id, name: "产出文件", downloadUrl: `/api/files/artifacts/${id}` };
}

function matchDocUrl(href: string, pages?: PageContext): PageRefEntry | null {
  if (!pages) return null;
  const m = /\/docs\/([A-Za-z0-9_-]+)(?:[?#].*)?$/.exec(href);
  if (!m) return null;
  return pages.lookup[m[1]!] ?? null;
}

type InternalLinkMatch =
  | { kind: "doc"; id: string }
  | { kind: "task"; id: string; byId: boolean }
  | { kind: "project"; id: string }
  | { kind: "other" };

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseInternalLink(href: string, pages?: PageContext): InternalLinkMatch | null {
  const trimmed = href.trim();
  let pathname = "";
  let search = "";
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    const hashIdx = trimmed.indexOf("#");
    const noHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
    const queryIdx = noHash.indexOf("?");
    pathname = queryIdx >= 0 ? noHash.slice(0, queryIdx) : noHash;
    search = queryIdx >= 0 ? noHash.slice(queryIdx + 1) : "";
  } else if (/^https?:\/\//i.test(trimmed) && pages?.base && pages.base.startsWith("/")) {
    try {
      const url = new URL(trimmed);
      const wsPrefix = pages.base.replace(/\/docs\/?$/, "");
      if (wsPrefix && (url.pathname === wsPrefix || url.pathname.startsWith(`${wsPrefix}/`))) {
        pathname = url.pathname;
        search = url.search.replace(/^\?/, "");
      } else {
        return null;
      }
    } catch {
      return null;
    }
  } else {
    return null;
  }

  const docMatch = /^\/[^/]+\/docs\/([^/?#]+)/.exec(pathname);
  if (docMatch) return { kind: "doc", id: decodeSafe(docMatch[1]!) };
  const projectMatch = /^\/[^/]+\/projects\/([^/?#]+)/.exec(pathname);
  if (projectMatch) return { kind: "project", id: decodeSafe(projectMatch[1]!) };
  const issuePathMatch = /^\/[^/]+\/issue\/([^/?#]+)/.exec(pathname);
  if (issuePathMatch) return { kind: "task", id: decodeSafe(issuePathMatch[1]!), byId: false };
  if (search) {
    const params = new URLSearchParams(search);
    const issueParam = params.get("issue");
    if (issueParam) return { kind: "task", id: issueParam, byId: true };
    const docParam = params.get("doc");
    if (docParam) return { kind: "doc", id: docParam };
  }
  return { kind: "other" };
}

function findIssueByIdOrIdentifier(idOrIdent: string, issues?: IssueContext): IssueRefEntry | null {
  if (!issues) return null;
  if (issues.lookup[idOrIdent]) return issues.lookup[idOrIdent]!;
  const upper = idOrIdent.trim().toUpperCase();
  return Object.values(issues.lookup).find((it) => it.identifier.toUpperCase() === upper) ?? null;
}

function renderAutoRichText(
  text: string,
  key: string,
  autoRefs: AutoRefIndex,
  pages?: PageContext,
  issues?: IssueContext,
  artifacts?: ArtifactContext
): ReactNode {
  if (!autoRefs.regex || !text) return renderMentions(text, key);
  autoRefs.regex.lastIndex = 0;
  const out: ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(autoRefs.regex)) {
    const start = match.index;
    const raw = match[0];
    if (start > end) out.push(renderMentions(text.slice(end, start), `${key}-t${end}`));
    const lower = raw.toLowerCase();
    const upper = raw.replace(/^#/, "").toUpperCase();
    if (/^https?:\/\//i.test(raw)) {
      const href = raw.replace(/[.,;!?]+$/, "");
      const artifactHit = matchArtifactUrl(href, artifacts);
      const docHit = matchDocUrl(href, pages);
      const internalHit = parseInternalLink(href, pages);
      if (artifactHit) {
        out.push(<MinimalArtifactRef key={`${key}-a${start}`} entry={artifactHit} ctx={artifacts} />);
      } else if (docHit && pages) {
        out.push(<MinimalDocRef key={`${key}-d${start}`} target={docHit} ctx={pages} href={href} />);
      } else if (internalHit?.kind === "doc") {
        const target = pages?.lookup[internalHit.id] ?? { id: internalHit.id, title: internalHit.id, icon: null };
        out.push(<MinimalDocRef key={`${key}-di${start}`} target={target} ctx={pages} href={href} />);
      } else if (internalHit?.kind === "task") {
        const iss = findIssueByIdOrIdentifier(internalHit.id, issues);
        out.push(
          iss ? (
            <MinimalTaskRef key={`${key}-ti${start}`} entry={iss} ctx={issues} showTitle />
          ) : (
            <MinimalInternalTaskRef
              key={`${key}-ti${start}`}
              href={href}
              issueId={internalHit.id}
              label={internalHit.id}
              canOpenById={internalHit.byId}
              ctx={issues}
            />
          )
        );
      } else if (internalHit?.kind === "project") {
        const proj = issues?.projectLinks?.lookup.get(internalHit.id);
        out.push(
          <MinimalProjectRef
            key={`${key}-pi${start}`}
            href={href}
            projectId={internalHit.id}
            label={proj?.name ?? internalHit.id}
            project={proj}
          />
        );
      } else {
        out.push(<MinimalWebRef key={`${key}-w${start}`} href={href} />);
      }
      end = start + href.length;
      continue;
    }
    const art = autoRefs.artifactsByLower.get(lower);
    if (art) {
      out.push(<MinimalArtifactRef key={`${key}-af${start}`} entry={art} ctx={artifacts} />);
      end = start + raw.length;
      continue;
    }
    const pg = autoRefs.pagesByLower.get(lower);
    if (pg && pages) {
      out.push(<MinimalDocRef key={`${key}-pg${start}`} target={pg} ctx={pages} />);
      end = start + raw.length;
      continue;
    }
    const iss = autoRefs.issuesByUpper.get(upper);
    if (iss) {
      out.push(<MinimalTaskRef key={`${key}-is${start}`} entry={iss} ctx={issues} />);
      end = start + raw.length;
      continue;
    }
    out.push(renderMentions(raw, `${key}-f${start}`));
    end = start + raw.length;
  }
  if (out.length === 0) return renderMentions(text, key);
  if (end < text.length) out.push(renderMentions(text.slice(end), `${key}-tail${end}`));
  return out;
}

function PageChip({
  target,
  ctx,
  className,
}: {
  target: PageRefEntry;
  ctx: PageContext;
  className?: string;
}) {
  const body = (
    <>
      {/* The icon is chrome: the stored Markdown only has the page title, so leaving
          it in the text flow would shift every passage after the chip. */}
      <span data-md-glyph className="shrink-0">{target.icon ?? <FileText size={14} className="inline align-[-2px] text-muted" />}</span>
      <span className="truncate underline decoration-border-strong underline-offset-2 hover:decoration-text">
        {target.title}
      </span>
    </>
  );
  const frame = `inline-flex max-w-full items-baseline gap-1 align-baseline text-text ${className ?? ""}`;
  if (ctx.onOpen) {
    return (
      <button
        type="button"
        onClick={(event) => {
          // The block underneath opens for editing on click; the chip opens the page.
          event.stopPropagation();
          ctx.onOpen?.(target.id);
        }}
        className={`${frame} cursor-pointer text-left`}
      >
        {body}
      </button>
    );
  }
  return (
    <Link href={`${ctx.base}${target.id}`} className={frame}>
      {body}
    </Link>
  );
}

// A page reference alone on its line is a subpage placed at this spot: it reads as the
// same row the page list draws, and moving that line is what moves the subpage.
export function PageRow({
  target,
  ctx,
  className,
}: {
  target: PageRefEntry;
  ctx: PageContext;
  className?: string;
}) {
  const body = (
    <>
      <span data-md-glyph className="shrink-0">{target.icon ?? <FileText size={14} className="inline align-[-2px] text-muted" />}</span>
      <span className="truncate underline decoration-border-strong underline-offset-2 hover:decoration-text">
        {target.title}
      </span>
    </>
  );
  const frame = `flex items-center gap-2 rounded px-1 text-body leading-relaxed text-text hover:bg-elevated/60 ${className ?? ""}`;
  if (ctx.onOpen) {
    return (
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          ctx.onOpen?.(target.id);
        }}
        className={`${frame} cursor-pointer text-left`}
      >
        {body}
      </button>
    );
  }
  return (
    <Link href={`${ctx.base}${target.id}`} className={frame}>
      {body}
    </Link>
  );
}

/** The single page reference of a line, when nothing else is on it. */
function lonePageRef(nodes: Inline[]): Extract<Inline, { type: "page" }> | null {
  let found: Extract<Inline, { type: "page" }> | null = null;
  for (const node of nodes) {
    if (node.type === "page") {
      if (found) return null;
      found = node;
    } else if (node.type !== "text" || node.text.trim() !== "") {
      return null;
    }
  }
  return found;
}

// Linear's inline issue reference: priority glyph, identifier, title, lifted off the
// page by a hairline border and a soft shadow rather than a filled chip.
export function IssueChip({
  issueId,
  fallback,
  ctx,
  decoration = false,
}: {
  issueId: string;
  fallback: string;
  ctx?: IssueContext;
  decoration?: boolean;
}) {
  const entry = ctx?.lookup[issueId];
  // A deleted task gives the sentence its words back. The reference stays in the
  // Markdown, so restoring the task from the Trash brings the chip back.
  const deletedTitle = ctx?.deleted?.[issueId];
  if (deletedTitle && !entry)
    return (
      // The id lets a selection here act on the reference itself: the title on screen
      // is not the markdown label, so a plain-text anchor would miss the source.
      <span data-issue-ref={issueId}>{deletedTitle}</span>
    );
  // Nothing resolves this id at all — purged from the Trash, or a task this reader
  // cannot see. An identifier-only chip would still look like a live task, so the
  // reference goes back to being the words that were typed.
  if (ctx && !entry) return <span data-issue-ref={issueId}>{fallback}</span>;
  const identifier = entry?.identifier ?? fallback;
  const title = entry?.title ?? "";
  const frame = TASK_CHIP_FRAME;
  const body = (
    <>
      <span className="shrink-0" aria-hidden>
        <PriorityIcon priority={entry?.priority ?? 0} size={12} />
      </span>
      <span className={title ? "shrink-0 font-mono text-meta font-normal tabular-nums text-muted" : "truncate font-mono text-meta tabular-nums"}>{identifier}</span>
      {/* Only the identifier is in the Markdown; the title is live context. */}
      {title && (
        <span data-md-glyph className="truncate">
          {title}
        </span>
      )}
    </>
  );
  if (!decoration && ctx?.onOpen) {
    return (
      <button
        type="button"
        title={title || identifier}
        data-draggable-task={ctx.draggableChips && entry ? issueId : undefined}
        draggable={Boolean(ctx.draggableChips && entry)}
        onClick={(event) => {
          // The block underneath opens for editing on click; the chip opens the task.
          event.stopPropagation();
          ctx.onOpen?.(issueId);
        }}
        className={`${frame} ${TASK_CHIP_HOVER} ${ctx.draggableChips && entry ? "cursor-grab active:cursor-grabbing" : ""}`}
      >
        {body}
      </button>
    );
  }
  return (
    <span title={title || identifier} className={frame}>
      {body}
    </span>
  );
}

export function ProjectReferenceChip({ project, workspaceId, draft = false }: {
  project: ProjectLinkEntry; workspaceId: string; draft?: boolean;
}) {
  return <Link data-project-reference={project.id} href={entityHref(workspaceId, { kind: "project", id: project.id })}
    tabIndex={draft ? -1 : undefined} title={project.name} prefetch={false}
    className={`${TASK_CHIP_FRAME} ${TASK_CHIP_HOVER}`}>
    <ProjectIcon color={project.color} icon={project.icon} size={14} />
    <span className="min-w-0 truncate">{project.name}</span>
  </Link>;
}

function TaskUrlChip({ href, issues, fallback }: {
  href: string;
  issues: IssueContext;
  fallback: ReactNode;
}) {
  const links = issues.taskLinks;
  const [task, setTask] = useState<TaskLinkTitle | null>(null);
  useEffect(() => {
    if (!links) return;
    const id = taskIdFromLink(href, links.workspaceId, location.origin);
    if (!id) return;
    let active = true;
    void links.load(id).then((next) => { if (active) setTask(next); });
    return () => { active = false; };
  }, [href, links]);
  const hasCurrentTask = task && links && typeof location !== "undefined" &&
    taskIdFromLink(href, links.workspaceId, location.origin) === task.id;
  if (!hasCurrentTask) return fallback;
  return <a data-task-description-link={task.id} href={href} title={task.title}
    className={`${TASK_CHIP_FRAME} ${TASK_CHIP_HOVER}`}
    onClick={(event) => {
      event.stopPropagation();
      if (!issues.onOpen || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      issues.onOpen(task.id);
    }}>
    <span className="shrink-0" aria-hidden><PriorityIcon priority={task.priority} size={12} /></span>
    <span className="shrink-0 font-mono text-meta font-normal tabular-nums text-muted">{task.identifier}</span>
    <span className="min-w-0 truncate">{task.title}</span>
  </a>;
}

export function EntityReferenceLink({ href, context, fallback, draft }: {
  href: string; context: EntityLinkContext; fallback: ReactNode; draft?: boolean;
}) {
  const [resolved, setResolved] = useState<{ href: string; context: EntityLinkContext; info: EntityLinkInfo } | null>(null);
  useEffect(() => {
    const target = resolveEntityHref(href, context, location.origin);
    if (!target) return;
    let live = true;
    void context.lookup(target).then((info) => {
      if (live && info?.kind === target.kind && info.id === target.id) setResolved({ href, context, info });
    });
    return () => { live = false; };
  }, [href, context]);
  if (resolved?.href !== href || resolved.context !== context) return fallback;
  const { info } = resolved;
  return <a href={href} data-entity-reference={info.id} data-entity-reference-kind={info.kind}
    data-task-description-link={info.kind === "task" ? info.id : undefined}
    data-project-reference={info.kind === "project" ? info.id : undefined}
    tabIndex={draft ? -1 : undefined} title={info.title}
    className={`${TASK_CHIP_FRAME} ${TASK_CHIP_HOVER}`}
    onClick={(event) => {
      event.stopPropagation();
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      context.open(info);
    }}>
    <span className="shrink-0" aria-hidden>
      {info.kind === "task" ? <PriorityIcon size={12} priority={info.priority ?? 0} />
        : info.kind === "project" ? <ProjectIcon size={14} icon={info.icon} color={info.color ?? "currentColor"} />
        : info.icon ?? <FileText size={13} />}
    </span>
    {info.identifier && <span className="shrink-0 font-mono text-meta font-normal tabular-nums text-muted">{info.identifier}</span>}
    <span className="min-w-0 truncate">{info.title}</span>
  </a>;
}

function renderPlainEntityLinks(text: string, key: string, issues: IssueContext): ReactNode {
  // Existing descriptions may contain a raw copied URL rather than a Markdown link.
  // Break only at whitespace or punctuation; exact matching and authorization happen below.
  const pattern = /https?:\/\/[^\s<>()\[\]{}"'，。；！？、]+/gi;
  const result: ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    const href = match[0].replace(/[.,;!?]+$/, "");
    if (start > end) result.push(renderMentions(text.slice(end, start), `${key}-plain-${end}`));
    const id = `${key}-link-${start}-${href}`;
    result.push(issues.entityLinks
      ? <EntityReferenceLink key={id} href={href} context={issues.entityLinks} fallback={href} />
      : <TaskUrlChip key={id} href={href} issues={issues} fallback={href} />);
    end = start + href.length;
  }
  if (!result.length) return renderMentions(text, key);
  if (end < text.length) result.push(renderMentions(text.slice(end), `${key}-plain-${end}`));
  return result;
}

// H-COLLAB-10: "@username" shows as a chip.
function renderMentions(text: string, key: string): ReactNode {
  const parts = splitMentions(text);
  if (parts.length === 1 && !parts[0].mention) return text;
  return parts.map((part, i) =>
    part.mention ? (
      <span
        key={`${key}-m${i}`}
        data-testid="mention-chip"
        className="rounded bg-elevated px-[3px] font-medium text-text"
      >
        {part.text}
      </span>
    ) : (
      part.text
    )
  );
}

function MissingPageRef({ title }: { title: string }) {
  const t = useT();
  return (
    <span
      data-page-ref-missing={title}
      title={t("This document is in the Trash or not available")}
      className="text-muted underline decoration-dashed decoration-border-strong underline-offset-2"
    >
      {title}
    </span>
  );
}

function renderInline(
  nodes: Inline[],
  keyPrefix: string,
  pages?: PageContext,
  issues?: IssueContext,
  prose?: boolean,
  artifacts?: ArtifactContext,
  preset: MarkdownPreset = "default",
  autoRefs?: AutoRefIndex
): ReactNode[] {
  const minimalRefs = preset === "chat" || preset === "thinking";
  return nodes.map((node, i) => {
    const key = `${keyPrefix}-${i}`;
    switch (node.type) {
      case "bold":
        return (
          <strong key={key} className="font-semibold">
            {node.text}
          </strong>
        );
      case "bolditalic":
        return (
          <strong key={key} className="font-semibold">
            <em>{node.text}</em>
          </strong>
        );
      case "italic":
        return (
          <em key={key}>{node.text}</em>
        );
      case "underline":
        return <u key={key}>{node.text}</u>;
      case "strike":
        return (
          <s key={key}>{node.text}</s>
        );
      case "code": {
        // In chat/thinking, if backticked text is an exact artifact, workspace doc, or task id,
        // promote it to a clickable Plan A minimal reference so users can open it in one click.
        if (minimalRefs && autoRefs) {
          const trimmed = node.text.trim();
          const lower = trimmed.toLowerCase();
          const upper = trimmed.replace(/^#/, "").toUpperCase();
          const art = autoRefs.artifactsByLower.get(lower);
          if (art) return <MinimalArtifactRef key={key} entry={art} ctx={artifacts} />;
          const pg = autoRefs.pagesByLower.get(lower);
          if (pg && pages) return <MinimalDocRef key={key} target={pg} ctx={pages} />;
          const iss = autoRefs.issuesByUpper.get(upper);
          if (iss) return <MinimalTaskRef key={key} entry={iss} ctx={issues} />;
        }
        return (
          <code
            key={key}
            className={
              minimalRefs
                ? "rounded-[4px] bg-surface px-[5px] py-[1px] font-mono text-[0.875em] [overflow-wrap:anywhere] text-text"
                : "rounded-[5px] border border-border-soft bg-surface px-[5px] py-[1px] font-mono text-[0.875em] [overflow-wrap:anywhere] text-text"
            }
          >
            {node.text}
          </code>
        );
      }
      case "color":
        return (
          <span key={key} style={{ color: node.color }}>
            {renderInline(node.children, key, pages, issues, prose, artifacts, preset, autoRefs)}
          </span>
        );
      case "link": {
        const linkedProject = node.href === node.text ? resolveProjectLink(node.href, issues?.projectLinks) : undefined;
        if (linkedProject && issues?.projectLinks)
          return <ProjectReferenceChip key={key} project={linkedProject} workspaceId={issues.projectLinks.workspaceId} />;
        const internal = parseInternalLink(node.href, pages);
        const customLabel = node.text && node.text !== node.href ? node.text : undefined;
        if (minimalRefs) {
          const artifactHit = matchArtifactUrl(node.href, artifacts);
          if (artifactHit) {
            return (
              <MinimalArtifactRef
                key={key}
                entry={customLabel ? { ...artifactHit, name: customLabel } : artifactHit}
                ctx={artifacts}
              />
            );
          }
          const docHit = matchDocUrl(node.href, pages);
          if (docHit && pages) {
            return <MinimalDocRef key={key} target={docHit} ctx={pages} label={customLabel} href={node.href} />;
          }
          if (internal?.kind === "doc") {
            const target = pages?.lookup[internal.id] ?? { id: internal.id, title: customLabel ?? internal.id, icon: null };
            return <MinimalDocRef key={key} target={target} ctx={pages} label={customLabel} href={node.href} />;
          }
          if (internal?.kind === "task") {
            const issueHit = findIssueByIdOrIdentifier(internal.id, issues);
            if (issueHit) {
              return <MinimalTaskRef key={key} entry={issueHit} ctx={issues} showTitle />;
            }
            return (
              <MinimalInternalTaskRef
                key={key}
                href={node.href}
                issueId={internal.id}
                label={customLabel ?? internal.id}
                canOpenById={internal.byId}
                ctx={issues}
              />
            );
          }
          if (internal?.kind === "project") {
            const proj = issues?.projectLinks?.lookup.get(internal.id);
            return (
              <MinimalProjectRef
                key={key}
                href={node.href}
                projectId={internal.id}
                label={customLabel ?? proj?.name ?? internal.id}
                project={proj}
              />
            );
          }
          if (internal) {
            return (
              <Link
                key={key}
                href={node.href}
                title={customLabel ?? node.href}
                onClick={(event) => event.stopPropagation()}
                className="tc-ref"
              >
                <span className="break-words">{customLabel ?? node.href}</span>
              </Link>
            );
          }
          return <MinimalWebRef key={key} href={node.href} label={node.text} />;
        }
        if (node.href !== node.text && internal?.kind === "doc") {
          const target = pages?.lookup[internal.id] ?? { id: internal.id, title: node.text, icon: null };
          return <MinimalDocRef key={key} target={target} ctx={pages} label={node.text} href={node.href} />;
        }
        const link = internal ? (
          <Link key={key} href={node.href}
            className="text-accent underline decoration-accent/40 underline-offset-2 [overflow-wrap:anywhere] hover:decoration-accent">
            {node.text}
          </Link>
        ) : (
          <a key={key} href={node.href} target="_blank" rel="noopener noreferrer"
            className="text-accent underline decoration-accent/40 underline-offset-2 [overflow-wrap:anywhere] hover:decoration-accent">
            {node.text}
          </a>
        );
        if (node.href !== node.text) return link;
        if (issues?.entityLinks) return <EntityReferenceLink key={key} href={node.href} context={issues.entityLinks} fallback={link} />;
        return issues?.taskLinks
          ? <TaskUrlChip key={`${key}-${node.href}`} href={node.href} issues={issues} fallback={link} />
          : link;
      }
      case "page": {
        const target = findPage(pages, node.text, node.pageId);
        if (!target || !pages) {
          return <MissingPageRef key={key} title={node.text} />;
        }
        return minimalRefs ? <MinimalDocRef key={key} target={target} ctx={pages} /> : <PageChip key={key} target={target} ctx={pages} />;
      }
      case "issue": {
        if (minimalRefs && issues) {
          const entry = issues.lookup[node.issueId] ?? Object.values(issues.lookup).find((it) => it.identifier.toUpperCase() === node.text.replace(/^#/, "").toUpperCase());
          if (entry) return <MinimalTaskRef key={key} entry={entry} ctx={issues} showTitle />;
        }
        if (issues?.taskLinks && !issues.lookup[node.issueId]) {
          const href = entityHref(issues.taskLinks.workspaceId, { kind: "task", id: node.issueId });
          return <TaskUrlChip key={`${key}-${href}`} href={href} issues={issues} fallback={node.text} />;
        }
        return <IssueChip key={key} issueId={node.issueId} fallback={node.text} ctx={issues} />;
      }
      default:
        if (minimalRefs && autoRefs) {
          return renderAutoRichText(node.text, key, autoRefs, pages, issues, artifacts);
        }
        return issues && (issues.entityLinks || issues.taskLinks) ? renderPlainEntityLinks(node.text, key, issues) : renderMentions(node.text, key);
    }
  });
}

// Notion's code block: the fence's language rides on a header bar with the options, copy
// and collapse controls. They are always visible — a control that only appears on hover
// reads as a control that vanished the moment you click into the block.

function CodeBlock({
  block,
  onLangChange,
  collapsed: controlledCollapsed,
  onToggleCollapsed,
  preset = "default",
}: {
  block: Extract<Block, { kind: "code" }>;
  onLangChange?: (lang: string) => void;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  preset?: MarkdownPreset;
}) {
  const [localCollapsed, setCollapsed] = useState(false);
  const collapsed = controlledCollapsed ?? localCollapsed;
  const showNumbers = useLineNumbers();
  const tokens = useMemo(() => tokenize(block.body, block.lang), [block.body, block.lang]);
  const lines = useMemo(() => splitTokensByLine(tokens), [tokens]);
  return (
    <div data-code-folded={collapsed ? "" : undefined} className={codeCardFrame(collapsed)}>
      <CodeCardToolbar code={block.body} lang={block.lang} collapsed={collapsed}
        onLanguageChange={onLangChange} onToggle={onToggleCollapsed ?? (() => setCollapsed((value) => !value))} />
      {collapsed && <CodeFoldPreview code={block.body} lang={block.lang} />}
      {!collapsed && (
        // Soft-wrap like the open line's textarea: a long line takes as many rows as the
        // column gives it, so finishing an edit never re-flows the code.
        <pre className={`overflow-x-auto whitespace-pre-wrap break-words rounded-b-lg p-3 font-mono ${preset === "thinking" ? "text-meta" : "text-small"} leading-relaxed text-text`}>
          {showNumbers ? (
            <code className="block">
              {block.body.split("\n").map((line, i) => (
                // The gutter is skipped by text selection, so dragging across the block
                // copies the code and not the numbers.
                <span key={i} className="flex">
                  <span
                    aria-hidden
                    className="flex w-10 shrink-0 select-none justify-end pr-4 text-right tabular-nums text-faint"
                  >
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                    {line ? <CodeTokens tokens={lines[i] ?? []} /> : " "}
                  </span>
                </span>
              ))}
            </code>
          ) : (
            <code>
              {/* One block per source line, so a blank line at the end keeps its row
                  (same as the gutter layout and the open textarea). */}
              {block.body.split("\n").map((line, i) => (
                <span key={i} className="block whitespace-pre-wrap break-words">
                  {line ? <CodeTokens tokens={lines[i] ?? []} /> : " "}
                </span>
              ))}
            </code>
          )}
        </pre>
      )}
    </div>
  );
}

export function MarkdownBlock({
  block,
  onToggleTodo,
  onCodeLangChange,
  codeCollapsed,
  onToggleCodeCollapsed,
  pages,
  issues,
  artifacts,
  storageKey,
  listStart,
  leadTitle,
  prose,
  preset = "default",
  autoRefs,
  paragraphSpacing,
  itemSpacing,
  standaloneBulletLevel,
  preserveStandaloneBulletShape,
}: {
  block: Block;
  onToggleTodo?: (itemIndex: number, checked: boolean) => void;
  /** Makes the code header's language a picker; receives the language it wrote. */
  onCodeLangChange?: (lang: string) => void;
  codeCollapsed?: boolean;
  onToggleCodeCollapsed?: () => void;
  pages?: PageContext;
  issues?: IssueContext;
  artifacts?: ArtifactContext;
  storageKey?: string;
  /** Number of items before this list's first item, for a list drawn one item at a time. */
  listStart?: number;
  leadTitle?: boolean;
  /** Reading prose preset (15px / 1.68 airy weight, 13px inline code) for chat & comments. */
  prose?: boolean;
  /** Chat (14px / 1.7 + quiet headings + Plan A refs) or thinking (13px / 1.65 + Plan A refs). */
  preset?: MarkdownPreset;
  autoRefs?: AutoRefIndex;
  paragraphSpacing?: ParagraphSpacing;
  itemSpacing?: Array<ParagraphSpacing | undefined>;
  standaloneBulletLevel?: number;
  preserveStandaloneBulletShape?: boolean;
}) {
  const t = useT();
  const dailyPaperFigure = useContext(DailyPaperFigureContext);
  const inline = (nodes: Inline[], keyPrefix: string) =>
    renderInline(nodes, keyPrefix, pages, issues, prose, artifacts, preset, autoRefs);
  const isAiry = prose || preset === "chat";
  const bodySize =
    preset === "thinking"
      ? "text-small leading-[1.65]"
      : preset === "chat"
        ? "text-prose leading-[1.65]"
        : prose
          ? "text-prose"
          : "text-body leading-relaxed";
  switch (block.kind) {
    case "heading": {
      const h4Size =
        preset === "thinking"
          ? "text-small leading-[1.42]"
          : preset === "chat"
            ? "text-prose leading-[1.42]"
            : prose
              ? "text-prose leading-[1.42]"
              : "text-body leading-[1.45]";
      const size = leadTitle && block.level === 1
        ? "text-display"
        : preset === "thinking"
          ? ["text-body leading-[1.4]", "text-small leading-[1.42]", "text-small leading-[1.42]", h4Size, h4Size, h4Size][block.level - 1]
          : preset === "chat"
            ? ["text-title", "text-lead leading-[1.38]", "text-prose leading-[1.4]", h4Size, h4Size, h4Size][block.level - 1]
            : ["text-heading", "text-title", "text-lead leading-[1.38]", h4Size, h4Size, h4Size][block.level - 1];
      // Asymmetric proximity: more space above than below so every level anchors to what follows.
      const rhythm =
        preset === "thinking"
          ? ["mt-3 mb-1", "mt-2.5 mb-1", "mt-2 mb-1", "mt-2 mb-0.5", "mt-2 mb-0.5", "mt-2 mb-0.5"][block.level - 1]
          : preset === "chat"
            ? ["mt-6 mb-2", "mt-5 mb-2", "mt-[18px] mb-1.5", "mt-[18px] mb-1.5", "mt-[18px] mb-1.5", "mt-[18px] mb-1.5"][block.level - 1]
            : prose
              ? ["mt-7 mb-2", "mt-6 mb-2", "mt-5 mb-2", "mt-[22px] mb-1.5", "mt-[22px] mb-1.5", "mt-[22px] mb-1.5"][block.level - 1]
              : ["mt-7 mb-1.5", "mt-6 mb-1.5", "mt-5 mb-1.5", "mt-5 mb-1", "mt-5 mb-1", "mt-5 mb-1"][block.level - 1];
      const Tag = (`h${block.level}` as unknown) as "h1";
      return (
        <Tag
          data-overview-spaced={paragraphSpacing ? "" : undefined}
          className={`${size} ${rhythm} min-h-[1lh] whitespace-pre-wrap font-semibold first:mt-0`}
          style={{ marginLeft: block.depth * 20, ...paragraphSpacingVariables(paragraphSpacing) }}
        >
          {inline(block.text, "h")}
        </Tag>
      );
    }
    case "toggle":
      return (
        <details className="my-2 rounded-md border border-border px-3 py-2" open={block.open}>
          <summary className={`cursor-pointer font-medium ${bodySize}`}>{inline(block.summary, "sum")}</summary>
          {block.body.length > 0 && (
            <div className="mt-2 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
              {block.body.map((child, i) => (
                <MarkdownBlock key={i} block={child} pages={pages} issues={issues} artifacts={artifacts} prose={prose} preset={preset} autoRefs={autoRefs} />
              ))}
            </div>
          )}
        </details>
      );
    case "callout":
      return (
        <aside className={`my-2 rounded-lg border border-border-soft bg-surface px-3.5 py-2.5 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 ${bodySize}`}>
          {block.body.map((child, i) => (
            <MarkdownBlock key={i} block={child} pages={pages} issues={issues} artifacts={artifacts} prose={prose} preset={preset} autoRefs={autoRefs} />
          ))}
        </aside>
      );
    case "quote":
      return (
        <blockquote
          className="my-2 border-l-2 border-border-strong pl-3 text-muted"
          style={{ marginLeft: block.depth * 20 }}
        >
          {block.lines.map((line, i) => (
            <p key={i} className={`whitespace-pre-wrap ${bodySize}`}>
              {inline(line, `q${i}`)}
            </p>
          ))}
        </blockquote>
      );
    case "list": {
      // Markers are drawn here rather than by the browser: a native ::marker hangs off
      // the list container, so an indented item's dot stays at the article's left edge
      // while its text moves right. Drawing the dot in the item's own gutter keeps it
      // attached to the indent — the same geometry the editor uses while typing.
      const markerLevels = preserveStandaloneBulletShape && !block.ordered
        ? bulletMarkerLevels(block.items.map((item) => item.depth)) : undefined;
      const items = block.items.map((item, i) => (
        <li
          key={i}
          data-overview-spaced={itemSpacing?.[i] ? "" : undefined}
          style={{ marginLeft: item.depth * 20, ...paragraphSpacingVariables(itemSpacing?.[i]) }}
          className="flex list-none items-start gap-2"
        >
          <span
            aria-hidden
            data-md-glyph
            data-md-bullet-depth={block.ordered ? undefined : (markerLevels?.[i] ?? (i === 0 ? standaloneBulletLevel : undefined) ?? Math.min(item.depth, 3))}
            className={`flex ${preset === "default" && !prose ? "min-h-[24px] " : ""}w-4 shrink-0 select-none ${bodySize} ${
              block.ordered ? "justify-end tabular-nums text-muted" : "justify-start text-faint"
            }`}
          >
            {block.ordered ? `${(listStart ?? 0) + i + 1}.` : "•"}
          </span>
          <span className="min-w-0 flex-1 whitespace-pre-wrap">{inline(item.text, `l${i}`)}</span>
        </li>
      ));
      const listMargin = isAiry ? "my-2.5 space-y-1" : "my-1.5 space-y-1";
      return block.ordered ? (
        <ol className={`${listMargin} ${bodySize}`}>{items}</ol>
      ) : (
        <ul data-md-unordered className={`${listMargin} ${bodySize}`}>{items}</ul>
      );
    }
    case "todo":
      return (
        <div className={isAiry ? "my-2.5 space-y-1" : "my-1.5 space-y-1"}>
          {block.items.map((item, i) => (
            <div
              key={i}
              className={`flex items-start gap-2 ${bodySize}`}
              style={{ marginLeft: item.depth * 20 }}
            >
              <span data-md-glyph className={`flex w-4 shrink-0 justify-start ${isAiry ? "pt-[5px]" : "pt-[3px]"}`}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={item.checked}
                  aria-label={item.checked ? t("Mark as not done") : t("Mark as done")}
                  // Without a handler the box is just how the block looks while you edit it.
                  disabled={!onToggleTodo}
                  onClick={(event) => {
                    // Ticking the box is not a request to edit the line.
                    event.stopPropagation();
                    onToggleTodo?.(i, !item.checked);
                  }}
                  className={`flex h-3.5 w-3.5 items-center justify-center rounded border text-caption ${
                    item.checked ? "border-control-accent bg-control-accent text-white" : "border-border-strong bg-bg"
                  } ${onToggleTodo ? "cursor-pointer transition-colors hover:border-border-strong" : ""}`}
                >
                  {item.checked ? "✓" : ""}
                </button>
              </span>
              <span className={`min-w-0 flex-1 whitespace-pre-wrap ${item.checked ? "text-faint line-through" : ""}`}>
                {inline(item.text, `t${i}`)}
              </span>
            </div>
          ))}
        </div>
      );
    case "code":
      return <CodeBlock block={block} onLangChange={onCodeLangChange} collapsed={codeCollapsed} onToggleCollapsed={onToggleCodeCollapsed} preset={preset} />;
    case "divider":
      return <hr className="my-4 border-border" />;
    case "image":
      return (
        <figure className="my-3" style={{ marginLeft: block.depth * 20 }}>
          {dailyPaperFigure ? <DailyPaperFigure src={block.src} alt={block.alt} /> : <SafeImage
            src={block.src}
            alt={block.alt}
            loading="lazy"
            referrerPolicy="no-referrer"
            className="max-h-[520px] max-w-full rounded-lg border border-border bg-elevated object-contain"
          />}
          {/* A pasted screenshot's alt is its file name ("image.png"); that is not a caption. */}
          {block.alt && !/^[^\s/]+\.(png|jpe?g|gif|webp|heic|bmp|svg)$/i.test(block.alt.trim()) && (
            <figcaption className="mt-1 text-small text-faint">{block.alt}</figcaption>
          )}
        </figure>
      );
    case "table":
      return <TableBlock block={block} pages={pages} issues={issues} artifacts={artifacts} preset={preset} autoRefs={autoRefs} storageKey={storageKey} />;
    case "embed": {
      const target = findPage(pages, block.text, block.pageId);
      const body = target && pages?.embeds ? pages.embeds[target.id] : undefined;
      return (
        <div className="my-3" style={{ marginLeft: block.depth * 20 }}>
          <div className={`flex items-center gap-1.5 ${bodySize}`}>
            {target && pages ? (
              <PageChip target={target} ctx={pages} className="font-medium text-muted" />
            ) : (
              <span className="text-faint">Missing page: {block.text}</span>
            )}
          </div>
          {target && body !== undefined && (
            <div className="mt-1.5 rounded-lg border border-border bg-surface/50 px-3 py-2">
              {body.trim() ? (
                <Markdown
                  source={body}
                  pages={pages ? { ...pages, embeds: {} } : undefined}
                  issues={issues}
                  artifacts={artifacts}
                  prose={prose}
                  preset={preset}
                  storageId={target ? `doc:${target.id}` : undefined}
                />
              ) : (
                <p className="text-small text-faint">{t("This page is empty.")}</p>
              )}
            </div>
          )}
        </div>
      );
    }
    default: {
      if (block.lines.every((line) => line.length === 0)) {
        // A blank line the author left on purpose keeps the height the editor gives it,
        // so the rendered document and the one being edited occupy the same space.
        return <div className={prose ? "my-2 min-h-[24px]" : "my-1.5 min-h-[22px]"} aria-hidden />;
      }
      const lone = block.lines.length === 1 ? lonePageRef(block.lines[0]) : null;
      const target = lone ? findPage(pages, lone.text, lone.pageId) : null;
      if (target && pages) {
        // A line that is only a page reference keeps the page's own line height, so
        // placing a subpage in the text never changes the geometry of the passage
        // around it when the editor swaps between source and rendered text.
        return (
          <div className="my-1.5" style={{ marginLeft: block.depth * 20 }}>
            <PageRow target={target} ctx={pages} />
          </div>
        );
      }
      if (leadTitle && block.lines.length === 1) {
        return <h1 className="mb-1.5 whitespace-pre-wrap text-display font-semibold">{inline(block.lines[0], "lead")}</h1>;
      }
      return (
        <p
          data-md-paragraph
          data-overview-spaced={paragraphSpacing ? "" : undefined}
          className={`${isAiry ? "my-3" : "my-2"} whitespace-pre-wrap ${bodySize}`}
          style={{ marginLeft: block.depth * 20, ...paragraphSpacingVariables(paragraphSpacing) }}
        >
          {block.lines.map((line, i) => (
            <span key={i}>
              {inline(line, `p${i}`)}
              {i < block.lines.length - 1 ? "\n" : ""}
            </span>
          ))}
        </p>
      );
    }
  }
}

type TableLayout = { c: number[]; r: Record<number, number> };

function readTableLayout(key: string, cols: number): TableLayout | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TableLayout;
    if (!Array.isArray(parsed.c) || parsed.c.length !== cols) return null;
    if (!parsed.c.every((n) => Number.isFinite(n) && n > 0)) return null;
    return { c: parsed.c, r: parsed.r ?? {} };
  } catch {
    return null;
  }
}

// Widths and row heights are owned outside React state so the measuring pass can
// publish them without a setState-inside-an-effect.
function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const EMPTY_HEIGHTS: Record<number, number> = {};
const EMPTY_BOTTOMS: number[] = [];

const MIN_COL_PCT = 6;

// Notion-style table: the lines between columns and rows are draggable. Widths are
// relative (the table always fills its column, neighbours trade pixels); heights are
// per-row minimums. Both live in localStorage per document + table, never in the
// Markdown source, so the stored format the importer and API see stays untouched.
function TableBlock({
  block,
  pages,
  issues,
  artifacts,
  preset = "default",
  autoRefs,
  storageKey,
}: {
  block: Extract<Block, { kind: "table" }>;
  pages?: PageContext;
  issues?: IssueContext;
  artifacts?: ArtifactContext;
  preset?: MarkdownPreset;
  autoRefs?: AutoRefIndex;
  storageKey?: string;
}) {
  const t = useT();
  const cols = block.header.length;
  const [layoutStore] = useState(() => createStore<TableLayout | null>(null));
  const [bottomsStore] = useState(() => createStore<number[]>(EMPTY_BOTTOMS));
  const layout = useSyncExternalStore(layoutStore.subscribe, layoutStore.get, () => null);
  const rowBottoms = useSyncExternalStore(
    bottomsStore.subscribe,
    bottomsStore.get,
    () => EMPTY_BOTTOMS
  );
  const [dragging, setDragging] = useState<{ kind: "col" | "row"; index: number } | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const keyRef = useRef<string | null>(null);

  const widths = layout?.c ?? null;
  const heights = layout?.r ?? EMPTY_HEIGHTS;

  const cell = (text: string, keyPrefix: string) => {
    const parts = text.split(/<br\s*\/?>/i);
    return parts.map((part, i) => (
      <span key={i}>
        {i > 0 && <br />}
        {renderInline(parseInline(part), `${keyPrefix}-${i}`, pages, issues, false, artifacts, preset, autoRefs)}
      </span>
    ));
  };
  const alignOf = (align: TableAlign | null) => (align ? { textAlign: align } : undefined);

  // First paint is the browser's own column sizing; freeze those measurements so a
  // later drag has something to move. A saved layout wins over measuring.
  useEffect(() => {
    if (!storageKey) return;
    const current = layoutStore.get();
    if (keyRef.current === storageKey && current && current.c.length === cols) return;
    keyRef.current = storageKey;
    const stored = readTableLayout(storageKey, cols);
    if (stored) {
      layoutStore.set(stored);
      return;
    }
    const table = tableRef.current;
    if (!table) return;
    const measured = [...table.querySelectorAll("thead th")].map(
      (cell) => cell.getBoundingClientRect().width
    );
    const total = measured.reduce((sum, width) => sum + width, 0);
    if (!total) return;
    layoutStore.set({ c: measured.map((width) => (width / total) * 100), r: {} });
  }, [layoutStore, storageKey, cols]);

  // Row edges follow the content (a wrapped cell, a dragged height), so they are
  // measured from the DOM instead of derived from the state that moved them.
  useEffect(() => {
    if (!widths) return;
    const table = tableRef.current;
    const wrap = wrapRef.current;
    if (!table || !wrap) return;
    const measure = () => {
      const top = wrap.getBoundingClientRect().top;
      const next = [...table.rows].map((row) => row.getBoundingClientRect().bottom - top);
      const prev = bottomsStore.get();
      if (
        next.length === prev.length &&
        next.every((bottom, i) => Math.abs(bottom - prev[i]) < 0.5)
      ) {
        return;
      }
      bottomsStore.set(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(table);
    return () => observer.disconnect();
  }, [bottomsStore, widths, heights, block]);

  const persist = () => {
    const current = layoutStore.get();
    if (!storageKey || !current) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(current));
    } catch {
      // A full or blocked localStorage only costs the remembered layout.
    }
  };

  const endDrag = () => {
    setDragging(null);
    persist();
  };

  const beginColDrag = (index: number) => (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = layoutStore.get();
    const table = tableRef.current;
    if (!current || !table) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const tableWidth = table.getBoundingClientRect().width;
    if (!tableWidth) return;
    const base = current.c;
    const rows = current.r;
    const startX = event.clientX;
    const min = Math.min(MIN_COL_PCT, (64 / tableWidth) * 100);
    const move = (ev: PointerEvent) => {
      const delta = ((ev.clientX - startX) / tableWidth) * 100;
      let left = base[index] + delta;
      let right = base[index + 1] - delta;
      if (left < min) {
        right -= min - left;
        left = min;
      }
      if (right < min) {
        left -= min - right;
        right = min;
      }
      const next = base.slice();
      next[index] = left;
      next[index + 1] = right;
      layoutStore.set({ c: next, r: rows });
    };
    const finish = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", finish);
      handle.removeEventListener("pointercancel", finish);
      endDrag();
    };
    setDragging({ kind: "col", index });
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
  };

  const beginRowDrag = (index: number) => (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = layoutStore.get();
    const row = tableRef.current?.rows[index];
    if (!current || !row) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const startY = event.clientY;
    const startHeight = row.getBoundingClientRect().height;
    const move = (ev: PointerEvent) => {
      const next = {
        ...current.r,
        [index]: Math.max(28, startHeight + ev.clientY - startY),
      };
      layoutStore.set({ c: current.c, r: next });
    };
    const finish = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", finish);
      handle.removeEventListener("pointercancel", finish);
      endDrag();
    };
    setDragging({ kind: "row", index });
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
  };

  const cuts = widths
    ? widths.slice(0, -1).map((_, i) => widths.slice(0, i + 1).reduce((sum, w) => sum + w, 0))
    : [];

  return (
    // A wide reference table scrolls instead of squeezing every column. Horizontal
    // only: `overflow-x: auto` alone promotes the other axis to `auto` too, and the
    // row handles that sit on the last border overflow by a few pixels — which showed
    // up as a near-full-height scrollbar down the table's right edge.
    <div
      ref={wrapRef}
      className={`relative my-3 overflow-x-auto overflow-y-hidden ${
        dragging ? (dragging.kind === "col" ? "cursor-col-resize" : "cursor-row-resize") : ""
      }`}
    >
      <table
        ref={tableRef}
        className="w-full border-collapse text-small tabular-nums leading-relaxed"
        style={widths ? { tableLayout: "fixed" } : undefined}
      >
        {widths && (
          <colgroup>
            {widths.map((width, i) => (
              <col key={i} style={{ width: `${width}%` }} />
            ))}
          </colgroup>
        )}
        <thead>
          <tr style={heights[0] ? { height: heights[0] } : undefined}>
            {block.header.map((text, i) => (
              <th
                key={i}
                style={alignOf(block.align[i] ?? null)}
                className="border border-border-soft border-b-border bg-surface px-2.5 py-1.5 text-left align-top text-meta font-medium break-words text-muted"
              >
                {cell(text, `th${i}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, r) => (
            <tr key={r} style={heights[r + 1] ? { height: heights[r + 1] } : undefined}>
              {row.map((text, c) => (
                <td
                  key={c}
                  style={alignOf(block.align[c] ?? null)}
                  className="border border-border-soft px-2.5 py-1.5 text-left align-top break-words text-text"
                >
                  {cell(text, `td${r}-${c}`)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      {widths &&
        cuts.map((left, i) => (
          <div
            key={`c${i}`}
            role="separator"
            aria-orientation="vertical"
            aria-label={t("Drag to resize the column")}
            title={t("Drag to resize the column")}
            onPointerDown={beginColDrag(i)}
            style={{ left: `${left}%` }}
            className="group absolute top-0 bottom-0 z-10 w-2.5 -translate-x-1/2 cursor-col-resize touch-none select-none"
          >
            <span
              className={`mx-auto block h-full w-px transition-colors ${
                dragging?.kind === "col" && dragging.index === i
                  ? "bg-accent"
                  : "bg-transparent group-hover:bg-accent/70"
              }`}
            />
          </div>
        ))}
      {widths &&
        rowBottoms.map((bottom, r) => (
          <div
            key={`r${r}`}
            role="separator"
            aria-orientation="horizontal"
            aria-label={t("Drag to resize the row")}
            title={t("Drag to resize the row")}
            onPointerDown={beginRowDrag(r)}
            style={{ top: bottom - 4 }}
            className="group absolute inset-x-0 z-10 h-2 cursor-row-resize touch-none select-none"
          >
            <span
              className={`mx-auto block h-px w-full transition-colors ${
                dragging?.kind === "row" && dragging.index === r
                  ? "bg-accent"
                  : "bg-transparent group-hover:bg-accent/70"
              }`}
            />
          </div>
        ))}
    </div>
  );
}

const MemoChunk = memo(function MemoChunk({
  raw,
  isFirst,
  titleFirst,
  prose,
  preset,
  pages,
  issues,
  artifacts,
  autoRefs,
  preserveStandaloneBulletShape,
  storageId,
  chunkIndex,
}: {
  raw: string;
  isFirst: boolean;
  titleFirst?: boolean;
  prose?: boolean;
  preset: MarkdownPreset;
  pages?: PageContext;
  issues?: IssueContext;
  artifacts?: ArtifactContext;
  autoRefs?: AutoRefIndex;
  preserveStandaloneBulletShape?: boolean;
  storageId?: string;
  chunkIndex: number;
}) {
  const blocks = useMemo(() => parseBlocks(raw), [raw]);
  if (blocks.length === 0) return null;
  return (
    <>
      {blocks.map((block, i) => (
        <MarkdownBlock
          key={i}
          block={block}
          leadTitle={titleFirst && isFirst && i === 0}
          prose={prose}
          preset={preset}
          autoRefs={autoRefs}
          preserveStandaloneBulletShape={preserveStandaloneBulletShape}
          pages={pages}
          issues={issues}
          artifacts={artifacts}
          storageKey={storageId && block.kind === "table" ? `tacos.table.${storageId}.${chunkIndex}-${i}` : undefined}
        />
      ))}
    </>
  );
});

function MarkdownContent({
  source,
  pages,
  issues,
  artifacts,
  storageId,
  titleFirst,
  prose,
  preset = "default",
  onSourceChange,
  overviewSpacing,
  preserveStandaloneBulletShape,
}: {
  source: string;
  titleFirst?: boolean;
  prose?: boolean;
  preset?: MarkdownPreset;
  pages?: PageContext;
  issues?: IssueContext;
  artifacts?: ArtifactContext;
  /** Document id used to remember dragged table layouts; omit for one-off rendering. */
  storageId?: string;
  /**
   * Makes rendered checkboxes tickable. Receives the whole Markdown with one box
   * flipped, so the caller can save it back as a one-character edit.
   */
  onSourceChange?: (next: string) => void;
  overviewSpacing?: OverviewSpacing;
  preserveStandaloneBulletShape?: boolean;
}) {
  const minimalRefs = preset === "chat" || preset === "thinking";
  const autoRefs = useMemo(
    () => (minimalRefs ? buildAutoRefIndex(pages, issues, artifacts) : undefined),
    [minimalRefs, pages, issues, artifacts]
  );

  // Fast O(1)-per-frame streaming path: split into raw block strings so completed blocks
  // are strictly memoized and only the actively growing final block re-parses / re-highlights.
  const canMemoChunks = !onSourceChange && !overviewSpacing;
  const rawChunks = useMemo(() => (canMemoChunks ? splitBlocks(source) : null), [canMemoChunks, source]);
  const blocks = useMemo(() => (canMemoChunks ? null : parseBlocks(source)), [canMemoChunks, source]);
  const dimensions = useMemo(() => {
    if (!overviewSpacing || !blocks) return [];
    const chunks = splitBlocks(source).map((raw, i) => blocks[i]?.kind === "list" ? raw.split("\n") : [raw]);
    const keys = overviewSpacingKeys(chunks.flat());
    let offset = 0;
    return chunks.map((group) => group.map(() => overviewSpacing[keys[offset++]]));
  }, [source, blocks, overviewSpacing]);

  const isAiry = prose || preset === "chat";
  const wrapperClass = [
    preset === "thinking" ? "tc-ref-thinking" : "",
    "[&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
    isAiry
      ? "[&>:is(h1,h2,h3)+*]:mt-2 [&>:is(h4,h5,h6)+*]:mt-1.5"
      : "[&>:is(h1,h2,h3)+*]:mt-1.5 [&>:is(h4,h5,h6)+*]:mt-1",
  ]
    .filter(Boolean)
    .join(" ");

  if (canMemoChunks) {
    if (!rawChunks || rawChunks.length === 0) return null;
    return (
      <div className={wrapperClass}>
        {rawChunks.map((raw, i) => (
          <MemoChunk
            key={i}
            raw={raw}
            isFirst={i === 0}
            titleFirst={titleFirst}
            prose={prose}
            preset={preset}
            pages={pages}
            issues={issues}
            artifacts={artifacts}
            autoRefs={autoRefs}
            preserveStandaloneBulletShape={preserveStandaloneBulletShape}
            storageId={storageId}
            chunkIndex={i}
          />
        ))}
      </div>
    );
  }

  if (!blocks || blocks.length === 0) return null;
  let tables = 0;
  // The language picker rewrites the source, which only makes sense when the caller
  // can save it back (the issue description, not a comment thread).
  let codes = 0;
  // Checkbox positions are counted across the whole source: setTodoChecked walks every
  // checkbox line, while a block only knows the items inside itself.
  let todoCount=0;
  const todoBases=onSourceChange?blocks.map(block=>{const base=todoCount;if(block.kind==="todo")todoCount+=block.items.length;return base;}):[];
  return (
    <div className={wrapperClass}>
      {blocks.map((block, i) => {
        const base = todoBases[i];
        const codeIndex = block.kind === "code" ? codes++ : -1;
        return (
          <MarkdownBlock
            key={i}
            block={block}
            leadTitle={titleFirst && i === 0}
            prose={prose}
            preset={preset}
            autoRefs={autoRefs}
            paragraphSpacing={dimensions[i]?.[0]}
            itemSpacing={dimensions[i]}
            preserveStandaloneBulletShape={preserveStandaloneBulletShape}
            pages={pages}
            issues={issues}
            artifacts={artifacts}
            onToggleTodo={
              onSourceChange && block.kind === "todo"
                ? (item, checked) => onSourceChange(setTodoChecked(source, base + item, checked))
                : undefined
            }
            onCodeLangChange={
              onSourceChange && codeIndex >= 0
                ? (lang) => onSourceChange(setCodeLang(source, codeIndex, lang))
                : undefined
            }
            storageKey={
              storageId && block.kind === "table"
                ? `tacos.table.${storageId}.${tables++}`
                : undefined
            }
          />
        );
      })}
    </div>
  );
}

export const Markdown=memo(MarkdownContent);
