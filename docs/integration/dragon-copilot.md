# Dragon Copilot (radiologists) extensions

Status: verified 2026-11-29 against github.com/microsoft/dragon-copilot-extension-samples
(commit af08c94, 2026-11-23). Microsoft marks the radiologist workflow "work in progress".

## What Dragon Copilot (radiologists) is
An AI assistant integrated with PowerScribe One: prior-report summary, chat with credible
sources, and two optional partner extension points: **Report optimization** (quality checks)
and **AI draft** (pre-draft reports).
https://learn.microsoft.com/en-us/industry/healthcare/dragon-copilot/about/what-is-drc-radiologists

## Two tool types (one manifest can declare both)

### `partnerInitiated`: you call Dragon Copilot  (best fit for HxSnap)
- Capability `preDraftReportGeneration`. No endpoint to host.
- **Validated 2026-11-30** against Microsoft's `draft-report-ingest-request-schema.json`
  (samples repo, commit af08c94): all 77 pre-drafts the interface engine sent pass. The first
  check found four mismatches, now fixed: `toolName` must be camelCase (`hxsnapClinicalHistory`),
  `reportContent.format` and `structuredReport.format` are required, and so is each section's
  `aiConfidence` (HxSnap sends 1, meaning every date and number was checked against its cited
  record, not a model probability). Manifest: [dragon-manifest.yaml](dragon-manifest.yaml).
  Microsoft's extensions sandbox lists partner-initiated tools but does not accept submissions,
  so the payload check is the schema; the simulated endpoint enforces the same rules.
- `POST {baseUrl}/api/v1/tenants/{customerTenantId}/environments/{environmentId}/draft-report-ai-results`
  with an Entra bearer token from the tenant in your manifest's `auth.tenantId`.
- Body: `manifestName`, `toolName`, `version`, optional Marketplace IDs, and `draftReport`:
  - `identifier` (unique per run; reuse gives 409 `ResultAlreadyStored`)
  - `imagingStudy.accessionNumber` (must match exactly one order) + `studyUid` (required)
  - `aiSystemInfo.version`, optional `qualityMetrics`, `imagingStudyPriors`
  - `reportContent.structuredReport.sections[]`: `name` (lower_snake_case, e.g.
    `clinical_history`), `content`, `aiGenerated`, `aiConfidence` 0–1, `sectionOrder`, optional `codes`
- One stored draft per order and tool; a newer submission replaces it.
- Shown when the radiologist opens the order. Errors: 404 `OrderNotFound`,
  `ExtensionNotFound`, `ToolNotFound`; 409 `MultipleOrdersMatched`.
- HxSnap mapping: verified history → one `clinical_history` section, `aiGenerated: true`,
  accession from the order. *To confirm:* is a one-section draft allowed, and does it merge
  into the radiologist's AutoText or replace it?

### `contractBased`: Dragon Copilot calls you
- You host `POST /v1/process`. Request has `sessionData` (correlation_id, environment_id),
  `patientInformation` (DOB, sex only), `report.reportText`. You return
  `QualityCheckResult.recommendations[]`.
- No accession number or order context today, so HxSnap can't look up the patient. Poor fit.

## What changed since mid-October 2026 (checked 2026-11-29)
43 commits on main since 2026-10-10; most are dependency bumps. The ones that matter:
- **2026-11-05, #330 "AIDraft - PartnerInitiated"**: `partnerInitiated` and
  `preDraftReportGeneration` moved from a contributor's fork into main, with schemas, C# models,
  the simulated-endpoint console sample, and the CLI `pre-draft-report` template. This is the
  route HxSnap would use, and it is now official rather than experimental.
  Submission needs the Entra application permission `AiFindingsWriters` (Partner Communications API).
- **2026-10-23, #313**: the sandbox runs the CLI wizard and has a preview pane that shows results
  as a radiologist would see them.
- **2026-11-18, #371**: the CLI now needs Node 22.12+ (runs on Node 24).
- **2026-10-28, #344**: physician-side manifest 0.3.0 and API 1.2.0. Not radiology.
- No change to `contractBased`: requests still carry only report text, DOB, sex and session data
  (no accession), and `relevanceFilteringCriteria` is still declarative, not enforced.

## Tooling you can run locally, no Microsoft account
- `radiologists/tools/extensions-sandbox`: Node 20.19+/22.12+, `npm install && npm run dev`,
  UI on http://localhost:3000. Validates manifests and payloads; has a manifest wizard.
- `radiologists/src/samples/PartnerInitiated/PreDraftReport.Console.QuickStart`: .NET 10
  console that submits a pre-draft to a *simulated* Dragon Copilot endpoint.
- `radiologists/src/samples/ContractBased/`: C# and Python quick-start servers.
- CLI: `dragon-copilot radiologists init | generate --template pre-draft-report | validate | package`.

## Going live (needs Microsoft)
Register `Microsoft.HealthPlatform` provider in Azure, create an Entra app registration,
package the manifest, then either Microsoft Marketplace or the customer uploads it as a
custom app, and the customer installs it in their environment. Microsoft supplies `baseUrl`.

## Other pieces in the repo
- `physician/`: Dragon Copilot for physicians (ambient notes). Not for radiology.
- `connector/`: Clinical Application Connectors (EHR integration via SMART on FHIR or token
  launch). *Possibly relevant later* if HxSnap wants to be launched from Dragon Copilot.
