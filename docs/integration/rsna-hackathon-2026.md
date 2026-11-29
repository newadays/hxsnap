# RSNA 2026 Vibe Coding Hackathon

Status: public pages and participant Toolkit page read 2026-11-29 (https://hackathon.rsna.org).
Mentor office hours (sign-in) not read.

## Dates (Central Time)
- Account creation closes **Nov 29, 2026, 11:59 PM CT** (sign in with the sign-up-form email; 6-digit code, no password).
- Kickoff and building: Nov 30, 9:00 AM CT. Organizers recommend starting after kickoff.
- Project page due (team lead submits, can resubmit): **Dec 2, 12:00 PM CT**.
- 10 finalists present live Dec 2 in Theater 1. Building in Lakeside Learning Center, Hall D.
- Schedule PDF: https://drive.google.com/file/d/1qjcTdCWS_aoGodp8MfE_IX-vscDayXEc/view

## Rules that affect HxSnap
- Registered in-person RSNA attendees; teams of 1–10; bring your own device; any AI tool.
- **Approved de-identified or simulated data only.** HxSnap's Synthea data fits.
- Teams keep their IP. RSNA links to your code and does not host it.
- Judged on: relevance to medical imaging, applicability, originality and creativity,
  **execution and integration**. Judges' and Audience Choice, no cash or material prizes.

## HxSnap team page
Listed as "HxSnap", Forming, Looking for members: Shritik Devkota (team lead, Cleveland Clinic)
and Nickolas Goranov (University of Miami). 2 members listed; Gbenga is not listed yet.
https://hackathon.rsna.org/#/team/29eded55-e2a1-48e6-a63c-31e7770d21ac

## Sponsors and supporters
Sponsors: Microsoft, Amazon Web Services. Supporters: Adaption, Anthropic, ArgosX, Fovia,
OpenYard and Johns Hopkins BIDS, Boring Radiology, SIIM, The Hospital for Sick Children.

## Credits, fake EMRs, APIs (participant Toolkit page, read 2026-11-29)
Full details, codes and claim links are on the sign-in-only Toolkit page
(https://hackathon.rsna.org/#/resources). Only public links are repeated here.

| Resource | What it is | Use for HxSnap |
|---|---|---|
| **SIIM Hackathon API** | FHIR and DICOMweb test servers, per-person API key (request form on the Toolkit page). Keys are rate-limited and **stop Dec 2, 6:00 PM CT**. No security scans or load tests. Docs: https://imaginginformatics.github.io/hackathon-docs/ and an AI-agent guide: https://imaginginformatics.github.io/hackathon-docs/getting-started/ai-agents/ | **High.** Point the agent's `get_fhir_resource` tool at a real FHIR server instead of R2 bundles, a strong "Execution & Integration" story. Request a key today. |
| **WintEHR** | Hackable EHR sandbox with synthetic patients; FHIR, SMART on FHIR, CDS, DICOM. https://github.com/ultraub/WintEHR | **High.** A fake EMR to demo the full loop: EHR order, then HxSnap, then report. SMART on FHIR launch is the realistic way a hospital would open HxSnap. |
| **Anthropic Claude API credits** | $100 on a Claude Console org, first come first served, valid 90 days from Nov 29 | **High.** HxSnap's Worker calls Claude. Claim early; create the Console account first. |
| GitHub Copilot (top tier, 1 month) | Codes handed out on site; personal GitHub accounts only | Medium: extra coding agent. |
| AWS Free Tier + Kiro | Up to $200 for new AWS customers; Kiro agentic IDE, credits via Slack | Low: HxSnap runs on Cloudflare. |
| ArgosX scans | Security scan of a public web app by URL; 3 Pro scans per team with a team code | Medium: scan hxsnap.pages.dev. Expect it to flag the API's lack of authentication. |
| Adaption Builder | Dataset and model-training credits | Low. |

Datasets: RSNA MIRA (https://imaging.rsna.org/), Registry of Open Data on AWS
(https://registry.opendata.aws/). Tutorials: AWS radiology app with Kiro
(https://catalog.workshops.aws/research-to-radiology-app), AWS GenAI healthcare workshop
(https://catalog.workshops.aws/genai-healthcare-hackathon).
Microsoft is collecting short participant videos or quotes (form on the Toolkit page).

Not offered: a PowerScribe or Dragon Copilot test environment. Ask Microsoft on site.

## Help
Team Slack channel, mentor office hours (sign-in), informatics@rsna.org.
