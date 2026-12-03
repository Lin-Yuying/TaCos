import assert from "node:assert/strict";
import { enabledAmbientCodexMcpNames } from "../src/lib/harness/adapters/codex-ambient-mcp";

const fixture = [
  { name: "tacos", enabled: true },
  { name: "extra-tools", enabled: true },
  { name: "extra-tools", enabled: true },
  { name: "disabled", enabled: false },
  { name: 'break".new', enabled: true },
  { name: "unsafe-name", enabled: "true" },
  null,
];
assert.deepEqual(enabledAmbientCodexMcpNames(JSON.stringify(fixture)), ["extra-tools"]);
assert.deepEqual(enabledAmbientCodexMcpNames("not json"), []);
console.log("check-codex-ambient-mcp: pass");
