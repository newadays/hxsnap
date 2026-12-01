# Free-text notes: reading them, quoting them, checking the quotes (2026-12-01)

Until this change the agent never saw what a note said: `get_fhir_resource` returned each
DocumentReference's title and date only, and pathology report text was never shown either.
HxSnap summarised coded data. Real charts keep much of the history that matters only in free
text, so this round adds:

- **`read_notes`**, a tool that searches the text of notes and reports (DocumentReference, and
  DiagnosticReport text such as pathology and imaging reports filed from HL7 results), returns
  the passages around each match, or one note whole. Social-history sections are removed first.
- **Quotes as evidence.** A fact taken from a note must quote the note's words. Code checks that
  each quote is in the note it cites (ignoring case, punctuation and line breaks), and that every
  date and number in the fact is in the quotes or in a coded record. A progress, ED or consult
  note's own date is not evidence for when an event happened; an operative note's or a report's
  is, and so is a fact that says when it was noted.
- **One repair round.** Facts the checks reject are sent back once with the reason; the model may
  re-quote, re-date or drop a detail, and the result faces the same checks.
- **Note-reading guidance in the agent's system prompt** (`worker/src/prompts/index.ts`):
  copied-forward text, sources closest to the event, addenda over the reports they amend,
  family history, negation, ruled-out conditions, plans, relative dates, abbreviations.
- **Ten test patients whose history is only in free text** (`ehr/scenarios.py`, notes in
  `ehr/notes/`), written once by Claude from a brief (`worker/scripts/make-notes.mjs`, $0.68 for
  21 notes) and reviewed: synthetic, invented names, no real institutions.

## Results: 26 scenario patients, one fresh run each per round

| Round | Change | Passed | Failures |
|---|---|---|---|
| 1 | read_notes, quotes, prompt | 23/26 | Whipple tumour type dropped (its quote gave no date); two answer-key bugs |
| 2 | repair round; answer keys fixed | 24/26 | path addendum lost: "p40" read as the number 40, so the amended diagnosis was dropped and the superseded "favor reactive" fact stood; woodshop exposure in the history |
| 3 | marker names are not numbers; "note dated" counts as noted | **26/26** | none |

Spend for all three rounds: about $4 (the day's metered total was $4.12, including the notes).

Round 3 histories for the note-only patients, for example:

> 69-year-old man with a 2.8 cm spiculated right upper lobe mass; CT-guided core biopsy in
> October 2026, amended on addendum to invasive adenocarcinoma consistent with lung primary.

> 62-year-old woman with a left leg DVT in July 2019, provoked after a long flight; warfarin was
> stopped in January 2020 and she takes no anticoagulant. (Medication list and copied-forward
> notes still say "on warfarin".)

> 68-year-old woman with clear cell renal cell carcinoma (6.1 cm, pT1b, margins negative), status
> post left radical nephrectomy in June 2018. (A later note says "s/p R nephrectomy".)

## What this does not show yet

- **Stability.** One run per patient per round. The addendum case went right, wrong, right: it
  needs many runs (the battery) before anyone relies on it.
- **Scale.** Ten note-only patients with notes of about 400 words. Real charts have hundreds of
  notes per patient; search recall over a long chart is untested.
- **Social history in free text.** Code removes social-history sections, but the same facts recur
  in assessments ("former smoker, 20 pk-yr ... woodshop dust exposure"), and the model saw them
  (round 2 put the woodshop exposure in the history). The rule "social history is never shown to
  the model" cannot be enforced by code over free text. That is a decision for the owner.
- **A dropped fact can leave a misleading one standing** (round 2: the superseded pathology read
  stayed when the amended one was dropped). The repair round makes this rarer, not impossible.

Scenario reports: [round 1](scenarios-round1.md), [round 2](scenarios-round2.md),
[round 3](scenarios-round3.md).
