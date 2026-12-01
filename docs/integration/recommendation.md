# Recommendation: which dictation integration to build

Status: current, 2026-11-29. Sources are in the linked topic files.

## Options compared

| | A. PowerScribe merge field (HL7 into order) | B. PowerScribe custom field (RAS or HL7) | C. Dragon Copilot pre-draft (`partnerInitiated`) | D. Dragon Copilot quality check (`contractBased`) | E. Desktop insertion |
|---|---|---|---|---|---|
| How text arrives | Interface engine sends ORM with OBX `H^history` or OBR-13; AutoText `{History}` inserts it | HxSnap sets a named custom field per accession; AutoText merge field inserts it | HxSnap POSTs a draft report with a `clinical_history` section, matched by accession | Dragon Copilot calls HxSnap with report text; HxSnap returns suggestions | Paste or type into the focused PowerScribe window |
| Radiologist effort | None after template change | None after template change | Accept the draft | Read a suggestion card | Press a hotkey |
| Who must approve | Hospital interface team + PowerScribe admin | PowerScribe admin (+ Nuance for RAS writes) | Microsoft partner onboarding, customer installs extension | Same as C | Local IT only |
| Documented? | Yes, public HL7 spec | Yes (custom fields); RAS write call only in a 2021 community repo | Yes, public samples repo, marked "work in progress" | Yes, but payload has only report text, DOB, sex | n/a |
| Payload limit | 400 chars per History value | Field-defined | Section text, markdown or plain | n/a | n/a |
| Works without Dragon Copilot licence | Yes | Yes | No | No | Yes |
| Fit for HxSnap | **Strong**: History is exactly this data | Strong | **Strong strategically**; unclear how a single-section draft merges with a template | Weak: wrong direction, no accession | Demo only |
| Hackathon demo | Mock HL7 listener + rendered template | Mock RAS endpoint | Microsoft's local simulated endpoint and sandbox | Sandbox | Easy |

## Recommendation
1. **Production path: A (HL7 into the History field), with B as the fallback.**
   It needs no new vendor API, it works at every PowerScribe One site, and the field
   already exists for this purpose. HxSnap becomes one more upstream source the hospital's
   interface engine (e.g. Rhapsody, Cloverleaf, Mirth) merges into the order.
   Send the verified history as soon as it is ready, labelled as AI-drafted; the radiologist
   reviews it in the report and their signature is the approval (decided 2026-11-30, see
   automatic-delivery.md).
2. **Strategic path: C (Dragon Copilot pre-draft)**, because Microsoft is a hackathon sponsor
   and is steering partners there. Ask Microsoft whether a draft with only a
   `clinical_history` section is allowed and how it merges with the radiologist's template.
3. **Skip D** for HxSnap. It suits report quality checks, not history insertion.
4. **Use E only as a demo fallback.**

## For the hackathon (Nov 30 to Dec 2)
- Request a SIIM FHIR key today and try WintEHR as the fake EHR (see rsna-hackathon-2026.md):
  pulling history from a real FHIR server makes the integration story much stronger.
- Add an "Export" panel to the existing workspace showing the same approved history as
  (a) an HL7 ORM with OBX `H^…`, (b) a Dragon Copilot draft-report JSON. Both are synthetic.
- Optionally run Microsoft's `extensions-sandbox` and `PreDraftReport.Console.QuickStart`
  locally to show a real schema-validated submission.
- Judging weights "Execution & Integration": one slide showing these routes helps.
- This touches application code, so agree it with the team first.
