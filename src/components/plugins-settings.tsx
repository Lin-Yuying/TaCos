"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Bot, CalendarRange, ChartNoAxesColumn, CircleCheck, Download, Eye, FileText, List, Lock, PanelLeft, User, Users, X } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { installPluginAction, removePluginAction, setWorkspacePluginAction } from "@/app/plugin-actions";
import type { PersonalPlugin, PluginSettingsView } from "@/lib/plugins";
import { ICON_BTN } from "@/lib/page-chrome";
import { formatDate } from "@/lib/format";
import { SETTINGS_PRIMARY_BTN } from "@/components/settings-parts";
import { useLocale, useT } from "@/components/i18n-context";

type Ask =
  | { kind: "install"; plugin: PersonalPlugin }
  | { kind: "remove"; plugin: PersonalPlugin }
  | { kind: "off" };

// Remove, Turn off and Cancel are drawn as plain text buttons; Install and the confirm keep a border.
const TEXT_BTN = "inline-flex h-[30px] shrink-0 cursor-pointer items-center whitespace-nowrap rounded-lg px-2.5 text-small text-text transition-colors hover:bg-active disabled:opacity-40";
const BADGE = "inline-flex h-[18px] items-center whitespace-nowrap rounded-[5px] bg-elevated px-1.5 text-caption font-medium text-muted";

/**
 * Settings › Plugins (design-final p24/01–06). Personal plugins each person installs for
 * themselves; workspace plugins the owner or a co-admin turns on or off for everyone. Every
 * change first says what it adds or takes away.
 */
export function PluginsSettings({ workspaceId, view }: { workspaceId: string; view: PluginSettingsView }) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [deleteData, setDeleteData] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { state, installedAt, counts, members, canManage } = view;

  const today = new Date().toISOString().slice(0, 10);
  const installedLine = (plugin: PersonalPlugin, extra?: string) => {
    const at = installedAt[plugin];
    if (!at) return "";
    const when = at.slice(0, 10) === today ? t("Installed today") : t("Installed {date}", { date: at.slice(0, 4) === today.slice(0, 4) ? new Date(at).toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric" }) : formatDate(at, locale) });
    return extra ? `${when} · ${extra}` : when;
  };
  const papers = counts.papers === 1 ? t("1 paper") : t("{n} papers", { n: counts.papers });
  const cyclesText = counts.cycles === 1 ? t("1 cycle") : t("{n} cycles", { n: counts.cycles });
  const initiativesText = counts.initiatives === 1 ? t("1 initiative") : t("{n} initiatives", { n: counts.initiatives });
  const planningData = `${cyclesText} · ${initiativesText}`;

  async function confirmAsk() {
    if (!ask || busy) return;
    setBusy(true);
    setError(null);
    const result = ask.kind === "install" ? await installPluginAction(workspaceId, ask.plugin)
      : ask.kind === "remove" ? await removePluginAction(workspaceId, ask.plugin, deleteData)
      : await setWorkspacePluginAction(workspaceId, "planning", false);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    setAsk(null);
    router.refresh();
  }

  async function turnOn() {
    setError(null);
    const result = await setWorkspacePluginAction(workspaceId, "planning", true);
    if (!result.ok) return setError(result.error);
    router.refresh();
  }

  const installed = (on: boolean, plugin: PersonalPlugin) => on ? (
    <>
      <Ok>{t("Installed")}</Ok>
      <button type="button" onClick={() => { setDeleteData(false); setError(null); setAsk({ kind: "remove", plugin }); }} className={TEXT_BTN} data-testid={`plugin-remove-${plugin}`}>{t("Remove")}</button>
    </>
  ) : (
    <button type="button" onClick={() => { setError(null); setAsk({ kind: "install", plugin }); }} className={SETTINGS_PRIMARY_BTN} data-testid={`plugin-install-${plugin}`}><Download />{t("Install")}</button>
  );

  return (
    <div data-testid="plugins-settings">
      <h2 className="mb-2 text-small font-semibold text-muted">{t("For you")}</h2>
      <div className="space-y-1 rounded-xl border border-border bg-bg p-2">
        <Card icon={<FileText />} name={t("Daily Papers")} badges={[t("Official"), t("Experimental")]} testId="plugin-daily-papers"
          description={t("One paper a day. Paste dated notes from a document, or let a script or My agent post them. Only you see your papers.")}
          meta={state["daily-papers"] ? installedLine("daily-papers", papers) : t("Adds a page, search results and tools for My agent")}
          actions={installed(state["daily-papers"], "daily-papers")} />
        <Card icon={<ChartNoAxesColumn />} name={t("Insights")} badges={[t("Official")]} testId="plugin-insights"
          description={t("Charts of task flow, project progress and agent runs. It only reads, and shows only what you can already see.")}
          meta={state.insights ? installedLine("insights") : t("Adds a page")}
          actions={installed(state.insights, "insights")} />
      </div>
      <p className="mt-3 flex max-w-[58ch] items-start gap-2 text-small leading-relaxed text-faint"><User size={14} className="mt-0.5 shrink-0" aria-hidden />{t("Only you see a plugin you install here. It doesn’t change shared tasks or documents.")}</p>

      <h2 className="mb-2 mt-8 text-small font-semibold text-muted">{t("For this workspace")}</h2>
      <div className="space-y-1 rounded-xl border border-border bg-bg p-2">
        <Card icon={<CalendarRange />} name={t("Planning")} badges={[t("Official")]} testId="plugin-planning"
          description={t("Cycles, roadmap and initiatives. Adds cycle, effort and milestone to every task in this workspace.")}
          meta={`${state.planning ? (members === 1 ? t("On for you") : t("On for all {n} members", { n: members })) : t("Off for everyone")} · ${planningData}`}
          actions={!canManage ? (
            <span className="inline-flex items-center gap-1.5 text-small text-muted"><Lock size={14} className="text-faint" aria-hidden />{state.planning ? t("On for everyone") : t("Off for everyone")}</span>
          ) : state.planning ? (
            <><Ok>{t("On for everyone")}</Ok><button type="button" onClick={() => { setError(null); setAsk({ kind: "off" }); }} className={TEXT_BTN} data-testid="plugin-off-planning">{t("Turn off")}</button></>
          ) : (
            <button type="button" onClick={() => void turnOn()} className={SETTINGS_PRIMARY_BTN} data-testid="plugin-on-planning">{t("Turn on")}</button>
          )} />
      </div>
      <p className="mt-3.5 flex max-w-[58ch] items-start gap-2 text-small leading-relaxed text-faint"><Users size={14} className="mt-0.5 shrink-0" aria-hidden />
        {canManage ? t("Workspace plugins add fields to shared tasks, so they are on or off for everyone. Only you and co-admins can change them.")
          : t("Only the workspace owner or a co-admin can turn workspace plugins on or off.")}
      </p>
      {!ask && error && <p className="mt-2 text-small text-danger">{t(error)}</p>}

      {ask && (
        <Modal open onClose={() => setAsk(null)} title={t("Plugins")} className="!top-[150px] max-w-[520px]" bare>
          <div data-testid="plugin-dialog">
            <div className="flex h-12 items-center gap-1.5 pl-5 pr-2.5 text-small text-muted">
              <span>{t("Plugins")}</span>
              <button type="button" aria-label={t("Close")} onClick={() => setAsk(null)} className={`${ICON_BTN} ml-auto`}><X size={16} /></button>
            </div>
            <div className="flex flex-col gap-3 px-5 pb-4 text-body leading-relaxed">
              {ask.kind === "install" && ask.plugin === "insights" && (
                <>
                  <h3 className="text-lead font-semibold">{t("Install Insights?")}</h3>
                  <Points items={[[<PanelLeft key="p" />, t("An Insights page in your sidebar, under Plugins")], [<Eye key="e" />, t("It only reads. Charts use only the tasks, projects and agent runs you can already see.")]]} />
                  <p className="text-muted">{t("Teammates won’t see it unless they install it too.")}</p>
                </>
              )}
              {ask.kind === "install" && ask.plugin === "daily-papers" && (
                <>
                  <h3 className="text-lead font-semibold">{t("Install Daily Papers?")}</h3>
                  <Points items={[[<PanelLeft key="p" />, t("A Daily Papers page in your sidebar, under Plugins")], [<Bot key="b" />, t("Search results and tools for My agent, for your papers only")]]} />
                  <p className="text-muted">{t("Teammates won’t see it unless they install it too.")}</p>
                </>
              )}
              {ask.kind === "off" && (
                <>
                  <h3 className="text-lead font-semibold">{t("Turn off Planning for everyone?")}</h3>
                  <Points items={[
                    [<PanelLeft key="p" />, t("The Planning page leaves all {n} members’ sidebars", { n: members })],
                    [<List key="l" />, t("Cycle, effort and milestone are hidden on every task, in filters and in search")],
                    [<Bot key="b" />, t("Agents can no longer read or set cycles")],
                  ]} />
                  <p className="text-muted">{t("Nothing is deleted. Turn it on again and the {cycles} and {initiatives} come back as they were.", { cycles: cyclesText, initiatives: initiativesText })}</p>
                </>
              )}
              {ask.kind === "remove" && (
                <>
                  <h3 className="text-lead font-semibold">{t("Remove {name}?", { name: ask.plugin === "insights" ? t("Insights") : t("Daily Papers") })}</h3>
                  {ask.plugin === "daily-papers" ? (
                    <>
                      <p className="text-muted">{t("It leaves your sidebar, search and My agent’s tools. Your {papers} are kept; install it again to get them back.", { papers })}</p>
                      {counts.papers > 0 && (
                        <label className="flex cursor-pointer items-start gap-2.5 rounded-[10px] border border-border px-3 py-2.5">
                          <input type="checkbox" checked={deleteData} onChange={(event) => setDeleteData(event.target.checked)} className="mt-1 size-4 accent-[var(--color-text)]" data-testid="plugin-delete-data" />
                          <span><span className="block">{t("Also delete my {papers}", { papers })}</span><span className="mt-0.5 block text-small text-faint">{t("This can’t be undone.")}</span></span>
                        </label>
                      )}
                    </>
                  ) : (
                    <p className="text-muted">{t("The Insights page leaves your sidebar. Saved views are kept; install it again to get them back.")}</p>
                  )}
                </>
              )}
              {error && <p className="text-small text-danger">{t(error)}</p>}
            </div>
            <div className="flex items-center gap-2 border-t border-border-soft py-3 pl-5 pr-4">
              <span className="flex-1" />
              <button type="button" onClick={() => setAsk(null)} className={TEXT_BTN.replace("text-text", "text-muted")}>{t("Cancel")}</button>
              <button
                type="button"
                onClick={() => void confirmAsk()}
                disabled={busy}
                className={ask.kind === "remove"
                  ? "inline-flex h-[30px] shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-danger/35 bg-bg px-2.5 text-small font-medium text-danger transition-colors hover:bg-danger/10 disabled:opacity-40"
                  : SETTINGS_PRIMARY_BTN}
                data-testid="plugin-confirm"
              >
                {ask.kind === "install" ? t("Install") : ask.kind === "off" ? t("Turn off") : t("Remove")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Card({ icon, name, badges, description, meta, actions, testId }: { icon: ReactNode; name: string; badges: string[]; description: string; meta: string; actions: ReactNode; testId: string }) {
  return (
    <div className="grid grid-cols-[40px_1fr_auto] items-start gap-3.5 rounded-[6px] px-3 py-3 transition-colors hover:bg-surface" data-testid={testId}>
      <span className="grid size-10 place-items-center rounded-[10px] border border-border-soft bg-surface text-muted [&>svg]:size-[18px]" aria-hidden>{icon}</span>
      <div className="min-w-0">
        <div className="flex items-center gap-2 text-body text-text">{name}{badges.map((badge) => <span key={badge} className={BADGE}>{badge}</span>)}</div>
        <div className="mt-1 max-w-[54ch] text-pretty text-small leading-relaxed text-faint">{description}</div>
        <div className="mt-1 text-meta tabular-nums text-faint">{meta}</div>
      </div>
      <div className="flex items-center gap-2">{actions}</div>
    </div>
  );
}

function Ok({ children }: { children: ReactNode }) {
  return <span className="inline-flex items-center gap-1.5 text-small text-muted"><CircleCheck size={14} className="text-[#4cb782]" aria-hidden />{children}</span>;
}

function Points({ items }: { items: [ReactNode, string][] }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0">
      {items.map(([icon, text]) => <li key={text} className="flex items-start gap-2.5"><span className="mt-[3px] shrink-0 text-muted [&>svg]:size-[15px]" aria-hidden>{icon}</span><span>{text}</span></li>)}
    </ul>
  );
}
