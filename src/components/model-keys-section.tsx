"use client";
import { safeAction } from "@/lib/ui/safe-action";
import { useConfirmation } from "@/components/ui/confirmation";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { removeModelEndpointAction, saveEditModelAction, saveModelEndpointAction } from "@/app/ai-actions";
import type { ModelEndpointView, ModelKeysView } from "@/lib/ai-constants";
import { desktopRunner, type DesktopResult } from "@/components/runner-bridge";
import { useT } from "@/components/i18n-context";
import { Segmented, SettingsField, SettingsGroup, SETTINGS_GHOST_BTN, SETTINGS_INPUT, SETTINGS_PRIMARY_BTN, SETTINGS_SELECT } from "@/components/settings-parts";

// design-final p15/04: Source picks the address; Other lets you type any OpenAI-style one.
const SOURCE_URL = { anthropic: "https://api.anthropic.com/v1", openai: "https://api.openai.com/v1" } as const;
function sourceOf(baseUrl: string): "anthropic" | "openai" | "other" {
  const url = baseUrl.trim().replace(/\/+$/, "");
  return url === SOURCE_URL.anthropic ? "anthropic" : url === SOURCE_URL.openai ? "openai" : "other";
}

// Connected to a server, keys live in a file on this computer and the page reaches them through
// the desktop app. They never pass through the server.
function keyStore(workspaceId: string, serverMode: boolean) {
  if (!serverMode) {
    return {
      save: (input: { id?: string; label: string; baseUrl: string; key: string; models: string }) =>
        saveModelEndpointAction(workspaceId, input),
      remove: (id: string) => removeModelEndpointAction(workspaceId, id),
      setEditModel: (id: string, model: string) => saveEditModelAction(workspaceId, id, model),
    };
  }
  const missing = <T,>(): Promise<DesktopResult<T>> =>
    Promise.resolve({ ok: false, error: "Open TaCos on your own computer to change them." });
  const keys = desktopRunner()?.keys;
  return {
    save: (input: { id?: string; label: string; baseUrl: string; key: string; models: string }) =>
      keys ? keys.save(input) : missing<{ view: ModelKeysView; verified: boolean }>(),
    remove: (id: string) => (keys ? keys.remove(id) : missing<ModelKeysView>()),
    setEditModel: (id: string, model: string) => (keys ? keys.setEditModel(id, model) : missing<ModelKeysView>()),
  };
}

export function ModelKeysSection({
  workspaceId,
  view: initial,
  serverMode = false,
}: {
  workspaceId: string;
  view: ModelKeysView;
  serverMode?: boolean;
}) {
  const t = useT();
  const {confirm,dialog}=useConfirmation();
  const router = useRouter();
  const [view, setView] = useState(initial);
  // null: form closed. "": adding a new API. Otherwise the API being changed.
  const [formId, setFormId] = useState<string | null>(initial.endpoints.length === 0 ? "" : null);
  const [form, setForm] = useState({ label: "", baseUrl: "", key: "", models: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // null until the page has asked the desktop app, which a server render cannot do.
  const [onThisComputer, setOnThisComputer] = useState<boolean | null>(serverMode ? null : true);
  const store = keyStore(workspaceId, serverMode);

  useEffect(() => {
    if (!serverMode) return;
    const keys = desktopRunner()?.keys;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the desktop bridge exists only in the browser
    setOnThisComputer(Boolean(keys));
    if (!keys) return;
    void keys.list().then((result) => {
      if (!result.ok) return;
      setView(result.data);
      setFormId(result.data.endpoints.length === 0 ? "" : null);
    });
  }, [serverMode]);

  function openForm(current?: ModelEndpointView) {
    setFormId(current?.id ?? "");
    setForm({
      label: current?.label ?? "",
      baseUrl: current?.baseUrl ?? "",
      key: "",
      models: current?.models.join(", ") ?? "",
    });
    setError(null);
    setNotice(null);
  }

  async function save() {
    if (busy || formId === null) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await store.save({ ...form, id: formId || undefined });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setView(result.data.view);
    setFormId(null);
    setNotice(
      result.data.verified
        ? t("Saved. The API accepted this key.")
        : !form.key.trim()
          ? t("Saved.")
          : serverMode
            ? t("Saved, not verified: the API could not be reached from this computer.")
            : t("Saved, not verified: the API could not be reached from this server.")
    );
    router.refresh();
  }

  async function remove(endpoint: ModelEndpointView) {
    if (busy || !await confirm(t("Delete {name} and its key?", { name: endpoint.label }))) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await store.remove(endpoint.id);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setView(result.data);
    if (result.data.endpoints.length === 0) openForm();
    router.refresh();
  }

  async function pickEditModel(value: string) {
    const [id, ...model] = value.split("/");
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await store.setEditModel(id, model.join("/"));
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setView(result.data);
    router.refresh();
  }

  const intro = serverMode
    ? t("Your own APIs, for you only. Each member fills in their own. They are saved on this computer, in a file only your account can read, not encrypted, and they never reach the server. Pi and Claude Code take only an API, never a subscription, and Claude Code runs only on an Anthropic address.")
    : t("Your own APIs, for you only. Each member fills in their own. Any service that speaks the OpenAI API works, and its models appear in every harness's model menu. A harness needs something to spend: its own subscription or your API. Pi and Claude Code take only an API, never a subscription, and Claude Code runs only on an Anthropic address. Other members cannot see or use your API. Keys are stored encrypted and never reach the browser.");

  if (onThisComputer !== true) {
    return (
      <SettingsGroup title={t("Model API")} padded>{dialog}
        <p className="text-small leading-relaxed text-faint" data-testid="model-keys-settings">
          {t("Your APIs stay on your own computer. Open the TaCos desktop app to add or change them.")}
        </p>
      </SettingsGroup>
    );
  }

  const source = sourceOf(form.baseUrl);
  return (
    <div data-testid="model-keys-settings">{dialog}
    <SettingsGroup title={t("Model API")} padded>
      {formId === null ? (
        <>
          {view.endpoints.map((endpoint) => (
            <div
              key={endpoint.id}
              data-testid="model-endpoint"
              title={`${endpoint.baseUrl}\n${endpoint.models.slice(0, 6).join(" · ")}`}
              className="mb-3.5 flex items-center gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="text-body font-medium">{endpoint.label}</div>
                <div className="truncate text-small text-faint">
                  {t("{count} models", { count: endpoint.models.length })} · <span className="font-mono">{endpoint.keyHint}</span>{endpoint.anthropic && <span data-testid="model-key-anthropic"> · {t("Anthropic format, Claude Code can use it")}</span>}
                </div>
              </div>
              <button type="button" onClick={() => openForm(endpoint)} disabled={busy} className={SETTINGS_GHOST_BTN}>{t("Edit")}</button>
              <button type="button" onClick={() => void remove(endpoint)} disabled={busy} className={SETTINGS_GHOST_BTN}>{t("Delete")}</button>
            </div>
          ))}
          {view.endpoints.length > 0 && (
            <SettingsField label={t("Model")} htmlFor="model-keys-edit-model">
              <select
                id="model-keys-edit-model"
                value={view.editProvider ? `${view.editProvider}/${view.editModel}` : ""}
                onChange={(event) => void pickEditModel(event.target.value)}
                disabled={busy}
                title={t("Model for inline edits and task drafts")}
                className={SETTINGS_SELECT}
              >
                {view.endpoints.flatMap((endpoint) =>
                  endpoint.models.map((model) => (
                    <option key={`${endpoint.id}/${model}`} value={`${endpoint.id}/${model}`}>{endpoint.label} · {model}</option>
                  ))
                )}
              </select>
            </SettingsField>
          )}
          <div className="flex items-center gap-2">
            {error ? <span className="text-small text-danger">{t(error)}</span> : notice ? <span className="text-small text-[#17694a]">{notice}</span> : null}
            <span className="flex-1" />
            <button type="button" onClick={() => openForm()} disabled={busy} className={SETTINGS_GHOST_BTN}>{t("Add API")}</button>
          </div>
        </>
      ) : (
        <div data-testid="model-endpoint-form">
          <SettingsField label={t("Source")}>
            <Segmented
              label={t("Source")}
              value={source}
              onChange={(next) => setForm({ ...form, baseUrl: next === "other" ? "" : SOURCE_URL[next] })}
              options={[{ value: "anthropic", label: "Anthropic" }, { value: "openai", label: "OpenAI" }, { value: "other", label: t("Other") }]}
            />
          </SettingsField>
          {source === "other" && (
            <SettingsField label={t("Base URL")} htmlFor="model-keys-base-url">
              <input id="model-keys-base-url" spellCheck={false} value={form.baseUrl} onChange={(event) => setForm({ ...form, baseUrl: event.target.value })}
                placeholder="https://api.deepseek.com/v1" className={`${SETTINGS_INPUT} font-mono`} />
            </SettingsField>
          )}
          <SettingsField label={t("API key")} htmlFor="model-keys-key">
            <input id="model-keys-key" type="password" autoComplete="new-password" spellCheck={false} value={form.key} onChange={(event) => setForm({ ...form, key: event.target.value })}
              placeholder={formId ? t("Leave blank to keep the saved one") : ""} className={`${SETTINGS_INPUT} font-mono`} />
          </SettingsField>
          <SettingsField label={t("Model")} htmlFor="model-keys-models">
            <input id="model-keys-models" spellCheck={false} value={form.models} onChange={(event) => setForm({ ...form, models: event.target.value })}
              placeholder={t("Leave empty for the default")} className={SETTINGS_INPUT} />
          </SettingsField>
          {source === "other" && (
            <SettingsField label={t("Name")} htmlFor="model-keys-label">
              <input id="model-keys-label" value={form.label} onChange={(event) => setForm({ ...form, label: event.target.value })}
                placeholder={t("Leave blank to use the address")} className={SETTINGS_INPUT} />
            </SettingsField>
          )}
          <div className="flex items-center gap-2">
            {error && <span className="text-small text-danger">{t(error)}</span>}
            <span className="flex-1" />
            {view.endpoints.length > 0 && (
              <button type="button" onClick={() => setFormId(null)} disabled={busy} className={SETTINGS_GHOST_BTN}>{t("Cancel")}</button>
            )}
            <button type="button" onClick={() => void save()} disabled={busy || !form.baseUrl.trim() || (!formId && !form.key.trim())} className={SETTINGS_PRIMARY_BTN}>
              {busy ? t("Saving…") : t("Save")}
            </button>
          </div>
        </div>
      )}
    </SettingsGroup>
    <p className="mt-2.5 text-small leading-relaxed text-faint">{intro}</p>
    </div>
  );
}
