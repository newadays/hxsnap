# Evaluation reports

Newest first. All on synthetic data. How each is made: [README](../README.md#evaluation).

| Report | What it measures |
|---|---|
| [showcase-2026-12-02.md](showcase-2026-12-02.md) | The eight showcase patients (fragmented charts across systems) against their answer keys, prompt 2026-12-02.11: 7 of 8 pass, none withheld. |
| [battery-2026-12-02/report.md](battery-2026-12-02/report.md) | The battery on the busier charts (prior imaging, notes and scans on every first-screen study, a prompt-injection test patient): three rounds of fixes, judge 4.13 → 4.27, noise 25% → 13%, 43/43 scenario keys. The current measure. |
| [battery-2026-11-30/report.md](battery-2026-11-30/report.md) | The history battery: every order on the simulated EHR, many rounds, scored by code against the history spec and by a judge model; scenario keys, steering, stability. |
| [scenarios-2026-11-30.md](scenarios-2026-11-30.md) | The 16 scenario patients against their answer keys, before the history spec (prompt 2026-11-30.5). |
| [results-2026-11-28.md](results-2026-11-28.md) | Facts in the briefing against draft fixtures for the 30 prototype orders (`npm run eval`). Earlier design: kept for the record. |
| [results-2026-11-27.md](results-2026-11-27.md) | The same, first run. |
