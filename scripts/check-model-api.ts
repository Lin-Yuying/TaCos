// Settings › Model API: presets, import from Claude Code and Codex (read only), a separate
// Anthropic address and the way it takes the key, model servers without a key, real inference
// Test (catching false-positive /models 200s, empty balances, HTTP 200 error wrappers, and dead
// Anthropic URLs), draft discovery with /v1 & non-chat sorting, per-model testing, and both stores.
// Everything runs against a fake service on 127.0.0.1; no real API is called.
// Run: npx tsx scripts/check-model-api.ts
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-model-api-"));
process.env.TACOS_DATA_DIR = path.join(temp, "data");
process.env.TACOS_RUNNER_DIR = path.join(temp, "runner");
const home = path.join(temp, "home");

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => { data += chunk; });
    req.on("end", () => resolve(data));
  });
}

const KEY = "sk-check-7f3a91";
const BROKE_KEY = "sk-zero-balance";

const server = http.createServer(async (req, res) => {
  const auth = req.headers.authorization ?? "";
  const apiKey = req.headers["x-api-key"];
  const bodyText = req.method === "POST" ? await readBody(req) : "";
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  // Standard healthy endpoint: /v1/models + /v1/chat/completions
  if (req.url === "/v1/models") {
    if (auth !== `Bearer ${KEY}` && auth !== `Bearer ${BROKE_KEY}`) return send(401, { error: "no" });
    return send(200, {
      data: [
        { id: "text-embedding-3-small" },
        { id: "dall-e-3" },
        { id: "model-a" },
        { id: "model-b" },
        { id: "model-c" },
        { id: "reasoning-1" },
        { id: "broken-200" },
        { id: "missing-model" },
      ],
    });
  }
  if (req.url === "/v1/chat/completions") {
    if (auth === `Bearer ${BROKE_KEY}`) {
      return send(402, { error: { message: "Insufficient quota: please top up" } });
    }
    if (auth !== `Bearer ${KEY}`) return send(401, { error: { message: "Invalid API key" } });
    const parsed = JSON.parse(bodyText || "{}") as { model?: string; max_tokens?: number; max_completion_tokens?: number };
    if (parsed.model === "reasoning-1") {
      if (parsed.max_tokens !== undefined) {
        return send(400, { error: { message: "Unsupported parameter: max_tokens is not supported, use max_completion_tokens" } });
      }
      if (parsed.max_completion_tokens) {
        return send(200, { choices: [{ message: { role: "assistant", content: "ok" } }] });
      }
    }
    if (parsed.model === "broken-200") {
      // Relay returns HTTP 200 with an embedded error object!
      return send(200, { error: { message: "无可用渠道" } });
    }
    if (parsed.model === "missing-model" || parsed.model === "missing-model-unlisted") {
      return send(404, { error: { message: `The model \`${parsed.model}\` does not exist` } });
    }
    return send(200, { choices: [{ message: { role: "assistant", content: "hi" } }] });
  }

  // Public /models (like OpenRouter) that returns 200 even for a fake key, while /chat/completions rejects!
  if (req.url === "/public-models/v1/models") {
    return send(200, { data: [{ id: "model-a" }] });
  }
  if (req.url === "/public-models/v1/chat/completions") {
    return send(401, { error: { message: "Invalid credentials" } });
  }

  // Relay with /models disabled (404), but /chat/completions works!
  if (req.url === "/no-list/v1/models") {
    return send(404, { error: { message: "not found" } });
  }
  if (req.url === "/no-list/v1/chat/completions") {
    if (auth !== `Bearer ${KEY}`) return send(401, { error: "no" });
    return send(200, { choices: [{ message: { role: "assistant", content: "ok" } }] });
  }

  // Non-list JSON on /bad-json/models (returns `{}` which used to falsely pass!)
  if (req.url === "/bad-json/models") {
    return send(200, { status: "ok" });
  }

  // Ollama-style { models: [{ name }] }
  if (req.url === "/ollama/models") {
    return send(200, { models: [{ name: "llama3.2:latest" }, { name: "nomic-embed-text:latest" }] });
  }

  // /anthropic/v1/messages answers Bearer only, like OpenRouter.
  if (req.url === "/anthropic/v1/messages") {
    if (auth === `Bearer ${KEY}`) {
      if (bodyText === "{}") return send(400, { type: "error", error: { type: "invalid_request_error" } });
      const parsed = JSON.parse(bodyText || "{}") as { model?: string };
      if (parsed.model === "missing-model") {
        return send(404, { type: "error", error: { type: "not_found_error", message: "model not found" } });
      }
      if (parsed.model === "broken-200") {
        return send(200, { type: "error", error: { message: "无可用渠道" } });
      }
      return send(200, { type: "message", content: [{ type: "text", text: "ok" }] });
    }
    if (apiKey) return send(401, { type: "error", error: { type: "authentication_error" } });
    return send(401, {});
  }
  // Local llama-server style Anthropic endpoint: accepts `{}` and returns HTTP 200 `{ type: "message" }`.
  if (req.url === "/llama-anthropic/v1/messages") {
    return send(200, { id: "msg_local_1", type: "message", content: [{ type: "thinking", thinking: "ok" }] });
  }
  if (req.url === "/llama-anthropic/v1/models") {
    return send(200, { data: [{ id: "qwen4-heretic" }] });
  }
  if (req.url === "/llama-anthropic/v1/chat/completions") {
    return send(200, { choices: [{ message: { role: "assistant", content: "hi" } }] });
  }

  // /strict/v1/messages returns 401.
  if (req.url === "/strict/v1/messages") return send(401, { type: "error", error: { type: "authentication_error" } });
  // /dead/v1/messages is 404 (used to falsely pass via anthropicAuthFor fallback!)
  send(404, { error: { message: "not found" } });
});

async function main() {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const remote = `http://127.0.0.1:${port}`;

  const endpoint = await import("../src/lib/model-endpoint");
  const presets = await import("../src/lib/model-presets");
  const importer = await import("../src/lib/model-import");

  // 1. Presets: every address is complete; services use https, model servers this computer.
  for (const preset of presets.ALL_PRESETS) {
    for (const url of [preset.baseUrl, preset.anthropicUrl, preset.keyUrl].filter(Boolean)) {
      const parsed = new URL(url);
      assert(preset.local ? parsed.hostname === "localhost" : parsed.protocol === "https:", `${preset.id}: ${url}`);
    }
    assert(preset.local ? !preset.keyUrl : Boolean(preset.keyUrl), `${preset.id} links to where its keys are made`);
  }
  assert(presets.SERVICE_PRESETS.length === 7 && presets.LOCAL_PRESETS.length === 2, "7 services and 2 model servers");
  console.log("ok   presets: 7 services and Ollama, LM Studio, each with its documented addresses");

  // 2. Import: reads Claude Code's and Codex's files, offers no key to the page, changes nothing.
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
  const claudeFile = path.join(home, ".claude", "settings.json");
  const codexFile = path.join(home, ".codex", "config.toml");
  const authFile = path.join(home, ".codex", "auth.json");
  fs.writeFileSync(claudeFile, JSON.stringify({ env: { ANTHROPIC_BASE_URL: `${remote}/anthropic/`, ANTHROPIC_AUTH_TOKEN: KEY, ANTHROPIC_MODEL: "model-a" } }));
  fs.writeFileSync(codexFile, [
    'model = "model-b"',
    'model_provider = "fake"',
    "",
    "[model_providers.fake]",
    'name = "Fake"',
    `base_url = "${remote}/v1"`,
    `experimental_bearer_token = "${KEY}"`,
    "",
    "[model_providers.envonly]",
    'base_url = "https://example.invalid/v1"',
    'env_key = "TACOS_CHECK_UNSET_KEY"',
  ].join("\n"));
  fs.writeFileSync(authFile, JSON.stringify({ OPENAI_API_KEY: null, tokens: { access_token: "x" } }));
  const before = [claudeFile, codexFile, authFile].map((file) => fs.readFileSync(file, "utf8"));
  const candidates = importer.findImportCandidates(home);
  assert(candidates.length === 3, `three candidates (${JSON.stringify(candidates.map((c) => c.ref))})`);
  assert(!JSON.stringify(candidates).includes(KEY), "the page never sees a key");
  const claude = candidates.find((c) => c.ref === "claude:settings");
  assert(claude && claude.anthropicUrl === `${remote}/anthropic` && claude.keyHint === `••••${KEY.slice(-4)}` && claude.model === "model-a" && claude.baseUrl === `${remote}/v1`, `Claude Code candidate ${JSON.stringify(claude)}`);
  fs.writeFileSync(claudeFile, JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://api.moonshot.cn/anthropic/", ANTHROPIC_AUTH_TOKEN: KEY } }));
  assert(importer.findImportCandidates(home).find((c) => c.ref === "claude:settings")?.baseUrl === "https://api.moonshot.cn/v1", "a known service's Anthropic address brings its own OpenAI address");
  fs.writeFileSync(claudeFile, before[0]);
  const fake = candidates.find((c) => c.ref === "codex:provider:fake");
  assert(fake && fake.label === "Fake" && fake.baseUrl === `${remote}/v1` && fake.model === "model-b" && !fake.missingKey, `Codex candidate ${JSON.stringify(fake)}`);
  assert(candidates.find((c) => c.ref === "codex:provider:envonly")?.missingKey, "a key kept in an environment variable is reported missing");
  assert(importer.readImportCandidate("codex:provider:fake", home)?.key === KEY, "importing reads the key again from the file");
  assert([claudeFile, codexFile, authFile].every((file, i) => fs.readFileSync(file, "utf8") === before[i]), "the files are not changed");
  console.log("ok   import reads Claude Code and Codex config, offers no key to the page, changes nothing");

  // 3. A separate Anthropic address: found to take Bearer; non-chat models sorted after chat models.
  const checked = await endpoint.checkEndpointInput({ label: "", baseUrl: `${remote}/v1`, anthropicUrl: `${remote}/anthropic/v1`, key: KEY, models: "" });
  assert(checked.verified && checked.anthropic && checked.anthropicAuth === "bearer", `Bearer Anthropic address ${JSON.stringify({ ...checked, key: "" })}`);
  assert(checked.anthropicUrl === `${remote}/anthropic`, `the address is kept as Claude Code takes it (${checked.anthropicUrl})`);
  assert(checked.models[0] === "model-a", `chat models come before embedding/image models (${checked.models.join(",")})`);
  await endpoint.checkEndpointInput({ label: "", baseUrl: `${remote}/v1`, anthropicUrl: `${remote}/strict`, key: KEY, models: "" }).then(
    () => assert(false, "a refused Anthropic address must not be saved"),
    (error: Error) => assert(/Anthropic address rejected/.test(error.message), error.message)
  );
  const keys = endpoint.keysForHarness([{ id: "endpoint-abc123", label: "Fake", baseUrl: `${remote}/v1`, apiKey: KEY, models: ["model-a"], anthropic: true, anthropicUrl: `${remote}/anthropic`, anthropicAuth: "bearer" }], "claude");
  assert(keys?.endpoints[0].baseUrl === `${remote}/anthropic` && keys.endpoints[0].bearer === true, `Claude Code gets the Anthropic address and Bearer (${JSON.stringify(keys?.endpoints)})`);
  assert(endpoint.keysForHarness([{ id: "endpoint-abc123", label: "Fake", baseUrl: `${remote}/v1`, apiKey: KEY, models: ["model-a"], anthropic: true, anthropicUrl: `${remote}/anthropic` }], "pi")?.endpoints[0].baseUrl === `${remote}/v1`, "other harnesses get the OpenAI address");
  const { claudeEnv } = await import("../src/lib/harness/adapters/claude-turn");
  const bearerEnv = claudeEnv({ ANTHROPIC_API_KEY: "old" } as unknown as NodeJS.ProcessEnv, KEY, `${remote}/anthropic`, {}, undefined, true);
  assert(bearerEnv.ANTHROPIC_AUTH_TOKEN === KEY && bearerEnv.ANTHROPIC_API_KEY === "" && bearerEnv.ANTHROPIC_BASE_URL === `${remote}/anthropic`, "Bearer services get ANTHROPIC_AUTH_TOKEN with ANTHROPIC_API_KEY blank");
  const keyEnv = claudeEnv({ ANTHROPIC_AUTH_TOKEN: "old" } as unknown as NodeJS.ProcessEnv, KEY, `${remote}/anthropic`, {});
  assert(keyEnv.ANTHROPIC_API_KEY === KEY && keyEnv.ANTHROPIC_AUTH_TOKEN === undefined, "x-api-key services get ANTHROPIC_API_KEY only");
  console.log("ok   separate Anthropic address, Bearer detection, and chat-model prioritization");

  // 4. A model server on this computer needs no key.
  const local = await endpoint.checkEndpointInput({ label: "", baseUrl: "http://localhost:9/v1", key: "", models: "llama" });
  assert(local.key === endpoint.LOCAL_KEY && endpoint.isLocalAddress(local.baseUrl), "a local address is saved without a key");
  await endpoint.checkEndpointInput({ label: "", baseUrl: "https://api.example.invalid/v1", key: "", models: "m" }).then(
    () => assert(false, "a remote address needs a key"),
    (error: Error) => assert(/required/.test(error.message), error.message)
  );
  console.log("ok   Ollama and LM Studio need no key");

  // 5. Real inference Test & Model Discovery regressions.
  const passed = await endpoint.testEndpoint({ baseUrl: `${remote}/v1`, apiKey: KEY, anthropicUrl: `${remote}/anthropic`, models: ["model-a"] });
  assert(passed.ok && typeof passed.ms === "number" && passed.openai?.ok && passed.anthropic?.ok && passed.modelsCount === 8, `real Test passes ${JSON.stringify(passed)}`);

  const failedKey = await endpoint.testEndpoint({ baseUrl: `${remote}/v1`, apiKey: "wrong", models: ["model-a"] });
  assert(!failedKey.ok && /rejected/.test(failedKey.message), `a wrong key fails Test ${JSON.stringify(failedKey)}`);

  const publicModelsFakeKey = await endpoint.testEndpoint({ baseUrl: `${remote}/public-models/v1`, apiKey: "fake-key", models: ["model-a"] });
  assert(!publicModelsFakeKey.ok && /rejected/i.test(publicModelsFakeKey.message), `public /models 200 with failing /chat/completions MUST fail (${JSON.stringify(publicModelsFakeKey)})`);

  const zeroBalance = await endpoint.testEndpoint({ baseUrl: `${remote}/v1`, apiKey: BROKE_KEY, models: ["model-a"] });
  assert(!zeroBalance.ok && /insufficient balance/i.test(zeroBalance.message), `zero-balance key MUST fail Test (${JSON.stringify(zeroBalance)})`);

  const deadAnthropic = await endpoint.testEndpoint({ baseUrl: `${remote}/v1`, apiKey: KEY, anthropicUrl: `${remote}/dead`, models: ["model-a"] });
  assert(!deadAnthropic.ok && deadAnthropic.openai?.ok === true && deadAnthropic.anthropic?.ok === false, `dead anthropicUrl MUST NOT falsely pass (${JSON.stringify(deadAnthropic)})`);

  const wrapped200 = await endpoint.testEndpoint({ baseUrl: `${remote}/v1`, apiKey: KEY, models: ["broken-200"] });
  assert(!wrapped200.ok && /无可用渠道/.test(wrapped200.message), `HTTP 200 error wrapper MUST fail Test (${JSON.stringify(wrapped200)})`);

  const reasoningOk = await endpoint.testEndpoint({ baseUrl: `${remote}/v1`, apiKey: KEY, models: ["reasoning-1"] });
  assert(reasoningOk.ok && reasoningOk.openai?.ok === true, `reasoning model max_completion_tokens fallback passes (${JSON.stringify(reasoningOk)})`);

  const noListManualModel = await endpoint.testEndpoint({ baseUrl: `${remote}/no-list/v1`, apiKey: KEY, models: ["custom-model"] });
  assert(noListManualModel.ok && noListManualModel.openai?.ok === true && noListManualModel.modelsCount === null, `relay without /models still passes real chat test (${JSON.stringify(noListManualModel)})`);

  const draftFallback = await endpoint.discoverEndpointModels({ baseUrl: remote, key: KEY });
  assert(draftFallback.listed && draftFallback.suggestedBaseUrl === `${remote}/v1` && draftFallback.models[0] === "model-a", `bare host discovers /v1/models and suggests /v1 (${JSON.stringify(draftFallback)})`);

  const ollamaShape = await endpoint.discoverEndpointModels({ baseUrl: `${remote}/ollama`, key: KEY });
  assert(ollamaShape.listed && ollamaShape.models[0] === "llama3.2:latest" && ollamaShape.models[1] === "nomic-embed-text:latest", `Ollama models shape parsed and chat-sorted (${JSON.stringify(ollamaShape)})`);

  const badJson = await endpoint.discoverEndpointModels({ baseUrl: `${remote}/bad-json`, key: KEY });
  assert(!badJson.listed && /model list/i.test(badJson.message ?? ""), `non-list {} JSON is rejected instead of falsely ok (${JSON.stringify(badJson)})`);

  const oneGood = await endpoint.testEndpointModel({ baseUrl: `${remote}/v1`, apiKey: KEY, model: "model-a" });
  assert(oneGood.ok && oneGood.openai?.ok === true, `per-model test passes for good model (${JSON.stringify(oneGood)})`);
  const oneBad = await endpoint.testEndpointModel({ baseUrl: `${remote}/v1`, apiKey: KEY, model: "missing-model" });
  assert(!oneBad.ok && /unavailable/i.test(oneBad.message), `per-model test catches unavailable model (${JSON.stringify(oneBad)})`);

  assert((await endpoint.listServiceModels({ baseUrl: `${remote}/v1`, apiKey: KEY })).length === 8, "every model the service lists");

  // Local llama-server Anthropic HTTP 200 `{}` probe + user-typed key "local" vs LOCAL_KEY + stale models intersection.
  const llamaChecked = await endpoint.checkEndpointInput({
    label: "Local Qwen",
    baseUrl: `${remote}/llama-anthropic/v1`,
    anthropicUrl: `${remote}/llama-anthropic`,
    key: "local",
    models: "qwen4-heretic",
  });
  assert(llamaChecked.verified && llamaChecked.anthropic && llamaChecked.key === "local" && (endpoint.LOCAL_KEY as string) !== "local", `local llama-server HTTP 200 Anthropic probe must verify and keep user key "local" (${JSON.stringify(llamaChecked)})`);
  const llamaTest = await endpoint.testEndpoint({
    baseUrl: `${remote}/llama-anthropic/v1`,
    anthropicUrl: `${remote}/llama-anthropic`,
    apiKey: "local",
    anthropic: true,
    models: ["qwen4-heretic"],
  });
  assert(llamaTest.ok && llamaTest.openai?.ok && llamaTest.anthropic?.ok, `llama-server dual-channel test passes (${JSON.stringify(llamaTest)})`);

  // Stale saved model + live saved model intersection (e.g. sub2api): skips stale model, passes with live model, reports staleModels.
  const mixedStale = await endpoint.testEndpoint({ baseUrl: `${remote}/v1`, apiKey: KEY, models: ["removed-old-model", "model-a"] });
  assert(mixedStale.ok && mixedStale.modelTested === "model-a" && mixedStale.staleModels?.join(",") === "removed-old-model", `mixed stale/live models prefer live intersection (${JSON.stringify(mixedStale)})`);
  const allStale = await endpoint.testEndpoint({ baseUrl: `${remote}/v1`, apiKey: KEY, models: ["missing-model-unlisted"] });
  assert(!allStale.ok && /no longer available|unavailable/i.test(allStale.message) && allStale.staleModels?.includes("missing-model-unlisted"), `all-stale models fail with clear update hint (${JSON.stringify(allStale)})`);

  // Broken harness binary (version_unreadable) must NEVER be marked ready by readyWithKeys.
  const { readyWithKeys } = await import("../src/lib/harness/gate");
  const brokenCodex = readyWithKeys(
    { id: "codex", label: "Codex", installed: true, binary: "/usr/local/bin/codex", version: null, ready: false, error: "version_unreadable", hint: "broken" },
    ["codex"]
  );
  assert(!brokenCodex.ready && brokenCodex.error === "version_unreadable", `broken binary must stay not-ready even when keyed (${JSON.stringify(brokenCodex)})`);
  console.log("ok   real inference Test, llama-server HTTP 200 Anthropic, stale-model intersection, broken-CLI guard");

  // 5b. pickDefaultChatModel & sortChatModelsFirst deprioritize specialized utility models (e.g. codex-auto-review).
  const { pickDefaultChatModel, sortChatModelsFirst, isSpecializedModel } = await import("../src/lib/model-endpoint");
  assert(isSpecializedModel("codex-auto-review") && isSpecializedModel("codex-5.3-reserve"), "specialized review/reserve models are flagged");
  assert(!isSpecializedModel("gpt-6.3-astra") && !isSpecializedModel("claude-sonnet-4-6"), "general chat models are not flagged as specialized");
  const companyModels = ["text-embedding-3-small", "codex-auto-review", "codex-5.3-reserve", "gpt-6.3-astra", "claude-sonnet-4-6"];
  assert(pickDefaultChatModel(companyModels) === "gpt-6.3-astra", `pickDefaultChatModel skips specialized models (${pickDefaultChatModel(companyModels)})`);
  assert(pickDefaultChatModel(["codex-auto-review", "text-embedding-3-small"]) === "codex-auto-review", "pickDefaultChatModel falls back to specialized chat model before non-chat");
  const sortedCompany = sortChatModelsFirst(companyModels);
  assert(
    sortedCompany[0] === "gpt-6.3-astra" && sortedCompany[1] === "claude-sonnet-4-6" && sortedCompany[sortedCompany.length - 1] === "text-embedding-3-small",
    `sortChatModelsFirst ranks general > specialized > non-chat (${sortedCompany.join(", ")})`
  );

  // 6. Both stores keep the Anthropic address, the last Test, and import by ref.
  process.env.HOME = home;
  const { getDb } = await import("../src/db/client");
  getDb();
  const modelKeys = await import("../src/lib/model-keys");
  await modelKeys.saveModelEndpoint("u1", { label: "Fake", baseUrl: `${remote}/v1`, anthropicUrl: `${remote}/anthropic`, key: KEY, models: "" });
  let view = await modelKeys.getModelKeysView("u1");
  const id = view.endpoints[0].id;
  assert(view.editModel === "model-a", `editModel skips embedding/image models (${view.editModel})`);
  assert(view.endpoints[0].anthropicUrl === `${remote}/anthropic` && view.endpoints[0].anthropic && view.endpoints[0].lastTest === null, "the database keeps the Anthropic address");
  await modelKeys.testModelEndpoint("u1", id);
  view = await modelKeys.getModelKeysView("u1");
  assert(view.endpoints[0].lastTest?.ok === true && view.endpoints[0].lastTest.openai?.ok && view.endpoints[0].lastTest.anthropic?.ok, "the database keeps the rich last Test");
  assert((await modelKeys.harnessKeysFor("u1", "claude"))?.endpoints[0].bearer === true, "Claude Code's turn gets Bearer from the database");
  assert((await modelKeys.listModelEndpointModels("u1", id)).length === 8, "the database store reads the full list");
  const dbModelTest = await modelKeys.testModelEndpointModel("u1", { id, baseUrl: `${remote}/v1`, anthropicUrl: `${remote}/anthropic`, key: "", model: "missing-model" });
  assert(!dbModelTest.ok, "saved-key per-model test catches broken model");
  const importFailed = await modelKeys.importModelEndpoints("u1", ["codex:provider:fake", "codex:provider:envonly"]);
  assert(importFailed.length === 1 && importFailed[0].ref === "codex:provider:envonly", `import reports the one without a key (${JSON.stringify(importFailed)})`);
  assert((await modelKeys.getModelKeysView("u1")).endpoints.some((row) => row.label === "Fake" && row.models.join() === "model-b"), "the imported API keeps Codex's model");

  const runnerKeys = await import("../src/runner/keys");
  const saved = await runnerKeys.saveKey({ label: "Fake", baseUrl: `${remote}/v1`, anthropicUrl: `${remote}/anthropic`, key: KEY, models: "" });
  const runnerId = saved.view.endpoints[0].id;
  assert(saved.view.editModel === "model-a", `runner store editModel skips embedding/image models (${saved.view.editModel})`);
  const tested = await runnerKeys.testKey(runnerId);
  assert(tested.endpoints[0].lastTest?.ok === true && tested.endpoints[0].lastTest.openai?.ok && tested.endpoints[0].anthropicUrl === `${remote}/anthropic`, "the computer's file keeps the address and the rich last Test");
  const runnerDiscovered = await runnerKeys.discoverModels({ id: runnerId, baseUrl: `${remote}/v1`, anthropicUrl: `${remote}/anthropic`, key: "" });
  assert(runnerDiscovered.listed && runnerDiscovered.models.length === 8, "runner discoverModels reuses stored key");
  const runnerModelTest = await runnerKeys.testModel({ id: runnerId, baseUrl: `${remote}/v1`, anthropicUrl: `${remote}/anthropic`, key: "", model: "broken-200" });
  assert(!runnerModelTest.ok && /无可用渠道/.test(runnerModelTest.message) && runnerModelTest.openai?.ok === false && runnerModelTest.anthropic?.ok === false, `runner testModel catches broken model on both channels (${JSON.stringify(runnerModelTest)})`);
  const imported = await runnerKeys.importKeys(["claude:settings"]);
  assert(imported.failed.length === 0 && imported.view.endpoints.length === 2, `the computer's file imports by ref (${JSON.stringify(imported.failed)})`);
  assert(!JSON.stringify(imported.view).includes(KEY), "the view never holds a key");
  console.log("ok   both stores keep the Anthropic address, rich last Test, draft discovery, and per-model testing");

  server.close();
  fs.rmSync(temp, { recursive: true, force: true });
  console.log("check-model-api: pass");
  process.exit(0);
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : error);
  server.close();
  process.exit(1);
});
