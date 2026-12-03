<p align="center">
  <img src="docs/media/hxsnap-logo.svg" alt="HxSnap logo" width="120">
</p>

<h1 align="center">HxSnap</h1>

<p align="center">
  <b>The right history for the right exam, in the report before the radiologist opens the study.</b><br>
  HxSnap reads the patient's chart when a radiology study is ordered and writes a short Clinical
  History for the report, every fact cited to the record it came from.
</p>

<p align="center">
  <a href="https://hackathon.rsna.org"><img src="https://img.shields.io/badge/RSNA_Hackathon-2026-1F4E8C?style=for-the-badge" alt="RSNA Hackathon 2026"></a>
  <a href="mailto:hello@heliodx.com"><img src="https://img.shields.io/badge/Contact_Us-hello%40heliodx.com-5B3FA0?style=for-the-badge" alt="Contact us: hello@heliodx.com"></a>
  <a href="https://hxsnap.pages.dev"><img src="https://img.shields.io/badge/Demo_App-hxsnap.pages.dev-2E7D32?style=for-the-badge" alt="Demo app: hxsnap.pages.dev"></a>
</p>

<p align="center">
  <img src="docs/media/rsna-hackathon-2026-finalist.svg" alt="RSNA Hackathon 2026 Finalist" width="300">
</p>

<p align="center">Designed and developed by: @Gbenga Awodokun, @Shritik Devkota, @Nickolas Goranov, @Mahnoor Baig</p>

> [!WARNING]
> **Synthetic data only. Not for clinical use.**
>
> Every patient, value and note here is invented ([Synthea](https://github.com/synthetichealth/synthea)
> or hand-built test patients). HxSnap is a research prototype, not a medical device, and has not
> been clinically validated. Never put real patient data (PHI) into the app, its API, or any
> issue, pull request or test fixture.

## What it does

Imaging orders often say little ("abd pain", "Malignancy"), while the history that changes how
the study is read sits somewhere in the chart: notes, old reports, labs and faxes from other
hospitals. When an order arrives, HxSnap reads the patient's record with Claude (Sonnet 5.5),
keeps what matters for this exam, checks every fact against its source, and puts a short
Clinical History in the report. For a fall with a subdural, transferred from another hospital:

> 81-year-old man w/ dementia, AF on apixaban (last dose Nov 26), HTN, unwitnessed fall, GCS 14.
> Outside CT: 7 mm acute right frontoparietal SDH, 3 mm midline shift; reversal deferred.
> Evaluate for SDH expansion or new hemorrhage.

The apixaban came from the faxed transfer packet; our own ED note said "aspirin, no
anticoagulants", and HxSnap flags the conflict.

- **Already in the report.** The history goes to PowerScribe One's `{History}` field and to
  Dragon Copilot before the study is opened. The radiologist reviews and signs it there.
  HxSnap never changes an open report.
- **Every fact has a source.** Each line links to the note, report or scanned page it came from,
  with the cited words highlighted. Code checks every quote, date and number against its source,
  and a separate review pass checks what the history says. A history that can't be verified is
  withheld, never guessed.
- **Scanned and faxed records.** Image-only pages are read by OCR (Tesseract, with a vision
  model for poor pages) and searched by meaning and keyword, so outside faxes count too.
- **Prior imaging.** Earlier studies come from radiology reports, faxed outside reports, and
  studies only mentioned in notes. HxSnap never writes the report's COMPARISON.
- **Ask or steer.** "When was the last PSA?" is answered from the verified facts. "Lead with
  the surgical history" rewrites it. Steering changes emphasis, never the checks.
- **Set up per radiologist.** Anyone can create an account (confirmed by email), or sign in
  with single sign-on, and picks a subspecialty, a writing style and quick questions. Each
  brings their own Anthropic or OpenAI API key and picks the model, and what they change is
  theirs. Administrators edit the
  prompts (each save is a version) and the model.

The model decides what is relevant; code checks every fact. Details: [docs/design.md](docs/design.md).

## Why it matters

Published studies on the problem HxSnap works on (summarized by the team; see the papers for
methods and limits):

- **A ready history saves time.** Finding the clinical history took 2.03 minutes on average
  without a boxed history and 0.57 minutes with one (p < 0.0001), about 4 times faster
  (Shafique et al., *Journal of Digital Imaging*, 2023).
- **Reaching the chart is slow, so it's often skipped.** Before EMR integration in PACS, opening
  the chart took 52 seconds and radiologists opened it for 36.7% of studies; after, 6 seconds
  and 44.9% (Mongan & Avrin, *Journal of Digital Imaging*, 2018).
- **Radiologists prefer histories written by language models.** In a 20-radiologist reader study,
  model-written indications were rated more comprehensive and factual than the referring
  clinicians' (Serapio et al., *Radiology*, 2026). LLM-generated histories were "more complete
  and were preferred by radiologists for imaging interpretation and perceived safety" than the
  original requisitions (Bhayana et al., *Radiology*, 2025).
- **The workflow is click-heavy before the history comes up.** Opening a CT study took
  52.4 seconds and 9.5 clicks in a PACS-driven workflow, against 17.3 seconds and 4.8 clicks
  after moving to an EHR-driven one (Wildman-Tobriner et al., *Academic Radiology*, 2020).

HxSnap aims at all of these: the history is already in the report, with every fact cited, and
the chart is one click away when the radiologist wants to check.

## Disclaimer

This demonstration is for illustrative purposes only and does not represent a finished or
approved product. It is not representative of compliance to any regulations or standards for
quality, safety or efficacy. Any real-world application would require additional development,
training, and adaptation. The experience highlighted in this demo shows HxSnap's baseline
capability for the displayed task and is intended to help developers and users explore possible
applications and inspire further development. Performance may vary based on the AI model used.
Hosting resources may not be available.

## Try it

- **Video:** [HxSnap in 90 seconds](https://hxsnap.pages.dev/video) (no sign-in).
- **Public prototype:** https://hxsnap.pages.dev, a day in a simulated reading room with 111
  studies. **Create an account** (a user name and password, confirmed by a link sent to your
  email); your first sign-in opens a short tour: the video, **connecting a model** (your own
  Anthropic or OpenAI API key and the model it runs; new histories are written with it, about
  $0.17 each with Claude Sonnet 5.5, and the histories already written cost nothing), and
  trying a study. Then **Try the reading room**:
  the dictation system and HxSnap side by side on one page. Open a study in the dictation
  system and HxSnap follows it. With no interface engine there, the dictation system takes its
  orders from HxSnap's worklist. What you change (steers, rewrites) stays in your own workspace.
- **Full simulated reading room:** a FHIR server with a Synthea cohort, HxSnap live on Claude,
  an HL7 interface engine, a simulated PowerScribe and a FHIRcast hub, on one machine. One
  command rebuilds it: [ehr/README.md](ehr/README.md). Place a **New test order** for one of the
  hard test cases and watch the history reach the report in about 20 seconds.

After sign-in, the home page leads to:

- **Try the reading room** (`demo.html`): the dictation system and HxSnap on one page.
- **HxSnap widget**, in its own small window: the study open in the dictation system or PACS (or,
  with none open, one you pick from today's worklist), with its history, sources, conflicts,
  gaps and the technologist's safety notes. It also runs as a PACS panel.
- **Chart detail**: the worklist, and for each study every fact with its source, prior imaging,
  the documents read, versions and the activity log. Press `?` for shortcuts.
- **Dictation**: the simulated PowerScribe, where the history arrives.
- **Settings**: your style, quick questions and subspecialty; the admin console.

In the widget and Chart detail, a line ending in "?" asks the chart; anything else rewrites the history. New here?
**[How to use HxSnap](public/help.html)** (Help in the widget, or the account menu) explains the
widget, following the reading session (FHIRcast) and steering, with a diagram.

**Showcase patients** (first in each priority group, ACC-833144 to 833151): eight complicated charts spread
across systems, such as rectal cancer treated at three places with a rising CEA and a liver
lesion nobody followed up, a subdural where our ED note says aspirin but the faxed nursing-home
list says apixaban, and MS on natalizumab where the PML risk is only in a faxed lab report.

## Run it locally

Needs Node.js 22.12 or later.

```bash
cd worker
npm ci
cp .dev.vars.example .dev.vars     # put your Claude API key here
npm test                           # uses a fake model: no key, no cost
npm run typecheck
```

- **Page only**, with recorded results: `python3 -m http.server 8788 --directory public`.
- **API only**: `npx wrangler d1 migrations apply hxsnap --local`, then once
  `(cd .. && sh data-pipeline/upload_r2.sh fhir --local)`, then `npx wrangler dev < /dev/null`.
- **Everything**: `ehr/rebuild.sh` ([ehr/README.md](ehr/README.md)).
- **Accounts locally:** with no Resend key, sign-up and password reset on `localhost` answer
  with the link instead of emailing it ("Local development: open the link"). The shared `rad` /
  `demo` and `admin` / `demo` accounts work while no shared password is set.

## How it is tested

All on synthetic data:

1. **Unit and API tests** (`worker/test/`, run in CI) against a scripted fake model.
2. **Scenario patients** (`python3 ehr/scenarios.py eval`): 59 hand-built patients, each with an
   answer key: 51 traps, such as results from before surgery, outdated kidney function, two
   primary cancers or a prompt injection hidden in a note, and the 8 showcase patients
   ([report](eval/showcase-2026-12-02.md): 7 of 8 pass).
3. **The battery** (`ehr/scripts/battery.sh --rounds 1 --budget 15`): every order, run again and
   again. Code checks each history against the rules, and a judge model scores it from 1 to 5 as
   a radiologist would. It stops at the budget and records nothing.

**Latest battery** ([report](eval/battery-2026-12-02/report.md)): on deliberately busy charts,
three rounds of fixes raised the judge's mean from 4.13 to 4.27, cut histories with unneeded
detail from 25% to 13%, passed all 43 answer keys, and found 82% of prior studies of the same
body region. All reports: [eval/](eval/).

## Status and limits

A working prototype on a simulated EHR, built for the RSNA 2026 hackathon. Not done yet:

- real charts instead of Synthea;
- a real PowerScribe, Dragon Copilot or PACS (all simulated, following the published formats);
- SMART on FHIR launch from the EHR (HxSnap reads FHIR R4 with its own read-only tools);
- images: HxSnap reads records and reports, not pixels, and uses no DICOM;
- a real identity provider (single sign-on is standard OpenID Connect, tested only against a
  simulated one) and FHIRcast authorization;
- review of the prompts and the judge by a panel of radiologists.

Anyone can create an account (confirmed by email) and brings their own Anthropic or OpenAI API
key. The prompts were tuned and tested on Claude Sonnet 5.5; other models go through the same
fact checks but are less tested. The
shared `rad` and `admin` accounts take `demo` only in local development, where no password is set.
An account keeps its email, a hash of its password, its key (encrypted) and its own workspace;
Settings, Your account deletes all of it. Patients stay synthetic.

**Security:** reviewed against OWASP ASVS 5.0, the OWASP Top 10 for web and LLM apps, and the
HIPAA technical safeguards. It is a self-assessment, not a certification, and lists what real
data would need first: [docs/security-review.md](docs/security-review.md).

More: [integration research](docs/integration/README.md),
[scanned documents](docs/integration/scanned-documents.md).

## Deploy

- **Page:** Cloudflare Pages deploys `public/` on every push to `main`. Other branches get
  preview URLs, so work on a branch and open a pull request. Pages takes files up to 25 MB, so
  keep media in `public/media/` small (the pitch video is an 8 MB H.264 MP4).
- **API:** the Deploy API workflow runs when a merge to `main` changes the Worker, after
  approval in the `production` environment. By hand:
  `cd worker && npx wrangler d1 migrations apply hxsnap --remote && npm run deploy`.
- **Secrets** are Worker secrets, never in the repository:
  - `ANTHROPIC_API_KEY`, the platform's key, used only by the machine itself (the simulated
    EHR's interface engine and scripts); signed-in users bring their own;
  - `KEY_ENCRYPTION_KEY` (`openssl rand -base64 32`), which encrypts the users' keys;
  - `RESEND_API_KEY` and `EMAIL_FROM` (a sender on a domain verified with Resend) for the
    sign-up and password emails; `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET` for the check
    that a person is signing up (it runs only once both are set); `ADMIN_EMAILS`, the verified
    emails that are administrators;
  - `RAD_PASSWORD` and `ADMIN_PASSWORD` for the shared accounts, which take `demo` only where
    neither is set (local development);
  - for real single sign-on: `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, plus
    `OIDC_ADMIN_GROUP` or `OIDC_ADMIN_EMAILS` and `OIDC_NAME`. Register the redirect URI
    `<API origin>/api/auth/sso/callback`.

## Pull requests

- **CI** runs the tests, the type check and a parse check of every script.
- **Claude review** checks pull requests from collaborators against [CLAUDE.md](CLAUDE.md). It
  comments, fixes clear-cut problems on the branch, flags changes that need the owner's sign-off,
  and never merges. Add the `claude-review` label to run it on any other pull request. It needs
  the Claude GitHub App and the `CLAUDE_CODE_OAUTH_TOKEN` secret (`claude setup-token`).
