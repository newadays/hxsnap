# HxSnap dictation integration: knowledge base

Index. Read this file first, then open only the topic file you need.
Each topic file is short and self-contained. Last full review: 2026-11-29.

| File | Read when | Status |
|---|---|---|
| [recommendation.md](recommendation.md) | deciding which integration route to build or demo | current |
| [powerscribe-merge-fields.md](powerscribe-merge-fields.md) | putting text into a PowerScribe report through AutoText | verified against Microsoft Learn |
| [powerscribe-write-paths.md](powerscribe-write-paths.md) | getting HxSnap's history *into* PowerScribe (HL7, custom fields, RAS) | verified, untested |
| [automatic-delivery.md](automatic-delivery.md) | how a verified history reaches PowerScribe and Dragon Copilot with no click (the interface engine) | built on the simulated EHR, 2026-11-30 |
| [dragon-copilot.md](dragon-copilot.md) | building a Dragon Copilot (radiologists) extension | verified against microsoft/dragon-copilot-extension-samples @ af08c94 |
| [dragon-manifest.yaml](dragon-manifest.yaml) | registering HxSnap as a Dragon Copilot partner extension | draft manifest, schema-checked |
| [rsna-hackathon-2026.md](rsna-hackathon-2026.md) | hackathon dates, rules, credits, FHIR/DICOMweb servers, fake EHR | toolkit read 2026-11-29 |
| [questions-for-microsoft.md](questions-for-microsoft.md) | talking to Microsoft or Nuance | draft |
| [pacs-integration.md](pacs-integration.md) | putting HxSnap's page beside a PACS: FHIRcast, URL launch, marketplaces | FHIRcast + launch built on the simulated EHR, 2026-11-30 |
| [simulated-ehr.md](simulated-ehr.md) | building the fake EHR, the Proxmox VM, workflow and preference decisions | plan, 2026-11-30 |
| [scanned-documents.md](scanned-documents.md) | reading scanned documents (Epic's Media tab, Oracle Health Document Imaging): acquiring, OCR, indexing in Postgres + pgvector, hybrid search | proposal, 2026-12-01 |
| [ehr-ai-endpoints.md](ehr-ai-endpoints.md) | EHR AI endpoints and MCP (Epic, Oracle Health, open-source FHIR MCP servers), AI Transparency on FHIR | research, 2026-12-01 |

## Rules for this knowledge base
- One topic per file, under ~150 lines. Split a file before it grows past that.
- Public facts only, each with a source link. No vendor-confidential material.
- Mark each claim as *verified* (read in a source), *inferred*, or *to confirm*.
- When something changes, update the topic file and its line in this table. Add a row only for a new file.

## One-paragraph summary
HxSnap's 1–3 sentence Clinical History has three realistic paths into a real report.
(1) **PowerScribe merge fields**: send the history into the order's *History* or
*Relevant Clinical Info* field (HL7 OBX `H^…` / OBR-13) or into a site custom field, and
an AutoText template inserts it automatically when the radiologist opens the exam.
This uses documented, shipping features and is the best production path.
(2) **Dragon Copilot `partnerInitiated` pre-draft report**: POST a draft with a
`clinical_history` section matched by accession number; Dragon Copilot shows it when the
order opens. Most strategic, needs Microsoft onboarding and an Entra tenant.
(3) **Desktop insertion** (clipboard or keystrokes into the focused editor): demo only.
For the hackathon (Nov 30–Dec 2), demo path 1 with a mock HL7 listener and path 2 with
Microsoft's local sandbox, both on synthetic data.
