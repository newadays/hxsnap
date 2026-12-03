# How HxSnap works, and why

HxSnap writes the Clinical History at the top of a radiology report: terse, usually 15 to 30
words, with the abbreviations radiologists use (PE, CKD, s/p), saying
what in the patient's chart bears on this exam, then the question the exam must answer. It
is in the report before the radiologist opens the study. This page explains the design; the
code is in `worker/src/` and each file starts with what it does.

## The problem

Orders arrive as "abd pain" or "Malignancy". The history that changes how a study is read
(a prostatectomy three years ago, a PSA that rose before it, a kidney transplant, a resolved
PE) is in the chart, spread across hundreds of records. Radiologists either hunt for it or
read without it. A language model can find it, but a report is a medical record: a wrong
date or an invented diagnosis in it is worse than no history at all.

## The principle: the model decides relevance, code checks every fact

```
 order ─► 1 Retrieve ─► 2 Extract ─► 3 Verify ─► 4 Write ─► 5 Send
          model asks     model picks   code only    model writes   interface engine:
          for records    facts, cites  drops what   from verified  HL7 to PowerScribe
          (FHIR tools)   each record   its sources  facts; code    {History}, Dragon
                                       don't hold   checks again   Copilot pre-draft
```

1. **Retrieve** (`agent.ts`, `ehr.ts`). Code looks up the order and its exam profile
   (`data/profiles.json`: what a chest CT for PE needs is not what a prostate MRI needs) and
   fetches the lab panel and coded safety records itself. The model states the clinical
   question, reads the coded lists whole (`get_fhir_resource`) and searches the free text of
   notes and reports (`read_notes`). Calls are capped and every argument is validated. Social
   history is part of the record, like any other history.
2. **Extract**. The model answers in a JSON schema: short facts, each citing the records it
   came from and quoting the note for any fact from free text; conflicts between records,
   citing every side; and gaps, what the exam needs that the record does not show. Lab values
   and trends never come from the model; code computes them.
3. **Verify** (`verify.ts`, `rules.ts`), code only. A fact or conflict is dropped if it cites a
   record the model was not shown, quotes words its note does not say, or names a date, number
   or condition its sources do not hold; rejected facts go back once for repair. Code adds what
   is calculation or a hard safety check: outdated results, results that predate a treatment
   (a PSA before a prostatectomy), conflicting same-day labs, kidney function before contrast,
   metformin, the coded allergy and device lists.
4. **Write and review** (`prompts/`). The history writer sees every verified fact; its prompt
   says what belongs in a report (below). Code checks the draft's dates and numbers against the
   facts it cites; then a second model pass reviews what it says against the facts and their
   quotes: an outdated result called current, a suspected diagnosis stated as fact, a stopped
   drug written as current, family history or a negation read as the patient's, a side or a
   date changed, one side of a conflict chosen. A misstatement counts only when the review quotes
   the wrong words and code finds them in the draft, and quotes the fact they contradict and code
   finds that in the fact or its note (or says no fact gives them); it is rewritten, and a history
   that still has one on the last attempt is not sent when a second, independent review finds the
   same words wrong (a review that cannot be read never clears a draft). A key fact left out (a
   side, a device before MRI) gets a rewrite request but never blocks.
5. **Send** (`ehr/interface/engine.mjs`). The history goes out as an HL7 ORM^O01 into
   PowerScribe One's `{History}` merge field and as a Dragon Copilot pre-draft. HxSnap never
   changes an open report; the radiologist reviews the history there and signs.

The model never calculates (ages, trends, thresholds are code) and never writes a fact it
cannot cite. When records disagree, it reports the conflict with both sides cited; it never
chooses.

### Judgement in prompts, provenance in code

**Hard-coded clinical checks will fail on real charts; a model with good instructions reads
them as a clinician would.** Real records are messy: synonyms and brand names ("Omnipaque" for
iohexol, "HeartMate 3" for a ventricular assist device), abbreviations ("d/c'd 2/20", "s/p
L neph"), copied-forward text, amended reports, scanned outside records. Every rule written as
a pattern over names or wording has failed this way on the simulated EHR, even the careful
ones:
- build.py's implant words missed a ventricular assist device before MRI;
- its allergy line cited the first three allergies, so a contrast allergy fifth on the list
  was never shown;
- its finding filter hid "Normal pregnancy" before a CT;
- its "transplant" pattern treated a corneal graft as a kidney transplant;
- an "event date only from operative notes" rule dropped every correct fact about an
  anaphylaxis during an ED visit;
- the gap rules said "no pathology report" when the report was free text.

So clinical judgement lives in the prompts (`worker/src/prompts/index.ts`): which history
matters for this exam, what is missing, which records disagree, what belongs in the history
line. A second model pass reviews what the history says against the facts and their quotes;
it is a reader, not a set of patterns over the wording.

Code keeps only what does not need reading:
- provenance: every fact traces to a record the model was shown and to words a note says, and
  every date and number is in a source;
- arithmetic: trends, ages, how old a result is;
- safety lists that fail safe: every coded allergy is named; before MRI, every coded device
  not known to be outside equipment is flagged. A wrong flag costs a glance; a missed one can
  hurt the patient.

When a coded rule seems needed, the default answer is a prompt line plus the review pass.

## What goes in the history, and what stays beside it

`HISTORY_SYSTEM` holds the rules, as prompt text, after reviewing every history on the
simulated EHR:

| In the history | Beside it, in the briefing |
|---|---|
| Diagnoses, operations, treatments that bear on the question, with month and year | Kidney function and contrast safety (protocoling) |
| Results that change the read (PSA, tumour markers), with their timing | Gaps in the record ("no prior imaging") |
| Abnormal, current routine labs | Normal or outdated routine labs |
| Social history that bears on the exam: smoking for a chest CT, injection drug use for an infection, alcohol for the liver, an occupational exposure for the pleura | Social history that does not; conflicts unless they change the read; the full source list |

The radiologist can steer any history ("include the eGFR") or set a standing preference per
exam type; steering changes emphasis, never the checks. Questions ("when was the last PSA?")
are answered from the same verified facts.

## Where it sits in the reading room

- **Report:** the history arrives with no click (HL7 merge field; Dragon Copilot pre-draft).
- **Beside the PACS:** HxSnap's page follows the study open in the dictation system over
  FHIRcast 3.0 and opens from a PACS button by accession (`/launch?accession=`). See
  [integration/pacs-integration.md](integration/pacs-integration.md).
- **Audit:** every run, fact, rejection, version and delivery is logged per study.

## Accounts, keys and workspaces

- **Accounts:** anyone can create one: a user name and password, confirmed by a link sent to
  their email (Resend). Passwords are kept as PBKDF2 hashes and links as SHA-256 hashes, each
  used once. Verified emails on `ADMIN_EMAILS` are administrators. Single sign-on (OpenID
  Connect) stays for a hospital's own directory (`worker/src/auth.ts`).
- **Model connections:** a user's own Anthropic or OpenAI API key pays for their runs,
  rewrites and questions, on the model they pick (one connection per provider; they choose
  which one runs). Each key is checked with its provider, kept encrypted (AES-256-GCM under a
  Worker secret), never shown again and never logged; spend is priced from each provider's list
  prices and metered against the user's own optional cap. OpenAI runs go through the same
  translation as local models (`worker/src/openai.ts`, `local.ts`) and the same fact checks;
  the prompts were tuned on Claude Sonnet 5.5. The platform's key is only for the machine
  itself (`worker/src/keys.ts`).
- **Own workspaces:** what a user changes (runs, steers, rewrites, restored versions) is theirs.
  Each user starts from the shared histories, and a study is copied into their workspace the
  first time they change it. The simulated EHR keeps one shared workspace
  (`SHARED_WORKSPACE=1`), as a hospital would (`worker/src/store.ts`).
- **Getting started:** a first sign-in opens a short tour: the 90-second video, adding a key,
  and trying a study (`public/onboarding.js`).

## How it is tested

- `worker/test/`: unit and API tests with a fake model (no key, no cost), run in CI.
- `ehr/scenarios.py`: hand-built patients that each test one trap (results before surgery,
  outdated kidney function, a suspected diagnosis, two primaries), with answer keys.
- `worker/scripts/battery.mjs` (`ehr/scripts/battery.sh`): the long-running battery. Every
  order, many rounds, scored by code against the history prompt's defaults and by a judge model reading as
  a radiologist would, with stability across runs and steering checks. Reports in `eval/`.

## Limits

Synthetic data only. Synthea's notes are templated restatements of its coded records; twelve
hand-built patients carry model-written messy notes, outside records and report text with
history found nowhere else (`ehr/notes/`), but real charts are longer and messier still. Delivery is
tested against simulated PowerScribe and Dragon Copilot endpoints, not real ones. The judge
is a model, calibrated against our own review, not yet against a panel of radiologists. Not a
medical device; not for clinical use.
