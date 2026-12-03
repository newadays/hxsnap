#!/usr/bin/env bash
# Run the HxSnap page and API on this machine, reading the simulated EHR's FHIR server
# (HAPI on localhost). The page and the API share one port, HXSNAP_PORT (default 8787):
# point the reverse proxy there. Synthetic data only.
#
# Usage: scripts/app.sh             set up (Node, npm packages, local database), then
#                                   install and (re)start the hxsnap-app systemd service
#        scripts/app.sh --run       run in the foreground instead (what the service runs)
#
# Needs the Claude API key in worker/.dev.vars (gitignored); without it the page loads but
# HxSnap cannot write histories.
set -euo pipefail
EHR="$(cd "$(dirname "$0")/.." && pwd)"
REPO="$(cd "$EHR/.." && pwd)"
W="$REPO/worker"
set -a; [ -f "$EHR/.env" ] && . "$EHR/.env"; set +a
PORT="${HXSNAP_PORT:-8787}"
# Who can reach the page and API, whose runs spend the Claude key. With HXSNAP_ALLOW_FROM set
# (the reverse proxy; scripts/firewall.sh admits only it), listen on every interface; without
# it, on this machine only. HXSNAP_BIND overrides either.
BIND="${HXSNAP_BIND:-$([ -n "${HXSNAP_ALLOW_FROM:-}" ] && echo 0.0.0.0 || echo 127.0.0.1)}"
FHIR="http://127.0.0.1:${HAPI_PORT:-8080}/fhir"
STATE="$EHR/.cache/app-state"   # the local D1 database, KV and R2 the API keeps runs and drafts in
CONFIG="$W/.wrangler-ehr.json"  # generated below from wrangler.jsonc; gitignored

# wrangler.jsonc plus the page as static assets and FHIR_BASE_URL. The Worker answers /data.js,
# /health and /api/* itself; everything else is the page from public/.
make_config() {
  (cd "$W" && node -e '
    const ts = require("typescript"), fs = require("fs");
    const { config, error } = ts.parseConfigFileTextToJson("wrangler.jsonc", fs.readFileSync("wrangler.jsonc", "utf8"));
    if (error) throw new Error("cannot read wrangler.jsonc");
    delete config.$schema;
    config.assets = { directory: "../public", run_worker_first: ["/data.js", "/health", "/api/*"] };
    // SHARED_WORKSPACE: one hospital, one worklist; its interface engine sends the shared histories.
    config.vars = { ...config.vars, FHIR_BASE_URL: process.argv[1], INTERFACE_URL: process.argv[2], FHIRCAST_URL: process.argv[3], DAILY_BUDGET_USD: process.argv[4], SCANS_URL: process.argv[5], TRUST_PROXY: "1", SHARED_WORKSPACE: "1" };
    fs.writeFileSync(".wrangler-ehr.json", JSON.stringify(config, null, 1) + "\n");
  ' "$FHIR" "http://127.0.0.1:${INTERFACE_PORT:-8790}" "http://127.0.0.1:${FHIRCAST_PORT:-8792}" "${HXSNAP_DAILY_BUDGET:-10}" "http://127.0.0.1:${DOCINDEX_PORT:-8793}")
}

if [ "${1:-}" = --run ]; then
  make_config
  cd "$W"
  # New migrations apply on every start (already-applied ones are skipped).
  npx wrangler d1 migrations apply hxsnap --local -c "$CONFIG" --persist-to "$STATE" < /dev/null > /dev/null
  exec npx wrangler dev -c "$CONFIG" --ip "$BIND" --port "$PORT" --persist-to "$STATE" \
    --show-interactive-dev-session=false < /dev/null
fi

command -v node >/dev/null && command -v npm >/dev/null || {
  apt-get update -q && env DEBIAN_FRONTEND=noninteractive apt-get install -y -q nodejs npm; }
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=12)?0:1)' ||
  { echo "Node.js 22.12 or later is needed (found $(node --version))" >&2; exit 1; }
(cd "$W" && npm ci --no-audit --no-fund --silent)
make_config
(cd "$W" && npx wrangler d1 migrations apply hxsnap --local -c "$CONFIG" --persist-to "$STATE" < /dev/null | tail -n 2)
grep -qE '^ANTHROPIC_API_KEY=.+' "$W/.dev.vars" 2>/dev/null ||
  echo "note: no Claude API key in worker/.dev.vars yet: the page will load, but HxSnap cannot write histories"

cat > /etc/systemd/system/hxsnap-app.service <<EOT
[Unit]
Description=HxSnap page and API on the simulated EHR (port $PORT)
After=network-online.target docker.service
Wants=network-online.target

[Service]
ExecStart=$EHR/scripts/app.sh --run
Restart=on-failure
RestartSec=5
Environment=WRANGLER_SEND_METRICS=false
StandardInput=null

[Install]
WantedBy=multi-user.target
EOT
systemctl daemon-reload
systemctl enable -q hxsnap-app.service
systemctl restart hxsnap-app.service
printf 'waiting for HxSnap on port %s' "$PORT"
for _ in $(seq 1 60); do curl -fs -o /dev/null "http://127.0.0.1:$PORT/health" && break; printf .; sleep 2; done
curl -fs -o /dev/null "http://127.0.0.1:$PORT/health" || { echo " not up: journalctl -u hxsnap-app" >&2; exit 1; }
echo " up at http://127.0.0.1:$PORT"

# The interface engine: runs HxSnap on new orders and sends the histories to the (simulated)
# PowerScribe {History} merge field and Dragon Copilot. See ehr/interface/engine.mjs.
cat > /etc/systemd/system/hxsnap-interface.service <<EOT
[Unit]
Description=HxSnap interface engine (orders in, histories out to dictation)
After=hxsnap-app.service
Wants=hxsnap-app.service

[Service]
ExecStart=$(command -v node) $EHR/interface/engine.mjs
Restart=on-failure
RestartSec=10

[Install]
WantedBy=multi-user.target
EOT
systemctl daemon-reload
systemctl enable -q hxsnap-interface.service
systemctl restart hxsnap-interface.service
echo "interface engine: journalctl -u hxsnap-interface -f"

# The reading room's FHIRcast hub: the simulated dictation system publishes which study is open,
# HxSnap follows it. HxSnap's API passes /api/hub through to it. See ehr/fhircast/hub.mjs.
cat > /etc/systemd/system/hxsnap-fhircast.service <<EOT
[Unit]
Description=FHIRcast hub of the simulated reading room (127.0.0.1:${FHIRCAST_PORT:-8792})
After=network-online.target

[Service]
ExecStart=$(command -v node) $EHR/fhircast/hub.mjs
Environment=FHIRCAST_PORT=${FHIRCAST_PORT:-8792}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOT
systemctl daemon-reload
systemctl enable -q hxsnap-fhircast.service
systemctl restart hxsnap-fhircast.service
echo "FHIRcast hub: journalctl -u hxsnap-fhircast -f"
