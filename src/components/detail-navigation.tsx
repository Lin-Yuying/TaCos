"use client";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, ChevronUp } from "lucide-react";
import { isTyping, useUI } from "@/components/ui-context";
import { useT } from "@/components/i18n-context";
type Source = { ids: string[]; url: string; breadcrumb?: string[] };
const fallback = new Map<string, string>();
const event = "tacos:detail-source";
const DETAIL_PARAMS = ["issue", "doc", "comment"];
function contextKey(params: URLSearchParams) {
  const context = new URLSearchParams(params);
  for (const parameter of DETAIL_PARAMS) context.delete(parameter);
  return context.toString();
}
function useSource(kind: "task" | "document") {
  const { scope } = useUI(),
    key = `tacos.detail-source.${scope}.${kind}`;
  const subscribe = useCallback((listener: () => void) => {
    window.addEventListener(event, listener);
    return () => window.removeEventListener(event, listener);
  }, []);
  const read = useCallback(() => {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return fallback.get(key) ?? null;
    }
  }, [key]);
  const raw = useSyncExternalStore(subscribe, read, () => null);
  const source = useMemo(() => {
    try {
      return raw ? (JSON.parse(raw) as Source) : null;
    } catch {
      return null;
    }
  }, [raw]);
  const setSource = useCallback(
    (source: Source) => {
      const raw = JSON.stringify(source);
      fallback.set(key, raw);
      try {
        sessionStorage.setItem(key, raw);
      } catch {}
      window.dispatchEvent(new Event(event));
    },
    [key],
  );
  return [source, setSource] as const;
}
export function useDetailSource(kind: "task" | "document", ids: string[], breadcrumb?: string[]) {
  const [, setSource] = useSource(kind),
    path = usePathname(),
    search = useSearchParams(),
    key = ids.join("|"),
    labels = breadcrumb?.join("\u0000") ?? "",
    context = contextKey(search);
  useLayoutEffect(() => {
    const url = new URL(location.href);
    url.search = context;
    url.hash = "";
    setSource({
      ids: key ? key.split("|") : [],
      url: url.pathname + url.search,
      breadcrumb: labels ? labels.split("\u0000") : undefined,
    });
  }, [key, labels, path, context, setSource]);
}

export function useCurrentDetailSource(kind: "task" | "document") {
  return useSource(kind)[0];
}

export function useMatchingDetailSource(kind: "task" | "document") {
  const source = useCurrentDetailSource(kind);
  const path = usePathname();
  const search = useSearchParams();
  const context = contextKey(search);
  return source?.url === path + (context ? `?${context}` : "") ? source : null;
}

export function DetailBreadcrumb({
  kind,
  fallback,
  identifier,
  title,
}: {
  kind: "task" | "document";
  fallback?: string[];
  identifier?: string;
  title?: string;
}) {
  const t = useT();
  const router = useRouter();
  const path = usePathname();
  const search = useSearchParams();
  const { openIssueId, openPageId } = useUI();
  const source = useCurrentDetailSource(kind);
  const active = kind === "task" ? openIssueId : openPageId;
  const sourceContext = new URLSearchParams(source?.url.split("?")[1] ?? "");
  const samePage = source?.url.split("?")[0] === path && contextKey(sourceContext) === contextKey(search);
  const labels = samePage ? source?.breadcrumb?.length ? source.breadcrumb : fallback : fallback;
  if (!active || !labels?.length) return null;
  const back = () => {
    if (samePage && source) router.push(source.url, { scroll: false });
  };
  return (
    <nav data-testid={`${kind}-breadcrumb`} aria-label={t("Breadcrumb")} className="flex min-w-0 items-center gap-1 text-small text-faint">
      {labels.map((label, index) => (
        <Fragment key={`${label}:${index}`}>
          {index > 0 && <span aria-hidden="true">/</span>}
          {samePage && source ? (
            <button type="button" onClick={back} title={label} className="max-w-[180px] shrink truncate rounded hover:text-text">
              {label}
            </button>
          ) : (
            <span title={label} className="max-w-[180px] shrink truncate">{label}</span>
          )}
        </Fragment>
      ))}
      {identifier && <>
        <span aria-hidden="true">/</span>
        <span title={identifier} className="min-w-0 shrink truncate font-mono">{identifier}</span>
      </>}
      {title && <>
        {!identifier && <span aria-hidden="true">/</span>}
        <span aria-current="page" title={title} className="min-w-0 truncate text-muted">{title}</span>
      </>}
    </nav>
  );
}
export function DetailNavigation({
  kind,
  id,
  workspaceId,
  panel,
  fallback = [],
  chevrons = false,
}: {
  kind: "task" | "document";
  id: string;
  workspaceId: string;
  panel: boolean;
  fallback?: string[];
  /** The task panel's up and down chevrons (design-final p02/01); hidden outside a list. */
  chevrons?: boolean;
}) {
  const t = useT(),
    router = useRouter(),
    { openIssue, openPage } = useUI();
  const [source] = useSource(kind);
  const path = usePathname();
  const search = useSearchParams();
  const searchTask = panel && kind === "task" && path === `/${workspaceId}/search`;
  const searchUrl = contextKey(search);
  const exactSourceUrl = path + (searchUrl ? `?${searchUrl}` : "");
  const projectDocs = panel && kind === "document" && path.startsWith(`/${workspaceId}/projects/`)
    && search.get("tab") === "documents";
  // A docked detail opened next to a result list follows only that list. If the
  // focused item drops out, keep it open without jumping elsewhere.
  const ids = searchTask || projectDocs
    ? source?.url === exactSourceUrl ? source.ids : []
    : source?.ids.includes(id) ? source.ids : fallback;
  const at = ids.indexOf(id);
  const previous = at > 0 ? ids[at - 1] : undefined;
  const next = at >= 0 ? ids[at + 1] : undefined;
  const go = useCallback((destination?: string) => {
    if (!destination) return;
    if (panel) {
      if (kind === "task") openIssue(destination);
      else openPage(destination);
    } else router.push(`/${workspaceId}/docs/${destination}`);
  }, [kind, openIssue, openPage, panel, router, workspaceId]);

  useEffect(() => {
    if (!searchTask) return;
    function navigate(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || isTyping(event)
        || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      // At a result boundary, don't let the shortcut fall through to browser history.
      event.preventDefault();
      go(event.key === "ArrowLeft" ? previous : next);
    }
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  }, [go, next, previous, searchTask]);
  if (chevrons) {
    if (at < 0) return null;
    const button = "inline-flex size-[26px] items-center justify-center rounded-md text-muted hover:bg-elevated hover:text-text disabled:opacity-30 disabled:hover:bg-transparent";
    return (
      <span className="flex shrink-0">
        <button type="button" disabled={!previous} aria-label={t("Previous item")} title={t("Previous item")} onClick={() => go(previous)} className={button}>
          <ChevronUp size={14} aria-hidden />
        </button>
        <button type="button" disabled={!next} aria-label={t("Next item")} title={t("Next item")} onClick={() => go(next)} className={button}>
          <ChevronDown size={14} aria-hidden />
        </button>
      </span>
    );
  }
  return (
    <span className="flex shrink-0 gap-1">
      <button
        disabled={!previous}
        aria-label={t("Previous item")}
        title={t("Previous item")}
        onClick={() => go(previous)}
        className="rounded px-1 disabled:opacity-30"
      >
        ‹
      </button>
      <button
        disabled={!next}
        aria-label={t("Next item")}
        title={t("Next item")}
        onClick={() => go(next)}
        className="rounded px-1 disabled:opacity-30"
      >
        ›
      </button>
    </span>
  );
}
