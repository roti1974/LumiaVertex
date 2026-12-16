#!/usr/bin/env bash
# One command that keeps the VertexLumia server up to date and running. Run on the server, in the app folder:
#   bash scripts/install-server-care.sh [branch]        (default branch: the one checked out)
# It: switches to the branch and deploys it now; makes systemd restart the app whenever it stops;
# installs auto-deploy (new commits every 2 minutes) and a watchdog (restarts the app if it stops answering).
# See everything at once:  bash scripts/status.sh
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APP_DIR"
USER_NAME="$(id -un)"
BRANCH="${1:-$(git rev-parse --abbrev-ref HEAD)}"

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "Tracked files were changed on the server; not touching them. See: git status"; exit 1
fi

echo "== Deploying $BRANCH now"
git fetch -q origin "$BRANCH"
git checkout -q "$BRANCH" 2>/dev/null || git checkout -q -b "$BRANCH" --track "origin/$BRANCH"
git merge -q --ff-only FETCH_HEAD
export PATH="$APP_DIR/.node/bin:$PATH"
npm ci --no-audit --no-fund --loglevel=error
set -a; . ./.env; set +a
npm run --silent migrate

echo "== App service restarts itself whenever it stops"
sudo mkdir -p /etc/systemd/system/vertexlumia.service.d
sudo tee /etc/systemd/system/vertexlumia.service.d/restart.conf >/dev/null <<UNIT
[Unit]
StartLimitIntervalSec=0

[Service]
Restart=always
RestartSec=3
UNIT

echo "== Watchdog: checks the app every minute"
sudo tee /etc/systemd/system/vertexlumia-watchdog.service >/dev/null <<UNIT
[Unit]
Description=VertexLumia watchdog (restart the app if it stops answering)

[Service]
Type=oneshot
User=$USER_NAME
WorkingDirectory=$APP_DIR
ExecStart=/usr/bin/env bash $APP_DIR/scripts/watchdog.sh
UNIT
sudo tee /etc/systemd/system/vertexlumia-watchdog.timer >/dev/null <<UNIT
[Unit]
Description=Check the VertexLumia app every minute

[Timer]
OnBootSec=1min
OnUnitActiveSec=1min
Unit=vertexlumia-watchdog.service

[Install]
WantedBy=timers.target
UNIT

sudo systemctl daemon-reload
sudo systemctl enable -q vertexlumia
sudo systemctl restart vertexlumia
sudo systemctl enable -q --now vertexlumia-watchdog.timer

echo "== Auto-deploy"
bash "$APP_DIR/scripts/install-auto-deploy.sh" >/dev/null

sleep 4
echo
bash "$APP_DIR/scripts/status.sh"
