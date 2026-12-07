#!/usr/bin/env bash
# Installs a newer TaCos server release on its own. tacos-auto-update.timer runs it every
# 15 minutes as root.
#  1. Reads the latest published release of TACOS_UPDATE_REPO (default Lin-Yuying/TaCos).
#  2. Does nothing when that version is not newer than /opt/tacos/app, or failed here before.
#  3. Downloads TaCos-Server-<version>-linux-x64.tar.gz and checks it against the sha256
#     GitHub lists for the file. No digest, no install.
#  4. Runs install.sh from the release, which backs up, swaps the app and checks /api/health.
#  5. If the server does not come back on the new version, runs rollback.sh, and records
#     the version so it is not tried again.
# Turn it off with TACOS_AUTO_UPDATE=0 in /etc/tacos/env.
# Check without installing: sudo /opt/tacos/deploy/auto-update.sh --dry-run
set -euo pipefail

ENV_FILE=/etc/tacos/env
NODE=/opt/tacos/node/bin/node
APP=/opt/tacos/app
STATE=/var/lib/tacos/auto-update
DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

setting() { sed -n "s/^$1=//p" "$ENV_FILE" 2>/dev/null | head -1; }
if [ "$(setting TACOS_AUTO_UPDATE)" = "0" ]; then
  echo "Automatic updates are off (TACOS_AUTO_UPDATE=0)."
  exit 0
fi
REPO="$(setting TACOS_UPDATE_REPO)"
REPO="${REPO:-Lin-Yuying/TaCos}"
PORT="$(setting PORT)"
PORT="${PORT:-3200}"

install -d -m 700 "$STATE"
exec 9>"$STATE/lock"
flock -n 9 || { echo "Another update is running."; exit 0; }

CURRENT="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$APP/package.json" 2>/dev/null | head -1)"
RELEASE="$(curl -fsSL --max-time 30 -H "Accept: application/vnd.github+json" "https://api.github.com/repos/$REPO/releases/latest")"

# Prints: version, download URL, sha256, and "newer" or "same".
read -r VERSION URL SHA NEWER < <(printf '%s' "$RELEASE" | CURRENT="$CURRENT" "$NODE" -e '
let s = "";
process.stdin.on("data", (d) => (s += d)).on("end", () => {
  const release = JSON.parse(s);
  const version = String(release.tag_name || "").replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+$/.test(version) || release.draft || release.prerelease) return console.log("- - - same");
  const asset = (release.assets || []).find((a) => a.name === `TaCos-Server-${version}-linux-x64.tar.gz`);
  const sha = asset && /^sha256:[0-9a-f]{64}$/.test(asset.digest || "") ? asset.digest.slice(7) : "-";
  const parts = (v) => v.split(".").map(Number);
  const [a, b] = [parts(version), parts(process.env.CURRENT || "0.0.0")];
  const newer = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  console.log(version, asset ? asset.browser_download_url : "-", sha, newer > 0 ? "newer" : "same");
});')

if [ "$NEWER" != "newer" ]; then
  echo "TaCos ${CURRENT:-unknown} is current (latest release: ${VERSION})."
  exit 0
fi
if [ -f "$STATE/failed-$VERSION" ]; then
  echo "TaCos $VERSION failed to install here before; not trying again. Remove $STATE/failed-$VERSION to retry."
  exit 0
fi
if [ "$URL" = "-" ] || [ "$SHA" = "-" ]; then
  echo "Release $VERSION has no server package with a sha256 digest; not installing." >&2
  exit 1
fi
echo "Updating TaCos ${CURRENT:-unknown} to $VERSION."
[ "$DRY_RUN" = 1 ] && { echo "Dry run: would download $URL"; exit 0; }

WORK="$(mktemp -d /tmp/tacos-update.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT
curl -fsSL --max-time 600 -o "$WORK/server.tar.gz" "$URL"
echo "$SHA  $WORK/server.tar.gz" | sha256sum -c --quiet - || { echo "The download does not match the release digest; not installing." >&2; exit 1; }
tar -xzf "$WORK/server.tar.gz" -C "$WORK"
PAYLOAD_VERSION="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$WORK/payload/package.json" | head -1)"
[ "$PAYLOAD_VERSION" = "$VERSION" ] || { echo "The package says version $PAYLOAD_VERSION, the release says $VERSION; not installing." >&2; exit 1; }

if (cd "$WORK" && ./deploy/install.sh ./payload); then
  echo "TaCos $VERSION installed."
  exit 0
fi

touch "$STATE/failed-$VERSION"
RUNNING="$(curl -fsS --max-time 5 "http://127.0.0.1:$PORT/api/health" 2>/dev/null | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).version||""))}catch{}})' || true)"
if [ -n "$CURRENT" ] && [ "$RUNNING" = "$CURRENT" ] && [ "$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$APP/package.json" | head -1)" = "$CURRENT" ]; then
  echo "Install of $VERSION stopped before replacing $CURRENT; the server still runs $CURRENT." >&2
  exit 1
fi
echo "TaCos $VERSION did not come up; rolling back to ${CURRENT:-the previous version}." >&2
/opt/tacos/deploy/rollback.sh
exit 1
