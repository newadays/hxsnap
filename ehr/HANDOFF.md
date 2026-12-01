# Handoff: the simulated EHR, for another AI agent

Give this file to an agent (Claude, Codex, another tool) that will read from or build on the
fake EHR. It says what the EHR is, how to reach it, what is in it, and the rules. Details of
building and running it are in [README.md](README.md).

**Everything in it is synthetic.** Patients come from Synthea or are hand-built test patients.
Never load, paste or log real patient data (PHI), and never copy anything from a real chart in.

## What it is

| Piece | What | Where (on the host) |
|---|---|---|
| EHR | **HAPI FHIR R4** server (`hapiproject/hapi:v8.12.0-2`) on **Postgres 17.6**, in Docker | `http://<host>:8080/fhir`, LAN only, **no authentication** |
| Cohort | **Synthea v4.0.0**, Massachusetts, reference date 2026-11-27, last 10 years of history | about 1,000 generated patients |
| Hard test patients | 42 hand-built patients with answer keys (`scenarios.py`); messy notes, scanned outside records, pathology text, three image-only scans | accessions `ACC-833101` to `ACC-833142` |
| Scanned documents | `docindex`: OCR (Tesseract, Claude vision fallback), chunks and embeddings in **PostgreSQL + pgvector**, hybrid search | `127.0.0.1:8793`, localhost only |
| Worklist | One day of imaging orders (`ServiceRequest`) on **2026-11-27** | `scripts/orders.py`; demo orders `ACC-8332nn` |
| HxSnap | The app: page and API (`wrangler dev`), reads HAPI through `FHIR_BASE_URL` | `:8787`, behind the reverse proxy's login |
| FHIRcast hub | The reading room's context hub (`fhircast/hub.mjs`) | `127.0.0.1:8792`, reached as `/api/hub` on HxSnap |
| Dictation system | Simulated PowerScribe (`/powerscribe.html`) and Dragon Copilot ends | on HxSnap's origin |
| Interface engine | Sends each verified history as HL7 ORM^O01 over MLLP (`interface/engine.mjs`) | localhost |

It runs on a Proxmox LXC container. Ask the person who gave you this file for the host's
address and the proxy login; they are deliberately not in the repository.

Size on 2026-12-01: 1,215 patients, 634,281 Observations, 141,912 DiagnosticReports, 69,601
DocumentReferences, 41,621 Conditions, 101 ServiceRequests.

## Reading it (FHIR R4 REST)

```bash
B=http://<host>:8080/fhir
curl "$B/metadata"                                              # capability statement
curl "$B/ServiceRequest?identifier=urn:hxsnap:accession|ACC-833101"   # an order by accession
curl "$B/Patient/<id>"
curl "$B/Condition?patient=<id>&_count=200"                     # follow Bundle.link[next] for more
curl "$B/Observation?patient=<id>&code=http://loinc.org|2160-0&_sort=-date"   # creatinine
curl "$B/DocumentReference?patient=<id>&_sort=-date"            # notes
curl "$B/DiagnosticReport?patient=<id>&_sort=-date"             # labs, pathology, imaging reports
curl "$B/Patient?_summary=count"                                # counts
```

How the records are shaped:
- **Orders** are `ServiceRequest`s with an accession identifier (type `v2-0203|ACSN`, system
  `urn:hxsnap:accession`, value `ACC-…`), `code` from `urn:hxsnap:orderable` (for example
  `MRPROST`, mapped to an exam profile in `worker/src/data/exams.json`), a free-text indication
  in `reasonCode[].text` (messy on purpose: "r/o mets", "eval for recurrence") and `authoredOn`.
- **Notes** are `DocumentReference`s (LOINC type such as `34117-2` H&P, category
  `clinical-note`) with the text base64-encoded in `content[0].attachment.data`, plain text.
  Synthea's own notes are templated; the scenario patients' notes are realistic and messy
  (abbreviations, copied-forward text, typos, scanned outside records), in `ehr/notes/<key>/`.
- **Report text** (pathology, outside imaging) is in `DiagnosticReport.presentedForm`, as from
  an HL7 ORU feed.
- Everything else is standard Synthea FHIR: `Condition`, `Observation`, `MedicationRequest`,
  `Procedure`, `AllergyIntolerance`, `Device`, `Encounter`, `Immunization`, `ImagingStudy`.

## Reading it through HxSnap's API

On HxSnap's origin (`:8787`, or the proxy's URL):

- `GET /api/worklist`: orders with a patient summary and status.
- `GET /api/patients/:id`: one patient's record as the page shows it.
- `GET /api/studies/:acc`: the latest briefing, clinical history, versions and delivery.
- `POST /api/studies/:acc/run`: runs the agent and streams server-sent events.
  **This spends the Claude API key.** Add `?fresh=1` to skip the cached run.
- `GET /api/budget`: today's model spend and the daily cap.
- `GET /api/hub/status`: FHIRcast subscribers.
- `GET /api/interface/inbox`: what the simulated PowerScribe and Dragon ends received.

The full route list is in the header of `worker/src/index.ts`.

## Scanned documents

Three test patients have history only in an image-only PDF (a DocumentReference with
`application/pdf` and no text), as Epic's Media tab holds scans. The `docindex` service OCRs,
chunks, embeds and indexes them (docs/integration/scanned-documents.md):

```bash
cd ehr && docker compose run --rm docindex python make_scans.py   # render ehr/scans/ as PDFs
python3 ehr/scenarios.py load                                      # attach them to the patients
curl -X POST localhost:8793/ingest -d '{}'                          # index now (also every minute)
curl -X POST localhost:8793/search -d '{"patient":"<id>","query":"metal implant in the head"}'
```

## FHIRcast

The hub follows FHIRcast STU2:
- Subscribe with a form POST to `/api/hub` using `hub.channel.type=websocket`, then open the returned endpoint as a WebSocket.
- Publish with a JSON POST.
- Events: `DiagnosticReport-open/close` and `ImagingStudy-open/close`. The accession is the `ImagingStudy` identifier with type `ACSN`.

`node ehr/fhircast/check.mjs http://<host>:8787` checks the hub end to end on a private topic.

## Test patients and scoring

```bash
python3 ehr/scenarios.py load                       # (re)load the 42 test patients and their orders
python3 ehr/scenarios.py eval --api http://127.0.0.1:8787 --only empty-chart --out /tmp/x.md
python3 ehr/scenarios.py demo-order prostate-preop-psa   # a new order, as if just placed
```

Each scenario in `scenarios.py` has a brief (what is hidden where) and an answer key (`must`,
`must_not`, `safety`, `missing`, `conflict` patterns). Read a scenario's key before you change
anything it tests. Eval calls Claude, a few cents per patient.

## Rules

- **Read freely; write only through the scripts.** HAPI has no authentication, so nothing
  stops a bad write. Patients, orders and notes are added by `scripts/load.py`,
  `scripts/orders.py` and `scenarios.py`, and reproducible from them. Do not hand-edit
  resources, and never `$expunge` or delete.
- **Never put HAPI on the internet.** Its only protection is the firewall.
- **Do not disturb the running demo** on `:8787`. To test changes, run a second API on another
  port with its own state, as below.
- **Mind the model budget.** Runs, rewrites, questions and demo orders spend a daily cap
  (`HXSNAP_DAILY_BUDGET`, `GET /api/budget`).
- **No secrets, no network addresses in the repository.** This repository is public. The
  Claude key lives in `worker/.dev.vars`, which is gitignored. Keep the host's IP and domain
  out of tracked files.
- **Never push to `main`.** Pushing to `main` deploys the prototype. Work on a branch and
  open a pull request; people merge. Read `CLAUDE.md` before changing code.

Running a second API for testing, from `worker/` (`.wrangler-ehr.json` is written by
`scripts/app.sh`):

```bash
npx wrangler d1 migrations apply hxsnap --local -c .wrangler-ehr.json --persist-to /tmp/api-state
npx wrangler dev -c .wrangler-ehr.json --ip 127.0.0.1 --port 8789 --persist-to /tmp/api-state
```

Editing files under `worker/` or `public/` hot-reloads that server. Do not edit them while an
eval is running against it.
