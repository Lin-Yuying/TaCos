"use client";
import { safeAction } from "@/lib/ui/safe-action";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Check, Copy, Ellipsis, Plus, RefreshCw, Terminal, TriangleAlert, Upload, X } from "lucide-react";
import {
  createApiKeyAction,
  createProjectAction,
  revokeApiKeyAction,
  rotateApiKeyAction,
  saveWorkspaceIconAction,
  renameWorkspaceAction,
  setMembersSeeAllTasksAction,
  trashProjectAction,
  updateProjectAction,
} from "@/app/actions";
import {
  removeMemberAction,
  rotateJoinCodeAction,
  saveAvatarAction,
  saveDisplayNameAction,
  saveEmailAction,
  setMemberRoleAction,
  deleteWorkspaceAction,
  saveLocaleAction,
} from "@/app/auth-actions";
import {
  saveAgentRuntimeAction,
  setHarnessEnabledAction,
  runHarnessInstallAction,
  checkHarnessUpdatesAction,
} from "@/app/ai-actions";
import type { AiSettingsView, ModelKeysView } from "@/lib/ai-constants";
import { SettingsPanel, useSettingsPage } from "@/components/settings-shell";
import { Segmented, SettingsField, SettingsGroup, SettingsRow, SETTINGS_GHOST_BTN, SETTINGS_INPUT, SETTINGS_PRIMARY_BTN, SETTINGS_SELECT } from "@/components/settings-parts";
import { Modal } from "@/components/ui/modal";
import { Menu, MenuItem } from "@/components/menu";
import { useUI } from "@/components/ui-context";
import { ICON_BTN, SETTINGS_PAGE, SETTINGS_SCROLL } from "@/lib/page-chrome";
import { ModelKeysSection } from "@/components/model-keys-section";
import { AgentSettingsSection, type SkillChoice } from "@/components/agent-settings-section";
import type { TeamAgent } from "@/lib/org/team";
import { AgentUsageSection } from "@/components/agent-usage-section";
import { Switch } from "@/components/ui/switch";
import { HarnessSubscription } from "@/components/harness-subscription";
import type { AgentView } from "@/lib/workspace-agents";
import type { AgentUsageSummary } from "@/lib/agent-usage";
import { AssigneeAvatar } from "@/components/issue-table";
import { ProjectIcon, WorkspaceMark } from "@/components/icons";
import { LabelsManager } from "@/components/labels-manager";
import { PageTemplatesManager } from "@/components/page-templates-manager";
import { AutomationSettingsSection } from "@/components/automation-settings-section";
import { CycleSettingsSection } from "@/components/cycle-settings-section";
import type { AutomationSettingsView } from "@/lib/automations/store";
import type { CycleSettings, CycleSummary } from "@/lib/planning/cycles";
import type { ApiKeyRecord, ApiKeyScope, Label, Member, Project } from "@/lib/issues";
import type { HarnessSettingsView } from "@/lib/harness/types";
import type { PageTemplate } from "@/lib/page-templates";
import { BUILTIN_AVATARS, BUILTIN_AVATAR_LABELS, builtinAvatarId } from "@/lib/avatars";
import { formatDate, timeAgo } from "@/lib/format";
import { LOCALES, LOCALE_LABELS, type Locale } from "@/lib/i18n";
import { interpolate, useLocale, useT } from "@/components/i18n-context";
import { ROLE_LABEL, workspaceRole } from "@/lib/org/roles";
import { PluginsSettings } from "@/components/plugins-settings";
import type { PluginSettingsView } from "@/lib/plugins";

const ROW_BUTTON =
  "shrink-0 rounded-md border border-border px-2 py-1 text-small text-muted transition-colors hover:bg-elevated hover:text-text disabled:opacity-40";

function CopyButton({ text, label }: { text: string; label?: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      className={SETTINGS_GHOST_BTN}
    >
      {copied ? <Check /> : <Copy />}
      {copied ? t("Copied") : label ?? t("Copy")}
    </button>
  );
}

function Snippet({ code }: { code: string }) {
  return (
    <div className="flex items-start gap-2 rounded-md border border-border bg-bg px-3 py-2">
      <pre className="min-w-0 flex-1 overflow-x-auto font-mono text-small leading-relaxed text-muted">
        {code}
      </pre>
      <CopyButton text={code} />
    </div>
  );
}

// Center-crop to a square and downscale in the browser so the stored data URL stays small.
function toSquareDataUrl(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Could not read that image"));
    };
    img.onload = () => {
      try {
        const size = 128;
        const side = Math.min(img.width, img.height);
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas is unavailable");
        ctx.drawImage(
          img,
          (img.width - side) / 2,
          (img.height - side) / 2,
          side,
          side,
          0,
          0,
          size,
          size
        );
        resolve(canvas.toDataURL("image/png"));
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.src = objectUrl;
  });
}

function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

const subscribeNever = () => () => {};

// Which account each harness may spend. A subscription is used only in its own vendor's harness;
// any other harness takes the member's API from Settings → Model API.
const HARNESS_ACCOUNT: Record<string, string> = {
  codex: "Account: your ChatGPT sign-in in Codex, or your API.",
  claude: "Account: your API in Anthropic's format only (Anthropic's own or a gateway). TaCos does not use a Claude subscription.",
  pi: "Account: your API only.",
  opencode: "Account: OpenCode's own plans and free models, or your API.",
  codebuddy: "Account: your WorkBuddy sign-in, or your API.",
  agy: "Account: your Google sign-in in Antigravity only. It cannot use an API.",
};

export function SettingsView({
  workspace,
  role,
  currentUser,
  members,
  projects,
  labels,
  keys,
  now,
  joinCode,
  membersSeeAllTasks,
  ai,
  mcpServerPath,
  modelKeys,
  serverMode,
  harness,
  isOwner,
  canTransfer,
  isInstanceAdmin,
  plugins,
  nextWorkspaceHref,
  pageTemplates,
  canManagePageTemplates,
  agents,
  teamAgents,
  skills,
  agentUsage,
  automations,
  cycleSettings,
  cycles,
}: {
  workspace: { id: string; name: string; key: string; icon: string | null; createdBy: string | null };
  role: string;
  currentUser: { id: string; username: string; displayName: string; avatar: string | null; email: string | null };
  members: Member[];
  projects: Project[];
  labels: Array<Label & { issueCount: number }>;
  keys: ApiKeyRecord[];
  now: string;
  joinCode: string | null;
  membersSeeAllTasks: boolean;
  ai: AiSettingsView;
  mcpServerPath: string | null;
  modelKeys: ModelKeysView;
  serverMode: boolean;
  harness: HarnessSettingsView;
  isOwner: boolean;
  canTransfer: boolean;
  isInstanceAdmin: boolean;
  plugins: PluginSettingsView;
  nextWorkspaceHref: string;
  pageTemplates: PageTemplate[];
  canManagePageTemplates: boolean;
  agents: AgentView[];
  teamAgents: TeamAgent[];
  skills: SkillChoice[];
  agentUsage: AgentUsageSummary;
  automations: AutomationSettingsView;
  cycleSettings: CycleSettings;
  cycles: CycleSummary[];
}) {
  const router = useRouter();
  const t = useT();
  const locale = useLocale();
  const {confirm,density,setDensity}=useUI();
  const root=useRef<HTMLDivElement>(null);
  const settingsPage=useSettingsPage();
  useEffect(()=>{root.current?.scrollTo({top:0});},[settingsPage]);
  const memberLocks=useRef(new Set<string>());
  const [workspaceName,setWorkspaceName]=useState(workspace.name),[workspaceNameError,setWorkspaceNameError]=useState<string|null>(null);
  const [memberBusy,setMemberBusy]=useState<string[]>([]),[memberErrors,setMemberErrors]=useState<Record<string,string>>({}),[visibilityError,setVisibilityError]=useState<string|null>(null),[visibilityBusy,setVisibilityBusy]=useState(false);
  async function memberChange(id:string,work:()=>Promise<{ok:boolean;error?:string}>){if(memberLocks.current.has(id))return;memberLocks.current.add(id);setMemberBusy([...memberLocks.current]);try{const result=await work();if(!result.ok)throw new Error(result.error);setMemberErrors(old=>{const next={...old};delete next[id];return next;});router.refresh();}catch(error){setMemberErrors(old=>({...old,[id]:error instanceof Error?error.message:"Could not save. Retry."}));}finally{memberLocks.current.delete(id);setMemberBusy([...memberLocks.current]);}}
  const isAdmin = role === "admin";
  const canCreatePermanentKey = isAdmin || isOwner;
  const [code, setCode] = useState(joinCode);
  const [keyFormOpen, setKeyFormOpen] = useState(false);
  const [newKeyName, setNewKeyName] = useState("");
  const [newKey, setNewKey] = useState<{ key: string; name: string; line: string } | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [newKeyScopes, setNewKeyScopes] = useState({ read: true, write: true });
  const [newKeyExpiry, setNewKeyExpiry] = useState("90");
  const [newKeyProjectMode, setNewKeyProjectMode] = useState<"all" | "selected">("all");
  const [newKeyProjectIds, setNewKeyProjectIds] = useState<string[]>([]);
  const [rotatingKeyId, setRotatingKeyId] = useState<string | null>(null);
  const [projName, setProjName] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [projError, setProjError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [avatar, setAvatar] = useState(currentUser.avatar);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState(currentUser.displayName);
  const [nameError, setNameError] = useState<string | null>(null);
  const [email, setEmail] = useState(currentUser.email ?? "");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [icon, setIcon] = useState(workspace.icon);
  const [iconError, setIconError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteWord, setDeleteWord] = useState("");
  const [seeAll, setSeeAll] = useState(membersSeeAllTasks);
  const [aiProxy, setAiProxy] = useState(ai.proxy);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiNotice, setAiNotice] = useState<string | null>(null);
  const [harnessRows, setHarnessRows] = useState(harness.rows);
  const [harnessRules, setHarnessRules] = useState(harness.rules);
  const [harnessGateView, setHarnessGateView] = useState(harness.gate);
  const [harnessBusy, setHarnessBusy] = useState<string | null>(null);
  const harnessUpdateSeq = useRef(0);
  const [harnessError, setHarnessError] = useState<string | null>(null);
  const [harnessNotice, setHarnessNotice] = useState<string | null>(null);

  const origin = useSyncExternalStore(subscribeNever, () => window.location.origin, () => "http://localhost:3000");

  async function toggleHarness(id: string, enabled: boolean) {
    if (!isAdmin) return;
    setHarnessBusy(id);
    setHarnessError(null);
    const before = harnessRules;
    // The switches govern shared agents and automations; the viewer's own Agent is unchanged.
    setHarnessRules(before.map((rule) => (rule.id === id ? { ...rule, enabled } : rule)));
    const result = await safeAction(async()=>setHarnessEnabledAction(workspace.id, id, enabled));
    setHarnessBusy(null);
    if (!result.ok) {
      setHarnessRules(before);
      setHarnessError(result.error);
    }
  }


  async function runHarnessRecipe(id: string, mode: "install" | "upgrade") {
    // On a server the recipe runs on this member's own computer, so it is not admin-only.
    if (!isAdmin && !serverMode) return;
    setHarnessBusy(`${id}:${mode}`);
    setHarnessError(null);
    setHarnessNotice(null);
    const result = await safeAction(async()=>runHarnessInstallAction(workspace.id, id, mode));
    setHarnessBusy(null);
    if (!result.ok) {
      setHarnessError(result.error);
      return;
    }
    setHarnessRows(result.data.rows);
    setHarnessGateView(result.data.gate);
    setHarnessNotice(result.data.message);
    // The new version may already be behind, and these rows carry no update info.
    void readHarnessUpdates(false);
  }

  // Only the update fields are taken: a toggle made while this runs must not be undone,
  // and only the newest check counts, so one begun before an upgrade can't bring back its button.
  async function readHarnessUpdates(force: boolean) {
    const seq = ++harnessUpdateSeq.current;
    const result = await safeAction(async()=>checkHarnessUpdatesAction(workspace.id, force));
    if (seq !== harnessUpdateSeq.current) return null;
    if (result.ok) {
      setHarnessRows((rows) =>
        rows.map((row) => {
          const fresh = result.data.rows.find((entry) => entry.id === row.id);
          return fresh
            ? {
                ...row,
                latestVersion: fresh.latestVersion,
                updateAvailable: fresh.updateAvailable,
                updateCheckFailed: fresh.updateCheckFailed,
              }
            : row;
        })
      );
    }
    return result;
  }

  // Upgrade only shows when an update exists, so the page has to find out by itself.
  useEffect(() => {
    void readHarnessUpdates(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function checkHarnessUpdates() {
    setHarnessBusy("check-updates");
    setHarnessError(null);
    setHarnessNotice(null);
    const result = await readHarnessUpdates(true);
    setHarnessBusy(null);
    if (!result) return;
    if (!result.ok) {
      setHarnessError(result.error);
      return;
    }
    const available = result.data.rows.filter((row) => row.updateAvailable).length;
    const failed = result.data.rows.filter((row) => row.updateCheckFailed).map((row) => row.label);
    // "Up to date" is only true of the harnesses npm actually answered for.
    setHarnessNotice(
      [
        available > 0
          ? t(available === 1 ? "{count} harness update available." : "{count} harness updates available.", { count: String(available) })
          : failed.length === 0
            ? t("All installed harnesses are up to date.")
            : "",
        failed.length > 0 ? t("Could not check for updates: {names}.", { names: failed.join(", ") }) : "",
      ]
        .filter(Boolean)
        .join(" ")
    );
  }

  const [localeError, setLocaleError] = useState<string | null>(null);

  async function chooseLocale(next: Locale) {
    if (next === locale) return;
    setLocaleError(null);
    const result = await safeAction(async()=>saveLocaleAction(next));
    if (!result.ok) {
      setLocaleError(result.error);
      return;
    }
    router.refresh();
  }

  async function rotateCode() {
    const result = await safeAction(async()=>rotateJoinCodeAction(workspace.id));
    if (result.ok) setCode(result.data.code);
  }

  async function createKey() {
    if (!newKeyName.trim() || busy) return;
    if (newKeyProjectMode === "selected" && newKeyProjectIds.length === 0) {
      setKeyError(t("Pick at least one project."));
      return;
    }
    const scopes: ApiKeyScope[] = [];
    if (newKeyScopes.read) scopes.push("read");
    if (newKeyScopes.write) scopes.push("write");
    if (scopes.length === 0) {
      setKeyError(t("Pick at least the read scope."));
      return;
    }
    setBusy(true);
    const result = await safeAction(async()=>createApiKeyAction(workspace.id, {
      name: newKeyName,
      scopes,
      projectIds: newKeyProjectMode === "selected" ? newKeyProjectIds : null,
      expiresInDays: newKeyExpiry === "never" ? null : Number(newKeyExpiry),
    }));
    setBusy(false);
    if (result.ok) {
      setNewKey({ key: result.data.key, name: newKeyName.trim(), line: keyLine(scopes, newKeyProjectMode === "selected" ? newKeyProjectIds : null, newKeyExpiry === "never" ? null : new Date(Date.now() + Number(newKeyExpiry) * 86_400_000).toISOString()) });
      setKeyFormOpen(false);
      setNewKeyName("");
      setNewKeyProjectIds([]);
      setNewKeyProjectMode("all");
      setKeyError(null);
      router.refresh();
    } else {
      setKeyError(result.error);
    }
  }

  async function rotateKey(key: ApiKeyRecord) {
    if (rotatingKeyId) return;
    if (!await confirm(t('Rotate key "{name}"?', { name: key.name }), { body: t("The old key stops working immediately."), action: t("Rotate") })) return;
    setRotatingKeyId(key.id);
    const result = await safeAction(async()=>rotateApiKeyAction(workspace.id, key.id));
    setRotatingKeyId(null);
    if (!result.ok) {
      setKeyError(result.error);
      return;
    }
    setNewKey({ key: result.data.key, name: key.name, line: keyLine(key.scopes, key.projectIds, key.expiresAt) });
    setKeyError(null);
    router.refresh();
  }

  /** "Read and write · Field Study · Expires Mar 3, 2027" (design-final p15/05). */
  function keyLine(scopes: ApiKeyScope[] | null, projectIds: string[] | null, expiresAt: string | null) {
    const scope = scopes === null ? t("Full access (legacy)") : scopes.includes("write") ? t("Read and write") : t("Read only");
    const names = projectIds === null ? t("All projects") : projectIds.map((id) => projects.find((project) => project.id === id)?.name ?? t("Removed project")).join(", ");
    const expiry = expiresAt === null ? t("Never expires") : expiresAt <= now ? t("Expired {date}", { date: formatDate(expiresAt, locale) }) : t("Expires {date}", { date: formatDate(expiresAt, locale) });
    return `${scope} · ${names} · ${expiry}`;
  }

  async function revokeKey(key: ApiKeyRecord) {
    if (!await confirm(t("Revoke key \"{name}\"?", { name: key.name }), { body: t("Agents using it will lose access."), action: t("Revoke") })) return;
    try{const result=await safeAction(async()=>revokeApiKeyAction(workspace.id,key.id));if(!result.ok)setKeyError(result.error);else router.refresh();}catch{setKeyError("Could not save. Retry.");}
  }

  async function saveRuntime() {
    if (!isAdmin || aiBusy) return;
    setAiBusy(true);
    setAiError(null);
    setAiNotice(null);
    const result = await safeAction(async()=>saveAgentRuntimeAction(workspace.id, { proxy: aiProxy }));
    setAiBusy(false);
    if (!result.ok) {
      setAiError(result.error);
      return;
    }
    setAiNotice(t("Saved."));
    router.refresh();
  }

  async function addProject() {
    if (!projName.trim()) return;
    setBusy(true);
    const result = await safeAction(async()=>createProjectAction(workspace.id, { name: projName }));
    setBusy(false);
    if (result.ok) {
      setProjName("");
      setProjError(null);
      router.refresh();
    } else {
      setProjError(result.error);
    }
  }

  async function removeProject(project: Project) {
    if (
      !await confirm(
        t("Move project \"{name}\" and its tasks to the Trash?", { name: project.name }),
        { body: t("You can restore it from there."), action: t("Move to Trash") }
      )
    )
      return;
    const result = await safeAction(async()=>trashProjectAction(workspace.id, project.id));
    if (!result.ok) setProjError(result.error);
    router.refresh();
  }

  async function saveRename(project: Project, name: string) {
    const trimmed = name.trim();
    if (!trimmed || trimmed === project.name) return;
    const result = await safeAction(async()=>updateProjectAction(workspace.id, project.id, { name: trimmed }));
    if (!result.ok) setProjError(result.error);
    else {setRenaming(null);setProjError(null);router.refresh();}
  }

  async function deleteWorkspaceNow() {
    if (deleteWord.trim() !== "confirmed") return;
    setBusy(true);
    setDeleteError(null);
    const result = await safeAction(async()=>deleteWorkspaceAction(workspace.id, deleteWord));
    setBusy(false);
    if (!result.ok) {
      setDeleteError(result.error);
      return;
    }
    // The page itself disappears with the workspace, so leave the way the switcher does.
    window.location.href = nextWorkspaceHref;
  }

  function closeDeleteDialog() {
    if (busy) return;
    setDeleteOpen(false);
    setDeleteWord("");
    setDeleteError(null);
  }

  async function uploadAvatar(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setAvatarError(null);
    try {
      const result = await safeAction(async()=>saveAvatarAction(await toSquareDataUrl(file)));
      if (result.ok) {
        setAvatar(result.data.avatar);
        router.refresh();
      } else {
        setAvatarError(result.error);
      }
    } catch (err) {
      setAvatarError(err instanceof Error ? t(err.message) : t("Upload failed"));
    } finally {
      setBusy(false);
    }
  }

  async function saveDisplayName() {
    const name = displayName.trim();
    if (name === currentUser.displayName) {
      setDisplayName(name);
      setNameError(null);
      return;
    }
    setBusy(true);
    setNameError(null);
    const result = await saveDisplayNameAction(name);
    setBusy(false);
    if (result.ok) {
      setDisplayName(name);
      router.refresh();
    } else {
      setNameError(result.error);
    }
  }

  async function saveEmail() {
    const value = email.trim().toLowerCase();
    if (value === (currentUser.email ?? "")) {
      setEmail(value);
      setEmailError(null);
      return;
    }
    setBusy(true);
    setEmailError(null);
    const result = await saveEmailAction(value);
    setBusy(false);
    if (result.ok) {
      setEmail(value);
      router.refresh();
    } else {
      setEmailError(result.error);
    }
  }

  async function clearAvatar() {
    setBusy(true);
    setAvatarError(null);
    const result = await safeAction(async()=>saveAvatarAction(null));
    setBusy(false);
    if (result.ok) {
      setAvatar(result.data.avatar);
      router.refresh();
    } else {
      setAvatarError(result.error);
    }
  }

  async function chooseAvatar(value: string) {
    setBusy(true);
    setAvatarError(null);
    const result = await safeAction(async()=>saveAvatarAction(value));
    setBusy(false);
    if (result.ok) {
      setAvatar(result.data.avatar);
      router.refresh();
    } else {
      setAvatarError(result.error);
    }
  }

  async function saveWorkspaceName() {
    const name = workspaceName.trim();
    if (!name || name === workspace.name) {
      setWorkspaceName(workspace.name);
      setWorkspaceNameError(name ? null : "Workspace name can't be empty");
      return;
    }
    setWorkspaceNameError(null);
    const result = await safeAction(async()=>renameWorkspaceAction(workspace.id, name));
    if (result.ok) {
      setWorkspaceName(result.data);
      router.refresh();
    } else {
      setWorkspaceNameError(result.error);
    }
  }

  async function uploadIcon(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setIconError(null);
    try {
      const result = await safeAction(async()=>saveWorkspaceIconAction(workspace.id, await toSquareDataUrl(file)));
      if (result.ok) {
        setIcon(result.data);
        router.refresh();
      } else {
        setIconError(result.error);
      }
    } catch (err) {
      setIconError(err instanceof Error ? t(err.message) : t("Upload failed"));
    } finally {
      setBusy(false);
    }
  }

  async function clearIcon() {
    setBusy(true);
    setIconError(null);
    const result = await safeAction(async()=>saveWorkspaceIconAction(workspace.id, null));
    setBusy(false);
    if (result.ok) {
      setIcon(null);
      router.refresh();
    } else {
      setIconError(result.error);
    }
  }

  async function toggleSeeAll(next:boolean){if(visibilityBusy)return;setVisibilityBusy(true);setSeeAll(next);try{const result=await safeAction(async()=>setMembersSeeAllTasksAction(workspace.id,next));if(!result.ok)throw new Error(result.error);setVisibilityError(null);router.refresh();}catch(error){setSeeAll(!next);setVisibilityError(error instanceof Error?error.message:"Could not save. Retry.");}finally{setVisibilityBusy(false);}}

  const curlExample = `curl -H "Authorization: Bearer tac_YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"title":"Fix login redirect","project":"${projects[0]?.key ?? "CORE"}","priority":"high","labels":["Bug"]}' \\
  ${origin}/api/v1/issues`;

  const mcpCommand = mcpServerPath
    ? `npx --prefix ${shellQuote(mcpServerPath.replace(/\/mcp\/server\.ts$/, ""))} tsx ${shellQuote(mcpServerPath)}`
    : null;

  return (
    <div ref={root} className={SETTINGS_SCROLL}>
      <div className={`max-w-[864px] ${SETTINGS_PAGE}`}>
        <SettingsPanel id="profile" title={t("Your profile")} description={t("Applies to this account on every device.")}>
        <div>
          <SettingsField label={t("Avatar")} align="start">
            <div role="radiogroup" aria-label={t("Avatar library")} className="flex flex-wrap gap-2">
              {avatar && !builtinAvatarId(avatar) && (
                <span className="rounded-full shadow-[0_0_0_2px_var(--color-bg),0_0_0_3.5px_var(--color-text)]" title={t("Your picture")}>
                  <AssigneeAvatar displayName={currentUser.displayName} avatar={avatar} size={36} />
                </span>
              )}
              {BUILTIN_AVATARS.map((id) => {
                const active = builtinAvatarId(avatar) === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    disabled={busy}
                    title={t(BUILTIN_AVATAR_LABELS[id])}
                    aria-label={t(BUILTIN_AVATAR_LABELS[id])}
                    aria-checked={active}
                    onClick={() => void chooseAvatar(`builtin:${id}`)}
                    className={`rounded-full transition ${active ? "shadow-[0_0_0_2px_var(--color-bg),0_0_0_3.5px_var(--color-text)]" : "hover:opacity-80"} ${busy ? "opacity-50" : ""}`}
                  >
                    <AssigneeAvatar displayName={t(BUILTIN_AVATAR_LABELS[id])} avatar={`builtin:${id}`} size={36} />
                  </button>
                );
              })}
              <label
                title={t("Upload image")}
                aria-label={t("Upload image")}
                className={`grid size-9 cursor-pointer place-items-center rounded-full border border-dashed border-border-strong text-faint transition-colors hover:text-text ${busy ? "pointer-events-none opacity-50" : ""}`}
              >
                <Upload size={14} />
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    void uploadAvatar(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </label>
            </div>
            {avatar && !builtinAvatarId(avatar) && (
              <button type="button" onClick={() => void clearAvatar()} className="mt-1.5 text-small text-faint transition-colors hover:text-danger">
                {t("Remove image")}
              </button>
            )}
            {avatarError && <div className="mt-1.5 text-small text-danger">{t(avatarError)}</div>}
          </SettingsField>
          <SettingsField label={t("Display name")} htmlFor="settings-display-name">
            <input
              id="settings-display-name"
              value={displayName}
              maxLength={40}
              onChange={(e) => setDisplayName(e.target.value)}
              onBlur={() => void saveDisplayName()}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              className={SETTINGS_INPUT}
            />
            {nameError && <div className="mt-1.5 text-small text-danger">{t(nameError)}</div>}
          </SettingsField>
          <SettingsField label={t("Email")} htmlFor="settings-email">
            <input
              id="settings-email"
              type="email"
              value={email}
              maxLength={254}
              placeholder="you@example.com"
              onChange={(e) => setEmail(e.target.value)}
              onBlur={() => void saveEmail()}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              className={`${SETTINGS_INPUT} text-muted focus:text-text`}
            />
            {emailError && <div className="mt-1.5 text-small text-danger">{t(emailError)}</div>}
          </SettingsField>
        </div>
        <SettingsGroup title={t("Profile and display")}>
          <SettingsRow title={t("Interface language")} description={t("Dates and numbers follow this too.")}>
            <select
              value={locale}
              aria-label={t("Interface language")}
              onChange={(e) => void chooseLocale(e.target.value as Locale)}
              className={`${SETTINGS_SELECT} h-[30px] w-auto rounded-lg text-small`}
            >
              {LOCALES.map((code) => <option key={code} value={code}>{LOCALE_LABELS[code]}</option>)}
            </select>
          </SettingsRow>
          <SettingsRow title={t("Display density")} description={t("Compact fits about 30% more rows.")}>
            <Segmented
              label={t("Display density")}
              value={density}
              onChange={setDensity}
              options={[{ value: "comfortable", label: t("Comfortable") }, { value: "compact", label: t("Compact") }]}
            />
          </SettingsRow>
        </SettingsGroup>
        {localeError && <div className="text-small text-danger">{t(localeError)}</div>}
        </SettingsPanel>

        <SettingsPanel id="general" title={t("General")} description={t("Basics and icon for this workspace.")}>
        <div>
          <SettingsField label={t("Workspace icon")}>
            <span className="flex items-center gap-3">
              <span className="grid size-10 place-items-center rounded-[10px] bg-bg shadow-[0_0_0_1px_var(--color-border)]">
                <WorkspaceMark icon={icon} className="h-[30px] w-[30px]" />
              </span>
              {isAdmin && (
                <label className={`inline-flex h-[30px] cursor-pointer items-center rounded-lg px-2.5 text-small text-muted transition-colors hover:bg-elevated hover:text-text ${busy ? "pointer-events-none opacity-50" : ""}`}>
                  {t("Change image")}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      void uploadIcon(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </label>
              )}
              {isAdmin && icon && (
                <button type="button" onClick={() => void clearIcon()} className="text-small text-faint transition-colors hover:text-danger">
                  {t("Remove")}
                </button>
              )}
            </span>
            {iconError && <div className="mt-1.5 text-small text-danger">{t(iconError)}</div>}
          </SettingsField>
          <SettingsField label={t("Name")} htmlFor="settings-workspace-name">
            <input
              id="settings-workspace-name"
              value={workspaceName}
              maxLength={80}
              disabled={!isAdmin}
              onChange={(e) => setWorkspaceName(e.target.value)}
              onBlur={() => void saveWorkspaceName()}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") setWorkspaceName(workspace.name);
              }}
              className={SETTINGS_INPUT}
              data-testid="settings-workspace-name"
            />
            {workspaceNameError && <div className="mt-1.5 text-small text-danger">{t(workspaceNameError)}</div>}
          </SettingsField>
          <SettingsField label={t("Task visibility")} htmlFor="settings-visibility">
            <select
              id="settings-visibility"
              value={seeAll ? "all" : "projects"}
              disabled={!isAdmin || visibilityBusy}
              onChange={(e) => void toggleSeeAll(e.target.value === "all")}
              title={t("Agents using API keys or MCP always see everything.")}
              className={`${SETTINGS_SELECT} w-auto rounded-lg text-small`}
              data-testid="settings-visibility"
            >
              <option value="all">{t("Everyone sees all tasks")}</option>
              <option value="projects">{t("Members only see their projects")}</option>
            </select>
            {visibilityError && <p role="alert" className="mt-1.5 text-small text-danger">{t(visibilityError)}</p>}
          </SettingsField>
        </div>
        {isOwner && (
          <section id="settings-danger" className="scroll-mt-6 pt-2">
            <h2 className="mb-2.5 text-body font-semibold">{t("Danger zone")}</h2>
            <div className="flex items-center gap-4 rounded-xl border border-border px-4 py-3.5">
              <div className="min-w-0 flex-1">
                <div className="text-body font-medium">{t("Delete this workspace")}</div>
                <div className="text-small text-faint">{t("Tasks, documents and agent history go to Trash for 30 days, then are removed.")}</div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDeleteError(null);
                  setDeleteWord("");
                  setDeleteOpen(true);
                }}
                disabled={busy}
                className={SETTINGS_GHOST_BTN}
                data-testid="settings-delete-workspace"
              >
                {t("Delete workspace")}
              </button>
            </div>
          </section>
        )}
        </SettingsPanel>

        <SettingsPanel id="members" title={t("Members")}>
        <section className="space-y-3">
          <h2 className="text-body font-semibold">
            {t("Members ({count})", { count: members.length })}
          </h2>
          <div className="divide-y divide-border rounded-lg border border-border">
            {members.map((member) => (
              <div key={member.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                <AssigneeAvatar displayName={member.displayName} avatar={member.avatar} size={24} />
                <div className="min-w-0">
                  <div className="text-body">
                    {member.displayName}
                    {member.id === currentUser.id && (
                      <span className="ml-1 text-caption text-faint">{t("(you)")}</span>
                    )}
                  </div>
                  <div className="text-caption text-faint">@{member.username}</div>
                </div>
                {isOwner && isAdmin && member.id !== currentUser.id ? (
                    <select
                      value={member.role}
                      disabled={memberBusy.includes(member.id)}
                      onChange={(e) => {const role=e.target.value as "admin"|"member";void memberChange(member.id,()=>setMemberRoleAction(workspace.id,member.id,role));}}
                      className="h-[26px] rounded-[7px] px-2 ml-auto border border-border bg-elevated text-small text-muted"
                    >
                      <option value="admin">{t("Co-admin")}</option>
                      <option value="member">{t("Member")}</option>
                    </select>
                ) : (
                  <span className="inline-flex h-[18px] items-center rounded-[5px] px-1.5 whitespace-nowrap ml-auto bg-elevated text-caption text-muted">
                    {t(ROLE_LABEL[workspaceRole(member.id, member.role, workspace.createdBy)])}
                  </span>
                )}
                {isAdmin && member.id !== currentUser.id && member.id !== workspace.createdBy && (isOwner || member.role !== "admin") && (
                    <button
                      type="button"
                      disabled={memberBusy.includes(member.id)}
                      onClick={async () => {
                        if (await confirm(t("Remove {name} from this workspace?", { name: member.displayName }), { action: t("Remove") })) {
                          void memberChange(member.id,()=>removeMemberAction(workspace.id,member.id));
                        }
                      }}
                      className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border transition-colors hover:text-danger disabled:opacity-50 bg-bg text-text hover:bg-active"
                      aria-label={t("Remove {name}", { name: member.displayName })}
                    >
                      {t("Remove")}
                    </button>
                )}
                {memberErrors[member.id]&&<p role="alert" className="w-full text-small text-danger">{t(memberErrors[member.id])}</p>}
              </div>
            ))}
          </div>
        </section>
        <section className="space-y-2.5">
          <h2 className="text-body font-semibold">{t("Invite teammates")}</h2>
            <p className="text-small leading-relaxed text-faint">
              {interpolate(t("Share this join code — anyone can register at {url} and join with it."), {
                url: <code className="font-mono text-caption">{origin}/register</code>,
              })}
            </p>
            <div className="flex items-center gap-2">
              <input
                readOnly
                value={code ?? t("No active code")}
                aria-label={t("Invite teammates")}
                className="h-[34px] rounded-lg px-2.5 min-w-0 flex-1 border border-border-strong bg-bg text-body text-text focus:outline-none"
              />
              {code && <CopyButton text={code} />}
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => void rotateCode()}
                  className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border transition-colors bg-bg text-text hover:bg-active"
                >
                  <RefreshCw size={12} /> {t("Rotate")}
                </button>
              )}
            </div>
        </section>
        </SettingsPanel>


        <SettingsPanel id="advanced" title={t("Advanced")} description={t("Projects, cycles, automations, and moving this workspace in or out.")}>
        <section id="settings-projects" className="scroll-mt-6 space-y-3">
          <h2 className="text-body font-semibold">{t("Projects")}</h2>
          <div className="flex items-center gap-2">
            <input
              value={projName}
              onChange={(e) => setProjName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void addProject();
              }}
              placeholder={t("Project name (e.g. Mobile App)")}
              aria-label={t("Project name (e.g. Mobile App)")}
              className="h-[34px] rounded-lg px-2.5 w-full border border-border-strong bg-bg text-body text-text placeholder:text-faint focus:border-border-strong focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void addProject()}
              disabled={busy || !projName.trim()}
              className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small shrink-0 bg-accent font-medium text-white hover:bg-accent-hover disabled:opacity-40"
            >
              {t("Add")}
            </button>
          </div>
          <div className="divide-y divide-border rounded-lg border border-border">
            {projects.map((project) => {
              const editing = renaming && renaming.id === project.id ? renaming : null;
              return (
                <div key={project.id} className="flex items-center gap-3 px-4 py-2.5">
                  <ProjectIcon color={project.color} icon={project.icon} size={15} />
                  {editing ? (
                    <>
                      <input
                        autoFocus
                        value={editing.name}
                        onChange={(e) => setRenaming({ id: project.id, name: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void saveRename(project, editing.name);
                          if (e.key === "Escape") setRenaming(null);
                        }}
                        aria-label={t("Rename {name}", { name: project.name })}
                        className="h-[34px] rounded-lg px-2.5 min-w-0 flex-1 border border-border-strong bg-bg text-body text-text focus:border-border-strong focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void saveRename(project, editing.name)}
                        className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small shrink-0 bg-accent font-medium text-white hover:bg-accent-hover"
                      >
                        {t("Save")}
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="min-w-0 flex-1 truncate text-body">{project.name}</span>
                      <button
                        type="button"
                        onClick={() => setRenaming({ id: project.id, name: project.name })}
                        className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small shrink-0 border border-border transition-colors bg-bg text-text hover:bg-active"
                      >
                        {t("Rename")}
                      </button>
                      {/* The project creator, or the workspace owner, may delete it. */}
                      {(project.createdBy === currentUser.id || isOwner) && (
                        <button
                          type="button"
                          onClick={() => void removeProject(project)}
                          className="shrink-0 rounded-md px-2 py-1 text-small text-muted transition-colors hover:bg-elevated hover:text-danger"
                          aria-label={t("Move {name} to trash", { name: project.name })}
                        >
                          {t("Move to Trash")}
                        </button>
                      )}
                    </>
                  )}
                </div>
              );
            })}
            {projects.length === 0 && (
              <div className="p-4 text-body text-faint">{t("No projects yet.")}</div>
            )}
          </div>
          {projError && <div className="text-small text-danger">{t(projError)}</div>}
        </section>
        <section id="settings-cycles" className="scroll-mt-6 space-y-3">
          <h2 className="text-body font-semibold">{t("Cycle settings")}</h2>
          <CycleSettingsSection
            workspaceId={workspace.id}
            settings={cycleSettings}
            cycles={cycles}
            isAdmin={isAdmin}
          />
        </section>
        <section id="settings-automations" className="scroll-mt-6 space-y-3" data-testid="automation-settings">
          <h2 className="text-body font-semibold">{t("Automations")}</h2>
          <AutomationSettingsSection
            workspaceId={workspace.id}
            currentUserId={currentUser.id}
            canManage={automations.canManage}
            rules={automations.rules}
            runs={automations.runs}
            audit={automations.audit}
            members={members}
            projects={projects}
            labels={labels}
            agents={agents}
          />
        </section>
        {(canTransfer || isInstanceAdmin) && (
          <SettingsGroup title={t("Move data")}>
            {canTransfer && (
              <SettingsRow title={t("Export")} description={t("Download this workspace as one file.")}>
                <Link href={`/${workspace.id}/settings/export`} className={SETTINGS_GHOST_BTN} data-testid="settings-export-link">{t("Export")}</Link>
              </SettingsRow>
            )}
            {canTransfer && (
              <SettingsRow title={t("Import")} description={t("Bring in a workspace exported from TaCos.")}>
                <Link href={`/${workspace.id}/settings/import`} className={SETTINGS_GHOST_BTN} data-testid="settings-import-link">{t("Import")}</Link>
              </SettingsRow>
            )}
            {isInstanceAdmin && (
              <SettingsRow title={t("System")} description={t("Server-wide settings for site admins.")}>
                <Link href={`/${workspace.id}/settings/system`} className={SETTINGS_GHOST_BTN}>{t("Open")}</Link>
              </SettingsRow>
            )}
          </SettingsGroup>
        )}
        </SettingsPanel>

        <SettingsPanel id="page-templates" title={t("Page templates")}>
        <section id="page-templates" className="scroll-mt-6 space-y-3">
          <PageTemplatesManager
            workspaceId={workspace.id}
            initialTemplates={pageTemplates}
            canManage={canManagePageTemplates}
          />
        </section>
        </SettingsPanel>


        <SettingsPanel id="labels" title={t("Labels")}>
        <section id="labels" className="scroll-mt-6 space-y-3">
          <p className="text-small leading-relaxed text-faint">
            {t("Create and delete labels for tasks in this workspace.")}
          </p>
          <LabelsManager workspaceId={workspace.id} initialLabels={labels} embedded />
        </section>
        </SettingsPanel>

        <SettingsPanel id="agent" title={t("Harness and model API")} description={t("Local harnesses run on this computer through the desktop runner. The model API is used for inline edits and task drafts.")}>
        <div className="space-y-7" data-testid="harness-settings">
        <SettingsGroup
          id="settings-harness"
          title={t("This computer")}
          action={harnessRows.some((row) => row.installed) && (
            <button type="button" disabled={Boolean(harnessBusy)} onClick={() => void checkHarnessUpdates()} className="inline-flex h-[26px] items-center gap-1.5 rounded-lg px-2 text-small text-muted transition-colors hover:bg-elevated hover:text-text disabled:opacity-40">
              <RefreshCw size={13} aria-hidden />{harnessBusy === "check-updates" ? t("Checking…") : t("Check for updates")}
            </button>
          )}
        >
          {harnessRows.map((row) => (
            <div key={row.id} className="grid grid-cols-[28px_1fr_auto] items-center gap-3 border-b border-border py-3" data-testid="harness-row">
              <span className="grid size-7 place-items-center rounded-lg border border-border bg-surface text-muted"><Terminal size={15} aria-hidden /></span>
              <div className="min-w-0">
                <div className="text-body font-medium text-text">{row.label}</div>
                <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-small text-faint" title={[row.binary, row.error ? t(row.error) : null].filter(Boolean).join("\n") || undefined}>
                  {row.installed && <span>{t("Version {version}", { version: row.version?.match(/\d+\.\d+[\w.+-]*/)?.[0] ?? row.version ?? "—" })}</span>}
                  {row.updateAvailable ? <span>· {t("Update available")}{row.latestVersion ? ` ${row.latestVersion}` : ""}</span> : null}
                  {row.updateCheckFailed ? <span>· {t("Could not check for updates")}</span> : null}
                  {row.hint ? <span className="min-w-0 truncate">· {t(row.hint)}</span> : null}
                  <HarnessSubscription workspaceId={workspace.id} harnessId={row.id} compact />
                </div>
                {HARNESS_ACCOUNT[row.id] && <p className="mt-1 text-small text-faint" data-testid="harness-account-note">{t(HARNESS_ACCOUNT[row.id])}</p>}
              </div>
              <span className="flex items-center gap-2.5">
                {(isAdmin || serverMode) && !row.installed && (
                  <button type="button" disabled={Boolean(harnessBusy)} onClick={() => void runHarnessRecipe(row.id, "install")} className={SETTINGS_GHOST_BTN}>
                    {harnessBusy === `${row.id}:install` ? t("Installing…") : t("Install")}
                  </button>
                )}
                {(isAdmin || serverMode) && row.installed && row.updateAvailable && (
                  <button type="button" disabled={Boolean(harnessBusy)} onClick={() => void runHarnessRecipe(row.id, "upgrade")} className={SETTINGS_GHOST_BTN}>
                    {harnessBusy === `${row.id}:upgrade` ? t("Upgrading…") : t("Upgrade")}
                  </button>
                )}
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-small text-muted">
                  <i className={`inline-block size-[7px] rounded-full ${row.ready ? "bg-[#4cb782]" : "bg-[#8a8f98]"}`} aria-hidden />
                  {row.ready ? t("Ready") : row.installed ? t("Not set up") : t("Not installed")}
                </span>
              </span>
            </div>
          ))}
        </SettingsGroup>
        <SettingsGroup id="settings-harness-rules" title={t("Workspace rules")}>
          {harnessRules.map((row) => (
            <div key={row.id} className="grid grid-cols-[1fr_auto] items-center gap-3 border-b border-border py-3" data-testid="harness-rule-row">
              <div className="min-w-0">
                <div className="text-body text-text">{row.label}</div>
                <div className="text-small text-faint">{row.enabled ? t("Shared agents and automations may use it") : t("Off for shared agents and automations")}</div>
                {/* Antigravity's terms (section 6) forbid sharing one person's plan across users. */}
                {row.id === "agy" && (
                  <p className="mt-1 text-small text-faint" data-testid="agy-terms-note">
                    {t("Antigravity's terms do not allow one person's plan to serve other people. A shared agent or automation on agy spends its manager's plan for everyone's tasks and can get that person's Antigravity access suspended.")}
                  </p>
                )}
              </div>
              <Switch
                checked={row.enabled}
                disabled={!isAdmin || Boolean(harnessBusy)}
                onChange={(enabled) => void toggleHarness(row.id, enabled)}
                label={t("Turn on {name}", { name: row.label })}
              />
            </div>
          ))}
        </SettingsGroup>
        </div>
        {!harnessGateView.agentAllowed && (
          <div className="rounded-md border border-border bg-elevated px-3 py-2 text-small text-muted" data-testid="harness-agent-disabled">
            {t("The Agent tab is disabled. Install or set up at least one harness on this computer to use Agent.")}
          </div>
        )}
        {harnessError && <div className="text-small text-danger">{t(harnessError)}</div>}
        {harnessNotice && <div className="text-small text-muted">{t(harnessNotice)}</div>}
        <p className="text-small text-faint">{t("These switches decide which harnesses shared agents and automations in this workspace may use. Your own Agent can use every harness that is ready on your computer. Only a workspace admin can change them.")}</p>
        <ModelKeysSection workspaceId={workspace.id} view={modelKeys} serverMode={serverMode} />
        </SettingsPanel>

        <SettingsPanel id="shared-agents" title={t("Shared agents")} bare>
        <AgentSettingsSection
          workspaceId={workspace.id}
          viewerId={currentUser.id}
          agents={agents}
          team={teamAgents}
          members={members}
          skills={skills}
          projects={projects}
          isAdmin={isAdmin}
          serverMode={serverMode}
        />
        </SettingsPanel>

        <SettingsPanel id="plugins" title={t("Plugins")} description={t("Extra features on top of tasks and agents. Only official TaCos plugins for now.")}>
          <PluginsSettings workspaceId={workspace.id} view={plugins} />
        </SettingsPanel>

        <SettingsPanel id="usage" title={t("Agent usage")}>
        <AgentUsageSection usage={agentUsage} />
        </SettingsPanel>

        <SettingsPanel id="access" title={t("Agent access: REST and MCP")} description={t("Let scripts and other tools read and write tasks in this workspace.")}
          actions={<button type="button" onClick={() => { setKeyError(null); setKeyFormOpen(true); }} className={SETTINGS_PRIMARY_BTN} data-testid="key-new"><Plus />{t("New key")}</button>}>
            <section className="space-y-3">
              {keyError && !keyFormOpen && <div className="text-small text-danger">{t(keyError)}</div>}
              <table className="w-full border-collapse text-body" data-testid="key-table">
                <thead>
                  <tr className="text-left text-small text-faint">
                    {[t("Name"), t("Scope"), t("Last used"), t("Expiry"), ""].map((head, index) => (
                      <th key={index} className={`h-9 whitespace-nowrap border-b border-border font-normal ${index ? "px-3" : "pr-3"}`}>{head}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {keys.length === 0 && (
                    <tr><td colSpan={5} className="h-11 text-faint">{t("No keys yet.")}</td></tr>
                  )}
                  {keys.map((key) => {
                    const expired = key.expiresAt !== null && key.expiresAt <= now;
                    const scopeLabel = key.scopes === null ? t("Full access (legacy)") : key.scopes.includes("write") ? t("Read and write") : t("Read only");
                    const where = key.projectIds === null ? t("All projects") : key.projectIds.map((id) => projects.find((project) => project.id === id)?.name ?? t("Removed project")).join(", ");
                    return (
                      <tr key={key.id} className="[&:last-child>td]:border-b-0" data-testid="key-row"
                        title={`${key.keyPrefix && key.last4 ? `${key.keyPrefix}…${key.last4}` : "tac_…"} · ${t("created {date}", { date: formatDate(key.createdAt, locale) })}${key.lastUsedIp ? ` · ${t("Last used from {ip}", { ip: key.lastUsedIp })}` : ""}`}>
                        <td className="h-11 whitespace-nowrap border-b border-border pr-3">{key.name}</td>
                        <td className="h-11 whitespace-nowrap border-b border-border px-3 text-muted">{scopeLabel} · {where}</td>
                        <td className="h-11 whitespace-nowrap border-b border-border px-3 text-muted" suppressHydrationWarning>{key.lastUsedAt ? timeAgo(key.lastUsedAt, locale) : t("Never used")}</td>
                        <td className="h-11 whitespace-nowrap border-b border-border px-3 text-muted" suppressHydrationWarning>
                          {key.revokedAt ? t("Revoked") : key.expiresAt === null ? t("Never expires") : expired ? t("Expired {date}", { date: formatDate(key.expiresAt, locale) }) : t("Expires {date}", { date: formatDate(key.expiresAt, locale) })}
                        </td>
                        <td className="h-11 border-b border-border pl-3 text-right">
                          {!key.revokedAt && (
                            <Menu align="right" width={180} ariaLabel={t("More for {name}", { name: key.name })} triggerClassName={`${ICON_BTN} -mr-1.5`} trigger={<Ellipsis size={16} />}>
                              {(close) => (
                                <>
                                  <MenuItem disabled={rotatingKeyId !== null} onSelect={() => { close(); void rotateKey(key); }}>{rotatingKeyId === key.id ? t("Rotating…") : t("Rotate")}</MenuItem>
                                  <MenuItem danger onSelect={() => { close(); void revokeKey(key); }}>{t("Revoke")}</MenuItem>
                                </>
                              )}
                            </Menu>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <details className="text-small text-muted">
                <summary className="cursor-pointer select-none text-faint hover:text-text">{t("Setup details")}</summary>
                <div className="mt-2 space-y-3">
              <p className="text-body leading-relaxed text-muted">
                {interpolate(
                  t(
                    "AI agents and scripts read and write issues at {path} with a Bearer token scoped to this workspace ({key}). Agent activity is attributed in every issue timeline."
                  ),
                  {
                    path: (
                      <code className="rounded bg-elevated px-1 font-mono text-small text-text">
                        /api/v1/*
                      </code>
                    ),
                    key: workspace.key,
                  }
                )}
              </p>
              <Snippet code={curlExample} />
                </div>
              </details>
            </section>

            <section className="space-y-3">
              <h2 className="text-body font-semibold">{t("MCP server")}</h2>
              <div className="flex items-center gap-3 rounded-xl border border-border px-4 py-3.5">
                <span className="min-w-0 flex-1 text-body text-muted">{t("Connect TaCos to tools that support MCP")}</span>
                <CopyButton
                  label={t("Copy config")}
                  text={JSON.stringify(
                    { mcpServers: { tacos: { type: "http", url: `${origin}/api/mcp`, headers: { Authorization: "Bearer tac_YOUR_KEY" } } } },
                    null,
                    2
                  )}
                />
              </div>
              <details className="text-small text-muted">
                <summary className="cursor-pointer select-none text-faint hover:text-text">{t("Setup details")}</summary>
                <div className="mt-2 space-y-3">
              <p className="text-body leading-relaxed text-muted">
                {interpolate(
                  t(
                    "Use the local MCP server beside the database, or the remote endpoint at {path} from any machine that can reach this workspace. Both expose {tools} and use the same API keys; a read-only key only gets the read tools."
                  ),
                  {
                    path: (
                      <code className="rounded bg-elevated px-1 font-mono text-small text-text">
                        /api/mcp
                      </code>
                    ),
                    tools: (
                      <code className="font-mono text-small text-text">
                        list/get/create/update/delete issue, add_comment, list/create label, list projects and members
                      </code>
                    ),
                  }
                )}
              </p>
              {mcpCommand ? (
                <>
                  <div className="text-small font-medium text-muted">{t("Local server (stdio)")}</div>
                  <Snippet code={`claude mcp add tacos -- ${mcpCommand}`} />
                  <p className="text-small text-faint">
                    {interpolate(
                      t("For Claude Desktop, add an equivalent {entry} entry with {command} in {file}. See README for details."),
                      {
                        entry: <code className="font-mono">mcpServers.tacos</code>,
                        command: <code className="font-mono">{mcpCommand}</code>,
                        file: <code className="font-mono">claude_desktop_config.json</code>,
                      }
                    )}
                  </p>
                  <p className="text-small text-faint">
                    {interpolate(
                      t("Set {readOnly} to hide write tools, or {tools} to register only the named tools. Both work on the stdio server."),
                      {
                        readOnly: <code className="font-mono">TACOS_MCP_READ_ONLY=1</code>,
                        tools: <code className="font-mono">TACOS_MCP_TOOLS=list_issues,get_issue</code>,
                      }
                    )}
                  </p>
                </>
              ) : (
                <p className="text-small text-faint">{t("This install does not include the local MCP server. See README to run it from the source code; the remote endpoint at /api/mcp still works.")}</p>
              )}
              <div className="text-small font-medium text-muted">{t("Remote server (Streamable HTTP)")}</div>
              <Snippet code={`claude mcp add --transport http tacos ${origin}/api/mcp --header "Authorization: Bearer tac_YOUR_KEY"`} />
              <p className="text-small text-faint">
                {t("The remote endpoint is stateless: every request carries the Bearer key, and the key's scopes and project allowlist apply to every tool call.")}
              </p>
                </div>
              </details>
            </section>

              {isAdmin && (
                <section className="space-y-3" id="settings-proxy">
                  <h2 className="text-body font-semibold">{t("Proxy (optional)")}</h2>
                  <div className="flex items-center gap-2">
                    <input
                      value={aiProxy}
                      onChange={(e) => setAiProxy(e.target.value)}
                      placeholder="http://127.0.0.1:7890"
                      spellCheck={false}
                      aria-label={t("Proxy (optional)")}
                      className="h-[34px] rounded-lg px-2.5 min-w-0 flex-1 border border-border-strong bg-bg text-text placeholder:text-faint text-body"
                    />
                    <button
                      type="button"
                      onClick={() => void saveRuntime()}
                      disabled={aiBusy}
                      className={ROW_BUTTON}
                    >
                      {aiBusy ? t("Saving…") : t("Save")}
                    </button>
                  </div>
                  <p className="text-small text-faint">
                    {t("Set a local proxy when this machine needs one to reach model providers. All harnesses use it.")}
                  </p>
                  {aiError && <div className="text-small text-danger">{t(aiError)}</div>}
                  {aiNotice && <div className="text-small text-muted">{aiNotice}</div>}
                </section>
              )}

            {(keyFormOpen || newKey) && (
              <Modal open onClose={() => { setKeyFormOpen(false); setNewKey(null); }} title={newKey ? t("New key · {name}", { name: newKey.name }) : t("New key")} className="!top-[170px] max-w-[520px]" bare>
                <div data-testid="key-dialog">
                  <div className="flex h-12 items-center gap-1.5 pl-5 pr-2.5 text-small text-muted">
                    <span>{newKey ? t("New key · {name}", { name: newKey.name }) : t("New key")}</span>
                    <button type="button" aria-label={t("Close")} onClick={() => { setKeyFormOpen(false); setNewKey(null); }} className={`${ICON_BTN} ml-auto`}><X size={16} /></button>
                  </div>
                  {newKey ? (
                    <div className="flex flex-col gap-3 px-5 pb-4">
                      <div className="flex items-start gap-2 text-small text-muted"><TriangleAlert size={14} className="mt-0.5 shrink-0 text-[#f2994a]" aria-hidden />{t("Copy this key now — it is shown only once.")}</div>
                      <div className="flex items-center gap-2 rounded-[9px] border border-border bg-surface px-3 py-2.5 font-mono text-small" data-testid="key-value">
                        <span className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap">{newKey.key}</span>
                        <CopyButton text={newKey.key} />
                      </div>
                      <div className="text-small text-faint">{newKey.line}</div>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-3.5 px-5 pb-4">
                      <label>
                        <span className="mb-1.5 block text-small text-faint">{t("Key name")}</span>
                        <input autoFocus value={newKeyName} onChange={(e) => setNewKeyName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void createKey(); }}
                          placeholder={t("Key name (e.g. claude-code, triage-bot)")} className={SETTINGS_INPUT} data-testid="key-name" />
                      </label>
                <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
                  <fieldset className="space-y-1">
                    <legend className="text-small text-muted">{t("Scope")}</legend>
                    <label className="flex items-center gap-1.5 text-small text-text">
                      <input
                        type="checkbox"
                        checked={newKeyScopes.read}
                        onChange={(e) =>
                          setNewKeyScopes((old) =>
                            e.target.checked ? { ...old, read: true } : { read: false, write: false }
                          )
                        }
                      />
                      {t("Read")}
                    </label>
                    <label className="flex items-center gap-1.5 text-small text-text">
                      <input
                        type="checkbox"
                        checked={newKeyScopes.write}
                        onChange={(e) =>
                          setNewKeyScopes((old) =>
                            e.target.checked ? { read: true, write: true } : { ...old, write: false }
                          )
                        }
                      />
                      {t("Read and write")}
                    </label>
                    <p className="max-w-[22rem] text-caption leading-relaxed text-faint">
                      {t("Read includes every GET. Write adds create, update, delete and comments.")}
                    </p>
                  </fieldset>

                  <label className="space-y-1 text-small text-muted">
                    <span className="block">{t("Expiry")}</span>
                    <select
                      value={newKeyExpiry}
                      onChange={(e) => setNewKeyExpiry(e.target.value)}
                      className="h-[26px] rounded-[7px] px-2 border border-border bg-elevated/50 text-small text-text focus:border-border-strong"
                    >
                      <option value="30">{t("30 days")}</option>
                      <option value="90">{t("90 days")}</option>
                      <option value="365">{t("365 days")}</option>
                      {canCreatePermanentKey && <option value="never">{t("Never expires")}</option>}
                    </select>
                  </label>
                </div>

                <fieldset className="space-y-1">
                  <legend className="text-small text-muted">{t("Projects")}</legend>
                  <label className="flex items-center gap-1.5 text-small text-text">
                    <input
                      type="radio"
                      name="new-key-projects"
                      checked={newKeyProjectMode === "all"}
                      onChange={() => setNewKeyProjectMode("all")}
                    />
                    {t("All projects")}
                  </label>
                  <label className="flex items-center gap-1.5 text-small text-text">
                    <input
                      type="radio"
                      name="new-key-projects"
                      checked={newKeyProjectMode === "selected"}
                      onChange={() => setNewKeyProjectMode("selected")}
                    />
                    {t("Selected projects")}
                  </label>
                  {newKeyProjectMode === "selected" && (
                    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 rounded-md border border-border bg-bg p-2">
                      {projects.length === 0 && (
                        <span className="text-small text-faint">{t("No projects yet.")}</span>
                      )}
                      {projects.map((project) => (
                        <label key={project.id} className="flex items-center gap-1.5 text-small text-text">
                          <input
                            type="checkbox"
                            checked={newKeyProjectIds.includes(project.id)}
                            onChange={(e) =>
                              setNewKeyProjectIds((old) =>
                                e.target.checked
                                  ? [...old, project.id]
                                  : old.filter((id) => id !== project.id)
                              )
                            }
                          />
                          <ProjectIcon color={project.color} icon={project.icon} size={12} />
                          {project.name}
                        </label>
                      ))}
                    </div>
                  )}
                </fieldset>

                      {keyError && <div className="text-small text-danger">{t(keyError)}</div>}
                    </div>
                  )}
                  <div className="flex items-center gap-2 border-t border-border py-3 pl-5 pr-4">
                    <span className="flex-1" />
                    {newKey ? (
                      <button type="button" onClick={() => setNewKey(null)} className={SETTINGS_PRIMARY_BTN} data-testid="key-done">{t("Done")}</button>
                    ) : (
                      <>
                        <button type="button" onClick={() => setKeyFormOpen(false)} className={SETTINGS_GHOST_BTN}>{t("Cancel")}</button>
                        <button type="button" onClick={() => void createKey()} disabled={!newKeyName.trim() || busy} className={SETTINGS_PRIMARY_BTN} data-testid="key-create">{busy ? t("Creating…") : t("Create key")}</button>
                      </>
                    )}
                  </div>
                </div>
              </Modal>
            )}
        </SettingsPanel>

      </div>

      {deleteOpen && (
        <>
          <div className="fixed inset-0 z-40 bg-black/40" onClick={closeDeleteDialog} />
          <div className="fixed inset-0 z-50 flex items-center justify-center px-4">
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="delete-workspace-title"
              className="w-[420px] max-w-[94vw] rounded-xl border border-border bg-overlay p-5 shadow-2xl shadow-black/15"
            >
              <h2 id="delete-workspace-title" className="text-lead font-semibold">
                {t("Delete “{name}”?", { name: workspace.name })}
              </h2>
              <p className="mt-2 text-body leading-relaxed text-muted">
                {interpolate(
                  t("It goes to your recycle bin for 30 days and every member is notified. Type {word} to move it there."),
                  {
                    word: (
                      <code className="rounded bg-elevated px-1 py-0.5 font-mono text-small text-text">
                        confirmed
                      </code>
                    ),
                  }
                )}
              </p>
              <input
                autoFocus
                value={deleteWord}
                onChange={(e) => setDeleteWord(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") closeDeleteDialog();
                  if (e.key === "Enter") void deleteWorkspaceNow();
                }}
                placeholder="confirmed"
                aria-label={t('Type "confirmed" to delete this workspace')}
                className="h-[34px] rounded-lg px-2.5 mt-3 w-full border border-border-strong bg-background text-body outline-none focus:border-danger"
              />
              {deleteError && <div className="mt-2 text-small text-danger">{t(deleteError)}</div>}
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={closeDeleteDialog}
                  disabled={busy}
                  className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small border border-border transition-colors disabled:opacity-40 bg-bg text-text hover:bg-active"
                >
                  {t("Cancel")}
                </button>
                <button
                  type="button"
                  onClick={() => void deleteWorkspaceNow()}
                  disabled={busy || deleteWord.trim() !== "confirmed"}
                  className="rounded-md border border-danger px-3 py-1.5 text-body font-medium text-danger transition-colors hover:bg-danger hover:text-white disabled:opacity-40"
                >
                  {busy ? t("Deleting…") : t("Delete workspace")}
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
