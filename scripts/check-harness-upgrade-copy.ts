/**
 * Upgrade replaces the copy of a harness that TaCos runs, and says so when it could not.
 * A computer can hold two copies of Claude Code (npm under ~/.local and npm under nvm);
 * `claude update` may upgrade the other one and still print "Successfully updated".
 * Run: npx tsx scripts/check-harness-upgrade-copy.ts  (fake npm and claude, no network)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { clearHarnessDetectCache } from "../src/lib/harness/detect-bin";
import { upgradeHarnessRecipe } from "../src/lib/harness/install-recipes";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

if (process.platform === "win32") {
  console.log("check-harness-upgrade-copy: skipped on Windows (shell scripts)");
  process.exit(0);
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tacos-upgrade-copy-"));
  try {
    // The copy TaCos runs: <prefix>/bin/claude -> <prefix>/lib/node_modules/@anthropic-ai/claude-code/bin/claude
    const used = path.join(root, "used");
    const other = path.join(root, "other");
    const fakeBin = path.join(root, "fake-bin");
    const npmLog = path.join(root, "npm.log");
    for (const prefix of [used, other]) {
      const pkgDir = path.join(
        prefix,
        "lib",
        "node_modules",
        "@anthropic-ai",
        "claude-code",
      );
      fs.mkdirSync(path.join(pkgDir, "bin"), { recursive: true });
      fs.writeFileSync(path.join(pkgDir, "VERSION"), "1.0.0 (Claude Code)\n");
      const script = path.join(pkgDir, "bin", "claude");
      fs.writeFileSync(
        script,
        [
          "#!/bin/sh",
          `here="${pkgDir}"`,
          'if [ "$1" = "--version" ]; then cat "$here/VERSION"; exit 0; fi',
          // `claude update` upgrades the other copy and reports success.
          `if [ "$1" = "update" ]; then echo "2.0.0 (Claude Code)" > "${path.join(other, "lib", "node_modules", "@anthropic-ai", "claude-code", "VERSION")}"; echo "Successfully updated"; exit 0; fi`,
          "exit 0",
        ].join("\n"),
      );
      fs.chmodSync(script, 0o755);
      fs.mkdirSync(path.join(prefix, "bin"), { recursive: true });
      fs.symlinkSync(script, path.join(prefix, "bin", "claude"));
    }
    fs.mkdirSync(fakeBin);
    fs.writeFileSync(
      path.join(fakeBin, "npm"),
      [
        "#!/bin/sh",
        `echo "$@" >> "${npmLog}"`,
        'if [ -n "$FAKE_NPM_FAIL" ]; then echo "npm ERR! fake failure" >&2; exit 1; fi',
        'prefix=""; while [ $# -gt 0 ]; do if [ "$1" = "--prefix" ]; then prefix="$2"; shift; fi; shift; done',
        'if [ -n "$prefix" ]; then echo "2.0.0 (Claude Code)" > "$prefix/lib/node_modules/@anthropic-ai/claude-code/VERSION"; fi',
        "exit 0",
      ].join("\n"),
    );
    fs.chmodSync(path.join(fakeBin, "npm"), 0o755);

    process.env.PATH = `${fakeBin}${path.delimiter}${process.env.PATH ?? ""}`;
    process.env.TACOS_CLAUDE_BIN = path.join(used, "bin", "claude");

    const upgraded = await upgradeHarnessRecipe("claude");
    assert(
      upgraded.ok && upgraded.version?.startsWith("2.0.0"),
      `upgrade replaces the copy TaCos runs (${JSON.stringify(upgraded)})`,
    );
    assert(
      fs
        .readFileSync(npmLog, "utf8")
        .includes(`--prefix ${fs.realpathSync(used)}`),
      "npm is pointed at that copy's own prefix",
    );
    console.log("ok   npm upgrades the copy TaCos runs, under its own prefix");

    // Back to 1.0.0; npm fails now, and `claude update` only moves the other copy.
    fs.writeFileSync(
      path.join(
        used,
        "lib",
        "node_modules",
        "@anthropic-ai",
        "claude-code",
        "VERSION",
      ),
      "1.0.0 (Claude Code)\n",
    );
    clearHarnessDetectCache();
    process.env.FAKE_NPM_FAIL = "1";
    const missed = await upgradeHarnessRecipe("claude");
    assert(
      !missed.ok,
      `an upgrade that left this copy at 1.0.0 is not reported as done (${JSON.stringify(missed)})`,
    );
    assert(
      /still 1\.0\.0/.test(missed.message) &&
        /another copy/.test(missed.message),
      `the failure says which copy stayed behind (${missed.message})`,
    );
    console.log(
      "ok   an upgrade that only moved another copy is reported as failed",
    );

    console.log("check-harness-upgrade-copy: pass");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
