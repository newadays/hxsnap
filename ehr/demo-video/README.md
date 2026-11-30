# Demo video

Records the two-minute HxSnap demo from the live simulated EHR: a new order arrives, HxSnap
reads the chart, the history lands in the simulated PowerScribe `{History}` field and a Dragon
Copilot pre-draft, then sources, steering, the open-report notice, ask-the-chart and what was
sent. `stage.html` holds both apps in frames with the captions, cursor and title cards on top;
`record.js` drives them with Playwright and captures 1920x1080 frames; `build.js` speeds up the
waits (the ▶▶ badge shows it on screen) and writes `ehr/.cache/demo-video/hxsnap-demo.mp4`.

On the EHR machine (needs Node, ffmpeg and Playwright's Chromium):

```
npm i --prefix /tmp/pw playwright@1.49.1 && npx --prefix /tmp/pw playwright install --with-deps chromium
python3 ehr/scenarios.py demo-reset
python3 -m http.server 8791 --bind 127.0.0.1 --directory ehr/demo-video &
NODE_PATH=/tmp/pw/node_modules node ehr/demo-video/record.js && node ehr/demo-video/build.js
```

Each take places a real demo order (`scenarios.py demo-order prostate-preop-psa`) and calls
Claude for the run, the steered rewrite and the question: a few cents. The numbers on the
closing card are measured (order to report) or come from the eval and schema checks of
2026-11-30; update them when those change.
