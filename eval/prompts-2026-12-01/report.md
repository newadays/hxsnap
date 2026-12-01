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
