# ehr: the simulated EHR

HAPI FHIR R4 on Postgres in Docker, loaded with a Synthea cohort. **Synthetic data only.**
Plan and status: [docs/integration/simulated-ehr.md](../docs/integration/simulated-ehr.md).

## Rebuild with one command

On the Proxmox machine (Ubuntu 24.04+ or Debian 12+), from the repository root:

```bash
ehr/rebuild.sh -p 100            # install, start HAPI, generate 100 patients, load, measure
ehr/rebuild.sh -p 1000 -s 2026   # a bigger cohort (same seed: the first patients differ, see below)
ehr/rebuild.sh -p 100 --reset    # delete the HAPI database first
```

It is safe to run again: tools already installed, `ehr/.env`, generated cohorts and loaded
patients are all reused. HAPI is at http://127.0.0.1:8080/fhir. Snapshot the machine after
each good load.

**Reaching it from outside.** By default HAPI listens on localhost only. On the Proxmox
machine a reverse proxy on the LAN fronts it, so `ehr/.env` there sets `HAPI_BIND=0.0.0.0`
and `HAPI_PUBLIC_URL` to the URL the proxy serves (HAPI uses it for paging links). HAPI has no
authentication of its own: put auth (Cloudflare Access or an API key) on the proxy. Docker's
published ports bypass ufw, so `scripts/firewall.sh` allows only the sources in
`HAPI_ALLOW_FROM` (the proxy's IP) through Docker's `DOCKER-USER` chain, and a systemd unit
re-applies that at boot.
Postgres is never published. After changing `.env`, run `docker compose up -d` in `ehr/`.

Synthea is reproducible for a given jar, seed, reference date and population size. A
different `-p` gives a different cohort, not a superset.

## Files

- `compose.yaml`: Postgres 17.6 and `hapiproject/hapi:v8.12.0-2`, both pinned.
- `synthea.properties`: Synthea overrides (FHIR R4 transaction bundles, hospital and
  practitioner bundles, last 10 years of history, no CSV/CCDA/text).
- `rebuild.sh`: runs the steps below in order.
- `scripts/setup-host.sh`: apt installs Docker, the compose plugin and Java 21; downloads
  Synthea v4.0.0 to `.cache/` and checks its SHA-256.
- `scripts/setup-env.sh`: writes `ehr/.env` (gitignored) once, with a random Postgres
  password and the HAPI heap and Postgres memory settings.
- `scripts/generate.sh [population] [seed]`: Synthea, Massachusetts, reference date
  2026-11-27 (the demo's study date), into `.cache/synthea-p<N>-s<seed>/fhir`.
- `scripts/load.py <fhir folder>`: hospitals and practitioners first, then patient bundles
  in parallel (`--workers`, default 4). Skips patients already in HAPI; exits non-zero if any
  bundle failed.
- `scripts/firewall.sh [--install]`: lets only `HAPI_ALLOW_FROM` reach HAPI's port from the
  network; `--install` adds the boot-time systemd unit.
- `scripts/measure.sh [fhir folder]`: resource counts, database and table sizes, disk use.

`.cache/` (the jar and cohorts, hundreds of MB) and `.env` are gitignored.

## Notes

- Synthea needs a UTF-8 locale or it silently drops patients with accented names;
  `generate.sh` sets `LC_ALL=C.UTF-8` and fails if Synthea logs an exception.
- The machine in use is an unprivileged Proxmox LXC container, not a VM. Docker runs in it
  as is. If it stops working after a Proxmox upgrade, on the host:
  `pct set <ctid> --features nesting=1,keyctl=1 && pct reboot <ctid>`.
