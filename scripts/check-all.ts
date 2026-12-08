/**
 * H-P5-28: run every harness E2E check in scripts/check-*.ts.
 * Run: npm run check:harness
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = path.join(process.cwd(), "scripts");
const files = fs
  .readdirSync(dir)
  .filter((f) => /^check-.*\.ts$/.test(f) && f !== "check-all.ts")
  .sort();
const tsx = path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs");
const failed: string[] = [];
for (const file of files) {
  // Each check gets its own temp folder. Fake harnesses a check leaves running (a runner killed
  // mid-turn orphans them) are stopped by that folder in their command line, then it is removed.
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-check-"));
  const run = spawnSync(process.execPath, [tsx, path.join(dir, file)], {
    encoding: "utf8",
    env: { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp },
  });
  if (process.platform !== "win32") spawnSync("pkill", ["-KILL", "-f", temp]);
  fs.rmSync(temp, { recursive: true, force: true });
  const out = `${run.stdout}${run.stderr}`.trim().split("\n");
  if (run.status === 0) {
    console.log(`ok   ${file}  ${out[out.length - 1] ?? ""}`);
  } else {
    failed.push(file);
    const err = out.find((l) => l.startsWith("Error")) ?? out[out.length - 1] ?? "";
    console.log(`FAIL ${file}  ${err}`);
  }
}
console.log(`\n${files.length - failed.length}/${files.length} checks pass`);
process.exit(failed.length ? 1 : 0);
