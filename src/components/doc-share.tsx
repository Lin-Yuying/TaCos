"use client";
import { OptionSearch, matchesOption } from "@/components/ui/option-search";

import { useEffect, useRef, useState } from "react";
import { Bot, BotOff, Check, ChevronDown, Eye, Globe, Lock, Users } from "lucide-react";
import { useUI } from "@/components/ui-context";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { AssigneeAvatar } from "@/components/issue-table";
import { AgentFace } from "@/components/team-view";
import { Switch } from "@/components/ui/dialog-frame";
import { editedWords } from "@/components/docs-index";
import { useLocale, useT } from "@/components/i18n-context";
import {
  listPageAccessAction,
  listPageReadsAction,
  setPageMemberLevelAction,
  setPageShareLevelAction,
} from "@/app/pages-actions";
import type { Member } from "@/lib/issues";
import type { PageReadReceipt } from "@/lib/pages";
import { PAGE_LEVELS, type PageLevel } from "@/lib/page-level";

const LEVEL_LABEL: Record<PageLevel, string> = {
  view: "Can view",
  comment: "Can comment",
  edit: "Can edit",
};

function LevelSelect({
  value,
  label,
  extra,
  onChange,
  disabled,
}: {
  disabled?: boolean;
  value: string;
  label: string;
  extra?: string;
  onChange: (next: string) => void;
}) {
  const t = useT();
  return (
    <span className="relative inline-flex shrink-0 items-center">
      <select
        disabled={disabled}
        value={value}
        aria-label={label}
        onChange={(event) => onChange(event.target.value)}
        className="h-[26px] appearance-none rounded-[7px] border border-border bg-bg pl-2 pr-6 text-small text-text transition-colors hover:border-border-strong"
      >
        {extra && <option value="">{extra}</option>}
        {PAGE_LEVELS.map((level) => (
          <option key={level} value={level}>
            {t(LEVEL_LABEL[level])}
          </option>
        ))}
      </select>
      <ChevronDown size={12} className="pointer-events-none absolute right-1.5 text-faint" />
    </span>
  );
}

const SHARE_BTN =
  "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-small text-muted transition-colors hover:bg-active hover:text-text data-[state=open]:bg-elevated data-[state=open]:text-text [&>svg]:size-3.5";

/**
 * Unmistakable document visibility & permission pill:
 * - Private (`Lock`) / Project shared (`Users`) / Workspace (`Globe`)
 * - Clicking always opens the permissions panel (never blindly toggles public)
 * - Clearly shows & controls whether agents can read this document
 */
export function DocShareMenu({
  workspaceId,
  pageId,
  ownerId,
  isOwner,
  canManageAccess,
  projectName,
  shared,
  agentReadable,
  canEdit,
  canComment,
  members,
  onToggleShared,
  onToggleAgentReadable,
}: {
  workspaceId: string;
  pageId: string;
  ownerId: string;
  isOwner: boolean;
  canManageAccess?: boolean;
  projectName?: string | null;
  shared: boolean;
  agentReadable: boolean;
  canEdit?: boolean;
  canComment?: boolean;
  members: Member[];
  onToggleShared: () => Promise<void>;
  onToggleAgentReadable: (next: boolean) => Promise<void>;
}) {
  const t = useT();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [memberQuery, setMemberQuery] = useState("");
  const { confirm } = useUI();
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [accessReady, setAccessReady] = useState(false);
  const [level, setLevel] = useState<PageLevel>("edit");
  const [people, setPeople] = useState<Record<string, PageLevel>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!shared || !isOwner) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setAccessReady(false);
      return;
    }
    if (!open && accessReady) return;
    let live = true;
    void listPageAccessAction(workspaceId, pageId)
      .then((result) => {
        if (!live) return;
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setLevel(result.data.level);
        setPeople(result.data.people);
        setAccessReady(true);
        setError(null);
      })
      .catch(() => {
        if (live) setError("Could not load permissions. Retry.");
      });
    return () => {
      live = false;
    };
  }, [workspaceId, pageId, shared, isOwner, open, accessReady, attempt]);

  async function change(
    work: () => Promise<{ ok: boolean; error?: string }>,
    done?: () => void,
    confirmChange = true
  ) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      if (
        confirmChange &&
        !(await confirm(t("Change permissions for this document and all its children?"), {
          action: t("Change permissions"),
          tone: "primary",
        }))
      )
        return;
      const result = await work();
      if (!result.ok) {
        setError(result.error ?? "Could not save. Retry.");
        return;
      }
      done?.();
      setError(null);
    } catch {
      setError("Could not save. Retry.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  async function changeLevel(next: PageLevel) {
    await change(() => setPageShareLevelAction(workspaceId, pageId, next), () => setLevel(next));
  }

  async function changePerson(userId: string, next: PageLevel | null) {
    await change(
      () => setPageMemberLevelAction(workspaceId, pageId, userId, next),
      () =>
        setPeople((current) => {
          const rest = { ...current };
          delete rest[userId];
          return next ? { ...rest, [userId]: next } : rest;
        })
    );
  }

  const visibilityLabel = !shared
    ? t("Private")
    : projectName
      ? t("Project shared")
      : t("Workspace shared");

  const visibilityIcon = !shared ? (
    <Lock size={13} aria-hidden />
  ) : projectName ? (
    <Users size={13} aria-hidden />
  ) : (
    <Globe size={13} aria-hidden />
  );

  const scopeDescription = !shared
    ? t("Only you can see this document")
    : projectName
      ? t("Members of {project} can see this document", { project: projectName })
      : t("Every member can see this document");

  const agentDescription = !agentReadable
    ? t("All agents are blocked from reading or editing this document.")
    : !shared
      ? t("Only your personal agent can read this; teammates' and shared agents cannot.")
      : projectName
        ? t("Agents of {project} members and shared agents in this project can read this.", {
            project: projectName,
          })
        : t("Workspace members' agents and shared agents can read this.");

  const canSwitchAgent = Boolean(isOwner || canManageAccess);

  return (
    <Dropdown.Root open={open} onOpenChange={setOpen} modal={false}>
      <Dropdown.Trigger asChild>
        <button
          ref={trigger}
          type="button"
          data-doc-visibility
          data-doc-shared={shared ? "" : undefined}
          aria-label={visibilityLabel}
          title={
            !agentReadable
              ? `${visibilityLabel} · ${t("Agents blocked")}`
              : projectName && shared
                ? `${visibilityLabel} · ${projectName}`
                : visibilityLabel
          }
          className={SHARE_BTN}
        >
          {visibilityIcon}
          <span className="max-[600px]:hidden">{visibilityLabel}</span>
          {!agentReadable && (
            <BotOff size={12} className="shrink-0 text-faint" aria-label={t("Agents blocked")} />
          )}
        </button>
      </Dropdown.Trigger>

      <Dropdown.Portal>
        <Dropdown.Content
          ref={panel}
          align="end"
          collisionPadding={8}
          sideOffset={6}
          onEscapeKeyDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (
              event.key !== "Escape" &&
              (event.target as HTMLElement).closest("input,select,textarea")
            ) {
              event.stopPropagation();
            }
          }}
          style={{
            width: 332,
            maxWidth: "min(calc(100vw - 16px), var(--radix-dropdown-menu-content-available-width))",
            maxHeight: "var(--radix-dropdown-menu-content-available-height)",
          }}
          className="tacos-popover z-[80] overflow-y-auto rounded-xl border border-border bg-overlay p-2 text-body shadow-[var(--shadow-popover)]"
        >
          <div data-doc-share className="space-y-2 text-small">
            {/* Visibility scope */}
            <div>
              <div className="px-1.5 pb-1 text-caption font-medium text-faint">
                {t("Access scope")}
              </div>
              {isOwner ? (
                <div className="space-y-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (shared) {
                        void change(async () => {
                          await onToggleShared();
                          return { ok: true };
                        }, undefined, false);
                      }
                    }}
                    className={`flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors ${
                      !shared ? "bg-elevated text-text" : "text-muted hover:bg-surface hover:text-text"
                    }`}
                  >
                    <Lock size={14} className="mt-0.5 shrink-0" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-text">{t("Private")}</span>
                      <span className="mt-0.5 block text-caption text-faint">
                        {t("Only you can see this document")}
                      </span>
                    </span>
                    {!shared && <Check size={14} className="mt-0.5 shrink-0 text-text" aria-hidden />}
                  </button>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (!shared) {
                        void change(async () => {
                          await onToggleShared();
                          return { ok: true };
                        }, undefined, false);
                      }
                    }}
                    className={`flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors ${
                      shared ? "bg-elevated text-text" : "text-muted hover:bg-surface hover:text-text"
                    }`}
                  >
                    {projectName ? (
                      <Users size={14} className="mt-0.5 shrink-0" aria-hidden />
                    ) : (
                      <Globe size={14} className="mt-0.5 shrink-0" aria-hidden />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-text">
                        {projectName ? t("Project shared") : t("Workspace shared")}
                      </span>
                      <span className="mt-0.5 block text-caption text-faint">
                        {projectName
                          ? t("Members of {project} can see this document", { project: projectName })
                          : t("Every member can see this document")}
                      </span>
                    </span>
                    {shared && <Check size={14} className="mt-0.5 shrink-0 text-text" aria-hidden />}
                  </button>
                </div>
              ) : (
                <div className="rounded-lg bg-surface px-2.5 py-2">
                  <div className="flex items-center gap-1.5 font-medium text-text">
                    {visibilityIcon}
                    <span>{visibilityLabel}</span>
                    {!canEdit && (
                      <span className="ml-auto text-caption font-normal text-faint">
                        {t(canComment ? "Can comment" : "Can view")}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-caption text-muted">{scopeDescription}</p>
                </div>
              )}
            </div>

            {/* Per-member levels when shared & owner */}
            {shared && isOwner && (
              <div className="border-t border-border-soft pt-2">
                <div className="flex items-center gap-2 px-1.5 py-0.5">
                  <span className="min-w-0 flex-1 text-text">
                    {projectName ? t("Project members") : t("Everyone")}
                  </span>
                  <LevelSelect
                    disabled={busy || !accessReady}
                    value={level}
                    label={t("Everyone")}
                    onChange={(next) => void changeLevel(next as PageLevel)}
                  />
                </div>
                <div className="mt-2 px-1.5 pb-1 text-caption text-faint">
                  {t("Set individually")}
                </div>
                {members.length > 6 && (
                  <div className="px-1.5 pb-1">
                    <OptionSearch
                      value={memberQuery}
                      onChange={setMemberQuery}
                      selected={Object.keys(people).length}
                    />
                  </div>
                )}
                <div className="max-h-44 overflow-y-auto">
                  {members
                    .filter(
                      (member) =>
                        member.id !== ownerId &&
                        matchesOption(memberQuery, member.displayName, member.username)
                    )
                    .map((member) => (
                      <div key={member.id} className="flex items-center gap-2 px-1.5 py-1">
                        <AssigneeAvatar
                          displayName={member.displayName}
                          avatar={member.avatar}
                          size={16}
                        />
                        <span className="min-w-0 flex-1 truncate text-text">
                          {member.displayName}
                        </span>
                        <LevelSelect
                          disabled={busy || !accessReady}
                          value={people[member.id] ?? ""}
                          label={member.displayName}
                          extra={t("Same as everyone")}
                          onChange={(next) =>
                            void changePerson(member.id, (next || null) as PageLevel | null)
                          }
                        />
                      </div>
                    ))}
                </div>
                {!accessReady && !error && (
                  <p role="status" className="px-1.5 py-1 text-caption text-faint">
                    {t("Loading…")}
                  </p>
                )}
              </div>
            )}

            {/* Agent visibility */}
            <div className="border-t border-border-soft pt-2" data-testid="doc-agent-access">
              <div className="flex items-center justify-between gap-2 px-1.5 py-1">
                <span className="flex items-center gap-1.5 font-medium text-text">
                  {agentReadable ? (
                    <Bot size={14} className="shrink-0 text-muted" aria-hidden />
                  ) : (
                    <BotOff size={14} className="shrink-0 text-faint" aria-hidden />
                  )}
                  {t("Allow agents to read")}
                </span>
                {canSwitchAgent ? (
                  <Switch
                    checked={agentReadable}
                    disabled={busy}
                    label={t("Allow agents to read")}
                    onChange={(next) =>
                      void change(
                        async () => {
                          await onToggleAgentReadable(next);
                          return { ok: true };
                        },
                        undefined,
                        false
                      )
                    }
                  />
                ) : (
                  <span className="text-caption text-faint">
                    {agentReadable ? t("Allowed") : t("Disabled")}
                  </span>
                )}
              </div>
              <p className="mt-0.5 px-1.5 pb-0.5 text-caption leading-relaxed text-faint">
                {agentDescription}
              </p>
            </div>

            {error && (
              <div className="px-1.5 py-1 text-small text-danger">
                {t(error)}{" "}
                <button
                  type="button"
                  onClick={() => setAttempt((old) => old + 1)}
                  className="underline"
                >
                  {t("Retry")}
                </button>
              </div>
            )}
          </div>
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

/** Quiet "Viewed by" popover showing every person and agent who read this document and when. */
export function DocReadersMenu({
  workspaceId,
  pageId,
  currentUserId,
}: {
  workspaceId: string;
  pageId: string;
  currentUserId: string;
}) {
  const t = useT();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [reads, setReads] = useState<PageReadReceipt[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    setError(null);
    void listPageReadsAction(workspaceId, pageId)
      .then((result) => {
        if (!live) return;
        if (result.ok) setReads(result.data);
        else setError(result.error);
      })
      .catch(() => {
        if (live) setError("Could not load view history.");
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [open, workspaceId, pageId]);

  const formatExact = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(locale === "zh" ? "zh-CN" : "en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  return (
    <Dropdown.Root open={open} onOpenChange={setOpen} modal={false}>
      <Dropdown.Trigger asChild>
        <button
          type="button"
          data-testid="doc-readers-trigger"
          aria-label={t("Viewed by")}
          title={t("Viewed by")}
          className="grid size-7 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-active hover:text-text data-[state=open]:bg-elevated data-[state=open]:text-text"
        >
          <Eye size={15} aria-hidden />
        </button>
      </Dropdown.Trigger>

      <Dropdown.Portal>
        <Dropdown.Content
          align="end"
          collisionPadding={8}
          sideOffset={6}
          onEscapeKeyDown={(event) => event.stopPropagation()}
          style={{
            width: 300,
            maxWidth: "min(calc(100vw - 16px), var(--radix-dropdown-menu-content-available-width))",
            maxHeight: "min(360px, var(--radix-dropdown-menu-content-available-height))",
          }}
          className="tacos-popover z-[80] flex flex-col overflow-hidden rounded-xl border border-border bg-overlay p-2 text-body shadow-[var(--shadow-popover)]"
        >
          <div className="flex shrink-0 items-center justify-between px-1.5 pb-1.5">
            <span className="text-small font-medium text-text">{t("Viewed by")}</span>
            <span className="text-caption text-faint">{t("People and agents")}</span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto" data-testid="doc-readers-list">
            {loading && !reads && (
              <p role="status" className="px-1.5 py-3 text-small text-faint">
                {t("Loading…")}
              </p>
            )}
            {error && (
              <p role="alert" className="px-1.5 py-2 text-small text-danger">
                {t(error)}
              </p>
            )}
            {!loading && !error && reads && reads.length === 0 && (
              <p className="px-1.5 py-3 text-small text-faint">{t("No views yet")}</p>
            )}
            {reads && reads.length > 0 && (
              <div className="space-y-0.5">
                {reads.map((entry) => {
                  const isAgent = entry.viewerKind === "agent";
                  const name = isAgent
                    ? entry.viewerName === "My agent"
                      ? t("My agent")
                      : entry.viewerName
                    : entry.viewerId === currentUserId
                      ? t("You")
                      : entry.viewerName;
                  return (
                    <div
                      key={`${entry.viewerKind}:${entry.viewerId}`}
                      className="flex items-center gap-2.5 rounded-lg px-1.5 py-1.5"
                    >
                      {isAgent ? (
                        <AgentFace size={22} />
                      ) : (
                        <AssigneeAvatar
                          displayName={entry.viewerName}
                          avatar={entry.viewerAvatar}
                          size={22}
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-small text-text">{name}</span>
                          {isAgent && (
                            <span className="shrink-0 rounded bg-surface px-1 py-px text-caption text-faint">
                              {t("Agent")}
                            </span>
                          )}
                        </div>
                        {isAgent && entry.ownerName && (
                          <div className="truncate text-caption text-faint">{entry.ownerName}</div>
                        )}
                      </div>
                      <time
                        dateTime={entry.lastReadAt}
                        title={formatExact(entry.lastReadAt)}
                        className="shrink-0 whitespace-nowrap text-caption tabular-nums text-faint"
                        suppressHydrationWarning
                      >
                        {editedWords(entry.lastReadAt, locale, t)}
                      </time>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
