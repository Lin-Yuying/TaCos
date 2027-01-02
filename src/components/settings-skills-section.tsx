"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { ArrowUpRight, Download, RefreshCw, Search, Share2, Shield, X } from "lucide-react";
import {
  installExternalSkillAction,
  previewShareMachineSkillAction,
  refreshMachineSkillsAction,
  shareMachineSkillAction,
  toggleUnifiedSkillPinAction,
  type SharePreview,
} from "@/app/skill-actions";
import { useT } from "@/components/i18n-context";
import { Segmented, SETTINGS_GHOST_BTN, SETTINGS_INPUT, SETTINGS_PRIMARY_BTN } from "@/components/settings-parts";
import { useUI } from "@/components/ui-context";
import { Switch } from "@/components/ui/switch";
import type { SkillsList } from "@/lib/org/skill-page";
import type { SkillSummary } from "@/lib/org/skills";
import { safeAction } from "@/lib/ui/safe-action";

const ROOT_ORDER = ["~/.agents/skills", "~/.claude/skills", "~/.codex/skills"] as const;

type SkillFilter = "all" | "pinned" | "local" | "team";

type UnifiedSkillRow = {
  key: string;
  name: string;
  description: string;
  localName: string | null;
  localRoot: string | null;
  teamSkillId: string | null;
  teamAuthor: string | null;
  pinned: boolean;
};

type ShareDrawerState =
  | { status: "loading"; localName: string }
  | { status: "error"; localName: string; error: string }
  | { status: "ready"; localName: string; preview: SharePreview };

function shortRoot(root: string): string {
  return root.replace(/\/skills\/?$/, "");
}

function normalizeSlug(name: string): string {
  return name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function rootPriority(root: string): number {
  const index = (ROOT_ORDER as readonly string[]).indexOf(root);
  return index === -1 ? ROOT_ORDER.length : index;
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
  const [filter, setFilter] = useState<SkillFilter>("all");
  const [rootFilter, setRootFilter] = useState<string>("all");

  const [pinOverrides, setPinOverrides] = useState<Record<string, boolean>>({});
  const [pinBusy, setPinBusy] = useState<Record<string, boolean>>({});

  const [sharedOverrides, setSharedOverrides] = useState<Record<string, string>>({});
  const [shareDrawer, setShareDrawer] = useState<ShareDrawerState | null>(null);
  const [confirmingShare, setConfirmingShare] = useState(false);
  const shareReqSeq = useRef(0);

  const unifiedRows = useMemo<UnifiedSkillRow[]>(() => {
    const teamById = new Map<string, SkillSummary>();
    const teamByKey = new Map<string, SkillSummary>();
    for (const team of data.skills) {
      teamById.set(team.id, team);
      teamByKey.set(team.slug.toLowerCase(), team);
      teamByKey.set(team.name.toLowerCase(), team);
    }

    const isMountedOnMine = (team: SkillSummary | null): boolean =>
      Boolean(team && myAgent && team.mounts.some((mount) => mount.agentId === myAgent.id && mount.enabled));

    const orderedMachine = [...data.machine].sort(
      (a, b) => rootPriority(a.sourceRoot) - rootPriority(b.sourceRoot) || a.name.localeCompare(b.name)
    );

    const seenLocal = new Set<string>();
    const matchedTeamIds = new Set<string>();
    const rows: UnifiedSkillRow[] = [];

    for (const local of orderedMachine) {
      const lower = local.name.toLowerCase();
      if (seenLocal.has(lower)) continue;
      seenLocal.add(lower);

      const overrideId = sharedOverrides[local.name] ?? null;
      const candidateId = overrideId ?? local.sharedSkillId;
      const matchedTeam =
        (candidateId ? teamById.get(candidateId) : undefined) ??
        teamByKey.get(lower) ??
        teamByKey.get(normalizeSlug(local.name)) ??
        null;

      const teamSkillId = matchedTeam?.id ?? candidateId ?? null;
      if (teamSkillId) matchedTeamIds.add(teamSkillId);

      const localDesc = local.description.trim();
      const description =
        localDesc && localDesc !== local.name
          ? localDesc
          : matchedTeam?.description.trim() ?? "";

      rows.push({
        key: `local:${lower}`,
        name: local.name,
        description,
        localName: local.name,
        localRoot: local.sourceRoot,
        teamSkillId,
        teamAuthor: matchedTeam?.createdBy?.displayName ?? null,
        pinned: local.pinned || isMountedOnMine(matchedTeam),
      });
    }

    for (const team of data.skills) {
      if (matchedTeamIds.has(team.id)) continue;
      rows.push({
        key: `team:${team.id}`,
        name: team.name,
        description: team.description.trim(),
        localName: null,
        localRoot: null,
        teamSkillId: team.id,
        teamAuthor: team.createdBy?.displayName ?? null,
        pinned: isMountedOnMine(team),
      });
    }

    rows.sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.name.localeCompare(b.name));
    return rows;
  }, [data.machine, data.skills, myAgent, sharedOverrides]);

  const existingRoots = useMemo(() => {
    const present = new Set<string>();
    for (const row of unifiedRows) {
      if (row.localRoot) present.add(row.localRoot);
    }
    const ordered: string[] = ROOT_ORDER.filter((root) => present.has(root));
    for (const root of present) {
      if (!ordered.includes(root)) ordered.push(root);
    }
    return ordered;
  }, [unifiedRows]);

  const effectiveRootFilter = rootFilter !== "all" && existingRoots.includes(rootFilter) ? rootFilter : "all";

  function isRowPinned(row: UnifiedSkillRow): boolean {
    if (row.key in pinOverrides) return pinOverrides[row.key];
    return row.pinned;
  }

  const filteredRows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return unifiedRows.filter((row) => {
      if (filter === "pinned") {
        const pinned = row.key in pinOverrides ? pinOverrides[row.key] : row.pinned;
        if (!pinned) return false;
      } else if (filter === "local") {
        if (!row.localName) return false;
        if (effectiveRootFilter !== "all" && row.localRoot !== effectiveRootFilter) return false;
      } else if (filter === "team") {
        if (!row.teamSkillId) return false;
      }

      if (!needle) return true;
      return (
        row.name.toLowerCase().includes(needle) ||
        row.description.toLowerCase().includes(needle) ||
        (row.localRoot ? row.localRoot.toLowerCase().includes(needle) : false) ||
        (row.teamAuthor ? row.teamAuthor.toLowerCase().includes(needle) : false)
      );
    });
  }, [effectiveRootFilter, filter, pinOverrides, query, unifiedRows]);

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
    setShareDrawer(null);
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

  async function handleTogglePin(row: UnifiedSkillRow, next: boolean) {
    if (pinBusy[row.key]) return;
    const prev = isRowPinned(row);
    setPinBusy((current) => ({ ...current, [row.key]: true }));
    setPinOverrides((current) => ({ ...current, [row.key]: next }));
    const res = await safeAction(() =>
      toggleUnifiedSkillPinAction(
        workspaceId,
        { localSlug: row.localName, teamSkillId: row.teamSkillId },
        next
      )
    );
    setPinBusy((current) => {
      const copy = { ...current };
      delete copy[row.key];
      return copy;
    });
    if (!res.ok) {
      setPinOverrides((current) => ({ ...current, [row.key]: prev }));
      toast(t(res.error));
      return;
    }
    router.refresh();
  }

  async function handleOpenSharePreview(localName: string) {
    if (runnerOffline || confirmingShare) return;
    if (shareDrawer?.localName === localName) {
      shareReqSeq.current += 1;
      setShareDrawer(null);
      return;
    }
    const seq = ++shareReqSeq.current;
    setShareDrawer({ status: "loading", localName });
    const res = await safeAction(() => previewShareMachineSkillAction(workspaceId, localName));
    if (seq !== shareReqSeq.current) return;
    if (!res.ok) {
      setShareDrawer({ status: "error", localName, error: res.error });
      return;
    }
    setShareDrawer({ status: "ready", localName, preview: res.data });
  }

  async function handleConfirmShare(localName: string, displayName: string) {
    if (confirmingShare || runnerOffline) return;
    setConfirmingShare(true);
    const res = await safeAction(() => shareMachineSkillAction(workspaceId, localName));
    setConfirmingShare(false);
    if (!res.ok) {
      toast(t(res.error));
      return;
    }
    setSharedOverrides((current) => ({ ...current, [localName]: res.data.id }));
    setShareDrawer(null);
    toast(t("Shared {name} with team", { name: displayName }));
    router.refresh();
  }

  return (
    <div className="space-y-4" data-testid="settings-skills">
      <p className="max-w-[66ch] text-small leading-relaxed text-muted">
        {t("Every skill works on demand via @skill in chat, or ask your Agent to create or install one. Turn on Always on only for skills you want loaded in every chat.")}
      </p>

      {/* Action strip */}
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
          {data.serverMode && (
            <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-caption text-muted max-[520px]:ml-0">
              <i
                className={`inline-block size-[6px] rounded-full ${data.runnerOnline ? "bg-text" : "bg-faint"}`}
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

        {installOpen && (
          <form
            data-testid="skills-install-url-form"
            onSubmit={(event) => {
              event.preventDefault();
              void handleInstallExternal();
            }}
            className="space-y-2.5 rounded-[10px] border border-border bg-surface/60 p-3.5"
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
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
              <label className="inline-flex cursor-pointer items-center gap-2 text-small text-muted">
                <input
                  type="checkbox"
                  checked={shareAfterInstall}
                  onChange={(event) => setShareAfterInstall(event.target.checked)}
                  className="size-3.5 accent-[var(--color-text)]"
                />
                <span>{t("Also share with team")}</span>
              </label>
              <span className="text-caption text-faint">
                {t("Only SKILL.md is downloaded; no external scripts run.")}
              </span>
            </div>
            {installError && (
              <p role="alert" className="text-small text-danger">
                {t(installError)}
              </p>
            )}
          </form>
        )}
      </div>

      {/* Filter strip */}
      {unifiedRows.length > 0 && (
        <div className="space-y-2">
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
                placeholder={t("Filter skills…")}
                aria-label={t("Filter skills…")}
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
            <Segmented<SkillFilter>
              label={t("Filter skills")}
              value={filter}
              onChange={(next) => {
                setFilter(next);
                if (next !== "local") setRootFilter("all");
              }}
              options={[
                { value: "all", label: t("All") },
                { value: "pinned", label: t("Always on") },
                { value: "local", label: t("Local") },
                { value: "team", label: t("Team") },
              ]}
            />
          </div>

          {filter === "local" && existingRoots.length > 1 && (
            <div
              role="radiogroup"
              aria-label={t("Skill folder")}
              className="tacos-no-scrollbar flex max-w-full items-center gap-1.5 overflow-x-auto"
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
                {t("All folders")}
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

      {/* Unified deduplicated table */}
      {unifiedRows.length === 0 ? (
        <div className="rounded-[10px] border border-border bg-bg px-4 py-7 text-center">
          <p className="mx-auto max-w-[48ch] text-small leading-relaxed text-muted">
            {t("No skills yet. Ask My agent in chat to create or install one, install from a URL above, or place a SKILL.md folder in ~/.agents/skills.")}
          </p>
        </div>
      ) : filteredRows.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border bg-bg px-4 py-4 text-small text-muted">
          <span>
            {filter === "pinned" && !query.trim()
              ? t("No skills are set to Always on yet. Every skill still works on demand via @skill.")
              : t("No skills match your filter.")}
          </span>
          {(query.trim() || filter !== "all" || effectiveRootFilter !== "all") && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setFilter("all");
                setRootFilter("all");
              }}
              className={SETTINGS_GHOST_BTN}
            >
              {t("Reset filter")}
            </button>
          )}
        </div>
      ) : (
        <div className="divide-y divide-border-soft overflow-hidden rounded-[10px] border border-border bg-bg">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3.5 bg-surface/50 px-3.5 py-2 text-caption font-medium text-faint max-[600px]:hidden">
            <span>{t("Skill")}</span>
            <div className="flex shrink-0 items-center gap-3.5">
              <span className="w-[82px] text-center">{t("Always on")}</span>
              <span className="w-[88px]" />
            </div>
          </div>
          {filteredRows.map((row) => {
            const pinned = isRowPinned(row);
            const drawerOpen = Boolean(row.localName && !row.teamSkillId && shareDrawer?.localName === row.localName);
            return (
              <div
                key={row.key}
                data-unified-skill={row.name}
                data-machine-skill={row.localName ?? undefined}
                data-team-skill={row.teamSkillId ?? undefined}
              >
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3.5 px-3.5 py-3 transition-colors hover:bg-surface/70 max-[600px]:grid-cols-1 max-[600px]:gap-2.5">
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="min-w-0 truncate text-body font-medium text-text">{row.name}</span>
                      {row.localRoot && (
                        <span className="inline-flex h-[18px] shrink-0 items-center rounded-[5px] border border-border bg-surface px-1.5 font-mono text-caption text-faint">
                          {shortRoot(row.localRoot)}
                        </span>
                      )}
                      {row.localRoot && row.teamSkillId && (
                        <span className="inline-flex h-[18px] shrink-0 items-center rounded-[5px] bg-elevated px-1.5 text-caption text-muted">
                          {t("Shared")}
                        </span>
                      )}
                      {!row.localRoot && row.teamSkillId && (
                        <span className="inline-flex h-[18px] max-w-[160px] shrink-0 items-center truncate rounded-[5px] bg-elevated px-1.5 text-caption text-muted">
                          {row.teamAuthor ? t("Team · {name}", { name: row.teamAuthor }) : t("Team")}
                        </span>
                      )}
                    </div>
                    {row.description && row.description !== row.name && (
                      <p className="mt-0.5 truncate text-small text-faint" title={row.description}>
                        {row.description}
                      </p>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-3.5 max-[600px]:w-full max-[600px]:justify-between">
                    <div className="flex w-[82px] shrink-0 items-center justify-center max-[600px]:w-auto max-[600px]:justify-start">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-small text-muted">
                        <span className="hidden max-[600px]:inline">{t("Always on")}</span>
                        <Switch
                          checked={pinned}
                          disabled={Boolean(pinBusy[row.key])}
                          label={t("Always on: {name}", { name: row.name })}
                          onChange={(next) => void handleTogglePin(row, next)}
                        />
                      </label>
                    </div>

                    <div className="flex w-[88px] shrink-0 items-center justify-end max-[600px]:w-auto">
                      {row.teamSkillId ? (
                        <Link
                          href={`/${workspaceId}/team/skills/${row.teamSkillId}`}
                          className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-small text-muted transition-colors hover:bg-elevated hover:text-text"
                        >
                          <span>{t("View")}</span>
                          <ArrowUpRight size={12} className="text-faint" aria-hidden />
                        </Link>
                      ) : row.localName ? (
                        <button
                          type="button"
                          disabled={runnerOffline || confirmingShare}
                          aria-expanded={drawerOpen}
                          onClick={() => void handleOpenSharePreview(row.localName!)}
                          className="inline-flex h-[28px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-bg px-2.5 text-small text-text transition-colors hover:bg-active disabled:cursor-not-allowed disabled:opacity-45"
                          data-testid={`skills-share-${row.localName}`}
                        >
                          <Share2 size={12} className="text-muted" aria-hidden />
                          <span>{t("Share")}</span>
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>

                {drawerOpen && shareDrawer && (
                  <div
                    data-testid="skills-share-preview"
                    className="space-y-2.5 border-t border-border-soft bg-surface/60 px-3.5 py-3"
                  >
                    {shareDrawer.status === "loading" ? (
                      <p role="status" className="text-small text-faint">
                        {t("Inspecting skill files…")}
                      </p>
                    ) : shareDrawer.status === "error" ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-small">
                        <span role="alert" className="text-danger">
                          {t(shareDrawer.error)}
                        </span>
                        <button
                          type="button"
                          onClick={() => setShareDrawer(null)}
                          className={SETTINGS_GHOST_BTN}
                        >
                          {t("Cancel")}
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <span className="text-small font-medium text-text">
                            {t("Share {name} to team", { name: shareDrawer.preview.name })}
                          </span>
                          <span className="text-caption tabular-nums text-faint">
                            {t("{count} files", { count: String(shareDrawer.preview.files.length) })}
                          </span>
                        </div>

                        {shareDrawer.preview.files.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {shareDrawer.preview.files.slice(0, 12).map((filePath) => (
                              <span
                                key={filePath}
                                className="inline-flex h-[20px] max-w-full items-center truncate rounded-[5px] border border-border bg-bg px-1.5 font-mono text-caption text-muted"
                              >
                                {filePath}
                              </span>
                            ))}
                            {shareDrawer.preview.files.length > 12 && (
                              <span className="inline-flex h-[20px] items-center rounded-[5px] bg-elevated px-1.5 text-caption tabular-nums text-faint">
                                {t("+{count} more", { count: String(shareDrawer.preview.files.length - 12) })}
                              </span>
                            )}
                          </div>
                        )}

                        {shareDrawer.preview.skipped.length > 0 && (
                          <div className="flex items-start gap-2 rounded-lg border border-border bg-bg px-2.5 py-2 text-meta text-muted">
                            <Shield size={14} className="mt-0.5 shrink-0 text-muted" aria-hidden />
                            <div className="min-w-0 space-y-1">
                              <div>
                                {t("Skipped {count} private or ignored files:", {
                                  count: String(shareDrawer.preview.skipped.length),
                                })}
                              </div>
                              <div className="flex flex-wrap items-center gap-1">
                                {shareDrawer.preview.skipped.slice(0, 12).map((skipped) => (
                                  <span
                                    key={skipped.path}
                                    title={skipped.reason}
                                    className="inline-flex max-w-full items-center truncate rounded-[5px] border border-border bg-surface px-1.5 py-px font-mono text-caption text-faint"
                                  >
                                    {skipped.path}
                                  </span>
                                ))}
                                {shareDrawer.preview.skipped.length > 12 && (
                                  <span className="text-caption tabular-nums text-faint">
                                    {t("+{count} more", {
                                      count: String(shareDrawer.preview.skipped.length - 12),
                                    })}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        )}

                        <div className="flex items-center justify-end gap-2 pt-0.5">
                          <button
                            type="button"
                            disabled={confirmingShare}
                            onClick={() => setShareDrawer(null)}
                            className={SETTINGS_GHOST_BTN}
                          >
                            {t("Cancel")}
                          </button>
                          <button
                            type="button"
                            disabled={confirmingShare || runnerOffline}
                            onClick={() =>
                              void handleConfirmShare(row.localName!, shareDrawer.preview.name)
                            }
                            className={SETTINGS_PRIMARY_BTN}
                            data-testid="skills-confirm-share"
                          >
                            {confirmingShare ? t("Sharing…") : t("Confirm share")}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
