#!/usr/bin/env bash
# Rebuild the simulated EHR with one command: install tools, start HAPI FHIR + Postgres,
# generate the Synthea cohort, load it, write the day's imaging orders, start the HxSnap page
# and API on it, and report disk use. Synthetic data only.
#
# Usage: ehr/rebuild.sh [-p population] [-s seed] [-n orders] [--reset]
#   -p 1000     patients to generate (Synthea also exports the deceased: about 17% more)
#   -s 2026     Synthea seed; the same seed and size give the same patients
#   -n 60       imaging orders on the worklist day (2026-11-27), at most 99
#   --reset     delete the HAPI database first (docker volume) and load from empty
# Safe to run again: existing output is reused and loaded patients are skipped.
set -euo pipefail
EHR="$(cd "$(dirname "$0")" && pwd)"
POP=1000; SEED=2026; ORDERS=60; RESET=0
while [ $# -gt 0 ]; do
  case "$1" in
    -p) POP="$2"; shift 2 ;;
    -s) SEED="$2"; shift 2 ;;
    -n) ORDERS="$2"; shift 2 ;;
    --reset) RESET=1; shift ;;
    *) sed -n '2,12p' "$0"; exit 2 ;;
  esac
done
cd "$EHR"

"$EHR/scripts/setup-host.sh"
"$EHR/scripts/setup-env.sh"
if [ "$RESET" = 1 ]; then docker compose down -v; fi
docker compose up -d
"$EHR/scripts/firewall.sh" --install

port="$(grep -E '^HAPI_PORT=' .env | cut -d= -f2)"; base="http://127.0.0.1:${port:-8080}/fhir"
printf 'waiting for HAPI'
for _ in $(seq 1 120); do
  curl -fs -o /dev/null "$base/metadata" && break
  printf .; sleep 5
done
curl -fs -o /dev/null "$base/metadata" || { echo " HAPI did not start: docker compose logs hapi" >&2; exit 1; }
echo " up at $base"

"$EHR/scripts/generate.sh" "$POP" "$SEED"
fhir="$EHR/.cache/synthea-p$POP-s$SEED/fhir"
python3 "$EHR/scripts/load.py" "$fhir" --base "$base"
python3 "$EHR/scripts/orders.py" "$fhir" --count "$ORDERS" --seed "$SEED" --base "$base"
# Scanned documents: render the synthetic scans before the scenario patients that attach them.
(cd "$EHR" && docker compose run --rm docindex python make_scans.py)
python3 "$EHR/scenarios.py" load --base "$base"
"$EHR/scripts/app.sh"
"$EHR/scripts/measure.sh" "$fhir"
echo "Done. Snapshot the VM now (plan: after each successful data load)."
