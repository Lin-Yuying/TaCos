const { execFile, spawn } = require("node:child_process");
const { promisify } = require("node:util");
const execFileAsync=promisify(execFile);
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

// The Mac build has no Developer ID, and the system's updater refuses to install an app
// without one. So on the Mac TaCos fetches the release's own zip and swaps its bundle:
// the file has to match the hash the release lists, and the app inside has to be TaCos at
// the version offered, with an intact signature, before anything is replaced.

const RELEASE_BASE = "https://github.com/Lin-Yuying/TaCos/releases/download";
const APP_ID = "app.tacos.desktop";
const STALL_MS = 60_000;

// Waits for this process to end, puts the new bundle in place, restores the old one if
// that fails, and opens whichever one is there. If this process never ends, nothing changes.
const SWAP_SCRIPT = `
pid=$1 new=$2 target=$3 pending=$4
shift 4
tries=0
while kill -0 "$pid" 2>/dev/null; do
  tries=$((tries + 1))
  [ "$tries" -gt 240 ] && exit 1
  sleep 0.25
done
old="$target.updating-old"
rm -rf "$old"
if ! mv "$target" "$old"; then
  if [ "\${TACOS_SWAP_NO_RELAUNCH:-0}" != "1" ]; then
    open -n "$target" --args "$@"
  fi
  exit 1
fi
if mv "$new" "$target"; then
  rm -rf "$old" "$pending"
else
  rm -rf "$target"
  mv "$old" "$target"
fi
xattr -dr com.apple.quarantine "$target" 2>/dev/null
if [ "\${TACOS_SWAP_NO_RELAUNCH:-0}" != "1" ]; then
  open -n "$target" --args "$@"
fi
`;

function bundleOf(exePath) {
  const at = exePath.indexOf(".app/");
  return at >= 0 ? exePath.slice(0, at + 4) : null;
}

// Running from the disk image, or from where macOS isolates a downloaded app, there is
// nothing lasting to replace. Neither can a person without write access replace it.
function canReplace(bundle) {
  if (!bundle || bundle.startsWith("/Volumes/") || bundle.includes("/AppTranslocation/")) return false;
  try {
    fs.accessSync(bundle, fs.constants.W_OK);
    fs.accessSync(path.dirname(bundle), fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function zipFor(files, arch) {
  return (files || []).find((file) => {
    const name = String(file.url || "");
    return name.endsWith(".zip") && /arm64/.test(name) === (arch === "arm64");
  });
}

async function sha512Of(file) {
  const hash = crypto.createHash("sha512");
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest("base64");
}

async function fetchZip({ net, url, dest, total, onProgress, signal }) {
  const abort = new AbortController();
  let stall = setTimeout(() => abort.abort(), STALL_MS);
  const maxBytes = Math.max(512 * 1024 * 1024, Math.ceil((Number(total) || 0) * 1.2));
  try {
    const response = await net.fetch(url, { signal: signal ? AbortSignal.any([signal, abort.signal]) : abort.signal });
    if (!response.ok || !response.body) throw new Error(`Download failed with HTTP ${response.status}`);
    let got = 0;
    const counted = Readable.fromWeb(response.body);
    counted.on("data", (chunk) => {
      got += chunk.length;
      if (got > maxBytes) {
        counted.destroy(new Error("Downloaded update exceeds maximum allowed size"));
        abort.abort();
        return;
      }
      clearTimeout(stall);
      stall = setTimeout(() => abort.abort(), STALL_MS);
      if (total) onProgress(Math.min(100, (got / total) * 100));
    });
    await pipeline(counted, fs.createWriteStream(dest));
  } finally {
    clearTimeout(stall);
  }
}

async function plistValue(appPath, key, signal) {
  return (await execFileAsync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, path.join(appPath, "Contents/Info.plist")], {
    encoding: "utf8", signal, timeout: 30000,
  })).stdout.trim();
}

async function directoryBytes(root,signal){let total=0;const stack=[root];while(stack.length){signal?.throwIfAborted();const dir=stack.pop();for(const entry of await fs.promises.readdir(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isDirectory())stack.push(file);else if(entry.isFile())total+=(await fs.promises.stat(file)).size;}}return total;}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Removes a directory resiliently on macOS, where Spotlight / Gatekeeper / codesign
 * can transiently hold files inside an unpacked .app bundle and cause ENOTEMPTY/EBUSY.
 */
async function removeDirRobust(target, { log = () => {}, signal, allowRenameAside = false } = {}) {
  signal?.throwIfAborted();
  try {
    await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    return true;
  } catch (rmErr) {
    signal?.throwIfAborted();
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await execFileAsync("/bin/rm", ["-rf", "--", target], { signal, timeout: 30000 });
        if (!fs.existsSync(target)) return true;
      } catch {
        if (attempt === 0) await sleep(200);
      }
    }
    if (!fs.existsSync(target)) return true;
    if (allowRenameAside) {
      const aside = path.join(path.dirname(target), `.stale-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`);
      try {
        await fs.promises.rename(target, aside);
        log(`app update: moved locked directory aside (${path.basename(target)} -> ${path.basename(aside)})`);
        void fs.promises.rm(aside, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 }).catch(() => {});
        return true;
      } catch {
        /* fall through and rethrow original error */
      }
    }
    throw rmErr;
  }
}

/** Downloads and checks version `info.version`. Returns where the checked app and its folder are. */
async function prepare({ net, userData, info, arch, log, onProgress, signal, onStage=()=>{},bundle }) {
  const file = zipFor(info.files, arch);
  if (!file || !file.sha512) throw new Error(`The release has no zip for ${arch}`);
  if(!/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(info.version))throw new Error("Invalid release version");
  if (!/^[A-Za-z0-9._-]+\.zip$/.test(String(file.url || ""))) throw new Error("Invalid release archive name");
  const pending = path.join(userData, "pending-update");
  const dir = path.join(pending, info.version);
  await fs.promises.mkdir(dir, { recursive: true });
  const disk=await fs.promises.statfs(dir);const appBytes=bundle?await directoryBytes(bundle,signal):0;const required=(Number(file.size)||0)*6+appBytes*2;
  if(disk.bavail*disk.bsize<required)throw new Error("Free disk space before downloading this update");
  for (const name of await fs.promises.readdir(pending)) {
    if (name !== info.version) {
      try {
        await removeDirRobust(path.join(pending, name), { log, signal, allowRenameAside: false });
      } catch (cleanupErr) {
        // Stale folders from older versions must never block installing the new version.
        log(`app update: skipped stale directory ${name} (${cleanupErr?.code || cleanupErr?.message || cleanupErr})`);
      }
    }
  }

  if(bundle){const targetDisk=await fs.promises.statfs(path.dirname(bundle));if(targetDisk.bavail*targetDisk.bsize<appBytes*2)throw new Error("Free disk space before installing this update");}
  signal?.throwIfAborted();
  const zip = path.join(dir, path.basename(file.url));
  const have = fs.existsSync(zip) && (await sha512Of(zip)) === file.sha512;
  if (!have) {
    const url = `${RELEASE_BASE}/v${info.version}/${file.url}`;
    log(`app update fetch ${url}`);
    onStage("downloading");
    try{await fetchZip({ net, url, dest: zip, total: file.size, onProgress, signal });}catch(error){await fs.promises.rm(zip,{force:true});throw error;}
    if ((await sha512Of(zip)) !== file.sha512) {
      await fs.promises.rm(zip, { force: true });
      throw new Error("The downloaded file does not match the hash the release lists");
    }
  }

  // Clean any prior unpack folders best-effort, then unpack into a unique directory so a
  // transiently locked folder from an earlier attempt can never trigger ENOTEMPTY.
  for (const name of await fs.promises.readdir(dir)) {
    if (name === "unpacked" || name.startsWith("unpacked-") || name.startsWith(".stale-")) {
      await removeDirRobust(path.join(dir, name), { log, signal, allowRenameAside: true }).catch((cleanupErr) => {
        log(`app update: kept busy unpack dir ${name} (${cleanupErr?.code || cleanupErr?.message || cleanupErr})`);
      });
    }
  }
  const unpacked = path.join(dir, `unpacked-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`);
  await fs.promises.mkdir(unpacked, { recursive: true });
  log("app update: unpacking");onStage("unpacking");
  try {
  await execFileAsync("/usr/bin/ditto", ["-xk", zip, unpacked],{signal,timeout:300000});
  const name = (await fs.promises.readdir(unpacked)).find((entry) => entry.endsWith(".app"));
  if (!name) throw new Error("The downloaded zip holds no app");
  const appPath = path.join(unpacked, name);
  const appStat = await fs.promises.lstat(appPath);
  if (!appStat.isDirectory() || appStat.isSymbolicLink()) {
    throw new Error("The downloaded app bundle is not a regular directory");
  }
  const id = await plistValue(appPath, "CFBundleIdentifier",signal);
  const version = await plistValue(appPath, "CFBundleShortVersionString",signal);
  if (id !== APP_ID || version !== info.version) {
    throw new Error(`The downloaded app is ${id} ${version}, not ${APP_ID} ${info.version}`);
  }
  log("app update: checking signature");onStage("verifying");
  await execFileAsync("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath], { signal,timeout:120000 });
  log(`app update ${info.version} checked and ready`);
  return { appPath, dir };
  }catch(error){await removeDirRobust(unpacked,{log,allowRenameAside:true}).catch(()=>{});throw error;}
}

/** Starts the swap. The caller then quits; the swap waits for that. */
function startSwap({ appPath, dir, target, args, relaunch = true }) {
  const child = spawn("/bin/sh", ["-c", SWAP_SCRIPT, "sh", String(process.pid), appPath, target, dir, ...args], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, TACOS_SWAP_NO_RELAUNCH: relaunch ? "0" : "1" },
  });
  child.unref();
}

module.exports = { bundleOf, canReplace, zipFor, removeDirRobust, prepare, startSwap, SWAP_SCRIPT };
