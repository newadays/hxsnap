# How HxSnap works, and why

HxSnap writes the Clinical History at the top of a radiology report: about 30 words saying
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
   fetches the lab panel and safety records itself. The model states the clinical question and
   asks for records through one tool, `get_fhir_resource`, with filters. Calls are capped and
   every argument is validated. Social history is never returned.
2. **Extract**. The model answers in a JSON schema: short facts, each citing the records it
   came from. Lab values and trends never come from the model; code computes them.
3. **Verify** (`verify.ts`, `rules.ts`), code only. A fact is dropped if it cites a record the
   model was not shown, or names a date, number or condition its records do not hold. Code adds
   what a model should not judge: outdated results, results that predate a treatment (a PSA
   before a prostatectomy, including one drawn the same day), conflicting same-day labs,
   contrast safety, gaps in the record.
4. **Write** (`historyspec.ts`, `prompts/`). The history writer sees only the verified facts
   that belong in a report (below). Its draft is checked again: every date and number must be
   in a fact it cites; timing, qualifiers ("suspected") and status (a completed medication is
   not "on") must survive; results that predate a treatment come with it. A draft that fails
   is rewritten; one that still fails is not sent.
5. **Send** (`ehr/interface/engine.mjs`). The history goes out as an HL7 ORM^O01 into
   PowerScribe One's `{History}` merge field and as a Dragon Copilot pre-draft. HxSnap never
   changes an open report; the radiologist reviews the history there and signs.

The model never calculates (ages, trends, thresholds are code) and never writes a fact it
cannot cite. When records disagree, code flags the conflict instead of letting the model
choose.

## What goes in the history, and what stays beside it

`historyspec.ts` holds the rules, as code, after reviewing every history on the simulated EHR:

| In the history | Beside it, in the briefing |
|---|---|
| Diagnoses, operations, treatments that bear on the question, with month and year | Kidney function and contrast safety (protocoling) |
| Results that change the read (PSA, tumour markers), with their timing | Gaps in the record ("no prior imaging") |
| Abnormal, current routine labs | Normal or outdated routine labs |
| Smoking status for chest CT (a nodule, a cough, a pneumonia) | Smoking status otherwise; conflicts; the full source list |

The radiologist can steer any history ("include the eGFR") or set a standing preference per
exam type; steering changes emphasis, never the checks. Questions ("when was the last PSA?")
are answered from the same verified facts.

## Where it sits in the reading room

- **Report:** the history arrives with no click (HL7 merge field; Dragon Copilot pre-draft).
- **Beside the PACS:** HxSnap's page follows the study open in the dictation system over
  FHIRcast 3.0 and opens from a PACS button by accession (`/launch?accession=`). See
  [integration/pacs-integration.md](integration/pacs-integration.md).
- **Audit:** every run, fact, rejection, version and delivery is logged per study.

## How it is tested

- `worker/test/`: unit and API tests with a fake model (no key, no cost), run in CI.
- `ehr/scenarios.py`: hand-built patients that each test one trap (results before surgery,
  outdated kidney function, a suspected diagnosis, two primaries), with answer keys.
- `worker/scripts/battery.mjs` (`ehr/scripts/battery.sh`): the long-running battery. Every
  order, many rounds, scored by code against the history spec and by a judge model reading as
  a radiologist would, with stability across runs and steering checks. Reports in `eval/`.

## Limits

Synthetic data only. Synthea's notes are templated restatements of its coded records; ten
hand-built patients carry model-written messy notes, outside records and report text with
history found nowhere else (`ehr/notes/`), but real charts are longer and messier still. Delivery is
tested against simulated PowerScribe and Dragon Copilot endpoints, not real ones. The judge
is a model, calibrated against our own review, not yet against a panel of radiologists. Not a
medical device; not for clinical use.
