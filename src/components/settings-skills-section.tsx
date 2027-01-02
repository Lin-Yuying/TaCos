"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { ArrowUpRight, Check, Download, RefreshCw, Search, Share2, X } from "lucide-react";
import {
  installExternalSkillAction,
  installTeamSkillLocallyAction,
  refreshMachineSkillsAction,
  setSkillOnAgentAction,
  shareMachineSkillAction,
  toggleLocalSkillPinAction,
} from "@/app/skill-actions";
import { useT } from "@/components/i18n-context";
import { SETTINGS_GHOST_BTN, SETTINGS_INPUT, SETTINGS_PRIMARY_BTN } from "@/components/settings-parts";
import { useUI } from "@/components/ui-context";
import { Switch } from "@/components/ui/switch";
import type { MachineSkill, SkillsList } from "@/lib/org/skill-page";
import type { SkillSummary } from "@/lib/org/skills";
import { safeAction } from "@/lib/ui/safe-action";

const ROOT_ORDER = ["~/.agents/skills", "~/.claude/skills", "~/.codex/skills"] as const;

function shortRoot(root: string): string {
  return root.replace(/\/skills\/?$/, "");
}

export function SettingsSkillsSection({
  workspaceId,
  data,
}: {
  workspaceId: string;
  data: SkillsList;
}) {
  const t = useT();
  const { toast } = useUI();
  const router = useRouter();

  const runnerOffline = data.serverMode && !data.runnerOnline;
  const myAgent = useMemo(() => data.agents.find((agent) => agent.personal) ?? null, [data.agents]);

  const [refreshing, setRefreshing] = useState(false);
  const [installOpen, setInstallOpen] = useState(false);
  const [installSource, setInstallSource] = useState("");
  const [shareAfterInstall, setShareAfterInstall] = useState(false);
  const [installingExternal, setInstallingExternal] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [rootFilter, setRootFilter] = useState<string>("all");

  const [pinOverrides, setPinOverrides] = useState<Record<string, boolean>>({});
  const [pinBusy, setPinBusy] = useState<Record<string, boolean>>({});

  const [sharedOverrides, setSharedOverrides] = useState<Record<string, string>>({});
  const [sharingName, setSharingName] = useState<string | null>(null);

  const [mountOverrides, setMountOverrides] = useState<Record<string, boolean>>({});
  const [mountBusy, setMountBusy] = useState<Record<string, boolean>>({});
  const [installingTeamId, setInstallingTeamId] = useState<string | null>(null);

  const existingRoots = useMemo(() => {
    const present = new Set(data.machine.map((skill) => skill.sourceRoot));
    const ordered: string[] = ROOT_ORDER.filter((root) => present.has(root));
    for (const root of present) {
      if (!ordered.includes(root)) ordered.push(root);
    }
    return ordered;
  }, [data.machine]);

  const effectiveRootFilter = rootFilter !== "all" && existingRoots.includes(rootFilter) ? rootFilter : "all";
  const showFilterBar = data.machine.length > 6;

  const filteredMachine = useMemo(() => {
    const needle = showFilterBar ? query.trim().toLowerCase() : "";
    return data.machine.filter((skill) => {
      if (showFilterBar && effectiveRootFilter !== "all" && skill.sourceRoot !== effectiveRootFilter) {
        return false;
      }
      if (!needle) return true;
      return (
        skill.name.toLowerCase().includes(needle) ||
        skill.description.toLowerCase().includes(needle) ||
        skill.sourceRoot.toLowerCase().includes(needle)
      );
    });
  }, [data.machine, effectiveRootFilter, query, showFilterBar]);

  function isPinned(skill: MachineSkill): boolean {
    if (skill.name in pinOverrides) return pinOverrides[skill.name];
    return skill.pinned;
  }

  function sharedIdOf(skill: MachineSkill): string | null {
    return sharedOverrides[skill.name] ?? skill.sharedSkillId;
  }

  function isMountedOnMyAgent(skill: SkillSummary): boolean {
    if (skill.id in mountOverrides) return mountOverrides[skill.id];
    if (!myAgent) return false;
    return skill.mounts.some((mount) => mount.agentId === myAgent.id && mount.enabled);
  }

  async function handleRefreshLocal() {
    if (refreshing || runnerOffline) return;
    setRefreshing(true);
    const res = await safeAction(() => refreshMachineSkillsAction(workspaceId));
    setRefreshing(false);
    if (!res.ok) {
      toast(t(res.error));
      return;
    }
    setPinOverrides({});
    setSharedOverrides({});
    setMountOverrides({});
    toast(t("Refreshed {count} local skills", { count: String(res.data.count) }));
    router.refresh();
  }

  async function handleInstallExternal() {
    const source = installSource.trim();
    if (!source || installingExternal || runnerOffline) return;
    setInstallingExternal(true);
    setInstallError(null);
    const res = await safeAction(() => installExternalSkillAction(workspaceId, source, shareAfterInstall));
    setInstallingExternal(false);
    if (!res.ok) {
      setInstallError(res.error);
      return;
    }
    setInstallSource("");
    setShareAfterInstall(false);
    setInstallOpen(false);
    toast(t("Installed {name} to {path}", { name: res.data.name, path: res.data.path }));
    router.refresh();
  }

  async function handleTogglePin(skill: MachineSkill, next: boolean) {
    if (pinBusy[skill.name]) return;
    const prev = isPinned(skill);
    setPinBusy((current) => ({ ...current, [skill.name]: true }));
    setPinOverrides((current) => ({ ...current, [skill.name]: next }));
    const res = await safeAction(() => toggleLocalSkillPinAction(workspaceId, skill.name, next));
    setPinBusy((current) => {
      const copy = { ...current };
      delete copy[skill.name];
      return copy;
    });
    if (!res.ok) {
      setPinOverrides((current) => ({ ...current, [skill.name]: prev }));
      toast(t(res.error));
      return;
    }
    router.refresh();
  }

  async function handleShareLocal(skill: MachineSkill) {
    if (sharingName || runnerOffline) return;
    setSharingName(skill.name);
    const res = await safeAction(() => shareMachineSkillAction(workspaceId, skill.name));
    setSharingName(null);
    if (!res.ok) {
      toast(t(res.error));
      return;
    }
    setSharedOverrides((current) => ({ ...current, [skill.name]: res.data.id }));
    toast(t("Shared {name} with team", { name: skill.name }));
    router.refresh();
  }

  async function handleToggleTeamMount(skill: SkillSummary, next: boolean) {
    if (!myAgent || mountBusy[skill.id]) return;
    const prev = isMountedOnMyAgent(skill);
    setMountBusy((current) => ({ ...current, [skill.id]: true }));
    setMountOverrides((current) => ({ ...current, [skill.id]: next }));
    const res = await safeAction(() => setSkillOnAgentAction(workspaceId, skill.id, myAgent.id, next));
    setMountBusy((current) => {
      const copy = { ...current };
      delete copy[skill.id];
      return copy;
    });
    if (!res.ok) {
      setMountOverrides((current) => ({ ...current, [skill.id]: prev }));
      toast(t(res.error));
      return;
    }
    router.refresh();
  }

  async function handleInstallLocally(skill: SkillSummary) {
    if (installingTeamId || runnerOffline) return;
    setInstallingTeamId(skill.id);
    const res = await safeAction(() => installTeamSkillLocallyAction(workspaceId, skill.id));
    setInstallingTeamId(null);
    if (!res.ok) {
      toast(t(res.error));
      return;
    }
    toast(t("Installed locally at {path}", { path: res.data.path }));
    router.refresh();
  }

  return (
    <div className="space-y-7" data-testid="settings-skills">
      {/* Quick actions */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={refreshing || runnerOffline}
            onClick={() => void handleRefreshLocal()}
            className={SETTINGS_GHOST_BTN}
            data-testid="skills-refresh-local"
          >
            <RefreshCw className={refreshing ? "animate-spin" : ""} aria-hidden />
            <span>{refreshing ? t("Refreshing…") : t("Refresh local")}</span>
          </button>
          <button
            type="button"
            aria-expanded={installOpen}
            disabled={runnerOffline}
            onClick={() => {
              setInstallError(null);
              setInstallOpen((open) => !open);
            }}
            className={SETTINGS_GHOST_BTN}
            data-testid="skills-install-url-toggle"
          >
            <Download aria-hidden />
            <span>{t("Install from URL…")}</span>
          </button>
          <Link
            href={`/${workspaceId}/team?tab=skills`}
            className={`${SETTINGS_GHOST_BTN} ml-auto max-[520px]:ml-0`}
          >
            <span>{t("Team library")}</span>
            <ArrowUpRight aria-hidden />
          </Link>
        </div>

        {installOpen && (
          <form
            data-testid="skills-install-url-form"
            onSubmit={(event) => {
              event.preventDefault();
              void handleInstallExternal();
            }}
            className="space-y-3 rounded-[10px] border border-border bg-surface/60 p-3.5"
          >
            <div className="flex flex-wrap items-center gap-2">
              <input
                autoFocus
                value={installSource}
                onChange={(event) => {
                  setInstallSource(event.target.value);
                  if (installError) setInstallError(null);
                }}
                placeholder={t("https://…/SKILL.md or owner/repo[@skill]")}
                aria-label={t("Skill URL or GitHub repository")}
                spellCheck={false}
                className={`${SETTINGS_INPUT} min-w-[200px] flex-1`}
              />
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={installingExternal || !installSource.trim() || runnerOffline}
                  className={SETTINGS_PRIMARY_BTN}
                  data-testid="skills-install-url-submit"
                >
                  {installingExternal ? t("Installing…") : t("Install")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInstallOpen(false);
                    setInstallError(null);
                  }}
                  className={SETTINGS_GHOST_BTN}
                >
                  {t("Cancel")}
                </button>
              </div>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-small text-muted">
              <input
                type="checkbox"
                checked={shareAfterInstall}
                onChange={(event) => setShareAfterInstall(event.target.checked)}
                className="size-3.5 accent-[var(--color-text)]"
              />
              <span>{t("Also share with team")}</span>
            </label>
            {installError && (
              <p role="alert" className="text-small text-danger">
                {t(installError)}
              </p>
            )}
          </form>
        )}
      </div>

      {/* Section 1: Installed on this computer */}
      <section className="space-y-3" data-testid="skills-local-section">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <div className="min-w-0">
            <h2 className="m-0 flex items-center gap-2 text-small font-semibold text-muted">
              <span>{t("Installed on this computer")}</span>
              {data.machine.length > 0 && (
                <span className="font-normal tabular-nums text-faint">{data.machine.length}</span>
              )}
            </h2>
            <p className="mt-0.5 text-small text-faint">
              {t("Auto-discovered from ~/.agents/skills, ~/.claude/skills, ~/.codex/skills")}
            </p>
          </div>
          {data.serverMode && (
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-bg px-2 py-0.5 text-caption text-muted">
              <i
                className={`inline-block size-[6px] rounded-full ${data.runnerOnline ? "bg-[#4cb782]" : "bg-[#8a8f98]"}`}
                aria-hidden
              />
              <span>{data.runnerOnline ? t("Computer online") : t("Computer offline")}</span>
            </span>
          )}
        </div>

        {runnerOffline && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2.5 rounded-[10px] border border-border bg-surface px-3.5 py-2.5 text-small text-muted"
          >
            <span>{t("Your computer is offline. Open TaCos on your computer to sync or share local skills.")}</span>
            <button type="button" onClick={() => router.refresh()} className={SETTINGS_GHOST_BTN}>
              <RefreshCw aria-hidden />
              <span>{t("Retry")}</span>
            </button>
          </div>
        )}

        {showFilterBar && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[180px] flex-1">
              <Search
                size={14}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint"
                aria-hidden
              />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("Filter local skills…")}
                aria-label={t("Filter local skills…")}
                className="h-8 w-full min-w-0 rounded-lg border border-border bg-bg pl-8 pr-7 text-small text-text placeholder:text-faint focus:border-border-strong focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  aria-label={t("Clear filter")}
                  onClick={() => setQuery("")}
                  className="absolute right-1.5 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded text-faint hover:bg-elevated hover:text-text"
                >
                  <X size={12} aria-hidden />
                </button>
              )}
            </div>
            {existingRoots.length > 1 && (
              <div
                role="radiogroup"
                aria-label={t("Skill folder")}
                className="tacos-no-scrollbar flex max-w-full items-center gap-1 overflow-x-auto"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={effectiveRootFilter === "all"}
                  onClick={() => setRootFilter("all")}
                  className={`h-7 shrink-0 cursor-pointer whitespace-nowrap rounded-md border px-2 text-meta transition-colors ${
                    effectiveRootFilter === "all"
                      ? "border-border-strong bg-elevated font-medium text-text"
                      : "border-border bg-bg text-muted hover:bg-surface hover:text-text"
                  }`}
                >
                  {t("All")}
                </button>
                {existingRoots.map((root) => {
                  const active = effectiveRootFilter === root;
                  return (
                    <button
                      key={root}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setRootFilter(root)}
                      className={`h-7 shrink-0 cursor-pointer whitespace-nowrap rounded-md border px-2 font-mono text-meta transition-colors ${
                        active
                          ? "border-border-strong bg-elevated font-medium text-text"
                          : "border-border bg-bg text-muted hover:bg-surface hover:text-text"
                      }`}
                    >
                      {shortRoot(root)}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {data.machine.length === 0 ? (
          <div className="rounded-[10px] border border-border bg-bg px-4 py-6 text-center">
            <p className="mx-auto max-w-[48ch] text-small leading-relaxed text-muted">
              {t("No local skills found yet. Ask My agent in chat to create or install one, or place a SKILL.md folder in ~/.agents/skills.")}
            </p>
          </div>
        ) : filteredMachine.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border bg-bg px-4 py-4 text-small text-muted">
            <span>{t("No local skills match your filter.")}</span>
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setRootFilter("all");
              }}
              className={SETTINGS_GHOST_BTN}
            >
              {t("Reset filter")}
            </button>
          </div>
        ) : (
          <div className="divide-y divide-border-soft rounded-[10px] border border-border bg-bg">
            {filteredMachine.map((skill) => {
              const pinned = isPinned(skill);
              const sharedId = sharedIdOf(skill);
              return (
                <div
                  key={`${skill.sourceRoot}:${skill.name}:${skill.path}`}
                  data-machine-skill={skill.name}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-3.5 py-3 transition-colors hover:bg-surface/70 max-[600px]:px-3"
                >
                  <div className="min-w-0 flex-1 basis-[220px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-body font-medium text-text">{skill.name}</span>
                      <span className="inline-flex h-[18px] shrink-0 items-center rounded-[5px] border border-border bg-surface px-1.5 font-mono text-caption text-faint">
                        {shortRoot(skill.sourceRoot)}
                      </span>
                    </div>
                    {skill.description && skill.description !== skill.name && (
                      <p className="mt-0.5 truncate text-small text-faint" title={skill.description}>
                        {skill.description}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-3 max-[600px]:w-full max-[600px]:justify-between">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-small text-muted">
                      <span>{t("Always on")}</span>
                      <Switch
                        checked={pinned}
                        disabled={Boolean(pinBusy[skill.name])}
                        label={t("Always on: {name}", { name: skill.name })}
                        onChange={(next) => void handleTogglePin(skill, next)}
                      />
                    </label>
                    {sharedId ? (
                      <Link
                        href={`/${workspaceId}/team/skills/${sharedId}`}
                        className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-small text-muted transition-colors hover:bg-elevated hover:text-text"
                      >
                        <Check size={12} className="text-faint" aria-hidden />
                        <span>{t("Shared")}</span>
                      </Link>
                    ) : (
                      <button
                        type="button"
                        disabled={sharingName === skill.name || runnerOffline}
                        onClick={() => void handleShareLocal(skill)}
                        className="inline-flex h-[28px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-bg px-2.5 text-small text-text transition-colors hover:bg-active disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <Share2 size={12} className="text-muted" aria-hidden />
                        <span>{sharingName === skill.name ? t("Sharing…") : t("Share to team")}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 2: Team shared skills */}
      <section className="space-y-3" data-testid="skills-team-section">
        <div className="min-w-0">
          <h2 className="m-0 flex items-center gap-2 text-small font-semibold text-muted">
            <span>{t("Team shared skills")}</span>
            {data.skills.length > 0 && (
              <span className="font-normal tabular-nums text-faint">{data.skills.length}</span>
            )}
          </h2>
          <p className="mt-0.5 text-small text-faint">
            {t("Skills published in this workspace. Turn on for My agent, or install a copy onto your computer.")}
          </p>
        </div>

        {data.skills.length === 0 ? (
          <div className="space-y-3 rounded-[10px] border border-border bg-bg px-4 py-6 text-center">
            <p className="mx-auto max-w-[48ch] text-small leading-relaxed text-muted">
              {t("No team shared skills yet. Share any local skill above, or create one in the team library.")}
            </p>
            <div>
              <Link href={`/${workspaceId}/team?tab=skills`} className={SETTINGS_GHOST_BTN}>
                <span>{t("Open team library")}</span>
                <ArrowUpRight aria-hidden />
              </Link>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-border-soft rounded-[10px] border border-border bg-bg">
            {data.skills.map((skill) => {
              const mounted = isMountedOnMyAgent(skill);
              return (
                <div
                  key={skill.id}
                  data-team-skill={skill.slug}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-3.5 py-3 transition-colors hover:bg-surface/70 max-[600px]:px-3"
                >
                  <div className="min-w-0 flex-1 basis-[220px]">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <Link
                        href={`/${workspaceId}/team/skills/${skill.id}`}
                        className="truncate text-body font-medium text-text hover:underline"
                      >
                        {skill.name}
                      </Link>
                      {skill.createdBy && (
                        <span className="truncate text-meta text-faint">
                          {t("by {name}", { name: skill.createdBy.displayName })}
                        </span>
                      )}
                    </div>
                    {skill.description && (
                      <p className="mt-0.5 truncate text-small text-faint" title={skill.description}>
                        {skill.description}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-3 max-[600px]:w-full max-[600px]:justify-between">
                    {myAgent && (
                      <label className="inline-flex cursor-pointer items-center gap-2 text-small text-muted">
                        <span>{t("On My agent")}</span>
                        <Switch
                          checked={mounted}
                          disabled={Boolean(mountBusy[skill.id])}
                          label={t("Use {name} on My agent", { name: skill.name })}
                          onChange={(next) => void handleToggleTeamMount(skill, next)}
                        />
                      </label>
                    )}
                    <button
                      type="button"
                      disabled={installingTeamId === skill.id || runnerOffline}
                      onClick={() => void handleInstallLocally(skill)}
                      className="inline-flex h-[28px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-bg px-2.5 text-small text-text transition-colors hover:bg-active disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <Download size={12} className="text-muted" aria-hidden />
                      <span>{installingTeamId === skill.id ? t("Installing…") : t("Install locally")}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
