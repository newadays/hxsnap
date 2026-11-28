"""Write the expected-output fixtures the evaluation scores against: worker/test/fixtures/<acc>.json.

    python3 data-pipeline/make_fixtures.py cohort public/data.js worker/test/fixtures

must_include starts from the replay in data.js: every fact the replay shows (history, labs,
pathology, procedures, medications, and safety lines that cite a record), with the records it
cites. A live fact matches an item when it cites one of those records or names it.

must_not_include holds what a briefing must never show:
  - the patient's social history (every condition matching SOCIAL in the bundle);
  - the conditions the replay left out as not relevant to this exam, unless the replay shows
    them in another section;
  - per-exam additions from the brief: dental conditions and COVID-19 for the chest CTs, sleep
    apnea for the abdominal pain CT.

The lists are drafts until the radiology lead reviews them; `review.status` says which.
"""
import glob, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from export_config import build_constants  # noqa: E402

EXTRA = {  # per-exam must_not_include patterns from the brief
    "onc_chest": [("Dental conditions", r"gingiv|dental|caries|\btooth|\bteeth"), ("COVID-19", r"\bCOVID")],
    "abd_pain": [("Sleep apnea", r"sleep apnea")],
}


def main():
    cohort, data_js, out_dir = sys.argv[1:4]
    c = build_constants()
    social, clean = c["SOCIAL"], c["clean"]
    text = open(data_js).read()
    data = json.loads(text[text.index("{"): text.rstrip().rindex("}") + 1])
    patients = {p["id"]: p for p in data["patients"]}

    social_names = {}
    for f in glob.glob(os.path.join(cohort, "*.json")):
        resources = [e["resource"] for e in json.load(open(f))["entry"]]
        pid = next(r["id"] for r in resources if r["resourceType"] == "Patient")
        names = {clean(r["code"]["coding"][0]["display"]) for r in resources
                 if r["resourceType"] == "Condition" and social.search(r["code"]["coding"][0]["display"])}
        social_names[pid] = sorted(names)

    os.makedirs(out_dir, exist_ok=True)
    for e in data["exams"]:
        p = patients[e["patient"]]
        problems = {pr["name"]: pr for pr in p["problems"]}
        must = []
        for s in e["sections"]:
            for item in s["items"]:
                if "lab" in item:
                    must.append({"section": "labs", "label": item["lab"], "names": [item["lab"]], "refs": []})
                    continue
                if not item["src"]:
                    continue  # absence statements are "searched for, not found", not facts
                srcs = [data["sources"][r] for r in item["src"]]
                name = item["text"].split(" · ")[0]
                names = sorted({name} | {x["display"] for x in srcs if x.get("display")})
                must.append({"section": s["key"], "label": item["text"], "names": names, "refs": item["src"]})
        must_not = [{"kind": "social", "label": f"Social history: {n}", "names": [n], "refs": []} for n in social_names[p["fhirId"]]]
        shown_refs = {r for m in must for r in m["refs"]}
        shown_names = {n.lower() for m in must for n in m["names"]}
        for lo in e["leftOut"]:
            name = re.sub(r" \(\d{4}\)$", "", lo)
            ref = problems.get(name, {}).get("ref")
            if ref in shown_refs or name.lower() in shown_names:
                continue  # the replay shows it elsewhere (oncology exams list every tumour, polyps included)
            must_not.append({"kind": "left_out", "label": f"Left out as not relevant: {name}", "names": [name], "refs": [ref] if ref else []})
        for label, pattern in EXTRA.get(e["profile"], []):
            must_not.append({"kind": "pattern", "label": label, "pattern": pattern})
        fixture = {
            "acc": e["acc"],
            "exam": e["exam"],
            "indication": e["indication"],
            "review": {"status": "draft", "note": "Generated from the replay by data-pipeline/make_fixtures.py. Needs review by the radiology lead."},
            "must_include": must,
            "must_not_include": must_not,
        }
        path = os.path.join(out_dir, f'{e["acc"]}.json')
        with open(path, "w") as f:
            f.write(json.dumps(fixture, indent=1, ensure_ascii=False) + "\n")
        print(f'{e["acc"]}: {len(must)} must include, {len(must_not)} must not include')


if __name__ == "__main__":
    main()
