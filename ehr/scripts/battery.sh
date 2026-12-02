#!/usr/bin/env bash
# The overnight history battery (worker/scripts/battery.mjs) against a frozen copy of the API.
#
# The app service (wrangler dev on 8787) reloads whenever a file in worker/ or public/ changes,
# which cuts the streams of runs in flight. So this copies worker/src as it is now, starts that
# copy on its own port with its own local state (no assets, nothing shared with the demo), runs
# the battery against it and stops it at the end. Editing the repo meanwhile changes nothing;
# start the script again to test new prompts (the battery carries on from its runs.jsonl).
#
#   ehr/scripts/battery.sh [battery options]     e.g. --rounds 10 --budget 40
#
# Needs the simulated EHR running (HAPI) and the API key in worker/.dev.vars.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
W="$REPO/worker"
SNAP="$REPO/ehr/.cache/battery-api"
PORT="${BATTERY_PORT:-8797}"
FHIR="http://127.0.0.1:${HAPI_PORT:-8080}/fhir"

# A server left on the port would answer the health check below, and the battery would test
# that old copy instead of this one.
if curl -sf "http://localhost:$PORT/health" > /dev/null; then
  echo "port $PORT is already in use (an earlier battery API?); stop it or set BATTERY_PORT" >&2; exit 1
fi
rm -rf "$SNAP/src" && mkdir -p "$SNAP"
cp -r "$W/src" "$SNAP/src"
cp "$W/package.json" "$W/tsconfig.json" "$W/.dev.vars" "$SNAP/"
cp -r "$W/migrations" "$SNAP/" 2>/dev/null || true
ln -sfn "$W/node_modules" "$SNAP/node_modules"
(cd "$W" && node -e '
  const ts = require("typescript"), fs = require("fs");
  const { config, error } = ts.parseConfigFileTextToJson("wrangler.jsonc", fs.readFileSync("wrangler.jsonc", "utf8"));
  if (error) throw new Error("cannot read wrangler.jsonc");
  delete config.$schema; delete config.assets;
  config.vars = { ...config.vars, FHIR_BASE_URL: process.argv[1], SCANS_URL: process.argv[3] };
  fs.writeFileSync(process.argv[2], JSON.stringify(config, null, 1) + "\n");
' "$FHIR" "$SNAP/wrangler.json" "http://127.0.0.1:${DOCINDEX_PORT:-8793}")

cd "$SNAP"
npx wrangler d1 migrations apply hxsnap --local -c wrangler.json --persist-to state < /dev/null > /dev/null
# In its own process group (setsid, Linux), so the trap stops wrangler's server too (stopping npx
# alone left it running); macOS has no
# setsid, and there the trap stops wrangler alone.
GROUP=$(command -v setsid || true)
$GROUP npx wrangler dev -c wrangler.json --port "$PORT" --persist-to state --show-interactive-dev-session=false < /dev/null > "$SNAP/wrangler.log" 2>&1 &
API=$!
trap 'kill -- -$API 2>/dev/null || kill $API 2>/dev/null || true' EXIT
for _ in $(seq 60); do curl -sf "http://localhost:$PORT/health" > /dev/null && break; sleep 1; done
curl -sf "http://localhost:$PORT/health" > /dev/null || { echo "the frozen API did not start; see $SNAP/wrangler.log" >&2; exit 1; }

cd "$W"
node scripts/battery.mjs --base "http://localhost:$PORT" "$@"
