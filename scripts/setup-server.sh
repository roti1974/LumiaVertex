#!/usr/bin/env bash
# One-time setup of VertexLumia on an Ubuntu 24.04 server that also runs other apps.
# Run as the ubuntu user from the cloned repo:   bash scripts/setup-server.sh
#
# What it does, without touching the other apps on the server:
#   - installs Node 22 privately in .node/ (the system Node stays as it is)
#   - adds a 2 GB swap file if the server has none (needs free disk)
#   - creates its own Postgres admin role and two databases in the existing Postgres 16
#   - writes .env with random passwords and keys (chmod 600; never printed)
#   - installs packages, runs migrations, creates the super admin invitation
#   - runs the app as a systemd service on 127.0.0.1:4000 (not reachable from the internet)
# Safe to run again: existing roles, databases, .env and swap are kept.
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PORT=4000
SUPER_ADMIN_EMAIL_DEFAULT="ranvit1974@gmail.com"
cd "$APP_DIR"

say() { printf '\n== %s\n' "$*"; }

say "Checking disk space"
free_gb=$(df --output=avail -BG / | tail -1 | tr -dc '0-9')
if [ "$free_gb" -lt 3 ]; then
  echo "Only ${free_gb} GB free on /. Grow the disk first (AWS console: EC2 > Volumes > Modify, e.g. 30 GB;"
  echo "then: sudo growpart /dev/nvme0n1 1 && sudo resize2fs /dev/nvme0n1p1 — or /dev/xvda per 'lsblk'). Stopping."
  exit 1
fi

say "Swap"
if [ "$(swapon --show | wc -l)" -eq 0 ]; then
  if [ "$free_gb" -ge 5 ]; then
    sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile >/dev/null && sudo swapon /swapfile
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
    echo "2 GB swap added."
  else
    echo "No swap and under 5 GB free: skipping swap. Installing may run out of memory on a 1 GB server."
  fi
else
  echo "Swap already present."
fi

say "Node 22 (private to VertexLumia)"
if [ ! -x .node/bin/node ]; then
  base=https://nodejs.org/dist/latest-v22.x
  file=$(curl -fsSL "$base/SHASUMS256.txt" | awk '/linux-x64\.tar\.xz$/ {print $2}')
  sum=$(curl -fsSL "$base/SHASUMS256.txt" | awk '/linux-x64\.tar\.xz$/ {print $1}')
  curl -fsSL "$base/$file" -o /tmp/node22.tar.xz
  echo "$sum  /tmp/node22.tar.xz" | sha256sum -c - >/dev/null
  mkdir -p .node && tar -xJf /tmp/node22.tar.xz -C .node --strip-components=1 && rm /tmp/node22.tar.xz
fi
export PATH="$APP_DIR/.node/bin:$PATH"
node -v

say "Settings file (.env)"
if [ ! -f .env ]; then
  rnd() { openssl rand -base64 32 | tr -d '\n'; }
  pw() { openssl rand -hex 24; }
  umask 077
  cat > .env <<EOF
APP_ENV=dev
PORT=$PORT
HOST=127.0.0.1
PG_HOST=localhost
PG_PORT=5432
PG_ADMIN_USER=vl_admin
PG_ADMIN_PASSWORD=$(pw)
CONTROL_DB=vl_control
DATA_DB=vl_data
APP_DATA_PASSWORD=$(pw)
APP_CONTROL_PASSWORD=$(pw)
CONSOLE_ROLE_PASSWORD=$(pw)
TOTP_ENC_KEY=$(rnd)
SETTINGS_ENC_KEY=$(rnd)
APP_BASE_URL=http://localhost:$PORT
SUPER_ADMIN_EMAIL=$SUPER_ADMIN_EMAIL_DEFAULT
EOF
  echo ".env written with random secrets (mode 600)."
else
  echo ".env already exists; kept."
fi
set -a; . ./.env; set +a

say "Postgres role and databases"
sudo -u postgres psql -v ON_ERROR_STOP=1 -q <<SQL
do \$\$ begin
  if not exists (select 1 from pg_roles where rolname = '$PG_ADMIN_USER') then
    create role $PG_ADMIN_USER login createdb createrole password '$PG_ADMIN_PASSWORD';
  end if;
end \$\$;
SQL
for db in "$CONTROL_DB" "$DATA_DB"; do
  if ! sudo -u postgres psql -tAc "select 1 from pg_database where datname='$db'" | grep -q 1; then
    sudo -u postgres createdb -O "$PG_ADMIN_USER" "$db"
    echo "created database $db"
  fi
done

say "Packages"
npm ci --no-audit --no-fund

say "Migrations"
npm run migrate

say "Super admin invitation"
npm run seed

say "Service"
sudo tee /etc/systemd/system/vertexlumia.service >/dev/null <<UNIT
[Unit]
Description=VertexLumia API
After=network.target postgresql.service

[Service]
User=$(id -un)
WorkingDirectory=$APP_DIR
EnvironmentFile=$APP_DIR/.env
Environment=PATH=$APP_DIR/.node/bin:/usr/bin:/bin
ExecStart=$APP_DIR/.node/bin/node $APP_DIR/node_modules/tsx/dist/cli.mjs src/server.ts
Restart=on-failure
MemoryMax=450M

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now vertexlumia >/dev/null
sudo systemctl restart vertexlumia
sleep 4

say "Health check"
code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/cards" || true)
if [ "$code" = "401" ]; then
  echo "VertexLumia is running on 127.0.0.1:$PORT (401 without a session, as expected)."
else
  echo "Unexpected response ($code). Last log lines:"; sudo journalctl -u vertexlumia -n 30 --no-pager
fi
