#!/usr/bin/env bash
#
# Release DeepR to oaks as an immutable, tagged release. Run from a workstation
# (Git Bash on Windows, or Linux) inside this repo, with Node 20+ and npm on PATH.
#
#   bash deploy/deploy.sh <tag>              # ship tag <tag> (must be on origin/main)
#   bash deploy/deploy.sh --rollback [tag]   # switch back to <tag>, or to "previous"
#   bash deploy/deploy.sh --build-only x.tar # local check: build HEAD's release tarball
#
# <tag> looks like v2026.12.28-1 and must name a commit already on origin/main
# (the script fetches origin first). The frontend is built HERE, from a clean
# `git archive` of the tag (npm ci + vite build), and only runtime files are shipped:
# start.js server.js lib dist package.json. Nothing is built or installed on oaks.
#
# Each release is extracted once into /opt/deepr/releases/<tag>, with a VERSION file
# (tag=, commit=, deployed=) that /healthz reports. /opt/deepr/current is a symlink,
# switched atomically; /opt/deepr/previous records what it pointed at before. After a
# restart, http://127.0.0.1:9010/healthz on oaks must report the new version and
# configured:true within 15 tries, or current is switched back and the script exits
# non-zero. Current + 3 previous releases are kept.
#
# Idempotent: re-running with a tag already on disk (same commit) reuses it, and
# does nothing more if it is already current and healthy.
#
# Env overrides:
#   DEEPR_HOST   ssh host alias (default: oaks)
#   DEEPR_SSH    ssh command incl. host (default: ssh -i ~/.ssh/id_ed25519 -o IdentitiesOnly=yes -o BatchMode=yes $DEEPR_HOST)
#
# Remote commands run with `sudo -n` (no password prompt). This script never reads or
# prints /etc/deepr/deepr.env; it only checks, on the host, that DEEPR_API_KEY is set.

set -euo pipefail
# No MSYS_NO_PATHCONV here: Git Bash must keep converting local paths such as the
# mktemp files for native git.exe and npm. Remote paths only ever travel inside one
# quoted ssh command string, which is never converted.

DEEPR_HOST="${DEEPR_HOST:-oaks}"
KEY_OPTS="-i $HOME/.ssh/id_ed25519 -o IdentitiesOnly=yes -o BatchMode=yes"
read -r -a SSH <<<"${DEEPR_SSH:-ssh $KEY_OPTS $DEEPR_HOST}"
TAG_RE='^v[0-9]{4}\.[0-9]{2}\.[0-9]{2}-[0-9]+$'
RUNTIME_FILES=(start.js server.js lib dist package.json)

log() { printf '[deepr-deploy] %s\n' "$*"; }
die() { printf '[deepr-deploy] ERROR: %s\n' "$*" >&2; exit 1; }
usage() { sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

# Runs on oaks as root. Quoted heredoc: nothing in it is expanded locally.
remote_script() { cat <<'REMOTE'
set -euo pipefail
mode=$1 tag=$2 sha=$3 tarball=$4
base=/opt/deepr rel=/opt/deepr/releases envf=/etc/deepr/deepr.env unit=deepr
url=http://127.0.0.1:9010/healthz
TAG_RE='^v[0-9]{4}\.[0-9]{2}\.[0-9]{2}-[0-9]+$'
log() { printf '[oaks] %s\n' "$*"; }
die() { printf '[oaks] ERROR: %s\n' "$*" >&2; exit 1; }
trap 'if [ "$tarball" != - ]; then rm -f -- "$tarball"; fi' EXIT

# --- Validate arguments (they came over ssh) --------------------------------
case $mode in
  deploy)
    [[ $tag =~ $TAG_RE ]] || die "bad tag"
    [[ $sha =~ ^[0-9a-f]{40}$ ]] || die "bad commit"
    [[ $tarball =~ ^/tmp/deepr-release\.[A-Za-z0-9]{10}$ ]] || die "bad upload path"
    [ -f "$tarball" ] && [ ! -L "$tarball" ] || die "upload missing" ;;
  rollback)
    [ "$tag" = - ] || [[ $tag =~ $TAG_RE ]] || die "bad tag" ;;
  *) die "bad mode" ;;
esac

# --- Preflight -----------------------------------------------------------------
command -v curl >/dev/null || die "curl is not installed"
[ -x /usr/local/bin/node ] || die "/usr/local/bin/node is missing"
major=$(/usr/local/bin/node -p 'process.versions.node.split(".")[0]')
[ "$major" -ge 20 ] || die "node 20+ required (found $major)"
systemctl cat "$unit.service" >/dev/null 2>&1 || die "$unit.service is not installed (see README: one-time setup)"
[ -f "$envf" ] || die "$envf is missing (see README: one-time setup)"
[ "$(stat -c '%u:%g %a' "$envf")" = "0:0 600" ] || die "$envf must be root:root 0600"
# Checked without printing anything from the file. Accepts KEY=value, KEY="value", KEY='value'.
q="'"
grep -Eq "^[[:space:]]*DEEPR_API_KEY=[\"$q]?[^\"$q[:space:]#]" "$envf" \
  || die "$envf has no non-empty DEEPR_API_KEY; refusing to deploy"

relver() { sed -n 's/^tag=//p' "$1/VERSION" 2>/dev/null; }
switch_to() {   # atomic: build the new link beside current, then rename over it
  ln -sfn "$1" "$base/current.new"
  mv -T "$base/current.new" "$base/current"
  cp "$1/VERSION" "$base/VERSION"
  touch "$1"    # mtime = last made current; pruning keeps the most recent
}
healthy() {     # healthy <expected version>
  local body
  for _ in $(seq 1 15); do
    sleep 1
    body=$(curl -fsS -m 5 "$url" 2>/dev/null) || continue
    case $body in *'"ok":true,"configured":true,"version":"'"$1"'"'*) return 0 ;; esac
  done
  return 1
}

install -d -m 755 "$base" "$rel"
rm -rf -- "$rel"/.incoming-*
# current counts only if it is a symlink: GNU readlink -f prints a path that does not
# exist (first deploy), which would record a self-referencing "previous".
cur=
if [ -L "$base/current" ]; then cur=$(readlink -f "$base/current" 2>/dev/null || true); fi
old_prev=$(cat "$base/previous" 2>/dev/null || true)

if [ "$mode" = deploy ]; then
  target="$rel/$tag"
  if [ -f "$target/VERSION" ]; then
    have=$(sed -n 's/^commit=//p' "$target/VERSION")
    [ "$have" = "$sha" ] || die "release $tag already exists at commit ${have:0:12}, not ${sha:0:12}"
    log "release $tag already on disk; reusing it"
  else
    rm -rf -- "$target"           # leftover without VERSION = incomplete
    incoming="$rel/.incoming-$tag"
    mkdir -m 755 "$incoming"
    tar -xf "$tarball" -C "$incoming" --no-same-owner --no-same-permissions || die "extract failed"
    [ -f "$incoming/start.js" ] && [ -f "$incoming/server.js" ] || die "archive has no start.js/server.js"
    [ -f "$incoming/dist/index.html" ] || die "archive has no built frontend (dist/index.html)"
    printf 'tag=%s\ncommit=%s\ndeployed=%s\n' "$tag" "$sha" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$incoming/VERSION"
    # Owned by root, world-readable (and directories traversable) so the unit's
    # DynamicUser can read it but not change it.
    chown -R root:root "$incoming"
    chmod -R u+rwX,go-w,go+rX "$incoming"
    mv -T "$incoming" "$target"
    log "extracted $tag (${sha:0:12})"
  fi
  if [ "$target" = "$cur" ] && healthy "$tag"; then
    log "$tag is already current and healthy; nothing to do"
    cat "$base/VERSION"
    exit 0
  fi
else
  if [ "$tag" = - ]; then target="$old_prev"; else target="$rel/$tag"; fi
  [ -n "$target" ] || die "no previous release recorded"
  [ -f "$target/VERSION" ] || die "no such release: $target"
  [ "$target" != "$cur" ] || die "$target is already current"
fi

want=$(relver "$target")
fallback="$cur"
if [ -n "$cur" ] && [ "$cur" != "$target" ]; then
  printf '%s\n' "$cur" > "$base/previous"
elif [ "$cur" = "$target" ]; then
  fallback="$old_prev"          # re-deploying the current (unhealthy) release
fi

systemctl is-enabled -q "$unit" 2>/dev/null || systemctl enable -q "$unit"
log "switching current -> $target"
switch_to "$target"
systemctl restart "$unit"

if ! healthy "$want"; then
  if [ -z "$fallback" ] || [ ! -f "$fallback/VERSION" ]; then
    die "health check FAILED and there is no previous release to return to"
  fi
  log "health check FAILED; switching back to $fallback"
  switch_to "$fallback"
  if [ -n "$old_prev" ]; then printf '%s\n' "$old_prev" > "$base/previous"; else rm -f "$base/previous"; fi
  systemctl restart "$unit"
  if healthy "$(relver "$fallback")"; then
    die "$target failed its health check; back on $fallback and it is serving"
  fi
  die "$target failed its health check AND $fallback is not serving — needs a human"
fi

# Keep current + 3 previous (most recently current first); "previous" is always kept.
prev=$(cat "$base/previous" 2>/dev/null || true)
keep=3
if [ -n "$prev" ] && [ -d "$prev" ]; then keep=2; fi
ls -1dt "$rel"/v* | while IFS= read -r d; do
  if [ "$d" = "$target" ] || [ "$d" = "$prev" ]; then continue; fi
  if [ "$keep" -gt 0 ]; then keep=$((keep - 1)); continue; fi
  log "pruning $(basename "$d")"
  rm -rf -- "$d"
done

log "healthy"
cat "$base/VERSION"
REMOTE
}

# One command string for ssh: every argument has already been validated against a
# strict pattern (mode word, tag, 40-hex sha, /tmp/deepr-release.XXXXXXXXXX or "-"),
# so nothing needs quoting, and Git Bash never path-converts a lone /tmp/... argument.
run_remote() { remote_script | "${SSH[@]}" "sudo -n bash -s -- $*"; }

# Build the release tarball for commit $1 into file $2: clean export of the commit,
# npm ci + vite build of the frontend, then only the runtime files.
build_release() {
  local sha=$1 out=$2 src
  command -v npm >/dev/null || die "npm is not on PATH (needed to build the frontend)"
  local major
  major=$(node -p 'process.versions.node.split(".")[0]') || die "node is not on PATH"
  [ "$major" -ge 20 ] || die "node 20+ required locally to build (found $major)"

  src=$(mktemp -d)
  BUILD_DIR=$src
  git archive --format=tar "$sha" | tar -xf - -C "$src"
  [ -f "$src/frontend/package-lock.json" ] || die "frontend/package-lock.json missing at ${sha:0:12}"
  log "building frontend from a clean export of ${sha:0:12}"
  npm --prefix "$src/frontend" ci --no-audit --no-fund --loglevel=error
  npm --prefix "$src/frontend" run build --silent
  [ -f "$src/dist/index.html" ] || die "frontend build produced no dist/index.html"
  tar -C "$src" --owner=0 --group=0 -cf "$out" "${RUNTIME_FILES[@]}"
}

case "${1:-}" in
  -h|--help) usage 0 ;;
  "") usage 2 ;;
  --rollback)
    tag="${2:--}"
    [ "$tag" = - ] || [[ "$tag" =~ $TAG_RE ]] || die "bad tag '$tag' (want e.g. v2026.12.28-1)"
    log "rolling back on $DEEPR_HOST to ${2:-previous}"
    run_remote rollback "$tag" - -
    ;;
  --build-only)
    # Local check, no ssh: build the release tarball for HEAD's committed tree.
    out="${2:-}"
    [ -n "$out" ] && [ $# -eq 2 ] || die "usage: bash deploy/deploy.sh --build-only <out.tar>"
    # GNU tar reads "C:/x.tar" as host:path; use a POSIX path on Git Bash, and make
    # a relative path absolute before the cd below.
    if command -v cygpath >/dev/null 2>&1; then out=$(cygpath -u "$out"); fi
    case "$out" in /*) ;; *) out="$PWD/$out" ;; esac
    cd "$(git rev-parse --show-toplevel)"
    sha=$(git rev-parse --verify HEAD^{commit})
    BUILD_DIR=
    trap 'if [ -n "$BUILD_DIR" ]; then rm -rf "$BUILD_DIR"; fi' EXIT
    build_release "$sha" "$out"
    log "wrote $out for ${sha:0:12}:"
    tar -tf "$out" | sort | sed 's/^/  /'
    ;;
  -*) usage 2 ;;
  *)
    tag="$1"
    [ $# -eq 1 ] || die "usage: bash deploy/deploy.sh <tag>"
    [[ "$tag" =~ $TAG_RE ]] || die "bad tag '$tag' (want e.g. v2026.12.28-1)"
    cd "$(git rev-parse --show-toplevel)"
    log "fetching origin"
    git fetch --quiet origin main --tags
    sha=$(git rev-parse --verify --quiet "refs/tags/$tag^{commit}") \
      || die "no tag $tag (tag a commit on main and push the tag first)"
    git merge-base --is-ancestor "$sha" origin/main || die "$tag (${sha:0:12}) is not on origin/main"

    tmp=$(mktemp)
    BUILD_DIR=
    trap 'rm -f "$tmp"; if [ -n "$BUILD_DIR" ]; then rm -rf "$BUILD_DIR"; fi' EXIT
    build_release "$sha" "$tmp"

    remote_tmp=$("${SSH[@]}" 'mktemp /tmp/deepr-release.XXXXXXXXXX')
    remote_tmp=${remote_tmp%$'\r'}
    [[ "$remote_tmp" =~ ^/tmp/deepr-release\.[A-Za-z0-9]{10}$ ]] || die "unexpected remote temp path"
    log "uploading $tag (${sha:0:12}) to $DEEPR_HOST"
    "${SSH[@]}" "cat > $remote_tmp" <"$tmp"
    run_remote deploy "$tag" "$sha" "$remote_tmp"
    log "deployed $tag at commit $sha"
    ;;
esac
