#!/usr/bin/env bash
set -euo pipefail
stage=$1
live=/opt/pencils-launch/launch
config=/etc/caddy/Caddyfile
legacy=/opt/pencils/legacy/near/web/index.html
if ! sudo test -f "$legacy"; then legacy=/opt/pencils/web/index.html; fi
backup=$(mktemp -d /tmp/pencils-home-backup.XXXXXXXX)
sudo cp "$config" "$backup/Caddyfile"
sudo cp "$live/design.js" "$backup/design.js"
sudo cp -p "$legacy" "$backup/near.html"
candidate="$stage/Caddyfile"
insert='
    @solanaHome path /
    handle @solanaHome {
        reverse_proxy 127.0.0.1:8788
    }
    @legacyNear path /near /near/
    handle @legacyNear {
        rewrite * /index.html
        reverse_proxy 127.0.0.1:8787
    }'
sudo awk -v insert="$insert" '
  /@solanaHome path \// { already=1 }
  /@pencilsLaunchMarket path/ { print insert; sites++ }
  { print }
  END { if (!sites || already) exit 12 }
' "$config" > "$candidate"
sudo /usr/local/bin/caddy validate --config "$candidate" --adapter caddyfile
rollback() {
  sudo install -m 0644 "$backup/Caddyfile" "$config"
  sudo install -m 0644 "$backup/design.js" "$live/design.js"
  sudo cp -p "$backup/near.html" "$legacy"
  sudo systemctl restart pencils-launch.service
  sudo /usr/local/bin/caddy reload --config "$config" --adapter caddyfile
}
trap rollback ERR
sudo awk '
  /aria-label="Network" data-pencils-chain-switch/ { already=1 }
  /<\/body>/ && !already {
    print "<nav aria-label=\"Network\" data-pencils-chain-switch style=\"position:fixed;right:12px;bottom:12px;z-index:80;display:flex;gap:.6rem;border:1px solid #d5d5de;border-radius:999px;padding:.45rem .75rem;background:white;color:#17171c;font:600 13px system-ui,sans-serif\"><a style=\"color:#2b3cff;text-decoration:underline\" href=\"/\">Solana Devnet</a><span aria-current=\"true\">NEAR Testnet</span></nav>"
    added=1
  }
  { print }
  END { if (!added && !already) exit 13 }
' "$legacy" > "$stage/near.html"
sudo sh -c 'cat "$1" > "$2"' sh "$stage/near.html" "$legacy"
sudo install -m 0644 "$stage/launch/design.js" "$live/design.js"
sudo systemctl restart pencils-launch.service
curl -fsS --retry 5 --retry-connrefused --max-time 12 http://127.0.0.1:8788/ -o "$stage/new.html"
grep -q 'Open legacy NEAR markets and balances' "$stage/new.html"
sudo install -m 0644 "$candidate" "$config"
sudo /usr/local/bin/caddy reload --config "$config" --adapter caddyfile
origin() { curl -fsS --max-time 12 --resolve pencils.buzz:443:127.0.0.1 "https://pencils.buzz$1" -o "$2"; }
origin / "$stage/root.html"
grep -q 'publishLive' "$stage/root.html"
origin /near "$stage/legacy.html"
grep -q 'Meteor' "$stage/legacy.html"
grep -q 'data-pencils-chain-switch' "$stage/legacy.html"
origin /launch/api/v1/proposals "$stage/proposals.json"
origin /api/health "$stage/health.json"
trap - ERR
echo 'Solana home, legacy NEAR and Launch API passed HTTPS checks.'
