#!/usr/bin/env bash
set -euo pipefail
config=/etc/caddy/Caddyfile
candidate=$(mktemp)
trap 'rm -f "$candidate"' EXIT
insert='
    redir /launch /launch/ 308
    handle_path /launch/* {
        reverse_proxy 127.0.0.1:8788
    }
    @pencilsLaunchMarket path /solana/* /api/v1/proposals/*
    handle @pencilsLaunchMarket {
        reverse_proxy 127.0.0.1:8788
    }'
sudo awk -v insert="$insert" '
  /handle_path \/launch\/\*/ { already = 1 }
  { print }
  /^[[:space:]]*(www\.)?pencils\.buzz([[:space:],]|\{).*[[:space:]]*\{[[:space:]]*$/ &&
    $0 !~ /^[[:space:]]*launch\./ { print insert; sites++ }
  END { if (!sites || already) exit 12 }
' "$config" > "$candidate"
sudo /usr/local/bin/caddy validate --config "$candidate" --adapter caddyfile
backup=$(sudo mktemp /etc/caddy/Caddyfile.pre-launch.XXXXXXXX)
sudo cp "$config" "$backup"
sudo install -m 0644 "$candidate" "$config"
if ! sudo /usr/local/bin/caddy reload --config "$config" --adapter caddyfile ||
   ! curl -fsS --resolve pencils.buzz:443:127.0.0.1 https://pencils.buzz/launch/api/v1/proposals >/dev/null ||
   ! curl -fsS --resolve pencils.buzz:443:127.0.0.1 https://pencils.buzz/api/health >/dev/null; then
  sudo cp "$backup" "$config"
  sudo /usr/local/bin/caddy reload --config "$config" --adapter caddyfile
  exit 1
fi
printf 'Pencils and Launch HTTPS checks passed.\n'
