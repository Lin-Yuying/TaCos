import { createHash } from "node:crypto";
import { canSeeThread } from "@/lib/agent-threads";
import { cookies } from "next/headers";
import { landingWorkspaceId, listUserWorkspaces, type UserWorkspace } from "@/lib/auth";
import { findVisibleIssueRow, getProject, listMembers } from "@/lib/issues";
import { getPage } from "@/lib/pages";
import { getTaskView } from "@/lib/task-views";

const origin = "https://tacos.local";
const routeSegment = /^[A-Za-z0-9_-]+$/;
const workspacePages = new Set([
  "", "activity", "agent", "docs", "help", "insights", "labels", "notifications",
  "people", "planning", "projects", "review", "search", "settings", "start", "trash",
]);
const nonWorkspaceRoots = new Set(["admin", "api", "forgot-password", "join", "login", "onboarding", "register"]);
const settingsPages = new Set(["export", "import", "storage", "system"]);
const queryKeys: Record<string, string[]> = {
  "": ["view", "q", "label", "project", "assignee", "delegated", "viewId"],
  activity: ["scope", "type", "project", "person"],
  agent: ["thread"],
  docs: ["q"],
  insights: ["range", "project", "person"],
  notifications: ["tab", "q"],
  planning: ["tab", "cycle", "initiative", "project", "view"],
  projects: ["tab", "status", "q", "viewId"],
  search: ["q", "kind", "status", "assignee", "project", "sort", "created", "updated", "page"],
  settings: ["tab"],
};

export function accountRouteCookie(userId: string): string {
  return "tacos_last_page_" + createHash("sha256").update(userId).digest("hex").slice(0, 24);
}

export function parseAccountRoute(raw?: string | null) {
  // Only explicit app routes. Do not store auth URLs, external URLs, hashes,
  // internal requests, or arbitrary query keys (which may contain credentials).
  if (
    typeof raw !== "string" || raw.length > 2_000 || !raw.startsWith("/") ||
    raw.startsWith("//") || /[\\\x00-\x20\x7f]/.test(raw)
  ) return null;
  const url = new URL(raw, origin);
  if (url.origin !== origin || !raw.startsWith(url.pathname)) return null;
  const [workspaceId, section = "", id, tail, ...rest] = url.pathname.slice(1).split("/");
  if (!routeSegment.test(workspaceId) || nonWorkspaceRoots.has(workspaceId) || !workspacePages.has(section) ||
      (id !== undefined && !routeSegment.test(id)) || rest.length) return null;
  if (section === "projects" && tail !== undefined && tail !== "issues") return null;
  if (section !== "projects" && tail !== undefined) return null;
  if (section === "people" && !id) return null;
  if (id && section !== "projects" && section !== "docs" && section !== "people" &&
      !(section === "settings" && settingsPages.has(id))) return null;

  const query = new URLSearchParams();
  for (const key of [...(queryKeys[section] ?? []), "issue", "doc"]) {
    const value = url.searchParams.get(key);
    if (value) query.set(key, value);
  }
  return { workspaceId, section, id, pathname: url.pathname, query };
}

type RouteUser = { id: string; siteRole: "admin" | "member" };

/** A resume preference is not an authorization token; test it against the destination account. */
export async function authorizedAccountRoute(
  user: RouteUser,
  workspace: UserWorkspace,
  raw?: string | null,
): Promise<string | null> {
  const route = parseAccountRoute(raw);
  if (!route || route.workspaceId !== workspace.id) return null;
  const { section, id, query, workspaceId } = route;
  if (id) {
    if (section === "projects" && !await getProject(workspaceId, id, user.id)) return null;
    if (section === "docs" && !await getPage(workspaceId, id, user.id)) return null;
    if (section === "people" && !(await listMembers(workspaceId)).some((person) => person.id === id)) return null;
    if (section === "settings" && id === "system" && (user.siteRole !== "admin" || workspace.role !== "admin")) return null;
    if (section === "settings" && (id === "export" || id === "import") &&
        workspace.role !== "admin" && workspace.createdBy !== user.id) return null;
  }

  const [issue, doc, project, thread, viewId] = ["issue", "doc", "project", "thread", "viewId"].map((key) => query.get(key));
  if (issue && !await findVisibleIssueRow(workspaceId, issue, user.id)) query.delete("issue");
  if (doc && !await getPage(workspaceId, doc, user.id)) query.delete("doc");
  if (project && !await getProject(workspaceId, project, user.id)) query.delete("project");
  if (thread && !await canSeeThread(workspaceId, user.id, thread)) query.delete("thread");
  if (viewId) {
    try { getTaskView(workspaceId, user.id, viewId); }
    catch { query.delete("viewId"); }
  }
  const href = route.pathname + (query.size ? "?" + query.toString() : "");
  // Cookie values are encoded again in Set-Cookie; stay safely below the browser limit.
  return encodeURIComponent(href).length > 3_500 ? route.pathname : href;
}

export async function rememberAccountLanding(user: RouteUser, currentRoute?: string) {
  const route = parseAccountRoute(currentRoute);
  if (!route) return;
  const workspace = (await listUserWorkspaces(user.id)).find((item) => item.id === route.workspaceId);
  const href = workspace ? await authorizedAccountRoute(user, workspace, currentRoute) : null;
  if (href) (await cookies()).set(accountRouteCookie(user.id), href, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
}

export async function accountLanding(user: RouteUser & { lastWorkspaceId: string | null }) {
  const store = await cookies();
  const workspaces = await listUserWorkspaces(user.id);
  const previous = store.get(accountRouteCookie(user.id))?.value;
  const previousWorkspace = parseAccountRoute(previous)?.workspaceId;
  const workspace = workspaces.find((item) => item.id === previousWorkspace);
  const remembered = workspace ? await authorizedAccountRoute(user, workspace, previous) : null;
  const landing = landingWorkspaceId(user.id, workspaces, user.lastWorkspaceId);
  return remembered ?? (landing ? `/${landing}` : "/onboarding");
}
