#!/usr/bin/env bash
set -euo pipefail
stage=$1
live=/opt/pencils/legacy/near/server/index.mjs
if ! sudo test -f "$live"; then live=/opt/pencils/server/index.mjs; fi
backup=$(mktemp -d /tmp/pencils-near-agent-backup.XXXXXXXX)
sudo cp -p "$live" "$backup/index.mjs"
/usr/local/bin/node "$stage/stop-near-agents.mjs" "$live" > "$stage/index.mjs"
/usr/local/bin/node --check "$stage/index.mjs"
rollback() {
  sudo cp -p "$backup/index.mjs" "$live"
  sudo systemctl restart pencils.service
}
trap rollback ERR
sudo cp "$stage/index.mjs" "$live"
sudo systemctl restart pencils.service
curl -fsS --retry 5 --retry-connrefused --max-time 12 http://127.0.0.1:8787/api/health -o "$stage/health.json"
/usr/local/bin/node -e 'const h=require(process.argv[1]); if(!h.ok || h.agentsEnabled !== false || h.funds !== "testnet-near") process.exit(1)' "$stage/health.json"
status=$(curl -sS -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:8787/api/agent/markets)
test "$status" = 410
status=$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/api/agents)
test "$status" = 410
trap - ERR
printf 'NEAR healthy; agent routes disabled.\n'
sudo systemctl list-units --type=service --type=timer --all --plain --no-legend | awk '$1 ~ /^pencils.*(agent|swarm)/ { print $1, $3 }'
sudo ps -eo args | awk '/[n]ode .*\/opt\/pencils\/agent\// { count++ } END { print "Standalone Pencils agent processes:", count+0 }'
