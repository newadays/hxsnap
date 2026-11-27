import json,glob,os,re,sys,collections
want={"colorectal":r"colon|colorectal|rectal","prostate":r"prostat","stroke":r"stroke|cerebrovascular|infarction of brain|cerebral infarct","gall":r"cholelith|cholecyst|gallstone","lung":r"lung|bronch.*carcinoma|non-small","breast":r"breast"}
rows=[]
for f in glob.glob(sys.argv[1]+"/*.json"):
    if "hospital" in f or "practitioner" in f: continue
    b=json.load(open(f)); c=collections.Counter(); conds=set(); alive=True; age=None
    for e in b["entry"]:
        r=e["resource"]; t=r["resourceType"]; c[t]+=1
        if t=="Condition": conds.add(r["code"]["coding"][0]["display"])
        if t=="Patient": alive="deceasedDateTime" not in r; bd=r["birthDate"]
    hits=[k for k,p in want.items() if any(re.search(p,x,re.I) for x in conds)]
    if hits: rows.append((os.path.basename(f)[:40],bd,alive,hits,len(conds),c["Observation"],c["DocumentReference"],c["Procedure"],c["ImagingStudy"],c["DiagnosticReport"]))
for r in sorted(rows,key=lambda r:r[3]): print(r)
