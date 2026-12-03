export type RecentWorkTarget = { kind: "task" | "document"; id: string; href: string };

export function recentWorkStorageKey(scope: string) {
  return `tacos.recent-work.${scope}`;
}

export function closedTabStorageKey(scope: string) {
  return `tacos.tabs.closed.${scope}`;
}

export function recentWorkTarget(workspaceId: string, href: string): RecentWorkTarget | null {
  if (typeof href !== "string" || !href.startsWith("/") || href.startsWith("//")) return null;
  let url: URL;
  try { url = new URL(href, "https://tacos.local"); } catch { return null; }
  const root = `/${workspaceId}`;
  if (url.origin !== "https://tacos.local" || (url.pathname !== root && !url.pathname.startsWith(root + "/"))) return null;
  const panel = url.searchParams.get("issue") || url.searchParams.get("doc");
  const document = url.pathname.startsWith(root + "/docs/") ? url.pathname.slice((root + "/docs/").length) : null;
  const id = panel || document;
  if (!id || !/^[a-z0-9_-]{1,128}$/i.test(id)) return null;
  const kind = url.searchParams.has("issue") ? "task" : "document";
  return { id, kind, href: kind === "task" ? `${root}?issue=${id}` : `${root}/docs/${id}` };
}

export function recentWorkHrefs(workspaceId: string, hrefs: string[], limit = 8) {
  const unique = new Set<string>();
  for (const href of hrefs) {
    const target = recentWorkTarget(workspaceId, href);
    if (target) unique.add(target.href);
    if (unique.size >= limit) break;
  }
  return [...unique];
}
