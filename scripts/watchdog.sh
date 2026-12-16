#!/usr/bin/env bash
# Keeps the VertexLumia app answering. Run every minute by the vertexlumia-watchdog timer
# (installed by scripts/install-server-care.sh). If http://127.0.0.1:PORT/ does not answer 200 twice in a row,
# it restarts the service. It waits while a deploy is running so the two never fight.
# Logs: sudo journalctl -u vertexlumia-watchdog
set -uo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PORT="$(grep -E '^PORT=' "$APP_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '"'"'"' ')"
PORT="${PORT:-4000}"

code() { curl -s -o /dev/null -m 10 -w '%{http_code}' "http://127.0.0.1:$PORT/" || true; }

exec 9>"$APP_DIR/.deploy.lock"
if ! flock -n 9; then echo "deploy running; skipping this check"; exit 0; fi

c=$(code)
[ "$c" = "200" ] && exit 0
sleep 10
c=$(code)
[ "$c" = "200" ] && exit 0

echo "[watchdog] app answered '$c' twice; restarting vertexlumia"
sudo journalctl -u vertexlumia -n 15 --no-pager || true
sudo systemctl restart vertexlumia
for _ in $(seq 1 30); do
  sleep 1
  [ "$(code)" = "200" ] && { echo "[watchdog] back up"; exit 0; }
done
echo "[watchdog] still not answering after restart; see: sudo journalctl -u vertexlumia -n 50"
exit 1
