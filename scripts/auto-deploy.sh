#!/usr/bin/env bash
# Auto-deploy for the VertexLumia server. Run every 2 minutes by the vertexlumia-deploy systemd timer
# (installed by scripts/install-auto-deploy.sh). Logs: sudo journalctl -u vertexlumia-deploy -f
#
# It follows whichever branch is checked out in the app folder. To follow another branch, check it out once:
#   cd /VertexLumia && git checkout main
#
# Each run: fetch the branch; if there is a new commit, fast-forward to it, install packages when the lock file
# changed, run migrations, restart the app and check it answers. If the check fails, it goes back to the previous
# commit, restarts that, and skips the failed commit until a newer one arrives. It never discards local changes:
# if tracked files were edited on the server, it stops and says so.
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PORT_DEFAULT=4000
cd "$APP_DIR"

exec 9>"$APP_DIR/.deploy.lock"
flock -n 9 || { echo "another deploy is running"; exit 0; }

log() { echo "[auto-deploy] $*"; }

branch=$(git rev-parse --abbrev-ref HEAD)
if [ "$branch" = "HEAD" ]; then log "detached HEAD; check out a branch to enable auto-deploy"; exit 0; fi

git fetch -q origin "$branch"
current=$(git rev-parse HEAD)
target=$(git rev-parse FETCH_HEAD)
[ "$current" = "$target" ] && exit 0

if [ -f .deploy-failed ] && [ "$(cat .deploy-failed)" = "$target" ]; then
  exit 0 # this commit already failed; wait for a newer one
fi
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  log "tracked files were changed on the server; not deploying. See: git status"
  exit 1
fi
if ! git merge-base --is-ancestor "$current" "$target"; then
  log "origin/$branch is not a fast-forward of the deployed commit; not deploying"
  exit 1
fi

export PATH="$APP_DIR/.node/bin:$PATH"
set -a; . ./.env; set +a
port="${PORT:-$PORT_DEFAULT}"

lock_changed() { ! git diff --quiet "$1" "$2" -- package-lock.json; }

healthy() {
  for _ in $(seq 1 20); do
    code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/" || true)
    [ "$code" = "200" ] && return 0
    sleep 1
  done
  return 1
}

deploy() {
  git merge -q --ff-only "$target"
  if lock_changed "$current" "$target"; then npm ci --no-audit --no-fund --loglevel=error; fi
  npm run --silent migrate
  sudo systemctl restart vertexlumia
  healthy
}

log "deploying $branch ${current:0:7} -> ${target:0:7}"
if deploy; then
  rm -f .deploy-failed
  log "deployed ${target:0:7}: $(git log -1 --format=%s)"
  exit 0
fi

log "deploy of ${target:0:7} failed; going back to ${current:0:7}"
echo "$target" > .deploy-failed
sudo journalctl -u vertexlumia -n 20 --no-pager || true
git reset -q --hard "$current"
if lock_changed "$target" "$current"; then npm ci --no-audit --no-fund --loglevel=error; fi
sudo systemctl restart vertexlumia
if healthy; then log "back on ${current:0:7}"; else log "previous version did not come back either; check the service"; fi
exit 1
