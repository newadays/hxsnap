# HxSnap: notes for Claude

HxSnap pulls exam-relevant patient history from the EHR when a radiology study is ordered or
opened, and writes a short Clinical History (about 30 words) for the report. Research prototype.
Start with README.md and docs/design.md, then docs/integration/README.md (integration research).

## Hard rules
- **Synthetic data only.** Never put real patient data (PHI) anywhere: code, fixtures, issues,
  PRs, the EHR server, logs.
- **No secrets in git.** The Claude API key lives in `worker/.dev.vars` (gitignored) or
  `wrangler secret`. Same for Cloudflare and GitHub tokens.
- **This repo is public.** No personal details about team members, and no vendor-confidential
  material in tracked files.
- **Pushing to `main` deploys** the prototype (Cloudflare Pages). Work on a branch and open a PR.

## Several places edit this repo
A laptop, a cloud Claude project and a Proxmox VM all work on it. To keep them from diverging:
- `git pull` before starting work; tell the user if the branch is behind.
- Give each machine its own branch (for example `nick/<topic>`), never shared.
- After every commit, remind the user to push, and to have the other sessions pull.

## Layout
- `public/`: the static prototype (no build step). `app.js` workspace, `dictation.js` voice
  dictation, `export.js` HL7 and Dragon Copilot output, `powerscribe.html` the simulated
  dictation system. `data.js` is generated: don't edit by hand.
- `worker/`: the API and live agent (Cloudflare Worker, TypeScript). `src/agent.ts` five-stage
  agent, `src/ehr.ts` FHIR record tools, `src/rules.ts` and `src/verify.ts` code-only checks,
  `src/historyspec.ts` what belongs in the history, `src/prompts/` prompts (bump
  `PROMPT_VERSION` when they or the history spec change).
- `data-pipeline/`: Synthea bundles to `public/data.js` and per-patient FHIR files for R2.
- `ehr/`: the simulated EHR on the Proxmox machine (HAPI FHIR + Postgres, Synthea cohort,
  order generator, HxSnap served on top). `worker/src/fhirserver.ts` is HxSnap's FHIR-server
  source, used when `FHIR_BASE_URL` is set; `worker/src/data/exams.json` the orderable exams.
- `eval/`: evaluation reports. `worker/scripts/battery.mjs` (run with `ehr/scripts/battery.sh`)
  is the long-running history battery. `docs/integration/`: research, one topic per file.
- `ehr/interface/engine.mjs`: sends verified histories to PowerScribe ({History}, HL7) and
  Dragon Copilot automatically; `ehr/scenarios.py`: hard test patients with answer keys.
- `ehr/fhircast/hub.mjs`: the reading room's FHIRcast hub; HxSnap follows the study open in the
  dictation system (docs/integration/pacs-integration.md).

## Commands
- Prototype: `python3 -m http.server 8788 --directory public`, then http://localhost:8788
  (falls back to Replay when no local API is running).
- Worker (Node 22.12+): `cd worker && npm ci`, then `npm test` and `npm run typecheck`.
  Tests replace the Claude API with a fake: no key, no cost.
- Live API locally, eval, deploy: see README.md.
- Simulated EHR: `ehr/rebuild.sh` rebuilds all of it; see ehr/README.md.

## Design principles to keep
- The model decides relevance; **code checks every fact** against its cited sources. Never let
  the model calculate or write an uncited fact.
- Social history is never shown to the model, except smoking status, which code adds for
  chest CT (not PE angiography).
- The history says only what changes how the exam is read (historyspec.ts): kidney function,
  gaps and routine labs stay in the briefing unless the radiologist steers for them.
- The radiologist's own text is never overwritten: HxSnap never changes an open report. The
  history goes to the dictation system on its own and the radiologist signs it there (no
  approval step in HxSnap); steering changes emphasis, never the checks.

## Current work (keep this short and current)
- Tuning the history against the battery (eval/battery-*/report.md); branch `nick/ehr-hapi`.
- Hackathon project page due Dec 2, 12:00 PM CT.
