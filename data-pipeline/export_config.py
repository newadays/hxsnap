"""Export build.py's orders and rules as JSON for the Worker, so both use the same values.

Writes three files into worker/src/data/:

    orders.json    the seven imaging orders (ORDERS), each with the patient's FHIR id
    profiles.json  what each exam type looks for (PROFILES)
    rules.json     the social-history pattern (SOCIAL), lab short names (SHORT_LAB),
                   reference ranges (REF) and the demo's study date (TODAY)

Usage (after split_bundles.py, which writes the manifests used to look up patient ids):
    python3 data-pipeline/export_config.py fhir worker/src/data

build.py is left untouched: this runs only its constants section, which ends at the
"load a bundle" marker, and reads the values from there.
"""
import glob, json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
MARKER = "# ---------------------------------------------------------------- load a bundle"


def build_constants():
    src = open(os.path.join(HERE, "build.py")).read()
    if MARKER not in src:
        raise SystemExit("build.py changed: constants marker not found")
    ns = {"__name__": "build_constants", "__file__": os.path.join(HERE, "build.py")}
    exec(compile(src.split(MARKER)[0], "build.py", "exec"), ns)
    return ns


def write(path, obj):
    with open(path, "w") as f:
        f.write(json.dumps(obj, indent=1, ensure_ascii=False) + "\n")
    print("wrote", path)


def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    fhir_dir, out_dir = sys.argv[1], sys.argv[2]
    c = build_constants()

    ids = {}
    for m in glob.glob(os.path.join(fhir_dir, "*", "manifest.json")):
        man = json.load(open(m))
        ids[man["patient"]["given"]] = man["patientId"]
    orders = []
    for given, items in c["ORDERS"].items():
        if given not in ids:
            raise SystemExit(f"no manifest for {given}; run split_bundles.py on the whole cohort first")
        orders += [dict(o, patientId=ids[given]) for o in items]
    orders.sort(key=lambda o: o["acc"])

    os.makedirs(out_dir, exist_ok=True)
    write(os.path.join(out_dir, "orders.json"), orders)
    write(os.path.join(out_dir, "profiles.json"), c["PROFILES"])
    write(os.path.join(out_dir, "rules.json"), {
        "social": c["SOCIAL"].pattern,
        "shortLab": [[k, v] for k, v in c["SHORT_LAB"].items()],
        "refRanges": {k: list(v) for k, v in c["REF"].items()},
        "today": str(c["TODAY"]),
    })


if __name__ == "__main__":
    main()
