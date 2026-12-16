#!/usr/bin/env bash
# Installs the auto-deploy timer on the VertexLumia server (run once, as the user that owns the app folder):
#   bash scripts/install-auto-deploy.sh
# Every 2 minutes it runs scripts/auto-deploy.sh, which deploys new commits on the checked-out branch.
# Logs: sudo journalctl -u vertexlumia-deploy -f      Stop it: sudo systemctl disable --now vertexlumia-deploy.timer
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
USER_NAME="$(id -un)"

sudo tee /etc/systemd/system/vertexlumia-deploy.service >/dev/null <<UNIT
[Unit]
Description=VertexLumia auto-deploy (pull, migrate, restart)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=$USER_NAME
WorkingDirectory=$APP_DIR
ExecStart=/usr/bin/env bash $APP_DIR/scripts/auto-deploy.sh
TimeoutStartSec=15min
UNIT

sudo tee /etc/systemd/system/vertexlumia-deploy.timer >/dev/null <<UNIT
[Unit]
Description=Check for VertexLumia updates every 2 minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=2min
Unit=vertexlumia-deploy.service

[Install]
WantedBy=timers.target
UNIT

grep -qxF '.deploy.lock' .git/info/exclude 2>/dev/null || printf '.deploy.lock\n.deploy-failed\n' >> "$APP_DIR/.git/info/exclude"
sudo systemctl daemon-reload
sudo systemctl enable --now vertexlumia-deploy.timer
echo "Auto-deploy is on. It follows branch: $(git -C "$APP_DIR" rev-parse --abbrev-ref HEAD)"
echo "Running the first check now..."
sudo systemctl start vertexlumia-deploy.service || true
sudo journalctl -u vertexlumia-deploy -n 20 --no-pager
