# Getting text into PowerScribe One

Status: documentation verified 2026-11-29; none of this tested against a real server.

## 1. HL7 inbound order (preferred)
PowerScribe's HL7 engine ("Bridge") accepts unsolicited ORM^O01 orders from the RIS.
Text that becomes merge-field data:

| Target field | HL7 | Notes |
|---|---|---|
| History (merge 525) | `OBX|n|CE|<OBR-4 code>^<desc>||H^<text>||` | max 400 chars; several OBX lines allowed; `\.br\` for new lines. HxSnap also sets OBX-17 (Observation Method) to `AIDRAFT^Drafted by AI (HxSnap)^L`: metadata saying the text was drafted by AI, never added to the text itself |
| Relevant Clinical Info (506) | OBR-13 (400 chars, repeating, `~` = newline), or OBX TX/FT, or OBX CE `I^` | all methods are appended with line feeds |
| Reason For Study (507) | OBR-31, or OBX CE `R^` | |
| Comments | NTE-3, or OBX CE `C^` | |

Example (synthetic):
```
MSH|^~\&|HXSNAP|HOSP|PSONE|HOSP|202611300900||ORM^O01|HX0001|P|2.3
PID|1||MRN0001||DOE^JANE||19600101|F
ORC|SC|ACC-260432||||SC
OBR|1||ACC-260432|CTCAP^CT CHEST ABD PELVIS W|||20261130090000
OBX|1|CE|CTCAP^CT CHEST ABD PELVIS W||H^Metastatic breast cancer on letrozole; new back pain.||
```
ORC-1/ORC-5 `SC`/`SC` = scheduled exam. *To confirm:* whether a repeated ORM for an existing
accession updates History or appends to it, and whether the hospital's interface engine
can merge HxSnap's message with the RIS feed (usually the engine, not HxSnap, talks to Bridge).

Sources: https://learn.microsoft.com/en-us/industry/healthcare/powerscribe-one/health-level-seven-interface-specification/2-07-observation-request
and .../2-09-observation-results, .../2-06-order-control-status-combinations, .../2-10-notes-comments

## 2. Custom field per accession
- Documented: custom fields can be filled by an interfaced system (see merge-fields file).
- Community example (PowerScribe 360, 2021, not Nuance-endorsed):
  github.com/amin2997/PowerScribe360API calls RAS web services
  `services/auth.asmx/SignIn`, `services/customfield.asmx/SetOrderCustomFieldByName`,
  `services/explorer.asmx/SearchByAccession`, `services/report.asmx/GetReport`.
  Its README example pushes radiation dose into a custom field by accession.
- *To confirm with Nuance:* whether writing custom fields over RAS is supported on current
  PowerScribe One.

## 3. PowerScribe One Web Services API
Microsoft Learn mentions an "SSL certificate renewal for Dragon Copilot (radiologists) and
Web Services API". The API itself is not publicly documented. Ask Microsoft (see
questions-for-microsoft.md).

## 4. Desktop insertion (demo fallback)
A small helper on the reading workstation puts the approved text on the clipboard or types it
into the focused PowerScribe field (e.g. on a hotkey or a PowerScribe voice command).
No vendor approval, but fragile, hard to audit, and blocked on locked-down workstations.
