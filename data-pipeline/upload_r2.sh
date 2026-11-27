#!/bin/sh
# Upload the output of split_bundles.py to the Worker's R2 bucket.
#
#   sh data-pipeline/upload_r2.sh fhir            # all patients
#   sh data-pipeline/upload_r2.sh fhir <patientId> # one patient
#
# Objects land at hxsnap-fhir/fhir/<patientId>/<file>. Run from the repository root; it uses
# the wrangler installed in worker/ and your `wrangler login`.
set -eu
dir=${1:?usage: upload_r2.sh <split output folder> [patientId]}
only=${2:-}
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
  npx wrangler r2 object put "$bucket/fhir/$pid/$name" --file "$f" --content-type "$ct" --remote >/dev/null
  echo "uploaded fhir/$pid/$name"
done
