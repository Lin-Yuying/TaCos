"use client";

import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BookOpen, Check, Download, Ellipsis, FileCode, FileText, Info, Laptop, Lock, Pencil, Plus, Search, Share2, SlidersHorizontal, X } from "lucide-react";
import { AssigneeAvatar } from "@/components/issue-table";
import { useT } from "@/components/i18n-context";
import { Menu, MenuItem } from "@/components/menu";
import { AgentFace } from "@/components/team-view";
import { DialogFrame, Switch } from "@/components/ui/dialog-frame";
import { ICON_BTN, PageHead, PRIMARY_BTN, type PageTab } from "@/components/ui/page-head";
import { createSkillAction, deleteSkillAction, installTeamSkillLocallyAction, setSkillOnAgentAction, shareMachineSkillAction, updateSkillAction } from "@/app/skill-actions";
import { useUI } from "@/components/ui-context";
import type { SkillFile, SkillSummary } from "@/lib/org/skills";
import type { SkillAgent, SkillPageData, SkillsList } from "@/lib/org/skill-page";

/**
 * Team › Skills (design-final-20261204 p23/04-07): the workspace's skills with where each is
 * mounted, this computer's skill folders (read only), New skill, and a skill's page that its
 * creator or an admin can edit. Changes reach runs that start after saving.
 */
type T = ReturnType<typeof useT>;

const GHOST_BTN = "inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-small text-muted transition-colors hover:bg-active hover:text-text [&>svg]:size-3.5";
const FIELD = "flex h-9 min-w-0 items-center gap-2 rounded-[9px] border border-border bg-bg px-3 text-body text-text outline-none focus:border-border-strong focus:shadow-[0_0_0_3px_var(--color-active)]";
const LABEL = "text-small font-medium text-muted";
const MONO = "font-mono text-small";
const SKILL_FILE = "SKILL.md";

/** Same rule as the server's skillSlug: the folder name and SKILL.md `name`. */
function slugOf(name: string): string {
  return name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64).replace(/-+$/, "");
}

/** SKILL.md without the frontmatter TaCos writes from the name and description. */
function bodyOf(text: string): string {
  return text.replace(/^---\n[\s\S]*?\n---\n?/, "").replace(/^\n+/, "");
}

function dayLabel(at: string, now: Date, t: T): string {
  const date = new Date(at);
  return date.toDateString() === now.toDateString() ? t("Today") : date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function clock(at: string): string {
  return new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

function stamp(at: string, now: Date, t: T): string {
  const date = new Date(at);
  return date.toDateString() === now.toDateString()
    ? t("Today {time}", { time: clock(at) })
    : `${date.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${clock(at)}`;
}

function Faces({ count }: { count: number }) {
  return (
    <span className="flex shrink-0">
      {Array.from({ length: Math.min(count, 3) }, (_, index) => (
        <span key={index} className={index ? "-ml-0.5 rounded-[6px] shadow-[0_0_0_2px_var(--color-bg)]" : ""}><AgentFace size={20} /></span>
      ))}
    </span>
  );
}

function MountedOn({ skill }: { skill: SkillSummary }) {
  const t = useT();
  const label = (name: string) => (name === "My agent" ? t("My agent") : name);
  const on = skill.mounts.filter((mount) => mount.enabled);
  if (on.length) return <><Faces count={on.length} /><span className="truncate">{on.map((mount) => label(mount.agentName)).join(", ")}</span></>;
  if (skill.mounts.length) return <span className="truncate text-faint">{t("{names} · off", { names: skill.mounts.map((mount) => label(mount.agentName)).join(", ") })}</span>;
  return <span className="text-faint">{t("Not mounted")}</span>;
}

// --- the library (clean Team › Skills: one-click mount to My agent + modal import from this computer) ---

const GRID = "grid grid-cols-[20px_minmax(0,1fr)_160px_120px_236px] items-center gap-3 rounded-lg px-3 max-[760px]:grid-cols-[20px_minmax(0,1fr)_auto] max-[600px]:gap-2 max-[600px]:px-2";

export function SkillsTab({ workspaceId, viewerId, tabs, data }: { workspaceId: string; viewerId: string; tabs: PageTab[]; data: SkillsList }) {
  const t = useT();
  const { toast } = useUI();
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [sharing, setSharing] = useState<string | null>(null);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [mountingId, setMountingId] = useState<string | null>(null);
  const [localMountState, setLocalMountState] = useState<Record<string, boolean>>({});
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const match = (text: string) => !needle || text.toLowerCase().includes(needle);
  const skills = data.skills.filter((skill) => match(`${skill.name} ${skill.description}`));
  const myAgent = data.agents.find((agent) => agent.personal) ?? null;
  const runnerOffline = data.serverMode && !data.runnerOnline;
  const showImportAction = data.machine.length > 0 || runnerOffline;

  function isMountedOnMyAgent(skill: SkillSummary): boolean {
    if (skill.id in localMountState) return localMountState[skill.id];
    if (!myAgent) return false;
    return skill.mounts.some((m) => m.agentId === myAgent.id && m.enabled);
  }

  async function toggleMountOnMyAgent(skill: SkillSummary) {
    if (!myAgent || mountingId) return;
    const next = !isMountedOnMyAgent(skill);
    setMountingId(skill.id);
    setLocalMountState((prev) => ({ ...prev, [skill.id]: next }));
    const res = await setSkillOnAgentAction(workspaceId, skill.id, myAgent.id, next);
    setMountingId(null);
    if (!res.ok) {
      setLocalMountState((prev) => ({ ...prev, [skill.id]: !next }));
      toast(t(res.error));
      return;
    }
    toast(next ? t("Added to My agent") : t("Removed from My agent"));
    router.refresh();
  }

  async function installLocally(skill: SkillSummary) {
    if (installingId || runnerOffline) return;
    setInstallingId(skill.id);
    const res = await installTeamSkillLocallyAction(workspaceId, skill.id);
    setInstallingId(null);
    if (!res.ok) {
      toast(t(res.error));
      return;
    }
    toast(t("Installed to {path}", { path: res.data.path }));
    router.refresh();
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-team-view="skills">
      {creating && <NewSkillDialog workspaceId={workspaceId} agents={data.agents} onClose={() => setCreating(false)} />}
      {importOpen && (
        <DialogFrame
          from={t("Skills")}
          title={t("Import from this computer")}
          width={560}
          onClose={() => setImportOpen(false)}
          footer={<button type="button" onClick={() => setImportOpen(false)} className={GHOST_BTN}>{t("Done")}</button>}
        >
          <p className="mb-3 text-small leading-relaxed text-muted">
            {t("Share a local skill folder with your team so teammates can add it to their agents.")}
          </p>
          {runnerOffline && (
            <div className="mb-3 flex items-start gap-2 rounded-[10px] border border-border bg-surface px-3 py-2.5 text-small text-muted" data-runner-offline>
              <Info size={14} className="mt-0.5 shrink-0 text-faint" aria-hidden />
              <span>{t("Your computer is offline. Connect TaCos on your computer to import local skills.")}</span>
            </div>
          )}
          {data.machine.length === 0 ? (
            !runnerOffline && (
              <p className="py-4 text-center text-small text-faint">{t("No skills found on this machine.")}</p>
            )
          ) : (
            <div className="space-y-1">
              {data.machine.map((skill) => {
                const desc = skill.description?.trim();
                const showDesc = Boolean(desc && desc !== skill.name);
                return (
                  <div key={skill.path} className="-mx-2 flex items-start gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-surface" data-machine-skill={skill.name}>
                    <BookOpen size={15} className="mt-0.5 shrink-0 text-muted" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-body font-medium text-text">{skill.name}</span>
                        {skill.sharedSkillId && (
                          <Link
                            href={`/${workspaceId}/team/skills/${skill.sharedSkillId}`}
                            onClick={() => setImportOpen(false)}
                            className="shrink-0 rounded-full border border-border bg-surface px-1.5 py-px text-caption text-muted transition-colors hover:border-border-strong hover:text-text"
                          >
                            {t("Shared")}
                          </Link>
                        )}
                      </div>
                      {showDesc && (
                        <div className="mt-0.5 truncate text-small text-muted" title={desc}>{desc}</div>
                      )}
                      <div className="mt-1 flex min-w-0 items-center gap-1.5">
                        <span className="shrink-0 rounded border border-border bg-surface px-1.5 py-px font-mono text-caption text-faint">{skill.sourceRoot}</span>
                        <span className="min-w-0 truncate font-mono text-caption text-faint">{skill.path}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={sharing === skill.name || runnerOffline}
                      onClick={() => {
                        setSharing(skill.name);
                        void shareMachineSkillAction(workspaceId, skill.name).then((res) => {
                          setSharing(null);
                          if (!res.ok) toast(t(res.error));
                          else {
                            setImportOpen(false);
                            router.push(`/${workspaceId}/team/skills/${res.data.id}`);
                          }
                        });
                      }}
                      className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-bg px-2.5 text-small text-text transition-colors hover:bg-elevated disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <Share2 size={12} aria-hidden />{t("Share to team")}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </DialogFrame>
      )}
      <PageHead
        title={t("Team")}
        tabs={tabs}
        actions={(
          <>
            {searching && (
              <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Escape") { setQuery(""); setSearching(false); } }}
                placeholder={t("Find a skill")} aria-label={t("Find a skill")}
                className="mr-1 h-[30px] w-52 max-[600px]:w-32 rounded-lg border border-border-strong bg-bg px-2.5 text-small text-text placeholder:text-faint focus:outline-none" />
            )}
            <button type="button" aria-label={t("Search skills")} aria-pressed={searching} onClick={() => { setSearching(!searching); setQuery(""); }} className={ICON_BTN}><Search /></button>
            <Link
              href={`/${workspaceId}/settings#skills`}
              aria-label={t("Manage in Settings")}
              title={t("Manage in Settings")}
              className={`${GHOST_BTN} ml-0.5 max-[600px]:w-[30px] max-[600px]:justify-center max-[600px]:px-0`}
            >
              <SlidersHorizontal aria-hidden />
              <span className="max-[600px]:hidden">{t("Manage in Settings")}</span>
            </Link>
            {showImportAction && (
              <button type="button" onClick={() => setImportOpen(true)} className={`${GHOST_BTN} ml-0.5 max-[600px]:hidden`}>
                <Laptop aria-hidden />{t("Import local")}
              </button>
            )}
            <button type="button" onClick={() => setCreating(true)} className={`${PRIMARY_BTN} ml-1`}><Plus />{t("New skill")}</button>
          </>
        )}
      />
      {data.skills.length === 0 ? (
        <div className="flex flex-1 flex-col items-center px-6 pt-[160px] text-center">
          <span className="mb-3.5 grid size-7 place-items-center rounded-md bg-surface text-muted shadow-[inset_0_0_0_1px_var(--color-border)]" aria-hidden>
            <BookOpen size={15} strokeWidth={1.75} />
          </span>
          <h2 className="m-0 mb-1.5 text-lead font-semibold text-text">{t("No shared skills yet")}</h2>
          <p className="m-0 mb-4 max-w-[420px] text-body leading-[1.6] text-muted">{t("Skills are reusable instructions and workflows that any agent can follow.")}</p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button type="button" onClick={() => setCreating(true)} className={PRIMARY_BTN}><Plus />{t("New skill")}</button>
            {showImportAction && (
              <button type="button" onClick={() => setImportOpen(true)} className={GHOST_BTN}><Laptop />{t("Import from this computer")}</button>
            )}
          </div>
        </div>
      ) : (
      <div className="min-h-0 flex-1 overflow-y-auto pb-6">
        <div className="max-w-[1160px] px-2 pt-2">
          <div className={`${GRID} min-h-9 text-meta font-medium text-faint max-[760px]:hidden`} aria-hidden>
            <span /><span>{t("Skill")}</span><span>{t("Used by")}</span><span>{t("Author")}</span><span />
          </div>
          {skills.map((skill) => {
            const onMine = isMountedOnMyAgent(skill);
            return (
              <div key={skill.id} data-skill-row={skill.slug}
                onClick={(event) => { if (!(event.target as HTMLElement).closest("button,a")) router.push(`/${workspaceId}/team/skills/${skill.id}`); }}
                className={`${GRID} min-h-14 cursor-pointer text-body hover:bg-surface`}>
                <BookOpen size={16} className="text-muted" aria-hidden />
                <span className="min-w-0">
                  <span className="block truncate text-text">{skill.name}</span>
                  <span className="mt-0.5 block truncate text-small text-faint">{skill.description}</span>
                </span>
                <span className="flex min-w-0 items-center gap-2 whitespace-nowrap text-small text-muted max-[760px]:hidden"><MountedOn skill={skill} /></span>
                <span className="flex min-w-0 items-center gap-2 whitespace-nowrap text-small text-muted max-[760px]:hidden">
                  {skill.createdBy
                    ? <><AssigneeAvatar displayName={skill.createdBy.displayName} avatar={skill.createdBy.avatar} size={20} /><span className="truncate">{skill.createdBy.id === viewerId ? t("You") : skill.createdBy.displayName}</span></>
                    : "—"}
                </span>
                <span className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    disabled={installingId === skill.id || runnerOffline}
                    aria-label={t("Install locally")}
                    title={runnerOffline ? t("Your computer is offline") : t("Install locally")}
                    onClick={() => void installLocally(skill)}
                    className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-border bg-bg px-2 text-meta text-text transition-colors hover:bg-elevated disabled:cursor-not-allowed disabled:opacity-45 max-[600px]:w-7 max-[600px]:justify-center max-[600px]:px-0"
                  >
                    <Download size={12} aria-hidden />
                    <span className="max-[600px]:hidden">{installingId === skill.id ? t("Installing…") : t("Install locally")}</span>
                  </button>
                  {myAgent && (
                    <button
                      type="button"
                      disabled={mountingId === skill.id}
                      onClick={() => void toggleMountOnMyAgent(skill)}
                      className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-meta transition-colors disabled:opacity-50 ${
                        onMine
                          ? "border border-border bg-surface font-medium text-text hover:bg-elevated"
                          : "border border-transparent text-muted hover:bg-elevated hover:text-text"
                      }`}
                    >
                      {onMine ? <><Check size={12} aria-hidden />{t("On My agent")}</> : <><Plus size={12} aria-hidden />{t("Use on My agent")}</>}
                    </button>
                  )}
                </span>
              </div>
            );
          })}
          {skills.length === 0 && needle && <p className="px-3 py-6 text-small text-faint">{t("No matching skills.")}</p>}
        </div>
        <div className="mx-5 my-3 flex max-w-[680px] items-center gap-1.5 text-small text-faint">
          <Info size={13} className="shrink-0" aria-hidden />{t("Anyone can share a skill. Only its author or an admin can edit it.")}
        </div>
      </div>
      )}
    </div>
  );
}

// --- the files editor ---------------------------------------------------------

function FilesEditor({ files, active, onActive, editing, ring, slug, description, onDescription, onChange, onAdd, onRemove }: {
  files: SkillFile[];
  active: string;
  onActive: (path: string) => void;
  editing: boolean;
  /** The kit's focused editor (p23/07); the New skill dialog keeps the plain border. */
  ring?: boolean;
  slug: string;
  description: string;
  /** Edits the frontmatter's description in place (p23/07); without it the line is read only. */
  onDescription?: (text: string) => void;
  onChange?: (path: string, body: string) => void;
  onAdd?: (path: string) => void;
  onRemove?: (path: string) => void;
}) {
  const t = useT();
  const [adding, setAdding] = useState<string | null>(null);
  const file = files.find((item) => item.path === active) ?? files[0];
  const isSkill = file?.path === SKILL_FILE;
  const body = file ? (isSkill ? bodyOf(file.body) : file.body) : "";
  return (
    <div className={`overflow-hidden rounded-[10px] border ${ring ? "border-border-strong shadow-[0_0_0_3px_var(--color-active)]" : "border-border"}`} data-skill-files>
      <div className="flex h-9 items-center gap-0.5 overflow-x-auto border-b border-border bg-surface px-1.5" role="tablist">
        {files.map((item) => (
          <span key={item.path} className={`group/file inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-md px-[9px] font-mono text-meta ${item.path === file?.path ? "bg-bg text-text shadow-[0_1px_2px_rgba(0,0,0,.06)]" : "text-muted"}`}>
            <button type="button" role="tab" aria-selected={item.path === file?.path} onClick={() => onActive(item.path)} className="inline-flex items-center gap-1.5 [&>svg]:size-[13px]">
              {item.path.endsWith(".md") ? <FileText /> : <FileCode />}{item.path}
            </button>
            {editing && onRemove && item.path !== SKILL_FILE && (
              <button type="button" aria-label={t("Remove {path}", { path: item.path })} onClick={() => onRemove(item.path)} className="text-faint opacity-0 hover:text-text focus-visible:opacity-100 group-hover/file:opacity-100"><X size={12} /></button>
            )}
          </span>
        ))}
        {editing && onAdd && (adding === null ? (
          <button type="button" onClick={() => setAdding("")} className="inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-md px-[9px] font-mono text-meta text-muted hover:text-text [&>svg]:size-[13px]"><Plus />{t("Add file")}</button>
        ) : (
          <input autoFocus value={adding} onChange={(event) => setAdding(event.target.value)} placeholder="scripts/check.sh" aria-label={t("File path")}
            onBlur={() => setAdding(null)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setAdding(null);
              if (event.key === "Enter" && adding.trim()) { onAdd(adding.trim()); setAdding(null); }
            }}
            className="h-[26px] w-52 rounded-md border border-border-strong bg-bg px-2 font-mono text-meta text-text outline-none" />
        ))}
      </div>
      <div className={`px-3.5 py-3 ${MONO} leading-[1.6]`}>
        {isSkill && (editing && onDescription ? (
          <div className="text-faint">
            <div>---</div>
            <div>name: {slug || "…"}</div>
            <label className="flex">description:&nbsp;
              <input value={description} onChange={(event) => onDescription(event.target.value)} aria-label={t("Description")}
                className="min-w-0 flex-1 bg-transparent font-[inherit] text-faint outline-none focus:text-text" />
            </label>
            <div>---</div>
          </div>
        ) : (
          <pre className="m-0 whitespace-pre-wrap font-[inherit] text-faint">{`---\nname: ${slug || "…"}\ndescription: ${description.replace(/\s+/g, " ").trim()}\n---`}</pre>
        ))}
        {editing && file && onChange ? (
          <textarea value={body} onChange={(event) => onChange(file.path, event.target.value)} aria-label={t("Contents of {path}", { path: file.path })}
            placeholder={isSkill ? t("What the agent should do, step by step") : ""}
            className="block min-h-[3.4em] w-full resize-none bg-transparent font-[inherit] text-text outline-none [field-sizing:content] placeholder:text-faint" />
        ) : (
          <pre className="m-0 whitespace-pre-wrap font-[inherit] text-text">{body}</pre>
        )}
      </div>
    </div>
  );
}

// --- New skill (p23/05) -------------------------------------------------------

function NewSkillDialog({ workspaceId, agents, onClose }: { workspaceId: string; agents: SkillAgent[]; onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [files, setFiles] = useState<SkillFile[]>([{ path: SKILL_FILE, body: "" }]);
  const [active, setActive] = useState(SKILL_FILE);
  const [mountOn, setMountOn] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const others = agents.filter((agent) => !agent.canManage);
  const managers = [...new Set(others.map((agent) => (agent.managerName ?? "").split(/\s+/)[0]).filter(Boolean))];
  const slugPreview = slugOf(name) || (name.trim() ? t("Auto-generated folder slug") : "");

  const create = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    const result = await createSkillAction(workspaceId, { name, description, files }, mountOn);
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    onClose();
    router.push(`/${workspaceId}/team/skills/${result.data.id}`);
  };

  return (
    <DialogFrame from={t("New skill")} onClose={onClose} width={680} top={64}
      footer={(
        <>
          <span className="text-small text-faint">{error ? <span className="text-[#d93025]">{t(error)}</span> : t("Used from the next run that starts after saving")}</span>
          <span className="flex-1" />
          <button type="button" onClick={onClose} className={GHOST_BTN}>{t("Cancel")}</button>
          <button type="button" disabled={busy || !name.trim()} onClick={() => void create()} className={`${PRIMARY_BTN} disabled:opacity-40`}>{t("Create skill")}</button>
        </>
      )}>
      <div className="flex flex-col gap-3.5 pt-1" data-new-skill>
        <div className="grid grid-cols-[200px_minmax(0,1fr)] gap-3 max-[600px]:grid-cols-1">
          <label className="flex flex-col gap-1.5"><span className={LABEL}>{t("Name")}</span>
            <input autoFocus value={name} onChange={(event) => { setName(event.target.value); if (error) setError(null); }} aria-label={t("Name")} className={FIELD} />
          </label>
          <label className="flex flex-col gap-1.5"><span className={LABEL}>{t("Description")}</span>
            <input value={description} onChange={(event) => { setDescription(event.target.value); if (error) setError(null); }} aria-label={t("Description")} placeholder={t("What it’s for: agents pick skills by this line")} className={`${FIELD} placeholder:text-faint`} />
          </label>
        </div>
        <div className="flex flex-col gap-1.5"><span className={LABEL}>{t("Files")}</span>
          <FilesEditor files={files} active={active} onActive={setActive} editing slug={slugPreview} description={description}
            onChange={(path, body) => setFiles((list) => list.map((file) => (file.path === path ? { ...file, body } : file)))}
            onAdd={(path) => { setFiles((list) => (list.some((file) => file.path === path) ? list : [...list, { path, body: "" }])); setActive(path); }}
            onRemove={(path) => { setFiles((list) => list.filter((file) => file.path !== path)); setActive(SKILL_FILE); }} />
        </div>
        {agents.length > 0 && (
          <div className="flex flex-col gap-1.5"><span className={LABEL}>{t("Mount on")}</span>
            <div className="flex flex-wrap gap-1.5">
              {/* The agents you can mount it on come first (p23/05). */}
              {[...agents].sort((a, b) => Number(b.canManage) - Number(a.canManage)).map((agent) => {
                const on = mountOn.includes(agent.id);
                return (
                  <button key={agent.id} type="button" disabled={!agent.canManage} aria-pressed={on}
                    onClick={() => setMountOn((list) => (on ? list.filter((id) => id !== agent.id) : [...list, agent.id]))}
                    className={`inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-lg border bg-bg px-[9px] text-small [&>svg]:size-[13px] [&>svg]:text-muted ${on ? "border-border-strong text-text" : "border-border"} ${agent.canManage ? "text-text" : "text-faint"}`}>
                    <AgentFace size={18} />
                    {agent.personal ? t("My agent") : agent.canManage || !agent.managerName ? agent.name : t("{name} · managed by {manager}", { name: agent.name, manager: agent.managerName.split(/\s+/)[0] })}
                    {on && <Check />}
                  </button>
                );
              })}
            </div>
            <span className="text-small text-faint">
              {managers.length
                ? t("You can mount it only on agents you manage. {names} can mount it on theirs from the skill page.", { names: managers.join(managers.length === 2 ? " and " : ", ") })
                : t("Mount it on the agents that should use it. Each agent’s manager can turn it off.")}
            </span>
          </div>
        )}
      </div>
    </DialogFrame>
  );
}

// --- a skill's page (p23/06, p23/07) ------------------------------------------

/** "added “Skip PRs labelled internal”" for one new line; "" otherwise (the row says "edited it"). */
function editNote(before: string, after: string): string {
  const lines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);
  const old = new Set(lines(before));
  const added = lines(after).filter((line) => !old.has(line));
  const removed = lines(before).filter((line) => !new Set(lines(after)).has(line));
  if (added.length === 1 && removed.length === 0) return `added “${added[0].replace(/[.。]$/, "").slice(0, 120)}”`;
  return "";
}

export function SkillPage({ workspaceId, viewerId, viewerName, data }: { workspaceId: string; viewerId: string; viewerName: string; data: SkillPageData }) {
  const t = useT();
  const { toast } = useUI();
  const router = useRouter();
  const now = useMemo(() => new Date(), []);
  const { skill, agents } = data;
  const [editing, setEditing] = useState(false);
  const [files, setFiles] = useState<SkillFile[]>(skill.files);
  const [description, setDescription] = useState(skill.description);
  const [active, setActive] = useState(SKILL_FILE);
  const [busy, setBusy] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const creator = skill.createdBy;
  const creatorFirst = (creator?.displayName ?? "").split(/\s+/)[0];
  const who = (name: string | null) => (name && name === viewerName ? t("You") : name ?? t("Someone"));

  const discard = () => { setFiles(skill.files); setDescription(skill.description); setEditing(false); setError(null); };
  const save = async () => {
    setBusy(true);
    setError(null);
    const before = bodyOf(skill.files.find((file) => file.path === SKILL_FILE)?.body ?? "");
    const after = bodyOf(files.find((file) => file.path === SKILL_FILE)?.body ?? "");
    const result = await updateSkillAction(workspaceId, skill.id, {
      name: skill.name, description, note: editNote(before, after),
      files: files.map((file) => (file.path === SKILL_FILE ? { ...file, body: bodyOf(file.body) } : file)),
    });
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    setEditing(false);
    router.refresh();
  };
  const installLocally = async () => {
    if (installing) return;
    setInstalling(true);
    const res = await installTeamSkillLocallyAction(workspaceId, skill.id);
    setInstalling(false);
    if (!res.ok) {
      toast(t(res.error));
      return;
    }
    toast(t("Installed to {path}", { path: res.data.path }));
  };
  const toggle = async (agent: SkillAgent, on: boolean) => {
    const result = await setSkillOnAgentAction(workspaceId, skill.id, agent.id, on);
    if (!result.ok) setError(result.error);
    else router.refresh();
  };

  return (
    <div className="flex min-h-0 flex-1 gap-2 bg-surface max-[600px]:flex-col max-[600px]:gap-0 max-[600px]:overflow-y-auto max-[600px]:bg-bg" data-skill-page={skill.slug}>
      {deleting && (
        <DialogFrame from={t("Delete skill · {name}", { name: skill.name })} onClose={() => setDeleting(false)} width={440} top={150}
          footer={(
            <>
              <span className="flex-1" />
              <button type="button" onClick={() => setDeleting(false)} className={GHOST_BTN}>{t("Cancel")}</button>
              <button type="button" onClick={async () => {
                const result = await deleteSkillAction(workspaceId, skill.id);
                if (result.ok) router.push(`/${workspaceId}/team?tab=skills`); else { setError(result.error); setDeleting(false); }
              }} className={`${PRIMARY_BTN} text-[#d93025]`}>{t("Delete skill")}</button>
            </>
          )}>
          <p className="m-0 text-body leading-[1.6] text-muted">
            {skill.mounts.length
              ? t("It comes off {names}. Runs that already started keep it.", { names: skill.mounts.map((mount) => mount.agentName).join(", ") })
              : t("No agent has it mounted.")}
          </p>
        </DialogFrame>
      )}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-bg max-[600px]:flex-none max-[600px]:overflow-visible max-[600px]:rounded-none max-[600px]:border-0">
        <PageHead
          crumbs={[{ label: t("Team"), href: `/${workspaceId}/team` }, { label: t("Skills"), href: `/${workspaceId}/team?tab=skills` }, { label: skill.name }]}
          actions={editing ? (
            <>
              <button type="button" onClick={discard} className={GHOST_BTN}>{t("Discard")}</button>
              <button type="button" disabled={busy} onClick={() => void save()} className={`${PRIMARY_BTN} ml-1 disabled:opacity-50`}>{t("Save changes")}</button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={installing}
                onClick={() => void installLocally()}
                className="inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-bg px-2.5 text-small text-text transition-colors hover:bg-elevated disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Download size={12} aria-hidden />
                <span>{installing ? t("Installing…") : t("Install locally")}</span>
              </button>
              <Menu align="right" width={200} ariaLabel={t("More for {name}", { name: skill.name })} triggerClassName={ICON_BTN} trigger={<Ellipsis size={16} />}>
                {(close) => (
                  <>
                    {skill.canEdit && <MenuItem onSelect={() => { close(); setEditing(true); }}>{t("Edit skill")}</MenuItem>}
                    <MenuItem onSelect={() => { close(); void navigator.clipboard?.writeText(skill.files.find((file) => file.path === SKILL_FILE)?.body ?? ""); }}>{t("Copy SKILL.md")}</MenuItem>
                    {skill.canEdit && <MenuItem danger onSelect={() => { close(); setDeleting(true); }}>{t("Delete skill")}</MenuItem>}
                  </>
                )}
              </Menu>
            </>
          )}
        />
        {!skill.canEdit && creator && (
          <div className="mx-5 mt-3 flex items-center gap-2 rounded-[10px] border border-border bg-surface px-3 py-[9px] text-small text-muted" data-skill-locked>
            <Lock size={14} className="shrink-0 text-faint" />
            {t("{name} made this skill. Only {first} or an admin can change it. You can mount it on agents you manage.", { name: creator.displayName, first: creatorFirst })}
          </div>
        )}
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 pt-3 pb-5">
          {error && <p className="m-0 text-small text-[#d93025]">{t(error)}</p>}
          <FilesEditor files={files} active={active} onActive={setActive} editing={editing} ring={editing} slug={skill.slug} description={description} onDescription={setDescription}
            onChange={(path, body) => setFiles((list) => list.map((file) => (file.path === path ? { ...file, body } : file)))}
            onAdd={(path) => { setFiles((list) => (list.some((file) => file.path === path) ? list : [...list, { path, body: "" }])); setActive(path); }}
            onRemove={(path) => { setFiles((list) => list.filter((file) => file.path !== path)); setActive(SKILL_FILE); }} />
        </div>
      </section>
      <aside className="flex min-h-0 w-[400px] shrink-0 flex-col gap-5 overflow-y-auto rounded-xl border border-border bg-bg p-5 max-[600px]:w-full max-[600px]:flex-none max-[600px]:overflow-visible max-[600px]:rounded-none max-[600px]:border-0 max-[600px]:px-4" data-skill-side>
        <dl className="m-0 grid grid-cols-[96px_minmax(0,1fr)] items-center gap-y-2.5 text-body">
          <dt className="text-muted">{t("Created by")}</dt>
          <dd className="m-0 flex min-w-0 items-center gap-2">
            {creator ? <><AssigneeAvatar displayName={creator.displayName} avatar={creator.avatar} size={20} /><span className="truncate">{creator.id === viewerId ? t("You") : creator.displayName}</span></> : "—"}
          </dd>
          <dt className="text-muted">{t("Updated")}</dt><dd className="m-0 tabular-nums">{stamp(skill.updatedAt, now, t)}</dd>
        </dl>
        <div>
          <div className="mb-2 text-small text-faint">{t("Mounted on")}</div>
          {agents.length > 0 ? (
            <div className="space-y-1">
              {agents.map((agent) => {
                const label = agent.personal ? t("My agent") : agent.name;
                const managed = agent.personal
                  ? t("Your personal agent")
                  : agent.managerId === viewerId
                    ? t("Managed by you")
                    : agent.managerName
                      ? t("Managed by {name}", { name: agent.managerName })
                      : t("No manager");
                return (
                  <div key={agent.id} className="-mx-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-surface" data-skill-agent={agent.name}>
                    <div className="min-w-0">
                      <b className={`block truncate text-body font-medium ${agent.mounted && agent.enabled ? "" : "text-muted"}`}>{label}</b>
                      <div className="mt-0.5 truncate text-small text-faint">{agent.mounted ? managed : t("{managed} · not mounted", { managed })}</div>
                    </div>
                    <Switch checked={agent.mounted && agent.enabled} disabled={!agent.canManage} label={t("Use on {name}", { name: label })} onChange={(next) => void toggle(agent, next)} />
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="m-0 text-small text-faint">{t("Not mounted on any agent.")}</p>
          )}
          <div className="mt-2 flex items-start gap-1.5 text-small text-faint"><Info size={13} className="mt-[3px] shrink-0" />{t("Each manager turns a skill on or off for the agents they manage.")}</div>
        </div>
        <div>
          <div className="mb-2 text-small text-faint">{t("History")}</div>
          <div className="space-y-1">
            {editing && (
              <HistoryRow icon={<Pencil />}><b className="font-medium text-text">{t("You")}</b> {t("are editing. Runs that already started keep the version they began with.")}</HistoryRow>
            )}
            {skill.history.map((entry) => (
              <HistoryRow key={entry.id} icon={entry.kind === "created" ? <Plus /> : <Pencil />}>
                <b className="font-medium text-text">{who(entry.actorName)}</b>{" "}
                {entry.kind === "created"
                  ? t("created it · {date}", { date: dayLabel(entry.createdAt, now, t) })
                  : t("{change} · {date}. Used from runs that started after {time}.", { change: entry.note || t("edited it"), date: dayLabel(entry.createdAt, now, t), time: clock(entry.createdAt) })}
              </HistoryRow>
            ))}
          </div>
        </div>
      </aside>
    </div>
  );
}

function HistoryRow({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="-mx-2 grid grid-cols-[20px_minmax(0,1fr)] gap-x-2.5 rounded-lg px-2 py-2 text-small tabular-nums leading-[1.55] text-muted transition-colors hover:bg-surface [&>svg]:mt-[3px] [&>svg]:size-[13px]">
      {icon}<span>{children}</span>
    </div>
  );
}
