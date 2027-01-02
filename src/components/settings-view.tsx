"use client";
import { safeAction } from "@/lib/ui/safe-action";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Check, ChevronDown, ChevronRight, Copy, Ellipsis, Plus, RefreshCw, Terminal, TriangleAlert, Upload, X } from "lucide-react";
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
  runHarnessInstallAction,
  checkHarnessUpdatesAction,
  refreshHarnessDetectAction,
  savePersonalHarnessPrefAction,
  probeHarnessAction,
  startHarnessLoginAction,
  getRunnerConcurrencyAction,
  saveRunnerConcurrencyAction,
  type HarnessAcpStatusView,
  type HarnessLoginLaunchResult,
  type HarnessProbeResult,
  type HarnessRunnerStatusView,
} from "@/app/ai-actions";
import type { AgentHarnessOption, AiSettingsView, ModelKeysView } from "@/lib/ai-constants";
import { SettingsPanel, useSettingsPage } from "@/components/settings-shell";
import { Segmented, SettingsField, SettingsGroup, SettingsRow, SETTINGS_GHOST_BTN, SETTINGS_INPUT, SETTINGS_PRIMARY_BTN } from "@/components/settings-parts";
import { MyAgentSettingsInline } from "@/components/my-agent-settings";
import { SettingsSkillsSection } from "@/components/settings-skills-section";
import type { SkillsList } from "@/lib/org/skill-page";
import { Modal } from "@/components/ui/modal";
import { Menu, MenuItem } from "@/components/menu";
import { useUI } from "@/components/ui-context";
import { ICON_BTN, SETTINGS_PAGE, SETTINGS_SCROLL } from "@/lib/page-chrome";
import { harnessesFor, ModelKeysSection, useModelKeysView } from "@/components/model-keys-section";
import { AgentSettingsSection, type SkillChoice } from "@/components/agent-settings-section";
import type { TeamAgent } from "@/lib/org/team";
import { AgentUsageSection } from "@/components/agent-usage-section";
import { Switch } from "@/components/ui/switch";
import { HarnessSubscription } from "@/components/harness-subscription";
import { HarnessAcpDisclosure, HarnessConfigModal, HarnessLoginModal } from "@/components/harness-modals";
import { HARNESS_META } from "@/lib/harness/meta";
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
    <div className="flex items-start gap-2.5 rounded-lg border border-border bg-surface/60 px-3 py-2.5">
      <pre className="min-w-0 flex-1 overflow-x-auto pb-0.5 font-mono text-small leading-relaxed text-muted">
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

// What each harness can spend besides your API. A subscription is used only in its own vendor's
// harness; Pi and Claude Code take only your API (Claude Code, one in Anthropic's format).
/** The harness's own sign-in, when it has one; Pi and Claude Code run only on your APIs. */
const HARNESS_OWN_ACCOUNT: Record<string, string | null> = Object.fromEntries(
  Object.entries(HARNESS_META).map(([id, meta]) => [id, meta.ownAccount])
);

const HARNESS_LABEL_BY_ID: Record<string, string> = Object.fromEntries(
  Object.entries(HARNESS_META).map(([id, meta]) => [id, meta.label])
);

/** One concise line under a harness separating Subscription from Model API. */
function HarnessAccount({
  id,
  endpoints,
  known,
  installed,
  ready,
  allowApi,
  subSignedIn,
}: {
  id: string;
  endpoints: ModelKeysView["endpoints"];
  known: boolean;
  installed: boolean;
  ready: boolean;
  allowApi: boolean;
  subSignedIn: boolean;
}) {
  const t = useT();
  const meta = HARNESS_META[id as keyof typeof HARNESS_META];
  const own = HARNESS_OWN_ACCOUNT[id];
  const usable = id === "agy" ? [] : endpoints.filter((endpoint) => harnessesFor(endpoint).includes(HARNESS_LABEL_BY_ID[id])).map((endpoint) => endpoint.label);

  if (meta?.authType === "sub_only") {
    return (
      <span>
        {t("Subscription only · {account}", { account: own ?? meta.label })}
        {installed && !ready ? ` · ${t("Not signed in")}` : ""}
      </span>
    );
  }

  if (meta?.authType === "api_only") {
    if (usable.length > 0) return <span>{t("API only · {apis}", { apis: usable.join(" · ") })}</span>;
    if (!known) return <span>{t("API only · {apis}", { apis: t("your API") })}</span>;
    return (
      <span>
        {t("API only")} ·{" "}
        {id === "claude" ? t("Needs an API in Anthropic's format") : t("Needs an API")}
      </span>
    );
  }

  // Dual-mode harness (Codex, OpenCode, WorkBuddy)
  const subLabel = own ? `${t("Subscription")} · ${own}` : t("Subscription");
  const subStatus = installed && !subSignedIn ? ` (${t("Not signed in")})` : "";
  const apiPart = allowApi
    ? usable.length > 0
      ? ` | ${t("API")} · ${usable.join(" · ")}`
      : !known
        ? ` | ${t("API")} · ${t("your API")}`
        : ""
    : ` · ${t("Subscription only")}`;
  return (
    <span>
      {subLabel}
      {subStatus}
      {apiPart}
    </span>
  );
}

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
  runnerStatus = null,
  acpStatus = null,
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
  skillsData,
  agentEngines,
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
  runnerStatus?: HarnessRunnerStatusView | null;
  acpStatus?: HarnessAcpStatusView | null;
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
  skillsData: SkillsList;
  agentEngines: AgentHarnessOption[];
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
  const [nameSaved, setNameSaved] = useState(false);
  const [email, setEmail] = useState(currentUser.email ?? "");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailSaved, setEmailSaved] = useState(false);
  const nameSavedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const emailSavedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (nameSavedTimer.current) clearTimeout(nameSavedTimer.current);
    if (emailSavedTimer.current) clearTimeout(emailSavedTimer.current);
  }, []);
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
  const [harnessGateView, setHarnessGateView] = useState(harness.gate);
  const [runnerInfo, setRunnerInfo] = useState<HarnessRunnerStatusView | null>(runnerStatus);
  const [acpInfo, setAcpInfo] = useState<HarnessAcpStatusView | null>(acpStatus);
  const [harnessBusy, setHarnessBusy] = useState<string | null>(null);
  const harnessUpdateSeq = useRef(0);
  const [harnessError, setHarnessError] = useState<string | null>(null);
  const [harnessErrorDetail, setHarnessErrorDetail] = useState<string | null>(null);
  const [harnessNotice, setHarnessNotice] = useState<string | null>(null);
  const [harnessProbes, setHarnessProbes] = useState<Record<string, HarnessProbeResult>>({});
  const [setupGuideId, setSetupGuideId] = useState<string | null>(null);
  const [configModalId, setConfigModalId] = useState<string | null>(null);
  const [configModalError, setConfigModalError] = useState<string | null>(null);
  const [loginModalId, setLoginModalId] = useState<string | null>(null);
  const [loginLaunch, setLoginLaunch] = useState<HarnessLoginLaunchResult | null>(null);
  const [loginWaiting, setLoginWaiting] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [proxyOpen, setProxyOpen] = useState(false);
  const [runnerSlots, setRunnerSlots] = useState<number>(4);
  const [slotsBusy, setSlotsBusy] = useState(false);
  useEffect(() => {
    if (serverMode) return;
    void getRunnerConcurrencyAction(workspace.id).then((res) => {
      if (res.ok) setRunnerSlots(res.data.slots);
    });
  }, [workspace.id, serverMode]);
  async function updateRunnerSlots(next: number) {
    setSlotsBusy(true);
    setRunnerSlots(next);
    const res = await safeAction(async () => saveRunnerConcurrencyAction(workspace.id, next));
    setSlotsBusy(false);
    if (res.ok) setRunnerSlots(res.data.slots);
    else setHarnessError(res.error);
  }
  const [modelApiIntent, setModelApiIntent] = useState<{ forLabel: string; nonce: number } | null>(null);
  const runnerOffline = serverMode && Boolean(runnerInfo) && !runnerInfo?.online;

  const origin = useSyncExternalStore(subscribeNever, () => window.location.origin, () => "http://localhost:3000");

  const modelKeysState = useModelKeysView(modelKeys, serverMode);


  async function runHarnessRecipe(id: string, mode: "install" | "upgrade") {
    // On a server the recipe runs on this member's own computer, so it is not admin-only.
    if (!isAdmin && !serverMode) return;
    setHarnessBusy(`${id}:${mode}`);
    setHarnessError(null);
    setHarnessErrorDetail(null);
    setHarnessNotice(null);
    const result = await safeAction(async()=>runHarnessInstallAction(workspace.id, id, mode));
    setHarnessBusy(null);
    if (!result.ok) {
      setHarnessError(result.error);
      return;
    }
    setHarnessRows(result.data.rows);
    setHarnessGateView(result.data.gate);
    // One short line for the person; the command output stays in the hover text.
    const name = HARNESS_LABEL_BY_ID[id] ?? id;
    if (!result.data.ok) {
      setHarnessError(mode === "upgrade" ? t("{name} was not upgraded.", { name }) : t("{name} was not installed.", { name }));
      setHarnessErrorDetail(result.data.message);
    } else {
      const version = result.data.version?.match(/\d+\.\d+[\w.+-]*/)?.[0];
      setHarnessNotice(
        mode === "upgrade"
          ? version ? t("{name} upgraded to {version}.", { name, version }) : t("{name} upgraded.", { name })
          : t("{name} installed.", { name })
      );
    }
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

  async function reDetectHarnesses(silent = false) {
    if (!silent) {
      setHarnessBusy("re-detect");
      setHarnessError(null);
      setHarnessNotice(null);
    }
    const result = await safeAction(async () => refreshHarnessDetectAction(workspace.id));
    if (!silent) setHarnessBusy(null);
    if (!result.ok) {
      if (!silent) setHarnessError(result.error);
      return null;
    }
    setHarnessRows((prev) =>
      result.data.rows.map((fresh) => {
        const old = prev.find((item) => item.id === fresh.id);
        return old
          ? {
              ...fresh,
              latestVersion: old.latestVersion,
              updateAvailable: old.updateAvailable,
              updateCheckFailed: old.updateCheckFailed,
            }
          : fresh;
      })
    );
    setHarnessGateView(result.data.gate);
    if (result.data.runner !== undefined) setRunnerInfo(result.data.runner);
    setAcpInfo(result.data.acp);
    if (!silent) setHarnessNotice(t("Re-detected local harnesses."));
    return result.data;
  }

  async function saveHarnessPref(id: string, patch: { enabled?: boolean; allowApi?: boolean; customBinary?: string | null }, closeConfig = false) {
    setHarnessBusy(`pref:${id}`);
    setConfigModalError(null);
    setHarnessError(null);
    const result = await safeAction(async () => savePersonalHarnessPrefAction(workspace.id, id, patch));
    setHarnessBusy(null);
    if (!result.ok) {
      if (closeConfig) setConfigModalError(result.error);
      else setHarnessError(result.error);
      return;
    }
    setHarnessRows((prev) =>
      result.data.rows.map((fresh) => {
        const old = prev.find((item) => item.id === fresh.id);
        return old
          ? {
              ...fresh,
              latestVersion: old.latestVersion,
              updateAvailable: old.updateAvailable,
              updateCheckFailed: old.updateCheckFailed,
            }
          : fresh;
      })
    );
    setHarnessGateView(result.data.gate);
    setAcpInfo(result.data.acp);
    if (closeConfig) {
      setConfigModalId(null);
      setConfigModalError(null);
    }
    router.refresh();
  }

  async function runHarnessProbe(id: string) {
    setHarnessBusy(`probe:${id}`);
    setHarnessError(null);
    const result = await safeAction(async () => probeHarnessAction(workspace.id, id));
    setHarnessBusy(null);
    if (!result.ok) {
      setHarnessError(result.error);
      return;
    }
    setHarnessProbes((prev) => ({ ...prev, [id]: result.data }));
  }

  async function openLogin(id: string) {
    setLoginModalId(id);
    setLoginLaunch(null);
    setLoginWaiting(false);
    setLoginError(null);
  }

  async function startLogin(id: string) {
    setHarnessBusy(`login:${id}`);
    setLoginError(null);
    const result = await safeAction(async () => startHarnessLoginAction(workspace.id, id));
    setHarnessBusy(null);
    if (!result.ok) {
      setLoginError(result.error);
      return;
    }
    setLoginLaunch(result.data);
    setLoginWaiting(true);
  }

  async function checkLoginNow(id: string) {
    const data = await reDetectHarnesses(true);
    const fresh = data?.rows.find((row) => row.id === id);
    if (fresh?.subSignedIn) {
      setLoginWaiting(false);
      setLoginModalId(null);
      setLoginLaunch(null);
      setHarnessNotice(t("{name} signed in and ready.", { name: fresh.label }));
      router.refresh();
    }
  }

  function jumpToModelApi(forLabel: string) {
    setModelApiIntent({ forLabel, nonce: Date.now() });
    router.push(`/${workspace.id}/settings#model-api`, { scroll: false });
  }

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
    setNameSaved(false);
    const result = await saveDisplayNameAction(name);
    setBusy(false);
    if (result.ok) {
      setDisplayName(name);
      setNameSaved(true);
      if (nameSavedTimer.current) clearTimeout(nameSavedTimer.current);
      nameSavedTimer.current = setTimeout(() => setNameSaved(false), 2500);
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
    setEmailSaved(false);
    const result = await saveEmailAction(value);
    setBusy(false);
    if (result.ok) {
      setEmail(value);
      setEmailSaved(true);
      if (emailSavedTimer.current) clearTimeout(emailSavedTimer.current);
      emailSavedTimer.current = setTimeout(() => setEmailSaved(false), 2500);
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
    <div ref={root} className={`${SETTINGS_SCROLL} overflow-x-hidden max-[760px]:[scrollbar-width:none] max-[760px]:[&::-webkit-scrollbar]:hidden`}>
      <div className={`max-w-[864px] ${SETTINGS_PAGE} max-[600px]:px-4 max-[600px]:pt-5`}>
        <SettingsPanel id="profile" title={t("Your profile")} description={t("Applies to this account on every device.")}>
        <div>
          <SettingsField label={t("Avatar")} align="start">
            <div role="radiogroup" aria-label={t("Avatar library")} className="grid max-w-[396px] grid-cols-[repeat(auto-fill,36px)] gap-2">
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
            <div className="relative">
              <input
                id="settings-display-name"
                value={displayName}
                maxLength={40}
                aria-invalid={Boolean(nameError) || undefined}
                onChange={(e) => { setDisplayName(e.target.value); if (nameError) setNameError(null); if (nameSaved) setNameSaved(false); }}
                onBlur={() => void saveDisplayName()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                className={`${SETTINGS_INPUT} ${nameSaved ? "pr-20" : ""} ${nameError ? "border-danger focus:border-danger" : ""}`}
              />
              {nameSaved && (
                <span role="status" className="pointer-events-none absolute top-1/2 right-2.5 inline-flex -translate-y-1/2 items-center gap-1 text-caption font-medium text-faint">
                  <Check size={12} aria-hidden className="text-[#4cb782]" />
                  {t("Saved")}
                </span>
              )}
            </div>
            {nameError && <div role="alert" className="mt-1.5 text-small text-danger">{t(nameError)}</div>}
          </SettingsField>
          <SettingsField label={t("Email")} htmlFor="settings-email">
            <div className="relative">
              <input
                id="settings-email"
                type="email"
                value={email}
                maxLength={254}
                placeholder="you@example.com"
                aria-invalid={Boolean(emailError) || undefined}
                onChange={(e) => { setEmail(e.target.value); if (emailError) setEmailError(null); if (emailSaved) setEmailSaved(false); }}
                onBlur={() => void saveEmail()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                className={`${SETTINGS_INPUT} text-muted focus:text-text ${emailSaved ? "pr-20" : ""} ${emailError ? "border-danger focus:border-danger" : ""}`}
              />
              {emailSaved && (
                <span role="status" className="pointer-events-none absolute top-1/2 right-2.5 inline-flex -translate-y-1/2 items-center gap-1 text-caption font-medium text-faint">
                  <Check size={12} aria-hidden className="text-[#4cb782]" />
                  {t("Saved")}
                </span>
              )}
            </div>
            {emailError && <div role="alert" className="mt-1.5 text-small text-danger">{t(emailError)}</div>}
          </SettingsField>
        </div>
        <SettingsGroup title={t("Profile and display")}>
          <SettingsRow title={t("Interface language")} description={t("Dates and numbers follow this too.")}>
            <Menu
              align="right"
              width={160}
              ariaLabel={t("Interface language")}
              triggerClassName="inline-flex h-[30px] items-center gap-2 rounded-lg border border-border bg-bg px-2.5 text-small text-text transition-colors hover:bg-active"
              trigger={<><span>{LOCALE_LABELS[locale]}</span><ChevronDown size={13} className="text-faint" aria-hidden /></>}
            >
              {(close) => LOCALES.map((code) => (
                <MenuItem key={code} active={code === locale} onSelect={() => { close(); void chooseLocale(code); }}>
                  {LOCALE_LABELS[code]}
                </MenuItem>
              ))}
            </Menu>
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

        <SettingsPanel
          id="my-agent"
          title={t("My agent")}
          description={t("Default harness, standing instructions, memory, permission rules, and proactive checks for your personal assistant.")}
        >
          <MyAgentSettingsInline workspaceId={workspace.id} engines={agentEngines} />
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
            <Menu
              align="left"
              width={280}
              ariaLabel={t("Task visibility")}
              triggerClassName={`inline-flex h-9 items-center justify-between gap-3 rounded-[9px] border border-border bg-bg px-3 text-body text-text transition-colors hover:bg-active disabled:opacity-50 ${!isAdmin || visibilityBusy ? "pointer-events-none opacity-60" : ""}`}
              trigger={
                <span id="settings-visibility" data-testid="settings-visibility" title={t("Agents using API keys or MCP always see everything.")} className="inline-flex items-center gap-2.5">
                  <span>{seeAll ? t("Everyone sees all tasks") : t("Members only see their projects")}</span>
                  <ChevronDown size={14} className="shrink-0 text-faint" aria-hidden />
                </span>
              }
            >
              {(close) => (
                <>
                  <MenuItem active={seeAll} onSelect={() => { close(); if (!seeAll) void toggleSeeAll(true); }}>
                    {t("Everyone sees all tasks")}
                  </MenuItem>
                  <MenuItem active={!seeAll} onSelect={() => { close(); if (seeAll) void toggleSeeAll(false); }}>
                    {t("Members only see their projects")}
                  </MenuItem>
                </>
              )}
            </Menu>
            {visibilityError && <p role="alert" className="mt-1.5 text-small text-danger">{t(visibilityError)}</p>}
          </SettingsField>
        </div>
        {isOwner && (
          <section id="settings-danger" className="scroll-mt-6 pt-2">
            <h2 className="mb-2 text-small font-semibold text-muted">{t("Danger zone")}</h2>
            <div className="flex items-center gap-4 rounded-xl border border-border bg-bg px-4 py-3.5">
              <div className="min-w-0 flex-1">
                <div className="text-body text-text">{t("Delete this workspace")}</div>
                <div className="mt-1 text-small leading-relaxed text-faint">{t("Tasks, documents and agent history go to Trash for 30 days, then are removed.")}</div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDeleteError(null);
                  setDeleteWord("");
                  setDeleteOpen(true);
                }}
                disabled={busy}
                className="inline-flex h-[30px] shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-bg px-2.5 text-small font-medium text-danger transition-[color,background-color,border-color,opacity,scale] duration-120 ease-out hover:border-danger/35 hover:bg-danger/[0.06] active:enabled:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
                data-testid="settings-delete-workspace"
              >
                {t("Delete workspace")}
              </button>
            </div>
          </section>
        )}
        </SettingsPanel>

        <SettingsPanel id="members" title={t("Members")}>
        <section className="space-y-2">
          <h2 className="text-small font-semibold tabular-nums text-muted">
            {t("Members ({count})", { count: members.length })}
          </h2>
          <div className="space-y-0.5 rounded-xl border border-border bg-bg p-1.5">
            {members.map((member) => (
              <div key={member.id} className="flex flex-wrap items-center gap-3 rounded-[6px] px-3 py-2.5 transition-colors hover:bg-surface">
                <AssigneeAvatar displayName={member.displayName} avatar={member.avatar} size={24} />
                <div className="min-w-0 flex-1">
                  <div className="text-body text-text">
                    {member.displayName}
                    {member.id === currentUser.id && (
                      <span className="ml-1 text-caption text-faint">{t("(you)")}</span>
                    )}
                  </div>
                  <div className="mt-0.5 text-meta text-faint">@{member.username}</div>
                </div>
                {isOwner && isAdmin && member.id !== currentUser.id ? (
                    <Menu
                      align="right"
                      width={140}
                      ariaLabel={t("Role")}
                      triggerClassName={`inline-flex h-[28px] min-w-[80px] items-center justify-between gap-1.5 rounded-[7px] border border-border bg-surface px-2.5 text-small text-muted transition-colors hover:bg-active hover:text-text ${memberBusy.includes(member.id) ? "pointer-events-none opacity-50" : ""}`}
                      trigger={<><span>{member.role === "admin" ? t("Co-admin") : t("Member")}</span><ChevronDown size={12} className="shrink-0 text-faint" aria-hidden /></>}
                    >
                      {(close) => (
                        <>
                          <MenuItem active={member.role === "admin"} onSelect={() => { close(); if (member.role !== "admin") void memberChange(member.id, () => setMemberRoleAction(workspace.id, member.id, "admin")); }}>
                            {t("Co-admin")}
                          </MenuItem>
                          <MenuItem active={member.role === "member"} onSelect={() => { close(); if (member.role !== "member") void memberChange(member.id, () => setMemberRoleAction(workspace.id, member.id, "member")); }}>
                            {t("Member")}
                          </MenuItem>
                        </>
                      )}
                    </Menu>
                ) : (
                  <span className="inline-flex h-[18px] items-center rounded-[5px] px-1.5 whitespace-nowrap bg-elevated text-caption text-muted">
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
                      className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[28px] rounded-[7px] px-2.5 text-small border border-border transition-colors hover:text-danger disabled:opacity-50 bg-bg text-text hover:bg-active"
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
        <SettingsGroup title={t("Invite teammates")} padded>
            <p className="mb-3 max-w-[56ch] text-small leading-relaxed text-faint">
              {interpolate(t("Share this join code — anyone can register at {url} and join with it."), {
                url: <code className="font-mono text-meta text-muted">{origin}/register</code>,
              })}
            </p>
            <div className="flex items-center gap-2">
              <input
                readOnly
                value={code ?? t("No active code")}
                aria-label={t("Invite teammates")}
                className="h-9 min-w-0 flex-1 rounded-[9px] border border-border bg-surface px-3 font-mono text-small text-text focus:outline-none"
              />
              {code && <CopyButton text={code} />}
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => void rotateCode()}
                  className={SETTINGS_GHOST_BTN}
                >
                  <RefreshCw size={12} /> {t("Rotate")}
                </button>
              )}
            </div>
        </SettingsGroup>
        </SettingsPanel>


        <SettingsPanel id="advanced" title={t("Advanced")} description={t("Projects, cycles, automations, and moving this workspace in or out.")}>
        <section id="settings-projects" className="scroll-mt-6 space-y-3">
          <h2 className="text-small font-semibold text-muted">{t("Projects")}</h2>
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
              className="inline-flex h-[34px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-small font-medium text-white transition-colors hover:bg-accent-hover disabled:border disabled:border-border disabled:bg-surface disabled:text-faint"
            >
              {t("Add")}
            </button>
          </div>
          <div className="space-y-0.5 rounded-xl border border-border bg-bg p-1.5">
            {projects.map((project) => {
              const editing = renaming && renaming.id === project.id ? renaming : null;
              return (
                <div key={project.id} className="flex items-center gap-3 rounded-[6px] px-3 py-2 transition-colors hover:bg-surface">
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
                      {(project.createdBy === currentUser.id || isOwner || isAdmin) && (
                        <>
                          <button
                            type="button"
                            onClick={() => setRenaming({ id: project.id, name: project.name })}
                            className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap h-[30px] rounded-lg px-2.5 text-small shrink-0 border border-border transition-colors bg-bg text-text hover:bg-active"
                          >
                            {t("Rename")}
                          </button>
                          <button
                            type="button"
                            onClick={() => void removeProject(project)}
                            className="shrink-0 rounded-md px-2 py-1 text-small text-muted transition-colors hover:bg-elevated hover:text-danger"
                            aria-label={t("Move {name} to trash", { name: project.name })}
                          >
                            {t("Move to Trash")}
                          </button>
                        </>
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
          <h2 className="text-small font-semibold text-muted">{t("Cycle settings")}</h2>
          <CycleSettingsSection
            workspaceId={workspace.id}
            settings={cycleSettings}
            cycles={cycles}
            isAdmin={isAdmin}
          />
        </section>
        <section id="settings-automations" className="scroll-mt-6 space-y-3" data-testid="automation-settings">
          <h2 className="text-small font-semibold text-muted">{t("Automations")}</h2>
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


        <SettingsPanel id="labels" title={t("Labels")} description={t("Create and delete labels for tasks in this workspace.")}>
        <section id="labels" className="scroll-mt-6 space-y-3">
          <LabelsManager workspaceId={workspace.id} initialLabels={labels} embedded />
        </section>
        </SettingsPanel>

        <SettingsPanel id="agent" title={t("Harness")}>
        {serverMode && runnerInfo && (
          runnerInfo.online ? (
            <div className="inline-flex items-center gap-1.5 text-small tabular-nums text-muted" data-testid="harness-runner-status">
              <i className="inline-block size-[7px] rounded-full bg-[#4cb782]" aria-hidden />
              <span>
                {t("Connected to your computer")}
                {runnerInfo.platform ? ` · ${runnerInfo.platform}` : ""}
                {runnerInfo.lastSeenAt ? ` · ${t("synced {time}", { time: timeAgo(runnerInfo.lastSeenAt, locale) })}` : ""}
              </span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#f2994a] bg-surface px-3.5 py-2.5 text-small" data-testid="harness-runner-status">
              <span className="flex items-center gap-2 text-text">
                <i className="inline-block size-[7px] rounded-full bg-[#8a8f98]" aria-hidden />
                <span>{t("Desktop runner is offline. Showing last synced snapshot — open TaCos Desktop to reconnect.")}</span>
              </span>
              <button type="button" disabled={Boolean(harnessBusy)} onClick={() => void reDetectHarnesses()} className={SETTINGS_GHOST_BTN}>
                <RefreshCw size={13} aria-hidden />{t("Retry")}
              </button>
            </div>
          )
        )}
        <div className="space-y-7" data-testid="harness-settings">
        <SettingsGroup
          id="settings-harness"
          title={t("This computer")}
          action={(
            <span className="inline-flex items-center gap-1.5">
              <button type="button" disabled={Boolean(harnessBusy) || runnerOffline} onClick={() => void reDetectHarnesses()} className="inline-flex h-[26px] items-center gap-1.5 rounded-lg px-2 text-small text-muted transition-colors hover:bg-elevated hover:text-text disabled:opacity-40">
                <RefreshCw size={13} className={harnessBusy === "re-detect" ? "animate-spin" : ""} aria-hidden />{harnessBusy === "re-detect" ? t("Detecting…") : t("Re-detect")}
              </button>
              {harnessRows.some((row) => row.installed) && (
                <button type="button" disabled={Boolean(harnessBusy) || runnerOffline} onClick={() => void checkHarnessUpdates()} className="inline-flex h-[26px] items-center gap-1.5 rounded-lg px-2 text-small text-muted transition-colors hover:bg-elevated hover:text-text disabled:opacity-40">
                  <RefreshCw size={13} className={harnessBusy === "check-updates" ? "animate-spin" : ""} aria-hidden />{harnessBusy === "check-updates" ? t("Checking…") : t("Check for updates")}
                </button>
              )}
            </span>
          )}
        >
          {harnessRows.map((row) => {
            const meta = HARNESS_META[row.id];
            const probe = harnessProbes[row.id];
            const showSetupGuide = setupGuideId === row.id && !row.installed && meta.installMode === "manual";
            const brokenBinary = row.installed && row.error === "version_unreadable";
            const usableApiCount =
              row.id === "agy"
                ? 0
                : modelKeysState.view.endpoints.filter((endpoint) =>
                    harnessesFor(endpoint).includes(HARNESS_LABEL_BY_ID[row.id])
                  ).length;
            const effectiveReady =
              row.ready &&
              !brokenBinary &&
              !(row.id === "claude" && modelKeysState.onThisComputer === true && usableApiCount === 0);
            const canUpgrade = (isAdmin || serverMode) && row.installed && (row.updateAvailable || brokenBinary || (row.id === "agy" && meta.installMode === "manual"));
            const parsedVersion = row.version?.match(/\d+\.\d+[\w.+-]*/)?.[0] ?? "";
            return (
              <div key={row.id} className={`rounded-[9px] px-3 py-2.5 transition-colors hover:bg-surface ${!row.enabled || !row.installed ? "opacity-75" : ""}`} data-testid="harness-row">
                <div className="grid grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-3">
                  <span className="grid size-7 place-items-center rounded-lg border border-border bg-surface text-muted"><Terminal size={15} aria-hidden /></span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="text-body text-text">{row.label}</span>
                      {row.installed && parsedVersion && (
                        <span className="font-mono text-meta tabular-nums text-faint">{t("Version {version}", { version: parsedVersion })}</span>
                      )}
                      {brokenBinary && (
                        <span className="inline-flex items-center rounded bg-danger/10 px-1.5 py-px text-caption text-danger">
                          {t("version_unreadable")}
                        </span>
                      )}
                      {row.updateAvailable ? (
                        <span className="inline-flex items-center gap-1 whitespace-nowrap rounded bg-elevated px-1.5 py-px text-caption tabular-nums text-muted">
                          {t("Update available")}{row.latestVersion ? ` ${row.latestVersion}` : ""}
                        </span>
                      ) : null}
                      {row.updateCheckFailed ? <span className="whitespace-nowrap text-meta text-faint">{t("Could not check for updates")}</span> : null}
                    </div>
                    <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-small leading-relaxed text-faint" data-testid="harness-account-note">
                      <HarnessAccount
                        id={row.id}
                        endpoints={modelKeysState.view.endpoints}
                        known={modelKeysState.onThisComputer === true}
                        installed={row.installed}
                        ready={effectiveReady}
                        allowApi={row.allowApi !== false}
                        subSignedIn={Boolean(row.subSignedIn)}
                      />
                      <HarnessSubscription
                        workspaceId={workspace.id}
                        harnessId={row.id}
                        compact
                        enabled={row.installed && !brokenBinary && meta.supportsSubscription}
                      />
                    </p>
                  </div>
                  <span className="flex items-center gap-2.5">
                    <span className="flex min-w-[78px] justify-end">
                    {!row.installed && meta.installMode === "manual" && (
                      <button type="button" onClick={() => setSetupGuideId((prev) => prev === row.id ? null : row.id)} className={SETTINGS_GHOST_BTN}>
                        {t("Setup guide")}
                      </button>
                    )}
                    {(isAdmin || serverMode) && !row.installed && meta.installMode === "npm" && (
                      <button type="button" disabled={Boolean(harnessBusy) || runnerOffline} onClick={() => void runHarnessRecipe(row.id, "install")} className={SETTINGS_GHOST_BTN}>
                        {harnessBusy === `${row.id}:install` ? t("Installing…") : t("Install")}
                      </button>
                    )}
                    {brokenBinary && (isAdmin || serverMode) && meta.installMode === "npm" && (
                      <button type="button" disabled={Boolean(harnessBusy) || runnerOffline} onClick={() => void runHarnessRecipe(row.id, "upgrade")} className={SETTINGS_GHOST_BTN}>
                        {harnessBusy === `${row.id}:upgrade` ? t("Upgrading…") : t("Reinstall")}
                      </button>
                    )}
                    {row.installed && !brokenBinary && !effectiveReady && meta.authType === "api_only" && (
                      <button type="button" onClick={() => jumpToModelApi(row.label)} className={SETTINGS_GHOST_BTN}>
                        {t("Add API")}
                      </button>
                    )}
                    {row.installed && !brokenBinary && !effectiveReady && meta.authType !== "api_only" && meta.loginCommand && (
                      <button type="button" disabled={runnerOffline} onClick={() => void openLogin(row.id)} className={SETTINGS_GHOST_BTN}>
                        {t("Sign in")}
                      </button>
                    )}
                    {canUpgrade && !brokenBinary && !(row.installed && !effectiveReady) && (
                      <button type="button" disabled={Boolean(harnessBusy) || runnerOffline} onClick={() => void runHarnessRecipe(row.id, "upgrade")} className={SETTINGS_GHOST_BTN}>
                        {harnessBusy === `${row.id}:upgrade` ? t("Upgrading…") : t("Upgrade")}
                      </button>
                    )}
                    </span>
                    <span className="inline-flex min-w-[74px] items-center justify-end gap-1.5 whitespace-nowrap text-small text-muted">
                      <i className={`inline-block size-[7px] rounded-full ${!row.enabled || !row.installed ? "bg-[#8a8f98]" : effectiveReady ? "bg-[#4cb782]" : brokenBinary ? "bg-danger" : "bg-[#f2994a]"}`} aria-hidden />
                      {!row.installed ? t("Not installed") : !row.enabled ? t("Disabled") : effectiveReady ? t("Ready") : brokenBinary ? t("Unavailable") : t("Not set up")}
                    </span>
                    <Switch
                      checked={row.installed ? row.enabled : false}
                      disabled={Boolean(harnessBusy) || !row.installed}
                      onChange={(checked) => void saveHarnessPref(row.id, { enabled: checked })}
                      label={t("Enable {name}", { name: row.label })}
                    />
                    <Menu
                      align="right"
                      width={200}
                      ariaLabel={t("More for {name}", { name: row.label })}
                      triggerClassName={`${ICON_BTN} -mr-1.5`}
                      trigger={<Ellipsis size={16} />}
                    >
                      {(close) => (
                        <>
                          <MenuItem disabled={Boolean(harnessBusy) || runnerOffline} onSelect={() => { close(); void runHarnessProbe(row.id); }}>
                            {harnessBusy === `probe:${row.id}` ? t("Testing…") : t("Test connection")}
                          </MenuItem>
                          {row.installed && meta.loginCommand && (
                            <MenuItem disabled={runnerOffline} onSelect={() => { close(); void openLogin(row.id); }}>
                              {t("Sign in again…")}
                            </MenuItem>
                          )}
                          {meta.authType !== "sub_only" && (
                            <MenuItem onSelect={() => { close(); jumpToModelApi(row.label); }}>
                              {t("Manage Model API")}
                            </MenuItem>
                          )}
                          <MenuItem onSelect={() => { close(); setConfigModalError(null); setConfigModalId(row.id); }}>
                            {t("Path and options…")}
                          </MenuItem>
                        </>
                      )}
                    </Menu>
                  </span>
                </div>

                {probe && (
                  <div className="mt-2 flex items-center justify-between gap-2 pl-10 text-small tabular-nums">
                    <span className={probe.ok ? "text-[#17694a]" : "text-danger"}>
                      {probe.ok
                        ? t("Binary · Auth OK · {count} models · {ms} ms", { count: String(probe.modelCount), ms: String(probe.ms) })
                        : t(probe.error ?? "Not set up")}
                    </span>
                    <button
                      type="button"
                      onClick={() => setHarnessProbes((prev) => { const next = { ...prev }; delete next[row.id]; return next; })}
                      aria-label={t("Close")}
                      className="rounded p-0.5 text-faint hover:bg-elevated hover:text-text"
                    >
                      <X size={13} aria-hidden />
                    </button>
                  </div>
                )}

                {showSetupGuide && (
                  <div className="mt-2.5 ml-10 space-y-2 rounded-lg border border-border bg-surface p-3 text-small">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted">{t(meta.setupHint ?? "Install this CLI manually, then click re-detect.")}</span>
                      <button type="button" onClick={() => setSetupGuideId(null)} className="text-faint hover:text-text">{t("Close")}</button>
                    </div>
                    {meta.setupCommand && (
                      <div className="flex items-center gap-2 rounded-md border border-border bg-bg px-2.5 py-1.5">
                        <code className="min-w-0 flex-1 font-mono text-small text-text">{meta.setupCommand}</code>
                        <CopyButton text={meta.setupCommand} />
                      </div>
                    )}
                    <div>
                      <button type="button" disabled={Boolean(harnessBusy) || runnerOffline} onClick={() => void reDetectHarnesses()} className={SETTINGS_GHOST_BTN}>
                        <RefreshCw size={13} aria-hidden />{t("I've installed it — re-detect")}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </SettingsGroup>
        </div>
        {!harnessGateView.agentAllowed && (
          <div className="rounded-md border border-border bg-elevated px-3 py-2 text-small text-muted" data-testid="harness-agent-disabled">
            {t("The Agent tab is disabled. Install or set up at least one harness on this computer to use Agent.")}
          </div>
        )}
        {harnessError && (
          <div className="space-y-2 rounded-xl border border-border bg-surface p-3 text-small" data-testid="harness-error">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-danger">{t(harnessError)}</span>
              <span className="flex items-center gap-1.5">
                {harnessErrorDetail && <CopyButton text={harnessErrorDetail} />}
                <button type="button" onClick={() => { setHarnessError(null); setHarnessErrorDetail(null); }} aria-label={t("Close")} className="rounded p-0.5 text-faint hover:bg-elevated hover:text-text">
                  <X size={13} aria-hidden />
                </button>
              </span>
            </div>
            {harnessErrorDetail && (
              <pre className="max-h-[160px] overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-bg p-2.5 font-mono text-small leading-relaxed text-muted select-text">
                {harnessErrorDetail}
              </pre>
            )}
          </div>
        )}
        {harnessNotice && <div className="text-small text-muted">{t(harnessNotice)}</div>}

        <div className="space-y-2 pt-1">
          {!serverMode && (
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-bg px-4 py-3">
              <div className="min-w-0">
                <div className="text-body font-medium text-text">{t("Concurrent agent runs")}</div>
                <p className="mt-1 max-w-[56ch] text-small leading-relaxed text-faint">
                  {t("Maximum parallel sessions and tasks this computer runs at the same time.")}
                </p>
              </div>
              <div className="inline-flex items-center gap-1 rounded-lg bg-elevated p-0.5">
                {[2, 4, 6, 8, 12].map((n) => (
                  <button
                    key={n}
                    type="button"
                    disabled={slotsBusy}
                    onClick={() => void updateRunnerSlots(n)}
                    className={`h-[26px] rounded-md px-2.5 text-small tabular-nums transition-colors ${
                      runnerSlots === n ? "bg-bg font-medium text-text shadow-sm" : "text-muted hover:text-text"
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </section>
          )}
          {acpInfo && (
            <HarnessAcpDisclosure
              status={acpInfo}
              canEditBinary={isInstanceAdmin}
              serverMode={serverMode}
              offline={runnerOffline}
              busy={harnessBusy === "pref:acp" || harnessBusy === "probe:acp"}
              probe={harnessProbes.acp ?? null}
              error={null}
              onToggle={(enabled) => void saveHarnessPref("acp", { enabled })}
              onSaveBinary={(customBinary) => void saveHarnessPref("acp", { customBinary })}
              onTest={() => void runHarnessProbe("acp")}
            />
          )}

          {isAdmin && (
            <div id="settings-proxy">
              <button
                type="button"
                onClick={() => setProxyOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 py-1 text-small font-medium text-muted hover:text-text"
              >
                {proxyOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                <span>{t("Network proxy")}</span>
              </button>
              {proxyOpen && (
                <section className="mt-1.5 space-y-2.5 rounded-xl border border-border bg-bg p-4">
                  <div className="flex items-center gap-2">
                    <input
                      value={aiProxy}
                      onChange={(e) => setAiProxy(e.target.value)}
                      placeholder="http://127.0.0.1:7890"
                      spellCheck={false}
                      aria-label={t("Proxy (optional)")}
                      className="h-[34px] min-w-0 flex-1 rounded-lg border border-border-strong bg-bg px-2.5 text-body text-text placeholder:text-faint"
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
                  <p className="max-w-[56ch] text-small leading-relaxed text-faint">
                    {t("Set a local proxy when this machine needs one to reach model providers. All harnesses use it.")}
                  </p>
                  {aiError && <div className="text-small text-danger">{t(aiError)}</div>}
                  {aiNotice && <div className="text-small text-muted">{t(aiNotice)}</div>}
                </section>
              )}
            </div>
          )}
        </div>

        {(() => {
          const loginRow = loginModalId ? harnessRows.find((r) => r.id === loginModalId) : null;
          if (!loginRow) return null;
          return (
            <HarnessLoginModal
              row={loginRow}
              launch={loginLaunch}
              busy={harnessBusy === `login:${loginRow.id}`}
              waiting={loginWaiting}
              error={loginError}
              onStart={() => void startLogin(loginRow.id)}
              onCheckNow={() => void checkLoginNow(loginRow.id)}
              onClose={() => { setLoginModalId(null); setLoginWaiting(false); setLoginLaunch(null); setLoginError(null); }}
            />
          );
        })()}

        {(() => {
          const configRow = configModalId ? harnessRows.find((r) => r.id === configModalId) : null;
          if (!configRow) return null;
          return (
            <HarnessConfigModal
              row={configRow}
              canEditBinary={isInstanceAdmin}
              serverMode={serverMode}
              busy={harnessBusy === `pref:${configRow.id}`}
              error={configModalError}
              onSave={(patch) => void saveHarnessPref(configRow.id, patch, true)}
              onClose={() => { setConfigModalId(null); setConfigModalError(null); }}
            />
          );
        })()}
        </SettingsPanel>

        <SettingsPanel id="model-api" title={t("Model API")} description={t("Your own APIs. Pi and Claude Code run only on them; Codex, OpenCode and WorkBuddy can use them instead of their own plans. TaCos's inline edits use one too.")}>
          <ModelKeysSection
            workspaceId={workspace.id}
            keys={modelKeysState}
            serverMode={serverMode}
            addIntent={modelApiIntent}
            onBackToHarness={() => router.push(`/${workspace.id}/settings#agent`, { scroll: false })}
            onChanged={() => void reDetectHarnesses(true)}
          />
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

        <SettingsPanel
          id="skills"
          title={t("Skills")}
          description={t("Ask your Agent in chat to create or install a skill, or manage skills already installed on your computer below. Every local skill works on demand via @skill; toggle Always on only for skills you want loaded in every chat.")}
        >
          <SettingsSkillsSection workspaceId={workspace.id} data={skillsData} />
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
              <table className="w-full border-collapse text-body tabular-nums" data-testid="key-table">
                <thead>
                  <tr className="text-left text-meta text-faint">
                    {[t("Name"), t("Scope"), t("Last used"), t("Expiry"), ""].map((head, index) => (
                      <th key={index} className={`h-9 whitespace-nowrap border-b border-border font-medium ${index ? "px-3" : "pr-3"}`}>{head}</th>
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
                      <tr key={key.id} className="transition-colors hover:bg-surface [&:last-child>td]:border-b-0" data-testid="key-row"
                        title={`${key.keyPrefix && key.last4 ? `${key.keyPrefix}…${key.last4}` : "tac_…"} · ${t("created {date}", { date: formatDate(key.createdAt, locale) })}${key.lastUsedIp ? ` · ${t("Last used from {ip}", { ip: key.lastUsedIp })}` : ""}`}>
                        <td className="h-11 whitespace-nowrap border-b border-border-soft pr-3">{key.name}</td>
                        <td className="h-11 whitespace-nowrap border-b border-border-soft px-3 text-small text-muted">{scopeLabel} · {where}</td>
                        <td className="h-11 whitespace-nowrap border-b border-border-soft px-3 text-small text-muted" suppressHydrationWarning>{key.lastUsedAt ? timeAgo(key.lastUsedAt, locale) : t("Never used")}</td>
                        <td className="h-11 whitespace-nowrap border-b border-border-soft px-3 text-small text-muted" suppressHydrationWarning>
                          {key.revokedAt ? t("Revoked") : key.expiresAt === null ? t("Never expires") : expired ? t("Expired {date}", { date: formatDate(key.expiresAt, locale) }) : t("Expires {date}", { date: formatDate(key.expiresAt, locale) })}
                        </td>
                        <td className="h-11 border-b border-border-soft pl-3 text-right">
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
              <p className="max-w-[65ch] text-body leading-relaxed text-muted">
                {interpolate(
                  t(
                    "AI agents and scripts read and write issues at {path} with a Bearer token scoped to this workspace ({key}). Agent activity is attributed in every issue timeline."
                  ),
                  {
                    path: (
                      <code className="rounded bg-elevated px-1 py-0.5 font-mono text-[0.875em] text-text">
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
              <h2 className="text-small font-semibold text-muted">{t("MCP server")}</h2>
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
              <p className="max-w-[65ch] text-body leading-relaxed text-muted">
                {interpolate(
                  t(
                    "Use the local MCP server beside the database, or the remote endpoint at {path} from any machine that can reach this workspace. Both expose {tools} and use the same API keys; a read-only key only gets the read tools."
                  ),
                  {
                    path: (
                      <code className="rounded bg-elevated px-1 py-0.5 font-mono text-[0.875em] text-text">
                        /api/mcp
                      </code>
                    ),
                    tools: (
                      <code className="rounded bg-elevated px-1 py-0.5 font-mono text-[0.875em] text-text">
                        {t("list/get/create/update/delete issue, add_comment, list/create label, list projects and members")}
                      </code>
                    ),
                  }
                )}
              </p>
              {mcpCommand ? (
                <>
                  <div className="text-small font-medium text-muted">{t("Local server (stdio)")}</div>
                  <Snippet code={`claude mcp add tacos -- ${mcpCommand}`} />
                  <p className="max-w-[65ch] text-small leading-relaxed text-faint">
                    {interpolate(
                      t("For Claude Desktop, add an equivalent {entry} entry with {command} in {file}. See README for details."),
                      {
                        entry: <code className="rounded bg-elevated px-1 py-0.5 font-mono text-[0.875em] text-text">mcpServers.tacos</code>,
                        command: <code className="rounded bg-elevated px-1 py-0.5 font-mono text-[0.875em] text-text">{mcpCommand}</code>,
                        file: <code className="rounded bg-elevated px-1 py-0.5 font-mono text-[0.875em] text-text">claude_desktop_config.json</code>,
                      }
                    )}
                  </p>
                  <p className="max-w-[65ch] text-small leading-relaxed text-faint">
                    {interpolate(
                      t("Set {readOnly} to hide write tools, or {tools} to register only the named tools. Both work on the stdio server."),
                      {
                        readOnly: <code className="rounded bg-elevated px-1 py-0.5 font-mono text-[0.875em] text-text">TACOS_MCP_READ_ONLY=1</code>,
                        tools: <code className="rounded bg-elevated px-1 py-0.5 font-mono text-[0.875em] text-text">TACOS_MCP_TOOLS=list_issues,get_issue</code>,
                      }
                    )}
                  </p>
                </>
              ) : (
                <p className="max-w-[65ch] text-small leading-relaxed text-faint">{t("This install does not include the local MCP server. See README to run it from the source code; the remote endpoint at /api/mcp still works.")}</p>
              )}
              <div className="text-small font-medium text-muted">{t("Remote server (Streamable HTTP)")}</div>
              <Snippet code={`claude mcp add --transport http tacos ${origin}/api/mcp --header "Authorization: Bearer tac_YOUR_KEY"`} />
              <p className="max-w-[65ch] text-small leading-relaxed text-faint">
                {t("The remote endpoint is stateless: every request carries the Bearer key, and the key's scopes and project allowlist apply to every tool call.")}
              </p>
                </div>
              </details>
            </section>

            {(keyFormOpen || newKey) && (
              <Modal open onClose={() => { setKeyFormOpen(false); setNewKey(null); }} title={newKey ? t("New key · {name}", { name: newKey.name }) : t("New key")} className="!top-[170px] max-w-[520px]" bare>
                <div data-testid="key-dialog">
                  <div className="flex h-12 items-center gap-1.5 pl-5 pr-2.5">
                    <h2 className="text-lead font-semibold text-text">{newKey ? t("New key · {name}", { name: newKey.name }) : t("New key")}</h2>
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
                        <span className="mb-1.5 block text-small text-muted">{t("Key name")}</span>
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
                        className="size-3.5 accent-[var(--color-text)]"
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
                        className="size-3.5 accent-[var(--color-text)]"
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

                  <div className="space-y-1 text-small text-muted">
                    <span className="block">{t("Expiry")}</span>
                    <Menu
                      width={140}
                      ariaLabel={t("Expiry")}
                      triggerClassName="inline-flex h-[28px] min-w-[92px] items-center justify-between gap-2 rounded-[7px] border border-border bg-bg px-2.5 text-small tabular-nums text-text transition-[color,background-color,border-color,scale] duration-120 ease-out hover:border-border-strong hover:bg-surface active:scale-[0.98]"
                      trigger={
                        <>
                          <span className="tabular-nums">{newKeyExpiry === "30" ? t("30 days") : newKeyExpiry === "90" ? t("90 days") : newKeyExpiry === "365" ? t("365 days") : t("Never expires")}</span>
                          <ChevronDown size={12} className="shrink-0 text-faint" aria-hidden />
                        </>
                      }
                    >
                      {(close) => (
                        <>
                          <MenuItem active={newKeyExpiry === "30"} onSelect={() => { setNewKeyExpiry("30"); close(); }}><span className="tabular-nums">{t("30 days")}</span></MenuItem>
                          <MenuItem active={newKeyExpiry === "90"} onSelect={() => { setNewKeyExpiry("90"); close(); }}><span className="tabular-nums">{t("90 days")}</span></MenuItem>
                          <MenuItem active={newKeyExpiry === "365"} onSelect={() => { setNewKeyExpiry("365"); close(); }}><span className="tabular-nums">{t("365 days")}</span></MenuItem>
                          {canCreatePermanentKey && (
                            <MenuItem active={newKeyExpiry === "never"} onSelect={() => { setNewKeyExpiry("never"); close(); }}>{t("Never expires")}</MenuItem>
                          )}
                        </>
                      )}
                    </Menu>
                  </div>
                </div>

                <fieldset className="space-y-1">
                  <legend className="text-small text-muted">{t("Projects")}</legend>
                  <label className="flex items-center gap-1.5 text-small text-text">
                    <input
                      type="radio"
                      name="new-key-projects"
                      className="size-3.5 accent-[var(--color-text)]"
                      checked={newKeyProjectMode === "all"}
                      onChange={() => setNewKeyProjectMode("all")}
                    />
                    {t("All projects")}
                  </label>
                  <label className="flex items-center gap-1.5 text-small text-text">
                    <input
                      type="radio"
                      name="new-key-projects"
                      className="size-3.5 accent-[var(--color-text)]"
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
                            className="size-3.5 accent-[var(--color-text)]"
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
          <div className="tacos-scrim-enter fixed inset-0 z-40 bg-[var(--color-scrim)]" onClick={closeDeleteDialog} />
          <div className="fixed inset-0 z-50 flex items-center justify-center px-4">
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="delete-workspace-title"
              className="tacos-dialog-enter w-[420px] max-w-[94vw] rounded-[14px] bg-bg p-5 shadow-[var(--shadow-dialog)]"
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
                className="mt-3 h-9 w-full rounded-[9px] border border-border-strong bg-bg px-3 text-body text-text outline-none placeholder:text-faint focus:border-danger"
              />
              {deleteError && <div className="mt-2 text-small text-danger">{t(deleteError)}</div>}
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={closeDeleteDialog}
                  disabled={busy}
                  className={SETTINGS_GHOST_BTN}
                >
                  {t("Cancel")}
                </button>
                <button
                  type="button"
                  onClick={() => void deleteWorkspaceNow()}
                  disabled={busy || deleteWord.trim() !== "confirmed"}
                  className="inline-flex h-[30px] items-center justify-center rounded-lg border border-danger px-3 text-small font-medium text-danger transition-[color,background-color,opacity,scale] duration-120 ease-out hover:bg-danger hover:text-white active:enabled:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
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
