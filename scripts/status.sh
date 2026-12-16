#!/usr/bin/env bash
# One-screen health report for the VertexLumia server:  bash scripts/status.sh
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APP_DIR"
PORT="$(grep -E '^PORT=' .env 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '"'"'"' ')"
PORT="${PORT:-4000}"
echo "Branch:        $(git rev-parse --abbrev-ref HEAD)"
echo "Deployed:      $(git log -1 --format='%h %s (%cr)')"
git fetch -q origin "$(git rev-parse --abbrev-ref HEAD)" 2>/dev/null && \
  echo "Newest on GitHub: $(git log -1 --format='%h %s' FETCH_HEAD)"
echo "App service:   $(systemctl is-active vertexlumia)"
echo "App answers:   HTTP $(curl -s -o /dev/null -m 10 -w '%{http_code}' "http://127.0.0.1:$PORT/" || echo none) on 127.0.0.1:$PORT"
echo "Auto-deploy:   $(systemctl is-active vertexlumia-deploy.timer 2>/dev/null)"
echo "Watchdog:      $(systemctl is-active vertexlumia-watchdog.timer 2>/dev/null)"
[ -f .deploy-failed ] && echo "Last deploy failed for commit $(cut -c1-7 .deploy-failed) (rolled back)"
echo
echo "--- last deploy log ---"
sudo journalctl -u vertexlumia-deploy -n 6 --no-pager -o cat 2>/dev/null
echo "--- last watchdog log ---"
sudo journalctl -u vertexlumia-watchdog -n 4 --no-pager -o cat 2>/dev/null
