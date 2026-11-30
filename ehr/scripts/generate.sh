#!/usr/bin/env bash
# Generate a Synthea cohort for the simulated EHR. Same jar + seed + reference date + size
# gives the same patients.
# Usage: scripts/generate.sh [population] [seed]    (defaults: 100, 2026)
set -euo pipefail
EHR="$(cd "$(dirname "$0")/.." && pwd)"
POP="${1:-100}"; SEED="${2:-2026}"
REF_DATE=20261127            # the demo's study date, as in the 20-patient cohort
STATE=Massachusetts
out="$EHR/.cache/synthea-p$POP-s$SEED"
jar="$EHR/.cache/synthea-v4.0.0.jar"

if [ -d "$out/fhir" ] && [ -n "$(ls -A "$out/fhir")" ]; then
  echo "already generated: $out/fhir ($(ls "$out/fhir" | wc -l) files)"; exit 0
fi
rm -rf "$out"; mkdir -p "$out"
cd "$out"   # Synthea writes some scratch files to the working directory
# Accented names in file names need a UTF-8 locale, or Synthea drops those patients.
LC_ALL=C.UTF-8 LANG=C.UTF-8 java -Xmx4g -jar "$jar" -c "$EHR/synthea.properties" \
  -s "$SEED" -cs "$SEED" -r "$REF_DATE" -p "$POP" \
  --exporter.baseDirectory="$out/" "$STATE" 2>&1 | tee "$out/synthea.log" | tail -n 5
if grep -q Exception "$out/synthea.log"; then echo "Synthea reported errors: see $out/synthea.log" >&2; exit 1; fi
echo "generated: $(ls "$out/fhir" | wc -l) files, $(du -sh "$out/fhir" | cut -f1) in $out/fhir"
