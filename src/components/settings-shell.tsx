"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { rememberTabHash } from "@/lib/ui/tabs";
import { useT } from "@/components/i18n-context";
import { PageHead } from "@/components/ui/page-head";

// Hash values double as deep links (#labels, #plugins, #page-templates, #my-agent, #my-agent-skills).
const SETTINGS_PAGES = ["profile", "my-agent", "general", "members", "labels", "page-templates", "plugins", "agent", "model-api", "access", "usage", "advanced"] as const;
export type SettingsPage = (typeof SETTINGS_PAGES)[number];
// Sections and common hash aliases that map to a settings page.
const SECTION_PAGE: Record<string, SettingsPage> = {
  skills: "my-agent",
  "my-agent-general": "my-agent",
  "my-agent-instructions": "my-agent",
  "my-agent-skills": "my-agent",
  "my-agent-memory": "my-agent",
  "my-agent-rules": "my-agent",
  "my-agent-proactive": "my-agent",
  visibility: "general",
  danger: "general",
  projects: "advanced",
  cycles: "advanced",
  automations: "advanced",
  "rest-mcp": "access",
  mcp: "access",
  harness: "agent",
  api: "model-api",
};

// Browsers without the Navigation API report a pushState by nothing at all, so one shared
// timer watches the hash for them while a settings page is open.
const polled = new Set<() => void>();
let pollTimer: number | undefined;
let polledHash = "";
function pollHash(listener: () => void) {
  polled.add(listener);
  if (pollTimer === undefined) {
    polledHash = window.location.hash;
    pollTimer = window.setInterval(() => {
      if (window.location.hash === polledHash) return;
      polledHash = window.location.hash;
      polled.forEach((notify) => notify());
    }, 150);
  }
  return () => {
    polled.delete(listener);
    if (polled.size === 0) {
      window.clearInterval(pollTimer);
      pollTimer = undefined;
    }
  };
}

function subscribeHash(listener: () => void) {
  // Next.js moves between hashes with pushState, which fires no hashchange.
  const navigation = (window as unknown as { navigation?: EventTarget }).navigation;
  const stopPolling = navigation ? undefined : pollHash(listener);
  // Chromium fires currententrychange synchronously inside Next's history write,
  // which runs in an insertion effect. Notify React only after that commit.
  let pending = false;
  let subscribed = true;
  const notify = () => {
    if (pending) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      if (subscribed) listener();
    });
  };
  window.addEventListener("hashchange", notify);
  window.addEventListener("popstate", notify);
  navigation?.addEventListener("currententrychange", notify);
  return () => {
    subscribed = false;
    stopPolling?.();
    window.removeEventListener("hashchange", notify);
    window.removeEventListener("popstate", notify);
    navigation?.removeEventListener("currententrychange", notify);
  };
}

export function useSettingsPage(): SettingsPage {
  // A soft navigation back to a page first loaded with a hash can add to the old one
  // (#labels#cycles); the last fragment is the one just asked for.
  const hash = useSettingsHash();
  if (SECTION_PAGE[hash]) return SECTION_PAGE[hash];
  return (SETTINGS_PAGES as readonly string[]).includes(hash) ? (hash as SettingsPage) : "profile";
}

export function useSettingsHash() {
  return useSyncExternalStore(subscribeHash, () => window.location.hash.split("#").pop() ?? "", () => "");
}

/** One settings page: an 18px title, a line under it, then its fields (design-final p15). */
export function SettingsPanel({ id, title, description, actions, bare, children }: { id: SettingsPage; title: string; description?: ReactNode; actions?: ReactNode; /** The page draws its own title. */ bare?: boolean; children: ReactNode }) {
  const active = useSettingsPage() === id;
  const hash = useSettingsHash();
  // A section's hash (#cycles) scrolls to it once its page shows.
  useEffect(() => {
    if (!active || SECTION_PAGE[hash] !== id) return;
    document.getElementById(`settings-${hash}`)?.scrollIntoView({ block: "start" });
  }, [active, hash, id]);
  return (
    <div hidden={!active} data-settings-page={id}>
      {!bare && <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h1 className={description ? "mb-1.5 text-title font-semibold" : "mb-6 text-title font-semibold"}>{title}</h1>
          {description && <p className="mb-7 max-w-[58ch] text-body leading-[1.58] text-muted">{description}</p>}
        </div>
        {actions}
      </div>}
      <div className="space-y-8">{children}</div>
    </div>
  );
}

type NavItem = { key: string; label: string; href: string; page?: SettingsPage; testId?: string };

export function SettingsShell({
  workspaceId,
  isAdmin = true,
  children,
}: {
  workspaceId: string;
  isAdmin?: boolean;
  children: ReactNode;
}) {
  const t = useT();
  const pathname = usePathname();
  const router = useRouter();
  const hashPage = useSettingsPage();
  const rawHash = useSettingsHash();
  const base = `/${workspaceId}/settings`;
  const onMain = pathname === base;
  useEffect(() => {
    if (!onMain) return;
    if (rawHash === "shared-agents" || rawHash === "agents") {
      router.replace(`/${workspaceId}/team?tab=agents`);
    }
  }, [onMain, rawHash, router, workspaceId]);
  useEffect(() => {
    if (!onMain) return;
    if (rawHash === "shared-agents" || rawHash === "agents") return;
    rememberTabHash(base, `#${hashPage}`);
    if (window.location.hash.lastIndexOf("#") > 0) {
      history.replaceState(history.state, "", `${window.location.pathname}${window.location.search}#${window.location.hash.split("#").pop()}`);
    }
  });
  // A plain #link or a typed hash changes the page without telling Next.js, whose
  // router.refresh() would then put the old hash back. replaceState with null state is
  // the call Next.js listens to for adopting the current URL.
  useEffect(() => {
    if (!onMain) return;
    const adopt = () => history.replaceState(null, "", window.location.href);
    window.addEventListener("hashchange", adopt);
    return () => window.removeEventListener("hashchange", adopt);
  }, [onMain]);
  const page = (id: SettingsPage, label: string): NavItem => ({ key: id, label, href: `${base}#${id}`, page: id });
  const route = (segment: string, label: string, testId?: string): NavItem => ({ key: segment, label, href: `${base}/${segment}`, testId });
  // Four groups: Personal, Workspace, Agent, and System (owner/admins only).
  const groups: { title: string; items: NavItem[] }[] = [
    { title: t("Personal"), items: [page("profile", t("Your profile")), page("my-agent", t("My agent"))] },
    {
      title: t("Workspace"),
      items: [page("general", t("General")), page("members", t("Members")), page("labels", t("Labels")), page("page-templates", t("Page templates")), page("plugins", t("Plugins"))],
    },
    {
      title: t("Agent"),
      items: [
        page("agent", t("Harness")),
        page("model-api", t("Model API")),
        page("access", t("REST and MCP")),
        page("usage", t("Agent usage")),
      ],
    },
    // design-final p19/05: a member's Settings ends at Agent; System is for the owner and admins.
    ...(isAdmin ? [{ title: t("System"), items: [route("storage", t("Storage and recovery")), page("advanced", t("Advanced"))] }] : []),
  ];
  const advancedRoutes = ["export", "import", "system"].some((segment) => pathname === `${base}/${segment}`);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="settings-shell">
      <PageHead title={t("Settings")} />
      <div className="flex min-h-0 min-w-0 flex-1 max-[760px]:flex-col">
      <nav
        aria-label={t("Settings sections")}
        className="tacos-no-scrollbar flex w-[220px] shrink-0 flex-col gap-px overflow-y-auto border-r border-border px-2 py-3 max-[760px]:w-full max-[760px]:flex-row max-[760px]:gap-1 max-[760px]:overflow-x-auto max-[760px]:overflow-y-hidden max-[760px]:overscroll-x-contain max-[760px]:border-b max-[760px]:border-r-0 max-[760px]:px-3 max-[760px]:py-2"
      >
        {groups.map((group, index) => (
          <div key={group.title} className="flex flex-col gap-px max-[760px]:shrink-0 max-[760px]:flex-row max-[760px]:gap-1">
            <h2 className={`px-2.5 pb-1 text-meta font-medium text-faint max-[760px]:hidden ${index ? "pt-4" : "pt-0.5"}`}>{group.title}</h2>
            {group.items.map((item) => {
              const active = item.page ? (onMain && hashPage === item.page) || (item.page === "advanced" && advancedRoutes) : pathname === item.href;
              return (
                <Link
                  key={item.key}
                  href={item.href}
                  data-testid={item.testId}
                  aria-current={active ? "page" : undefined}
                  onClick={(event) => {
                    if (!item.page || !onMain || event.metaKey || event.ctrlKey) return;
                    event.preventDefault();
                    // Through the router, so its URL has the new hash too: setting location.hash
                    // directly would be undone by the next refresh of the layout (a workspace rename).
                    router.push(item.href, { scroll: false });
                  }}
                  className={`flex h-[30px] shrink-0 items-center truncate whitespace-nowrap rounded-[7px] px-2.5 text-small transition-colors hover:bg-elevated ${active ? "bg-elevated font-medium text-text" : "text-muted hover:text-text"}`}
                >
                  {item.label}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{children}</div>
      </div>
    </div>
  );
}
