#!/usr/bin/env bash
# Create ehr/.env (gitignored) with a random Postgres password, once. Never overwrites it:
# the password is baked into the Postgres volume on first start.
set -euo pipefail
EHR="$(cd "$(dirname "$0")/.." && pwd)"
env="$EHR/.env"
[ -f "$env" ] && exit 0
umask 077
cat > "$env" <<EOT
POSTGRES_PASSWORD=$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')
HAPI_PORT=8080
# 127.0.0.1 = this machine only; 0.0.0.0 = the LAN too (for a reverse proxy)
HAPI_BIND=127.0.0.1
# The FHIR base URL clients see, e.g. https://fhir.example.org/fhir behind the proxy
HAPI_PUBLIC_URL=http://localhost:8080/fhir
# With HAPI_BIND=0.0.0.0: the only sources allowed in (comma-separated), e.g. the proxy's IP
HAPI_ALLOW_FROM=
# The HxSnap page and API (scripts/app.sh): its port, and who may reach it (the reverse proxy's
# IP). Empty = this machine only; set it to serve the proxy (scripts/firewall.sh admits only it)
HXSNAP_PORT=8787
HXSNAP_ALLOW_FROM=
# Dollars of Claude API use allowed per day (UTC) on this demo; past it, no new model calls
HXSNAP_DAILY_BUDGET=10
HAPI_HEAP=4g
PG_SHARED_BUFFERS=2GB
PG_EFFECTIVE_CACHE_SIZE=6GB
EOT
echo "wrote $env"
