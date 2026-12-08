// Settings › Model API: presets, import from Claude Code and Codex (read only), a separate
// Anthropic address and the way it takes the key, model servers without a key, Test, the model
// list, and both stores (the database, and the file on a member's computer).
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

const KEY = "sk-check-7f3a91";
// /v1/models answers Bearer KEY. /anthropic/v1/messages answers Bearer only, like OpenRouter.
// /strict/v1/messages refuses every key.
const server = http.createServer((req, res) => {
  const auth = req.headers.authorization ?? "";
  const apiKey = req.headers["x-api-key"];
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (req.url === "/v1/models") {
    if (auth !== `Bearer ${KEY}`) return send(401, { error: "no" });
    return send(200, { data: [{ id: "model-a" }, { id: "model-b" }, { id: "model-c" }] });
  }
  if (req.url === "/anthropic/v1/messages") {
    if (auth === `Bearer ${KEY}`) return send(400, { type: "error", error: { type: "invalid_request_error" } });
    if (apiKey) return send(401, { type: "error", error: { type: "authentication_error" } });
    return send(401, {});
  }
  if (req.url === "/strict/v1/messages") return send(401, { type: "error", error: { type: "authentication_error" } });
  send(404, {});
});

async function main() {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  // Plays a remote service: every call below carries a key, so its local address changes nothing.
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

  // 3. A separate Anthropic address: found to take Bearer; a refused one stops the save.
  const checked = await endpoint.checkEndpointInput({ label: "", baseUrl: `${remote}/v1`, anthropicUrl: `${remote}/anthropic/v1`, key: KEY, models: "" });
  assert(checked.verified && checked.anthropic && checked.anthropicAuth === "bearer", `Bearer Anthropic address ${JSON.stringify({ ...checked, key: "" })}`);
  assert(checked.anthropicUrl === `${remote}/anthropic`, `the address is kept as Claude Code takes it (${checked.anthropicUrl})`);
  assert(checked.models.join() === "model-a,model-b,model-c", "models are read from the service");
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
  console.log("ok   a separate Anthropic address: Bearer found, refused key stops the save, Claude Code gets both right");

  // 4. A model server on this computer needs no key.
  const local = await endpoint.checkEndpointInput({ label: "", baseUrl: "http://localhost:9/v1", key: "", models: "llama" });
  assert(local.key === endpoint.LOCAL_KEY && endpoint.isLocalAddress(local.baseUrl), "a local address is saved without a key");
  await endpoint.checkEndpointInput({ label: "", baseUrl: "https://api.example.invalid/v1", key: "", models: "m" }).then(
    () => assert(false, "a remote address needs a key"),
    (error: Error) => assert(/required/.test(error.message), error.message)
  );
  console.log("ok   Ollama and LM Studio need no key");

  // 5. Test and the model list.
  const passed = await endpoint.testEndpoint({ baseUrl: `${remote}/v1`, apiKey: KEY, anthropicUrl: `${remote}/anthropic` });
  assert(passed.ok && typeof passed.ms === "number", `Test passes ${JSON.stringify(passed)}`);
  const failed = await endpoint.testEndpoint({ baseUrl: `${remote}/v1`, apiKey: "wrong" });
  assert(!failed.ok && /rejected/.test(failed.message), `a wrong key fails Test ${JSON.stringify(failed)}`);
  assert((await endpoint.listServiceModels({ baseUrl: `${remote}/v1`, apiKey: KEY })).length === 3, "every model the service lists");
  console.log("ok   Test times the service and reports a refused key; the full model list is read");

  // 6. Both stores keep the Anthropic address, the last Test, and import by ref.
  process.env.HOME = home;
  const { getDb } = await import("../src/db/client");
  getDb();
  const modelKeys = await import("../src/lib/model-keys");
  await modelKeys.saveModelEndpoint("u1", { label: "Fake", baseUrl: `${remote}/v1`, anthropicUrl: `${remote}/anthropic`, key: KEY, models: "model-a" });
  let view = await modelKeys.getModelKeysView("u1");
  const id = view.endpoints[0].id;
  assert(view.endpoints[0].anthropicUrl === `${remote}/anthropic` && view.endpoints[0].anthropic && view.endpoints[0].lastTest === null, "the database keeps the Anthropic address");
  await modelKeys.testModelEndpoint("u1", id);
  view = await modelKeys.getModelKeysView("u1");
  assert(view.endpoints[0].lastTest?.ok === true, "the database keeps the last Test");
  assert((await modelKeys.harnessKeysFor("u1", "claude"))?.endpoints[0].bearer === true, "Claude Code's turn gets Bearer from the database");
  assert((await modelKeys.listModelEndpointModels("u1", id)).length === 3, "the database store reads the full list");
  const importFailed = await modelKeys.importModelEndpoints("u1", ["codex:provider:fake", "codex:provider:envonly"]);
  assert(importFailed.length === 1 && importFailed[0].ref === "codex:provider:envonly", `import reports the one without a key (${JSON.stringify(importFailed)})`);
  assert((await modelKeys.getModelKeysView("u1")).endpoints.some((row) => row.label === "Fake" && row.models.join() === "model-b"), "the imported API keeps Codex's model");

  const runnerKeys = await import("../src/runner/keys");
  const saved = await runnerKeys.saveKey({ label: "Fake", baseUrl: `${remote}/v1`, anthropicUrl: `${remote}/anthropic`, key: KEY, models: "" });
  const runnerId = saved.view.endpoints[0].id;
  const tested = await runnerKeys.testKey(runnerId);
  assert(tested.endpoints[0].lastTest?.ok === true && tested.endpoints[0].anthropicUrl === `${remote}/anthropic`, "the computer's file keeps the address and the last Test");
  const imported = await runnerKeys.importKeys(["claude:settings"]);
  assert(imported.failed.length === 0 && imported.view.endpoints.length === 2, `the computer's file imports by ref (${JSON.stringify(imported.failed)})`);
  assert(!JSON.stringify(imported.view).includes(KEY), "the view never holds a key");
  console.log("ok   both stores keep the Anthropic address and last Test, and import by ref");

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
