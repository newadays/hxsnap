#!/usr/bin/env python3
"""Write one day's imaging orders (FHIR ServiceRequests) for the simulated EHR. Synthetic data only.

Orders follow the patients' own conditions: worker/src/data/exams.json lists, per condition,
the exams a clinician would order, an ICD-10 reason code and messy free-text indications the
way they arrive ("r/o mets", "SOB"). About a quarter of the orders are non-specific (abdominal
pain, headache, shortness of breath) for patients picked at random. Living adults only, one
order per patient. The same folder, date, count and seed give the same orders.

Accessions are ACC-9<day of year><nn>, so they never collide with the demo's ACC-2604xx.
Re-running for a date replaces that date's orders: the ServiceRequests are PUT at fixed ids,
and orders for that date that are no longer generated are deleted.

Usage: python3 ehr/scripts/orders.py <synthea fhir folder> [--date 2026-11-27] [--count 60]
         [--seed 2026] [--base http://127.0.0.1:8080/fhir] [--dry-run]
Standard library only.
"""
import argparse, collections, datetime, json, os, random, re, sys, urllib.error, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
CATALOG = os.path.join(HERE, "..", "..", "worker", "src", "data", "exams.json")
ACC_SYSTEM = "urn:hxsnap:accession"
DEPT_URL = "urn:hxsnap:ordering-department"
ICD10 = "http://hl7.org/fhir/sid/icd-10-cm"
FHIR_JSON = {"Content-Type": "application/fhir+json", "Accept": "application/fhir+json"}


def http(method, url, body=None):
    req = urllib.request.Request(url, data=body, method=method, headers=FHIR_JSON)
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        raise SystemExit(f"{method} {url}: HTTP {e.code}: {e.read()[:500].decode('utf-8', 'replace')}")


def read_patient(path, day):
    """The patient's id, age on `day`, conditions and latest practitioner, or None if not eligible."""
    rs = [e["resource"] for e in json.load(open(path))["entry"]]
    pt = next((r for r in rs if r["resourceType"] == "Patient"), None)
    if pt is None or pt.get("deceasedDateTime"):
        return None
    born = datetime.date.fromisoformat(pt["birthDate"])
    age = day.year - born.year - ((day.month, day.day) < (born.month, born.day))
    if age < 18:
        return None
    conds = [r for r in rs if r["resourceType"] == "Condition" and r.get("onsetDateTime", "")[:10] <= day.isoformat()]
    encs = sorted((r for r in rs if r["resourceType"] == "Encounter"), key=lambda r: r["period"]["start"])
    requester = None
    for enc in reversed(encs):
        who = next((p["individual"] for p in enc.get("participant", []) if "individual" in p), None)
        if who:
            requester = {k: v for k, v in who.items() if k in ("reference", "display")}
            break
    return {"id": pt["id"], "age": age, "conds": conds, "requester": requester}


def matches(trigger, patient):
    """Conditions that set off this trigger, active or recent ones first."""
    pat = re.compile(trigger["match"], re.I)
    hits = [c for c in patient["conds"] if pat.search(c["code"]["coding"][0]["display"])]
    active = lambda c: c.get("clinicalStatus", {}).get("coding", [{}])[0].get("code") == "active"
    return sorted(hits, key=lambda c: (active(c), c.get("onsetDateTime", "")), reverse=True)


def pick(patients, catalog, count, rng):
    """(patient, rule, condition or None) per order: triggered ones round-robin across conditions
    for variety, then non-specific ones."""
    by_trigger = collections.defaultdict(list)
    for p in patients:
        for t in catalog["triggers"]:
            hits = matches(t, p)
            if hits:
                by_trigger[t["match"]].append((p, t, hits[0]))
    for lst in by_trigger.values():
        rng.shuffle(lst)
    chosen, used = [], set()
    want = round(count * 0.75)
    queues = [by_trigger[t["match"]] for t in catalog["triggers"] if by_trigger[t["match"]]]
    while len(chosen) < want and any(queues):
        for q in queues:
            while q and q[0][0]["id"] in used:
                q.pop(0)
            if q and len(chosen) < want:
                p, t, c = q.pop(0)
                chosen.append((p, t, c))
                used.add(p["id"])
    rest = [p for p in patients if p["id"] not in used]
    rng.shuffle(rest)
    for p in rest[: count - len(chosen)]:
        chosen.append((p, rng.choice(catalog["fallback"]), None))
    return chosen


def service_request(i, day, p, rule, cond, exams, rng):
    exam = exams[rng.choice(rule["exams"])]
    acc = f"ACC-9{day.timetuple().tm_yday:03d}{i:02d}"
    minutes = rng.randrange(7 * 60, 17 * 60)
    authored = f"{day.isoformat()}T{minutes // 60:02d}:{minutes % 60:02d}:00-05:00"
    sr = {
        "resourceType": "ServiceRequest",
        "id": acc.lower(),
        "extension": [{"url": DEPT_URL, "valueString": rule["orderedBy"]}],
        "identifier": [{
            "type": {"coding": [{"system": "http://terminology.hl7.org/CodeSystem/v2-0203", "code": "ACSN"}]},
            "system": ACC_SYSTEM, "value": acc}],
        "status": "active",
        "intent": "order",
        "priority": {"Routine": "routine", "Urgent": "urgent", "STAT": "stat"}[rule["priority"]],
        "category": [{"coding": [{"system": "http://snomed.info/sct", "code": "363679005", "display": "Imaging"}]}],
        "code": {"coding": [{"system": "urn:hxsnap:orderable", "code": exam["code"], "display": exam["exam"]}], "text": exam["exam"]},
        "subject": {"reference": f"Patient/{p['id']}"},
        "authoredOn": authored,
        "reasonCode": [{"coding": [{"system": ICD10, "code": rule["icd10"][0], "display": rule["icd10"][1]}],
                        "text": rng.choice(rule["indications"])}],
    }
    if cond is not None:
        sr["reasonReference"] = [{"reference": f"Condition/{cond['id']}"}]
    if p["requester"]:
        sr["requester"] = p["requester"]
    return sr


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    ap.add_argument("folder")
    ap.add_argument("--date", default="2026-11-27", help="the worklist day (the demo's study date)")
    ap.add_argument("--count", type=int, default=60, help="orders for the day, at most 99")
    ap.add_argument("--seed", type=int, default=2026)
    ap.add_argument("--base", default="http://127.0.0.1:8080/fhir")
    ap.add_argument("--dry-run", action="store_true", help="print the mix, write nothing to HAPI")
    a = ap.parse_args()
    if not 1 <= a.count <= 99:
        raise SystemExit("--count must be 1 to 99")
    day = datetime.date.fromisoformat(a.date)
    catalog = json.load(open(CATALOG))
    exams = {e["code"]: e for e in catalog["exams"]}
    rng = random.Random(f"{a.seed}-{a.date}")

    files = sorted(f for f in os.listdir(a.folder) if f.endswith(".json") and not f.startswith(("hospital", "practitioner")))
    patients = [p for p in (read_patient(os.path.join(a.folder, f), day) for f in files) if p]
    chosen = pick(patients, catalog, a.count, rng)
    orders = [service_request(i + 1, day, p, rule, cond, exams, rng) for i, (p, rule, cond) in enumerate(chosen)]

    print(f"{len(patients)} living adults, {len(orders)} orders for {a.date}")
    mix = collections.Counter(o["code"]["text"] for o in orders)
    for name, n in mix.most_common():
        print(f"  {n:3d}  {name}")
    print("  priority:", dict(collections.Counter(o["priority"] for o in orders)),
          "| from a condition:", sum("reasonReference" in o for o in orders))
    if a.dry_run:
        for o in orders[:8]:
            print(f"  {o['identifier'][0]['value']}  {o['code']['text']:45s} “{o['reasonCode'][0]['text']}”")
        return

    base = a.base.rstrip("/")
    keep = {o["id"] for o in orders}
    old = http("GET", f"{base}/ServiceRequest?authored={a.date}&identifier={ACC_SYSTEM}|&_elements=id&_count=500")
    # acc-8… are the test scenarios' orders (ehr/scenarios.py): leave them.
    stale = [e["resource"]["id"] for e in old.get("entry", []) if e["resource"]["id"] not in keep and not e["resource"]["id"].startswith("acc-8")]
    bundle = {"resourceType": "Bundle", "type": "transaction", "entry":
              [{"resource": o, "request": {"method": "PUT", "url": f"ServiceRequest/{o['id']}"}} for o in orders] +
              [{"request": {"method": "DELETE", "url": f"ServiceRequest/{i}"}} for i in stale]}
    resp = http("POST", base, json.dumps(bundle).encode())
    bad = [e["response"]["status"] for e in resp.get("entry", []) if not e["response"]["status"].startswith(("200", "201", "204"))]
    if bad:
        raise SystemExit(f"{len(bad)} entries failed, e.g. {bad[0]}")
    print(f"loaded {len(orders)} orders into {base}" + (f", removed {len(stale)} old ones" if stale else ""))


if __name__ == "__main__":
    main()
