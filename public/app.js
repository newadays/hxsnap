/* HxSnap demo. Patients and records come from Synthea (FHIR R4); imaging orders are added for the demo.
   The agent works in the background: its steps are recorded in the activity log, not shown while it runs.
   Two modes, switched above the accession list:
   - Live (default): the agent runs on the HxSnap API (a Cloudflare Worker calling Claude); its events
     stream in, and drafts, approvals and the activity log are stored by the API.
   - Replay: results computed over the Synthea records ahead of time (data.js), kept in sessionStorage.
   Replay is also the automatic fallback when the API cannot be reached, so the demo never breaks.
   Served by the simulated EHR (ehr/), data.js comes from the API (D.ehr is set): the day's orders
   from its FHIR server, Live only (nothing is recorded to replay), and the API on this page's origin. */
(function () {
'use strict';

var D = window.HX_DATA;
var app = document.getElementById('app');
var drawerRoot = document.getElementById('drawerRoot');
var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- state ---------- */
function load(k, dflt) { try { var v = sessionStorage.getItem('hx4.' + k); return v ? JSON.parse(v) : dflt; } catch (e) { return dflt; } }
var REPLAY_ONLY = { done: 1, drafts: 1, appr: 1, audit: 1, report: 1 }; // Live mode keeps these in the API instead
function save(k, v) { if (REPLAY_ONLY[k] && S.mode === 'live') return; try { sessionStorage.setItem('hx4.' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable: keep in memory */ } }
/* Each mode has its own study state; S.done, S.drafts, S.appr, S.audit and S.report point at the current one. */
var STORE = {
  replay: { done: load('done', {}), drafts: load('drafts', {}), appr: load('appr', {}), audit: load('audit', {}), report: load('report', {}) },
  live: { done: {}, drafts: {}, appr: {}, audit: {}, report: {} }
};
var S = {
  user: load('user', null),
  done: null,                   // acc -> true once HxSnap has finished reading the chart
  drafts: null,                 // acc -> {text, origin, kept}
  appr: null,                   // acc -> {by, at}
  audit: null,                  // acc -> [{t, actor, to, action, stage, detail}] (Replay; Live reads the API)
  report: null,                 // acc -> {findings, impression, touched}
  cur: load('cur', null), back: null, // back: where Sign in returns to
  mode: load('mode', 'live'),   // 'live' (the HxSnap API) or 'replay' (data.js)
  fallback: null,               // why Live fell back to Replay, if it did
  liveStatus: {}                // acc -> status from GET /api/worklist
};
var RUNNING = {}; // Replay: acc -> timer while HxSnap reads the chart
var LR = {};      // Live: acc -> {loading, done, error, briefing, elsewhere, got, stages} for its run
var L = {};       // Live: acc -> an object shaped like a data.js exam, filled from the run's events
function useMode(m, remember) {
  S.mode = m; if (remember !== false) save('mode', m); // a fallback to Replay is not the user's choice
  var st = STORE[m]; S.done = st.done; S.drafts = st.drafts; S.appr = st.appr; S.audit = st.audit; S.report = st.report;
}
useMode(S.mode === 'replay' && !D.ehr ? 'replay' : 'live');
function live() { return S.mode === 'live'; }
function running(acc) { return live() ? !!(LR[acc] && !LR[acc].done) : !!RUNNING[acc]; }
/* ---------- helpers ---------- */
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function $(sel, root) { return (root || document).querySelector(sel); }
function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fdate(iso) { if (!iso) return 'date not documented'; var p = iso.split('-'); return MONTHS[+p[1] - 1] + ' ' + (+p[2]) + ', ' + p[0]; }
function fmy(iso) { if (!iso) return ''; var p = iso.split('-'); return MONTHS[+p[1] - 1] + ' ' + p[0]; }
function initials(n) { return String(n || '?').trim().split(/\s+/).map(function (w) { return w[0]; }).slice(0, 2).join('').toUpperCase(); }
function patient(id) { return D.patients.filter(function (p) { return p.id === id; })[0]; }
function recorded(acc) { return D.exams.filter(function (e) { return e.acc === acc; })[0]; }
function exam(acc) { return live() && L[acc] ? L[acc] : recorded(acc); }
function sexShort(p) { return p.sex === 'female' ? 'F' : 'M'; }
function avatarColor(id) { return ['#2462D8', '#0E7C86', '#7A4CC2', '#B4322A', '#D9650B'][(+String(id).replace(/\D/g, '') || 1) % 5]; }
function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
function clinicianName() { return S.user ? S.user.name : 'Guest'; }

/* ---------- the HxSnap API (Live mode) ---------- */
var API_BASE = D.ehr ? '' : /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? 'http://localhost:8787' : 'https://hxsnap-api.workhelio.workers.dev';
var LIVE_DOWN = D.ehr ? 'The HxSnap API could not be reached.' : 'The live HxSnap API could not be reached, so this session is replaying recorded results.';
function api(method, path, body) {
  return fetch(API_BASE + path, { method: method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
    .then(function (r) {
      if (r.ok) return r.json();
      return r.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.message || j.error || ('HTTP ' + r.status)); });
    });
}
function fallBack(why) {
  if (!live()) return;
  var shown = S.fallback;
  S.fallback = why;
  if (D.ehr) { if (!shown) render(); return; } // nothing recorded to replay: say so once and stay Live
  useMode('replay', false);
  render();
}
/* The API must answer the worklist route; anything else (offline, not deployed, error) means Replay. */
function checkLive() {
  return api('GET', '/api/worklist').then(function (w) {
    w.orders.forEach(function (o) { S.liveStatus[o.acc] = o.status; });
    refreshList();
  }).catch(function () { fallBack(LIVE_DOWN); });
}
function notice() {
  if (!S.fallback || (live() && !D.ehr)) return '';
  return '<div class="notice" role="status">' + IC.alert + '<span>' + esc(S.fallback) + '</span><button type="button" class="btn small" data-act="mode-live">' + (D.ehr ? 'Try again' : 'Try Live again') + '</button></div>';
}
function modeSwitch() {
  if (D.ehr) return '<span class="note" title="Orders and records from the simulated EHR\u2019s FHIR server">Simulated EHR</span>';
  return '<div class="modesw" role="group" aria-label="How HxSnap runs">' +
    '<button type="button" data-act="mode-live" aria-pressed="' + live() + '" title="Run HxSnap live on the HxSnap API">Live</button>' +
    '<button type="button" data-act="mode-replay" aria-pressed="' + !live() + '" title="Replay recorded results; no model calls">Replay</button></div>';
}

/* ---------- icons (drawn for this demo) ---------- */
var LOGO = '<svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true"><rect x="1" y="1" width="30" height="30" rx="9" fill="#2462D8"/><path d="M9 9v14M23 9v14M9 16h14" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/><circle cx="23" cy="9" r="3" fill="#FDEFE2" stroke="#2462D8" stroke-width="1.5"/></svg>';
function sized(svg, px) { return svg.replace(/width="\d+" height="\d+"/, 'width="' + px + '" height="' + px + '"'); }
var IC = {
  agent: '<svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true"><g fill="none" stroke-width="2.4" stroke-linejoin="round"><path d="M20 5l6 6-6 6-6-6z" stroke="#2462D8"/><path d="M29 14l6 6-6 6-6-6z" stroke="#2462D8"/><path d="M11 14l6 6-6 6-6-6z" stroke="#7EA6EE"/><path d="M20 23l6 6-6 6-6-6z" stroke="#7EA6EE"/></g><circle cx="20" cy="20" r="2.6" fill="#2462D8"/></svg>',
  model: '<svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true"><path d="M20 4c1.6 8 4 10.4 12 12-8 1.6-10.4 4-12 12-1.6-8-4-10.4-12-12 8-1.6 10.4-4 12-12z" fill="#E8F0FD" stroke="#2462D8" stroke-width="2.2" stroke-linejoin="round"/><path d="M31 25c.6 3 1.6 4 4.6 4.6-3 .6-4 1.6-4.6 4.6-.6-3-1.6-4-4.6-4.6 3-.6 4-1.6 4.6-4.6z" fill="#7EA6EE"/></svg>',
  ehr: '<svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true"><ellipse cx="20" cy="9" rx="12" ry="4.5" fill="#FDEFE2" stroke="#D9650B" stroke-width="2.2"/><path d="M8 9v20c0 2.5 5.4 4.5 12 4.5s12-2 12-4.5V9" fill="none" stroke="#D9650B" stroke-width="2.2"/><path d="M8 19c0 2.5 5.4 4.5 12 4.5s12-2 12-4.5" fill="none" stroke="#D9650B" stroke-width="2.2"/><path d="M20 25.5v6M17 28.5h6" stroke="#D9650B" stroke-width="2.2" stroke-linecap="round"/></svg>',
  doc: '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/></svg>',
  filter: '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5h18l-7 8v6l-4-2v-4z"/></svg>',
  check: '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12l5 5L20 6"/></svg>',
  alert: '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/></svg>',
  mic: '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  close: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'
};

function foot() {
  return '<footer class="foot"><div class="wrap">HxSnap demo. Patients and records generated by Synthea (FHIR R4); imaging orders added for the demo. ' +
    (live() ? 'HxSnap works in the background, live on the HxSnap API, which calls Claude over those records. ' : 'HxSnap works in the background; its results are computed over those records ahead of time, not by a live model. ') + 'Not for clinical use.</div></footer>';
}

/* ---------- views ---------- */
function viewHome() {
  return bar() + '<main class="wrap">' +
    '<section class="hero"><div>' +
      '<p class="eyebrow">Radiology workflow agent</p>' +
      '<h1 style="margin-top:10px">The right history for the right exam.</h1>' +
      '<p class="lead">When a study opens, HxSnap reads the chart, keeps only what matters for that exam, and writes a report-ready clinical history you can check line by line.</p>' +
      '<div class="cta"><a class="btn primary" href="#reading">Start the demo</a><a class="btn" href="#how">How the agent works</a></div>' +
    '</div>' +
    '<div class="card flowcard" aria-label="What happens when a study opens"><div class="flow">' +
      flowRow('#E8F0FD', IC.doc, 'Accession opens in PACS', 'CT chest with IV contrast. Indication on the order: “Malignancy”.') +
      '<div class="flow-line"></div>' +
      flowRow('#FDEFE2', sized(IC.ehr, 22), 'Agent searches the EHR', 'Conditions, labs, procedures, medications and notes, filtered for this exam.') +
      '<div class="flow-line"></div>' +
      flowRow('#E4F4EA', IC.check, 'Briefing and Clinical History', 'Every line cites its source. Gaps and conflicts are flagged.') +
    '</div>' + (exam('ACC-260415') ? '<div class="sample"><b>CLINICAL HISTORY · drafted by HxSnap</b>' + esc(exam('ACC-260415').macro) + '</div>' : '') + '</div></section>' +
    '<section class="section"><h2>What radiologists get</h2><p>Orders often say little more than “Abdominal pain” or “Malignancy”. HxSnap fills in the context that changes how you read the study.</p><div class="grid4">' +
      feat(IC.filter, 'Exam-specific context', 'A stroke MRI and a staging CT on the same patient get different histories, labs and safety checks.') +
      feat(IC.doc, 'History in your report', 'One to three sentences in the Clinical History field. Editable, and it never overwrites what you dictate.') +
      feat(IC.check, 'Every fact cited', 'Click any line to open the FHIR record it came from: a condition, a lab, a procedure or a note.') +
      feat(IC.alert, 'Gaps and conflicts flagged', 'Missing staging, disagreeing lab results, or a care status that does not add up, shown rather than resolved.') +
    '</div></section>' +
    '<section class="section" id="how"><h2>How the agent works</h2><p>Four actors: you, the HxSnap agent, a language model, and the EHR’s FHIR store. The demo runs each tool call and hand-off live, or replays a recorded run, and logs every one.</p><div class="steps6">' +
      step6(1, 'Identify the study', 'Accession, modality, anatomy and the indication on the order.') +
      step6(2, 'Retrieve from the EHR', 'Patient manifest, then targeted FHIR queries.') +
      step6(3, 'Filter for the exam', 'Keep what this exam needs; list what was left out.') +
      step6(4, 'Summarize twice', 'A detailed briefing and a short clinical history.') +
      step6(5, 'Integrate', 'Show the briefing beside PACS and fill the report field.') +
      step6(6, 'Verify', 'Check each fact against its source and flag gaps.') +
    '</div></section>' +
    '<section class="section"><h2>The demo</h2><p>' + D.patients.length + ' synthetic patients generated with Synthea, with ' + D.exams.length + ' imaging orders written the way they usually arrive. Open a study from the worklist.</p>' +
    '<div class="cta" style="margin-top:18px"><a class="btn primary" href="#reading">Start the demo</a></div></section>' +
    '</main>' + foot();
}
function flowRow(bg, ic, h, p) { return '<div class="flow-row"><span class="flow-ic" style="background:' + bg + ';color:#2462D8">' + ic + '</span><div><h3>' + esc(h) + '</h3><p>' + esc(p) + '</p></div></div>'; }
function feat(ic, h, p) { return '<div class="card feat"><span class="flow-ic" style="background:var(--blue-soft);color:var(--blue)">' + ic + '</span><h3>' + esc(h) + '</h3><p>' + esc(p) + '</p></div>'; }
function step6(n, h, p) { return '<div class="step6"><span class="n">0' + n + '</span><h3>' + esc(h) + '</h3><p>' + esc(p) + '</p></div>'; }

function viewLogin() {
  return bar() + '<main class="login"><form class="card" id="loginForm" novalidate>' + sized(LOGO, 40) +
    '<h1>Who’s reading today?</h1><p>Signing in is optional. There is no password; your name only labels approvals in this demo session.</p>' +
    '<div class="field"><label for="nm">Your name</label><input class="input" id="nm" autocomplete="name" placeholder="e.g. Dr. John Smith" value="' + esc(S.user ? S.user.name : '') + '"></div>' +
    '<div class="field"><label for="role">Role</label><select class="input" id="role"><option>Radiologist</option><option>Radiology fellow</option><option>Radiology resident</option><option>Referring clinician</option></select></div>' +
    '<p class="err" id="err" role="alert"></p>' +
    '<button class="btn primary" type="submit" style="width:100%;margin-top:4px">Sign in</button></form></main>';
}

function hl(json) {
  var s = esc(JSON.stringify(json, null, 2));
  return s.replace(/(&quot;[^&]*?&quot;)(\s*:)/g, '<span class="k">$1</span>$2')
          .replace(/:\s(&quot;.*?&quot;)/g, ': <span class="s">$1</span>')
          .replace(/:\s(-?\d+\.?\d*)/g, ': <span class="n">$1</span>');
}
function srcChips(refs, fact) {
  if (!refs || !refs.length) return '';
  var groups = {};
  refs.forEach(function (r) { var t = r.split('/')[0]; (groups[t] = groups[t] || []).push(r); });
  var label = { Condition: 'Condition', Observation: 'Lab', Procedure: 'Procedure', MedicationRequest: 'Medication', Encounter: 'Encounter', DocumentReference: 'Note', Device: 'Device' };
  return '<span class="srcs">' + Object.keys(groups).map(function (t) {
    var g = groups[t];
    return '<button type="button" class="src" data-src="' + esc(g[g.length - 1]) + '" data-all="' + esc(g.join(' ')) + '"' + (fact ? ' data-fact="' + esc(fact) + '"' : '') + ' title="Open the source record">' + esc(label[t] || t) + (g.length > 1 ? ' ×' + g.length : '') + '</button>';
  }).join('') + '</span>';
}
function spark(points, ref, w, h) {
  w = w || 92; h = h || 26;
  if (!points || points.length < 2) return '<svg class="spark" width="' + w + '" height="' + h + '" aria-hidden="true"></svg>';
  var vals = points.map(function (p) { return p[1]; });
  var lo = Math.min.apply(null, vals.concat(ref && ref[0] != null ? [ref[0]] : [])), hi = Math.max.apply(null, vals.concat(ref && ref[1] != null ? [ref[1]] : []));
  if (hi === lo) { hi += 1; lo -= 1; }
  var pad = 4;
  function x(i) { return pad + i * (w - 2 * pad) / (points.length - 1); }
  function y(v) { return h - pad - (v - lo) / (hi - lo) * (h - 2 * pad); }
  var band = '';
  if (ref && (ref[0] != null || ref[1] != null)) {
    var y1 = y(ref[1] != null ? ref[1] : hi), y2 = y(ref[0] != null ? ref[0] : lo);
    band = '<rect x="0" y="' + Math.min(y1, y2).toFixed(1) + '" width="' + w + '" height="' + Math.abs(y2 - y1).toFixed(1) + '" fill="#1E3A2A"/>';
  }
  var d = points.map(function (p, i) { return (i ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(p[1]).toFixed(1); }).join(' ');
  var last = points[points.length - 1];
  var off = ref && ((ref[0] != null && last[1] < ref[0]) || (ref[1] != null && last[1] > ref[1]));
  return '<svg class="spark" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Trend ' + esc(points.map(function (p) { return p[1]; }).join(', ')) + '">' + band +
    '<path d="' + d + '" fill="none" stroke="#9BA1A6" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<circle cx="' + x(points.length - 1).toFixed(1) + '" cy="' + y(last[1]).toFixed(1) + '" r="3.2" fill="' + (off ? '#F5B759' : '#9CC7FF') + '"/></svg>';
}
function probRow(x) { return '<div class="it"><span class="t">' + esc(x.name) + ' <span class="muted">· ' + esc(fmy(x.onset)) + (x.status !== 'active' && x.abated ? ' to ' + esc(fmy(x.abated)) : '') + '</span></span>' + srcChips([x.ref]) + '</div>'; }
function labCards(p, max) {
  var names = Object.keys(p.labs).filter(function (k) { return p.labs[k].points.length; });
  if (max) names = names.slice(0, max);
  return names.map(function (k) {
    var s = p.labs[k], pts = s.points, last = pts[pts.length - 1];
    var off = (s.ref[0] != null && last[1] < s.ref[0]) || (s.ref[1] != null && last[1] > s.ref[1]);
    var rr = s.ref[0] != null && s.ref[1] != null ? s.ref[0] + '–' + s.ref[1] : s.ref[0] != null ? 'above ' + s.ref[0] : s.ref[1] != null ? 'below ' + s.ref[1] : '';
    return '<div class="labc"><div class="h"><b>' + esc(k) + '</b><span' + (off ? ' style="color:var(--flag);font-weight:600"' : '') + '>' + esc(last[1]) + ' ' + esc(s.unit) + '</span></div>' +
      spark(pts.map(function (x) { return [x[0], x[1]]; }), s.ref, 220, 46) +
      '<small>' + pts.length + ' results, ' + esc(fmy(pts[0][0])) + ' to ' + esc(fmy(last[0])) + (rr ? ' · reference ' + esc(rr) : '') + '</small>' +
      '<span style="align-self:flex-start">' + srcChips([last[2]]) + '</span></div>';
  }).join('') || '<p class="none">No lab results.</p>';
}
function pTimeline(p) {
  var ev = [];
  p.problems.forEach(function (x) { if (x.kind === 'major') ev.push({ d: x.onset, c: 'cond', t: x.name + ' diagnosed', ref: x.ref }); });
  p.procedures.forEach(function (g) { if (!/Optical coherence|Hospice/.test(g.name) || g.count < 6) ev.push({ d: g.last, c: 'proc', t: g.name + (g.count > 1 ? ' (' + g.count + ' sessions since ' + fmy(g.first) + ')' : ''), ref: g.refs[g.refs.length - 1] }); });
  p.encounters.forEach(function (e) { if (e.class === 'IMP' || e.class === 'EMER') ev.push({ d: e.date, c: 'adm', t: (e.class === 'IMP' ? 'Admission' : 'Emergency visit') + (e.reason ? ': ' + e.reason : ''), ref: e.ref }); });
  ev = ev.filter(function (x) { return x.d >= '2014'; }).sort(function (a, b) { return b.d.localeCompare(a.d); });
  var html = '', yr = '';
  ev.forEach(function (x) {
    var y = x.d.slice(0, 4);
    if (y !== yr) { html += '<div class="yr">' + y + '</div>'; yr = y; }
    html += '<div class="ev ' + x.c + '"><time>' + esc(MONTHS[+x.d.slice(5, 7) - 1] + ' ' + (+x.d.slice(8, 10))) + '</time><span style="flex:1 1 260px">' + esc(x.t) + '</span>' + srcChips([x.ref]) + '</div>';
  });
  return '<section class="card panel"><h2>Timeline since 2014</h2><div class="legend"><span><i style="border-color:var(--blue);background:var(--blue-soft)"></i>Diagnosis</span><span><i style="border-color:var(--text)"></i>Procedure</span><span><i style="border-color:var(--orange);background:var(--orange-soft)"></i>Admission or emergency visit</span></div><div class="tl">' + html + '</div></section>';
}

/* ---------- chrome ---------- */
function bar() {
  var right = S.user
    ? '<span class="who"><span class="avatar" style="width:28px;height:28px;font-size:11px">' + esc(initials(S.user.name)) + '</span><span class="whoname">' + esc(S.user.name) + '</span></span><button type="button" class="btn small" data-act="signout">Sign out</button>'
    : '<a class="btn small" href="#login">Sign in</a>';
  return '<header class="bar"><div class="wrap"><a class="logo" href="#home">' + LOGO + 'HxSnap</a><span class="tagline">Less clicking. Less chart hunting.</span>' +
    '<span class="spacer"></span><span class="note">Demo · synthetic patients</span>' + right + '</div></header>';
}

/* ---------- background run: no steps on screen, everything goes to the activity log ---------- */
var STAGES = ['Retrieve patient records', 'Extract relevant clinical facts', 'Verify and reconcile information', 'Generate clinical history', 'Radiologist review and approval'];
function audit(acc, actor, action, detail, to, stage) {
  if (live()) {
    // The API logs the agent's steps itself; clinician events are sent to it.
    if (actor === 'clinician') api('POST', '/api/studies/' + acc + '/events', { action: action, detail: detail == null ? undefined : detail, stage: stage || undefined }).catch(function () {});
    return;
  }
  var list = S.audit[acc] || (S.audit[acc] = []);
  list.push({ t: Date.now(), actor: actor, to: to || null, action: action, stage: stage || null, detail: detail == null ? null : detail });
  save('audit', S.audit);
}
function bounds(e) {
  function at(prefix) { for (var i = 0; i < e.steps.length; i++) if (e.steps[i].chip.indexOf(prefix) === 0) return i; return e.steps.length; }
  return [0, at('Extract concise facts'), at('Verify every fact'), at('Write the briefing'), e.steps.length];
}
function startRun(acc) {
  if (live()) { ensureLive(acc); return; }
  if (S.done[acc] || RUNNING[acc]) return;
  if (!S.drafts[acc]) S.drafts[acc] = { text: '', origin: 'none', kept: false };
  audit(acc, 'clinician', 'Opened the study', { accession: acc });
  RUNNING[acc] = setTimeout(function () { finishRun(acc); }, reduceMotion ? 500 : 2200);
}
function finishRun(acc) {
  delete RUNNING[acc];
  var e = exam(acc), b = bounds(e);
  e.steps.forEach(function (s, i) { audit(acc, s.frm, s.chip, s.payload, s.to, i >= b[3] ? 4 : i >= b[2] ? 3 : i >= b[1] ? 2 : 1); });
  var d = S.drafts[acc] || (S.drafts[acc] = { text: '', origin: 'none', kept: false });
  if (d.text.trim() === '') { d.text = e.macro; d.origin = 'hxsnap'; d.kept = false; audit(acc, 'agent', 'Filled the Clinical History field', { text: e.macro }, null, 4); }
  else if (!(d.origin === 'hxsnap' && d.text === e.macro)) { d.kept = true; audit(acc, 'agent', 'Left the radiologist’s Clinical History unchanged and offered the draft', null, null, 4); }
  S.done[acc] = true; save('done', S.done); save('drafts', S.drafts);
  audit(acc, 'agent', 'Waiting for radiologist approval', null, null, 5);
  paint(acc);
}
/* Redraw what a study's result changes: the context panel, the history field, Protocol and Comparison. */
function paint(acc) {
  if (S.cur === acc && $('#ctx')) {
    var e = exam(acc), d = S.drafts[acc] || { text: '' };
    $('#ctx').innerHTML = ctxHtml(acc);
    var f = $('#hxField'); if (f && document.activeElement !== f) f.value = d.text;
    var rp = S.report[acc] || {};
    [['fFind', 'findings'], ['fImp', 'impression']].forEach(function (k) { var t = $('#' + k[0]); if (t && document.activeElement !== t && !(DICT && DICT.id === k[0])) t.value = rp[k[1]] || ''; });
    var c = $('#cmpField'); if (c) c.innerHTML = esc(comparisonText(e));
    var pr = $('#protoFlags'); if (pr) pr.innerHTML = protoFlags(e);
    refreshHx(acc);
  }
  refreshList();
}

/* ---------- Live runs: POST /api/studies/:acc/run streams the run; nothing but the result is shown ---------- */
function blankLive(acc) {
  var e = recorded(acc), x = {};
  Object.keys(e).forEach(function (k) { x[k] = e[k]; });
  x.steps = []; x.sections = e.sections.map(function (s) { return { key: s.key, title: s.title, items: [] }; });
  x.missing = []; x.discrepancies = []; x.leftOut = []; x.leftOutCount = 0; x.sensitiveHidden = 0;
  x.macro = ''; x.question = ''; x.kept = 0;
  return x;
}
function applyBriefing(acc, b) {
  var x = L[acc];
  ['sections', 'missing', 'discrepancies', 'leftOut', 'leftOutCount', 'sensitiveHidden', 'kept', 'technique', 'profileName', 'question'].forEach(function (k) { if (b[k] !== undefined) x[k] = b[k]; });
  LR[acc].briefing = true;
}
/* Opening a study: show its stored run if it has one, otherwise start one. */
function ensureLive(acc) {
  if (LR[acc]) return;
  L[acc] = blankLive(acc);
  var r = LR[acc] = { loading: true, done: false, stages: [], error: null, got: 0 };
  if (!S.drafts[acc]) S.drafts[acc] = { text: '', origin: 'none', kept: false };
  api('GET', '/api/studies/' + acc).then(function (s) {
    if (LR[acc] !== r) return;
    S.liveStatus[acc] = s.status;
    var mine = S.drafts[acc];
    if (!(mine.origin === 'user' && mine.text.trim())) S.drafts[acc] = { text: s.draft.text, origin: s.draft.origin, kept: false };
    if (!(S.report[acc] && S.report[acc].touched)) S.report[acc] = { findings: s.report ? s.report.findings : '', impression: s.report ? s.report.impression : '' };
    if (s.approval) S.appr[acc] = { by: s.approval.by, at: s.approval.approvedAt }; else delete S.appr[acc];
    if (s.status === 'Agent running') { r.loading = false; r.elsewhere = true; paint(acc); setTimeout(function () { pollLive(acc, r); }, 3000); return; }
    if (s.briefing || s.error) hydrate(acc, s); else startLive(acc, true);
  }).catch(function () { if (LR[acc] === r) fallBack(LIVE_DOWN); });
}
function pollLive(acc, r) {
  if (LR[acc] !== r) return;
  api('GET', '/api/studies/' + acc).then(function (s) {
    if (LR[acc] !== r) return;
    if (s.status === 'Agent running') { setTimeout(function () { pollLive(acc, r); }, 3000); return; }
    hydrate(acc, s);
  }).catch(function () { if (LR[acc] === r) stopLive(acc, 'Lost the connection to HxSnap while another session was reading the chart.'); });
}
/* A run the API already finished (or stopped). */
function hydrate(acc, s) {
  var r = LR[acc] = { done: true, got: 1, error: s.error && s.error.stage ? s.error : null,
    stages: s.stages.slice(0, 4).map(function (x) { return x.status === 'pending' ? null : { status: x.status, detail: x.detail }; }) };
  L[acc] = blankLive(acc);
  if (s.briefing) applyBriefing(acc, s.briefing);
  if (s.history) L[acc].macro = s.history.text;
  if (!r.error) S.done[acc] = true;
  var d = S.drafts[acc];
  if (s.history && d.text.trim() !== '' && !(d.origin === 'hxsnap' && d.text === s.history.text)) d.kept = true;
  paint(acc);
}
function startLive(acc, opened) {
  var r = LR[acc] = { done: false, stages: [], error: null, got: 0 };
  L[acc] = blankLive(acc);
  delete S.done[acc];
  if (!S.drafts[acc]) S.drafts[acc] = { text: '', origin: 'none', kept: false };
  if (opened) audit(acc, 'clinician', 'Opened the study', { accession: acc });
  paint(acc);
  fetch(API_BASE + '/api/studies/' + acc + '/run', { method: 'POST' }).then(function (res) {
    if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
    var reader = res.body.getReader(), dec = new TextDecoder(), buf = '';
    function pump() {
      return reader.read().then(function (c) {
        if (c.done) { if (!r.done) stopLive(acc, 'The connection to HxSnap closed before it finished reading the chart.'); return; }
        buf += dec.decode(c.value, { stream: true });
        var cut;
        while ((cut = buf.indexOf('\n\n')) !== -1) {
          var block = buf.slice(0, cut), ev = /^event: (.*)$/m.exec(block), data = /^data: (.*)$/m.exec(block);
          buf = buf.slice(cut + 2);
          if (ev) onLiveEvent(acc, r, ev[1], data ? JSON.parse(data[1]) : null);
        }
        return pump();
      });
    }
    return pump();
  }).catch(function () {
    if (r.done || LR[acc] !== r) return;
    if (!r.got) fallBack(LIVE_DOWN);
    else stopLive(acc, 'Lost the connection to HxSnap during stage ' + currentStage(r) + ' · ' + STAGES[currentStage(r) - 1].toLowerCase() + '.');
  });
}
function currentStage(r) { for (var k = 3; k >= 0; k--) if (r.stages[k]) return k + 1; return 1; }
function stopLive(acc, message) {
  var r = LR[acc]; if (!r || r.done) return;
  var k = currentStage(r) - 1;
  r.stages[k] = { status: 'failed', detail: message };
  r.error = { stage: k + 1, message: message, partial: !!r.briefing };
  r.done = true; r.elsewhere = false;
  paint(acc);
}
/* Steps are not shown: the API writes each one to the activity log. Only the result is painted. */
function onLiveEvent(acc, r, kind, data) {
  if (LR[acc] !== r) return; // a newer run replaced this one
  r.got++;
  if (kind === 'step') L[acc].steps.push(data);
  else if (kind === 'stage') { if (data.stage <= 4) r.stages[data.stage - 1] = { status: data.status, detail: data.detail }; }
  else if (kind === 'briefing') applyBriefing(acc, data);
  else if (kind === 'history_draft') L[acc].macro = data.text;
  else if (kind === 'waiting_for_approval') { r.done = true; finishRun(acc); refreshStatuses(); }
  else if (kind === 'error') {
    r.error = data; r.done = true;
    if (data.stage <= 4) r.stages[data.stage - 1] = { status: 'failed', detail: data.message };
    paint(acc); refreshStatuses();
  }
}
function refreshStatuses() {
  api('GET', '/api/worklist').then(function (w) { w.orders.forEach(function (o) { S.liveStatus[o.acc] = o.status; }); refreshList(); }).catch(function () {});
}

/* ---------- Live drafts and approvals: saved by the API, which logs edits and withdraws approvals ---------- */
var DT = {}, DR = {};
function pushDraft(acc, reason, now) {
  DR[acc] = DT[acc] && DR[acc] === 'edit' && reason === 'dictation' ? 'edit' : reason;
  clearTimeout(DT[acc]);
  var go = function () {
    delete DT[acc];
    var d = S.drafts[acc] || { text: '' };
    return api('PUT', '/api/studies/' + acc + '/draft', { text: d.text, reason: DR[acc] }).then(function (j) {
      saveError('');
      if (j.withdrawn && S.appr[acc]) { delete S.appr[acc]; refreshHx(acc); }
    }).catch(function (err) { saveError('Not saved: ' + err.message + '. Your text stays here and is saved with your next edit.'); });
  };
  if (now) return go();
  DT[acc] = setTimeout(go, 700);
  return null;
}
function flushDraft(acc) { return DT[acc] ? pushDraft(acc, DR[acc] || 'edit', true) : Promise.resolve(); }
function saveError(msg) { var el = $('#saveErr'); if (el) { el.textContent = msg; el.hidden = !msg; } }
/* Findings and Impression: saved by the API too (typed changes are logged there; dictation is logged by the page). */
var RT = {}, RR = {};
function pushReport(acc, reason, now) {
  RR[acc] = RT[acc] && RR[acc] === 'edit' && reason === 'dictation' ? 'edit' : reason;
  clearTimeout(RT[acc]);
  var go = function () {
    delete RT[acc];
    var r = S.report[acc] || { findings: '', impression: '' };
    return api('PUT', '/api/studies/' + acc + '/report', { findings: r.findings, impression: r.impression, reason: RR[acc] })
      .then(function () { reportError(''); })
      .catch(function (err) { reportError('Not saved: ' + err.message + '. Your text stays here and is saved with your next edit.'); });
  };
  if (now) return go();
  RT[acc] = setTimeout(go, 700);
  return null;
}
function reportError(msg) { var el = $('#repErr'); if (el) { el.textContent = msg; el.hidden = !msg; } }
function approveLive(acc, btn) {
  var text = S.drafts[acc].text;
  btn.disabled = true; btn.textContent = 'Approving…';
  flushDraft(acc).then(function () { return api('POST', '/api/studies/' + acc + '/approve', { by: clinicianName(), text: text }); }).then(function (j) {
    S.appr[acc] = { by: j.approval.by, at: j.approval.approvedAt }; S.liveStatus[acc] = 'Approved';
    btn.textContent = 'Approve'; saveError(''); refreshHx(acc); sendToDictation(acc, j.approval.text || text);
  }).catch(function (err) { btn.disabled = false; btn.textContent = 'Approve'; saveError('Not approved: ' + err.message + '. Try again.'); });
}
function accState(acc) {
  if (S.appr[acc]) return ['Approved', 'ok'];
  if (live()) {
    var r = LR[acc];
    if (r && r.error) return ['Stopped', 'err'];
    if (r) return r.done ? ['History ready', 'ready'] : ['Reading chart…', 'run'];
    var srv = S.liveStatus[acc];
    return srv === 'Approved' ? ['Approved', 'ok'] : srv === 'Agent running' ? ['Reading chart…', 'run'] : srv === 'Awaiting approval' ? ['History ready', 'ready'] : ['', ''];
  }
  if (RUNNING[acc]) return ['Reading chart…', 'run'];
  if (S.done[acc]) return ['History ready', 'ready'];
  return ['', ''];
}

/* ---------- workspace: accessions | PACS + report | clinical context ---------- */
function viewReading() {
  var acc = S.cur && exam(S.cur) ? S.cur : null;
  return bar() + '<main class="ws">' +
    '<nav class="acc-col" aria-label="Accessions"><div class="acc-top"><h2 class="label">Open an accession</h2>' + modeSwitch() + '</div>' + notice() + '<div class="acc-list" id="accList">' + accList() + '</div></nav>' +
    '<div class="center">' + (acc ? centerHtml(acc) : emptyCenter()) + '</div>' +
    '<aside class="card ctx" id="ctx" aria-label="Clinical context" aria-live="polite">' + (acc ? ctxHtml(acc) : '<div class="ctx-empty"><h2>Clinical context</h2><p>Open an accession. HxSnap reads the chart in the background and fills the Clinical History for you to approve.</p></div>') + '</aside>' +
    '</main>' + foot();
}
function prio(e) { return { STAT: 0, Urgent: 1, Routine: 2 }[e.priority]; }
function accList() {
  return D.exams.slice().sort(function (a, b) { return prio(a) - prio(b) || a.time.localeCompare(b.time); }).map(function (e) {
    var p = patient(e.patient), st = accState(e.acc);
    return '<button type="button" class="acc" data-acc="' + e.acc + '" aria-pressed="' + (e.acc === S.cur) + '">' +
      '<span class="acc-exam">' + esc(e.exam) + '</span>' +
      '<small>' + esc(p.name) + ' · ' + p.age + ' ' + sexShort(p) + '</small>' +
      '<small><span class="prio ' + e.priority.toLowerCase() + '">' + esc(e.priority) + '</span> · ' + esc(e.acc) + (st[0] ? ' · <span class="ast ' + st[1] + '">' + esc(st[0]) + '</span>' : '') + '</small></button>';
  }).join('');
}
function refreshList() { var l = $('#accList'); if (l) l.innerHTML = accList(); }
function emptyCenter() {
  return '<div class="pacs" role="img" aria-label="PACS viewer placeholder"><strong>PACS viewer</strong><span>Select a study on the left.</span></div>';
}
var PROTOCOL = [
  [/^CT chest with IV contrast/, 'CT chest, oncology staging', 'Iodinated IV contrast, venous phase'],
  [/^CT abdomen and pelvis with IV contrast/, 'CT abdomen and pelvis, routine', 'Iodinated IV contrast, portal venous phase; oral contrast per protocol'],
  [/^MRI brain with and without contrast/, 'MRI brain, metastasis protocol', 'Gadolinium, pre- and post-contrast 3D T1'],
  [/^MRI brain without contrast/, 'MRI brain, stroke protocol (DWI, FLAIR, SWI, TOF MRA)', 'No contrast'],
  [/^MRI pelvis \(prostate\)/, 'MRI prostate, multiparametric (T2, DWI, DCE)', 'Gadolinium for dynamic contrast-enhanced series'],
  [/^CT chest without contrast/, 'CT chest, routine', 'No contrast'],
  [/^CT angiography chest/, 'CT pulmonary angiogram', 'Iodinated IV contrast, pulmonary arterial phase'],
  [/^CT abdomen and pelvis without contrast/, 'CT abdomen and pelvis, renal stone protocol', 'No contrast'],
  [/^CT head without contrast/, 'CT head, routine', 'No contrast'],
  [/^CT angiography head and neck/, 'CT angiography head and neck, stroke protocol', 'Iodinated IV contrast, arterial phase']
];
function protocolOf(e) { for (var i = 0; i < PROTOCOL.length; i++) if (PROTOCOL[i][0].test(e.exam)) return PROTOCOL[i]; return [null, e.exam, '']; }
function protoFlags(e) {
  if (!S.done[e.acc]) return '';
  var safety = e.sections.filter(function (s) { return s.key === 'safety'; })[0];
  var flagged = safety ? safety.items.filter(function (i) { return i.flag; }) : [];
  var conflicts = e.discrepancies.filter(function (d) { return /contrast/.test(d.text); });
  if (!flagged.length && !conflicts.length) return '<p class="pflag ok">' + IC.check + '<span>No contrast or device concerns found in the chart.</span></p>';
  return flagged.map(function (i) { return '<p class="pflag">' + IC.alert + '<span>' + esc(i.text) + '</span>' + srcChips(i.src, i.text) + '</p>'; }).join('') +
    conflicts.map(function (d) { return '<p class="pflag">' + IC.alert + '<span>' + esc(d.text) + '</span>' + srcChips(d.src, d.text) + '</p>'; }).join('');
}
function comparisonText(e) {
  if (!S.done[e.acc]) return 'Looking for prior imaging…';
  var region = { 'Chest': /chest/i, 'Brain': /brain|head/i, 'Abdomen and pelvis': /abdomen|pelvis/i, 'Pelvis': /pelvis|prostate/i }[e.anatomy] || /./;
  var prior = e.sections[3].items.filter(function (i) { return /tomograph|resonance|X-ray/i.test(i.text) && region.test(i.text); });
  return prior.length ? prior.map(function (i) { return i.text.replace(' · ', ', '); }).join('; ') + '. No report text in the record.' : 'None available.';
}
function hxBadge(acc) {
  var d = S.drafts[acc] || { text: '' };
  if (S.appr[acc]) return ['Approved by ' + S.appr[acc].by, 'ok'];
  if (running(acc) && !d.text.trim()) return ['HxSnap is reading the chart…', 'run'];
  if (!d.text.trim()) return ['Empty', ''];
  return d.origin === 'hxsnap' ? ['Filled by HxSnap · not yet approved', 'warn'] : ['Your text · not yet approved', 'warn'];
}
function centerHtml(acc) {
  var e = exam(acc), p = patient(e.patient), d = S.drafts[acc] || { text: '', kept: false }, b = hxBadge(acc), pr = protocolOf(e), rp = S.report[acc] || {};
  return '<div class="pacs" role="img" aria-label="PACS viewer placeholder"><strong>PACS viewer · ' + esc(e.exam) + '</strong><span>Placeholder. Images stay in PACS. HxSnap runs when the accession opens.</span></div>' +
    '<form class="card report" id="report" autocomplete="off">' +
      '<div class="report-head"><h2 class="label">Report template</h2><span>' + esc(p.name) + ' · ' + p.age + ' ' + sexShort(p) + ' · ' + esc(p.mrn) + '</span></div>' +
      '<div class="field"><span class="flabel">EXAM</span><span>' + esc(e.exam) + ' <span class="muted">· ' + esc(e.acc) + ' · ordered by ' + esc(e.orderedBy) + '</span></span></div>' +
      '<div class="field hx"><div class="hx-head"><span class="fhead"><label for="hxField">CLINICAL HISTORY</label>' + micBtn('hxField') + '</span><span class="badge ' + b[1] + '" id="hxBadge">' + esc(b[0]) + '</span></div>' +
        '<textarea id="hxField" rows="4" placeholder="HxSnap fills this when the accession opens. You can type here at any time.">' + esc(d.text) + '</textarea>' + dictP('hxField') +
        '<div class="kept" id="keptNote"' + (d.kept ? '' : ' hidden') + '><p>You already had text here, so HxSnap left it alone. Its draft is ready if you want it.</p><button type="button" class="btn small" data-act="append">Add HxSnap’s draft below my text</button></div>' +
        '<div class="row"><button type="button" class="btn primary" data-act="approve"' + (!d.text.trim() || S.appr[acc] ? ' disabled' : '') + '>Approve</button><button type="button" class="btn" data-act="clear">Clear</button>' +
        '<span class="hint" id="hxHint">' + (S.appr[acc] ? 'Approved. Editing the text withdraws the approval.' : 'Editable until you sign. HxSnap never overwrites what you dictate.') + '</span></div>' +
        '<p class="err" id="saveErr" role="alert" hidden></p></div>' +
      '<div class="field"><span class="flabel">PROTOCOL <span class="from">· from the protocol</span></span><div class="pref"><b>' + esc(pr[1]) + '</b><br>' + esc(pr[2]) + '</div><div id="protoFlags">' + protoFlags(e) + '</div></div>' +
      '<div class="field"><span class="flabel">TECHNIQUE <span class="from">· from the protocol</span></span><div class="pref">' + esc(e.technique) + '</div></div>' +
      '<div class="field"><span class="flabel">COMPARISON <span class="from">· from the chart</span></span><div class="pref" id="cmpField">' + esc(comparisonText(e)) + '</div></div>' +
      '<div class="field"><div class="fhead"><label for="fFind">FINDINGS</label>' + micBtn('fFind') + '</div><textarea id="fFind" rows="6" placeholder="Dictate or type">' + esc(rp.findings || '') + '</textarea>' + dictP('fFind') + '</div>' +
      '<div class="field"><div class="fhead"><label for="fImp">IMPRESSION</label>' + micBtn('fImp') + '</div><textarea id="fImp" rows="3" placeholder="Dictate or type">' + esc(rp.impression || '') + '</textarea>' + dictP('fImp') + '</div>' +
      '<p class="err" id="repErr" role="alert" hidden></p>' +
    '</form>';
}
function ctxHtml(acc) {
  var e = exam(acc);
  var ident = '<dl class="ident"><dt>Accession</dt><dd class="mono">' + esc(e.acc) + '</dd><dt>Modality</dt><dd>' + esc(e.modality) + '</dd><dt>Anatomy</dt><dd>' + esc(e.anatomy) + '</dd><dt>Indication on order</dt><dd>“' + esc(e.indication) + '”</dd></dl>';
  var lr = live() ? LR[acc] : null;
  if (lr && lr.error) {
    return '<div class="ctx-head"><h2>Clinical context</h2><span class="ctxstat err">' + IC.alert + 'HxSnap stopped</span></div>' + ident +
      '<div class="callout err" role="alert"><h3>' + IC.alert + ' HxSnap could not finish reading the chart</h3><p>' + esc(lr.error.message) + '</p><p>' +
      (lr.briefing ? 'What it had checked before it stopped is shown below. ' : 'Nothing had been checked yet. ') + 'Run it again, or switch to Replay to see a recorded result.</p>' +
      '<div class="row"><button type="button" class="btn small" data-act="rerun">Run again</button><button type="button" class="btn small" data-act="mode-replay">Switch to Replay</button></div></div>' +
      (lr.briefing ? ctxFacts(e) : '') + ctxFoot();
  }
  if (!S.done[acc]) {
    return '<div class="ctx-head"><h2>Clinical context</h2><span class="ctxstat run"><span class="spin" aria-hidden="true"></span>Reading the chart…</span></div>' + ident +
      '<div class="skeleton" aria-hidden="true"><span style="width:90%"></span><span style="width:74%"></span><span style="width:84%"></span><span style="width:60%"></span><span style="width:80%"></span></div>';
  }
  return '<div class="ctx-head"><h2>Clinical context</h2><span class="ctxstat ok">' + IC.check + e.kept + ' facts, all cited</span></div>' + ident + ctxFacts(e) + ctxFoot();
}
function ctxFoot() { return '<div class="ctx-foot"><button type="button" class="linkbtn" data-act="chart">Full chart</button><button type="button" class="linkbtn" data-act="log">Activity log</button><button type="button" class="linkbtn" data-act="export">Send to report</button></div>'; }

/* ---------- Sending the approved history to the dictation system (export.js, powerscribe.html) ----------
   On approval the history goes out as an HL7 ORM^O01, the way an interface engine would carry it
   into PowerScribe One's History merge field. In the demo the "interface" is a BroadcastChannel to
   powerscribe.html in another tab, plus a localStorage outbox for when that tab is closed. */
var HX_CHANNEL = 'hxsnap-interface', HX_OUTBOX = 'hxsnap.interface.outbox';
function exportInput(acc, text) {
  var e = exam(acc), p = patient(e.patient);
  return { order: { acc: e.acc, exam: e.exam, indication: e.indication }, patient: { mrn: p.mrn, given: p.given, family: p.family, birthDate: p.birthDate, sex: p.sex }, history: text };
}
function sendToDictation(acc, text) {
  if (!window.HxExport || !String(text || '').trim()) return;
  var at = Date.now(), msg;
  try { msg = window.HxExport.toOrm(exportInput(acc, text)); } catch (err) { saveError('Approved, but not sent to the report: ' + err.message); return; }
  try {
    var box = JSON.parse(localStorage.getItem(HX_OUTBOX) || '[]') || [];
    box = box.filter(function (m) { return m.acc !== acc; }).concat([{ acc: acc, at: at, msg: msg }]).slice(-100);
    localStorage.setItem(HX_OUTBOX, JSON.stringify(box));
  } catch (err) { /* storage unavailable: an open dictation tab still gets it below */ }
  try { if (window.BroadcastChannel) { var ch = new BroadcastChannel(HX_CHANNEL); ch.postMessage({ acc: acc, at: at, msg: msg }); ch.close(); } } catch (err) { /* no channel */ }
  audit(acc, 'clinician', 'Sent the approved Clinical History to the dictation system (HL7 ORM^O01, History field)', { message: msg.split('\r') }, null, 5);
}
function openExport() {
  var acc = S.cur, d = S.drafts[acc] || { text: '' }, approved = !!S.appr[acc], X = window.HxExport;
  var head = '<p class="muted" style="font-size:13px">' + (approved
    ? 'Approved, so this was sent to the dictation system when you approved it. Open it to see the history placed in the report template.'
    : 'Not approved yet. HxSnap sends the history to the report only after you approve it; this is a preview.') + '</p>' +
    '<div class="row"><a class="btn small primary" href="powerscribe.html" target="hxsnap-dictation">Open the dictation system</a>' +
    (approved ? '<button type="button" class="btn small" data-act="resend">Send again</button>' : '') + '</div>';
  if (!X || !d.text.trim()) { drawer('Send to report', acc, head + '<p class="none">There is no Clinical History yet.</p>', true); return; }
  var input = exportInput(acc, d.text), hl7 = X.toOrm(input), dc = X.toDragonDraft(input);
  drawer('Send to report', acc + ' · synthetic data',
    head +
    '<section><h3 class="dh">PowerScribe One · HL7 ORM^O01</h3><p class="muted" style="font-size:13px">The history goes in OBX (value type CE, code H), which fills the template’s {History} merge field; the indication goes in OBR-31, {Reason For Study}.</p><pre class="raw">' + esc(hl7.replace(/\r/g, '\n')) + '</pre></section>' +
    '<section><h3 class="dh">Dragon Copilot · pre-draft report</h3><p class="muted" style="font-size:13px">The body HxSnap would POST as a partnerInitiated tool, matched by accession number. Shape from Microsoft’s public samples; not yet validated in their sandbox.</p><pre class="raw">' + esc(JSON.stringify(dc, null, 2)) + '</pre></section>', true);
}
/* The question, conflicts, gaps, cited facts and what was left out. */
function ctxFacts(e) {
  var q = (e.question || e.macro.split('. ').pop()).replace(/\.$/, '');
  var callouts = (e.discrepancies.length ? '<div class="callout warn"><h3>' + IC.alert + ' Conflicting information</h3><ul>' + e.discrepancies.map(function (d) { return '<li>' + esc(d.text) + ' ' + srcChips(d.src, d.text) + '</li>'; }).join('') + '</ul></div>' : '') +
    (e.missing.length ? '<div class="callout gap"><h3>Searched for, not found</h3><ul>' + e.missing.map(function (m) { return '<li>' + esc(m) + '</li>'; }).join('') + '</ul></div>' : '');
  var secs = e.sections.map(function (s, i) {
    var body;
    if (s.key === 'labs') {
      body = s.items.length ? s.items.map(function (it) {
        return '<div class="lab"><span>' + esc(it.lab) + ' <small>' + esc(fdate(it.date)) + (it.note ? ' · ' + esc(it.note) : '') + '</small></span>' +
          '<span class="v' + (it.flag ? ' flag' : '') + '">' + esc(it.last) + (it.flagCode ? ' ' + it.flagCode : '') + ' <small>' + esc(it.unit) + '</small></span>' +
          '<span class="lab-r">' + spark(it.trend, it.ref, 70, 22) + srcChips(it.src, it.lab + ' ' + it.unit + ' ' + it.trend.map(function (t) { return t[1] + ' on ' + fdate(t[0]); }).join(', ')) + '</span></div>';
      }).join('') : '<p class="none">No results for this exam’s lab panel.</p>';
    } else {
      body = s.items.length ? s.items.map(function (it) { return '<div class="it' + (it.flag ? ' flag' : '') + '"><span class="t">' + esc(it.text) + '</span>' + srcChips(it.src, it.text) + '</div>'; }).join('') : '<p class="none">Nothing relevant found.</p>';
    }
    return '<details class="sec"' + (i < 2 || s.key === 'safety' ? ' open' : '') + '><summary>' + esc(s.title) + ' <span class="cnt">' + s.items.length + '</span></summary><div class="items">' + body + '</div></details>';
  }).join('');
  return (q ? '<p class="question"><span>What the history needs to answer</span>' + esc(q) + '.</p>' : '') + callouts + secs +
    '<details class="leftout"><summary>' + plural(e.leftOutCount, 'condition') + ' left out as not relevant' + (e.sensitiveHidden ? '; social history never shown' : '') + '</summary><ul>' + e.leftOut.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></details>';
}

/* ---------- drawers: source record, full chart, activity log ---------- */
function drawer(title, eyebrow, body, wide) {
  drawerRoot.innerHTML = '<div class="drawer-bg" data-act="closeDrawer"></div><aside class="drawer' + (wide ? ' wide' : '') + '" role="dialog" aria-modal="true" aria-labelledby="dTitle">' +
    '<header><div><p class="eyebrow">' + esc(eyebrow) + '</p><h2 id="dTitle">' + esc(title) + '</h2></div><button type="button" class="x" data-act="closeDrawer" aria-label="Close">' + IC.close + '</button></header>' +
    '<div class="body">' + body + '</div></aside>';
  var x = $('.drawer .x'); if (x) x.focus();
}
function closeDrawer() { drawerRoot.innerHTML = ''; }
var SOURCE_TITLE = { Condition: 'Condition', Observation: 'Lab result', Procedure: 'Procedure', MedicationRequest: 'Medication order', Encounter: 'Encounter', DocumentReference: 'Clinical note', DiagnosticReport: 'Report', ImagingStudy: 'Imaging study', Device: 'Device', AllergyIntolerance: 'Allergy' };
function openSource(ref, all, fact) {
  var refs = (all || ref).split(' ');
  if (!live()) { var r = D.sources[ref]; if (r) showSource(r, ref, refs, fact, ''); return; }
  var type = ref.split('/')[0], title = SOURCE_TITLE[type] || type;
  drawer(title, 'Source record · Synthea FHIR', '<div class="skeleton" aria-label="Loading the source record"><span style="width:80%"></span><span style="width:64%"></span><span style="width:72%"></span></div>');
  var p = S.cur ? patient(recorded(S.cur).patient) : null;
  api('GET', '/api/sources/' + ref + (p ? '?patient=' + p.fhirId : '')).then(function (doc) {
    if (!$('.drawer')) return; // closed while loading
    var rec = { type: type, id: ref.split('/')[1], text: doc.text, resource: doc.resource, withheld: doc.withheld };
    Object.keys(doc.record).forEach(function (k) { if (rec[k] === undefined) rec[k] = doc.record[k]; });
    showSource(rec, ref, refs, fact, '');
  }).catch(function (err) {
    if (!$('.drawer')) return;
    var r = D.sources[ref];
    if (r) { showSource(r, ref, refs, fact, 'The live record could not be loaded (' + err.message + '), so this is the copy in the demo data.'); return; }
    drawer(title, 'Source record · Synthea FHIR', '<div class="callout err" role="alert"><h3>' + IC.alert + ' Could not load this record</h3><p>' + esc(err.message) + '</p>' +
      '<div class="row"><button type="button" class="btn small" data-src="' + esc(ref) + '" data-all="' + esc(refs.join(' ')) + '"' + (fact ? ' data-fact="' + esc(fact) + '"' : '') + '>Try again</button></div></div>');
  });
}
/* Does the cited line rely on this part of the record? */
function cites(fact, kind, r) {
  if (!fact) return false;
  var f = fact.toLowerCase();
  if (kind === 'Description') return !!r.display && (f.indexOf(r.display.toLowerCase()) > -1 || r.display.toLowerCase().indexOf(f.split(' · ')[0].trim()) > -1);
  if (kind === 'Value') return r.value != null && new RegExp('(^|[^0-9.])' + String(r.value).replace('.', '\\.') + '([^0-9]|$)').test(fact);
  if (kind === 'Date') {
    if (!r.date) return false;
    var p = r.date.split('-'), full = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][+p[1] - 1];
    return fact.indexOf(fdate(r.date)) > -1 || fact.indexOf(full + ' ' + p[0]) > -1 || fact.indexOf(fmy(r.date)) > -1 || fact.indexOf(r.date) > -1;
  }
  return false;
}
/* Note text with the cited phrase marked: the line's name, its text before " · ". */
function markNote(text, fact) {
  var html = esc(text);
  if (!fact) return html;
  var key = esc(fact.split(' · ')[0].trim());
  if (key.length < 4) return html;
  return html.replace(new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), function (m) { return '<mark class="cite">' + m + '</mark>'; });
}
function showSource(r, ref, refs, fact, warning) {
  var title = SOURCE_TITLE[r.type] || r.type;
  if (S.cur) audit(S.cur, 'clinician', 'Opened source: ' + title.toLowerCase() + ', ' + r.display + ' (' + fdate(r.date) + ')', { resource: r.type + '/' + r.id });
  var rows = [['Resource', r.type + '/' + r.id.slice(0, 13) + '…'], ['Date', fdate(r.date)], ['Description', r.display]];
  if (r.value != null) rows.push(['Value', r.value + ' ' + (r.unit || '')]);
  if (r.valueText) rows.push(['Value', r.valueText]);
  if (r.status) rows.push(['Status', r.status + (r.abated ? ' (' + fdate(r.abated) + ')' : '')]);
  if (r.count > 1) rows.push(['Repeated', r.count + ' records, the first on ' + fdate(r.first)]);
  if (r.code) rows.push(['Code', (r.system || '') + ' ' + r.code]);
  var others = refs.length > 1 ? '<div><p class="eyebrow" style="margin-bottom:6px">Also cited for this line</p><div class="items">' + refs.filter(function (x) { return x !== ref; }).map(function (x) {
    var o = D.sources[x], label = o ? esc(fdate(o.date)) + ' · ' + esc(o.display) + (o.value != null ? ': ' + esc(o.value) + ' ' + esc(o.unit || '') : '') : esc(SOURCE_TITLE[x.split('/')[0]] || x.split('/')[0]) + ' record';
    return '<div class="it"><span class="t">' + label + '</span><button type="button" class="src" data-src="' + esc(x) + '"' + (fact ? ' data-fact="' + esc(fact) + '"' : '') + '>Open</button></div>';
  }).join('') + '</div></div>' : '';
  var raw = r.resource;
  if (!raw) {
    raw = { resourceType: r.type, id: r.id, date: r.date, code: { system: r.system, code: r.code, display: r.display } };
    if (r.value != null) raw.valueQuantity = { value: r.value, unit: r.unit };
    if (r.status) raw.status = r.status;
  }
  drawer(title, 'Source record · Synthea FHIR',
    (warning ? '<div class="notice" role="status">' + esc(warning) + '</div>' : '') +
    (fact ? '<div class="citefor"><p class="eyebrow" style="margin-bottom:4px">Cited for</p><p>“' + esc(fact) + '”</p></div>' : '') +
    '<dl>' + rows.map(function (x) { return '<dt>' + esc(x[0]) + '</dt><dd' + (cites(fact, x[0], r) ? ' class="cite"' : '') + '>' + esc(x[1]) + '</dd>'; }).join('') + '</dl>' +
    (r.text ? '<div><p class="eyebrow" style="margin-bottom:6px">Note text' + (r.withheld ? ' · ' + plural(r.withheld, 'social-history item') + ' withheld' : '') + '</p><div class="notetext">' + markNote(r.text, fact) + '</div></div>' : '') + others +
    '<div><p class="eyebrow" style="margin-bottom:6px">' + (r.resource ? 'FHIR resource' : 'Resource (abridged)') + '</p><pre class="raw" style="max-height:340px">' + hl(raw) + '</pre></div>');
  var m = $('.drawer mark.cite'); if (m) m.scrollIntoView({ block: 'center' });
}
function openChart() {
  var e = exam(S.cur), p = patient(e.patient);
  if (!p.problems) { loadChart(p); return; }
  var active = p.problems.filter(function (x) { return x.kind === 'major' && x.status === 'active'; });
  drawer(p.name + ', ' + p.age + ' ' + sexShort(p), 'Full chart · ' + p.mrn,
    '<section><h3 class="dh">Active problems</h3><div class="items">' + active.map(probRow).join('') + '</div></section>' +
    '<section><h3 class="dh">Lab trends</h3><div class="labgrid">' + labCards(p) + '</div></section>' + pTimeline(p), true);
}
/* Served by the simulated EHR, data.js holds demographics only: the full chart comes from the API. */
function loadChart(p) {
  drawer(p.name + ', ' + p.age + ' ' + sexShort(p), 'Full chart · ' + p.mrn, '<div class="skeleton" aria-label="Loading the chart"><span style="width:90%"></span><span style="width:70%"></span><span style="width:80%"></span></div>', true);
  api('GET', '/api/patients/' + p.fhirId).then(function (rec) {
    ['problems', 'procedures', 'labs', 'vitals', 'medications', 'encounters', 'notes', 'counts', 'total'].forEach(function (k) { p[k] = rec[k]; });
    if ($('.drawer')) openChart();
  }).catch(function (err) {
    if ($('.drawer')) drawer('Full chart', p.mrn, '<div class="callout err" role="alert"><h3>' + IC.alert + ' Could not load the chart</h3><p>' + esc(err.message) + '</p><div class="row"><button type="button" class="btn small" data-act="chart">Try again</button></div></div>', true);
  });
}
function openLog() {
  var acc = S.cur;
  if (!live()) { logDrawer(acc, (S.audit[acc] || []).slice().reverse(), 'Times are from this session.'); return; }
  drawer('Activity log', acc + ' · newest first', '<div class="skeleton" aria-label="Loading the activity log"><span style="width:90%"></span><span style="width:70%"></span><span style="width:80%"></span><span style="width:60%"></span></div>', true);
  api('GET', '/api/studies/' + acc + '/audit').then(function (j) {
    if ($('.drawer') && S.cur === acc) logDrawer(acc, j.events, 'Stored by the HxSnap API.');
  }).catch(function (err) {
    if ($('.drawer') && S.cur === acc) drawer('Activity log', acc + ' · newest first', '<div class="callout err" role="alert"><h3>' + IC.alert + ' Could not load the activity log</h3><p>' + esc(err.message) + '</p><div class="row"><button type="button" class="btn small" data-act="log">Try again</button></div></div>', true);
  });
}
function logDrawer(acc, list, when) {
  var who = { clinician: 'Clinician', agent: 'HxSnap', model: 'Language model', ehr: 'EHR' };
  drawer('Activity log', acc + ' · newest first',
    '<p class="muted" style="font-size:13px">What HxSnap did in the background for this study, and what you changed. ' + when + '</p>' + (list.length ? '' : '<p class="none">Nothing yet.</p>') + '<ol class="alist">' +
    list.map(function (x) {
      return '<li class="arow"><time class="mono">' + hhmmss(x.t) + '</time><span class="apill ' + (x.actor === 'clinician' ? 'clin' : x.actor) + '">' + esc(who[x.actor] + (x.to && x.to !== x.actor ? ' → ' + who[x.to] : '')) + '</span>' +
        '<div class="aev"><span>' + esc(x.action) + '</span>' + (x.stage ? ' <span class="astage">' + esc(STAGES[x.stage - 1]) + '</span>' : '') +
        (x.detail != null ? '<details class="adet"><summary>Details</summary><pre class="raw">' + hl(x.detail) + '</pre></details>' : '') + '</div></li>';
    }).join('') + '</ol>', true);
}
function hhmmss(t) { var d = new Date(t); return [d.getHours(), d.getMinutes(), d.getSeconds()].map(function (x) { return (x < 10 ? '0' : '') + x; }).join(':'); }

/* ---------- Clinical History ---------- */
function refreshHx(acc) {
  var d = S.drafts[acc] || { text: '', kept: false }, b = hxBadge(acc), el = $('#hxBadge');
  if (el) { el.textContent = b[0]; el.className = 'badge ' + b[1]; }
  var k = $('#keptNote'); if (k) k.hidden = !d.kept;
  var a = $('[data-act="approve"]'); if (a) a.disabled = !d.text.trim() || !!S.appr[acc];
  var h = $('#hxHint'); if (h) h.textContent = S.appr[acc] ? 'Approved. Editing the text withdraws the approval.' : 'Editable until you sign. HxSnap never overwrites what you dictate.';
  save('drafts', S.drafts); refreshList();
}

/* ---------- voice dictation: the browser's own speech recognition (Chrome, Edge, Safari) ----------
   Heard words go in at the cursor and never replace existing text; dictation.js turns spoken
   commands into punctuation, line breaks and actions. The browser sends speech to its own speech
   service; HxSnap never receives or stores audio. The activity log records which field, how long
   dictation ran and how many words it added. */
var DFIELDS = [['hxField', 'Clinical History'], ['fFind', 'Findings'], ['fImp', 'Impression']];
var DICT = null;        // the dictation under way: {id, acc, rec, t0, words, last, caret, on}
var DICT_INPUT = false; // true while dictation changes a field, so its save is marked as dictated
var CARET = {};         // field id -> where the cursor was when the field last lost focus
function listening() { return 'Listening. Say “stop dictating” or ' + (coarse() ? 'tap Dictate' : 'press Alt+D') + ' to stop.'; }
function recogniser() { return window.SpeechRecognition || window.webkitSpeechRecognition || null; }
function fieldName(id) { for (var i = 0; i < DFIELDS.length; i++) if (DFIELDS[i][0] === id) return DFIELDS[i][1]; return ''; }
function coarse() { return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches); }
function micBtn(id) {
  var ok = !!recogniser();
  return '<button type="button" class="mic' + (ok ? '' : ' off') + '" data-act="dictate" data-field="' + id + '" aria-pressed="false" aria-label="Dictate into ' + fieldName(id) + '"' +
    ' title="' + (ok ? 'Dictate into ' + fieldName(id) + ' (Alt+D)' : 'Voice dictation needs Chrome, Edge or Safari') + '">' + IC.mic + 'Dictate</button>';
}
function dictP(id) { return '<p class="dict" id="dict-' + id + '" hidden><span class="dmsg" role="status"></span><span class="dint" aria-hidden="true"></span></p>'; }
function dictLine(id, msg, interim, isErr) {
  var p = $('#dict-' + id); if (!p) return;
  p.hidden = !msg && !interim; p.className = 'dict' + (isErr ? ' err' : '');
  $('.dmsg', p).textContent = msg || ''; $('.dint', p).textContent = interim || '';
}
function setMic(id, on) {
  var b = $('.mic[data-field="' + id + '"]'); if (b) { b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }
  var f = $('#' + id); if (f) f.classList.toggle('listening', on);
}
function note(d, msg) { d.note = msg; d.noteUntil = Date.now() + 4000; dictLine(d.id, msg, ''); }
function toggleDictation(id) { if (DICT && DICT.id === id) stopDictation(); else startDictation(id); }
function startDictation(id) {
  var el = $('#' + id), acc = S.cur, Rec = recogniser(), rec;
  if (!el || !acc) return;
  if (DICT) stopDictation(null, false, true);
  if (!Rec) { dictLine(id, 'Voice dictation is not available in this browser. Use Chrome, Edge or Safari, or type here.', '', true); return; }
  try { rec = new Rec(); } catch (e) { dictLine(id, 'Voice dictation could not start in this browser.', '', true); return; }
  rec.continuous = true; rec.interimResults = true; rec.lang = 'en-US';
  var c = document.activeElement === el ? el.selectionStart : (CARET[id] != null && CARET[id] <= el.value.length ? CARET[id] : el.value.length);
  var d = DICT = { id: id, acc: acc, rec: rec, t0: Date.now(), words: 0, last: null, caret: c, on: true, starts: [Date.now()] };
  rec.onresult = function (ev) { onHeard(d, ev); };
  rec.onerror = function (ev) { if (DICT === d) onDictError(d, ev.error); };
  rec.onend = function () {
    if (!d.on) { if (d.finish) d.finish(); return; }
    // Browsers end a session after a pause. Keep listening until the radiologist stops, unless it keeps ending.
    var now = Date.now();
    d.starts = d.starts.filter(function (t) { return now - t < 10000; });
    if (d.starts.length >= 5) { stopDictation('Dictation kept stopping, so it was turned off. Press Dictate to try again.', true); return; }
    try { d.starts.push(now); rec.start(); } catch (e) { stopDictation('Dictation stopped.', true); }
  };
  try { rec.start(); } catch (e) { DICT = null; dictLine(id, 'Voice dictation could not start: ' + e.message, '', true); return; }
  if (!coarse()) { el.focus(); el.setSelectionRange(c, c); } // on a phone, focusing would open the keyboard
  setMic(id, true); dictLine(id, listening(), '');
}
/* discard: drop speech still being recognised (the page is changing); otherwise its words still land. */
function stopDictation(msg, isErr, discard) {
  var d = DICT; if (!d) return;
  DICT = null; d.on = false;
  setMic(d.id, false); dictLine(d.id, msg || '', '', isErr);
  var finished = false;
  d.finish = function () { if (!finished) { finished = true; endField(d); } };
  if (discard) { try { d.rec.abort(); } catch (e) { /* already stopped */ } d.finish(); return; }
  try { d.rec.stop(); } catch (e) { d.finish(); return; }
  setTimeout(d.finish, 1500); // in case the browser never reports the end
}
/* Logs the field's dictation and saves it now. */
function endField(d) {
  var name = fieldName(d.id), words = d.words, secs = Math.max(1, Math.round((Date.now() - d.t0) / 1000)), acc = d.acc;
  var saved = !live() ? null : d.id === 'hxField' ? (DT[acc] ? pushDraft(acc, 'dictation', true) : null) : (RT[acc] ? pushReport(acc, 'dictation', true) : null);
  if (words > 0) Promise.resolve(saved).then(function () { audit(acc, 'clinician', 'Dictated into the ' + name, { field: name, seconds: secs, words: words }); });
}
function onHeard(d, ev) {
  var late = !d.on; // results that arrive after Stop still land, but no longer drive commands or the display
  if (late && (d.acc !== S.cur || !$('#' + d.id))) return;
  if (!late && DICT !== d) return;
  var interim = '';
  for (var i = ev.resultIndex; i < ev.results.length; i++) {
    var res = ev.results[i];
    if (res.isFinal) { if (!applyHeard(d, res[0].transcript, late)) return; }
    else interim += res[0].transcript;
  }
  if (DICT === d) dictLine(d.id, Date.now() < (d.noteUntil || 0) ? d.note : listening(), interim);
}
/* Returns whether dictation is still going in the same session. */
function applyHeard(d, transcript, late) {
  var tokens = window.HxDictation.parse(transcript), batch = [];
  for (var i = 0; i < tokens.length; i++) {
    var t = tokens[i];
    if (t.type !== 'cmd') { batch.push(t); continue; }
    if (batch.length) { dictInsert(d, batch); batch = []; }
    if (late) continue;
    if (t.cmd === 'stop') { stopDictation(); return false; }
    if (t.cmd === 'undo') dictUndo(d);
    if (t.cmd === 'next') nextField(d);
  }
  if (batch.length) dictInsert(d, batch);
  return late || DICT === d;
}
function caretOf(d, el) { return document.activeElement === el ? el.selectionStart : (d.caret != null && d.caret <= el.value.length ? d.caret : null); }
function dictInsert(d, tokens) {
  var el = $('#' + d.id); if (!el) return;
  var r = window.HxDictation.insert(el.value, caretOf(d, el), tokens);
  if (r.value === el.value) return;
  el.value = r.value; d.caret = r.caret; d.last = r.chunk; d.words += window.HxDictation.words(r.chunk.text);
  if (document.activeElement === el) el.setSelectionRange(r.caret, r.caret);
  dictChanged(el);
}
function dictUndo(d) {
  var el = $('#' + d.id), r = el && d.last ? window.HxDictation.remove(el.value, d.last) : null;
  if (!r) { note(d, 'Nothing to delete: the last dictated phrase was already removed or has been edited.'); return; }
  d.words = Math.max(0, d.words - window.HxDictation.words(d.last.text)); d.last = null;
  el.value = r.value; d.caret = r.caret;
  if (document.activeElement === el) el.setSelectionRange(r.caret, r.caret);
  dictChanged(el); note(d, 'Deleted the last dictated phrase.');
}
function dictChanged(el) { DICT_INPUT = true; try { el.dispatchEvent(new Event('input', { bubbles: true })); } finally { DICT_INPUT = false; } }
function nextField(d) {
  var ids = DFIELDS.map(function (f) { return f[0]; }), nx = ids[ids.indexOf(d.id) + 1], el = nx && $('#' + nx);
  if (!el) { note(d, 'Impression is the last field. Say “stop dictating” when you are done.'); return; }
  endField(d); setMic(d.id, false); dictLine(d.id, '', '');
  d.id = nx; d.t0 = Date.now(); d.words = 0; d.last = null; d.caret = el.value.length;
  if (!coarse()) { el.focus(); el.setSelectionRange(d.caret, d.caret); }
  setMic(nx, true); dictLine(nx, listening(), '');
}
function onDictError(d, code) {
  if (code === 'no-speech' || code === 'aborted') return; // a pause: the session restarts when it ends
  stopDictation({
    'not-allowed': 'Microphone access is blocked. Allow the microphone for this site in the browser’s settings, then press Dictate again.',
    'service-not-allowed': 'This browser’s speech service is turned off or unavailable.',
    'audio-capture': 'No microphone was found. Connect one, then press Dictate again.',
    'network': 'Dictation needs a network connection: this browser turns speech into text on its own speech service.',
    'language-not-supported': 'This browser cannot recognise US English speech.'
  }[code] || 'Dictation stopped (' + code + ').', true);
}

/* ---------- router ---------- */
function render() {
  stopDictation(null, false, true);
  closeDrawer();
  var h = (location.hash || '#home').slice(1), m;
  if (h !== 'login') S.back = h;
  if (h === 'login') app.innerHTML = viewLogin();
  else if (h === 'reading') { app.innerHTML = viewReading(); if (live()) checkLive(); }
  else if ((m = h.match(/^reading-(ACC-\d+)$/)) && exam(m[1])) { S.cur = m[1]; save('cur', S.cur); app.innerHTML = viewReading(); startRun(m[1]); refreshHx(m[1]); if (live()) checkLive(); }
  else if (h === 'how') { app.innerHTML = viewHome(); var el = $('#how'); if (el) el.scrollIntoView(); return; }
  else app.innerHTML = viewHome();
  if (!/^reading-/.test(h)) window.scrollTo(0, 0);
  if (h === 'login') { var nm = $('#nm'); if (nm) nm.focus(); }
}
window.addEventListener('hashchange', render);

/* ---------- events ---------- */
document.addEventListener('submit', function (ev) {
  ev.preventDefault();
  if (ev.target.id !== 'loginForm') return;
  var name = $('#nm').value.trim();
  if (!name) { $('#err').textContent = 'Type your name to continue.'; $('#nm').focus(); return; }
  S.user = { name: name.slice(0, 40), role: $('#role').value }; save('user', S.user);
  location.hash = '#' + (/^reading/.test(S.back) ? S.back : 'reading');
});
document.addEventListener('click', function (ev) {
  var t = ev.target.closest('[data-act],[data-src],[data-acc]');
  if (!t) return;
  if (t.hasAttribute('data-src')) { openSource(t.getAttribute('data-src'), t.getAttribute('data-all'), t.getAttribute('data-fact')); return; }
  if (t.hasAttribute('data-acc')) { location.hash = '#reading-' + t.getAttribute('data-acc'); return; }
  var a = t.getAttribute('data-act'), acc = S.cur;
  if (a === 'signout') { S.user = null; save('user', null); render(); return; }
  if (a === 'closeDrawer') { closeDrawer(); return; }
  if (a === 'chart') { openChart(); return; }
  if (a === 'log') { openLog(); return; }
  if (a === 'export') { openExport(); return; }
  if (a === 'resend') { if (S.appr[S.cur] && S.drafts[S.cur]) { sendToDictation(S.cur, S.drafts[S.cur].text); closeDrawer(); } return; }
  if (a === 'mode-live' || a === 'mode-replay') {
    var want = a === 'mode-live' ? 'live' : 'replay';
    S.fallback = null;
    if (want !== S.mode) useMode(want);
    render();
    return;
  }
  if (!acc) return;
  if (a === 'dictate') { toggleDictation(t.getAttribute('data-field')); return; }
  if (a === 'rerun' && live()) { audit(acc, 'clinician', 'Ran HxSnap again', null); startLive(acc, false); return; }
  var d = S.drafts[acc] || (S.drafts[acc] = { text: '', origin: 'none', kept: false });
  if (a === 'approve') {
    if (live()) { approveLive(acc, t); return; }
    S.appr[acc] = { by: clinicianName(), at: Date.now() }; save('appr', S.appr); audit(acc, 'clinician', 'Approved the Clinical History', { text: d.text }, null, 5); refreshHx(acc); sendToDictation(acc, d.text);
  }
  else if (a === 'clear') {
    S.drafts[acc] = { text: '', origin: 'none', kept: false };
    if (S.appr[acc]) { delete S.appr[acc]; save('appr', S.appr); }
    if (live()) pushDraft(acc, 'clear', true); else audit(acc, 'clinician', 'Cleared the Clinical History', null);
    var f = $('#hxField'); if (f) { f.value = ''; f.focus(); }
    refreshHx(acc);
  }
  else if (a === 'append') {
    d.text = d.text.replace(/\s+$/, '') + '\n' + exam(acc).macro; d.origin = 'user'; d.kept = false;
    if (live()) pushDraft(acc, 'append', true); else audit(acc, 'clinician', 'Added HxSnap’s draft below their own text', null);
    $('#hxField').value = d.text; refreshHx(acc);
  }
});
document.addEventListener('keydown', function (ev) {
  if (ev.key === 'Escape' && drawerRoot.innerHTML) closeDrawer();
  // Alt+D (Option+D on a Mac) starts or stops dictation: in the focused report field, else Findings.
  if (ev.altKey && !ev.ctrlKey && !ev.metaKey && ev.code === 'KeyD' && S.cur && $('#fFind')) {
    ev.preventDefault();
    if (DICT) stopDictation(); else startDictation(fieldName(ev.target.id) ? ev.target.id : 'fFind');
  }
});
document.addEventListener('focusout', function (ev) { if (fieldName(ev.target.id)) CARET[ev.target.id] = ev.target.selectionStart; });
function reportInput(id, value, typed) {
  var acc = S.cur, r = S.report[acc] || (S.report[acc] = { findings: '', impression: '' });
  r[id === 'fFind' ? 'findings' : 'impression'] = value; r.touched = true;
  if (live()) pushReport(acc, typed ? 'edit' : 'dictation', false); else save('report', S.report);
}
document.addEventListener('input', function (ev) {
  if ((ev.target.id === 'fFind' || ev.target.id === 'fImp') && S.cur) { reportInput(ev.target.id, ev.target.value, !DICT_INPUT); return; }
  if (ev.target.id !== 'hxField' || !S.cur) return;
  var acc = S.cur, d = S.drafts[acc] || (S.drafts[acc] = { text: '', origin: 'none', kept: false });
  d.text = ev.target.value;
  if (d.text.trim() === '') { d.origin = 'none'; d.kept = false; } else if (d.text !== exam(acc).macro) d.origin = 'user';
  if (S.appr[acc]) { delete S.appr[acc]; save('appr', S.appr); if (!live()) audit(acc, 'clinician', 'Edited the Clinical History; approval withdrawn', null); }
  if (live()) pushDraft(acc, DICT_INPUT ? 'dictation' : 'edit', false);
  refreshHx(acc);
});
document.addEventListener('change', function (ev) {
  if ((ev.target.id === 'fFind' || ev.target.id === 'fImp') && S.cur) {
    if (live()) pushReport(S.cur, 'edit', true); else audit(S.cur, 'clinician', 'Edited the ' + fieldName(ev.target.id), { text: ev.target.value });
    return;
  }
  if (ev.target.id !== 'hxField' || !S.cur) return;
  if (live()) pushDraft(S.cur, 'edit', true); else audit(S.cur, 'clinician', 'Edited the Clinical History', { text: ev.target.value });
});

render();
})();
