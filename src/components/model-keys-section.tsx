"use client";
import { safeAction } from "@/lib/ui/safe-action";
import { useConfirmation } from "@/components/ui/confirmation";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Download, Plus } from "lucide-react";
import {
  findModelImportsAction,
  importModelEndpointsAction,
  listModelEndpointModelsAction,
  removeModelEndpointAction,
  saveEditModelAction,
  saveModelEndpointAction,
  testModelEndpointAction,
} from "@/app/ai-actions";
import type { ModelEndpointView, ModelKeysView } from "@/lib/ai-constants";
import type { ImportCandidate } from "@/lib/model-import";
import { LOCAL_PRESETS, SERVICE_PRESETS, type ModelPreset } from "@/lib/model-presets";
import { desktopRunner, type DesktopResult } from "@/components/runner-bridge";
import { useT } from "@/components/i18n-context";
import { SettingsField, SettingsGroup, SETTINGS_GHOST_BTN, SETTINGS_INPUT, SETTINGS_PRIMARY_BTN, SETTINGS_SELECT } from "@/components/settings-parts";

type SaveInput = { id?: string; label: string; baseUrl: string; key: string; models: string; anthropicUrl?: string };
type ImportResult = { view: ModelKeysView; failed: { ref: string; error: string }[] };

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

/** Which harnesses can spend this API: Claude Code only on one in Anthropic's format; never Antigravity. */
export function harnessesFor(endpoint: Pick<ModelEndpointView, "anthropic">): string[] {
  return ["Codex", "Pi", "OpenCode", "WorkBuddy", ...(endpoint.anthropic ? ["Claude Code"] : [])];
}

/** Same rule as the server's: a model server on this computer may have no key. */
function localAddress(url: string): boolean {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url.trim()).hostname);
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

type Form = { id: string | null; preset: ModelPreset | null; label: string; baseUrl: string; anthropicUrl: string; key: string; models: string[]; extra: string; local: boolean };

const EMPTY_FORM: Form = { id: null, preset: null, label: "", baseUrl: "", anthropicUrl: "", key: "", models: [], extra: "", local: false };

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
  // Every model the service offers, read on demand while changing an API.
  const [offered, setOffered] = useState<string[] | null>(null);
  const [candidates, setCandidates] = useState<ImportCandidate[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const store = useMemo(() => keyStore(workspaceId, serverMode), [workspaceId, serverMode]);

  function begin(next: typeof mode) {
    setMode(next);
    setError(null);
    setNotice(null);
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
    setOffered(null);
    begin("form");
  }

  function change(endpoint: ModelEndpointView) {
    setForm({ ...EMPTY_FORM, id: endpoint.id, label: endpoint.label, baseUrl: endpoint.baseUrl, anthropicUrl: endpoint.anthropicUrl, models: endpoint.models, local: endpoint.local });
    setOffered(null);
    begin("form");
  }

  async function save() {
    if (busy) return;
    const models = [...form.models, ...form.extra.split(/[\s,]+/).filter(Boolean)];
    // Changing an API keeps at least one model; a new one reads them from the service.
    if (form.id && models.length === 0) {
      setError("Pick at least one model.");
      return;
    }
    setBusy("save");
    setError(null);
    const result = await safeAction(async () =>
      store.save({ id: form.id ?? undefined, label: form.label, baseUrl: form.baseUrl, anthropicUrl: form.anthropicUrl, key: form.key, models: models.join(", ") })
    );
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setView(result.data.view);
    begin("list");
    setNotice(
      result.data.verified
        ? t("Saved. The API accepted this key.")
        : !form.key.trim() && form.id
          ? t("Saved.")
          : serverMode
            ? t("Saved, not verified: the API could not be reached from this computer.")
            : t("Saved, not verified: the API could not be reached from this server.")
    );
    onChanged?.();
    router.refresh();
  }

  async function readOffered() {
    if (!form.id || !store.models || busy) return;
    setBusy("models");
    setError(null);
    const result = await safeAction(async () => store.models!(form.id!));
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setOffered(result.data);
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

  async function pickEditModel(value: string) {
    const [id, ...model] = value.split("/");
    setBusy("edit-model");
    setError(null);
    setNotice(null);
    const result = await safeAction(async () => store.setEditModel(id, model.join("/")));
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
      setError(t("Could not import: {names}. {reason}", { names: names.join(", "), reason: t(failed[0].error) }));
    } else {
      setNotice(t("{count} imported.", { count: picked.length }));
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

  const status = error ? <span role="alert" className="text-small text-danger">{t(error)}</span> : notice ? <span className="text-small text-[#17694a]">{notice}</span> : null;

  const returnBanner = addIntent && onBackToHarness ? (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface px-3.5 py-2 text-small">
      <span className="text-text">{t("Adding an API for {name}", { name: addIntent.forLabel })}</span>
      <button type="button" onClick={onBackToHarness} className="font-medium text-muted underline hover:text-text">
        {t("Back to Harness")}
      </button>
    </div>
  ) : null;

  if (mode === "pick") {
    const tile = (preset: ModelPreset | null) => {
      const sub = preset ? hostOf(preset.baseUrl) : t("Any OpenAI- or Anthropic-format address");
      return (
        <button key={preset?.id ?? "custom"} type="button" onClick={() => pickPreset(preset)} data-testid={`model-preset-${preset?.id ?? "custom"}`}
          className="flex h-[52px] min-w-0 flex-col items-start justify-center overflow-hidden rounded-lg border border-border bg-bg px-3 text-left transition-[background-color,border-color,scale] duration-120 ease-out hover:border-border-strong hover:bg-active active:scale-[0.98]">
          <span className="w-full truncate text-body font-medium text-text">{preset ? preset.label : t("Custom")}</span>
          <span title={sub} className="w-full truncate text-small text-faint">{sub}</span>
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
              <div className="grid grid-cols-3 gap-2">{SERVICE_PRESETS.map(tile)}</div>
            </div>
            <div>
              <div className="mb-2 text-small text-faint">{t("On this computer")}</div>
              <div className="grid grid-cols-3 gap-2">{LOCAL_PRESETS.map(tile)}{tile(null)}</div>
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
    const listed = [...new Set([...(offered ?? []), ...form.models])];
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
                placeholder="https://api.example.com/v1" className={`${SETTINGS_INPUT} font-mono`} />
            </SettingsField>
            <SettingsField label={t("Anthropic-format address")} htmlFor="model-keys-anthropic-url">
              <input id="model-keys-anthropic-url" spellCheck={false} value={form.anthropicUrl} onChange={(event) => setForm({ ...form, anthropicUrl: event.target.value })}
                placeholder={t("Optional. Claude Code runs on this address.")} className={`${SETTINGS_INPUT} font-mono`} />
            </SettingsField>
            {!form.preset?.local && (
              <SettingsField label={t("API key")} htmlFor="model-keys-key">
                <span className="flex w-full items-center gap-2">
                  <input id="model-keys-key" type="password" autoComplete="new-password" spellCheck={false} value={form.key} onChange={(event) => setForm({ ...form, key: event.target.value })}
                    placeholder={form.id ? t("Leave blank to keep the saved one") : localAddress(form.baseUrl) ? t("Optional for a server on this computer") : ""} className={`${SETTINGS_INPUT} font-mono`} />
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
            {form.id ? (
              <SettingsField label={t("Models")} align="start">
                <div className="w-full" data-testid="model-endpoint-models">
                  <div className="max-h-[220px] overflow-y-auto rounded-lg border border-border px-3 py-1.5">
                    {listed.map((model) => (
                      <label key={model} className="flex cursor-pointer items-center gap-2 py-1 text-body">
                        <input type="checkbox" checked={form.models.includes(model)}
                          onChange={(event) => setForm({ ...form, models: event.target.checked ? [...form.models, model] : form.models.filter((name) => name !== model) })} />
                        <span className="truncate font-mono text-small">{model}</span>
                      </label>
                    ))}
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <input aria-label={t("Add a model by name")} spellCheck={false} value={form.extra} onChange={(event) => setForm({ ...form, extra: event.target.value })}
                      placeholder={t("Add a model by name")} className={`${SETTINGS_INPUT} font-mono`} />
                    {store.models && (
                      <button type="button" onClick={() => void readOffered()} disabled={Boolean(busy)} className={SETTINGS_GHOST_BTN} data-testid="model-endpoint-read-models">
                        {busy === "models" ? t("Reading…") : t("Read all from the service")}
                      </button>
                    )}
                  </div>
                  <p className="mt-1.5 text-small text-faint">{t("Ticked models appear in the harnesses' model menus.")}</p>
                </div>
              </SettingsField>
            ) : (
              <p className="mb-3 text-small text-faint">{t("Saving reads the service's models. Change the API afterwards to choose which ones the harnesses show.")}</p>
            )}
            <div className="flex items-center gap-2">
              {status}
              <span className="flex-1" />
              <button type="button" onClick={() => begin(form.id ? "list" : "pick")} disabled={busy === "save"} className={SETTINGS_GHOST_BTN}>{form.id ? t("Cancel") : t("Back")}</button>
              <button type="button" onClick={() => void save()} disabled={busy === "save" || !form.baseUrl.trim() || (!form.id && !localAddress(form.baseUrl) && !form.key.trim())} className={SETTINGS_PRIMARY_BTN}>
                {busy === "save" ? t("Saving…") : t("Save")}
              </button>
            </div>
          </div>
        </SettingsGroup>
      </div>
    );
  }

  return (
    <div className="space-y-8" data-testid="model-keys-settings">{dialog}{returnBanner}
      <SettingsGroup title={t("Your APIs")} action={
        <button type="button" onClick={() => begin("pick")} className={SETTINGS_PRIMARY_BTN} data-testid="model-endpoint-add"><Plus />{t("Add API")}</button>
      }>
        {view.endpoints.length === 0 && (
          <p className="px-3 py-3 text-small leading-relaxed text-faint">{t("No APIs yet. Add one to run Pi and Claude Code, or to let other harnesses spend it.")}</p>
        )}
        {view.endpoints.map((endpoint) => {
          const last = endpoint.lastTest;
          return (
            <div key={endpoint.id} data-testid="model-endpoint" className="grid grid-cols-[1fr_auto] items-center gap-4 rounded-[9px] px-3 py-2.5 transition-colors hover:bg-surface">
              <div className="min-w-0">
                <div className="text-body text-text">{endpoint.label}</div>
                <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 text-meta tabular-nums text-faint" title={[endpoint.baseUrl, endpoint.anthropicUrl].filter(Boolean).join("\n")}>
                  <span>{hostOf(endpoint.baseUrl)}</span>
                  <span>· {endpoint.anthropic ? t("OpenAI and Anthropic format") : t("OpenAI format")}</span>
                  {endpoint.keyHint ? <span>· <span className="font-mono">{endpoint.keyHint}</span></span> : <span>· {t("No key")}</span>}
                  <span>· {endpoint.models.length === 1 ? t("1 model") : t("{count} models", { count: endpoint.models.length })}</span>
                </div>
                <div className="mt-0.5 text-meta tabular-nums text-faint" data-testid="model-endpoint-test">
                  {last ? (
                    last.ok
                      ? <span><i className="mr-1.5 inline-block size-[7px] rounded-full bg-[#4cb782] align-middle" aria-hidden />{t("Test passed · {ms} ms", { ms: last.ms ?? "—" })} · {new Date(last.at).toLocaleString()}</span>
                      : <span><i className="mr-1.5 inline-block size-[7px] rounded-full bg-danger align-middle" aria-hidden />{t("Test failed: {reason}", { reason: t(last.message) })} · {new Date(last.at).toLocaleString()}</span>
                  ) : t("Not tested yet")}
                </div>
                <div className="mt-0.5 text-meta text-faint" data-testid="model-endpoint-harnesses">{t("Used by: {names}", { names: harnessesFor(endpoint).join(", ") })}</div>
              </div>
              <span className="flex items-center gap-2">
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
            <select
              id="model-keys-edit-model"
              value={view.editProvider ? `${view.editProvider}/${view.editModel}` : ""}
              onChange={(event) => void pickEditModel(event.target.value)}
              disabled={Boolean(busy)}
              className={SETTINGS_SELECT}
            >
              {view.endpoints.flatMap((endpoint) =>
                endpoint.models.map((model) => (
                  <option key={`${endpoint.id}/${model}`} value={`${endpoint.id}/${model}`}>{endpoint.label} · {model}</option>
                ))
              )}
            </select>
          </SettingsField>
        </SettingsGroup>
      )}
      <p className="text-small leading-relaxed text-faint">{intro}</p>
    </div>
  );
}
