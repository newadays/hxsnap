"""Turn the Synthea FHIR R4 bundles (20 patients) into compact demo data plus an agent trace per imaging order.

Everything clinical comes from the Synthea records. The only additions are the imaging orders
(accession, exam, indication), which Synthea does not generate.
"""
import json, glob, re, base64, hashlib, collections, datetime, sys, os

COHORT = sys.argv[1] if len(sys.argv) > 1 else "cohort"
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(__file__), "..", "public", "data.js")

TODAY = datetime.date(2026, 11, 27)

def clean(s):
    s = re.sub(r"\s*\((disorder|procedure|finding|situation|regime/therapy|physical object|environment|body structure|morphologic abnormality)\)", "", s or "")
    return s.strip()

def nodigits(s):
    return re.sub(r"\d+$", "", s)

def d(s):
    return (s or "")[:10]

def fmt(date):
    if not date: return "date not documented"
    y, m, dd = date.split("-")
    return datetime.date(int(y), int(m), int(dd)).strftime("%b %-d, %Y")

def fmt_my(date):
    y, m, _ = date.split("-")
    return datetime.date(int(y), int(m), 1).strftime("%B %Y")

def age_on(birth, on=TODAY):
    b = datetime.date(*map(int, birth.split("-")))
    return on.year - b.year - ((on.month, on.day) < (b.month, b.day))

def num(v, nd=1):
    if v is None: return None
    if abs(v) >= 100: return round(v)
    return round(v, nd)

SOCIAL = re.compile(r"employment|labor force|education|stress|social isolation|violence|criminal|housing|transport|medication review|received higher|limited social|reports of violence|unhealthy alcohol|risk activity|victim|lack of access|not in labor|housing unsatisfactory|refugee|served in armed|abuse|misuse|dependence|addiction|overdose|alcoholism", re.I)

# ---------------------------------------------------------------- imaging orders (demo layer)
ORDERS = {
    "Georgianna": [
        dict(acc="ACC-260411", exam="CT chest with IV contrast", modality="CT", anatomy="Chest", indication="Malignancy",
             profile="onc_chest", priority="Routine", orderedBy="Oncology clinic", time="08:10"),
        dict(acc="ACC-260412", exam="CT abdomen and pelvis with IV contrast", modality="CT", anatomy="Abdomen and pelvis",
             indication="Encounter for observation of specific findings", profile="onc_abdomen", priority="Routine",
             orderedBy="Oncology clinic", time="08:12"),
    ],
    "Broderick": [
        dict(acc="ACC-260415", exam="CT chest with IV contrast", modality="CT", anatomy="Chest", indication="Malignancy",
             profile="onc_chest", priority="Routine", orderedBy="Thoracic oncology", time="09:05"),
        dict(acc="ACC-260416", exam="MRI brain with and without contrast", modality="MR", anatomy="Brain", indication="Malignancy",
             profile="onc_brain", priority="Routine", orderedBy="Thoracic oncology", time="09:06"),
    ],
    "Johnathon": [
        dict(acc="ACC-260418", exam="MRI brain without contrast", modality="MR", anatomy="Brain", indication="Weakness",
             profile="neuro", priority="STAT", orderedBy="Emergency department", time="10:41"),
    ],
    "Ezra": [
        dict(acc="ACC-260420", exam="CT abdomen and pelvis with IV contrast", modality="CT", anatomy="Abdomen and pelvis",
             indication="Abdominal pain", profile="abd_pain", priority="Urgent", orderedBy="Emergency department", time="11:20"),
    ],
    "Abel": [
        dict(acc="ACC-260422", exam="MRI pelvis (prostate) with and without contrast", modality="MR", anatomy="Pelvis",
             indication="Prostate cancer", profile="onc_prostate", priority="Routine", orderedBy="Urology clinic", time="13:30"),
    ],
    "Oscar": [
        dict(acc="ACC-260423", exam="CT chest with IV contrast", modality="CT", anatomy="Chest", indication="Malignancy",
             profile="onc_chest", priority="Routine", orderedBy="Thoracic oncology", time="13:36"),
        dict(acc="ACC-260424", exam="MRI brain with and without contrast", modality="MR", anatomy="Brain", indication="Malignancy",
             profile="onc_brain", priority="Routine", orderedBy="Thoracic oncology", time="13:37"),
    ],
    "Jada": [
        dict(acc="ACC-260425", exam="CT chest with IV contrast", modality="CT", anatomy="Chest", indication="Malignancy",
             profile="onc_chest", priority="Routine", orderedBy="Thoracic oncology", time="13:44"),
    ],
    "Delora": [
        dict(acc="ACC-260426", exam="CT abdomen and pelvis with IV contrast", modality="CT", anatomy="Abdomen and pelvis", indication="Encounter for observation of specific findings",
             profile="onc_abdomen", priority="Routine", orderedBy="Oncology clinic", time="13:52"),
        dict(acc="ACC-260427", exam="CT chest with IV contrast", modality="CT", anatomy="Chest", indication="Malignancy",
             profile="onc_chest", priority="Routine", orderedBy="Oncology clinic", time="13:53"),
    ],
    "Raul": [
        dict(acc="ACC-260428", exam="MRI brain without contrast", modality="MR", anatomy="Brain", indication="Weakness",
             profile="neuro", priority="STAT", orderedBy="Emergency department", time="14:02"),
    ],
    "Major": [
        dict(acc="ACC-260429", exam="MRI pelvis (prostate) with and without contrast", modality="MR", anatomy="Pelvis", indication="Prostate cancer",
             profile="onc_prostate", priority="Routine", orderedBy="Urology clinic", time="14:10"),
        dict(acc="ACC-260430", exam="CT abdomen and pelvis with IV contrast", modality="CT", anatomy="Abdomen and pelvis", indication="Encounter for observation of specific findings",
             profile="onc_abdomen", priority="Routine", orderedBy="Urology clinic", time="14:11"),
    ],
    "Joline": [
        dict(acc="ACC-260431", exam="CT abdomen and pelvis with IV contrast", modality="CT", anatomy="Abdomen and pelvis", indication="Abdominal pain",
             profile="abd_pain", priority="Urgent", orderedBy="Emergency department", time="14:19"),
        dict(acc="ACC-260432", exam="MRI brain without contrast", modality="MR", anatomy="Brain", indication="Weakness",
             profile="neuro", priority="Urgent", orderedBy="Emergency department", time="14:20"),
    ],
    "Denisha": [
        dict(acc="ACC-260433", exam="CT chest with IV contrast", modality="CT", anatomy="Chest", indication="Malignancy",
             profile="onc_chest", priority="Routine", orderedBy="Thoracic oncology", time="14:31"),
        dict(acc="ACC-260434", exam="MRI brain with and without contrast", modality="MR", anatomy="Brain", indication="Malignancy",
             profile="onc_brain", priority="Routine", orderedBy="Thoracic oncology", time="14:32"),
    ],
    "Sherrell": [
        dict(acc="ACC-260435", exam="CT abdomen and pelvis with IV contrast", modality="CT", anatomy="Abdomen and pelvis", indication="Encounter for observation of specific findings",
             profile="onc_abdomen", priority="Routine", orderedBy="Oncology clinic", time="14:45"),
    ],
    "Ross": [
        dict(acc="ACC-260436", exam="MRI brain without contrast", modality="MR", anatomy="Brain", indication="Weakness",
             profile="neuro", priority="STAT", orderedBy="Emergency department", time="14:58"),
        dict(acc="ACC-260437", exam="CT abdomen and pelvis with IV contrast", modality="CT", anatomy="Abdomen and pelvis", indication="Abdominal pain",
             profile="abd_pain", priority="Urgent", orderedBy="Emergency department", time="14:59"),
    ],
    "Rachell": [
        dict(acc="ACC-260438", exam="CT chest with IV contrast", modality="CT", anatomy="Chest", indication="Malignancy",
             profile="onc_chest", priority="Routine", orderedBy="Breast oncology", time="15:12"),
        dict(acc="ACC-260439", exam="CT abdomen and pelvis with IV contrast", modality="CT", anatomy="Abdomen and pelvis", indication="Encounter for observation of specific findings",
             profile="onc_abdomen", priority="Routine", orderedBy="Breast oncology", time="15:13"),
    ],
    "Zack": [
        dict(acc="ACC-260440", exam="MRI pelvis (prostate) with and without contrast", modality="MR", anatomy="Pelvis", indication="Prostate cancer",
             profile="onc_prostate", priority="Routine", orderedBy="Urology clinic", time="15:26"),
    ],
    "Gregorio": [
        dict(acc="ACC-260441", exam="MRI brain without contrast", modality="MR", anatomy="Brain", indication="Weakness",
             profile="neuro", priority="Urgent", orderedBy="Emergency department", time="15:40"),
        dict(acc="ACC-260442", exam="CT abdomen and pelvis with IV contrast", modality="CT", anatomy="Abdomen and pelvis", indication="Abdominal pain",
             profile="abd_pain", priority="Urgent", orderedBy="Emergency department", time="15:41"),
    ],
    "Sofia": [
        dict(acc="ACC-260443", exam="CT chest with IV contrast", modality="CT", anatomy="Chest", indication="Malignancy",
             profile="onc_chest", priority="Routine", orderedBy="Breast oncology", time="15:55"),
    ],
    "Yanira": [
        dict(acc="ACC-260444", exam="MRI brain without contrast", modality="MR", anatomy="Brain", indication="Weakness",
             profile="neuro", priority="STAT", orderedBy="Emergency department", time="16:08"),
    ],
    "Ava": [
        dict(acc="ACC-260445", exam="CT abdomen and pelvis with IV contrast", modality="CT", anatomy="Abdomen and pelvis", indication="Abdominal pain",
             profile="abd_pain", priority="Urgent", orderedBy="Emergency department", time="16:20"),
    ],
}

PROFILES = {
    "onc_chest": dict(name="Oncology · chest", cond=r"neoplasm|cancer|carcinoma|metasta|lung|bronch|pulmonary|pleural|asthma|COPD|emphysema|myocardial|ischemic heart|heart failure",
                      labs=["Hemoglobin [Mass", "Leukocytes [#", "Platelets [#", "Glomerular", "Creatinine [Mass/volume] in Blood", "Creatinine [Mass/volume] in Serum", "Prostate specific"],
                      proc=r"tomograph|resonance|X-ray of chest|chemo|radiation|resection|ectomy|biopsy|thoracent|bronchosc|Combined", meds=r"metformin|cisplatin|carboplatin|paclitaxel|pemetrexed|etoposide|chemo|nicotine",
                      contrast="iodinated", lookback=8),
    # Non-oncologic chest: PE, infection, dyspnea, cough. Oncologic indications (nodule, mass,
    # cancer, metastases, staging) use onc_chest instead (worker/src/data/exams.json "oncologyIf").
    "chest": dict(name="Chest · PE, infection and dyspnea", cond=r"embol|thromb|DVT|pneumonia|COVID|bronch|asthma|COPD|emphysema|pleur|pulmonary|lung|heart failure|myocardial|ischemic heart|atrial|sepsis|neoplasm|cancer|carcinoma|metasta",
                  labs=["Leukocytes [#", "Hemoglobin [Mass", "Glomerular", "Creatinine [Mass/volume] in Blood", "Creatinine [Mass/volume] in Serum"],
                  proc=r"tomograph|X-ray of chest|thoracent|bronchosc|ectomy|transplant|bypass|resection",
                  meds=r"apixaban|rivaroxaban|warfarin|heparin|enoxaparin|dabigatran|estradiol|contracept|Seasonique|metformin",
                  contrast="iodinated", lookback=8),
    "onc_abdomen": dict(name="Oncology · abdomen and pelvis", cond=r"neoplasm|cancer|carcinoma|metasta|polyp|colon|rectal|liver|kidney|proteinuria|albuminuria|anemia",
                        labs=["Hemoglobin [Mass", "Leukocytes [#", "Platelets [#", "Glomerular", "Creatinine [Mass/volume] in Blood", "Creatinine [Mass/volume] in Serum", "Alkaline phosphatase", "Bilirubin.total [Mass/volume] in Serum", "Alanine aminotransferase"],
                        proc=r"tomograph|resonance|chemo|radiation|resection|ectomy|colonoscopy|polypectomy|biopsy|Combined", meds=r"metformin|fluorouracil|oxaliplatin|capecitabine|irinotecan|chemo",
                        contrast="iodinated", lookback=8),
    "onc_brain": dict(name="Oncology · brain", cond=r"neoplasm|cancer|carcinoma|metasta|seizure|accident|stroke|headache|dementia|alzheimer|cerebr|concussion|brain injury",
                      labs=["Glomerular", "Creatinine [Mass/volume] in Blood", "Creatinine [Mass/volume] in Serum", "Hemoglobin [Mass", "Platelets [#"],
                      proc=r"resonance|tomograph|chemo|radiation|biopsy|Combined|brain", meds=r"dexamethasone|levetiracetam|phenytoin|chemo|clopidogrel|aspirin|prasugrel",
                      contrast="gadolinium", lookback=8),
    "neuro": dict(name="Neuro · stroke and weakness", cond=r"accident|stroke|cerebr|seizure|epilep|hypertension|atrial|diabetes|hyperlipid|ischemic heart|infarction|migraine|dementia|alzheimer|concussion|brain injury",
                  labs=["Cholesterol in LDL", "Hemoglobin A1c", "Glucose [Mass/volume] in Blood", "Platelets [#", "Glomerular"],
                  proc=r"thrombect|resonance|tomograph|echocard|carotid|angiog|endarter", meds=r"alteplase|clopidogrel|aspirin|warfarin|apixaban|rivaroxaban|statin|lisinopril|hydrochlorothiazide|amlodipine|levetiracetam|phenytoin|valproate",
                  contrast=None, lookback=10),
    "abd_pain": dict(name="Abdomen · pain", cond=r"kidney|renal|diabetes|polyp|colon|liver|gall|pancrea|anemia|ischemic heart|infarction|hernia|append|diverticul|hypertension",
                     labs=["Glomerular", "Creatinine [Mass/volume] in Serum", "Creatinine [Mass/volume] in Blood", "Leukocytes [#", "Hemoglobin [Mass", "Alkaline phosphatase", "Bilirubin.total [Mass/volume] in Serum", "Alanine aminotransferase", "Hemoglobin A1c"],
                     proc=r"colonoscopy|polypectomy|resection|ectomy|angiog|coronary|tomograph|resonance", meds=r"metformin|clopidogrel|aspirin|prasugrel|insulin|ibuprofen|naproxen",
                     contrast="iodinated", lookback=8),
    "onc_prostate": dict(name="Oncology · prostate", cond=r"prostat|neoplasm|carcinoma|cancer|metasta|kidney|anemia",
                         labs=["Prostate specific", "Glomerular", "Creatinine [Mass/volume] in Blood", "Creatinine [Mass/volume] in Serum", "Hemoglobin [Mass"],
                         proc=r"prostat|biopsy|radiation|hormone|orchiect|hospice|tomograph|resonance|rectum", meds=r"leuprolide|bicalutamide|enzalutamide|abiraterone|tamsulosin|finasteride",
                         contrast="gadolinium", lookback=12),
}

SHORT_LAB = {"Hemoglobin [Mass": "Hemoglobin", "Leukocytes [#": "WBC", "Platelets [#": "Platelets", "Glomerular": "eGFR",
             "Creatinine [Mass/volume] in Blood": "Creatinine", "Creatinine [Mass/volume] in Serum": "Creatinine",
             "Prostate specific": "PSA", "Alkaline phosphatase": "Alkaline phosphatase", "Bilirubin.total [Mass/volume] in Serum": "Total bilirubin",
             "Alanine aminotransferase": "ALT", "Hemoglobin.gastrointestinal": "Fecal occult blood", "Cholesterol in LDL": "LDL cholesterol",
             "Hemoglobin A1c": "Hemoglobin A1c", "Glucose [Mass/volume] in Blood": "Glucose"}
REF = {"Hemoglobin": (12.0, 17.5), "WBC": (4.0, 11.0), "Platelets": (150, 400), "eGFR": (60, None), "Creatinine": (0.6, 1.3),
       "PSA": (None, 4.0), "Alkaline phosphatase": (40, 130), "Total bilirubin": (0.2, 1.2), "ALT": (7, 56),
       "LDL cholesterol": (None, 100), "Hemoglobin A1c": (None, 5.7), "Glucose": (70, 99)}

# ---------------------------------------------------------------- load a bundle
def load(prefix):
    (f,) = glob.glob(f"{COHORT}/{prefix}[0-9]*_*.json")
    R = [e["resource"] for e in json.load(open(f))["entry"]]
    return f.split("/")[-1], R

def resdate(r):
    t = r["resourceType"]
    if t == "Condition": return d(r.get("onsetDateTime"))
    if t == "Procedure": return d(r.get("performedPeriod", {}).get("start") or r.get("performedDateTime"))
    if t == "Observation": return d(r.get("effectiveDateTime"))
    if t == "MedicationRequest": return d(r.get("authoredOn"))
    if t == "Encounter": return d(r["period"]["start"])
    if t == "DocumentReference": return d(r.get("date"))
    if t == "DiagnosticReport": return d(r.get("effectiveDateTime"))
    if t == "ImagingStudy": return d(r.get("started"))
    if t == "AllergyIntolerance": return d(r.get("recordedDate"))
    return ""

def code(r):
    if r["resourceType"] == "MedicationRequest":
        c = r.get("medicationCodeableConcept", {}).get("coding", [{}])[0]
    else:
        c = r.get("code", {}).get("coding", [{}])[0] if "code" in r else r.get("type", [{}])[0].get("coding", [{}])[0] if isinstance(r.get("type"), list) else {}
    return c.get("code", ""), c.get("display", ""), c.get("system", "")

def build_patient(prefix, idx):
    fname, R = load(prefix)
    pt = [r for r in R if r["resourceType"] == "Patient"][0]
    pid = pt["id"]
    nm = pt["name"][0]
    given, family = nodigits(nm["given"][0]), nodigits(nm["family"])
    mrn = "SYN-" + str(int(hashlib.md5(pid.encode()).hexdigest(), 16))[:7]
    addr = pt.get("address", [{}])[0]
    counts = collections.Counter(r["resourceType"] for r in R)
    byid = {}

    def src(r, label=None, value=None):
        """Register a resource as a citable source and return its ref."""
        ref = f'{r["resourceType"]}/{r["id"]}'
        if ref not in byid:
            c, disp, sys_ = code(r)
            rec = {"type": r["resourceType"], "id": r["id"], "date": resdate(r), "display": clean(disp), "code": c, "system": sys_.split("/")[-1]}
            if r["resourceType"] == "Observation" and "valueQuantity" in r:
                rec["value"] = num(r["valueQuantity"]["value"], 2); rec["unit"] = r["valueQuantity"].get("unit", "")
            if r["resourceType"] == "Observation" and "valueCodeableConcept" in r:
                rec["valueText"] = clean(r["valueCodeableConcept"]["coding"][0]["display"])
            if r["resourceType"] == "Condition":
                rec["status"] = r["clinicalStatus"]["coding"][0]["code"]; rec["abated"] = d(r.get("abatementDateTime"))
            if r["resourceType"] == "MedicationRequest":
                rec["status"] = r.get("status")
            if r["resourceType"] == "DocumentReference":
                rec["text"] = base64.b64decode(r["content"][0]["attachment"]["data"]).decode(errors="ignore")[:2600]
                rec["display"] = clean(r["type"]["coding"][0]["display"])
            if r["resourceType"] == "Encounter":
                rec["display"] = clean(r["type"][0]["coding"][0]["display"]); rec["class"] = r["class"]["code"]
            byid[ref] = rec
        return ref

    conds = [r for r in R if r["resourceType"] == "Condition"]
    procs = [r for r in R if r["resourceType"] == "Procedure"]
    obs = [r for r in R if r["resourceType"] == "Observation"]
    meds = [r for r in R if r["resourceType"] == "MedicationRequest"]
    encs = sorted([r for r in R if r["resourceType"] == "Encounter"], key=resdate)
    docs = sorted([r for r in R if r["resourceType"] == "DocumentReference"], key=resdate)

    # problems: clinical disorders only, deduplicated by name (keep latest onset)
    problems = {}
    for r in conds:
        name = clean(code(r)[1])
        disp = code(r)[1]
        if "(finding)" in disp and not re.search(r"prediabetes|history of", disp, re.I): continue
        if SOCIAL.search(disp): continue
        if re.search(r"gingiv|dental|caries|teeth|tooth|sprain|laceration|pharyngitis|sinusitis|bronchitis|cystitis|sore throat|miscarriage", disp, re.I):
            kind = "minor"
        else:
            kind = "major"
        prev = problems.get(name)
        if not prev or resdate(r) > prev["onset"]:
            problems[name] = {"name": name, "onset": resdate(r), "status": r["clinicalStatus"]["coding"][0]["code"],
                              "abated": d(r.get("abatementDateTime")), "ref": src(r), "kind": kind,
                              "count": (prev["count"] + 1) if prev else 1}
        else:
            prev["count"] += 1
    problems = sorted(problems.values(), key=lambda x: x["onset"], reverse=True)

    # procedures grouped by name
    pgroups = collections.OrderedDict()
    for r in sorted(procs, key=resdate):
        name = clean(code(r)[1])
        if re.search(r"dental|gingiv|teeth|tooth|plaque|fluoride|oral health|screening for|assessment|depression|anxiety|certification|notifications|reconciliation|care needs|individualized plan|initial patient|fall scale|impression|denture|restoration", name, re.I):
            continue
        g = pgroups.setdefault(name, {"name": name, "first": resdate(r), "last": resdate(r), "count": 0, "refs": []})
        g["last"] = resdate(r); g["count"] += 1
        g.setdefault("_rs", []).append(r); g["_rs"] = g["_rs"][-3:]
    for g in pgroups.values(): g["refs"] = [src(x) for x in g.pop("_rs")]
    procedures = sorted(pgroups.values(), key=lambda x: x["last"], reverse=True)

    # labs: series per short name
    labs = collections.OrderedDict()
    for r in sorted(obs, key=resdate):
        disp = code(r)[1]
        if "valueQuantity" not in r: continue
        cat = r.get("category", [{}])[0].get("coding", [{}])[0].get("code")
        if cat != "laboratory": continue
        short = None
        for k, v in SHORT_LAB.items():
            if disp.startswith(k) or k in disp:
                short = v; break
        if not short: continue
        dt = resdate(r)
        if dt < str(TODAY.year - 12): continue
        unit = r["valueQuantity"].get("unit", "").replace("mL/min/{1.73_m2}", "mL/min/1.73 m²").replace("{cells}", "").replace("10*3/uL", "×10³/µL").replace("10*9/L", "×10⁹/L")
        s = labs.setdefault(short, {"name": short, "unit": unit, "points": []})
        nd = {"eGFR": 0, "Creatinine": 2, "PSA": 2, "Hemoglobin": 1, "WBC": 1, "Platelets": 0, "Hemoglobin A1c": 1, "LDL cholesterol": 0, "Glucose": 0, "Alkaline phosphatase": 0, "ALT": 0, "Total bilirubin": 1}.get(short, 1)
        v = round(r["valueQuantity"]["value"], nd); v = int(v) if nd == 0 else v
        s["points"].append([dt, v, src(r)])
    for s in labs.values():
        s["points"] = s["points"][-24:]
        lo, hi = REF.get(s["name"], (None, None)); s["ref"] = [lo, hi]

    # vitals and social
    def latest(pat):
        xs = [r for r in obs if re.search(pat, code(r)[1])]
        return max(xs, key=resdate) if xs else None
    smoke = latest(r"Tobacco smoking status")
    bmi = latest(r"Body mass index")
    bp = latest(r"Blood pressure panel")
    vitals = {}
    if smoke: vitals["Smoking"] = {"value": clean(smoke["valueCodeableConcept"]["coding"][0]["display"]), "date": resdate(smoke), "ref": src(smoke)}
    if bmi: vitals["BMI"] = {"value": f'{num(bmi["valueQuantity"]["value"])}', "date": resdate(bmi), "ref": src(bmi)}
    if bp and "component" in bp:
        comp = {c["code"]["coding"][0]["display"]: c["valueQuantity"]["value"] for c in bp["component"]}
        sys_ = next((v for k, v in comp.items() if "Systolic" in k), None); dia = next((v for k, v in comp.items() if "Diastolic" in k), None)
        vitals["Blood pressure"] = {"value": f"{round(sys_)}/{round(dia)} mmHg", "date": resdate(bp), "ref": src(bp)}

    # medications: unique names, latest status
    mgroups = {}
    for r in sorted(meds, key=resdate):
        name = code(r)[1]
        if not name: continue
        mgroups[name] = {"name": name, "status": r.get("status"), "date": resdate(r), "_r": r}
    for m in mgroups.values(): m["ref"] = src(m.pop("_r"))
    medications = sorted(mgroups.values(), key=lambda m: (m["status"] != "active", m["date"]), reverse=False)
    medications = sorted(medications, key=lambda m: (0 if m["status"] == "active" else 1, -int(m["date"].replace("-", "") or 0)))

    # encounters (recent 40)
    encounters = [{"date": resdate(r), "type": clean(r["type"][0]["coding"][0]["display"]), "class": r["class"]["code"],
                   "reason": clean(r.get("reasonCode", [{}])[0].get("coding", [{}])[0].get("display", "")) if r.get("reasonCode") else "",
                   "ref": src(r)} for r in encs[-40:]][::-1]

    # notes (recent 10)
    notes = [{"date": resdate(r), "type": clean(r["type"]["coding"][0]["display"]), "ref": src(r)} for r in docs[-10:]][::-1]

    p = {"id": f"p{idx}", "fhirId": pid, "file": fname, "mrn": mrn, "given": given, "family": family,
         "name": f"{given} {family}", "sex": pt["gender"], "birthDate": pt["birthDate"], "age": age_on(pt["birthDate"]),
         "city": addr.get("city", ""), "state": addr.get("state", ""),
         "race": next((e["extension"][0]["valueCoding"]["display"] for e in pt.get("extension", []) if "us-core-race" in e["url"]), ""),
         "counts": dict(counts.most_common()), "total": sum(counts.values()),
         "problems": problems, "procedures": procedures, "labs": labs, "vitals": vitals, "medications": medications,
         "encounters": encounters, "notes": notes}
    return p, R, byid, src

# ---------------------------------------------------------------- agent: facts per exam
def lab_series(p, name):
    s = p["labs"].get(name)
    if not s or not s["points"]: return None
    return s

def flag(name, v):
    lo, hi = REF.get(name, (None, None))
    if lo is not None and v < lo: return "L"
    if hi is not None and v > hi: return "H"
    return ""

def run_agent(p, R, byid, src, order):
    prof = PROFILES[order["profile"]]
    since = str(TODAY.year - prof["lookback"])
    sex = "woman" if p["sex"] == "female" else "man"
    sections = []
    missing = []
    discrepancies = []
    left_out = []
    tool_calls = []

    # 1 history and symptoms: relevant problems
    rel, irrel = [], []
    for pr in p["problems"]:
        if pr["kind"] == "minor": continue
        (rel if re.search(prof["cond"], pr["name"], re.I) else irrel).append(pr)
    for pr in irrel: left_out.append(f'{pr["name"]} ({pr["onset"][:4]})')
    # sensitive social history never shown, just counted
    social_n = sum(1 for r in R if r["resourceType"] == "Condition" and SOCIAL.search(code(r)[1]))
    hist_items = []
    for pr in rel[:8]:
        st = "active" if pr["status"] == "active" else f'resolved{(" " + fmt_my(pr["abated"])) if pr["abated"] else ""}'
        hist_items.append({"text": f'{pr["name"]} · since {fmt_my(pr["onset"])} · {st}', "src": [pr["ref"]], "flag": False})
    # smoking matters for chest
    if order["anatomy"] == "Chest" and "Smoking" in p["vitals"]:
        v = p["vitals"]["Smoking"]; hist_items.append({"text": f'Smoking status: {v["value"].lower()} ({fmt(v["date"])})', "src": [v["ref"]]})
    # recent encounters bearing on the question
    recent = [e for e in p["encounters"] if e["date"] >= str(TODAY - datetime.timedelta(days=150)) and e["class"] in ("IMP", "EMER")]
    for e in recent[:1]:
        hist_items.append({"text": f'{"Admission" if e["class"]=="IMP" else "Emergency visit"} {fmt(e["date"])}{(": " + e["reason"]) if e["reason"] else ""}', "src": [e["ref"]]})
    sections.append({"key": "history", "title": "Clinical history and symptoms", "items": hist_items})

    # 2 labs and trends
    lab_items = []
    used_labs = []
    for key in prof["labs"]:
        name = SHORT_LAB.get(key, key)
        if name in used_labs: continue
        s = lab_series(p, name)
        if not s: continue
        pts = [pt for pt in s["points"] if pt[0] >= since] or s["points"][-1:]
        byday = collections.OrderedDict()
        for pt in pts: byday.setdefault(pt[0], pt)
        pts = list(byday.values())
        last = pts[-1]
        used_labs.append(name)
        trend = pts[-4:]
        txt = f'{name} {last[1]} {s["unit"]}'.strip()
        f = flag(name, last[1])
        item = {"lab": name, "unit": s["unit"], "ref": s["ref"], "last": last[1], "date": last[0], "flagCode": f,
                "trend": [[t[0], t[1]] for t in trend], "src": [t[2] for t in trend], "flag": bool(f)}
        lab_items.append(item)
        # same-day disagreement
        for day in reversed(list(byday.keys())):
            if day < str(TODAY - datetime.timedelta(days=200)): break
            same = [pt for pt in s["points"] if pt[0] == day]
            vals = sorted({pt[1] for pt in same})
            if len(vals) > 1 and (max(vals) - min(vals)) / max(vals) > 0.25:
                discrepancies.append({"text": f'Two {name} results on {fmt(day)} disagree ({" and ".join(str(v) for v in vals)} {s["unit"]}). Confirm which value to trust' + (" before giving contrast." if prof["contrast"] and name in ("eGFR", "Creatinine") else "."),
                                      "src": [pt[2] for pt in same]})
                break
    sections.append({"key": "labs", "title": "Laboratory values and trends", "items": lab_items})

    # 3 pathology and oncologic history
    onc = [pr for pr in p["problems"] if re.search(r"neoplasm|cancer|carcinoma|metasta|polyp", pr["name"], re.I)]
    onc_items = [{"text": f'{pr["name"]} · {fmt_my(pr["onset"])}', "src": [pr["ref"]]} for pr in onc if re.search(prof["cond"], pr["name"], re.I) or order["profile"].startswith("onc")]
    stage = [pr for pr in onc if "TNM stage" in pr["name"]]
    path_reports = [r for r in R if r["resourceType"] == "DiagnosticReport" and re.search(r"patholog|cytolog|histolog", code(r)[1], re.I)]
    if order["profile"].startswith("onc"):
        if not stage: missing.append("Cancer stage is not documented in the record")
        if not path_reports: missing.append("No surgical pathology report found; only the biopsy or resection procedure is recorded")
    sections.append({"key": "pathology", "title": "Surgical pathology and oncologic history", "items": onc_items})

    # 4 surgeries and procedures
    proc_items = []
    for g in p["procedures"]:
        if not re.search(prof["proc"], g["name"], re.I) or re.search("retina", g["name"], re.I): continue
        if g["last"] < since and not re.search(r"ectomy|resection", g["name"], re.I): continue
        when = fmt(g["first"]) if g["count"] == 1 else f'{g["count"]} sessions, {fmt(g["first"])} to {fmt(g["last"])}'
        proc_items.append({"text": f'{g["name"]} · {when}', "src": g["refs"][-1:]})
    sections.append({"key": "procedures", "title": "Surgeries and procedures", "items": proc_items[:7]})

    # 5 medications relevant to the exam
    med_items = []
    for m in p["medications"]:
        if m["status"] != "active": continue
        if re.search(prof["meds"], m["name"], re.I):
            txt = f'Alteplase given {fmt(m["date"])}' if re.search("alteplase", m["name"], re.I) else f'{m["name"]} · active since {fmt(m["date"])}'
            med_items.append({"text": txt, "src": [m["ref"]], "flag": bool(re.search("metformin", m["name"], re.I) and prof["contrast"] == "iodinated")})
    sections.append({"key": "medications", "title": "Medications that matter for this exam", "items": med_items})

    # 6 safety
    safety = []
    eg = lab_series(p, "eGFR")
    if prof["contrast"]:
        egi = next((x for x in lab_items if x["lab"] == "eGFR"), None)
        if eg:
            last = [egi["date"], egi["last"], egi["src"][-1]] if egi else eg["points"][-1]
            lvl = "low" if last[1] < 30 else ("borderline" if last[1] < 45 else "")
            safety.append({"text": f'Kidney function for {prof["contrast"]} contrast: eGFR {last[1]} on {fmt(last[0])}' + (f' ({lvl})' if lvl else ""), "src": [last[2]], "flag": bool(lvl)})
        else:
            missing.append("No kidney function result (eGFR) found before contrast")
        if prof["contrast"] == "iodinated" and any(re.search("metformin", m["name"], re.I) and m["status"] == "active" for m in p["medications"]):
            mm = next(m for m in p["medications"] if re.search("metformin", m["name"], re.I) and m["status"] == "active")
            safety.append({"text": "Taking metformin; follow local policy for iodinated contrast with reduced kidney function", "src": [mm["ref"]], "flag": True})
    allergies = [r for r in R if r["resourceType"] == "AllergyIntolerance"]
    safety.append({"text": "No allergies recorded, including contrast" if not allergies else "Allergies recorded; review before contrast",
                   "src": [src(a) for a in allergies[:3]], "flag": bool(allergies)})
    if order["modality"] == "MR":
        implants = [r for r in R if r["resourceType"] == "Device" and re.search(r"pacemaker|defibrillator|stent|implant|neurostimulator|cochlear|pump", code(r)[1], re.I)]
        safety.append({"text": "No implanted devices recorded" if not implants else "Implanted device recorded; check MRI safety", "src": [src(x) for x in implants[:2]], "flag": bool(implants)})
    sections.append({"key": "safety", "title": "Safety for this exam", "items": safety})

    # prior imaging of the same region
    prior = [g for g in p["procedures"] if re.search(r"tomograph|resonance|X-ray of chest", g["name"], re.I) and not re.search(r"retina|dental", g["name"], re.I)]
    if not prior:
        missing.append("No prior cross-sectional imaging of this region in the record, so there is nothing to compare against")
    # specific gaps
    if order["profile"] == "onc_prostate":
        psa = lab_series(p, "PSA")
        if psa and psa["points"][-1][0] < str(TODAY.year - 2):
            missing.append(f'No PSA since {fmt(psa["points"][-1][0])}; a current value matters for recurrence assessment')
    if order["profile"] in ("onc_abdomen", "onc_chest") and re.search("colon", " ".join(pr["name"] for pr in onc), re.I):
        missing.append("No CEA tumor marker in the record")
    hosp = next((g for g in p["procedures"] if g["name"].startswith("Hospice")), None)
    if hosp:
        later = [e for e in p["encounters"] if e["date"] > hosp["last"] and e["class"] == "AMB"]
        if later:
            discrepancies.append({"text": f'Hospice care was recorded in {fmt_my(hosp["last"])}, but routine outpatient visits continue through {fmt(later[0]["date"])}. Confirm current goals of care.',
                                  "src": [hosp["refs"][-1], later[0]["ref"]]})
    if order["profile"] == "neuro":
        if not any(re.search(r"atrial", pr["name"], re.I) for pr in p["problems"]):
            missing.append("No atrial fibrillation or cardiac rhythm monitoring documented")
        if not lab_series(p, "Hemoglobin A1c"):
            missing.append("No hemoglobin A1c in the record")

    # ------------------------------------------------ clinical history macro (1 to 3 sentences)
    def labtxt(name):
        it = next((x for x in lab_items if x["lab"] == name), None)
        if not it: return ""
        tr = " → ".join(str(t[1]) for t in it["trend"][-3:])
        return f'{name} {tr} {it["unit"]}'.strip() if len(it["trend"]) > 1 else f'{name} {it["last"]} {it["unit"]}'
    age = p["age"]
    first = f"{age}-year-old {sex}"
    pr = order["profile"]
    if pr in ("onc_chest", "onc_abdomen", "onc_brain"):
        cancers = [o for o in onc if not re.search("polyp|suspected", o["name"], re.I)]
        prim = max(cancers, key=lambda o: o["onset"]) if cancers else None
        stg = f', {stage[0]["name"].split(",")[-1].strip()}' if stage and prim and "TNM" not in prim["name"] else ""
        tx = [g for g in p["procedures"] if re.search(r"resection|ectomy|Combined|chemo|radiation", g["name"], re.I) and g["last"] >= since]
        txs = "; ".join(f'{g["name"].lower()} {fmt_my(g["last"]) if g["count"]==1 else "through " + fmt_my(g["last"])}' for g in tx[:2])
        organ = lambda n: next((k for k in ("lung", "colon", "prostat", "breast") if k in n.lower()), n)
        other = [o for o in cancers if organ(o["name"]) != organ(prim["name"] if prim else "")]
        pname = prim["name"].replace("TNM stage", "TNM stage").lower().replace("tnm stage", "TNM stage") if prim else "a cancer history"
        s1 = f'{first} with {pname}{stg} diagnosed {fmt_my(prim["onset"]) if prim else ""}' + (f', treated with {txs}' if txs else "") + "."
        q = {"onc_chest": "Evaluate for thoracic metastatic disease", "onc_abdomen": "Evaluate the operative bed and for abdominal or pelvic metastatic disease",
             "onc_brain": "Evaluate for intracranial metastatic disease"}[pr]
        extra = []
        if pr == "onc_chest" and "Smoking" in p["vitals"]: extra.append(p["vitals"]["Smoking"]["value"].lower())
        if other: extra.append("also " + ", ".join(o["name"].lower() for o in other[:1]))
        s2 = (" " + "; ".join(e.capitalize() if i == 0 else e for i, e in enumerate(extra)) + ".") if extra else ""
        macro = f"{s1}{s2} {q}."
    elif pr == "neuro":
        cva = next((o for o in p["problems"] if re.search("accident|stroke", o["name"], re.I)), None)
        rf = [o["name"].lower() for o in rel if re.search(r"hypertension|diabetes|hyperlipid|atrial", o["name"], re.I)]
        sz = any(re.search(r"seizure disorder|epilep", o["name"], re.I) for o in rel)
        tpa = any(re.search("alteplase", m["name"], re.I) for m in p["medications"])
        s1 = f'{first} presenting with weakness. Prior cerebrovascular accident {fmt_my(cva["onset"])}' + (" treated with alteplase and thrombectomy" if tpa else "") + "." if cva else f"{first} presenting with weakness."
        s2 = (f' Risk factors: {", ".join(rf)}.' if rf else "") + (" Known seizure disorder." if sz else "")
        macro = f"{s1}{s2} Evaluate for acute infarct."
    elif pr == "abd_pain":
        # Only kidney disease that is still active: a transplant ends the CKD stages (resolved), and
        # naming one next to a normal eGFR would read as a contradiction.
        ck = next((o for o in p["problems"] if re.search(r"Chronic kidney disease stage", o["name"]) and o["status"] == "active"), None)
        ktx = next((o for o in p["problems"] if re.search(r"renal transplant|kidney transplant", o["name"], re.I) and o["status"] == "active"), None)
        dm = any(re.search(r"Diabetes mellitus type 2", o["name"]) for o in p["problems"])
        pci = next((g for g in p["procedures"] if re.search("coronary intervention", g["name"], re.I)), None)
        parts = []
        if dm: parts.append("type 2 diabetes")
        if ck: parts.append(ck["name"].replace("Chronic kidney disease", "chronic kidney disease"))
        if ktx: parts.append(f'kidney transplant {fmt_my(ktx["onset"])}')
        if pci: parts.append(f'coronary stent placement {fmt_my(pci["last"])}')
        eg = next((x for x in lab_items if x["lab"] == "eGFR"), None)
        macro = f'{first} with abdominal pain.' + (f' History of {", ".join(parts)}.' if parts else "") + (f' Most recent eGFR {eg["last"]} {eg["unit"]}.' if eg else "") + " Evaluate for an acute abdominal or pelvic process."
    elif pr == "onc_prostate":
        pro = next((g for g in p["procedures"] if re.search("Prostatectomy", g["name"])), None)
        psa = labtxt("PSA")
        pcas = [o for o in onc if re.search("prostat", o["name"], re.I)]
        rank = lambda o: next((i for i, w in enumerate(("carcinoma", "malignant", "neoplasm")) if w in o["name"].lower()), 3)
        pca = min(pcas, key=rank) if pcas else None  # the most specific diagnosis
        pname = "prostate carcinoma in situ" if pca and pca["name"] == "Carcinoma in situ of prostate" else (pca["name"].lower() if pca else "prostate cancer")
        if pro:
            after = [pt for pt in (lab_series(p, "PSA") or {"points": []})["points"] if pt[0] > pro["last"]]
            macro = f'{first} with {pname}, status post prostatectomy {fmt_my(pro["last"])}. ' + (f'Preoperative {psa}; no PSA since surgery.' if not after else f'{psa}.') + ' Evaluate the prostatectomy bed for recurrence.'
        else:
            macro = f'{first} with {pname} diagnosed {fmt_my(pca["onset"]) if pca else ""}.' + (f' {psa}.' if psa else " No PSA in the record.") + ' Evaluate for local extent and nodal disease.'
    macro = re.sub(r"\s+", " ", macro).strip()

    # ------------------------------------------------ agent trace for the animation
    counts = p["counts"]
    rel_types = ["Condition", "Observation", "Procedure", "MedicationRequest", "Encounter", "DocumentReference"]
    loincs = sorted({byid[x["src"][-1]]["code"] for x in lab_items if x["src"]})
    screened = sum(counts.get(t, 0) for t in rel_types)
    kept = sum(len(s["items"]) for s in sections)
    def sample(refs, n=4):
        return [{k: v for k, v in byid[r].items() if k in ("type", "id", "date", "display", "value", "unit", "status")} for r in refs[:n]]
    steps = [
        dict(frm="clinician", to="agent", chip=f'Accession opened: {order["acc"]}', payload={"event": "accession_opened", "accession": order["acc"], "exam": order["exam"], "indication_on_order": order["indication"], "priority": order["priority"]}),
        dict(frm="agent", to="model", chip="Identify the study and pick a search profile", payload={"task": "study_identification", "exam": order["exam"], "indication": order["indication"]}),
        dict(frm="model", to="agent", chip=f'Study identified: {prof["name"]}', payload={"modality": order["modality"], "anatomy": order["anatomy"], "profile": order["profile"], "contrast": prof["contrast"] or "none"}),
        dict(frm="agent", to="ehr", chip="Tool call: get_patient_manifest", payload={"name": "get_patient_manifest", "args": {"patient_id": p["fhirId"], "fhir_store": "synthea-demo/fhir/R4"}}),
        dict(frm="ehr", to="agent", chip=f'Manifest received: {p["total"]:,} resources', payload={k: v for k, v in list(counts.items())[:12]}),
        dict(frm="agent", to="model", chip="Select the FHIR resources this exam needs", payload={"profile": order["profile"], "available": {t: counts.get(t, 0) for t in rel_types}}),
        dict(frm="model", to="agent", chip="Resources selected with filter codes", payload={"Condition": {"match": prof["cond"][:80] + "…"}, "Observation": {"loinc": loincs}, "Procedure": {"since": since}, "MedicationRequest": {"status": "active"}, "DocumentReference": {"last": 3}}),
    ]
    for t, refs in [("Condition", [i["src"][0] for i in hist_items if i["src"] and i["src"][0].startswith("Condition")]),
                    ("Observation", [x["src"][-1] for x in lab_items]),
                    ("Procedure", [i["src"][0] for i in proc_items if i["src"]]),
                    ("MedicationRequest", [i["src"][0] for i in med_items])]:
        steps.append(dict(frm="agent", to="ehr", chip=f"Tool call: get_fhir_resource ({t})", payload={"name": "get_fhir_resource", "args": {"patient_id": p["fhirId"][:8] + "…", "resource": t, "filter": "profile:" + order["profile"]}}))
        steps.append(dict(frm="ehr", to="agent", chip=f"{t}: {counts.get(t, 0):,} screened, {len(refs)} kept", payload=sample(refs) or [{"note": "No matching records"}]))
    steps += [
        dict(frm="agent", to="model", chip="Extract concise facts for each resource", payload={"facts_requested": kept, "rules": ["cite a source for every fact", "never infer a missing date", "flag disagreements, do not resolve them"]}),
        dict(frm="model", to="agent", chip=f"{kept} facts extracted", payload=[{"section": s["title"], "facts": len(s["items"])} for s in sections]),
        dict(frm="agent", to="agent", chip="Verify every fact against its source", payload={"facts_checked": kept, "with_source": sum(1 for s in sections for i in s["items"] if i.get("src")), "missing_information": len(missing), "discrepancies": len(discrepancies)}),
        dict(frm="agent", to="model", chip="Write the briefing and the clinical history", payload={"style": "1 to 3 sentences, report-ready", "facts": kept}),
        dict(frm="model", to="agent", chip="Clinical history drafted", payload={"clinical_history": macro}),
        dict(frm="agent", to="clinician", chip="Briefing shown and Clinical History filled", payload={"report_field": "CLINICAL HISTORY", "overwrite_existing": False, "status": "awaiting radiologist review"}),
    ]
    technique = {
        "CT": f'Axial CT images of the {order["anatomy"].lower()} were obtained' + (" after intravenous contrast" if "contrast" in order["exam"] and "without" not in order["exam"] else "") + ". Coronal and sagittal reformats were generated. Dose reduction techniques were used.",
        "MR": f'Multiplanar, multisequence MR images of the {order["anatomy"].lower()} were obtained' + (" before and after intravenous gadolinium" if "with and without" in order["exam"] else " without contrast") + ".",
    }[order["modality"]]
    return {"acc": order["acc"], "patient": p["id"], "exam": order["exam"], "modality": order["modality"], "anatomy": order["anatomy"],
            "indication": order["indication"], "priority": order["priority"], "orderedBy": order["orderedBy"], "time": order["time"],
            "profile": order["profile"], "profileName": prof["name"], "sections": sections, "missing": missing, "discrepancies": discrepancies,
            "leftOut": left_out[:12], "leftOutCount": len(left_out), "sensitiveHidden": social_n, "macro": macro, "technique": technique,
            "steps": steps, "screened": screened, "kept": kept,
            "metrics": {"resourceTypes": len([t for t in rel_types if counts.get(t)]), "screened": screened, "kept": kept}}

# ---------------------------------------------------------------- main
out = {"generatedOn": str(TODAY), "synthea": {"version": "master-branch-latest", "fhir": "R4", "state": "Massachusetts",
       "command": "java -jar synthea-with-dependencies.jar -p 1 -a <age range> -g <sex> -k keep_<condition>.json Massachusetts",
       "populationCommand": "java -jar synthea-with-dependencies.jar -s 2026 -p 150 -a 55-85 Massachusetts", "populationSize": 197},
       "patients": [], "exams": [], "sources": {}}
PATIENTS = [  # given name, how Synthea made the patient, what the patient was chosen for
    ("Georgianna", "keep", "colorectal cancer"),
    ("Broderick", "keep", "lung cancer"),
    ("Johnathon", "population", "prior stroke"),
    ("Ezra", "population", "diabetes, kidney and heart disease"),
    ("Abel", "keep", "prostate cancer"),
    ("Oscar", "keep", "lung cancer"),
    ("Jada", "keep", "lung cancer"),
    ("Delora", "keep", "colon cancer"),
    ("Raul", "population", "prior stroke, diabetes"),
    ("Major", "keep", "prostate cancer, kidney disease"),
    ("Joline", "population", "diabetes, kidney and heart disease"),
    ("Denisha", "keep", "lung and breast cancer"),
    ("Sherrell", "keep", "colon and breast cancer"),
    ("Ross", "population", "prior stroke, kidney disease"),
    ("Rachell", "keep", "breast and colon cancer"),
    ("Zack", "keep", "prostate cancer"),
    ("Gregorio", "population", "diabetes, COPD, heart disease"),
    ("Sofia", "population", "breast cancer"),
    ("Yanira", "population", "seizures, dementia, COPD"),
    ("Ava", "population", "kidney and heart disease"),
]
for i, (prefix, method, seed) in enumerate(PATIENTS):
    p, R, byid, src = build_patient(prefix, i + 1)
    p["method"] = method
    p["seedCondition"] = seed
    for o in ORDERS[prefix]:
        out["exams"].append(run_agent(p, R, byid, src, o))
    p["exams"] = [o["acc"] for o in ORDERS[prefix]]
    out["patients"].append(p)
    for k, v in byid.items(): out["sources"][k] = v

js = "window.HX_DATA = " + json.dumps(out, separators=(",", ":"), ensure_ascii=False) + ";\n"
open(OUT, "w").write(js)
print("bytes", len(js))
for e in out["exams"]:
    print("\n==", e["acc"], e["exam"], "|", e["indication"])
    print("  MACRO:", e["macro"])
    for s in e["sections"]:
        print("  #", s["title"], [i.get("text") or f'{i["lab"]} {i["last"]}{i["flagCode"]}' for i in s["items"]])
    print("  missing:", e["missing"]); print("  discrepancies:", [x["text"] for x in e["discrepancies"]]); print("  leftout:", e["leftOutCount"], e["leftOut"][:5], "sensitive:", e["sensitiveHidden"])
