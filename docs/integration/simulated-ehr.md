# Simulated EHR: plan and status

Status (2026-11-30): running on the Proxmox machine. HAPI FHIR + Postgres with 1,000 Synthea
patients (1,175 with the deceased) and 60 imaging orders for the demo day; HxSnap's page and API
run on top of it and read it over FHIR. Rebuild all of it with `ehr/rebuild.sh` (ehr/README.md).
Also on it: 16 hand-built hard patients with answer keys (`ehr/scenarios.py`, all passing:
eval/scenarios-2026-11-30.md) and an interface engine that runs HxSnap on each new order and
sends the verified history to a simulated PowerScribe `{History}` merge field and Dragon
Copilot (automatic-delivery.md). Next: exam profiles for PE and pneumonia (they borrow
onc_chest today), and more scenarios. Synthetic data only, always.

## Goal
Many more synthetic patients with much more varied clinical data, behind a production-style
simulated EHR that HxSnap talks to the way it would talk to Epic or Oracle Health (Cerner):
FHIR R4 for records, an order trigger, and HL7 out to the dictation system.

## Target architecture
```
Synthea (1,000+ patients, many conditions)
   + enrichment: notes, prior radiology reports, pathology, messy order indications
   v
HAPI FHIR + Postgres  <-- EHR front end later (WintEHR: chart, SMART launch, CDS Hooks)
   |  order signed (CDS Hooks order-sign, or an HL7 ORM)
   v
HxSnap API (the Worker, run next to HAPI) reads the chart over FHIR on localhost
   |  verified history, labelled AI-drafted (no approval step; interface engine, ehr/interface)
   v
HL7 ORM^O01, OBX H^  -->  simulated dictation system (public/powerscribe.html), {History}
```

## Workflow decisions (from the radiologist's point of view)
- The radiologist should need almost no HxSnap UI. The history should already be in the
  report template's `{History}` merge field when the study opens. Signing the report is the
  approval. The HxSnap UI becomes a source viewer (opened by accession), settings, and audit.
- For the HL7 route the history must reach the order *before* the template loads, so HxSnap
  runs at order or schedule time, not when the study opens.
- Reader preferences are **structured settings, not an editable system prompt**: focus presets
  (Oncology, Surgical, Trauma, Transplant, Neuro, MSK), length, lookback, labs on or off, style,
  and an optional free-text note that is still checked by the code-only verification.
  Layers: site default, then subspecialty, then personal. Settings must be part of the run
  cache key. Pre-computed histories use the site or subspecialty default; a personal preset
  re-runs when that reader opens the study.

## Phases
1. **Variety of patients and data.** Synthea at 1,000+ patients, wider ages, more conditions
   (PE/DVT, trauma and fractures, kidney stones, appendicitis, pancreatitis, heart failure, COPD,
   cirrhosis, lymphoma; custom Synthea modules where none exist). An **order generator** writes
   imaging `ServiceRequest`s with a realistic exam mix, ICD-10 reason codes and messy free-text
   indications ("r/o mets", "SOB", "f/u nodule"). Exam profiles grow from 6 to about 20, with a
   procedure-code to profile table.
2. **Enrichment.** Claude writes clinical notes, prior radiology reports and pathology reports
   from each patient's structured timeline, stored as `DocumentReference` / `DiagnosticReport`.
   Batch API to keep cost down. Every generated document is checked against the structured record.
3. **The EHR.** HAPI FHIR + Postgres in Docker, loaded with the cohort and orders. HxSnap gets a
   FHIR-server source next to the R2 reader in `worker/src/ehr.ts` (record shaping unchanged;
   Epic and Cerner don't support regex search, so filters stay in code). Then WintEHR on top
   (Apache-2.0; HAPI, Postgres, Redis, dcm4chee; about 8 GB RAM; it regenerates its own
   patients on deploy, so load ours). WintEHR has no HL7 v2: keep the HL7 output in HxSnap.
4. **Proof it would work at a hospital.** Run the FHIR queries against Epic's and Oracle Health's
   public sandboxes for search quirks. Hallucination checks run on every order (no answer key
   needed); a clinician reviews a sample of about 50.

## Where it runs: Proxmox VM
- VM (not LXC), Debian 12 or Ubuntu 24.04. **4 vCPU, 16 GB RAM, 100 GB SSD** for WintEHR + HAPI
  + about 1,000 patients. Minimum for HAPI alone with about 300 patients: 2 vCPU, 8 GB, 50 GB.
- CPU type `host`; memory ballooning off (Java and Postgres); disk on SSD/NVMe; if the host
  uses ZFS, leave room for the ARC.
- Postgres is most of the disk: estimate 15-40 GB for 1,000 patients like ours (about 8 MB of
  FHIR each, plus indexes). Load 100 first and measure.
- Snapshot the VM after each successful data load.
- **What we actually have (2026-11-30):** an unprivileged LXC container (CT 104), not a VM:
  4 vCPU (i5-10400), 16 GB, 98 GB on NVMe, Ubuntu 26.04. Docker works in it without changing
  the container's features. Keep an eye on it; move to a VM if Docker or memory limits misbehave.
- Network (decided 2026-11-30): **HAPI is LAN-only.** Only the HxSnap page and API are
  published, through the LAN reverse proxy and its login; HxSnap reads HAPI on localhost, so
  HAPI needs no auth of its own and the deployed Worker never needs to reach it. Firewall rules
  (`ehr/scripts/firewall.sh`): HAPI from the LAN only, HxSnap from the proxy only. Postgres is
  never published. This replaces Cloudflare Tunnel for the demo.
- Everything reproducible from the repo: Synthea settings, order generator and load scripts, so
  the EHR can be rebuilt with one command.

## Measured: first load (2026-11-30)
Synthea v4.0.0, `-p 100 -s 2026 -r 20261127`, Massachusetts, last 10 years of history: 125
patients (100 alive + 25 deceased), 598 MB of bundles, 214,837 resources (45% Observation;
Claim and ExplanationOfBenefit 16%). Synthea took 50 s; loading into HAPI 8.12 took 3 min 55 s
with 4 workers (about 900 resources/s, HAPI CPU-bound). Resources keep their Synthea ids.
- Postgres database: **2.06 GB, about 16 MB per patient.** Search indexes are most of it
  (token 573 MB, links 412 MB, strings 314 MB); resource bodies 320 MB.
- Postgres data directory 5.4 GB including WAL (bounded by `max_wal_size=4GB`). Docker images
  1.7 GB. Root filesystem 9.7 GB used of 98 GB.
- Search from the LAN: Condition, lab Observation or DiagnosticReport for one patient
  0.09-0.13 s; `Patient/$everything` 0.5 s.
- Projection for 1,000 alive patients (about 1,250 with the deceased): about 20 GB database,
  25 GB with WAL, 30-40 minutes to load. Fits the 98 GB disk. Excluding Claim and
  ExplanationOfBenefit (billing, not chart data) would cut stored bodies by about half.

## Measured: 1,000 patients (2026-11-30)
Same settings, `-p 1000 -s 2026`, without Claim and ExplanationOfBenefit: 1,175 patients, 2.3 GB
of bundles, 1.25 million resources. Synthea took about 5 minutes; loading took 20 minutes
(about 1,000 resources/s).
- Postgres database: **12 GB, about 10 MB per patient** (search indexes 7+ GB); data directory
  17 GB with WAL. Root filesystem 24 GB used of 98 GB: room for about 3,000 more patients.
- Through HxSnap: page data 0.7 s; worklist 3.3 s the first time (patient counts for 60
  patients), then cached; a full patient chart 0.7 s.
- Conditions in the cohort, living adults (770): plenty of ischemic heart disease, kidney
  disease, fractures, concussion, colon polyps; few cancers (breast 12, prostate 20, colon 9),
  PE 6, DVT 5, stroke 5, appendicitis 10; **none** of lung cancer, kidney stones, cirrhosis,
  pancreatitis or lymphoma. Those need keep modules or custom Synthea modules.

## Orders (ehr/scripts/orders.py)
One worklist day (2026-11-27, the demo's study date), 60 orders by default: three quarters
from the patient's own conditions, one quarter non-specific (abdominal pain, headache, short of
breath). Each is a `ServiceRequest` with an accession (`ACC-9<day><nn>`), a local orderable code
(`worker/src/data/exams.json`, 11 CT and MR exams mapped to the 6 existing profiles), an ICD-10
reason code, a messy free-text indication, priority and ordering department, and a
`reasonReference` to the condition behind it. Growing to about 20 profiles (MSK, spine, cardiac,
liver, ultrasound, X-ray) needs new profiles in `build.py` first.

## Demo-day fallbacks
- Home power or internet can drop while the demo is at RSNA: Replay mode covers the HxSnap
  screens; keep a small HAPI copy (about 300 patients) on a laptop.
- Test the whole path from outside the home network (phone hotspot) before relying on it.

## Hackathon timeline (project page due Dec 2, 12:00 PM CT)
- Done: HL7 out to the simulated dictation system (PR #2).
- Next: HAPI on the VM with a bigger cohort and the order generator; HxSnap reading from it.
- Then: reader preference presets; the integration slide; a recorded backup video.
- After the hackathon: enrichment, WintEHR, Epic and Cerner sandbox checks, eval at scale.

## Open questions
- Does a repeated ORM replace or append PowerScribe's History? (questions-for-microsoft.md)
- CDS Hooks `order-sign` or an HL7 ORM feed as the trigger in the demo?
- How many patients can HAPI on this VM load and search fast enough? (1,175: fine, see above.)
