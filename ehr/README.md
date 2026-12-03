# ehr: the simulated EHR

HAPI FHIR R4 on Postgres in Docker, loaded with a Synthea cohort and a day of imaging orders,
with the HxSnap page and API running on top of it. **Synthetic data only.**
Plan and status: [docs/integration/simulated-ehr.md](../docs/integration/simulated-ehr.md).
Handing it to another AI agent: [HANDOFF.md](HANDOFF.md).

```
browser → reverse proxy (login) → :8787 HxSnap page + API (wrangler dev) → :8080 HAPI FHIR → Postgres
                                   reachable from the proxy only           reachable from the LAN only
```

## Rebuild with one command

On the Proxmox machine (Ubuntu 24.04+ or Debian 12+), from the repository root:

```bash
ehr/rebuild.sh                    # 1,000 patients, 60 orders on 2026-11-27, HxSnap on :8787
ehr/rebuild.sh -p 100 --reset     # a small cohort, from an empty database
ehr/rebuild.sh -n 90              # more orders on the worklist (at most 99)
```

It installs the tools, starts HAPI, generates the cohort, loads it, writes the orders, starts
HxSnap and reports disk use. It is safe to run again: tools, `ehr/.env`, generated cohorts and
loaded patients are reused, and the day's orders are replaced. Snapshot the machine after each
good load. The 1,000-patient build takes about 30 minutes, almost all of it loading.

Synthea is reproducible for a given jar, seed, reference date and population size. A
different `-p` gives a different cohort, not a superset.

**The Claude API key.** HxSnap needs it to write histories: copy `worker/.dev.vars.example` to
`worker/.dev.vars` (gitignored) and fill in `ANTHROPIC_API_KEY`, then
`systemctl restart hxsnap-app`. Without it the page and charts load, but runs fail.

## Who can reach what

Settings live in `ehr/.env` (gitignored, made once by `scripts/setup-env.sh`); after changing
it, run `docker compose up -d` in `ehr/` (HAPI) and `scripts/firewall.sh` (rules).

- **HxSnap, port 8787** (`HXSNAP_PORT`): the page and its API, served by `wrangler dev` from
  `worker/` with the page from `public/` as static assets. Point the reverse proxy here and put
  its login in front. With `HXSNAP_ALLOW_FROM` (the proxy's IP) set it listens on every
  interface and the firewall admits only the proxy and localhost; left empty, it listens on
  localhost only, so a fresh setup never exposes the API (its runs spend the Claude key).
  HxSnap asks everyone to sign in as well (`rad` / `demo`, `admin` / `demo` while neither
  `RAD_PASSWORD` nor `ADMIN_PASSWORD` is set, an account of one's own, or the simulated single
  sign-on). Only callers on this machine itself, with no proxy headers, skip it: the
  interface engine and the FHIRcast hub. `scripts/app.sh` sets `TRUST_PROXY=1`, so sign-in
  redirects and emailed links use the proxy's `X-Forwarded-Host`; the proxy should send it.
  It also sets `SHARED_WORKSPACE=1`: one hospital, one worklist, so everyone sees and steers
  the same histories, which the interface engine sends on. Signed-in users still bring their
  own Claude API key (Settings); the platform key in `worker/.dev.vars` pays only for the
  interface engine's own runs.
- **HAPI, port 8080** (`HAPI_PORT`): LAN only. `HAPI_BIND=0.0.0.0` publishes it beyond
  localhost, `HAPI_ALLOW_FROM` (the LAN's CIDR) limits who gets in, and `HAPI_PUBLIC_URL` is the
  address HAPI writes into paging links. HAPI has no authentication of its own, so it is never
  put on the internet; HxSnap reaches it on localhost.
- **Postgres**: never published.

Docker's published ports bypass ufw, so `scripts/firewall.sh` writes HAPI's rules to Docker's
`DOCKER-USER` chain and HxSnap's to `INPUT`. A systemd unit re-applies both at boot.

## How HxSnap reads the EHR

With `FHIR_BASE_URL` set, the Worker (`worker/src/fhirserver.ts`) reads records with FHIR
searches instead of R2 (`Condition?patient=…`, every page; counts with `_summary=count`), so the
record shaping, rules and verification are unchanged. The worklist is the day's
`ServiceRequest`s with an accession; `worker/src/data/exams.json` maps each orderable code to
an exam profile. The page's `/data.js` is built by the API from the same orders, and the page
runs Live only (there is nothing recorded to replay) against the API on its own origin. The
deployed prototype is unaffected: it has no `FHIR_BASE_URL`.

## HxSnap follows the open study (FHIRcast)

`fhircast/hub.mjs` (the `hxsnap-fhircast` service, 127.0.0.1:8792) is the reading room's
FHIRcast hub; HxSnap's API passes `/api/hub` through to it, WebSockets included. Opening a
report in the simulated dictation system (`/powerscribe.html`) publishes
`DiagnosticReport-open`, and HxSnap's page, open in another window, switches to that study
and its steering panel. A study that is not on the page's worklist yet (a new order) is waited
for, up to a minute, unless another study opens first. Closing the report returns HxSnap to the
worklist, so the closed patient is not left on screen to be steered by mistake. The page follows
only in the workspace (the landing and sign-in pages stay put). `GET /api/hub/status` shows who
is subscribed; `node ehr/fhircast/check.mjs [api]` checks the hub end to end (subscribe, opens,
a close) on a private topic. The page's behaviour was checked in a headless browser with the
simulated PowerScribe driving it (2026-12-01). Without FHIRcast a PACS can open
`/launch?accession=...` instead. Away from this machine (hxsnap.pages.dev), the API serves its own hub
(`worker/src/hub.ts`, a Durable Object), with a topic per browser (`public/room.js`). Details: docs/integration/pacs-integration.md.

## Histories into the report, automatically

`interface/engine.mjs` (the `hxsnap-interface` service) runs HxSnap on each new order and sends
the verified history to PowerScribe's `{History}` merge field (HL7 ORM^O01 over MLLP) and to
Dragon Copilot (a pre-draft), here to simulated ends on localhost. There is no approval step:
the radiologist steers in HxSnap if they want a different emphasis, and each new version is
sent again. Open `/powerscribe.html` on
HxSnap's URL to see the report templates fill. Method and hospital steps:
[docs/integration/automatic-delivery.md](../docs/integration/automatic-delivery.md).

## Scanned documents (OCR, pgvector)

`docindex/` (the `docindex` and `vecdb` services in `compose.yaml`, localhost only) indexes
scanned DocumentReferences: Tesseract OCR per page (Claude's vision re-reads poor pages when
`OCR_FALLBACK=claude`), chunks embedded on CPU, PostgreSQL with pgvector, hybrid search.
HxSnap's `read_notes` reads them as OCR text and searches them by meaning (`about`); the
source drawer shows the page beside the text. Render the synthetic scans with
`docker compose run --rm docindex python make_scans.py` before `scenarios.py load`. Design and
findings: [docs/integration/scanned-documents.md](../docs/integration/scanned-documents.md).

## The public demo

hxsnap.pages.dev has no FHIR server or document index, so the deployed API reads a day of this
EHR from R2 instead (`worker/src/demo.ts`): the day's orders (`demo/orders.json`), each
patient's records as the API reads them here, and the scanned documents' OCR text and page
images. Scanned documents are searched by their words there, not by meaning. To refresh it:

```bash
cd worker && node scripts/export-demo.mjs        # writes .cache/demo-cohort.tar.gz (synthetic only)
cd .. && sha256sum .cache/demo-cohort.tar.gz | sed 's|.cache/||' > .cache/demo-cohort.tar.gz.sha256
gh release create demo-cohort-<date> --prerelease .cache/demo-cohort.tar.gz .cache/demo-cohort.tar.gz.sha256
```

Then run **Load demo data** (`.github/workflows/load-demo-data.yml`) from the Actions tab with
that tag; it waits for approval in `production`, uploads to R2, and the API uses the new orders
within a minute. Without `demo/orders.json` in R2 the API keeps its 30 built-in orders.

## Hard test patients

`scenarios.py` adds 42 hand-built patients with tricky histories, each with an order on the
demo day (ACC-8331xx) and an answer key. In twelve of them the history that matters is only in
free text: messy notes (abbreviations, copied-forward text, scanned outside records) and report
text filed from HL7 results. Those notes were written once from a brief by
`worker/scripts/make-notes.mjs` (Claude), reviewed, and are kept in `ehr/notes/`. To load and score: `python3 ehr/scenarios.py load`, then
`python3 ehr/scenarios.py eval --out eval/scenarios-<date>.md` (calls Claude, a few cents each).
For a live demo, **New test order** in HxSnap's sidebar (or
`python3 ehr/scenarios.py demo-order prostate-preop-psa`) places a new order (ACC-8332nn) for a
scenario patient: the page opens it as it reaches the worklist, and the history reaches the
dictation system in about 20-30 s. The page goes through HxSnap's API to the interface engine,
which runs `scenarios.py`; at most 99 demo orders a day.

**Daily model budget.** Runs, rewrites, questions and demo orders spend the Claude API key, so
the API meters each day's spend (UTC) and stops calling the model at `HXSNAP_DAILY_BUDGET`
dollars (default 10, in `ehr/.env`; about 300 runs). Stored histories are still shown past it.
`GET /api/budget` shows the day's spend.
`demo-reset` removes the demo orders and what the simulated ends received for them. The
recorded demo video: demo-video/README.md.

`python3 ehr/scenarios.py feedback` prints what radiologists marked wrong or missing in HxSnap
as scenario stubs to finish by hand, so each mistake becomes a regression test.

## Files

- `compose.yaml`: Postgres 17.6 and `hapiproject/hapi:v8.12.0-2`, both pinned.
- `synthea.properties`: Synthea overrides (FHIR R4 transaction bundles, hospital and
  practitioner bundles, last 10 years of history, no billing, no CSV/CCDA/text).
- `rebuild.sh`: runs the steps below in order.
- `scripts/setup-host.sh`: apt installs Docker, the compose plugin and Java 21; downloads
  Synthea v4.0.0 to `.cache/` and checks its SHA-256.
- `scripts/setup-env.sh`: writes `ehr/.env` once, with a random Postgres password, ports,
  memory settings and the allowed sources (empty until you fill them in).
- `scripts/generate.sh [population] [seed]`: Synthea, Massachusetts, reference date
  2026-11-27 (the demo's study date), into `.cache/synthea-p<N>-s<seed>/fhir`.
- `scripts/load.py <fhir folder>`: hospitals and practitioners first, then patient bundles
  in parallel (`--workers`, default 4). Resources keep their Synthea ids, so a reload skips
  patients already there; exits non-zero if any bundle failed.
- `scripts/orders.py <fhir folder>`: one day's imaging orders as `ServiceRequest`s, from the
  patients' own conditions (`worker/src/data/exams.json`: exams, ICD-10 reason codes and messy
  indications such as "r/o mets"), plus non-specific ones. `--dry-run` prints the mix.
- `scripts/app.sh [--run]`: installs Node and the Worker's packages, sets up its local
  database and runs it as the `hxsnap-app` systemd service (`--run`: in the foreground), then
  starts the `hxsnap-interface` service.
- `interface/engine.mjs`: the interface engine above.
- `scenarios.py`: the hard test patients above.
- `scripts/firewall.sh [--install]`: the source rules above; `--install` adds the boot unit.
- `scripts/measure.sh [fhir folder]`: resource counts, database and table sizes, disk use.

`.cache/` (the jar, cohorts and HxSnap's local database) and `.env` are gitignored.

## Operating it

- Logs: `journalctl -u hxsnap-app -f` (HxSnap), `journalctl -u hxsnap-interface -f` (deliveries),
  `docker compose logs -f hapi` in `ehr/` (HAPI).
- Restart HxSnap after pulling new code: `systemctl restart hxsnap-app`.
- HxSnap's runs, history versions, deliveries, preferences, feedback and the activity log are in
  `ehr/.cache/app-state`; delete it
  (with the service stopped) to start the day fresh.

## Notes

- Synthea needs a UTF-8 locale or it silently drops patients with accented names;
  `generate.sh` sets `LC_ALL=C.UTF-8` and fails if Synthea logs an exception.
- The machine in use is an unprivileged Proxmox LXC container, not a VM. Docker runs in it
  as is. If it stops working after a Proxmox upgrade, on the host:
  `pct set <ctid> --features nesting=1,keyctl=1 && pct reboot <ctid>`.
- `wrangler dev` is a development server. It is enough for a demo behind a login, not for
  production.
