#!/usr/bin/env bash
set -euo pipefail

stage=$1
cd "$stage"
export PATH=/usr/local/bin:$PATH
npm install --omit=dev --no-audit --no-fund
node --check launch/server.mjs

sudo install -d -m 0755 /opt/pencils-launch
sudo cp -r launch package.json node_modules /opt/pencils-launch/
sudo install -m 0644 deploy/pencils-launch.service /etc/systemd/system/pencils-launch.service
sudo install -m 0644 launch-devnet.env /etc/pencils-launch.env
sudo systemctl daemon-reload
sudo systemctl enable pencils-launch.service
sudo systemctl restart pencils-launch.service
curl --fail --silent --show-error --retry 5 --retry-connrefused http://127.0.0.1:8788/api/v1/proposals >/dev/null

if ! sudo cmp -s /etc/caddy/Caddyfile original-Caddyfile && ! sudo cmp -s /etc/caddy/Caddyfile deploy/Caddyfile; then
  echo 'Launch is running locally on EC2. Existing Caddy configuration needs a targeted merge.'
  exit 2
fi
sudo /usr/local/bin/caddy validate --config "$stage/deploy/Caddyfile" --adapter caddyfile
sudo cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.before-launch
sudo install -m 0644 deploy/Caddyfile /etc/caddy/Caddyfile
if ! sudo systemctl reload caddy; then
  sudo cp /etc/caddy/Caddyfile.before-launch /etc/caddy/Caddyfile
  sudo systemctl reload caddy
  exit 1
fi
curl --fail --silent --show-error --resolve pencils.buzz:443:127.0.0.1 https://pencils.buzz/launch/api/v1/proposals >/dev/null
sudo systemctl is-active pencils pencils-launch caddy
