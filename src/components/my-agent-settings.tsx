"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  BookOpen, Bot, Brain, Check, ChevronDown, CircleDot, Ellipsis, FileText, Lock, MessageSquare, Pencil, Plus, Settings, ShieldCheck, X,
} from "lucide-react";
import { AgentFace } from "@/components/team-view";
import { Menu, MenuItem } from "@/components/menu";
import { Switch } from "@/components/ui/dialog-frame";
import { useLocale, useT } from "@/components/i18n-context";
import { useUI } from "@/components/ui-context";
import { useAgentModelChoices } from "@/lib/ui/agent-model-choices";
import { nativeEffortLabel, type AgentEngineId, type AgentHarnessOption, type CodexModel } from "@/lib/ai-constants";
import { HARNESS_LABEL } from "@/lib/org/harness-labels";
import type { ProactiveSettings } from "@/lib/org/proactive-choices";
import type { MemoryRowView } from "@/lib/org/my-agent";
import { formatAutomationSchedule, WEEKDAY_NAMES, type PersonalAutomation } from "@/lib/org/personal-automation-text";
import {
  addMemoryAction, addPersonalAutomationAction, forgetMemoryAction, removePersonalAutomationAction, setPersonalAutomationAction, myAgentSettingsAction, setMyAgentRuleAction, setMyProactiveAction, toggleMyAgentSkillAction, updateMemoryAction, updateMyAgentAction,
  type MyAgentSettings, type MyAgentSkillRow, type RuleGroupView,
} from "@/app/my-agent-actions";

/**
 * design-final p16/01–05: My agent's settings, one dialog with six sections. It opens from the
 * sliders button on the My agent page, from "Change the default in My agent settings" and from
 * "See memory", by putting ?settings=<section> on the URL.
 */
export const MY_AGENT_SECTIONS = ["general", "instructions", "skills", "memory", "rules", "proactive"] as const;
export type MyAgentSection = (typeof MY_AGENT_SECTIONS)[number];

/** The link that opens the dialog on this page, keeping the open conversation. */
export function useMyAgentSettingsHref() {
  const pathname = usePathname();
  const params = useSearchParams();
  return (workspaceId: string, section: MyAgentSection) => {
    const onAgentPage = pathname === `/${workspaceId}/agent`;
    const next = new URLSearchParams(onAgentPage ? params.toString() : "");
    next.set("settings", section);
    return `/${workspaceId}/agent?${next.toString()}`;
  };
}

const prettyModel = (label: string) => label.replace(/-(?=[A-Za-z])/g, " ");
const isImeKey = (event: KeyboardEvent) => event.nativeEvent.isComposing || event.keyCode === 229;

function formatMemorySource(source: MemoryRowView["source"], t: ReturnType<typeof useT>): string {
  if (source.kind === "you") return t("Added by you");
  if (source.label === "From chat") return t("From chat");
  if (source.label === "Noted by My agent") return t("Noted by My agent");
  const chatMatch = /^From chat · (.+)$/.exec(source.label);
  if (chatMatch) return t("From chat · {title}", { title: chatMatch[1] });
  const commentMatch = /^From (.+) comment$/.exec(source.label);
  if (commentMatch) return t("From {id} comment", { id: commentMatch[1] });
  const taskMatch = /^From (.+)$/.exec(source.label);
  if (taskMatch) return t("From {id}", { id: taskMatch[1] });
  return t(source.label);
}

const SECTION_LABEL = "text-small text-faint";
const INPUT = "flex h-9 w-full items-center gap-2 rounded-[9px] border border-border bg-bg px-3 text-body text-text outline-none focus:border-border-strong focus:shadow-[0_0_0_3px_var(--color-active)]";
const LIST = "shrink-0 space-y-0.5 rounded-[12px] border border-border p-1.5";
const GROUP_HEAD = "-mb-1.5 mt-2 flex shrink-0 items-center gap-2 text-small font-semibold text-muted";

const APPROVALS = [
  { id: "ask", label: "Every write asks", note: "You allow each change" },
  { id: "auto", label: "Writes go through", note: "Edits run; Ask rules still ask" },
  { id: "full", label: "Full access", note: "Only Ask rules and deletes ask" },
] as const;

export function MyAgentSettingsDialog({ workspaceId, engines }: { workspaceId: string; engines: AgentHarnessOption[] }) {
  const t = useT();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const requested = params.get("settings");
  const section = (MY_AGENT_SECTIONS as readonly string[]).includes(requested ?? "") ? requested as MyAgentSection : requested !== null ? "general" : null;
  const [data, setData] = useState<MyAgentSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const open = section !== null;

  useEffect(() => {
    if (!open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale state when dialog closes
      setError(null);
      setData(null);
      return;
    }
    let live = true;
    setError(null);
    void myAgentSettingsAction(workspaceId)
      .then((result) => {
        if (!live) return;
        if (result.ok) {
          setError(null);
          setData(result.data);
        } else {
          setError(result.error);
        }
      })
      .catch(() => {
        if (live) setError("Could not load settings. Retry.");
      });
    return () => { live = false; };
  }, [open, workspaceId, reloadNonce]);

  const go = (next: MyAgentSection | null) => {
    const query = new URLSearchParams(params.toString());
    if (next) query.set("settings", next);
    else query.delete("settings");
    const text = query.toString();
    router.replace(text ? `${pathname}?${text}` : pathname, { scroll: false });
  };
  const patch = (next: Partial<MyAgentSettings>) => setData((current) => current ? { ...current, ...next } : current);

  const nav: { id: MyAgentSection; label: string; icon: ReactNode; note?: string }[] = [
    { id: "general", label: t("General"), icon: <Settings size={14} /> },
    { id: "instructions", label: t("Instructions"), icon: <FileText size={14} /> },
    { id: "skills", label: t("Skills"), icon: <BookOpen size={14} />, note: data ? String(data.skills.filter((s) => s.enabled).length) : undefined },
    { id: "memory", label: t("Memory"), icon: <Brain size={14} />, note: data ? String(data.memories.length) : undefined },
    { id: "rules", label: t("Rules"), icon: <ShieldCheck size={14} /> },
    { id: "proactive", label: t("Proactive"), icon: <Bot size={14} />, note: data ? t(data.proactive.on ? "On" : "Off") : undefined },
  ];

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) go(null); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="tacos-scrim fixed inset-0 z-[60] bg-[var(--color-scrim)]" />
        <Dialog.Content
          aria-describedby={undefined}
          data-testid="my-agent-settings"
          onEscapeKeyDown={(event) => event.stopPropagation()}
          onOpenAutoFocus={(event) => event.preventDefault()}
          className="tacos-dialog fixed left-1/2 top-12 z-[70] outline-none flex max-h-[calc(100dvh-72px)] w-[820px] max-w-[calc(100vw-32px)] -translate-x-1/2 flex-col overflow-hidden rounded-[14px] bg-bg shadow-[var(--shadow-dialog)]"
        >
          <div className="flex h-12 shrink-0 items-center gap-1.5 pl-5 pr-2.5 text-small text-muted">
            <AgentFace size={20} />
            <Dialog.Title className="m-0 text-small font-medium text-text">{t("My agent")}</Dialog.Title>
            <span>· {t("settings")}</span>
            <span className="flex-1" />
            <Dialog.Close aria-label={t("Close")} className="grid size-[30px] place-items-center rounded-lg text-muted transition-colors hover:bg-active hover:text-text">
              <X size={16} />
            </Dialog.Close>
          </div>
          <div className="grid min-h-[min(520px,calc(100dvh-140px))] flex-1 grid-cols-[180px_1fr] overflow-hidden border-t border-border max-[640px]:grid-cols-1 max-[640px]:grid-rows-[auto_1fr]">
            <nav className="flex flex-col gap-px border-r border-border px-2 py-2.5 max-[640px]:flex-row max-[640px]:overflow-x-auto max-[640px]:border-b max-[640px]:border-r-0 max-[640px]:py-1.5" aria-label={t("My agent settings")}>
              {nav.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`my-agent-settings-${item.id}`}
                  aria-current={item.id === section ? "page" : undefined}
                  onClick={() => go(item.id)}
                  className={`flex h-8 shrink-0 items-center gap-2 rounded-[7px] px-2.5 text-body text-text transition-colors [&>svg]:text-muted ${item.id === section ? "bg-active" : "hover:bg-elevated"}`}
                >
                  {item.icon}
                  {item.label}
                  {item.note && <span className="ml-auto text-small text-faint">{item.note}</span>}
                </button>
              ))}
            </nav>
            <div className="flex min-w-0 flex-col gap-3.5 overflow-y-auto px-6 pb-5 pt-4 max-[640px]:px-4 [&>*]:shrink-0">
              {error ? (
                <div role="alert" className="flex items-center gap-3 text-body text-[#d93025]">
                  <span>{t(error)}</span>
                  <button type="button" onClick={() => setReloadNonce((n) => n + 1)} className="rounded-lg border border-border bg-bg px-2.5 py-1 text-small text-text hover:bg-active">
                    {t("Retry")}
                  </button>
                </div>
              )
                : !data ? <p role="status" className="text-small text-faint">{t("Loading…")}</p>
                : section === "general" ? <General workspaceId={workspaceId} engines={engines} data={data} onChange={patch} />
                : section === "instructions" ? <Instructions workspaceId={workspaceId} data={data} onChange={patch} />
                : section === "skills" ? <MySkills workspaceId={workspaceId} skills={data.skills} onChange={(skills) => patch({ skills })} />
                : section === "memory" ? <Memory workspaceId={workspaceId} memories={data.memories} onChange={(memories) => patch({ memories })} />
                : section === "rules" ? <Rules workspaceId={workspaceId} rules={data.rules} approval={data.approval} onChange={(rules) => patch({ rules })} />
                : <>
                    <Proactive workspaceId={workspaceId} value={data.proactive} onChange={(proactive) => patch({ proactive })} />
                    <Automations workspaceId={workspaceId} list={data.automations} onChange={(automations) => patch({ automations })} />
                  </>}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Head({ title, note, action }: { title: string; note: string; action?: ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <h3 className="m-0 text-lead font-semibold text-text">{title}</h3>
        <p className="mt-1 max-w-[54ch] text-body leading-relaxed text-muted">{note}</p>
      </div>
      {action}
    </div>
  );
}

function useSave(workspaceId: string) {
  const t = useT();
  const { toast } = useUI();
  const router = useRouter();
  return async (fields: Parameters<typeof updateMyAgentAction>[1]) => {
    const result = await updateMyAgentAction(workspaceId, fields);
    if (!result.ok) toast(t(result.error));
    else router.refresh();
    return result.ok;
  };
}

// p16/01
function General({ workspaceId, engines, data, onChange }: {
  workspaceId: string; engines: AgentHarnessOption[]; data: MyAgentSettings; onChange: (next: Partial<MyAgentSettings>) => void;
}) {
  const t = useT();
  const save = useSave(workspaceId);
  const [name, setName] = useState(data.name === "My agent" ? t("My agent") : data.name);
  const nameRef = useRef(name);
  const savedNameRef = useRef(data.name);
  useEffect(() => { nameRef.current = name; }, [name]);
  useEffect(() => { savedNameRef.current = data.name; }, [data.name]);
  const engine = data.engine as AgentEngineId;
  const harness = engines.find((entry) => entry.id === engine);
  const commitName = () => {
    const next = nameRef.current.trim();
    const currentDisplay = savedNameRef.current === "My agent" ? t("My agent") : savedNameRef.current;
    if (!next || next === savedNameRef.current || next === currentDisplay) {
      setName(currentDisplay);
      return;
    }
    const prev = savedNameRef.current;
    onChange({ name: next });
    void save({ name: next }).then((ok) => {
      if (!ok) {
        onChange({ name: prev });
        setName(prev === "My agent" ? t("My agent") : prev);
      }
    });
  };
  useEffect(() => () => {
    const next = nameRef.current.trim();
    const currentDisplay = savedNameRef.current === "My agent" ? t("My agent") : savedNameRef.current;
    if (next && next !== savedNameRef.current && next !== currentDisplay) {
      void updateMyAgentAction(workspaceId, { name: next });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  const harnessLabel = (entry?: AgentHarnessOption, fallbackId?: AgentEngineId) => {
    const raw = entry?.label ?? (fallbackId ? HARNESS_LABEL[fallbackId] : undefined) ?? fallbackId ?? "";
    return t(raw);
  };

  return (
    <>
      <Head title={t("General")} note={t("Only you see My agent. It acts with your permissions.")} />
      <div>
        <label htmlFor="my-agent-name" className={`mb-1.5 block ${SECTION_LABEL}`}>{t("Name")}</label>
        <input id="my-agent-name" value={name} onChange={(event) => setName(event.target.value)} onBlur={commitName}
          onKeyDown={(event) => { if (event.key === "Enter" && !isImeKey(event)) event.currentTarget.blur(); }} className={INPUT} />
        <p className="mt-1.5 text-small text-faint">{t("In task history, teammates see it under your name, as “your name’s agent”.")}</p>
      </div>
      <div className="grid grid-cols-2 gap-3 max-[520px]:grid-cols-1">
        <div>
          <p className={`mb-1.5 ${SECTION_LABEL}`}>{t("Harness")}</p>
          <Menu
            width={300}
            triggerClassName={`${INPUT} justify-between`}
            trigger={<span data-testid="my-agent-harness" className="flex w-full items-center justify-between"><span className="truncate">{harnessLabel(harness, engine)}</span><ChevronDown size={14} className="text-faint" aria-hidden /></span>}
          >
            {(close) => engines.map((entry) => (
              <MenuItem key={entry.id} active={entry.id === engine} disabled={!entry.available} onSelect={() => {
                close();
                if (entry.id === engine) return;
                const prev = { engine: data.engine, model: data.model, effort: data.effort };
                onChange({ engine: entry.id, model: "", effort: "" });
                void save({ engine: entry.id, model: "", effort: "" }).then((ok) => {
                  if (!ok) onChange(prev);
                });
              }}>
                <span className="min-w-0 flex-1 truncate text-left">{t(entry.label)}</span>
                {!entry.available ? <span className="shrink-0 text-small text-muted">{t("Not set up")}</span> : entry.source === "api" ? <span className="shrink-0 text-small text-muted">{t("API")}</span> : null}
              </MenuItem>
            ))}
          </Menu>
        </div>
        <div>
          <p className={`mb-1.5 ${SECTION_LABEL}`}>{t("Model")}</p>
          <ModelSelect workspaceId={workspaceId} engine={engine} available={Boolean(harness?.available)} model={data.model} effort={data.effort} onPick={(model, effort) => {
            const prev = { model: data.model, effort: data.effort };
            onChange({ model, effort });
            void save({ model, effort }).then((ok) => {
              if (!ok) onChange(prev);
            });
          }} />
        </div>
      </div>
      <p className="-mt-1.5 text-small text-faint">{t("New chats and handed-off tasks start with these. A chat can switch for itself.")}</p>
      <div>
        <p className={`mb-1.5 ${SECTION_LABEL}`}>{t("Approval")}</p>
        <div role="radiogroup" aria-label={t("Approval")} className="flex flex-col gap-1.5">
          {APPROVALS.map((option) => {
            const on = data.approval === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={on}
                data-testid={`my-agent-approval-${option.id}`}
                onClick={() => {
                  if (on) return;
                  const prev = data.approval;
                  onChange({ approval: option.id });
                  void save({ approval: option.id }).then((ok) => { if (!ok) onChange({ approval: prev }); });
                }}
                className={`grid grid-cols-[18px_1fr] items-start gap-2.5 rounded-[10px] border px-3 py-[9px] text-left transition-[border-color,background-color,box-shadow,scale] duration-120 ease-out active:scale-[0.995] ${on ? "border-control-accent/30 bg-[#f6f9ff] shadow-[0_0_0_2px_rgba(36,91,219,0.08)]" : "border-border hover:bg-elevated"}`}
              >
                <i className={`mt-0.5 size-4 rounded-full ${on ? "border-[5px] border-control-accent" : "border-[1.5px] border-border-strong"}`} />
                <span><b className="text-body font-medium text-text">{t(option.label)}</b><span className="ml-1.5 text-small text-faint">{t(option.note)}</span></span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}

function ModelSelect({ workspaceId, engine, available, model, effort, onPick }: {
  workspaceId: string; engine: AgentEngineId; available: boolean; model: string; effort: string; onPick: (model: string, effort: string) => void;
}) {
  const t = useT();
  const { scope } = useUI();
  const choices = useAgentModelChoices(workspaceId, scope, engine, available);
  const list: CodexModel[] = choices.models ?? [];
  const picked = list.find((entry) => entry.slug === model);
  const name = (entry: CodexModel) => !entry.slug ? t(entry.label) : engine === "codex" && !entry.slug.includes("/") ? prettyModel(entry.label) : entry.label;
  const efforts = picked?.efforts.map((level) => ({ ...level, label: nativeEffortLabel(level) })) ?? [];
  const effortLabel = efforts.find((level) => level.id === effort)?.label ?? (effort ? nativeEffortLabel(effort) : undefined);
  const label = model ? [picked ? name(picked) : model, effort && effortLabel ? effortLabel : null].filter(Boolean).join(" · ") : t("Harness default");
  return (
    <Menu
      width={300}
      onOpenChange={(next) => { if (next) choices.refresh(); }}
      triggerClassName={`${INPUT} justify-between`}
      trigger={<span data-testid="my-agent-model" className="flex w-full items-center justify-between"><span className="truncate">{label}</span><ChevronDown size={14} className="text-faint" aria-hidden /></span>}
    >
      {() => (
        <div>
          {choices.loading && !list.length && <p role="status" className="px-2 py-1 text-small text-faint">{t("Loading…")}</p>}
          {choices.stale && <p className="px-2 py-1 text-small text-muted">{t("Could not refresh models. Your selection has not changed.")}</p>}
          <MenuItem active={!model} onSelect={() => onPick("", "")}>
            <span className="min-w-0 flex-1 truncate text-left">{t("Harness default")}</span>
          </MenuItem>
          <div className="max-h-[220px] overflow-y-auto">
            {list.filter((entry) => entry.slug).map((entry) => (
              <MenuItem key={entry.slug} active={entry.slug === model}
                onSelect={() => onPick(entry.slug, entry.efforts.some((level) => level.id === effort) ? effort : entry.defaultEffort)}>
                <span className="min-w-0 flex-1 truncate text-left">{name(entry)}</span>
              </MenuItem>
            ))}
          </div>
          {efforts.length > 1 && (
            <>
              <div className="-mx-1.5 my-1.5 h-px bg-border" />
              <div className="flex items-center justify-between px-2 pb-1 pt-1.5">
                <p className="text-small text-muted">{t("Reasoning effort")}</p>
                <span className="font-mono text-caption text-faint">{effortLabel || "Default"}</span>
              </div>
              {efforts.length <= 4 ? (
                <div role="radiogroup" aria-label={t("Reasoning effort")} className="mx-1 mb-1 flex rounded-[7px] bg-elevated p-0.5">
                  {efforts.map((level) => (
                    <button key={level.id} type="button" role="radio" aria-checked={level.id === effort} onClick={() => onPick(model, level.id)}
                      className={`min-w-0 flex-1 rounded-[6px] px-2 py-1 text-meta transition-colors ${level.id === effort ? "bg-bg font-medium text-text shadow-sm" : "text-muted hover:text-text"}`}>
                      {level.label}
                    </button>
                  ))}
                </div>
              ) : (
                <div role="radiogroup" aria-label={t("Reasoning effort")} className="mx-1 mb-1 flex flex-wrap gap-1 rounded-[8px] bg-[#f5f5f5] p-1">
                  {efforts.map((level) => (
                    <button key={level.id} type="button" role="radio" aria-checked={level.id === effort} onClick={() => onPick(model, level.id)}
                      className={`h-6 rounded-[6px] px-2 text-meta leading-none transition-colors ${level.id === effort ? "bg-bg font-medium text-text shadow-[0_1px_2px_rgba(0,0,0,0.08)] ring-1 ring-black/[0.06]" : "text-muted hover:bg-bg/70 hover:text-text"}`}>
                      {level.label}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </Menu>
  );
}

// p16/02
function Instructions({ workspaceId, data, onChange }: { workspaceId: string; data: MyAgentSettings; onChange: (next: Partial<MyAgentSettings>) => void }) {
  const t = useT();
  const save = useSave(workspaceId);
  const [text, setText] = useState(data.instructions);
  const textRef = useRef(text);
  const savedRef = useRef(data.instructions);
  useEffect(() => { textRef.current = text; }, [text]);
  useEffect(() => { savedRef.current = data.instructions; }, [data.instructions]);
  useEffect(() => () => {
    if (textRef.current.trim() !== savedRef.current) {
      void updateMyAgentAction(workspaceId, { instructions: textRef.current });
    }
  }, [workspaceId]);
  return (
    <>
      <Head title={t("Instructions")} note={t("My agent follows these in every chat and every task you hand it, in this workspace.")} />
      <textarea
        data-testid="my-agent-instructions"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => { if (text.trim() === data.instructions) return; onChange({ instructions: text.trim() }); void save({ instructions: text }); }}
        placeholder={t("For example: write task comments in English, under 120 words.")}
        className="min-h-[200px] resize-none rounded-[12px] border border-border bg-bg px-4 py-3 text-body leading-[1.75] text-text outline-none placeholder:text-faint focus:border-border-strong"
      />
      <p className="text-small text-faint">{t("Changes apply to the next run. What it learns on its own goes to Memory, not here.")}</p>
    </>
  );
}

function MySkills({ workspaceId, skills, onChange }: { workspaceId: string; skills: MyAgentSkillRow[]; onChange: (next: MyAgentSkillRow[]) => void }) {
  const t = useT();
  const { toast } = useUI();
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const toggle = async (skill: MyAgentSkillRow, on: boolean) => {
    setBusyId(skill.id);
    const result = await toggleMyAgentSkillAction(workspaceId, skill.id, on);
    setBusyId(null);
    if (!result.ok) { toast(t(result.error)); return; }
    onChange(result.data);
    router.refresh();
  };
  return (
    <>
      <Head
        title={t("Skills")}
        note={t("Team skills enabled here are available in My agent conversations and run on your own computer.")}
        action={
          <button type="button" onClick={() => router.push(`/${workspaceId}/team?tab=skills`)} className="inline-flex h-[30px] items-center gap-1.5 rounded-lg px-3 text-small text-muted transition-colors hover:bg-active hover:text-text">
            {t("Manage team skills")}
          </button>
        }
      />
      {skills.length === 0 ? (
        <p className="text-body text-muted">{t("No team skills yet. Add or share skills under Team › Skills.")}</p>
      ) : (
        <div className={LIST} data-testid="my-agent-skills">
          {skills.map((skill) => (
            <div key={skill.id} className="grid grid-cols-[1fr_auto] items-center gap-3 rounded-[9px] py-2.5 pl-3 pr-2.5 transition-colors hover:bg-surface">
              <div className="min-w-0">
                <span className="block truncate text-body text-text">{skill.name}</span>
                <span className="mt-0.5 block truncate text-small text-faint">{skill.description}</span>
              </div>
              <Switch
                checked={skill.enabled}
                disabled={busyId === skill.id}
                label={t("Use {name}", { name: skill.name })}
                onChange={(on) => void toggle(skill, on)}
              />
            </div>
          ))}
        </div>
      )}
    </>
  );
}

const DAY = 86_400_000;
const startOfDay = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
function dayLabel(iso: string, t: ReturnType<typeof useT>, locale: string) {
  const at = new Date(iso);
  const days = Math.round((startOfDay(new Date()) - startOfDay(at)) / DAY);
  return days === 0 ? t("Today") : days === 1 ? t("Yesterday") : at.toLocaleDateString(locale, { month: "short", day: "numeric" });
}
function dueLabel(iso: string, t: ReturnType<typeof useT>, locale: string): { text: string; soon: boolean } {
  const at = new Date(iso);
  const days = Math.round((startOfDay(at) - startOfDay(new Date())) / DAY);
  if (days < 0) return { text: t("Overdue"), soon: true };
  if (days === 0) return { text: t("Due today"), soon: true };
  if (days < 7) return { text: t("Due {day}", { day: at.toLocaleDateString(locale, { weekday: "short" }) }), soon: false };
  return { text: t("Due {day}", { day: at.toLocaleDateString(locale, { month: "short", day: "numeric" }) }), soon: false };
}

const SOURCE_ICON = { comment: MessageSquare, chat: MessageSquare, task: CircleDot, you: Pencil, agent: Bot } as const;

// p16/03
function Memory({ workspaceId, memories, onChange }: { workspaceId: string; memories: MemoryRowView[]; onChange: (next: MemoryRowView[]) => void }) {
  const t = useT();
  const { toast } = useUI();
  const locale = useLocale() === "zh" ? "zh-CN" : "en-US";
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [kind, setKind] = useState<"commitment" | "preference" | "fact">("preference");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const newest = (a: MemoryRowView, b: MemoryRowView) => b.updatedAt.localeCompare(a.updatedAt);
  const commitments = memories.filter((one) => one.kind === "commitment").sort((a, b) =>
    Number(a.status !== "open") - Number(b.status !== "open") || (a.dueAt ?? "9").localeCompare(b.dueAt ?? "9") || newest(a, b));
  const groups = [
    { id: "commitment", label: t("Commitments"), count: t("{count} open", { count: String(commitments.filter((one) => one.status === "open").length) }), rows: commitments },
    { id: "preference", label: t("Preferences"), count: String(memories.filter((one) => one.kind === "preference").length), rows: memories.filter((one) => one.kind === "preference").sort(newest) },
    { id: "fact", label: t("Facts"), count: String(memories.filter((one) => one.kind === "fact").length), rows: memories.filter((one) => one.kind === "fact").sort(newest) },
  ];
  const apply = async (work: Promise<{ ok: true; data: MemoryRowView[] } | { ok: false; error: string }>) => {
    setBusy(true);
    try {
      const result = await work;
      if (!result.ok) { toast(t(result.error)); return false; }
      onChange(result.data);
      router.refresh();
      return true;
    } catch {
      toast(t("Could not save. Retry."));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const forget = async (id: string) => {
    setBusy(true);
    try {
      const result = await forgetMemoryAction(workspaceId, id);
      if (!result.ok) return toast(t(result.error));
      onChange(memories.filter((one) => one.id !== id));
      router.refresh();
    } catch {
      toast(t("Could not save. Retry."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Head
        title={t("Memory")}
        note={t("What My agent remembers about you here. Admins can’t see it.")}
        action={<button type="button" data-testid="memory-add" onClick={() => setAdding(true)} className="inline-flex h-[30px] items-center gap-1.5 rounded-lg px-3 text-small text-muted transition-colors hover:bg-active hover:text-text"><Plus size={14} aria-hidden />{t("Add")}</button>}
      />
      {adding && (
        <form
          data-testid="memory-add-form"
          className="flex flex-col gap-2 rounded-[12px] border border-border-strong p-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (await apply(addMemoryAction(workspaceId, { kind, body }))) { setBody(""); setAdding(false); }
          }}
        >
          <div role="radiogroup" aria-label={t("Kind")} className="flex w-fit gap-px rounded-lg bg-elevated p-0.5">
            {(["commitment", "preference", "fact"] as const).map((id) => (
              <button key={id} type="button" role="radio" aria-checked={kind === id} onClick={() => setKind(id)}
                className={`h-[26px] rounded-[6px] px-2.5 text-small ${kind === id ? "bg-bg font-medium text-text shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-muted"}`}>
                {t(id === "commitment" ? "Commitment" : id === "preference" ? "Preference" : "Fact")}
              </button>
            ))}
          </div>
          <input autoFocus value={body} onChange={(event) => setBody(event.target.value)} placeholder={t("One sentence, e.g. “Lead reports with the conclusion.”")} className={INPUT} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAdding(false)} className="h-[30px] rounded-lg px-3 text-small text-muted hover:bg-active">{t("Cancel")}</button>
            <button type="submit" disabled={busy || !body.trim()} className="h-[30px] rounded-lg border border-border-strong px-3 text-small font-medium text-text disabled:opacity-45">{t("Add")}</button>
          </div>
        </form>
      )}
      {memories.length === 0 && !adding && <p className="text-body text-muted">{t("Nothing yet. My agent adds what you tell it to keep; you can add your own.")}</p>}
      {groups.filter((group) => group.rows.length).map((group) => (
        <div key={group.id} className="contents">
          <p className={GROUP_HEAD}>{group.label}<span className="font-normal text-faint">{group.count}</span></p>
          <div className={LIST} data-testid={`memory-group-${group.id}`}>
            {group.rows.map((one) => {
              const Icon = SOURCE_ICON[one.source.kind];
              const when = one.kind === "commitment"
                ? one.status === "done" ? { text: t("Done"), soon: false } : one.status === "dropped" ? { text: t("Dropped"), soon: false } : one.dueAt ? dueLabel(one.dueAt, t, locale) : { text: "", soon: false }
                : { text: dayLabel(one.updatedAt, t, locale), soon: false };
              return (
                <div key={one.id} data-testid="memory-row" className="grid grid-cols-[1fr_72px_28px] items-start gap-3 rounded-[9px] py-2.5 pl-3 pr-2 transition-colors hover:bg-surface">
                  <div className="min-w-0">
                    {editing === one.id ? (
                      <input autoFocus defaultValue={one.body} className={INPUT}
                        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setEditing(null); } if (event.key === "Enter" && !isImeKey(event)) event.currentTarget.blur(); }}
                        onBlur={async (event) => {
                          const next = event.currentTarget.value.trim();
                          setEditing(null);
                          if (next && next !== one.body) await apply(updateMemoryAction(workspaceId, one.id, { body: next }));
                        }} />
                    ) : (
                      <p className={`text-body leading-[1.6] ${one.status === "done" || one.status === "dropped" ? "text-muted line-through" : "text-text"}`}>{one.body}</p>
                    )}
                    <p className="mt-1 flex items-center gap-1.5 text-meta text-faint"><Icon size={12} aria-hidden />{formatMemorySource(one.source, t)}</p>
                  </div>
                  <span suppressHydrationWarning className={`whitespace-nowrap pt-[3px] text-right text-meta tabular-nums ${when.soon ? "text-[#f2994a]" : "text-faint"}`}>{when.text}</span>
                  <Menu
                    width={180}
                    align="right"
                    ariaLabel={t("Memory actions")}
                    triggerClassName="grid size-7 place-items-center rounded-[7px] text-muted hover:bg-active hover:text-text"
                    trigger={<Ellipsis size={16} aria-hidden />}
                  >
                    {(close) => (
                      <>
                        <MenuItem onSelect={() => { close(); setEditing(one.id); }}><Pencil size={13} aria-hidden />{t("Edit")}</MenuItem>
                        {one.kind === "commitment" && one.status === "open" && (
                          <MenuItem onSelect={() => { close(); void apply(updateMemoryAction(workspaceId, one.id, { status: "done" })); }}><Check size={13} aria-hidden />{t("Mark done")}</MenuItem>
                        )}
                        <MenuItem danger onSelect={() => { close(); void forget(one.id); }}><X size={13} aria-hidden />{t("Forget")}</MenuItem>
                      </>
                    )}
                  </Menu>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </>
  );
}

// p16/04. The tool names are the ones a person would recognise; every tool in a group follows its rule.
const RULE_ROWS: Record<RuleGroupView["id"], { title: string; note: string; tools: string }> = {
  tasks: { title: "Create, edit and finish your own tasks", note: "Can close tasks assigned only to you; teammate tasks still wait for review", tools: "create_tasks, update_tasks, add_dependency" },
  docs: { title: "Edit documents", note: "Edits can be undone", tools: "create_doc, edit_doc, update_overview" },
  comments: { title: "Comment, post and message teammates", note: "Reaches other teammates or their agents", tools: "add_comment, post_board_message, send_peer_message" },
};

function Rules({ workspaceId, rules, approval, onChange }: { workspaceId: string; rules: RuleGroupView[]; approval: string; onChange: (next: RuleGroupView[]) => void }) {
  const t = useT();
  const { toast } = useUI();
  const inheritedDefault: "allow" | "ask" = approval === "ask" ? "ask" : "allow";
  const rule = (id: RuleGroupView["id"]) => {
    const group = rules.find((one) => one.id === id);
    const row = RULE_ROWS[id];
    const effective = group?.rule ?? inheritedDefault;
    const inherited = !group?.rule;
    return (
      <RuleRow title={t(row.title)} note={inherited ? `${t(row.note)} · ${t("Inherited from General")}` : t(row.note)} tools={row.tools}>
        <div role="radiogroup" aria-label={t(row.title)} data-testid={`rule-${id}`} className="inline-flex gap-px rounded-lg bg-elevated p-0.5">
          {(["allow", "ask", "deny"] as const).map((value) => {
            const on = effective === value;
            return (
              <button key={value} type="button" role="radio" aria-checked={on}
                onClick={async () => {
                  if (group?.rule === value) return;
                  const result = await setMyAgentRuleAction(workspaceId, id, value);
                  if (!result.ok) toast(t(result.error));
                  else onChange(result.data);
                }}
                className={`h-[26px] rounded-[6px] px-2.5 text-small transition-[color,background-color,box-shadow,scale] duration-120 ease-out active:scale-[0.97] ${on ? "bg-bg font-medium text-text shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-muted hover:text-text"}`}>
                {t(value === "allow" ? "Allow" : value === "ask" ? "Ask" : "Deny")}
              </button>
            );
          })}
        </div>
      </RuleRow>
    );
  };
  const fixed = (label: string) => <span className="inline-flex items-center gap-1.5 text-small text-muted"><Lock size={13} className="text-faint" aria-hidden />{t(label)}</span>;
  return (
    <>
      <Head title={t("Rules")} note={t("Rules come before the approval mode in General. Deleting always asks, whatever the rule says.")} />
      <p className={GROUP_HEAD}>{t("Read")}</p>
      <div className={LIST}>
        <RuleRow title={t("Read tasks, docs and projects")} note={t("Your permissions, nothing more")} tools="get_task, search_workspace">{fixed("Always allowed")}</RuleRow>
      </div>
      <p className={GROUP_HEAD}>{t("Write in your workspace")}</p>
      <div className={LIST}>
        {rule("tasks")}
        {rule("docs")}
        <RuleRow title={t("Remember things about you")} note={t("Every entry shows in Memory")} tools="remember">{fixed("Never asks")}</RuleRow>
      </div>
      <p className={GROUP_HEAD}>{t("Reaches other people")}</p>
      <div className={LIST}>{rule("comments")}</div>
      <p className={GROUP_HEAD}>{t("Delete")}</p>
      <div className={LIST}>
        <RuleRow title={t("Delete tasks")} note={t("Moves to Trash")} tools="delete_task, forget_memory">{fixed("Always asks")}</RuleRow>
      </div>
    </>
  );
}

function RuleRow({ title, note, tools, children }: { title: string; note: string; tools: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[1fr_auto] items-center gap-4 rounded-[9px] py-2.5 pl-3 pr-2.5 transition-colors hover:bg-surface">
      <div className="min-w-0">
        <span className="block text-body text-text">{title}</span>
        <span className="mt-0.5 block text-small text-faint">{note} · <code className="font-mono text-meta text-muted">{tools}</code></span>
      </div>
      {children}
    </div>
  );
}

// p16/05
function Proactive({ workspaceId, value, onChange }: { workspaceId: string; value: ProactiveSettings; onChange: (next: ProactiveSettings) => void }) {
  const t = useT();
  const { toast } = useUI();
  const router = useRouter();
  const set = async (patch: Partial<ProactiveSettings>) => {
    onChange({ ...value, ...patch });
    const result = await setMyProactiveAction(workspaceId, patch);
    if (!result.ok) { toast(t(result.error)); onChange(value); return; }
    onChange(result.data);
    router.refresh();
  };
  const box = (on: boolean, label: string, key: "onInbox" | "onTasks" | "onProjects" | "onPeerMessages") => (
    <label className="flex cursor-pointer items-center gap-2.5 text-body text-text">
      <input type="checkbox" className="peer sr-only" checked={on} onChange={(event) => void set({ [key]: event.target.checked })} />
      <span className={`grid size-4 place-items-center rounded-[4px] border-[1.5px] peer-focus-visible:ring-2 peer-focus-visible:ring-focus-ring ${on ? "border-control-accent bg-control-accent text-white" : "border-border-strong"}`}>
        {on && <Check size={11} strokeWidth={3} aria-hidden />}
      </span>
      {label}
    </label>
  );
  return (
    <>
      <Head title={t("Proactive")} note={t("When your computer is awake, My agent watches for updates in your work, replies to teammates’ agents on work matters, and brings you summaries.")} />
      <div className="flex flex-col gap-3 rounded-[12px] border border-border px-4 py-3.5" data-testid="proactive-card">
        <div className="flex items-center gap-3 text-body">
          <Switch checked={value.on} onChange={(on) => void set({ on })} label={t("Proactive mode")} />
          <div><div className="text-body text-text">{t("Proactive mode")}</div><div className="mt-0.5 text-small text-faint">{t("Runs while this computer is online. Pauses when it sleeps.")}</div></div>
        </div>
        <div className="-mx-4 h-px bg-border-soft" />
        <p className={SECTION_LABEL}>{t("Wake it when")}</p>
        {box(value.onInbox, t("A new notification lands in your Inbox"), "onInbox")}
        {box(value.onTasks, t("A task assigned to you changes"), "onTasks")}
        {box(value.onProjects, t("Projects or documents you follow are updated"), "onProjects")}
        {box(value.onPeerMessages, t("A teammate’s agent sends a work message"), "onPeerMessages")}
        <div className="-mx-4 h-px bg-border-soft" />
        <div className="flex items-center gap-3 text-body">
          <Switch checked={value.autonomousAdvance} onChange={(autonomousAdvance) => void set({ autonomousAdvance })} label={t("Advance my tasks automatically")} />
          <div>
            <div className="text-body text-text">{t("Advance my tasks automatically")}</div>
            <div className="mt-0.5 text-small text-faint">{t("Lets My agent move your own project tasks forward in the background, still asking before messaging teammates or deleting anything.")}</div>
          </div>
        </div>
      </div>
    </>
  );
}

// p16/05, below Proactive: the person's own automations. Each runs My agent read-only at its time.
const DAY_CHOICES: { label: string; days: number[] }[] = [
  { label: "Every day", days: [0, 1, 2, 3, 4, 5, 6] },
  { label: "Weekdays", days: [1, 2, 3, 4, 5] },
  ...WEEKDAY_NAMES.map((name, day) => ({ label: name, days: [day] })),
];

function Automations({ workspaceId, list, onChange }: { workspaceId: string; list: PersonalAutomation[]; onChange: (next: PersonalAutomation[]) => void }) {
  const t = useT();
  const { toast } = useUI();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [detail, setDetail] = useState("");
  const [days, setDays] = useState(DAY_CHOICES[0]);
  const [at, setAt] = useState("09:00");
  const apply = async (work: ReturnType<typeof setPersonalAutomationAction>) => {
    setBusy(true);
    try {
      const result = await work;
      if (!result.ok) { toast(t(result.error)); return false; }
      onChange(result.data);
      return true;
    } catch {
      toast(t("Could not save. Retry."));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const title = (one: PersonalAutomation) => `${formatAutomationSchedule(one.at, one.days, t)} · ${one.template ? t(one.name) : one.name}`;
  const detailText = (one: PersonalAutomation) => (one.detail ? (one.template ? t(one.detail) : one.detail) : "");
  return (
    <>
      <p className={GROUP_HEAD}>
        {t("Personal automations")}<span className="font-normal text-faint">{t("Act only on your tasks and My agent")}</span>
        <span className="flex-1" />
        <button type="button" data-testid="automation-add" onClick={() => setAdding(true)} className="-my-1 inline-flex h-6 items-center gap-1 rounded-[6px] px-1.5 font-normal text-muted hover:bg-active hover:text-text">
          <Plus size={13} aria-hidden />{t("Add")}
        </button>
      </p>
      {adding && (
        <form
          data-testid="automation-add-form"
          className="flex flex-col gap-2 rounded-[12px] border border-border-strong p-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (busy || !name.trim()) return;
            if (await apply(addPersonalAutomationAction(workspaceId, { name, detail, at, days: days.days }))) { setAdding(false); setName(""); setDetail(""); }
          }}
        >
          <input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder={t("What My agent does, e.g. “draft my weekly update”")} className={INPUT} />
          <input value={detail} onChange={(event) => setDetail(event.target.value)} placeholder={t("How, e.g. “From tasks I closed this week”")} className={INPUT} />
          <div className="flex items-center gap-2 text-body text-text">
            <Menu
              width={180}
              triggerClassName="inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-bg px-[9px] text-small text-text"
              trigger={<span data-testid="automation-days" className="inline-flex items-center gap-1.5">{t(days.label)}<ChevronDown size={13} className="text-muted" aria-hidden /></span>}
            >
              {(close) => DAY_CHOICES.map((choice) => (
                <MenuItem key={choice.label} active={choice === days} onSelect={() => { close(); setDays(choice); }}>{t(choice.label)}</MenuItem>
              ))}
            </Menu>
            <span className="text-small text-muted">{t("at")}</span>
            <input type="time" aria-label={t("Time")} value={at} onChange={(event) => setAt(event.target.value)}
              className="h-[26px] rounded-lg border border-border bg-bg px-2 text-small text-text outline-none focus:border-border-strong" />
            <span className="flex-1" />
            <button type="button" onClick={() => setAdding(false)} className="h-[30px] rounded-lg px-3 text-small text-muted hover:bg-active">{t("Cancel")}</button>
            <button type="submit" disabled={busy || !name.trim()} className="h-[30px] rounded-lg border border-border-strong px-3 text-small font-medium text-text disabled:opacity-45">{t("Add")}</button>
          </div>
        </form>
      )}
      <div className={LIST} data-testid="personal-automations">
        {list.map((one) => (
          <div key={one.id} data-testid="personal-automation" className="group grid grid-cols-[1fr_auto] items-center gap-3 rounded-[9px] py-2.5 pl-3 pr-2.5 transition-colors hover:bg-surface">
            <div className="min-w-0">
              <span className="block truncate text-body text-text">{title(one)}</span>
              <span className="mt-0.5 block text-small text-faint">{detailText(one) ? `${detailText(one)} · ` : ""}{t(one.template ? "Template" : "Added by you")}</span>
            </div>
            <span className="flex items-center gap-1">
              {!one.template && (
                <button type="button" aria-label={t("Remove {name}", { name: title(one) })} onClick={() => void apply(removePersonalAutomationAction(workspaceId, one.id))}
                  className="grid size-7 place-items-center rounded-[7px] text-muted opacity-0 hover:bg-active hover:text-text focus-visible:opacity-100 group-hover:opacity-100">
                  <X size={14} aria-hidden />
                </button>
              )}
              <Switch checked={one.enabled} label={title(one)} onChange={(on) => void apply(setPersonalAutomationAction(workspaceId, one.id, on))} />
            </span>
          </div>
        ))}
      </div>
    </>
  );
}
