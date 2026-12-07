#!/usr/bin/env bash
set -euo pipefail
stage=$1
live=/opt/pencils-launch/launch
backup=$(mktemp -d /tmp/pencils-design-backup.XXXXXXXX)
sudo cp "$live/server.mjs" "$backup/"
if test -f "$stage/launch-devnet.env"; then
  sudo cp -p /etc/pencils-launch.env "$backup/service.env"
fi
for file in handoff.html design.js predict.mjs depth.mjs evidence.mjs; do
  if sudo test -f "$live/$file"; then sudo cp "$live/$file" "$backup/"; fi
done
rollback() {
  if test -f "$backup/service.env"; then sudo cp -p "$backup/service.env" /etc/pencils-launch.env; fi
  for file in server.mjs handoff.html design.js predict.mjs depth.mjs evidence.mjs; do
    if sudo test -f "$backup/$file"; then sudo install -m 0644 "$backup/$file" "$live/$file";
    else sudo rm -f "$live/$file"; fi
  done
  sudo systemctl restart pencils-launch.service
}
trap rollback ERR
for file in handoff.html design.js predict.mjs depth.mjs evidence.mjs server.mjs; do
  sudo install -m 0644 "$stage/launch/$file" "$live/$file"
done
if test -f "$stage/launch-devnet.env"; then
  sudo install -m 0644 "$stage/launch-devnet.env" /etc/pencils-launch.env
fi
sudo systemctl restart pencils-launch.service
curl -fsS --retry 5 --retry-connrefused --max-time 12 http://127.0.0.1:8788/design -o "$stage/design-response.html"
grep -q 'publishLive' "$stage/design-response.html"
curl -fsS --max-time 12 http://127.0.0.1:8788/api/v1/proposals >/dev/null
curl -fsS --max-time 12 http://127.0.0.1:8788/api/v1/markets >/dev/null
curl -fsS --max-time 12 http://127.0.0.1:8788/classic >/dev/null
trap - ERR
echo 'Launch design, existing proposal API, and classic frontend passed host checks.'
