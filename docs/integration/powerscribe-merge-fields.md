# PowerScribe One merge fields

Status: verified 2026-11-29 against Microsoft Learn (pages updated 2026-09-28).

## What they are
Placeholders in AutoText (report templates) and print templates. When the radiologist
loads an AutoText for an exam, PowerScribe replaces each merge field with that order's data.
Inserted in the AutoText Editor via **Merge Field** > pick a field > double-click.

## Fields relevant to HxSnap (usable in AutoText)

| ID | Field | Populated from (HL7 inbound, see powerscribe-write-paths.md) |
|---|---|---|
| 525 | **History** | OBX with value type CE and code `H` |
| 506 | **Relevant Clinical Info** | OBR-13, plain OBX, or OBX CE code `I` |
| 507 | **Reason For Study** | OBR-31, or OBX CE code `R` |
| 10000 | **Custom** (site custom fields) | interfaced system, admin, technologist or radiologist |
| 502 | Accession Numbers | order |
| 317 / 319 / 320 | Patient DOB / Age / Gender | PID |
| 432 | Referring Name | order |
| 804 | Diagnosis Codes | order |

`Comments` (524) and `DICOM` (100000) are print-template only, not AutoText.

## How HxSnap would use them
A site admin edits the relevant AutoText so the CLINICAL HISTORY line reads, for example:
`CLINICAL HISTORY: {History}` (or `{Relevant Clinical Info}`, or a custom field such as
`{HxSnap History}`). When HxSnap's text has already reached the order, the history appears
the moment the template loads. No click, no paste.

*Inferred, to confirm:* if the field is empty, the line renders blank, so templates may want
a fallback to Reason For Study.

## Custom fields (ID 10000)
- Created per site in Admin Portal: Setup > Fields > Custom Fields. Free text or Pick List.
- "An interfaced EMR/EHR or imaging system can populate custom fields automatically."
- Can be role-restricted, required on final, exportable in outbound HL7.
- A default value forces the radiologist to open the Custom Fields dialog before signing.

## Sources
- Merge Fields list: https://learn.microsoft.com/en-us/industry/healthcare/powerscribe-one/admin-guide/appendix/merge-fields-list
- Custom fields (admin): https://learn.microsoft.com/en-us/industry/healthcare/powerscribe-one/admin-guide/configure-reporting-content/custom-fields
- Custom Fields in AutoText: https://support.microsoft.com/en-us/powerscribe-one/custom-fields-in-autotext
- Older PowerScribe 360 merge-field page (blocked from our browser): https://isupportcontent.nuance.com/healthcare/documents/Tina/PS360/Merge_Fields.htm
