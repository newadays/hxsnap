#!/usr/bin/env python3
"""Load a Synthea FHIR R4 output folder into HAPI. Synthetic data only.

Organizations, locations and practitioners go first (one at a time, since they are conditional
creates), then the patient transaction bundles in parallel. A bundle that has already been
loaded is skipped (its Patient id is checked first), so the loader can be run again after a
failure.

Usage: python3 ehr/scripts/load.py <synthea output>/fhir [--base URL] [--workers N]
Standard library only.
"""
import argparse, concurrent.futures as cf, json, os, sys, time, urllib.error, urllib.request

HEADERS = {"Content-Type": "application/fhir+json", "Accept": "application/fhir+json",
           "Prefer": "return=minimal"}


def request(method, url, body=None, timeout=900):
    req = urllib.request.Request(url, data=body, method=method, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, r.read()


def keep_ids(bundle):
    """Synthea POSTs each resource, so HAPI would assign new numeric ids. PUT them at their
    Synthea ids instead (the same ids as the R2 copy), which also makes a reload an update.
    HAPI rewrites the urn:uuid references to these ids within the transaction."""
    for e in bundle.get("entry", []):
        req, res = e["request"], e["resource"]
        if req["method"] == "POST" and not req.get("ifNoneExist") and res.get("id"):
            req["method"], req["url"] = "PUT", f"{res['resourceType']}/{res['id']}"
    return bundle


def post_bundle(base, path, tries=4):
    bundle = json.load(open(path, "rb"))
    if bundle.get("type") == "transaction":
        bundle = keep_ids(bundle)
    body = json.dumps(bundle).encode()
    for attempt in range(1, tries + 1):
        try:
            status, data = request("POST", base, body)
            resp = json.loads(data)
            bad = [e["response"]["status"] for e in resp.get("entry", [])
                   if not e.get("response", {}).get("status", "").startswith(("200", "201"))]
            if bad:
                raise RuntimeError(f"{len(bad)} entries failed, e.g. {bad[0]}")
            return len(resp.get("entry", []))
        except urllib.error.HTTPError as e:
            detail = e.read()[:600].decode("utf-8", "replace")
            # 4xx is a problem with the bundle itself: retrying won't help.
            if e.code < 500 or attempt == tries:
                raise RuntimeError(f"HTTP {e.code}: {detail}") from None
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            if attempt == tries:
                raise RuntimeError(str(e)) from None
        time.sleep(5 * attempt)


def patient_id(path):
    for e in json.load(open(path))["entry"]:
        if e["resource"]["resourceType"] == "Patient":
            return e["resource"]["id"]


def already_loaded(base, pid):
    try:
        return request("GET", f"{base}/Patient/{pid}?_elements=id", timeout=30)[0] == 200
    except urllib.error.HTTPError:
        return False


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    ap.add_argument("folder")
    ap.add_argument("--base", default="http://127.0.0.1:8080/fhir")
    ap.add_argument("--workers", type=int, default=4)
    a = ap.parse_args()
    sys.stdout.reconfigure(line_buffering=True)
    base = a.base.rstrip("/")

    files = sorted(f for f in os.listdir(a.folder) if f.endswith(".json"))
    shared = [f for f in files if f.startswith(("hospitalInformation", "practitionerInformation"))]
    shared.sort(key=lambda f: not f.startswith("hospital"))  # hospitals before practitioners
    patients = [f for f in files if f not in shared]
    total_mb = sum(os.path.getsize(os.path.join(a.folder, f)) for f in files) / 1e6
    print(f"{len(shared)} shared bundles, {len(patients)} patient bundles, {total_mb:.0f} MB -> {base}")

    t0 = time.time()
    for f in shared:
        n = post_bundle(base, os.path.join(a.folder, f))
        print(f"  {f}: {n} entries")

    def one(f):
        path = os.path.join(a.folder, f)
        if already_loaded(base, patient_id(path)):
            return f, "skipped", 0, 0.0
        t = time.time()
        return f, "loaded", post_bundle(base, path), time.time() - t

    done = skipped = entries = 0
    failed = []
    with cf.ThreadPoolExecutor(a.workers) as ex:
        futs = {ex.submit(one, f): f for f in patients}
        for fut in cf.as_completed(futs):
            f = futs[fut]
            try:
                _, state, n, secs = fut.result()
            except Exception as e:  # keep going; report at the end
                failed.append((f, str(e)))
                print(f"  FAILED {f}: {e}", file=sys.stderr)
                continue
            done += 1
            skipped += state == "skipped"
            entries += n
            if done % 10 == 0 or done == len(patients):
                el = time.time() - t0
                print(f"  {done}/{len(patients)} patients, {entries} resources, {el:.0f}s")

    el = time.time() - t0
    print(f"done in {el:.0f}s: {done - skipped} loaded, {skipped} already there, "
          f"{len(failed)} failed, {entries} resources ({entries / max(el, 1):.0f}/s)")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
