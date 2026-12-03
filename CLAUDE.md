# HxSnap: notes for Claude

HxSnap pulls exam-relevant patient history from the EHR when a radiology study is ordered or
opened, and writes a short Clinical History (about 30 words) for the report. Research prototype.
Start with README.md and docs/design.md, then docs/integration/README.md (integration research).
This file is read by Claude in local sessions and by the automatic pull request review
(`.github/workflows/claude-review.yml`).

## Rules that are never broken

- **Synthetic data only.** Every patient comes from Synthea or is a hand-built test patient.
  Never add real patient data (PHI), real people's names or identifiers, or data copied from a
  real record, in code, fixtures, docs, commits, issues, PRs, the EHR server or logs.
- **No secrets in the repository.** API keys and tokens live in `worker/.dev.vars` (gitignored),
  Worker secrets and GitHub secrets. Never commit, print or log one.
- **This repo is public.** No personal details about team members, and no vendor-confidential
  material in tracked files.
- **Never push to `main` directly, and never merge from automation.** Pushing to `main` deploys
  the prototype (Cloudflare Pages). Work on a branch and open a PR; people merge.

## Changes that need the owner's sign-off

Do not make these on your own, and in a review flag them rather than "fixing" them:
- showing the agent's steps, or how the patients were generated, in the main workspace
  (they belong in the Activity log);
- adding, removing or reordering the report template's fields;
- changing the approval flow, for example adding a "Sign report" step;
- adding data that is not synthetic;
- production deploys (the API deploy waits for approval in GitHub).

## Several places edit this repo

A laptop, a cloud Claude project and a Proxmox VM all work on it. To keep them from diverging:
- `git pull` before starting work; tell the user if the branch is behind.
- Give each machine its own branch (for example `nick/<topic>`), never shared.
- After every commit, remind the user to push, and to have the other sessions pull.

## How the code is laid out

- `public/`: the static prototype (Cloudflare Pages, no build step). Plain browser JavaScript
  in an IIFE, two-space indent. Escape every value put into HTML with `esc()`. `app.js`
  workspace, `dictation.js` voice dictation, `export.js` HL7 and Dragon Copilot output,
  `powerscribe.html` the simulated dictation system. Pure logic goes in its own file, with
  tests in `worker/test/`.
- Generated files: change the script and rebuild, never edit the output. `public/data.js`
  comes from `data-pipeline/build.py`, `worker/src/data/*.json` from `export_config.py`, the
  expected-output fixtures `worker/test/fixtures/ACC-*.json` from `make_fixtures.py`. The
  Synthea bundles are not in git, so CI cannot rebuild these.
- `worker/`: the API and live agent (Cloudflare Worker, TypeScript, tab indent). `src/agent.ts`
  five-stage agent, `src/ehr.ts` FHIR record and note tools, `src/rules.ts` calculations and
  coded safety checks, `src/verify.ts` provenance checks, `src/index.ts` the routes.
  `src/auth.ts` sign-in and accounts (emailed links through `src/mail.ts`), `src/keys.ts` each
  user's model connections (their own Anthropic or OpenAI key and model; `src/openai.ts` the
  OpenAI client; the platform key is only for the machine itself), `src/store.ts`
  storage per workspace (each user's own; `SHARED_WORKSPACE=1` on the simulated EHR). Never
  log, print or return a user's key, an emailed link or an email address.
- `worker/src/prompts/index.ts`: the clinical judgement (what matters for an exam, conflicts,
  gaps, what belongs in the history) and the review pass. Bump `PROMPT_VERSION` whenever the
  prompts or the search profiles change, or cached runs keep serving the old output.
- `worker/src/rules.ts` keeps build.py's lab and safety rules; the cohort-rules test checks they
  agree on every order. build.py's coded gap and hospice rules are the model's job now.
- `ehr/`: the simulated EHR on the Proxmox machine (HAPI FHIR + Postgres, Synthea cohort,
  order generator, HxSnap served on top). `worker/src/fhirserver.ts` is HxSnap's FHIR-server
  source, used when `FHIR_BASE_URL` is set; `worker/src/data/exams.json` the orderable exams.
- `ehr/interface/engine.mjs`: sends verified histories to PowerScribe ({History}, HL7) and
  Dragon Copilot automatically; `ehr/scenarios.py`: hard test patients with answer keys.
- `ehr/fhircast/hub.mjs`: the reading room's FHIRcast hub; HxSnap follows the study open in the
  dictation system (docs/integration/pacs-integration.md).
- `eval/`: evaluation reports. `worker/scripts/battery.mjs` (run with `ehr/scripts/battery.sh`)
  is the long-running history battery. `docs/integration/`: research, one topic per file.

## Checks

```bash
cd worker && npm ci && npm test && npm run typecheck
```

The tests replace the Claude API with a scripted fake: no key, no cost. Keep README.md's "Try it"
and "Status" sections true when behaviour changes.
- Prototype: `python3 -m http.server 8788 --directory public`, then http://localhost:8788
  (falls back to Replay when no local API is running).
- Live API locally, eval, deploy: see README.md. Simulated EHR: `ehr/rebuild.sh` (ehr/README.md).

## Design principles to keep

- The model decides relevance; **code checks every fact** against its cited sources (and every
  quote against its note). Never let the model calculate or write an uncited fact.
- **Clinical judgement goes in prompts, not code.** Hard-coded checks over names or wording
  will fail on messy real charts (brand names, abbreviations, notes, outside records); a model
  with good instructions understands them. Code keeps provenance, arithmetic and safety lists
  that fail safe (flag what is not known harmless); a second model pass reviews what the
  history says. Before adding a pattern over clinical text, write a prompt line instead.
- The history is terse, as a radiologist dictates it: standard abbreviations (PE, CKD, s/p),
  each thing said once, usually 15 to 30 words.
- Social history is part of the history: tobacco, alcohol and drug use, occupation and
  exposures go in when they bear on the exam.
- The history says only what changes how the exam is read (HISTORY_SYSTEM): kidney function,
  gaps and routine labs stay in the briefing unless the radiologist steers for them.
- The radiologist's own text is never overwritten: HxSnap never changes an open report. The
  history goes to the dictation system on its own and the radiologist signs it there (no
  approval step in HxSnap); steering changes emphasis, never the checks.

## Current work (keep this short and current)

- Tuning the history against the battery (eval/battery-*/report.md); branch `nick/ehr-hapi`.
- Model connections (Anthropic and OpenAI) on branch `gbenga/connections`; accounts, own keys,
  workspaces and onboarding are live (#36 to #41). OpenAI is less tested than Claude Sonnet 5.5.
