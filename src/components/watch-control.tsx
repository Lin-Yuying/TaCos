"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, BellOff } from "lucide-react";
import { useT } from "@/components/i18n-context";
import { useLiveTick } from "@/components/live-refresh";
import { setWatchAction, watchStateAction } from "@/app/actions";
import type { WatchScopeType } from "@/lib/constants";
import type { WatchState } from "@/lib/watchers";

function followButtonClass(following: boolean) {
  return `inline-flex h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-small font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring aria-disabled:cursor-wait ${following
    ? "border border-border-strong bg-elevated px-2 text-text hover:bg-active"
    : "w-7 text-muted hover:bg-elevated hover:text-text"}`;
}

function FollowButtonContent({ following, muted }: { following: boolean; muted: boolean }) {
  const t = useT();
  return <>
    {following && muted ? <BellOff size={15} aria-hidden /> : <Bell size={15} aria-hidden />}
    <span className={following ? undefined : "sr-only"}>{t(following ? "Following" : "Follow")}</span>
  </>;
}

export function TaskFollowButton({ following, muted, busy, onToggle, scope = "issue", iconOnly = false }: {
  scope?: WatchScopeType;
  /** The task panel's bell (design-final p02): the icon alone, darker while you follow. */
  iconOnly?: boolean;
  following: boolean;
  muted: boolean;
  busy: boolean;
  onToggle: () => void;
}) {
  const t = useT();
  return (
    <button
      type="button"
      data-testid={`watch-button-${scope}`}
      aria-label={t("Follow")}
      aria-pressed={following}
      aria-disabled={busy || undefined}
      title={t(following ? "Unfollow" : "Follow")}
      onClick={() => { if (!busy) onToggle(); }}
      className={iconOnly
        ? `inline-flex size-[30px] shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-elevated hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring aria-disabled:cursor-wait ${following ? "text-text" : "text-muted"}`
        : followButtonClass(following)}
    >
      {iconOnly
        ? <>{following && muted ? <BellOff size={15} aria-hidden /> : <Bell size={15} aria-hidden />}<span className="sr-only">{t(following ? "Following" : "Follow")}</span></>
        : <FollowButtonContent following={following} muted={muted} />}
    </button>
  );
}

// U-11: one Follow control for tasks, projects and documents. It owns its state so the
// task panel, project header and document header can drop it in without extra props.
export function WatchControl({
  workspaceId,
  scopeType,
  scopeId,
  iconOnly,
}: {
  workspaceId: string;
  scopeType: WatchScopeType;
  scopeId: string;
  iconOnly?: boolean;
}) {
  const t = useT();
  const live = useLiveTick();
  const [state, setState] = useState<WatchState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadedAt = useRef(0);
  const pending = useRef(false);
  const revision = useRef(0);

  const refresh = useCallback(async () => {
    const version = revision.current;
    if (pending.current) return;
    try {
      const result = await watchStateAction(workspaceId, scopeType, scopeId);
      if (result.ok && !pending.current && version === revision.current) {
        setState(result.data);
        setError(null);
      }
    } catch {
      // A transient read failure leaves the last state in place.
    }
  }, [workspaceId, scopeType, scopeId]);

  useEffect(() => {
    loadedAt.current = Date.now();
    // Load the watcher state when the control mounts.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);

  // Live refresh: other members' follows change the watcher list, but polling it on
  // every workspace tick is wasteful, so debounce to five seconds.
  useEffect(() => {
    if (Date.now() - loadedAt.current < 5_000) return;
    loadedAt.current = Date.now();
    void refresh();
  }, [live, refresh]);

  async function apply(work: () => Promise<{ ok: boolean; data?: WatchState; error?: string }>) {
    if (pending.current) return;
    pending.current = true;
    revision.current += 1;
    setBusy(true);
    setError(null);
    try {
      const result = await work();
      if (result.ok && result.data) setState(result.data);
      else if (!result.ok) setError(result.error ?? "Could not save. Retry.");
    } catch {
      setError("Could not save. Retry.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const following = state?.following ?? false;
  const muted = state?.muted ?? false;
  return (
    <span className="relative inline-flex shrink-0 items-center" data-testid={`watch-${scopeType}`}>
      <TaskFollowButton scope={scopeType} iconOnly={iconOnly} following={following} muted={muted} busy={busy} onToggle={() => void apply(async () => {
        let current = state;
        // A click during initial loading must read the actual state before toggling.
        if (!current) {
          const result = await watchStateAction(workspaceId, scopeType, scopeId);
          if (!result.ok) return result;
          current = result.data;
          setState(current);
        }
        return setWatchAction(workspaceId, scopeType, scopeId, !current.following);
      })} />
      {error && <span className="absolute right-0 top-full z-10 mt-1 w-max max-w-[180px] rounded-md border border-border bg-bg px-2 py-1 text-caption text-danger shadow-sm" role="alert">{t(error)}</span>}
    </span>
  );
}
