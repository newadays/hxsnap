# Questions for Microsoft / Nuance (HxSnap)

Status: draft, 2026-11-29. Short answers by number are fine.

## Dragon Copilot pre-draft (`partnerInitiated`)
1. Can a pre-draft contain only a `clinical_history` section? How does Dragon Copilot show it
   next to, or merge it into, the radiologist's AutoText?
2. Is there a test environment (synthetic patients) where we can submit drafts and see them
   in PowerScribe One? What do you need from us (Entra tenant, manifest)?
3. Is the order's existing History / Relevant Clinical Info visible to the extension,
   so we don't duplicate it?
4. Can a draft be submitted before the exam is performed (at order or protocol time)?
5. Is there a timeline for `contractBased` requests to carry the accession number and the
   `imagingStudy` object?

## PowerScribe One
6. Is the recommended way for a third-party app to fill the order's History field an HL7 ORM
   through the hospital's interface engine? Does a repeated ORM replace or append History?
7. Is writing custom fields by accession over RAS (`SetOrderCustomFieldByName`) supported
   on current PowerScribe One, or is there a Web Services API call for it? Where are its docs?
8. Can AutoText fall back to Reason For Study when History is empty?
10. Does PowerScribe One take part in FHIRcast (driving app, subscriber or hub)? Does it publish
    `DiagnosticReport-open` when a report opens, so a companion app can follow it?

## Hackathon
9. Are there Azure credits, Dragon Copilot sandboxes or mentors for hackathon teams?
