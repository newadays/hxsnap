# Automatic delivery: order in, history in the report

Status: built and running on the simulated EHR (2026-11-30), with simulated PowerScribe and
Dragon Copilot ends. Nothing here has been tested against a real PowerScribe One or Dragon
Copilot tenant. Synthetic data only.

## The method

No one opens HxSnap for the history to arrive. An interface engine does four things:

```
RIS/EHR order ──► interface engine ──► HxSnap run (retrieve, extract, verify, write, verify)
                       │
                       ├─► PowerScribe One: HL7 ORM^O01 over MLLP, OBX CE "H" ──► {History} merge field
                       └─► Dragon Copilot: POST draft-report-ai-results ──► AI draft, clinical_history section
```

1. **Order trigger.** It sees the new imaging order. In a hospital this is the RIS's ORM feed
   or a FHIR `ServiceRequest` subscription. On the simulated EHR it polls HxSnap's worklist,
   which reads HAPI, every 15 s.
2. **Pre-compute.** It runs HxSnap at once, so the history exists before the radiologist opens
   the study. That takes 10 to 20 s per study, while the patient is still waiting for the scan.
3. **Gate.** Only text that passed HxSnap's checks leaves: every date and number traced to a
   cited record, lab timing kept, qualifiers kept. A run that verification stopped sends nothing,
   and the template falls back to `{Reason For Study}`. There is no approval step in HxSnap.
4. **Deliver**, and deliver again whenever the text changes, that is when a radiologist steers
   a new version:
   - **PowerScribe One**: the same ORM^O01 the page builds (`public/export.js` `toOrm`). The
     history goes in OBX value type CE, code `H` (400 characters per OBX, split if longer), and
     fills the AutoText's `{History}` merge field when the report opens. The indication goes in
     OBR-31, which fills `{Reason For Study}`. It waits for the ACK (`MSA|AA`).
   - **Dragon Copilot (radiologists)**: a `partnerInitiated` pre-draft (`toDragonDraft`) with
     one `clinical_history` section marked `aiGenerated`, matched to the order by accession.
     A newer submission replaces the stored draft. See dragon-copilot.md.

The engine reports each delivery to HxSnap (`POST /api/studies/:acc/delivery`, localhost only),
which shows it on the study ("Sent 07:42 to PowerScribe {History} and Dragon Copilot") and logs
it with the text sent and both results.

**No approval in HxSnap (decided 2026-11-30).** The merge field is filled when the radiologist
opens the report, which is before they would visit HxSnap, so an approval there would bring back
the click the merge field removes. The radiologist reviews the text in their report, where it
sits highlighted as merged, edits it like any other line and signs the report. That signature
is the approval.

## Steering

HxSnap's page shows the history as sent, with its sources, and lets the radiologist steer it:

- **Focus** (chips such as "Surgical history", or free text, typed or dictated): reruns the
  agent with the focus added to the retrieval and history prompts (`POST /steer`). The result is
  verified like any run, becomes a new version, and the engine sends it.
- **Ask the chart** (`POST /ask`): an answer from the run's verified facts, checked the same way
  (dates and numbers cited, timing and qualifiers kept), with its sources. "Add this to the
  history" steers a new version with the question as the focus.
- **Preferences** (`/api/preferences`): standing guidance for every new run of an exam type,
  or all exams, for example "always give smoking status for chest CT".
- **Feedback** ("something is wrong / missing"): stored with the history it was about;
  `python3 ehr/scenarios.py feedback` turns it into scenario stubs for the test set.

Steering can change which facts are chosen and what comes first. It cannot relax the checks.
Steering and questions call the model, so the public prototype's API refuses them; they run
locally and on the simulated EHR, which sits behind the reverse proxy's login.

**A report that is already open.** PowerScribe fills merge fields when the template loads, so a
version steered after that does not change the open report (the simulated dictation system
shows a notice with the new text). The HxSnap card says so and offers **Copy**. Whether Dragon
Copilot refreshes a draft already on screen is a question for Microsoft.

## On the simulated EHR

`ehr/interface/engine.mjs` (Node, no packages), run as the `hxsnap-interface` systemd service
by `ehr/scripts/app.sh`. With `SIMULATE=1` (default) it also plays the far ends on localhost:
an HL7 listener on 2575 that parses the ORM and answers ACK, and a Dragon Copilot endpoint on
8790 that checks the draft's required fields. HxSnap's `GET /api/interface/inbox` shows what they
received, and `powerscribe.html` (the simulated dictation system, on the same URL as HxSnap)
polls it. Open it, pick an order, and the template opens with `{History}` filled. The
Dragon Copilot draft for the same order is shown under the report.

Settings, in `ehr/.env` or the environment: `POLL_SECONDS` (default 5), `PS_MLLP` (host:port),
`DRAGON_URL` (`off` to disable), `DRAGON_TENANT`, `DRAGON_ENVIRONMENT`, `DRAGON_TOKEN`,
`SIMULATE`, `INTERFACE_PORT`. Sent state is in `ehr/.cache/interface/sent.json`; the simulated
ends keep what they received in `ehr/.cache/interface/*-inbox.log` and reload it on start. To
send every history again, stop the service and run `node ehr/interface/engine.mjs --resend --once`.

## In a hospital

- **PowerScribe.** Point `PS_MLLP` at the site's interface engine (Rhapsody, Cloverleaf,
  Mirth), not at PowerScribe directly. The engine merges HxSnap's OBX into the RIS's order
  feed, or forwards it as an order update. To confirm with Microsoft or the site
  (questions-for-microsoft.md): whether a second ORM for an accession replaces or appends
  `{History}`, which ORC-1 code the site uses for updates, and whether the History field is
  filled when the report opens or when the order arrives. If the report is already open, a late
  history may not show.
- **The template.** A site admin changes the CLINICAL HISTORY line of the relevant AutoTexts
  to `{History}` (powerscribe-merge-fields.md). A custom field (ID 10000) named for HxSnap
  keeps it separate from the RIS's own history.
- **Dragon Copilot.** Needs the manifest registered, an Entra app with `AiFindingsWriters`, the
  customer's tenant and environment IDs, and Microsoft's `baseUrl`. Then set `DRAGON_URL`,
  `DRAGON_TENANT`, `DRAGON_ENVIRONMENT` and a token (the engine takes a static bearer token
  today; production needs client-credential refresh). The `studyUid` sent now is a demo UID
  derived from the accession. A real one must come from the order or the PACS.
- **Order trigger.** Replace the worklist poll with the RIS ORM feed, or a FHIR subscription
  on `ServiceRequest`, and run HxSnap when the order is scheduled.
