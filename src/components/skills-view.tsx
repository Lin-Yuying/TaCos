"use client";

import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  BookOpen,
  Check,
  Copy,
  Download,
  Ellipsis,
  FileCode,
  FileText,
  Folder,
  Info,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Shield,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { AssigneeAvatar } from "@/components/issue-table";
import { useT } from "@/components/i18n-context";
import { Markdown } from "@/components/markdown";
import { Menu, MenuItem } from "@/components/menu";
import { AgentFace } from "@/components/team-view";
import { DialogFrame, Switch } from "@/components/ui/dialog-frame";
import { ICON_BTN, PageHead, PRIMARY_BTN, type PageTab } from "@/components/ui/page-head";
import {
  createSkillAction,
  deleteSkillAction,
  installTeamSkillLocallyAction,
  setSkillOnAgentAction,
  shareMachineSkillAction,
  toggleUnifiedSkillPinAction,
  updateSkillAction,
} from "@/app/skill-actions";
import { useUI } from "@/components/ui-context";
import type { SkillFile, SkillSummary } from "@/lib/org/skills";
import type { MachineSkill, SkillAgent, SkillPageData, SkillsList } from "@/lib/org/skill-page";

/**
 * Team › Skills and Skill Detail Page: pure monochrome library with unified Always on switches,
 * file-tree + Markdown preview/source viewer, and direct bridge to creating a Shared Agent.
 */
type T = ReturnType<typeof useT>;

const GHOST_BTN = "inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-small text-muted transition-colors hover:bg-active hover:text-text [&>svg]:size-3.5";
const HAIRLINE_BTN = "inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-bg px-2.5 text-small text-text transition-colors hover:border-border-strong hover:bg-active disabled:cursor-not-allowed disabled:opacity-45";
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
  if (on.length) {
    return (
      <>
        <Faces count={on.length} />
        <span className="truncate">{on.map((mount) => label(mount.agentName)).join(", ")}</span>
      </>
    );
  }
  return <span className="truncate text-faint">{t("On demand via @")}</span>;
}

// --- Team › Skills library ----------------------------------------------------

const GRID = "grid grid-cols-[20px_minmax(0,1fr)_180px_120px_minmax(96px,auto)] items-center gap-3 rounded-lg px-3 max-[760px]:grid-cols-[20px_minmax(0,1fr)_auto] max-[600px]:gap-2 max-[600px]:px-2";

export function SkillsTab({ workspaceId, viewerId, tabs, data }: { workspaceId: string; viewerId: string; tabs: PageTab[]; data: SkillsList }) {
  const t = useT();
  const { toast } = useUI();
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [pinOverrides, setPinOverrides] = useState<Record<string, boolean>>({});
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const match = (text: string) => !needle || text.toLowerCase().includes(needle);
  const skills = data.skills.filter((skill) => match(`${skill.name} ${skill.description}`));
  const myAgent = useMemo(() => data.agents.find((agent) => agent.personal) ?? null, [data.agents]);

  const localByTeamId = useMemo(() => {
    const map = new Map<string, MachineSkill>();
    for (const item of data.machine) {
      if (item.sharedSkillId) map.set(item.sharedSkillId, item);
    }
    return map;
  }, [data.machine]);

  function findMatchedLocal(skill: SkillSummary): MachineSkill | null {
    return (
      localByTeamId.get(skill.id) ??
      data.machine.find(
        (item) =>
          item.name.toLowerCase() === skill.slug.toLowerCase() ||
          item.name.toLowerCase() === skill.name.toLowerCase()
      ) ??
      null
    );
  }

  function isAlwaysOn(skill: SkillSummary): boolean {
    if (skill.id in pinOverrides) return pinOverrides[skill.id];
    const mountedOnMine = Boolean(
      myAgent && skill.mounts.some((m) => m.agentId === myAgent.id && m.enabled)
    );
    const matchedLocal = findMatchedLocal(skill);
    return mountedOnMine || Boolean(matchedLocal?.pinned);
  }

  async function toggleAlwaysOn(skill: SkillSummary, next: boolean) {
    if (togglingIds[skill.id]) return;
    const prev = isAlwaysOn(skill);
    const matchedLocal = findMatchedLocal(skill);
    setTogglingIds((curr) => ({ ...curr, [skill.id]: true }));
    setPinOverrides((curr) => ({ ...curr, [skill.id]: next }));
    const res = await toggleUnifiedSkillPinAction(
      workspaceId,
      { localSlug: matchedLocal?.name ?? null, teamSkillId: skill.id },
      next
    );
    setTogglingIds((curr) => {
      const copy = { ...curr };
      delete copy[skill.id];
      return copy;
    });
    if (!res.ok) {
      setPinOverrides((curr) => ({ ...curr, [skill.id]: prev }));
      toast(t(res.error));
      return;
    }
    toast(next ? t("Always on for My agent") : t("Switched to on-demand via @"));
    router.refresh();
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-team-view="skills">
      {creating && <NewSkillDialog workspaceId={workspaceId} agents={data.agents} onClose={() => setCreating(false)} />}
      <PageHead
        title={t("Team")}
        tabs={tabs}
        actions={(
          <>
            {searching && (
              <input
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Escape") { setQuery(""); setSearching(false); } }}
                placeholder={t("Find a skill")}
                aria-label={t("Find a skill")}
                className="mr-1 h-[30px] w-52 max-[600px]:w-32 rounded-lg border border-border-strong bg-bg px-2.5 text-small text-text placeholder:text-faint focus:outline-none"
              />
            )}
            <button
              type="button"
              aria-label={t("Search skills")}
              aria-pressed={searching}
              onClick={() => { setSearching(!searching); setQuery(""); }}
              className={ICON_BTN}
            >
              <Search />
            </button>
            <Link
              href={`/${workspaceId}/settings#my-agent-skills`}
              aria-label={t("My local skills")}
              title={t("My local skills")}
              className={`${GHOST_BTN} ml-0.5 max-[600px]:w-[30px] max-[600px]:justify-center max-[600px]:px-0`}
            >
              <SlidersHorizontal aria-hidden />
              <span className="max-[600px]:hidden">{t("My local skills")}</span>
            </Link>
            <button type="button" onClick={() => setCreating(true)} className={`${PRIMARY_BTN} ml-1`}>
              <Plus />{t("New skill")}
            </button>
          </>
        )}
      />
      {data.skills.length === 0 ? (
        <div className="flex flex-1 flex-col items-center px-6 pt-[160px] text-center">
          <span className="mb-3.5 grid size-7 place-items-center rounded-md bg-surface text-muted shadow-[inset_0_0_0_1px_var(--color-border)]" aria-hidden>
            <BookOpen size={15} strokeWidth={1.75} />
          </span>
          <h2 className="m-0 mb-1.5 text-lead font-semibold text-text">{t("No shared skills yet")}</h2>
          <p className="m-0 mb-4 max-w-[420px] text-body leading-[1.6] text-muted">
            {t("Skills are reusable instructions and workflows that any agent can follow.")}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button type="button" onClick={() => setCreating(true)} className={PRIMARY_BTN}>
              <Plus />{t("New skill")}
            </button>
            <Link href={`/${workspaceId}/settings#my-agent-skills`} className={GHOST_BTN}>
              <SlidersHorizontal aria-hidden />{t("Manage my local skills")}
            </Link>
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto pb-6">
          <div className="max-w-[1160px] px-2 pt-2">
            <div className={`${GRID} min-h-9 text-meta font-medium text-faint max-[760px]:hidden`} aria-hidden>
              <span />
              <span>{t("Skill")}</span>
              <span>{t("Used by")}</span>
              <span>{t("Author")}</span>
              <span className="text-right">{t("Always on")}</span>
            </div>
            {skills.map((skill) => {
              const onMine = isAlwaysOn(skill);
              return (
                <div
                  key={skill.id}
                  data-skill-row={skill.slug}
                  onClick={(event) => {
                    if (!(event.target as HTMLElement).closest("button,a,label,[role=switch]")) {
                      router.push(`/${workspaceId}/team/skills/${skill.id}`);
                    }
                  }}
                  className={`${GRID} min-h-14 cursor-pointer py-1.5 text-body hover:bg-surface`}
                >
                  <BookOpen size={16} className="text-muted" aria-hidden />
                  <span className="min-w-0">
                    <span className="block truncate text-text">{skill.name}</span>
                    <span className="mt-0.5 block truncate text-small text-faint">{skill.description}</span>
                  </span>
                  <span className="flex min-w-0 items-center gap-2 whitespace-nowrap text-small text-muted max-[760px]:hidden">
                    <MountedOn skill={skill} />
                  </span>
                  <span className="flex min-w-0 items-center gap-2 whitespace-nowrap text-small text-muted max-[760px]:hidden">
                    {skill.createdBy
                      ? (
                        <>
                          <AssigneeAvatar displayName={skill.createdBy.displayName} avatar={skill.createdBy.avatar} size={20} />
                          <span className="truncate">{skill.createdBy.id === viewerId ? t("You") : skill.createdBy.displayName}</span>
                        </>
                      )
                      : "—"}
                  </span>
                  <span
                    className="flex items-center justify-end"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <label className="inline-flex cursor-pointer items-center gap-2 whitespace-nowrap text-meta text-muted">
                      <span className="hidden max-[760px]:inline max-[420px]:hidden">{t("Always on")}</span>
                      <Switch
                        checked={onMine}
                        disabled={Boolean(togglingIds[skill.id])}
                        label={t("Always on: {name}", { name: skill.name })}
                        onChange={(next) => void toggleAlwaysOn(skill, next)}
                      />
                    </label>
                  </span>
                </div>
              );
            })}
            {skills.length === 0 && needle && (
              <p className="px-3 py-6 text-small text-faint">{t("No matching skills.")}</p>
            )}
          </div>
          <div className="mx-5 my-3 flex max-w-[720px] items-center gap-1.5 text-small text-faint">
            <Info size={13} className="shrink-0" aria-hidden />
            {t("Anyone can share a skill. Use @skill in any chat on demand, or turn on Always on for My agent.")}
          </div>
        </div>
      )}
    </div>
  );
}

// --- compact files editor (used by NewSkillDialog) ----------------------------

function FilesEditor({ files, active, onActive, editing, ring, slug, description, onDescription, onChange, onAdd, onRemove }: {
  files: SkillFile[];
  active: string;
  onActive: (path: string) => void;
  editing: boolean;
  ring?: boolean;
  slug: string;
  description: string;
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

// --- New skill dialog ---------------------------------------------------------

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

// --- Skill detail page: file tree + preview/source + inspector ----------------

type FileGroup = {
  dir: string;
  items: { file: SkillFile; label: string }[];
};

function groupFilesByDir(files: SkillFile[]): FileGroup[] {
  const byDir = new Map<string, { file: SkillFile; label: string }[]>();
  for (const file of files) {
    const slash = file.path.indexOf("/");
    const dir = slash === -1 ? "" : `${file.path.slice(0, slash)}/`;
    const label = slash === -1 ? file.path : file.path.slice(slash + 1);
    const list = byDir.get(dir) ?? [];
    list.push({ file, label });
    byDir.set(dir, list);
  }
  const dirs = [...byDir.keys()].sort((a, b) => {
    if (a === "") return -1;
    if (b === "") return 1;
    return a.localeCompare(b);
  });
  return dirs.map((dir) => ({
    dir,
    items: (byDir.get(dir) ?? []).sort((a, b) => {
      if (dir === "") {
        if (a.file.path === SKILL_FILE) return -1;
        if (b.file.path === SKILL_FILE) return 1;
      }
      return a.label.localeCompare(b.label);
    }),
  }));
}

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
  const runnerOffline = data.serverMode && !data.runnerOnline;

  const [editing, setEditing] = useState(false);
  const [files, setFiles] = useState<SkillFile[]>(skill.files);
  const [description, setDescription] = useState(skill.description);
  const [active, setActive] = useState(SKILL_FILE);
  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const [addingPath, setAddingPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [agentOverrides, setAgentOverrides] = useState<Record<string, boolean>>({});
  const [togglingAgents, setTogglingAgents] = useState<Record<string, boolean>>({});

  const creator = skill.createdBy;
  const creatorFirst = (creator?.displayName ?? "").split(/\s+/)[0];
  const who = (name: string | null) => (name && name === viewerName ? t("You") : name ?? t("Someone"));
  const invokeToken = /[^\x00-\x7f]/.test(skill.name) ? skill.name : skill.slug;

  const activeFile = useMemo(
    () => files.find((item) => item.path === active) ?? files[0] ?? { path: SKILL_FILE, body: "" },
    [files, active]
  );
  const isSkillFile = activeFile.path === SKILL_FILE;
  const isMarkdownFile = activeFile.path.toLowerCase().endsWith(".md");
  const showFileTree = files.length > 1 || editing;
  const fileGroups = useMemo(() => groupFilesByDir(files), [files]);

  const discard = () => {
    setFiles(skill.files);
    setDescription(skill.description);
    setActive(SKILL_FILE);
    setAddingPath(null);
    setEditing(false);
    setError(null);
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    const before = bodyOf(skill.files.find((file) => file.path === SKILL_FILE)?.body ?? "");
    const after = bodyOf(files.find((file) => file.path === SKILL_FILE)?.body ?? "");
    const result = await updateSkillAction(workspaceId, skill.id, {
      name: skill.name,
      description,
      note: editNote(before, after),
      files: files.map((file) => (file.path === SKILL_FILE ? { ...file, body: bodyOf(file.body) } : file)),
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setAddingPath(null);
    setEditing(false);
    router.refresh();
  };

  const syncLocal = async () => {
    if (syncing || !data.localName || runnerOffline) return;
    setSyncing(true);
    const res = await shareMachineSkillAction(workspaceId, data.localName);
    setSyncing(false);
    if (!res.ok) {
      toast(t(res.error));
      return;
    }
    toast(t("Synced local changes"));
    router.refresh();
  };

  const installLocally = async () => {
    if (installing || runnerOffline) return;
    setInstalling(true);
    const res = await installTeamSkillLocallyAction(workspaceId, skill.id);
    setInstalling(false);
    if (!res.ok) {
      toast(t(res.error));
      return;
    }
    toast(t("Installed to {path}", { path: res.data.path }));
    router.refresh();
  };

  const isAgentOn = (agent: SkillAgent) => {
    if (agent.id in agentOverrides) return agentOverrides[agent.id];
    return agent.personal
      ? Boolean((agent.mounted && agent.enabled) || data.pinnedLocally)
      : Boolean(agent.mounted && agent.enabled);
  };

  const toggleAgent = async (agent: SkillAgent, on: boolean) => {
    if (togglingAgents[agent.id]) return;
    const prev = isAgentOn(agent);
    setTogglingAgents((curr) => ({ ...curr, [agent.id]: true }));
    setAgentOverrides((curr) => ({ ...curr, [agent.id]: on }));
    const result = agent.personal
      ? await toggleUnifiedSkillPinAction(
          workspaceId,
          { localSlug: data.localName, teamSkillId: skill.id },
          on
        )
      : await setSkillOnAgentAction(workspaceId, skill.id, agent.id, on);
    setTogglingAgents((curr) => {
      const copy = { ...curr };
      delete copy[agent.id];
      return copy;
    });
    if (!result.ok) {
      setAgentOverrides((curr) => ({ ...curr, [agent.id]: prev }));
      setError(result.error);
      toast(t(result.error));
    } else {
      setError(null);
      router.refresh();
    }
  };

  const updateActiveBody = (nextBody: string) => {
    setFiles((list) => list.map((item) => (item.path === activeFile.path ? { ...item, body: nextBody } : item)));
  };

  const addFile = (rawPath: string) => {
    const clean = rawPath.trim();
    if (!clean) return;
    setFiles((list) => (list.some((item) => item.path.toLowerCase() === clean.toLowerCase()) ? list : [...list, { path: clean, body: "" }]));
    setActive(clean);
  };

  const removeFile = (path: string) => {
    if (path === SKILL_FILE) return;
    setFiles((list) => list.filter((item) => item.path !== path));
    if (active === path) setActive(SKILL_FILE);
  };

  const editableBody = isSkillFile ? bodyOf(activeFile.body) : activeFile.body;
  const previewBody = isSkillFile ? bodyOf(activeFile.body) : activeFile.body;

  const contentViewer = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" data-skill-files>
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border-soft px-5 max-[600px]:px-4">
        <span className="min-w-0 truncate font-mono text-small text-muted" title={activeFile.path}>
          {activeFile.path}
        </span>
        {!editing && isMarkdownFile && (
          <div className="inline-flex shrink-0 items-center gap-px rounded-lg bg-elevated p-0.5" role="tablist" aria-label={t("View mode")}>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "preview"}
              onClick={() => setViewMode("preview")}
              className={`inline-flex h-6 items-center rounded-md px-2.5 text-meta transition-colors ${
                viewMode === "preview"
                  ? "bg-bg font-medium text-text shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
                  : "text-muted hover:text-text"
              }`}
            >
              {t("Preview")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "source"}
              onClick={() => setViewMode("source")}
              className={`inline-flex h-6 items-center rounded-md px-2.5 text-meta transition-colors ${
                viewMode === "source"
                  ? "bg-bg font-medium text-text shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
                  : "text-muted hover:text-text"
              }`}
            >
              {t("Source code")}
            </button>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 max-[600px]:px-4">
        {error && <p className="m-0 mb-3 text-small text-[#d93025]">{t(error)}</p>}
        {editing ? (
          <div className="flex flex-col gap-3">
            {isSkillFile && (
              <div className={`rounded-[10px] border border-border bg-surface px-3.5 py-2.5 ${MONO} leading-[1.6] text-faint`}>
                <div>---</div>
                <div>name: {skill.slug}</div>
                <label className="flex items-baseline gap-1">
                  <span className="shrink-0">description:</span>
                  <input
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    aria-label={t("Description")}
                    className="min-w-0 flex-1 bg-transparent font-[inherit] text-text outline-none placeholder:text-faint"
                  />
                </label>
                <div>---</div>
              </div>
            )}
            <textarea
              value={editableBody}
              onChange={(event) => updateActiveBody(event.target.value)}
              aria-label={t("Contents of {path}", { path: activeFile.path })}
              placeholder={isSkillFile ? t("What the agent should do, step by step") : ""}
              className="block min-h-[320px] w-full resize-none rounded-[10px] border border-border-strong bg-bg px-3.5 py-3 font-mono text-small leading-[1.65] text-text outline-none shadow-[0_0_0_3px_var(--color-active)] [field-sizing:content] placeholder:text-faint"
            />
          </div>
        ) : isMarkdownFile && viewMode === "preview" ? (
          <div className="min-w-0">
            {isSkillFile && skill.description.trim() && (
              <div className="mb-4 rounded-[10px] border border-border bg-surface px-3.5 py-2.5 text-small leading-relaxed text-muted">
                {skill.description}
              </div>
            )}
            {previewBody.trim() ? (
              <div className="text-prose text-text">
                <Markdown source={previewBody} prose />
              </div>
            ) : (
              <p className="m-0 text-small text-faint">{t("No instructions written yet.")}</p>
            )}
          </div>
        ) : (
          <pre className="m-0 whitespace-pre-wrap break-words font-mono text-small leading-[1.6] text-text">
            {activeFile.body}
          </pre>
        )}
      </div>
    </div>
  );

  return (
    <div
      className="flex min-h-0 flex-1 gap-2 bg-surface max-[760px]:flex-col max-[760px]:gap-0 max-[760px]:overflow-y-auto max-[760px]:bg-bg"
      data-skill-page={skill.slug}
    >
      {deleting && (
        <DialogFrame
          from={t("Delete skill · {name}", { name: skill.name })}
          onClose={() => setDeleting(false)}
          width={440}
          top={150}
          footer={(
            <>
              <span className="flex-1" />
              <button type="button" onClick={() => setDeleting(false)} className={GHOST_BTN}>{t("Cancel")}</button>
              <button
                type="button"
                onClick={async () => {
                  const result = await deleteSkillAction(workspaceId, skill.id);
                  if (result.ok) router.push(`/${workspaceId}/team?tab=skills`);
                  else { setError(result.error); setDeleting(false); }
                }}
                className={`${PRIMARY_BTN} text-[#d93025]`}
              >
                {t("Delete skill")}
              </button>
            </>
          )}
        >
          <p className="m-0 text-body leading-[1.6] text-muted">
            {skill.mounts.length
              ? t("It comes off {names}. Runs that already started keep it.", { names: skill.mounts.map((mount) => mount.agentName).join(", ") })
              : t("No agent has it mounted.")}
          </p>
        </DialogFrame>
      )}

      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-bg max-[760px]:flex-none max-[760px]:overflow-visible max-[760px]:rounded-none max-[760px]:border-0">
        <PageHead
          crumbs={[
            { label: t("Team"), href: `/${workspaceId}/team` },
            { label: t("Skills"), href: `/${workspaceId}/team?tab=skills` },
            { label: skill.name },
          ]}
          actions={editing ? (
            <>
              <button type="button" onClick={discard} className={GHOST_BTN}>{t("Discard")}</button>
              <button type="button" disabled={busy} onClick={() => void save()} className={`${PRIMARY_BTN} ml-1 disabled:opacity-50`}>
                {t("Save changes")}
              </button>
            </>
          ) : (
            <>
              {data.installedLocally && data.localName && skill.canEdit && (
                <button
                  type="button"
                  disabled={syncing || runnerOffline}
                  title={runnerOffline ? t("Your computer is offline") : t("Sync local changes")}
                  onClick={() => void syncLocal()}
                  className={HAIRLINE_BTN}
                >
                  <RefreshCw size={12} className={syncing ? "animate-spin" : ""} aria-hidden />
                  <span className="max-[600px]:hidden">{syncing ? t("Syncing…") : t("Sync local changes")}</span>
                </button>
              )}
              <Menu
                align="right"
                width={220}
                ariaLabel={t("More for {name}", { name: skill.name })}
                triggerClassName={ICON_BTN}
                trigger={<Ellipsis size={16} />}
              >
                {(close) => (
                  <>
                    {skill.canEdit && (
                      <MenuItem onSelect={() => { close(); setEditing(true); }}>
                        <Pencil size={13} aria-hidden />{t("Edit skill")}
                      </MenuItem>
                    )}
                    <MenuItem
                      disabled={installing || runnerOffline}
                      onSelect={() => { close(); void installLocally(); }}
                    >
                      <Download size={13} aria-hidden />
                      {installing ? t("Installing…") : t("Download to this computer")}
                    </MenuItem>
                    <MenuItem onSelect={() => {
                      close();
                      void navigator.clipboard?.writeText(skill.files.find((file) => file.path === SKILL_FILE)?.body ?? "");
                      toast(t("Copied SKILL.md"));
                    }}>
                      <Copy size={13} aria-hidden />{t("Copy SKILL.md")}
                    </MenuItem>
                    {skill.canEdit && (
                      <MenuItem danger onSelect={() => { close(); setDeleting(true); }}>
                        <Trash2 size={13} aria-hidden />{t("Delete skill")}
                      </MenuItem>
                    )}
                  </>
                )}
              </Menu>
            </>
          )}
        />

        {!skill.canEdit && creator && (
          <div className="mx-4 mt-3 mb-1 flex shrink-0 items-center gap-2 rounded-[10px] border border-border bg-surface px-3 py-[9px] text-small text-muted" data-skill-locked>
            <Lock size={14} className="shrink-0 text-faint" aria-hidden />
            <span>
              {t("{name} made this skill. Only {first} or an admin can change it. You can mount it on agents you manage.", { name: creator.displayName, first: creatorFirst })}
            </span>
          </div>
        )}

        {showFileTree ? (
          <div className="flex min-h-0 flex-1 overflow-hidden max-[760px]:flex-col">
            <aside
              aria-label={t("Files")}
              className="flex w-[220px] shrink-0 flex-col overflow-y-auto border-r border-border bg-surface p-2.5 max-[760px]:max-h-[180px] max-[760px]:w-full max-[760px]:border-b max-[760px]:border-r-0"
            >
              <div className="mb-1.5 flex items-center justify-between px-2 py-0.5 text-caption font-medium text-faint">
                <span>{t("Files")}</span>
                <span className="tabular-nums">{files.length}</span>
              </div>
              <div className="flex flex-col gap-2">
                {fileGroups.map((group) => (
                  <div key={group.dir || "__root__"} className="flex flex-col gap-0.5">
                    {group.dir && (
                      <div className="flex items-center gap-1.5 px-2 pt-1 pb-0.5 font-mono text-caption text-faint">
                        <Folder size={12} className="shrink-0" aria-hidden />
                        <span className="truncate">{group.dir}</span>
                      </div>
                    )}
                    {group.items.map(({ file, label }) => {
                      const isSelected = file.path === activeFile.path;
                      return (
                        <div
                          key={file.path}
                          className={`group/tree flex min-w-0 items-center gap-1 rounded-md transition-colors ${
                            group.dir ? "pl-3" : ""
                          } ${
                            isSelected
                              ? "bg-bg font-medium text-text shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
                              : "text-muted hover:bg-elevated hover:text-text"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => setActive(file.path)}
                            title={file.path}
                            className="flex h-7 min-w-0 flex-1 items-center gap-1.5 px-2 text-left font-mono text-meta"
                          >
                            {file.path.toLowerCase().endsWith(".md")
                              ? <FileText size={13} className="shrink-0 text-faint" aria-hidden />
                              : <FileCode size={13} className="shrink-0 text-faint" aria-hidden />}
                            <span className="min-w-0 truncate">{label}</span>
                          </button>
                          {editing && file.path !== SKILL_FILE && (
                            <button
                              type="button"
                              aria-label={t("Remove {path}", { path: file.path })}
                              onClick={() => removeFile(file.path)}
                              className="mr-1 grid size-5 shrink-0 place-items-center rounded text-faint opacity-0 hover:text-text focus-visible:opacity-100 group-hover/tree:opacity-100"
                            >
                              <X size={12} aria-hidden />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
              {editing && (
                <div className="mt-2 pt-1">
                  {addingPath === null ? (
                    <button
                      type="button"
                      onClick={() => setAddingPath("")}
                      className="inline-flex h-7 w-full items-center gap-1.5 rounded-md px-2 font-mono text-meta text-muted transition-colors hover:bg-elevated hover:text-text"
                    >
                      <Plus size={13} aria-hidden />
                      <span>{t("Add file")}</span>
                    </button>
                  ) : (
                    <input
                      autoFocus
                      value={addingPath}
                      onChange={(event) => setAddingPath(event.target.value)}
                      placeholder="scripts/check.sh"
                      aria-label={t("File path")}
                      onBlur={() => setAddingPath(null)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") setAddingPath(null);
                        if (event.key === "Enter" && addingPath.trim()) {
                          addFile(addingPath);
                          setAddingPath(null);
                        }
                      }}
                      className="h-7 w-full rounded-md border border-border-strong bg-bg px-2 font-mono text-meta text-text outline-none placeholder:text-faint"
                    />
                  )}
                </div>
              )}
              {!editing && files.length > 1 && (
                <div className="mt-auto flex items-start gap-1.5 border-t border-border-soft px-1.5 pt-2.5 text-caption leading-snug text-faint">
                  <Shield size={12} className="mt-0.5 shrink-0" aria-hidden />
                  <span>{t("Private and .gitignore files are excluded on share")}</span>
                </div>
              )}
            </aside>
            {contentViewer}
          </div>
        ) : (
          contentViewer
        )}
      </section>

      <aside
        className="flex min-h-0 w-[380px] shrink-0 flex-col gap-5 overflow-y-auto rounded-xl border border-border bg-bg p-5 max-[760px]:w-full max-[760px]:flex-none max-[760px]:overflow-visible max-[760px]:rounded-none max-[760px]:border-0 max-[760px]:border-t max-[760px]:px-4"
        data-skill-side
      >
        <dl className="m-0 grid grid-cols-[96px_minmax(0,1fr)] items-center gap-y-2.5 text-body">
          <dt className="text-muted">{t("Created by")}</dt>
          <dd className="m-0 flex min-w-0 items-center gap-2">
            {creator ? (
              <>
                <AssigneeAvatar displayName={creator.displayName} avatar={creator.avatar} size={20} />
                <span className="truncate">{creator.id === viewerId ? t("You") : creator.displayName}</span>
              </>
            ) : "—"}
          </dd>
          <dt className="text-muted">{t("Updated")}</dt>
          <dd className="m-0 tabular-nums">{stamp(skill.updatedAt, now, t)}</dd>
          <dt className="text-muted">{t("Invoke")}</dt>
          <dd className="m-0 min-w-0">
            <code className="inline-block max-w-full truncate rounded-[5px] border border-border bg-surface px-1.5 py-0.5 font-mono text-meta text-text">
              @{invokeToken}
            </code>
          </dd>
        </dl>

        <div>
          <div className="mb-2 text-small text-faint">{t("Mounted on")}</div>
          {agents.length > 0 ? (
            <div className="space-y-1">
              {agents.map((agent) => {
                const on = isAgentOn(agent);
                const label = agent.personal ? t("My agent") : agent.name;
                const managed = agent.personal
                  ? (on ? t("Your personal agent") : t("On demand via @"))
                  : agent.managerId === viewerId
                    ? t("Managed by you")
                    : agent.managerName
                      ? t("Managed by {name}", { name: agent.managerName })
                      : t("No manager");
                return (
                  <div
                    key={agent.id}
                    className="-mx-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-surface"
                    data-skill-agent={agent.name}
                  >
                    <div className="min-w-0">
                      <b className={`block truncate text-body font-medium ${on ? "text-text" : "text-muted"}`}>{label}</b>
                      <div className="mt-0.5 truncate text-small text-faint">
                        {agent.personal ? managed : agent.mounted ? managed : t("{managed} · not mounted", { managed })}
                      </div>
                    </div>
                    <Switch
                      checked={on}
                      disabled={!agent.canManage || Boolean(togglingAgents[agent.id])}
                      label={t("Use on {name}", { name: label })}
                      onChange={(next) => void toggleAgent(agent, next)}
                    />
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="m-0 text-small text-faint">{t("Not mounted on any agent.")}</p>
          )}
          <div className="mt-2 flex items-start gap-1.5 text-small text-faint">
            <Info size={13} className="mt-[3px] shrink-0" aria-hidden />
            <span>{t("Each manager turns a skill on or off for the agents they manage.")}</span>
          </div>
        </div>

        <div className="rounded-[10px] border border-border bg-surface p-3.5" data-skill-share-agent-card>
          <div className="flex items-center gap-2">
            <AgentFace size={20} />
            <span className="text-body font-medium text-text">{t("Share compute with the team")}</span>
          </div>
          <p className="mt-1.5 mb-3 text-small leading-relaxed text-muted">
            {t("Create a shared agent backed by this skill on your computer so teammates can assign work directly.")}
          </p>
          <Link
            href={`/${workspaceId}/team?tab=agents&createAgent=1&skill=${skill.id}`}
            className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-border bg-bg px-3 text-small font-medium text-text transition-colors hover:border-border-strong hover:bg-active"
          >
            <span className="truncate">{t("Create shared agent with this skill")}</span>
            <ArrowRight size={13} className="shrink-0 text-muted" aria-hidden />
          </Link>
        </div>

        <div>
          <div className="mb-2 text-small text-faint">{t("History")}</div>
          <div className="space-y-1">
            {editing && (
              <HistoryRow icon={<Pencil />}>
                <b className="font-medium text-text">{t("You")}</b>{" "}
                {t("are editing. Runs that already started keep the version they began with.")}
              </HistoryRow>
            )}
            {skill.history.map((entry) => (
              <HistoryRow key={entry.id} icon={entry.kind === "created" ? <Plus /> : <Pencil />}>
                <b className="font-medium text-text">{who(entry.actorName)}</b>{" "}
                {entry.kind === "created"
                  ? t("created it · {date}", { date: dayLabel(entry.createdAt, now, t) })
                  : t("{change} · {date}. Used from runs that started after {time}.", {
                      change: entry.note || t("edited it"),
                      date: dayLabel(entry.createdAt, now, t),
                      time: clock(entry.createdAt),
                    })}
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
