"""Split Synthea FHIR R4 bundles into per-type NDJSON files for the Worker's R2 bucket.

For each bundle it writes:

    <out>/<patientId>/<ResourceType>.ndjson   one resource per line, in bundle order
    <out>/<patientId>/manifest.json           resource counts and Patient demographics

Usage:
    python3 data-pipeline/split_bundles.py cohort fhir
    python3 data-pipeline/split_bundles.py cohort/Johnathon*.json worker/test/fixtures/fhir \\
        --skip Claim,ExplanationOfBenefit,Provenance

The first argument is a folder of bundles or one or more bundle files. --skip leaves those
types out of the NDJSON files; the manifest still counts them. Output is deterministic, so
re-running on the same bundles produces identical files.
"""
import argparse, collections, glob, hashlib, json, os, re, shutil

MRN_PREFIX = "SYN-"


def nodigits(s):
    return re.sub(r"\d+$", "", s)


def mrn_for(pid):
    # Same formula as build.py, so the Worker and data.js show the same MRN.
    return MRN_PREFIX + str(int(hashlib.md5(pid.encode()).hexdigest(), 16))[:7]


def dump(obj):
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False)


def demographics(pt):
    name = pt["name"][0]
    given, family = nodigits(name["given"][0]), nodigits(name["family"])
    addr = (pt.get("address") or [{}])[0]
    race = next((e["extension"][0]["valueCoding"]["display"] for e in pt.get("extension", [])
                 if "us-core-race" in e["url"]), "")
    out = {"name": f"{given} {family}", "given": given, "family": family, "gender": pt["gender"],
           "birthDate": pt["birthDate"], "city": addr.get("city", ""), "state": addr.get("state", ""),
           "race": race, "mrn": mrn_for(pt["id"])}
    if pt.get("deceasedDateTime"):
        out["deceasedDateTime"] = pt["deceasedDateTime"]
    return out


def split(path, out_root, skip):
    raw = open(path, "rb").read()
    resources = [e["resource"] for e in json.loads(raw)["entry"]]
    patients = [r for r in resources if r["resourceType"] == "Patient"]
    if len(patients) != 1:
        raise SystemExit(f"{path}: expected one Patient, found {len(patients)}")
    pid = patients[0]["id"]
    if not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", pid):
        raise SystemExit(f"{path}: unexpected patient id {pid!r}")

    by_type = collections.OrderedDict()
    for r in resources:
        by_type.setdefault(r["resourceType"], []).append(r)

    out = os.path.join(out_root, pid)
    if os.path.isdir(out):
        shutil.rmtree(out)
    os.makedirs(out)
    stored = {}
    for t in sorted(by_type):
        if t in skip:
            continue
        body = "".join(dump(r) + "\n" for r in by_type[t]).encode()
        with open(os.path.join(out, f"{t}.ndjson"), "wb") as f:
            f.write(body)
        stored[t] = len(body)

    counts = dict(sorted(((t, len(rs)) for t, rs in by_type.items()), key=lambda kv: (-kv[1], kv[0])))
    manifest = {
        "patientId": pid,
        "patient": demographics(patients[0]),
        "counts": counts,
        "total": len(resources),
        "stored": stored,
        "source": {"file": os.path.basename(path), "sha256": hashlib.sha256(raw).hexdigest()},
    }
    with open(os.path.join(out, "manifest.json"), "w") as f:
        f.write(json.dumps(manifest, indent=1, ensure_ascii=False) + "\n")
    return manifest


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("inputs", nargs="+", help="a folder of bundles, or bundle files")
    ap.add_argument("out", help="output folder, for example fhir")
    ap.add_argument("--skip", default="", help="comma-separated resource types to leave out of the NDJSON")
    a = ap.parse_args()
    files = []
    for p in a.inputs:
        files += sorted(glob.glob(os.path.join(p, "*.json"))) if os.path.isdir(p) else [p]
    if not files:
        raise SystemExit("no bundles found")
    skip = {s.strip() for s in a.skip.split(",") if s.strip()}
    for path in files:
        m = split(path, a.out, skip)
        print(f'{m["patient"]["name"]:22s} {m["patientId"]}  {m["total"]:6d} resources, {len(m["stored"])} files')


if __name__ == "__main__":
    main()
