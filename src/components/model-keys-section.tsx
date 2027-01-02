"use client";
import { safeAction } from "@/lib/ui/safe-action";
import { useConfirmation } from "@/components/ui/confirmation";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, ChevronDown, Download, Plus, RefreshCw, Search } from "lucide-react";
import {
  discoverModelEndpointModelsAction,
  findModelImportsAction,
  importModelEndpointsAction,
  listModelEndpointModelsAction,
  removeModelEndpointAction,
  saveEditModelAction,
  saveModelEndpointAction,
  testModelEndpointAction,
  testModelEndpointModelAction,
} from "@/app/ai-actions";
import type { ChannelTestView, ModelDiscoveryView, ModelEndpointView, ModelKeysView, ModelTestView } from "@/lib/ai-constants";
import type { ImportCandidate } from "@/lib/model-import";
import { LOCAL_PRESETS, SERVICE_PRESETS, type ModelPreset } from "@/lib/model-presets";
import { desktopRunner, type DesktopResult } from "@/components/runner-bridge";
import { useT } from "@/components/i18n-context";
import { Menu, MenuItem } from "@/components/menu";
import { SettingsField, SettingsGroup, SETTINGS_GHOST_BTN, SETTINGS_INPUT, SETTINGS_PRIMARY_BTN } from "@/components/settings-parts";

type SaveInput = { id?: string; label: string; baseUrl: string; key: string; models: string; anthropicUrl?: string };
type DraftProbeInput = { id?: string; baseUrl: string; key: string; anthropicUrl?: string };
type ModelProbeInput = DraftProbeInput & { model: string };
type ImportResult = { view: ModelKeysView; failed: { ref: string; error: string }[] };

const NON_CHAT_MODEL_RE =
  /(^|[/:_-])(embedding|embed|bge|e5-|text-similarity|whisper|tts|speech|transcribe|audio-preview|realtime|dall-e|gpt-image|imagen|flux|stable-diffusion|sdxl|cogview|wanx|midjourney|sora|veo|seedance|moderation|omni-moderation|rerank|babbage-002|davinci-002)($|[/:_.-])/i;

const SPECIALIZED_CHAT_MODEL_RE =
  /(^|[/:_-])(auto-review|review|reviewer|reserve|reserved|canary|shadow|internal|eval|judge|guard|shield|classifier|classify|router|deep-research)($|[/:_.-])/i;

const DESKTOP_RELEASES_URL = "https://github.com/Lin-Yuying/TaCos/releases/latest";

function isNonChatModel(model: string): boolean {
  return NON_CHAT_MODEL_RE.test(model.trim());
}

function isSpecializedChatModel(model: string): boolean {
  return SPECIALIZED_CHAT_MODEL_RE.test(model.trim());
}

function isAnthropicHostUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "https:" && parsed.hostname === "api.anthropic.com";
  } catch {
    return false;
  }
}

// Connected to a server, keys live in a file on this computer and the page reaches them through
// the desktop app. They never pass through the server. Null operations: this desktop app is too old.
function keyStore(workspaceId: string, serverMode: boolean) {
  if (!serverMode) {
    return {
      save: (input: SaveInput) => saveModelEndpointAction(workspaceId, input),
      remove: (id: string) => removeModelEndpointAction(workspaceId, id),
      setEditModel: (id: string, model: string) => saveEditModelAction(workspaceId, id, model),
      test: (id: string) => testModelEndpointAction(workspaceId, id),
      models: (id: string) => listModelEndpointModelsAction(workspaceId, id),
      discoverModels: (input: DraftProbeInput) => discoverModelEndpointModelsAction(workspaceId, input),
      testModel: (input: ModelProbeInput) => testModelEndpointModelAction(workspaceId, input),
      findImports: () => findModelImportsAction(workspaceId),
      importKeys: (refs: string[]) => importModelEndpointsAction(workspaceId, refs),
    };
  }
  const missing = <T,>(): Promise<DesktopResult<T>> =>
    Promise.resolve({ ok: false, error: "Open TaCos on your own computer to change them." });
  const keys = desktopRunner()?.keys;
  return {
    save: (input: SaveInput) => (keys ? keys.save(input) : missing<{ view: ModelKeysView; verified: boolean }>()),
    remove: (id: string) => (keys ? keys.remove(id) : missing<ModelKeysView>()),
    setEditModel: (id: string, model: string) => (keys ? keys.setEditModel(id, model) : missing<ModelKeysView>()),
    test: keys?.test ?? null,
    models: keys?.models ?? null,
    discoverModels: keys?.discoverModels ?? null,
    testModel: keys?.testModel ?? null,
    findImports: keys?.findImports ?? null,
    importKeys: keys?.importKeys ?? null,
  };
}

/**
 * The viewer's APIs: on a server they come from the desktop app, which a server render cannot ask.
 * `onThisComputer` is null until the page has asked.
 */
export function useModelKeysView(initial: ModelKeysView, serverMode: boolean) {
  const [view, setView] = useState(initial);
  const [onThisComputer, setOnThisComputer] = useState<boolean | null>(serverMode ? null : true);
  useEffect(() => {
    if (!serverMode) return;
    const keys = desktopRunner()?.keys;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the desktop bridge exists only in the browser
    setOnThisComputer(Boolean(keys));
    if (!keys) return;
    void keys.list().then((result) => {
      if (result.ok) setView(result.data);
    });
  }, [serverMode]);
  return { view, setView, onThisComputer };
}

/** Which harnesses can spend this API: Claude Code only on Anthropic format; Anthropic official API is Claude Code only. */
export function harnessesFor(
  endpoint: Pick<ModelEndpointView, "anthropic"> & Partial<Pick<ModelEndpointView, "baseUrl" | "lastTest">>
): string[] {
  const anthropicOnly =
    isAnthropicHostUrl(endpoint.baseUrl) ||
    Boolean(endpoint.lastTest?.openai && !endpoint.lastTest.openai.ok && endpoint.lastTest.anthropic?.ok);
  if (anthropicOnly) return ["Claude Code"];
  const openaiOnly = Boolean(endpoint.lastTest?.openai?.ok && endpoint.lastTest.anthropic && !endpoint.lastTest.anthropic.ok);
  if (openaiOnly) return ["Codex", "Pi", "OpenCode", "WorkBuddy"];
  return ["Codex", "Pi", "OpenCode", "WorkBuddy", ...(endpoint.anthropic ? ["Claude Code"] : [])];
}

/** Same rule as the server's: a model server on this computer may have no key. */
function localAddress(url: string): boolean {
  try {
    const host = new URL(url.trim()).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.startsWith("127.");
  } catch {
    return false;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function formatProbeError(t: ReturnType<typeof useT>, raw: string): string {
  if (!raw) return "";
  const exact = t(raw);
  if (exact !== raw) return exact;

  const modelMatch = /^Model "([^"]+)" is unavailable on this API(?: \((.+)\))?$/.exec(raw);
  if (modelMatch) {
    const base = t('Model "{model}" is unavailable on this API', { model: modelMatch[1] });
    return modelMatch[2] ? `${base}（${modelMatch[2]}）` : base;
  }

  const serverMatch = /^The service returned a server error \(HTTP (\d+)\)(?: \((.+)\))?$/.exec(raw);
  if (serverMatch) {
    const base = t("The service returned a server error (HTTP {status})", { status: serverMatch[1] });
    return serverMatch[2] ? `${base}（${serverMatch[2]}）` : base;
  }

  const httpMatch = /^API error \(HTTP (\d+)\)(?:: (.+))?$/.exec(raw);
  if (httpMatch) {
    const base = t("API error (HTTP {status})", { status: httpMatch[1] });
    return httpMatch[2] ? `${base}：${httpMatch[2]}` : base;
  }

  const parenMatch = /^(.+?) \((.+)\)$/.exec(raw);
  if (parenMatch) {
    const head = t(parenMatch[1]);
    if (head !== parenMatch[1]) return `${head}（${parenMatch[2]}）`;
  }

  return raw;
}

type Form = {
  id: string | null;
  preset: ModelPreset | null;
  label: string;
  baseUrl: string;
  anthropicUrl: string;
  key: string;
  models: string[];
  extra: string;
  local: boolean;
};

const EMPTY_FORM: Form = {
  id: null,
  preset: null,
  label: "",
  baseUrl: "",
  anthropicUrl: "",
  key: "",
  models: [],
  extra: "",
  local: false,
};

function shortTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const min = String(date.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${min}`;
}

function ChannelBadge({
  name,
  result,
  t,
}: {
  name: string;
  result: ChannelTestView;
  t: ReturnType<typeof useT>;
}) {
  if (result.ok) {
    return (
      <span className="inline-flex items-center gap-1 text-caption tabular-nums text-muted">
        <i className="inline-block size-[6px] rounded-full bg-[#4cb782]" aria-hidden />
        <span>{name}</span>
        {result.ms !== null && <span className="whitespace-nowrap text-faint">{result.ms}{"\u00A0"}ms</span>}
        {result.model && <span className="max-w-[160px] truncate font-mono text-faint">({result.model})</span>}
      </span>
    );
  }
  return (
    <span className="inline-flex min-w-0 items-center gap-1 text-caption text-danger" title={formatProbeError(t, result.message)}>
      <i className="inline-block size-[6px] shrink-0 rounded-full bg-danger" aria-hidden />
      <span className="shrink-0">{name}</span>
      <span className="truncate">{formatProbeError(t, result.message)}</span>
    </span>
  );
}

/** design: Settings › Model API. A list of the viewer's APIs; Add opens services to pick from. */
export function ModelKeysSection({
  workspaceId,
  keys,
  serverMode = false,
  addIntent = null,
  onBackToHarness,
  onChanged,
}: {
  workspaceId: string;
  /** From useModelKeysView, shared with the Harness page so both show the same APIs. */
  keys: ReturnType<typeof useModelKeysView>;
  serverMode?: boolean;
  /** When jumped from Harness ("Add API"), opens the preset picker with a contextual hint. */
  addIntent?: { forLabel: string; nonce: number } | null;
  onBackToHarness?: () => void;
  onChanged?: () => void;
}) {
  const t = useT();
  const { confirm, dialog } = useConfirmation();
  const router = useRouter();
  const { view, setView, onThisComputer } = keys;
  // "list": the APIs. "pick": choosing a service to add. "form": adding or changing one. "import".
  const [mode, setMode] = useState<"list" | "pick" | "form" | "import">("list");
  useEffect(() => {
    if (!addIntent) return;
    setMode("pick");
    setError(null);
    setNotice(null);
  }, [addIntent?.nonce]);
  const [form, setForm] = useState<Form>(EMPTY_FORM);
  // Every model the service offers, read on demand while adding or changing an API.
  const [offered, setOffered] = useState<string[] | null>(null);
  const [discoveryInfo, setDiscoveryInfo] = useState<ModelDiscoveryView | null>(null);
  const [modelSearch, setModelSearch] = useState("");
  const [desktopUpdateHint, setDesktopUpdateHint] = useState<string | null>(null);
  const [checkingDesktopUpdate, setCheckingDesktopUpdate] = useState(false);
  const [onlySelected, setOnlySelected] = useState(false);
  const [modelTests, setModelTests] = useState<Record<string, ModelTestView>>({});
  const [candidates, setCandidates] = useState<ImportCandidate[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: "ok" | "warn" } | null>(null);
  const store = useMemo(() => keyStore(workspaceId, serverMode), [workspaceId, serverMode]);

  function begin(next: typeof mode) {
    setMode(next);
    setError(null);
    setNotice(null);
  }

  function resetModelUi() {
    setOffered(null);
    setDiscoveryInfo(null);
    setModelSearch("");
    setOnlySelected(false);
    setModelTests({});
  }

  function pickPreset(preset: ModelPreset | null) {
    setForm({
      ...EMPTY_FORM,
      preset,
      label: preset?.label ?? "",
      baseUrl: preset?.baseUrl ?? "",
      anthropicUrl: preset?.anthropicUrl ?? "",
      local: Boolean(preset?.local),
    });
    resetModelUi();
    begin("form");
  }

  function change(endpoint: ModelEndpointView) {
    setForm({
      ...EMPTY_FORM,
      id: endpoint.id,
      label: endpoint.label,
      baseUrl: endpoint.baseUrl,
      anthropicUrl: endpoint.anthropicUrl,
      models: endpoint.models,
      local: endpoint.local,
    });
    resetModelUi();
    begin("form");
  }

  function addManualModels() {
    const names = form.extra.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    if (names.length === 0) return;
    setForm((old) => ({
      ...old,
      models: [...new Set([...old.models, ...names])],
      extra: "",
    }));
    setOffered((old) => (old ? [...new Set([...old, ...names])] : old));
    setError(null);
  }

  async function save() {
    if (busy) return;
    const models = [...new Set([...form.models, ...form.extra.split(/[\s,]+/).filter(Boolean)])];
    // Changing an API keeps at least one model; a new one reads them from the service.
    if (form.id && models.length === 0) {
      setError("Pick at least one model.");
      return;
    }
    setBusy("save");
    setError(null);
    const result = await safeAction(async () =>
      store.save({
        id: form.id ?? undefined,
        label: form.label,
        baseUrl: form.baseUrl,
        anthropicUrl: form.anthropicUrl,
        key: form.key,
        models: models.join(", "),
      })
    );
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setView(result.data.view);
    begin("list");
    const isUnverified = !result.data.verified && !(!form.key.trim() && form.id);
    setNotice({
      tone: isUnverified ? "warn" : "ok",
      text: result.data.verified
        ? store.test
          ? t("Saved. Click Test to verify real model responses.")
          : t("Saved. Update the desktop app to test real model responses.")
        : !form.key.trim() && form.id
          ? t("Saved.")
          : serverMode
            ? t("Saved, not verified: the API could not be reached from this computer.")
            : t("Saved, not verified: the API could not be reached from this server."),
    });
    onChanged?.();
    router.refresh();
  }

  async function readOffered() {
    if (busy || !form.baseUrl.trim()) return;
    setBusy("models");
    setError(null);
    setDiscoveryInfo(null);
    if (store.discoverModels) {
      const result = await safeAction(async () =>
        store.discoverModels!({
          id: form.id ?? undefined,
          baseUrl: form.baseUrl,
          anthropicUrl: form.anthropicUrl,
          key: form.key,
        })
      );
      setBusy(null);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const data = result.data;
      setDiscoveryInfo(data);
      if (data.models.length > 0) {
        setOffered(data.models);
        // When adding a brand-new API with nothing ticked yet, pre-tick up to 5 general chat models.
        if (!form.id && form.models.length === 0) {
          const generalChatModels = data.models.filter((m) => !isNonChatModel(m) && !isSpecializedChatModel(m));
          const chatModels = data.models.filter((m) => !isNonChatModel(m));
          const preferred = generalChatModels.length > 0 ? generalChatModels : chatModels.length > 0 ? chatModels : data.models;
          const initialPick = preferred.slice(0, 5);
          setForm((old) => (old.models.length === 0 ? { ...old, models: initialPick } : old));
        }
      }
      return;
    }
    if (!form.id || !store.models) {
      setBusy(null);
      return;
    }
    const result = await safeAction(async () => store.models!(form.id!));
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setOffered(result.data);
  }

  async function testOneModel(model: string) {
    if (!store.testModel || busy || !form.baseUrl.trim()) return;
    setBusy(`model:${model}`);
    setError(null);
    const result = await safeAction(async () =>
      store.testModel!({
        id: form.id ?? undefined,
        baseUrl: form.baseUrl,
        anthropicUrl: form.anthropicUrl,
        key: form.key,
        model,
      })
    );
    setBusy(null);
    if (!result.ok) {
      setModelTests((old) => ({
        ...old,
        [model]: { model, ok: false, ms: null, message: result.error },
      }));
      return;
    }
    setModelTests((old) => ({ ...old, [model]: result.data }));
  }

  async function testSelectedModels() {
    if (!store.testModel || busy || !form.baseUrl.trim()) return;
    const targets = form.models.slice(0, 5);
    if (targets.length === 0) return;
    setBusy("models-batch");
    setError(null);
    for (const model of targets) {
      const result = await safeAction(async () =>
        store.testModel!({
          id: form.id ?? undefined,
          baseUrl: form.baseUrl,
          anthropicUrl: form.anthropicUrl,
          key: form.key,
          model,
        })
      );
      setModelTests((old) => ({
        ...old,
        [model]: result.ok ? result.data : { model, ok: false, ms: null, message: result.error },
      }));
    }
    setBusy(null);
  }

  async function test(endpoint: ModelEndpointView) {
    if (!store.test || busy) return;
    setBusy(`test:${endpoint.id}`);
    setError(null);
    setNotice(null);
    const result = await safeAction(async () => store.test!(endpoint.id));
    setBusy(null);
    if (!result.ok) setError(result.error);
    else setView(result.data);
  }

  async function remove(endpoint: ModelEndpointView) {
    if (busy || !(await confirm(t("Delete {name} and its key?", { name: endpoint.label })))) return;
    setBusy(`remove:${endpoint.id}`);
    setError(null);
    setNotice(null);
    const result = await safeAction(async () => store.remove(endpoint.id));
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setView(result.data);
    onChanged?.();
    router.refresh();
  }

  async function pickEditModel(id: string, model: string) {
    setBusy("edit-model");
    setError(null);
    setNotice(null);
    const result = await safeAction(async () => store.setEditModel(id, model));
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setView(result.data);
    router.refresh();
  }

  async function openImport() {
    if (!store.findImports) return;
    begin("import");
    setCandidates(null);
    setPicked([]);
    const result = await safeAction(async () => store.findImports!());
    if (!result.ok) {
      setError(result.error);
      setCandidates([]);
      return;
    }
    setCandidates(result.data);
    setPicked(result.data.filter((candidate) => !candidate.missingKey && !added(candidate)).map((candidate) => candidate.ref));
  }

  function added(candidate: ImportCandidate): boolean {
    return view.endpoints.some((endpoint) => endpoint.baseUrl === candidate.baseUrl.replace(/\/+$/, "") && endpoint.anthropicUrl === candidate.anthropicUrl);
  }

  async function runImport() {
    if (!store.importKeys || busy || picked.length === 0) return;
    setBusy("import");
    setError(null);
    const result = (await safeAction(async () => store.importKeys!(picked))) as DesktopResult<ImportResult>;
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setView(result.data.view);
    const failed = result.data.failed;
    if (failed.length > 0) {
      const names = failed.map((item) => candidates?.find((candidate) => candidate.ref === item.ref)?.label ?? item.ref);
      setError(t("Could not import: {names}. {reason}", { names: names.join(", "), reason: formatProbeError(t, failed[0].error) }));
    } else {
      setNotice({ tone: "ok", text: t("{count} imported.", { count: picked.length }) });
    }
    setMode("list");
    onChanged?.();
    router.refresh();
  }

  const intro = serverMode
    ? t("Your own APIs, for you only: each member adds their own. They are saved on this computer, in a file only your account can read, not encrypted, and never sent to the server.")
    : t("Your own APIs, for you only: each member adds their own. Other members cannot see or use them. Keys are stored encrypted and never reach the browser.");

  if (onThisComputer !== true) {
    return (
      <SettingsGroup title={t("Your APIs")} padded>{dialog}
        <p className="text-small leading-relaxed text-faint" data-testid="model-keys-settings">
          {t("Your APIs stay on your own computer. Open the TaCos desktop app to add or change them.")}
        </p>
      </SettingsGroup>
    );
  }

  const status = error ? (
    <span role="alert" className="text-small text-danger">{formatProbeError(t, error)}</span>
  ) : notice ? (
    <span className={`text-small ${notice.tone === "warn" ? "text-[#b45309]" : "text-[#17694a]"}`}>{notice.text}</span>
  ) : null;

  const returnBanner = addIntent && onBackToHarness ? (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface px-3.5 py-2 text-small">
      <span className="text-text">{t("Adding an API for {name}", { name: addIntent.forLabel })}</span>
      <button type="button" onClick={onBackToHarness} className="font-medium text-muted underline hover:text-text">
        {t("Back to Harness")}
      </button>
    </div>
  ) : null;

  const outdatedDesktop = serverMode && (!store.test || !store.discoverModels || !store.testModel);
  async function checkDesktopUpdate() {
    const appUpdate = typeof window !== "undefined" ? window.tacosDesktop?.appUpdate : undefined;
    if (!appUpdate?.check || checkingDesktopUpdate) return;
    setCheckingDesktopUpdate(true);
    setDesktopUpdateHint(null);
    try {
      const result = await appUpdate.check();
      if (!result?.ok || result.status?.state === "error") {
        setDesktopUpdateHint(t("Automatic update failed — use Download latest to install over the existing app."));
      } else if (result.status?.availableVersion) {
        setDesktopUpdateHint(t("Version {version} is available — click the update badge in the top bar.", { version: result.status.availableVersion }));
      } else {
        setDesktopUpdateHint(t("Update check started. If nothing appears, use Download latest."));
      }
    } catch {
      setDesktopUpdateHint(t("Automatic update failed — use Download latest to install over the existing app."));
    } finally {
      setCheckingDesktopUpdate(false);
    }
  }

  const desktopUpdateBanner = outdatedDesktop ? (
    <div
      data-testid="model-keys-desktop-update-banner"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-update-border bg-update-bg px-3.5 py-2.5 text-small"
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="font-medium text-update-text">
          {t("Your desktop app is an older version")}
        </p>
        <p className="leading-relaxed text-muted">
          {t("Update the desktop app to test real model responses and fetch model lists before saving.")}
        </p>
        {desktopUpdateHint && <p className="text-caption text-update-text">{desktopUpdateHint}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {typeof window !== "undefined" && window.tacosDesktop?.appUpdate?.check && (
          <button
            type="button"
            disabled={checkingDesktopUpdate}
            onClick={() => void checkDesktopUpdate()}
            className={SETTINGS_GHOST_BTN}
          >
            {checkingDesktopUpdate ? t("Checking…") : t("Check for app update")}
          </button>
        )}
        <a
          href={DESKTOP_RELEASES_URL}
          target="_blank"
          rel="noreferrer"
          className={`${SETTINGS_GHOST_BTN} inline-flex items-center gap-1`}
        >
          {t("Download latest")}
          <ArrowUpRight size={13} aria-hidden />
        </a>
      </div>
    </div>
  ) : null;

  if (mode === "pick") {
    const tile = (preset: ModelPreset | null) => {
      const sub = preset ? hostOf(preset.baseUrl) : t("Any OpenAI- or Anthropic-format address");
      return (
        <button key={preset?.id ?? "custom"} type="button" onClick={() => pickPreset(preset)} data-testid={`model-preset-${preset?.id ?? "custom"}`}
          className="flex min-h-[56px] min-w-0 flex-col items-start justify-center overflow-hidden rounded-lg border border-border bg-bg px-3 py-2 text-left transition-[background-color,border-color,scale] duration-120 ease-out hover:border-border-strong hover:bg-active active:scale-[0.98]">
          <span className="w-full truncate text-body font-medium text-text">{preset ? preset.label : t("Custom")}</span>
          <span title={sub} className="mt-0.5 w-full truncate text-small text-faint">{sub}</span>
        </button>
      );
    };
    return (
      <div data-testid="model-keys-settings">{dialog}{returnBanner}
        <SettingsGroup title={t("Add API")} padded action={
          store.findImports ? <button type="button" onClick={() => void openImport()} className={SETTINGS_GHOST_BTN} data-testid="model-import-open"><Download />{t("Import from Claude Code or Codex")}</button> : undefined
        }>
          <div className="space-y-4" data-testid="model-preset-picker">
            <div>
              <div className="mb-2 text-small text-faint">{t("Services")}</div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">{SERVICE_PRESETS.map(tile)}</div>
            </div>
            <div>
              <div className="mb-2 text-small text-faint">{t("On this computer")}</div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">{LOCAL_PRESETS.map(tile)}{tile(null)}</div>
            </div>
            <div className="flex justify-end">
              <button type="button" onClick={() => begin("list")} className={SETTINGS_GHOST_BTN}>{t("Cancel")}</button>
            </div>
          </div>
        </SettingsGroup>
      </div>
    );
  }

  if (mode === "import") {
    return (
      <div data-testid="model-keys-settings">{dialog}
        <SettingsGroup title={t("Import from Claude Code or Codex")} padded>
          <div data-testid="model-import">
            <p className="mb-3 text-small leading-relaxed text-faint">
              {t("TaCos reads ~/.claude/settings.json, ~/.codex/config.toml and ~/.codex/auth.json on this computer. It does not change them.")}
            </p>
            {candidates === null ? (
              <p className="text-small text-faint">{t("Reading…")}</p>
            ) : candidates.length === 0 ? (
              <p className="text-small text-faint">{t("No APIs found in Claude Code or Codex on this computer.")}</p>
            ) : (
              <div className="mb-3 space-y-0.5">
                {candidates.map((candidate) => {
                  const already = added(candidate);
                  const disabled = already || candidate.missingKey;
                  return (
                    <label key={candidate.ref} className={`flex items-center gap-3 rounded-[9px] px-2.5 py-2.5 transition-colors ${disabled ? "opacity-60" : "cursor-pointer hover:bg-surface"}`} data-testid="model-import-row">
                      <input type="checkbox" disabled={disabled} checked={picked.includes(candidate.ref)}
                        onChange={(event) => setPicked((old) => event.target.checked ? [...old, candidate.ref] : old.filter((ref) => ref !== candidate.ref))} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-body text-text">{candidate.label} <span className="text-meta text-faint">· {candidate.source === "claude" ? "Claude Code" : "Codex"}</span></span>
                        <span className="mt-0.5 block truncate text-meta text-faint">
                          {hostOf(candidate.anthropicUrl || candidate.baseUrl)}
                          {candidate.keyHint && <> · <span className="font-mono">{candidate.keyHint}</span></>}
                          {already ? ` · ${t("Already added")}` : candidate.missingKey ? ` · ${t("No key found: Codex reads it from an environment variable. Add this API by hand.")}` : ""}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
            <div className="flex items-center gap-2">
              {status}
              <span className="flex-1" />
              <button type="button" onClick={() => begin("pick")} disabled={busy === "import"} className={SETTINGS_GHOST_BTN}>{t("Back")}</button>
              <button type="button" onClick={() => void runImport()} disabled={busy === "import" || picked.length === 0} className={SETTINGS_PRIMARY_BTN} data-testid="model-import-run">
                {busy === "import" ? t("Importing…") : t("Import {count}", { count: picked.length })}
              </button>
            </div>
          </div>
        </SettingsGroup>
      </div>
    );
  }

  if (mode === "form") {
    const preset = form.preset;
    const offeredSet = offered ? new Set(offered) : null;
    const staleSelected = offeredSet ? form.models.filter((m) => !offeredSet.has(m)) : [];
    const listed = [...new Set([...form.models, ...(offered ?? [])])];
    const query = modelSearch.trim().toLowerCase();
    const visibleModels = listed.filter((model) => {
      if (onlySelected && !form.models.includes(model)) return false;
      if (query && !model.toLowerCase().includes(query)) return false;
      return true;
    });
    const canProbe = Boolean(form.baseUrl.trim()) && (Boolean(form.id) || localAddress(form.baseUrl) || Boolean(form.key.trim()));
    const canFetch = Boolean(store.discoverModels || (form.id && store.models)) && canProbe;

    return (
      <div data-testid="model-keys-settings">{dialog}
        <SettingsGroup title={form.id ? t("Change {name}", { name: form.label }) : preset ? t("Add {name}", { name: preset.label }) : t("Add API")} padded>
          <div data-testid="model-endpoint-form">
            <SettingsField label={t("Name")} htmlFor="model-keys-label">
              <input id="model-keys-label" value={form.label} onChange={(event) => setForm({ ...form, label: event.target.value })}
                placeholder={t("Leave blank to use the address")} className={SETTINGS_INPUT} />
            </SettingsField>
            <SettingsField label={t("OpenAI-format address")} htmlFor="model-keys-base-url">
              <input id="model-keys-base-url" spellCheck={false} value={form.baseUrl} onChange={(event) => setForm({ ...form, baseUrl: event.target.value })}
                placeholder="https://api.example.com/v1" className={`${SETTINGS_INPUT} font-mono !text-small`} />
            </SettingsField>
            <SettingsField label={t("Anthropic-format address")} htmlFor="model-keys-anthropic-url">
              <input id="model-keys-anthropic-url" spellCheck={false} value={form.anthropicUrl} onChange={(event) => setForm({ ...form, anthropicUrl: event.target.value })}
                placeholder={t("Optional. Claude Code runs on this address.")} className={`${SETTINGS_INPUT} font-mono !text-small`} />
            </SettingsField>
            {!form.preset?.local && (
              <SettingsField label={t("API key")} htmlFor="model-keys-key">
                <span className="flex w-full items-center gap-2">
                  <input id="model-keys-key" type="password" autoComplete="new-password" spellCheck={false} value={form.key} onChange={(event) => setForm({ ...form, key: event.target.value })}
                    placeholder={form.id ? t("Leave blank to keep the saved one") : localAddress(form.baseUrl) ? t("Optional for a server on this computer") : ""} className={`${SETTINGS_INPUT} font-mono !text-small`} />
                  {preset?.keyUrl && (
                    <a href={preset.keyUrl} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 text-small text-muted hover:text-text" data-testid="model-key-link">
                      {t("Get a key")}<ArrowUpRight size={13} aria-hidden />
                    </a>
                  )}
                </span>
              </SettingsField>
            )}
            {form.preset?.local && <p className="mb-3 text-small text-faint">{t("A model server on this computer needs no key. Start it before saving.")}</p>}
            {preset?.note && <p className="mb-3 text-small leading-relaxed text-faint">{t(preset.note)}</p>}

            <SettingsField label={t("Models")} align="start">
              <div className="w-full space-y-2.5" data-testid="model-endpoint-models">
                <div className="flex flex-wrap items-center gap-2">
                  {Boolean(store.discoverModels || (form.id && store.models)) && (
                    <button
                      type="button"
                      onClick={() => void readOffered()}
                      disabled={Boolean(busy) || !canFetch}
                      className={SETTINGS_GHOST_BTN}
                      data-testid="model-endpoint-read-models"
                    >
                      <RefreshCw className={busy === "models" ? "animate-spin" : ""} aria-hidden />
                      {busy === "models" ? t("Fetching models…") : t("Fetch models")}
                    </button>
                  )}
                  {store.testModel && form.models.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void testSelectedModels()}
                      disabled={Boolean(busy) || !canProbe}
                      className={SETTINGS_GHOST_BTN}
                      data-testid="model-endpoint-test-selected"
                    >
                      {busy === "models-batch" ? t("Testing…") : t("Test selected")}
                    </button>
                  )}
                  {staleSelected.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setForm((old) => ({
                          ...old,
                          models: old.models.filter((m) => offeredSet!.has(m)),
                        }))
                      }
                      disabled={Boolean(busy)}
                      className="inline-flex h-[30px] items-center gap-1 rounded-lg border border-[#d97706]/40 bg-[#d97706]/5 px-2.5 text-small text-[#b45309] transition-colors hover:bg-[#d97706]/10 disabled:opacity-40"
                      data-testid="model-endpoint-remove-stale"
                    >
                      {t("Remove unavailable ({count})", { count: staleSelected.length })}
                    </button>
                  )}
                  {listed.length > 0 && (
                    <span className="ml-auto text-caption tabular-nums text-faint">
                      {t("{selected} of {total} selected", { selected: form.models.length, total: listed.length })}
                    </span>
                  )}
                </div>

                {discoveryInfo && (discoveryInfo.message || discoveryInfo.suggestedBaseUrl) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-small">
                    <span className={discoveryInfo.listed ? "text-muted" : "text-danger"}>
                      {discoveryInfo.message
                        ? formatProbeError(t, discoveryInfo.message)
                        : t("Models were found at {url}.", { url: discoveryInfo.suggestedBaseUrl ?? "" })}
                    </span>
                    {discoveryInfo.suggestedBaseUrl && discoveryInfo.suggestedBaseUrl !== form.baseUrl.trim() && (
                      <button
                        type="button"
                        onClick={() => setForm((old) => ({ ...old, baseUrl: discoveryInfo.suggestedBaseUrl! }))}
                        className="shrink-0 font-medium text-text underline hover:opacity-80"
                      >
                        {t("Use {url}", { url: discoveryInfo.suggestedBaseUrl })}
                      </button>
                    )}
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <input
                    aria-label={t("Add a model by name")}
                    spellCheck={false}
                    value={form.extra}
                    onChange={(event) => setForm({ ...form, extra: event.target.value })}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        addManualModels();
                      }
                    }}
                    placeholder={t("Add a model by name")}
                    className={`${SETTINGS_INPUT} font-mono !text-small`}
                  />
                  <button
                    type="button"
                    onClick={addManualModels}
                    disabled={!form.extra.trim()}
                    className={SETTINGS_GHOST_BTN}
                    data-testid="model-endpoint-add-manual"
                  >
                    {t("Add")}
                  </button>
                </div>

                {listed.length > 0 ? (
                  <div className="overflow-hidden rounded-lg border border-border bg-bg">
                    {listed.length > 5 && (
                      <div className="flex items-center gap-1.5 border-b border-border-soft bg-surface px-2.5 py-1.5">
                        <span className="relative flex min-w-0 flex-1 items-center">
                          <Search size={13} className="pointer-events-none absolute left-2 text-faint" aria-hidden />
                          <input
                            value={modelSearch}
                            onChange={(event) => setModelSearch(event.target.value)}
                            placeholder={t("Filter models…")}
                            data-testid="model-endpoint-search"
                            className="h-7 w-full min-w-0 rounded-md border border-border bg-bg pl-7 pr-2 text-small text-text placeholder:text-faint focus:border-border-strong focus:outline-none"
                          />
                        </span>
                        <button
                          type="button"
                          onClick={() => setOnlySelected((v) => !v)}
                          className={`h-7 shrink-0 whitespace-nowrap rounded-md px-1.5 text-caption transition-colors ${onlySelected ? "bg-active font-medium text-text" : "text-muted hover:bg-active hover:text-text"}`}
                        >
                          {t("Selected only")}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setForm((old) => ({
                              ...old,
                              models: [...new Set([...old.models, ...visibleModels.filter((m) => !isNonChatModel(m))])],
                            }))
                          }
                          className="h-7 shrink-0 whitespace-nowrap rounded-md px-1.5 text-caption text-muted transition-colors hover:bg-active hover:text-text"
                        >
                          {t("Select shown")}
                        </button>
                        {form.models.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setForm((old) => ({ ...old, models: [] }))}
                            className="h-7 shrink-0 whitespace-nowrap rounded-md px-1.5 text-caption text-muted transition-colors hover:bg-active hover:text-text"
                          >
                            {t("Clear")}
                          </button>
                        )}
                      </div>
                    )}
                    <div className="max-h-[260px] space-y-0.5 overflow-y-auto p-1.5">
                      {visibleModels.length === 0 ? (
                        <p className="px-2 py-3 text-small text-faint">{t("No models match this filter.")}</p>
                      ) : (
                        visibleModels.map((model) => {
                          const testResult = modelTests[model];
                          const testingThis = busy === `model:${model}`;
                          const nonChat = isNonChatModel(model);
                          const stale = Boolean(offeredSet && !offeredSet.has(model));
                          return (
                            <div key={model} className="rounded-md px-1.5 py-1.5 transition-colors hover:bg-surface">
                              <div className="flex items-center gap-2">
                                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                                  <input
                                    type="checkbox"
                                    className="size-3.5 accent-[var(--color-text)]"
                                    checked={form.models.includes(model)}
                                    onChange={(event) =>
                                      setForm({
                                        ...form,
                                        models: event.target.checked
                                          ? [...form.models, model]
                                          : form.models.filter((name) => name !== model),
                                      })
                                    }
                                  />
                                  <span className={`truncate font-mono text-small ${stale ? "text-muted line-through" : "text-text"}`} title={model}>{model}</span>
                                  {stale && (
                                    <span className="shrink-0 rounded bg-[#d97706]/10 px-1.5 py-0.5 text-caption text-[#b45309]">
                                      {t("Not listed")}
                                    </span>
                                  )}
                                  {nonChat && (
                                    <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 text-caption text-faint">
                                      {t("Non-chat")}
                                    </span>
                                  )}
                                </label>
                                {testResult && (
                                  testResult.ok ? (
                                    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-caption tabular-nums text-[#17694a]" data-testid="model-test-badge">
                                      <i className="inline-block size-[6px] rounded-full bg-[#4cb782]" aria-hidden />
                                      {testResult.ms !== null ? `${testResult.ms}\u00A0ms` : t("OK")}
                                    </span>
                                  ) : (
                                    <span className="inline-flex shrink-0 items-center gap-1 text-caption text-danger" data-testid="model-test-badge">
                                      <i className="inline-block size-[6px] rounded-full bg-danger" aria-hidden />
                                      {t("Failed")}
                                    </span>
                                  )
                                )}
                                {store.testModel && (
                                  <button
                                    type="button"
                                    onClick={() => void testOneModel(model)}
                                    disabled={Boolean(busy) || !canProbe}
                                    data-testid="model-endpoint-test-model"
                                    className="h-6 shrink-0 rounded-md border border-border bg-bg px-2 text-caption text-muted transition-[color,background-color,scale] duration-120 ease-out hover:bg-active hover:text-text active:enabled:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
                                  >
                                    {testingThis ? t("Testing…") : t("Test")}
                                  </button>
                                )}
                              </div>
                              {testResult && !testResult.ok && testResult.message && (
                                <p className="mt-1 pl-6 text-caption leading-snug text-danger" data-testid="model-test-error">
                                  {formatProbeError(t, testResult.message)}
                                </p>
                              )}
                              {testResult && testResult.ok && testResult.openai && testResult.anthropic && (!testResult.openai.ok || !testResult.anthropic.ok) && (
                                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-6">
                                  <ChannelBadge name="OpenAI" result={testResult.openai} t={t} />
                                  <ChannelBadge name="Anthropic" result={testResult.anthropic} t={t} />
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="text-small leading-relaxed text-faint">
                    {t("Click Fetch models to read what this API offers, or add a model name manually and test it before saving.")}
                  </p>
                )}

                <p className="text-small text-faint">{t("Ticked models appear in the harnesses' model menus.")}</p>
              </div>
            </SettingsField>

            <div className="flex items-center gap-2 pt-1">
              {status}
              <span className="flex-1" />
              <button type="button" onClick={() => begin(form.id ? "list" : "pick")} disabled={busy === "save"} className={SETTINGS_GHOST_BTN}>{form.id ? t("Cancel") : t("Back")}</button>
              <button type="button" onClick={() => void save()} disabled={Boolean(busy) || !form.baseUrl.trim() || (!form.id && !localAddress(form.baseUrl) && !form.key.trim())} className={SETTINGS_PRIMARY_BTN}>
                {busy === "save" ? t("Saving…") : t("Save")}
              </button>
            </div>
          </div>
        </SettingsGroup>
      </div>
    );
  }

  const editEndpoints = view.endpoints.filter((endpoint) => !isAnthropicHostUrl(endpoint.baseUrl));
  const currentEditEndpoint = editEndpoints.find((endpoint) => endpoint.id === view.editProvider);
  const currentEditLabel =
    currentEditEndpoint && view.editModel
      ? `${currentEditEndpoint.label} · ${view.editModel}`
      : editEndpoints.length === 0
        ? t("Needs an OpenAI-compatible API")
        : t("Select a model");

  return (
    <div className="space-y-8" data-testid="model-keys-settings">{dialog}{returnBanner}{desktopUpdateBanner}
      <SettingsGroup title={t("Your APIs")} action={
        <button type="button" onClick={() => begin("pick")} className={SETTINGS_PRIMARY_BTN} data-testid="model-endpoint-add"><Plus />{t("Add API")}</button>
      }>
        {view.endpoints.length === 0 && (
          <p className="px-3 py-3 text-small leading-relaxed text-faint">{t("No APIs yet. Add one to run Pi and Claude Code, or to let other harnesses spend it.")}</p>
        )}
        {view.endpoints.map((endpoint) => {
          const last = endpoint.lastTest;
          const partial = Boolean(last && !last.ok && (last.openai?.ok || last.anthropic?.ok));
          const formatLabel = isAnthropicHostUrl(endpoint.baseUrl)
            ? t("Anthropic format")
            : endpoint.anthropic
              ? t("OpenAI and Anthropic format")
              : t("OpenAI format");
          return (
            <div key={endpoint.id} data-testid="model-endpoint" className="grid grid-cols-[1fr_auto] items-start gap-4 rounded-[9px] px-3 py-2.5 transition-colors hover:bg-surface">
              <div className="min-w-0">
                <div className="text-body text-text">{endpoint.label}</div>
                <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 text-meta tabular-nums text-faint" title={[endpoint.baseUrl, endpoint.anthropicUrl].filter(Boolean).join("\n")}>
                  <span>{hostOf(endpoint.baseUrl)}</span>
                  <span>· {formatLabel}</span>
                  {endpoint.keyHint ? <span>· <span className="font-mono">{endpoint.keyHint}</span></span> : <span>· {t("No key")}</span>}
                  <span>· {endpoint.models.length === 1 ? t("1 model") : t("{count} models", { count: endpoint.models.length })}</span>
                </div>
                <div className="mt-1 text-meta tabular-nums text-faint" data-testid="model-endpoint-test">
                  {last ? (
                    last.ok ? (
                      <span>
                        <i className="mr-1.5 inline-block size-[7px] rounded-full bg-[#4cb782] align-middle" aria-hidden />
                        <span className="whitespace-nowrap">{t("Test passed · {ms} ms", { ms: last.ms ?? "—" })}</span>
                        {last.modelTested && <> · <span className="font-mono">{last.modelTested}</span></>}
                        {typeof last.modelsCount === "number" && <> · {t("{count} from /models", { count: last.modelsCount })}</>}
                        {" · "}
                        {shortTimestamp(last.at)}
                      </span>
                    ) : (
                      <span className={partial ? "text-[#b45309]" : "text-danger"}>
                        <i className={`mr-1.5 inline-block size-[7px] rounded-full align-middle ${partial ? "bg-[#d97706]" : "bg-danger"}`} aria-hidden />
                        {last.openai && last.anthropic
                          ? (partial ? t("Partially available") : t("Test failed"))
                          : partial
                            ? t("Partially available: {reason}", { reason: formatProbeError(t, last.message) })
                            : t("Test failed: {reason}", { reason: formatProbeError(t, last.message) })}
                        <span className="text-faint"> · {shortTimestamp(last.at)}</span>
                      </span>
                    )
                  ) : store.test ? t("Not tested yet") : t("Update the desktop app to run live tests")}
                </div>
                {last?.staleModels && last.staleModels.length > 0 && (
                  <div className="mt-1 text-meta tabular-nums text-[#b45309]" data-testid="model-endpoint-stale">
                    {t("{count} saved model(s) not listed by /models — edit to update", { count: last.staleModels.length })}
                  </div>
                )}
                {last && last.openai && last.anthropic && (
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5" data-testid="model-endpoint-channels">
                    <ChannelBadge name="OpenAI" result={last.openai} t={t} />
                    <ChannelBadge name="Anthropic" result={last.anthropic} t={t} />
                  </div>
                )}
                <div className="mt-1.5 text-meta text-faint" data-testid="model-endpoint-harnesses">{t("Used by: {names}", { names: harnessesFor(endpoint).join(", ") })}</div>
              </div>
              <span className="flex items-center gap-2 pt-0.5">
                {store.test && (
                  <button type="button" onClick={() => void test(endpoint)} disabled={Boolean(busy)} className={SETTINGS_GHOST_BTN} data-testid="model-endpoint-test-run">
                    {busy === `test:${endpoint.id}` ? t("Testing…") : t("Test")}
                  </button>
                )}
                <button type="button" onClick={() => change(endpoint)} disabled={Boolean(busy)} className={SETTINGS_GHOST_BTN}>{t("Edit")}</button>
                <button type="button" onClick={() => void remove(endpoint)} disabled={Boolean(busy)} className={SETTINGS_GHOST_BTN}>{t("Delete")}</button>
              </span>
            </div>
          );
        })}
      </SettingsGroup>
      {status && <div>{status}</div>}

      {view.endpoints.length > 0 && (
        <SettingsGroup title={t("Model TaCos uses")} padded>
          <SettingsField label={t("Inline edits and task drafts")} htmlFor="model-keys-edit-model">
            <Menu
              width={320}
              maxHeight={300}
              align="left"
              className="block w-full"
              triggerClassName={`${SETTINGS_INPUT} flex items-center justify-between gap-2 text-left disabled:cursor-not-allowed disabled:opacity-60`}
              ariaLabel={t("Inline edits and task drafts")}
              trigger={
                <span className="flex w-full min-w-0 items-center justify-between gap-2" id="model-keys-edit-model" data-testid="model-keys-edit-model">
                  <span className={`truncate ${currentEditEndpoint ? "text-text" : "text-faint"}`}>{currentEditLabel}</span>
                  <ChevronDown size={14} className="shrink-0 text-faint" aria-hidden />
                </span>
              }
            >
              {(close) => (
                editEndpoints.length === 0 ? (
                  <p className="px-2 py-1.5 text-small text-faint">{t("Needs an OpenAI-compatible API")}</p>
                ) : (
                  editEndpoints.flatMap((endpoint) =>
                    endpoint.models.map((model) => {
                      const active = view.editProvider === endpoint.id && view.editModel === model;
                      return (
                        <MenuItem
                          key={`${endpoint.id}/${model}`}
                          active={active}
                          disabled={Boolean(busy)}
                          onSelect={() => {
                            close();
                            void pickEditModel(endpoint.id, model);
                          }}
                        >
                          <span className="min-w-0 flex-1 truncate">{endpoint.label} · <span className="font-mono text-small">{model}</span></span>
                        </MenuItem>
                      );
                    })
                  )
                )
              )}
            </Menu>
          </SettingsField>
        </SettingsGroup>
      )}
      <p className="max-w-[58ch] text-small leading-relaxed text-faint">{intro}</p>
    </div>
  );
}
