#!/bin/sh
# Upload the output of split_bundles.py to the Worker's R2 bucket.
#
#   sh data-pipeline/upload_r2.sh fhir                     # all patients, to Cloudflare
#   sh data-pipeline/upload_r2.sh fhir <patientId>         # one patient
#   sh data-pipeline/upload_r2.sh fhir --local             # into the local bucket `npm run dev` uses
#
# Objects land at hxsnap-fhir/fhir/<patientId>/<file>. Run from the repository root; it uses
# the wrangler installed in worker/ and, for Cloudflare, your `wrangler login`.
set -eu
dir=${1:?usage: upload_r2.sh <split output folder> [patientId] [--local]}
shift
only=
where=--remote
for arg in "$@"; do
  case "$arg" in
    --local) where=--local ;;
    *) only=$arg ;;
  esac
done
bucket=hxsnap-fhir
root=$(pwd)
cd "$root/worker"
for f in "$root/$dir"/*/*; do
  pid=$(basename "$(dirname "$f")")
  [ -n "$only" ] && [ "$pid" != "$only" ] && continue
  name=$(basename "$f")
  case "$name" in
    *.ndjson) ct=application/x-ndjson ;;
    *.json) ct=application/json ;;
    *) continue ;;
  esac
  npx wrangler r2 object put "$bucket/fhir/$pid/$name" --file "$f" --content-type "$ct" "$where" >/dev/null
  echo "uploaded fhir/$pid/$name ($where)"
done
