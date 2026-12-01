# Clinical judgement in prompts, a review pass, social history (2026-12-01)

The live agent leaned on rules written as code: build.py's gap rules ("no surgical pathology
report", "no prior imaging", "no CEA", "no PSA since"), a hospice conflict rule, a list of what
the history leaves out (historyspec.ts), regexes over the history's wording (outdated labs,
"suspected", "on" a stopped drug, trends), a coded smoking line, and social history withheld
everywhere. Rules that match coded names and wording break on real charts, where the answer is
often in a note, an outside record or a report. This round moves judgement into prompts and
keeps code for what must not depend on it.

## What changed

- **Code keeps:** provenance (every fact cites records the model was shown; every quote is in
  its note; every date and number is in its sources), calculations (lab trends, flags, how old a
  result is, results that predate a treatment), and the hard safety checks on coded records
  (kidney function before contrast, metformin, the allergy and device lists).
- **The model now writes, and code verifies:** conflicts between records (each must cite every
  side, quotes checked), gaps (what the exam needs that the record lacks; dates and numbers
  checked), and safety facts that the coded lists cannot show (a contrast reaction or a
  defibrillator written only in a note).
- **The history writer sees every verified fact**; `HISTORY_SYSTEM` says what belongs (social
  history when it bears on the exam, devices before MRI, the final version of an amended
  result, the side of a paired organ) and what stays beside it.
- **A second model pass reviews each history (and each answer)** against the facts and their
  quotes: misstated timing, dropped qualifiers, stopped drugs written as current, family history
  or negations read as the patient's, a changed or missing side, a date the quote does not give,
  one side of a conflict chosen, a superseded result. A misstatement must quote the wrong words
  and name the fact they contradict; code checks the words are in the draft. Proven
  misstatements are rewritten, and a history that still has one is not sent. Omissions (a side,
  a device before MRI) get a rewrite request and never block. The review got there in steps:
  in round 1 it also gave style notes, which contradicted each other from draft to draft; in
  rounds 2 and 3 its unproven objections blocked three histories that were right.
- **Social history is part of the record:** listed with conditions, in notes and in the source
  drawer, used when it bears on the exam.
- **Retrieval reads whole coded lists** (one record per name) instead of profile regexes; the
  profiles are hints. The model sees code's lab results, so its gaps about labs are right.
- **A coded rule removed after it failed here:** a note's own date counted only for operative
  notes and reports, so an anaphylaxis during a 2019 ED visit could not be dated from the ED
  note, and every correct safety fact for it was dropped. The cited note's date now counts;
  whether a date belongs to the event is the review's call (it sees the quote).
- **"x1 day", "C-section x2"** are counts: the number check read them as names, like "p40".

## Results: 28 scenario patients (two new), one fresh run each per round

| Round | Change | Pass | Fail | Blocked |
|---|---|---|---|---|
| 1 | the refactor | 25 | 3: ICD left out before MRI; superseded "favor reactive" kept; contrast reaction not in Safety | 0 |
| 2 | devices before MRI, final version only, safety wording | 25 | 2: nephrectomy side left out; contrast reaction (date rule) | 1: the review asked a coded diagnosis to be qualified by a gap |
| 3 | note dates, laterality, gaps never make a text wrong | 26 | 0 | 2: the review demanded a side no fact gives; it called an outside record's date unconfirmed |
| 4 | misstatements must quote the wrong words; omissions never block | 26 | 2: "not anticoagulated" (an answer-key bug, fixed); an outdated eGFR in a PE history (kidney function belongs beside it: the review now flags it as out of scope, a rewrite that never blocks) | 0 |
| 5 | out-of-scope notes (kidney function in a history) ask for a rewrite, never block | 27 | 0 | 1: the review blocked a right history over "fever" for "low-grade fever" (fixed in the next PR: a less specific word is not an error) |

New patients: **notes-ivdu-abscess** (injection drug use only in the ED note's social history;
CT for fever and flank pain) and **notes-contrast-reaction** (anaphylaxis to contrast only in a
2019 ED note; the current note says NKDA). notes-social-redaction became
**notes-social-history**: the alcohol history belongs, written as past.

Cost: about $0.08 to $0.12 per run, from about $0.05 before (whole coded lists, the review
pass). The day's metered spend for this work, four full rounds and spot checks included, was about $9 (the day's meter, $13.36, also counts the morning's notes work).

## Not shown yet

- Stability: one run per patient per round. The contrast-reaction case went pass, fail, fail
  before its cause was found. The battery should run on this version.
- The review pass is a model: it can miss an error, and a false alarm blocks a history (round 2).
- Remaining coded filters to scrutinise next: conditions dropped as "minor" (miscarriage,
  sinusitis, cystitis), findings dropped (obesity), the MRI device word list, labs outside the
  profile panels (lipase, hCG, troponin), the treatment patterns behind lab timing.

Scenario reports: [round 1](scenarios-round1.md), [round 2](scenarios-round2.md),
[round 3](scenarios-round3.md), [round 4](scenarios-round4.md), [round 5](scenarios-round5.md). Proposal for scanned documents:
[docs/integration/scanned-documents.md](../../docs/integration/scanned-documents.md).

## Follow-up: fail-safe coded checks, terse histories, FHIRcast (branch nick/generalize-checks)

**Hard-coded checks over clinical names and wording failed on the simulated EHR wherever they
were examined; a model with the right instructions reads the same records as a clinician would.**
What was found and changed:

| Coded rule (from build.py) | How it failed | Now |
|---|---|---|
| Findings dropped from conditions | hid "Normal pregnancy" before a CT, obesity, panic disorder | every finding listed; the model judges relevance |
| "Minor" conditions dropped | hid a miscarriage, sinusitis, cystitis | listed; the model judges |
| Dental and admin procedures dropped | also dropped tooth extractions | only screens, assessments, referrals and routine dental visits dropped |
| MRI implant words | missed "Ventricular assist device" (in the cohort) | every active device not known to be outside equipment is flagged and named |
| Allergy line cited the first three | a contrast allergy fifth on the list was never shown | every allergy named and cited; the model reads brand names |
| No eGFR: "no kidney function result" | wrong when a creatinine is on record | the creatinine is shown and flagged |
| Lab timing: procedures only, "transplant" | missed androgen deprivation and chemotherapy (drugs); a corneal graft counted for kidney function | drugs count from first prescription; kidney transplant only; the prompt tells the model to check timing itself |
| Metformin by name | misses Janumet, Glucophage | the model sees code's safety lines and adds what name matching misses |

**Terse histories.** HISTORY_SYSTEM now asks for a dictated style: standard abbreviations (PE,
CKD, s/p, L/R), each thing said once, no speculation, a short question; brevity never drops
side, date or a qualifier of certainty or time. The review accepts abbreviations and a shorter
word for the same finding (round 5 had blocked "fever" for "low-grade fever").

| Round | Patients | Pass | Fail | Blocked | Mean words |
|---|---|---|---|---|---|
| 5 (before) | 28 | 27 | 0 | 1 | 32.1 |
| 6 | 32 | 31 | 0 | 1: a patient's recollection ("benign") set against the pathology | 29.5 |
| 7 | 32 | 30 | 2: "on apixaban…, since stopped"; an answer key that forbade an attributed conflict (fixed) | 0 | 27.2 |
| 7, fixes rerun | 6 | 6 | 0 | 0 | |

**FHIRcast.** Checked end to end: the hub, the API's `/api/hub` proxy and the WebSocket
(`ehr/fhircast/check.mjs`), and in a headless browser with the simulated PowerScribe driving
HxSnap in a second window: each open switches the workspace and its steering panel to that
patient. Fixed: a close left the closed patient on screen with the steering box live (now back
to the worklist, patient cleared); a new order not yet on the worklist was given up after 10 s,
and a late arrival could override a newer open (now waits up to a minute, latest open wins).

Scenario reports: [round 6](scenarios-round6.md), [round 7](scenarios-round7.md),
[round 7 fixes](scenarios-round7-fixes.md).

## Stability and edge cases (later on 2026-12-01)

Seven edge-case patients were added: an empty chart, a 7-year-old with a VP shunt, an
8-month-old, ESRD on hemodialysis before contrast, metformin only as a brand (Janumet), a
lobectomy among eighteen unrelated conditions, and CABG and an AICD only in an abbreviated,
misspelled note. All passed on their first run. The patient fact had said "7-year-old woman" and
"0-year-old" for children; it says "7-year-old girl" and "8-month-old boy" now.

**Stability: all 39 patients, three fresh runs each: 112 of 117 passed (96%).** No wrong history
was sent. The five that did not pass:
- three false blocks by the review: twice it objected to "Mar 2026" for a fact dated March 15,
  2026 (which its own rules allow); once it treated part of a differential as a misstatement;
- one false gap: read_notes cut a pathology addendum mid-word, and the model reported the report
  as cut off instead of reading it whole;
- one answer-key bug ("s/p fall" is ordinary shorthand, not invented history).

Fixes, each general rather than about the case:
- **A history is withheld only when two independent reviews find the same error.** The second
  review runs only on the last attempt, when a block is about to happen. A real misstatement is
  found twice; one reviewer's misreading rarely is.
- A misstatement must quote the words of the fact it contradicts, and code finds them in that
  fact or its note; the review sees the order's indication (a fall in the order is a source);
  part of a differential is an omission, never a misstatement.
- read_notes returns a short matching note whole and marks every cut with "[…]", and the prompt
  says a cut is the tool's, not the record's.

The seven patients these touched, three runs each after the fixes: **21 of 21 passed.**
Reports: [run 1](stability-run1.md), [run 2](stability-run2.md), [run 3](stability-run3.md).
