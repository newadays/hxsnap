# Simulated EHR: plan and status

Status: plan agreed 2026-11-30; nothing built yet. Synthetic data only, always.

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
HxSnap API (Cloudflare Worker) reads the chart over FHIR, via Cloudflare Tunnel
   |  history (approved, or labelled AI-drafted)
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
- Network: **Cloudflare Tunnel** from the VM, no open ports; Cloudflare Access or an API key in
  front of FHIR. Own VLAN or bridge if possible.
- Everything reproducible from the repo: Synthea settings, order generator and load scripts, so
  the EHR can be rebuilt with one command.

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
- How many patients can HAPI on this VM load and search fast enough?
