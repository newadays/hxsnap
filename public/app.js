/* HxSnap demo. Patients and records come from Synthea (FHIR R4); imaging orders are added for the demo.
   Two modes, switched on the worklist:
   - Live (default): the agent runs on the HxSnap API (a Cloudflare Worker calling Claude) and its events
     stream in; drafts, approvals and clinician events are stored by the API.
   - Replay: the agent's steps are replayed from the trace in data.js and state stays in sessionStorage.
   Replay is also the automatic fallback when the API cannot be reached, so the demo never breaks. */
(function () {
'use strict';

var D = window.HX_DATA;
var app = document.getElementById('app');
var drawerRoot = document.getElementById('drawerRoot');
var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- state ---------- */
function load(k, dflt) { try { var v = sessionStorage.getItem('hx.' + k); return v ? JSON.parse(v) : dflt; } catch (e) { return dflt; } }
var REPLAY_ONLY = { runs: 1, drafts: 1, appr: 1, audit: 1 }; // Live mode keeps these in the API instead
function save(k, v) { if (REPLAY_ONLY[k] && S.mode === 'live') return; try { sessionStorage.setItem('hx.' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable: keep in memory */ } }
/* Each mode has its own study state; S.runs, S.drafts, S.appr, S.audit and R point at the current one. */
var STORE = {
  replay: { runs: load('runs', {}), drafts: load('drafts', {}), appr: load('appr', {}), audit: load('audit', {}), R: {} },
  live: { runs: {}, drafts: {}, appr: {}, audit: {}, R: {} }
};
var S = {
  user: load('user', null), cohort: load('cohort', false),
  runs: null,                   // acc -> {done:true} once the agent has finished
  drafts: null,                 // acc -> {text, origin, kept}
  appr: null,                   // acc -> {by, at}
  audit: null,                  // acc -> [{t, actor, to, action, detail}], oldest first
  cur: load('cur', null),       // accession in context
  ptab: 'overview', afilter: 'all', pending: null, view: null,
  mode: load('mode', 'live'),   // 'live' or 'replay'
  fallback: null,               // why Live fell back to Replay, if it did
  liveStatus: {},               // acc -> status from GET /api/worklist
  auditState: {}                // acc -> 'loading' | 'error' for the Live audit trail
};
var R;      // agent runs in the current mode: acc -> {i, playing, timer, done} (Live adds stages, error)
var L = {}; // Live exams: acc -> an object shaped like a data.js exam, filled from the run's events
function useMode(m, remember) {
  S.mode = m; if (remember !== false) save('mode', m); // a fallback to Replay is not the user's choice
  var st = STORE[m]; S.runs = st.runs; S.drafts = st.drafts; S.appr = st.appr; S.audit = st.audit; R = st.R;
}
useMode(S.mode === 'replay' ? 'replay' : 'live');
function live() { return S.mode === 'live'; }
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
var API_BASE = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? 'http://localhost:8787' : 'https://hxsnap-api.workhelio.workers.dev';
function api(method, path, body) {
  return fetch(API_BASE + path, { method: method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
    .then(function (r) {
      if (r.ok) return r.json();
      return r.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.message || j.error || ('HTTP ' + r.status)); });
    });
}
function fallBack(why) {
  if (!live()) return;
  S.fallback = why;
  useMode('replay', false);
  render();
}
/* The API must answer the worklist route; anything else (offline, not deployed, error) means Replay. */
function checkLive() {
  return api('GET', '/api/worklist').then(function (w) {
    w.orders.forEach(function (o) { S.liveStatus[o.acc] = o.status; });
    refreshPills();
    return true;
  }).catch(function () { fallBack('The live HxSnap API could not be reached, so this session is replaying recorded runs.'); return false; });
}
function refreshPills() { $$('[data-status]').forEach(function (x) { var s = stateOf(x.getAttribute('data-status')); x.className = 'pill ' + s[1]; x.textContent = s[0]; }); }
function notice() {
  if (S.fallback && !live()) return '<div class="notice" role="status">' + IC.alert + '<span>' + esc(S.fallback) + '</span><button type="button" class="btn small" data-act="mode-live">Try Live again</button></div>';
  return '';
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
  close: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'
};


/* ---------- chrome: one navigation for every screen ---------- */
function bar(active) {
  var nav = '';
  if (S.user) {
    var c = S.cur && exam(S.cur) ? S.cur : null;
    var items = [['worklist', 'Worklist', '#worklist'], ['patient', 'Patient', c && '#study-' + c + '-patient'], ['briefing', 'AI Briefing', c && '#study-' + c],
                 ['imaging', 'Imaging', c && '#study-' + c + '-imaging'], ['audit', 'Audit trail', c && '#study-' + c + '-audit']];
    nav = '<nav class="nav" aria-label="Sections">' + items.map(function (it) {
      if (!it[2]) return '<span class="navx" aria-disabled="true" title="Open a study from the worklist first">' + it[1] + '</span>';
      return '<a href="' + it[2] + '"' + (active === it[0] ? ' aria-current="page"' : '') + '>' + it[1] + '</a>';
    }).join('') + '</nav>';
  }
  var right = S.user
    ? '<span class="who"><span class="avatar" style="width:30px;height:30px;font-size:12px">' + esc(initials(S.user.name)) + '</span><span class="whoname">' + esc(S.user.name) + '</span></span><button type="button" class="btn small" data-act="signout">Sign out</button>'
    : '<a class="btn small" href="#login">Sign in</a>';
  return '<header class="bar"><div class="wrap"><a class="logo" href="#home">' + LOGO + 'HxSnap</a>' + nav +
    '<span class="spacer"></span><span class="syn">Synthetic data</span>' + right + '</div></header>';
}

/* ---------- status ---------- */
function stateOf(acc) {
  if (S.appr[acc]) return ['Approved', 'ready'];
  var r = R[acc];
  if (live() && (!r || r.loading)) {
    var srv = S.liveStatus[acc];
    return srv === 'Approved' ? ['Approved', 'ready'] : srv === 'Agent running' ? ['Agent running', 'blue'] : srv === 'Awaiting approval' ? ['Awaiting your approval', 'urgent'] : ['Not opened', 'routine'];
  }
  if (live() && r.done && r.error) return ['Run stopped', 'urgent'];
  if (r && !r.done) return ['Agent running', 'blue'];
  if ((r && r.done) || S.runs[acc]) return ['Awaiting your approval', 'urgent'];
  return ['Not opened', 'routine'];
}
function statusPill(acc) { var s = stateOf(acc); return '<span class="pill ' + s[1] + '" data-status="' + acc + '">' + esc(s[0]) + '</span>'; }

/* ---------- worklist ---------- */
function viewWorklist() {
  var rows = D.exams.slice().sort(function (a, b) { return prio(a) - prio(b) || a.time.localeCompare(b.time); });
  function pr(e) { return '<span class="pill ' + e.priority.toLowerCase() + '">' + esc(e.priority) + '</span>'; }
  var table = '<table class="wl-table"><thead><tr><th>Priority</th><th>Time</th><th>Patient</th><th>Exam</th><th>Indication on order</th><th>HxSnap</th></tr></thead><tbody>' +
    rows.map(function (e) {
      var p = patient(e.patient);
      return '<tr data-acc="' + e.acc + '" tabindex="0"' + (e.acc === S.cur ? ' class="cur"' : '') + '><td>' + pr(e) + '</td><td class="num">' + esc(e.time) + '</td>' +
        '<td class="wl-pt"><b>' + esc(p.name) + '</b><span>' + p.age + ' ' + sexShort(p) + ' · ' + esc(p.mrn) + '</span></td>' +
        '<td><b style="font-weight:600">' + esc(e.exam) + '</b><br><span class="muted mono" style="font-size:12px">' + esc(e.acc) + '</span></td>' +
        '<td class="ind">“' + esc(e.indication) + '”</td><td>' + statusPill(e.acc) + '</td></tr>';
    }).join('') + '</tbody></table>';
  var cards = '<div class="wl-cards">' + rows.map(function (e) {
    var p = patient(e.patient);
    return '<button type="button" class="wl-card" data-acc="' + e.acc + '"><div class="row">' + pr(e) + '<span class="num muted">' + esc(e.time) + '</span>' + statusPill(e.acc) + '</div>' +
      '<b>' + esc(e.exam) + '</b><span>' + esc(p.name) + ' · ' + p.age + ' ' + sexShort(p) + '</span><span class="ind">“' + esc(e.indication) + '”</span></button>';
  }).join('') + '</div>';
  return bar('worklist') + '<main class="wrap page"><div class="page-head"><div><p class="eyebrow">' + esc(fdate(D.generatedOn)) + '</p><h1>Reading worklist</h1>' +
    '<p>Open a study the way you would in PACS. HxSnap starts as soon as the accession opens and waits for your approval before anything is final.</p>' +
    '<p class="muted" style="font-size:13px;margin-top:6px">' + (live() ? 'Live: the agent runs on the HxSnap API with Claude, and your drafts and approvals are saved there.' : 'Replay: recorded runs from the demo data; nothing leaves this browser tab.') + '</p></div>' +
    '<div class="row" style="gap:8px;align-items:center">' + modeSwitch() + '<a class="btn small" href="#generate">Synthetic cohort</a></div></div>' +
    notice() + '<div class="card wl">' + table + '</div>' + cards + '</main>' + foot();
}
function modeSwitch() {
  return '<div class="modesw" role="group" aria-label="How HxSnap runs">' +
    '<button type="button" class="tab" data-act="mode-live" aria-pressed="' + live() + '" aria-selected="' + live() + '" title="Run the agent live on the HxSnap API">Live</button>' +
    '<button type="button" class="tab" data-act="mode-replay" aria-pressed="' + !live() + '" aria-selected="' + !live() + '" title="Replay recorded runs; no model calls">Replay</button></div>';
}
function prio(e) { return { STAT: 0, Urgent: 1, Routine: 2 }[e.priority]; }

/* ---------- study banner, shared by Patient, AI Briefing, Imaging and Audit trail ---------- */
function banner(e) {
  var p = patient(e.patient);
  return '<section class="card banner" aria-label="Study in context"><div class="pt"><span class="avatar" style="width:44px;height:44px;background:' + avatarColor(p.id) + '">' + esc(initials(p.name)) + '</span>' +
    '<div><b>' + esc(p.name) + '</b><span class="muted" style="font-size:13px">' + p.age + ' ' + sexShort(p) + ' · ' + esc(p.mrn) + '</span></div></div>' +
    '<div class="kv"><span>Exam</span><b>' + esc(e.exam) + '</b></div>' +
    '<div class="kv"><span>Accession</span><b class="mono" style="font-size:13px">' + esc(e.acc) + '</b></div>' +
    '<div class="kv"><span>Indication on order</span><b>“' + esc(e.indication) + '”</b></div>' +
    '<div class="kv"><span>Priority</span><b>' + esc(e.priority) + ' · ' + esc(e.orderedBy) + '</b></div>' +
    '<div class="acts">' + statusPill(e.acc) + '</div></section>';
}

/* ---------- audit trail ---------- */
var ACTOR = { clinician: 'Clinician', agent: 'HxSnap agent', model: 'Language model', ehr: 'EHR' };
function audit(acc, actor, action, detail, to) {
  if (live()) {
    // The API records the agent's events itself; clinician events are sent to it.
    if (actor === 'clinician') api('POST', '/api/studies/' + acc + '/events', { action: action, detail: detail == null ? undefined : detail }).catch(function () {});
    return { t: Date.now(), actor: actor, to: to || null, action: action, detail: detail };
  }
  var list = S.audit[acc] || (S.audit[acc] = []);
  var ev = { t: Date.now(), actor: actor, to: to || null, action: action, detail: detail == null ? null : detail };
  list.push(ev);
  save('audit', S.audit);
  var n = $('#auditCount'); if (n) n.textContent = list.length;
  return ev;
}
function hhmmss(t) { var d = new Date(t); return [d.getHours(), d.getMinutes(), d.getSeconds()].map(function (x) { return (x < 10 ? '0' : '') + x; }).join(':'); }

/* ---------- the agent: five stages ---------- */
var STAGES = [
  ['Retrieve patient records', 'Search relevant FHIR resources and historical encounters.'],
  ['Extract relevant clinical facts', 'Identify symptoms, medical history, medications and relevant labs.'],
  ['Verify and reconcile information', 'Check source records, dates, conflicting facts and missing information.'],
  ['Generate clinical history', 'Create a concise, structured clinical briefing.'],
  ['Radiologist review and approval', 'You review and approve before anything is final.']
];
function bounds(e) {
  if (e._b) return e._b;
  function at(prefix) { for (var i = 0; i < e.steps.length; i++) if (e.steps[i].chip.indexOf(prefix) === 0) return i; return e.steps.length; }
  e._b = [0, at('Extract concise facts'), at('Verify every fact'), at('Write the briefing'), e.steps.length];
  return e._b;
}
function stageInfo(acc) {
  var e = exam(acc), r = R[acc];
  if (live()) {
    // Live: each stage's state comes from the stream's stage events.
    var lr = r || { stages: [], done: false };
    var st = [0, 1, 2, 3].map(function (k) { var x = (lr.stages || [])[k]; return !x ? 'pending' : x.status === 'complete' ? 'done' : x.status === 'failed' ? 'failed' : 'run'; });
    st.push(S.appr[acc] ? 'done' : (lr.done && !lr.error ? 'run' : 'pending'));
    return { i: e.steps.length, st: st, b: [0, 0, 0, 0, e.steps.length], e: e };
  }
  var b = bounds(e);
  var i = r ? r.i : (S.runs[acc] ? e.steps.length : 0);
  var out = [];
  var running = r && !r.done;
  for (var k = 0; k < 4; k++) out.push(i >= b[k + 1] ? 'done' : (running && i >= b[k]) ? 'run' : 'pending');
  out.push(S.appr[acc] ? 'done' : (i >= e.steps.length ? 'run' : 'pending'));
  return { i: i, st: out, b: b, e: e };
}
function stepDelay(s) { var base = reduceMotion ? 450 : 850; return s.frm === 'agent' && s.to === 'agent' ? base * 2.6 : base; }
function ensureRun(acc) {
  if (live()) { ensureLive(acc); return; }
  if (R[acc]) return;
  var e = exam(acc);
  if (S.runs[acc]) { R[acc] = { i: e.steps.length, playing: false, timer: null, done: true }; return; }
  R[acc] = { i: 0, playing: true, timer: null, done: false };
  if (!S.drafts[acc]) S.drafts[acc] = { text: '', origin: 'none', kept: false };
  audit(acc, 'clinician', 'Opened the study; HxSnap started', { accession: acc, exam: e.exam });
  schedule(acc);
}
function schedule(acc) {
  var r = R[acc]; clearTimeout(r.timer);
  if (!r.playing || r.done) return;
  var e = exam(acc), s = e.steps[Math.min(r.i, e.steps.length - 1)];
  r.timer = setTimeout(function () { advance(acc, true); }, stepDelay(s));
}
function advance(acc, keepGoing) {
  var r = R[acc], e = exam(acc);
  if (r.done) return;
  var s = e.steps[r.i];
  var ev = audit(acc, s.frm, s.chip, s.payload, s.to), b = bounds(e);
  ev.stage = r.i >= b[3] ? 4 : r.i >= b[2] ? 3 : r.i >= b[1] ? 2 : 1; save('audit', S.audit);
  r.i++;
  if (r.i >= e.steps.length) complete(acc); else if (keepGoing) schedule(acc);
  onRunChange(acc);
}
function complete(acc) {
  var r = R[acc]; r.done = true; r.playing = false; clearTimeout(r.timer);
  S.runs[acc] = { done: true }; save('runs', S.runs);
  var d = S.drafts[acc] || (S.drafts[acc] = { text: '', origin: 'none', kept: false });
  var macro = exam(acc).macro;
  if (d.text.trim() === '') { d.text = macro; d.origin = 'hxsnap'; d.kept = false; audit(acc, 'agent', 'Inserted the draft into the report’s Clinical History field', { text: macro }); }
  else if (!(d.origin === 'hxsnap' && d.text === macro)) { d.kept = true; audit(acc, 'agent', 'Left the radiologist’s own Clinical History text unchanged and offered the draft', null); }
  save('drafts', S.drafts);
  var w = audit(acc, 'agent', 'Waiting for radiologist approval', null); w.stage = 5; save('audit', S.audit);
}
function skip(acc) { var r = R[acc]; if (!r || r.done) return; clearTimeout(r.timer); while (!r.done) advance(acc, false); onRunChange(acc); }
function replay(acc) {
  if (live()) { audit(acc, 'clinician', 'Ran HxSnap again', null); startLive(acc, false); return; }
  var r = R[acc]; if (r) clearTimeout(r.timer);
  delete S.runs[acc]; save('runs', S.runs);
  R[acc] = { i: 0, playing: true, timer: null, done: false };
  audit(acc, 'clinician', 'Replayed the agent run', null);
  schedule(acc); onRunChange(acc, true);
}
function onRunChange(acc, full) {
  $$('[data-status="' + acc + '"]').forEach(function (el) { var s = stateOf(acc); el.className = 'pill ' + s[1]; el.textContent = s[0]; });
  if (S.view !== 'briefing' || S.cur !== acc) return;
  var ap = $('#agentPanel'); if (ap) ap.innerHTML = agentPanel(acc);
  var info = stageInfo(acc);
  var key = info.st.join(',') + (info.st[0] === 'run' ? info.i : '');
  var c = $('#briefCenter');
  if (c && (full || c.getAttribute('data-k') !== key)) { c.innerHTML = briefCenter(acc); c.setAttribute('data-k', key); }
  var h = $('#histPanel');
  if (h && (full || h.getAttribute('data-k') !== String(R[acc].done))) { h.innerHTML = histPanel(acc); h.setAttribute('data-k', String(R[acc].done)); }
}

/* ---------- Live runs: events streamed from POST /api/studies/:acc/run ---------- */
var LIVE_DOWN = 'The live HxSnap API could not be reached, so this session is replaying recorded runs.';
function blankLive(acc) {
  var e = recorded(acc), x = {};
  Object.keys(e).forEach(function (k) { x[k] = e[k]; });
  x.steps = []; x.sections = e.sections.map(function (s) { return { key: s.key, title: s.title, items: [] }; });
  x.missing = []; x.discrepancies = []; x.leftOut = []; x.leftOutCount = 0; x.sensitiveHidden = 0;
  x.macro = ''; x.question = ''; x.kept = 0; x.screened = 0; x.metrics = { resourceTypes: 0, screened: 0, kept: 0 }; x._b = null;
  return x;
}
function applyBriefing(acc, b) {
  var x = L[acc];
  ['sections', 'missing', 'discrepancies', 'leftOut', 'leftOutCount', 'sensitiveHidden', 'screened', 'kept', 'technique', 'profileName', 'metrics', 'question'].forEach(function (k) { if (b[k] !== undefined) x[k] = b[k]; });
  R[acc].briefing = true;
}
/* Opening a study in Live mode: show the stored run if there is one, otherwise start one. */
function ensureLive(acc) {
  if (R[acc]) return;
  L[acc] = blankLive(acc);
  var r = R[acc] = { loading: true, done: false, playing: false, stages: [], error: null, got: 0 };
  if (!S.drafts[acc]) S.drafts[acc] = { text: '', origin: 'none', kept: false };
  api('GET', '/api/studies/' + acc).then(function (s) {
    if (R[acc] !== r) return;
    S.liveStatus[acc] = s.status;
    S.drafts[acc] = { text: s.draft.text, origin: s.draft.origin, kept: false };
    if (s.approval) S.appr[acc] = { by: s.approval.by, at: s.approval.approvedAt }; else delete S.appr[acc];
    if (s.status === 'Agent running') { r.loading = false; r.elsewhere = true; onRunChange(acc, true); setTimeout(function () { pollLive(acc, r); }, 3000); return; }
    if (s.briefing || s.error) hydrate(acc, s); else startLive(acc, true);
  }).catch(function () { if (R[acc] === r) fallBack(LIVE_DOWN); });
}
function pollLive(acc, r) {
  if (R[acc] !== r) return;
  api('GET', '/api/studies/' + acc).then(function (s) {
    if (R[acc] !== r) return;
    if (s.status === 'Agent running') { setTimeout(function () { pollLive(acc, r); }, 3000); return; }
    hydrate(acc, s);
  }).catch(function () { if (R[acc] === r) stopLive(acc, 'Lost the connection to HxSnap while another session was running it.'); });
}
/* A finished (or stopped) run stored by the API. */
function hydrate(acc, s) {
  var r = R[acc] = { done: true, playing: false, got: 1, error: s.error && s.error.stage ? s.error : null,
    stages: s.stages.slice(0, 4).map(function (x) { return x.status === 'pending' ? null : { status: x.status, detail: x.detail }; }) };
  L[acc] = blankLive(acc);
  if (s.briefing) applyBriefing(acc, s.briefing);
  if (s.history) L[acc].macro = s.history.text;
  if (!r.error) S.runs[acc] = { done: true };
  var d = S.drafts[acc];
  if (s.history && d.text.trim() !== '' && !(d.origin === 'hxsnap' && d.text === s.history.text)) d.kept = true;
  onRunChange(acc, true);
}
function startLive(acc, opened) {
  var r = R[acc] = { done: false, playing: true, stages: [], error: null, got: 0 };
  L[acc] = blankLive(acc);
  delete S.runs[acc];
  if (!S.drafts[acc]) S.drafts[acc] = { text: '', origin: 'none', kept: false };
  if (opened) audit(acc, 'clinician', 'Opened the study; HxSnap started', { accession: acc, exam: L[acc].exam });
  onRunChange(acc, true);
  fetch(API_BASE + '/api/studies/' + acc + '/run', { method: 'POST' }).then(function (res) {
    if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
    var reader = res.body.getReader(), dec = new TextDecoder(), buf = '';
    function pump() {
      return reader.read().then(function (c) {
        if (c.done) { if (!r.done) stopLive(acc, 'The connection to HxSnap closed before the run finished.'); return; }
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
    if (r.done || R[acc] !== r) return;
    if (!r.got) fallBack(LIVE_DOWN);
    else stopLive(acc, 'Lost the connection to HxSnap during stage ' + currentStage(r) + '.');
  });
}
function currentStage(r) { for (var k = 3; k >= 0; k--) if (r.stages[k]) return k + 1; return 1; }
function stopLive(acc, message) {
  var r = R[acc]; if (!r || r.done) return;
  var k = currentStage(r) - 1;
  r.stages[k] = { status: 'failed', detail: message };
  r.error = { stage: k + 1, message: message, partial: !!r.briefing };
  r.done = true; r.playing = false; r.elsewhere = false;
  onRunChange(acc, true);
}
function onLiveEvent(acc, r, kind, data) {
  if (R[acc] !== r) return; // a newer run replaced this one
  r.got++;
  var x = L[acc];
  if (kind === 'step') x.steps.push(data);
  else if (kind === 'stage') { if (data.stage <= 4) r.stages[data.stage - 1] = { status: data.status, detail: data.detail }; }
  else if (kind === 'briefing') applyBriefing(acc, data);
  else if (kind === 'history_draft') x.macro = data.text;
  else if (kind === 'waiting_for_approval') { complete(acc); refreshStatuses(); }
  else if (kind === 'error') {
    r.error = data; r.done = true; r.playing = false;
    if (data.stage <= 4) r.stages[data.stage - 1] = { status: 'failed', detail: data.message };
    refreshStatuses();
  }
  onRunChange(acc, kind !== 'step');
}
function refreshStatuses() {
  api('GET', '/api/worklist').then(function (w) { w.orders.forEach(function (o) { S.liveStatus[o.acc] = o.status; }); refreshPills(); }).catch(function () {});
}

/* ---------- Live drafts: saved through the API (it audits edits and withdraws approvals) ---------- */
var DT = {};
function pushDraft(acc, reason, now) {
  clearTimeout(DT[acc]);
  var go = function () {
    delete DT[acc];
    var d = S.drafts[acc] || { text: '' };
    return api('PUT', '/api/studies/' + acc + '/draft', { text: d.text, reason: reason }).then(function (j) {
      saveError('');
      if (j.withdrawn && S.appr[acc]) { delete S.appr[acc]; refreshHistoryBits(acc); }
    }).catch(function (err) { saveError('Not saved: ' + err.message + '. Your text is kept here and saved with your next edit.'); });
  };
  if (now) return go();
  DT[acc] = setTimeout(go, 700);
  return null;
}
function flushDraft(acc) { return DT[acc] ? pushDraft(acc, 'edit', true) : Promise.resolve(); }
function saveError(msg) { var el = $('#saveErr'); if (el) { el.textContent = msg; el.hidden = !msg; } }
function approveLive(acc, btn) {
  var text = S.drafts[acc].text;
  btn.disabled = true; btn.textContent = 'Approving…';
  flushDraft(acc).then(function () { return api('POST', '/api/studies/' + acc + '/approve', { by: clinicianName(), text: text }); }).then(function (j) {
    S.appr[acc] = { by: j.approval.by, at: j.approval.approvedAt }; S.liveStatus[acc] = 'Approved';
    btn.textContent = 'Approve for report'; saveError(''); refreshHistoryBits(acc);
  }).catch(function (err) { btn.disabled = false; btn.textContent = 'Approve for report'; saveError('Not approved: ' + err.message + '. Try again.'); });
}

/* ---------- AI Briefing ---------- */
var MINI = {
  clinician: function () { return '<span class="avatar" style="width:26px;height:26px;font-size:10px">' + esc(initials(clinicianName())) + '</span>'; },
  agent: function () { return sized(IC.agent, 24); }, model: function () { return sized(IC.model, 24); }, ehr: function () { return sized(IC.ehr, 24); }
};
function agentPanel(acc) {
  var info = stageInfo(acc), e = info.e, r = R[acc] || { done: true, playing: false };
  var last = info.i > 0 ? e.steps[Math.min(info.i, e.steps.length) - 1] : null;
  var actors = ['clinician', 'agent', 'model', 'ehr'].map(function (k) {
    var on = last && !r.done && (last.frm === k || last.to === k);
    return '<span class="actor' + (on ? ' on' + (k === 'ehr' ? ' ehr' : '') : '') + '" title="' + ACTOR[k] + '">' + MINI[k]() + '<small>' + { clinician: 'You', agent: 'HxSnap', model: 'Model', ehr: 'EHR' }[k] + '</small></span>';
  }).join('<span class="actor-line" aria-hidden="true"></span>');
  var verify = e.steps[info.b[2]] ? e.steps[info.b[2]].payload : {};
  var details = live() ? [0, 1, 2, 3].map(function (k) { return (r.stages && r.stages[k] && r.stages[k].detail) || ''; }).concat([
    S.appr[acc] ? 'Approved by ' + S.appr[acc].by + ' at ' + hhmmss(S.appr[acc].at) : 'Review the history, then approve it']) : [
    e.screened.toLocaleString() + ' records screened across ' + e.metrics.resourceTypes + ' resource types',
    e.kept + ' facts extracted, each linked to a source record',
    verify.facts_checked + ' facts checked: ' + verify.with_source + ' linked to a source' + (verify.facts_checked - verify.with_source ? ', ' + (verify.facts_checked - verify.with_source) + ' confirmed absent' : '') + ' · ' + plural(e.discrepancies.length, 'conflict') + ' · ' + plural(e.missing.length, 'gap'),
    'Briefing ready and Clinical History drafted',
    S.appr[acc] ? 'Approved by ' + S.appr[acc].by + ' at ' + hhmmss(S.appr[acc].at) : 'Review the history, then approve it'
  ];
  var items = STAGES.map(function (s, k) {
    var st = info.st[k];
    var label = st === 'done' ? 'Complete' : st === 'failed' ? 'Stopped' : st === 'run' ? (k === 4 ? 'Waiting for you' : 'In progress') : 'Pending';
    var marker = st === 'done' ? IC.check : '<span>' + (k + 1) + '</span>';
    var extra = '';
    if (st === 'done') extra = '<p class="sdet">' + esc(details[k]) + '</p>';
    else if (st === 'failed') extra = '<p class="sdet">' + esc(details[k]) + '</p>';
    else if (st === 'run' && k < 4) {
      var nowStep = (last && info.i - 1 >= info.b[k]) ? last : e.steps[info.i];
      var nowText = nowStep ? nowStep.chip : details[k];
      if (nowText) extra = '<p class="snow"><span class="dot" aria-hidden="true"></span>' + esc(nowText) + '</p>';
    }
    else if (st === 'run' && k === 4) extra = '<p class="snow ask">' + esc(details[4]) + '</p>';
    return '<li class="stg ' + st + '"><span class="mk">' + marker + '</span><div><div class="st-h"><b>' + esc(s[0]) + '</b><span class="st-s">' + label + '</span></div><p class="st-d">' + esc(s[1]) + '</p>' + extra + '</div></li>';
  }).join('');
  var ctr = live()
    ? (r.loading ? '<span class="muted" style="font-size:12.5px">Loading this study from HxSnap…</span>'
      : r.elsewhere ? '<span class="muted" style="font-size:12.5px">Running in another session…</span>'
      : r.done ? '<button type="button" class="btn small" data-act="replay">Run again</button>' + (r.error ? '<button type="button" class="btn small" data-act="mode-replay">Switch to Replay</button>' : '')
      : '<span class="livebadge"><span class="dot" aria-hidden="true"></span> Running live on the HxSnap API</span>')
    : r.done
    ? '<button type="button" class="btn small" data-act="replay">Replay the run</button>'
    : '<button type="button" class="btn small" data-act="pause">' + (r.playing ? 'Pause' : 'Resume') + '</button><button type="button" class="btn small" data-act="skip">Skip to result</button>';
  return '<div class="rhead"><h2>HxSnap agent</h2>' + statusPill(acc) + '</div>' +
    '<div class="actors" aria-label="Who is working now">' + actors + '</div>' +
    '<ol class="stages">' + items + '</ol>' +
    '<div class="row">' + ctr + '</div>' +
    '<a class="auditlink" href="#study-' + acc + '-audit">Audit trail' + (live() ? '' : ' · <span id="auditCount">' + ((S.audit[acc] || []).length) + '</span> events') + '</a>';
}
function briefCenter(acc) {
  var info = stageInfo(acc), e = info.e, st = info.st, r = R[acc] || {};
  var q = (e.question || e.macro.split('. ').pop()).replace(/\.$/, '');
  var showQ = st[3] === 'done' || (live() && r.done && e.question);
  var head = '<div class="qcard"><div><span class="eyebrow">Indication on the order</span><p class="qind">“' + esc(e.indication) + '”</p></div><span class="qarrow" aria-hidden="true">→</span>' +
    '<div><span class="eyebrow">What the history needs to answer</span><p class="qq">' + (showQ ? esc(q) + '.' : '<span class="muted">Working it out from the chart…</span>') + '</p></div>' +
    '<span class="pill blue qprof">' + esc(e.profileName) + '</span></div>';
  var skel = '<div class="skel" aria-hidden="true"><span style="width:92%"></span><span style="width:76%"></span><span style="width:84%"></span><span style="width:60%"></span></div>';
  if (live() && r.loading) return head + '<div class="loading"><p class="eyebrow">Loading this study from HxSnap</p>' + skel + '</div>';
  if (live() && r.elsewhere) return head + '<div class="loading"><p class="eyebrow">HxSnap is already running this study in another session</p><p class="muted" style="font-size:13.5px">This page fills in when it finishes.</p>' + skel + '</div>';
  var errBox = live() && r.error ? '<div class="callout err" role="alert"><h3>' + IC.alert + ' HxSnap stopped at stage ' + r.error.stage + ' · ' + esc(STAGES[r.error.stage - 1][0]) + '</h3><p>' + esc(r.error.message) + '</p><p>' +
    (r.briefing ? 'What was verified before it stopped is shown below. ' : 'Nothing had been verified yet. ') + 'Run it again, or switch to Replay to see a recorded run.</p>' +
    '<div class="row"><button type="button" class="btn small" data-act="replay">Run again</button><button type="button" class="btn small" data-act="mode-replay">Switch to Replay</button></div></div>' : '';
  if (errBox && !r.briefing) return head + errBox;
  var partial = live() && r.done && r.briefing;
  if (st[1] !== 'done' && !partial) {
    var got = e.steps.slice(0, info.i).filter(function (s) { return s.frm === 'ehr'; });
    var lines = got.map(function (s) { return '<li>' + sized(IC.ehr, 16) + '<span>' + esc(s.chip) + '</span></li>'; }).join('');
    return head + '<div class="loading"><p class="eyebrow">' + (st[0] === 'done' ? 'Extracting facts' : 'Retrieving the record') + '</p>' +
      (lines ? '<ul class="got">' + lines + '</ul>' : '') + '<div class="skel" aria-hidden="true"><span style="width:92%"></span><span style="width:76%"></span><span style="width:84%"></span><span style="width:60%"></span></div></div>';
  }
  var callouts = '';
  if (st[2] === 'done' || partial) {
    callouts = (e.discrepancies.length ? '<div class="callout warn"><h3>' + IC.alert + ' Conflicting information: check before relying on it</h3><ul>' + e.discrepancies.map(function (d) { return '<li>' + esc(d.text) + ' ' + srcChips(d.src, d.text) + '</li>'; }).join('') + '</ul></div>' : '') +
      (e.missing.length ? '<div class="callout gap"><h3>Searched for, not found</h3><ul>' + e.missing.map(function (m) { return '<li>' + esc(m) + '</li>'; }).join('') + '</ul></div>' : '');
  } else {
    callouts = '<div class="callout gap verifying"><h3>Verifying sources, dates and conflicts…</h3></div>';
  }
  return head + errBox + callouts + '<div class="secs">' + sectionsHtml(e) + '</div>' +
    '<details class="leftout"><summary>' + plural(e.leftOutCount, 'condition') + ' left out as not relevant to this exam' + (e.sensitiveHidden ? '; ' + e.sensitiveHidden + ' social-history entries are never shown' : '') + '</summary><ul>' +
    e.leftOut.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></details>';
}
function sectionsHtml(e) {
  return e.sections.map(function (s) {
    var body;
    if (s.key === 'labs') {
      body = s.items.length ? s.items.map(function (it) {
        return '<div class="lab"><span>' + esc(it.lab) + ' <span class="muted" style="font-size:12px">' + esc(fdate(it.date)) + '</span></span>' +
          '<span class="v' + (it.flag ? ' flag' : '') + '">' + esc(it.last) + (it.flagCode ? ' ' + it.flagCode : '') + ' <span class="muted" style="font-weight:400">' + esc(it.unit) + '</span></span>' +
          '<span style="display:flex;gap:6px;align-items:center">' + spark(it.trend, it.ref) + srcChips(it.src, it.lab + ' ' + it.unit + ' ' + it.trend.map(function (t) { return t[1] + ' on ' + fdate(t[0]); }).join(', ')) + '</span></div>';
      }).join('') : '<p class="none">No results for this exam’s lab panel.</p>';
    } else {
      body = s.items.length ? s.items.map(function (it) {
        return '<div class="it' + (it.flag ? ' flag' : '') + '"><span class="t">' + esc(it.text) + '</span>' + srcChips(it.src, it.text) + '</div>';
      }).join('') : '<p class="none">Nothing relevant found.</p>';
    }
    return '<details class="sec" open><summary>' + esc(s.title) + ' <span class="cnt">' + s.items.length + '</span></summary><div class="items">' + body + '</div></details>';
  }).join('');
}
function draftBadge(acc) {
  var d = S.drafts[acc] || { text: '' };
  if (S.appr[acc]) return ['Approved', 'ok'];
  if (!d.text.trim()) return ['Empty', ''];
  return d.origin === 'hxsnap' ? ['Drafted by HxSnap · needs approval', 'warn'] : ['Your text · needs approval', 'warn'];
}
function historyEditor(acc, opts) {
  var d = S.drafts[acc] || { text: '', origin: 'none', kept: false }, b = draftBadge(acc), ap = S.appr[acc];
  return '<div class="hx"><div class="row" style="justify-content:space-between"><label class="rlab" for="hxField">CLINICAL HISTORY</label><span class="badge ' + b[1] + '" id="hxBadge">' + esc(b[0]) + '</span></div>' +
    '<textarea id="hxField" rows="' + (opts && opts.rows || 6) + '" placeholder="HxSnap fills this when its run finishes. You can type here at any time.">' + esc(d.text) + '</textarea>' +
    '<div class="kept" id="keptNote"' + (d.kept ? '' : ' hidden') + '><p>You had already typed here, so HxSnap left your text alone.</p><button type="button" class="btn small" data-act="append">Add HxSnap’s draft below</button></div>' +
    '<div class="row"><button type="button" class="btn small primary" data-act="approve"' + (!d.text.trim() || ap ? ' disabled' : '') + '>Approve for report</button><button type="button" class="btn small" data-act="clear">Clear</button></div>' +
    '<p class="aprline" id="aprLine">' + (ap ? IC.check + ' Approved by ' + esc(ap.by) + ' at ' + esc(hhmmss(ap.at)) + '. Editing the text withdraws the approval.' : 'Nothing is final until you approve. HxSnap never overwrites what you dictate.') + '</p>' +
    '<p class="err" id="saveErr" role="alert" hidden></p></div>';
}
function histPanel(acc) {
  var e = exam(acc), views = 2 + e.sections[1].items.length + 2, done = !!(R[acc] ? R[acc].done : S.runs[acc]);
  return '<section class="card rcard"><div class="rhead"><h2>Report sign-off</h2><span class="muted" style="font-size:12.5px">Step 5</span></div>' + historyEditor(acc, { rows: 9 }) +
    '<a class="btn small" href="#study-' + acc + '-imaging">Open the images and report</a></section>' +
    '<section class="card rcard"><div class="metrics"><div class="metric"><b>' + (done ? e.screened.toLocaleString() : '…') + '</b><span>records screened</span></div><div class="metric"><b>' + (done ? e.kept : '…') + '</b><span>facts kept, all cited</span></div><div class="metric"><b>' + (done ? views : '…') + '</b><span>EHR views avoided (illustrative)</span></div></div></section>';
}
function viewBriefing(acc) {
  var e = exam(acc), info = stageInfo(acc);
  return bar('briefing') + '<main class="wrap page study">' + notice() + banner(e) +
    '<div class="bgrid"><aside class="card agentp" id="agentPanel" aria-label="Agent progress">' + agentPanel(acc) + '</aside>' +
    '<section class="card brief" id="briefCenter" aria-label="Clinical briefing" aria-live="polite" data-k="' + info.st.join(',') + '">' + briefCenter(acc) + '</section>' +
    '<div class="histcol" id="histPanel" data-k="' + String(R[acc] && R[acc].done) + '">' + histPanel(acc) + '</div></div></main>' + foot();
}

/* ---------- Imaging ---------- */
function viewImaging(acc) {
  var e = exam(acc), p = patient(e.patient);
  var region = { 'Chest': /chest/i, 'Brain': /brain|head/i, 'Abdomen and pelvis': /abdomen|pelvis/i, 'Pelvis': /pelvis|prostate/i }[e.anatomy] || /./;
  var prior = e.sections[3].items.filter(function (i) { return /tomograph|resonance|X-ray/i.test(i.text) && region.test(i.text); });
  var comparison = prior.length ? prior.map(function (i) { return i.text.replace(' · ', ', '); }).join('; ') + ' (no report text in the record).' : 'None available in the record.';
  var series = e.modality === 'CT' ? ['Scout', 'Axial 5 mm', 'Axial 1.25 mm', 'Coronal', 'Sagittal'] : ['Localizer', 'Axial T2', 'Axial FLAIR', 'DWI', e.exam.indexOf('without contrast') > -1 && e.exam.indexOf('with and') < 0 ? 'Sagittal T1' : 'Axial T1 post'];
  var flags = e.discrepancies.length + e.missing.length;
  var done = !!S.runs[acc];
  return bar('imaging') + '<main class="wrap page study">' + banner(e) + '<div class="igrid">' +
    '<section class="viewer" aria-label="Image viewer"><div class="vbar"><span>' + esc(e.exam) + '</span><span class="spacer"></span><span>' + esc(e.modality) + ' · ' + esc(e.anatomy) + '</span></div>' +
      '<div class="vbody"><div class="vseries">' + series.map(function (s, i) { return '<button type="button" class="vthumb' + (i === 1 ? ' on' : '') + '" aria-pressed="' + (i === 1) + '"><span class="vimg" aria-hidden="true"></span>' + esc(s) + '</button>'; }).join('') + '</div>' +
      '<div class="vport" role="img" aria-label="Image placeholder"><span class="ov tl">' + esc(p.name.toUpperCase()) + '<br>' + esc(p.mrn) + ' · ' + p.age + ' ' + sexShort(p) + '</span><span class="ov tr">' + esc(e.acc) + '<br>' + esc(fdate(D.generatedOn)) + '</span>' +
        '<span class="ov bl">' + (e.modality === 'CT' ? 'W 400 · L 40' : 'TR 9000 · TE 85') + '</span><span class="ov br">Im 1 / 1</span>' +
        '<div class="vmsg"><b>No images in this demo</b><span>Synthea generates records, not pixels. In PACS this pane shows the study while HxSnap works alongside.</span></div></div></div></section>' +
    '<div class="icol"><section class="card rcard"><div class="rhead"><h2>From the chart</h2><a href="#study-' + acc + '" class="small-link">Open AI Briefing</a></div>' +
      (done ? '<p style="font-size:14px">' + esc(e.macro) + '</p>' + (flags ? '<p class="muted" style="font-size:13px">' + plural(e.discrepancies.length, 'conflict') + ' and ' + plural(e.missing.length, 'gap') + ' flagged in the briefing.</p>' : '')
            : '<p class="muted" style="font-size:14px">HxSnap is still reading the record. ' + statusPill(acc) + '</p>') + '</section>' +
    '<section class="card rcard report" aria-label="Report"><div class="rhead"><h2>Report</h2><span class="muted" style="font-size:12.5px">Dictation template</span></div>' +
      '<div class="rfield"><span class="rlab">EXAM</span><span>' + esc(e.exam) + '</span></div>' +
      '<div class="rfield">' + historyEditor(acc, { rows: 5 }) + '</div>' +
      '<div class="rfield"><span class="rlab">TECHNIQUE <span style="font-weight:500;letter-spacing:0">· from the protocol</span></span><div class="pref">' + esc(e.technique) + '</div></div>' +
      '<div class="rfield"><span class="rlab">COMPARISON</span><div class="pref">' + esc(done ? comparison : '…') + '</div></div>' +
      '<div class="rfield"><label class="rlab" for="fFind">FINDINGS</label><textarea id="fFind" rows="4" placeholder="Dictate"></textarea></div>' +
      '<div class="rfield"><label class="rlab" for="fImp">IMPRESSION</label><textarea id="fImp" rows="2" placeholder="Dictate"></textarea></div></section></div>' +
    '</div></main>' + foot();
}

/* ---------- Audit trail ---------- */
function loadAudit(acc) {
  S.auditState[acc] = 'loading';
  api('GET', '/api/studies/' + acc + '/audit').then(function (j) {
    S.audit[acc] = j.events.slice().reverse().map(function (x) { return { t: x.t, actor: x.actor, to: x.to, action: x.action, detail: x.detail, stage: x.stage }; });
    S.auditState[acc] = null;
  }).catch(function () { S.auditState[acc] = 'error'; }).then(function () {
    if (S.view === 'audit' && S.cur === acc) app.innerHTML = viewAudit(acc);
  });
}
function viewAudit(acc) {
  if (live() && !S.audit[acc] && !S.auditState[acc]) loadAudit(acc);
  var e = exam(acc), list = (S.audit[acc] || []).slice();
  var f = S.afilter;
  var shown = list.filter(function (x) { return f === 'all' || (f === 'clinician' ? x.actor === 'clinician' : x.actor !== 'clinician'); });
  var agentN = list.filter(function (x) { return x.actor !== 'clinician'; }).length;
  var rows = shown.length ? shown.slice().reverse().map(function (x) {
    var who = ACTOR[x.actor] + (x.to && x.to !== x.actor ? ' → ' + ACTOR[x.to] : '');
    var cls = x.actor === 'clinician' ? 'clin' : x.actor === 'ehr' ? 'ehr' : x.actor === 'model' ? 'model' : 'agent';
    var det = x.detail != null ? '<details class="adet"><summary>Details</summary><pre class="raw">' + hl(x.detail) + '</pre></details>' : '';
    return '<li class="arow"><time class="mono">' + hhmmss(x.t) + '</time><span class="apill ' + cls + '">' + esc(who) + '</span><div class="aev"><span>' + esc(x.action) + '</span>' + (x.stage ? ' <span class="astage">Stage ' + x.stage + ' · ' + esc(STAGES[x.stage - 1][0]) + '</span>' : '') + det + '</div></li>';
  }).join('') : live() && S.auditState[acc] === 'loading' ? '<li class="none" style="padding:16px">Loading the audit trail from HxSnap…</li>'
    : live() && S.auditState[acc] === 'error' ? '<li class="none" style="padding:16px">Could not load the audit trail. <button type="button" class="btn small" data-act="audit-retry">Try again</button></li>'
    : '<li class="none" style="padding:16px">No events yet.</li>';
  function chip(k, l, n) { return '<button type="button" class="tab" data-afilter="' + k + '" aria-selected="' + (f === k) + '">' + l + ' <span class="muted">' + n + '</span></button>'; }
  return bar('audit') + '<main class="wrap page study">' + banner(e) +
    '<section class="card panel"><div class="rhead" style="margin-bottom:12px"><div><h2 style="margin:0">Audit trail</h2><p class="muted" style="font-size:13.5px;margin-top:4px">Every tool call, model hand-off and clinician change for this study, newest first. ' + (live() ? 'Stored by the HxSnap API.' : 'Times are from this session.') + '</p></div>' +
    '<div class="tabs" style="margin:0">' + chip('all', 'All', list.length) + chip('agent', 'Agent', agentN) + chip('clinician', 'Clinician', list.length - agentN) + '</div></div>' +
    '<ol class="alist">' + rows + '</ol></section></main>' + foot();
}

/* ---------- Patient (in study context) ---------- */
function viewPatientSection(acc) {
  var e = exam(acc), p = patient(e.patient);
  var tabs = [['overview', 'Overview'], ['timeline', 'Timeline'], ['labs', 'Lab trends'], ['meds', 'Medications'], ['procs', 'Procedures'], ['notes', 'Notes'], ['record', 'FHIR record']];
  var body = { overview: pOverview, timeline: pTimeline, labs: pLabs, meds: pMeds, procs: pProcs, notes: pNotes, record: pRecord }[S.ptab](p);
  return bar('patient') + '<main class="wrap page study">' + banner(e) +
    '<div class="tabs" role="tablist" aria-label="Patient record">' + tabs.map(function (t) { return '<button type="button" class="tab" role="tab" data-tab="' + t[0] + '" aria-selected="' + (S.ptab === t[0]) + '">' + t[1] + '</button>'; }).join('') + '</div>' +
    body + '</main>' + foot();
}
function demoCard(p) {
  return '<section class="card panel"><h2>Demographics</h2><div class="kvs"><div><span>Age · sex</span>' + p.age + ' · ' + esc(p.sex) + '</div><div><span>Born</span>' + esc(fdate(p.birthDate)) + '</div>' +
    '<div><span>Home</span>' + esc(p.city) + ', ' + esc(p.state) + '</div><div><span>Record</span>' + p.total.toLocaleString() + ' FHIR resources</div></div></section>';
}
function viewMissing() { return bar('') + '<main class="wrap page"><h1>That page does not exist.</h1><p style="margin-top:12px"><a href="#worklist">Go to the worklist</a></p></main>'; }
function foot() {
  return '<footer class="foot"><div class="wrap">HxSnap demo. Patients and records generated by Synthea (FHIR R4); imaging orders added for the demo. ' +
    (live() ? 'The agent runs live on the HxSnap API, which calls Claude over those records. ' : 'Agent steps are replayed from a trace computed over those records. ') + 'Not for clinical use.</div></footer>';
}

/* ---------- views ---------- */
function viewHome() {
  return bar('home') + '<main class="wrap">' +
    '<section class="hero"><div>' +
      '<p class="eyebrow">Radiology workflow agent</p>' +
      '<h1 style="margin-top:10px">The right history for the right exam.</h1>' +
      '<p class="lead">When a study opens, HxSnap reads the chart, keeps only what matters for that exam, and writes a report-ready clinical history you can check line by line.</p>' +
      '<div class="cta"><a class="btn primary" href="' + (S.user ? '#generate' : '#login') + '">Start the demo</a><a class="btn" href="#how">How the agent works</a></div>' +
    '</div>' +
    '<div class="card flowcard" aria-label="What happens when a study opens"><div class="flow">' +
      flowRow('#E8F0FD', IC.doc, 'Accession opens in PACS', 'CT chest with IV contrast. Indication on the order: “Malignancy”.') +
      '<div class="flow-line"></div>' +
      flowRow('#FDEFE2', sized(IC.ehr, 22), 'Agent searches the EHR', 'Conditions, labs, procedures, medications and notes, filtered for this exam.') +
      '<div class="flow-line"></div>' +
      flowRow('#E4F4EA', IC.check, 'Briefing and Clinical History', 'Every line cites its source. Gaps and conflicts are flagged.') +
    '</div><div class="sample"><b>CLINICAL HISTORY · drafted by HxSnap</b>' + esc(exam('ACC-260415').macro) + '</div></div></section>' +
    '<section class="section"><h2>What radiologists get</h2><p>Orders often say little more than “Abdominal pain” or “Malignancy”. HxSnap fills in the context that changes how you read the study.</p><div class="grid4">' +
      feat(IC.filter, 'Exam-specific context', 'A stroke MRI and a staging CT on the same patient get different histories, labs and safety checks.') +
      feat(IC.doc, 'History in your report', 'One to three sentences in the Clinical History field. Editable, and it never overwrites what you dictate.') +
      feat(IC.check, 'Every fact cited', 'Click any line to open the FHIR record it came from: a condition, a lab, a procedure or a note.') +
      feat(IC.alert, 'Gaps and conflicts flagged', 'Missing staging, disagreeing lab results, or a care status that does not add up, shown rather than resolved.') +
    '</div></section>' +
    '<section class="section" id="how"><h2>How the agent works</h2><p>Four actors: you, the HxSnap agent, a language model, and the EHR’s FHIR store. The demo runs each tool call and hand-off live, or replays a recorded run.</p><div class="steps6">' +
      step6(1, 'Identify the study', 'Accession, modality, anatomy and the indication on the order.') +
      step6(2, 'Retrieve from the EHR', 'Patient manifest, then targeted FHIR queries.') +
      step6(3, 'Filter for the exam', 'Keep what this exam needs; list what was left out.') +
      step6(4, 'Summarize twice', 'A detailed briefing and a short clinical history.') +
      step6(5, 'Integrate', 'Show the briefing beside PACS and fill the report field.') +
      step6(6, 'Verify', 'Check each fact against its source and flag gaps.') +
    '</div></section>' +
    '<section class="section"><h2>The demo</h2><p>Five synthetic patients generated with Synthea, with seven imaging orders written the way they usually arrive. Sign in with your name, build the cohort, then open a study from the worklist.</p>' +
    '<div class="cta" style="margin-top:18px"><a class="btn primary" href="' + (S.user ? '#generate' : '#login') + '">Start the demo</a></div></section>' +
    '</main>' + foot();
}
function flowRow(bg, ic, h, p) { return '<div class="flow-row"><span class="flow-ic" style="background:' + bg + ';color:#2462D8">' + ic + '</span><div><h3>' + esc(h) + '</h3><p>' + esc(p) + '</p></div></div>'; }
function feat(ic, h, p) { return '<div class="card feat"><span class="flow-ic" style="background:var(--blue-soft);color:var(--blue)">' + ic + '</span><h3>' + esc(h) + '</h3><p>' + esc(p) + '</p></div>'; }
function step6(n, h, p) { return '<div class="step6"><span class="n">0' + n + '</span><h3>' + esc(h) + '</h3><p>' + esc(p) + '</p></div>'; }

function viewLogin() {
  return bar('login') + '<main class="login"><form class="card" id="loginForm" novalidate>' + sized(LOGO, 40) +
    '<h1>Who’s reading today?</h1><p>Type your name to start. There is no password; your name only labels this demo session.</p>' +
    '<div class="field"><label for="nm">Your name</label><input class="input" id="nm" autocomplete="name" placeholder="e.g. Dr. John Smith" value="' + esc(S.user ? S.user.name : '') + '"></div>' +
    '<div class="field"><label for="role">Role</label><select class="input" id="role"><option>Radiologist</option><option>Radiology fellow</option><option>Radiology resident</option><option>Referring clinician</option></select></div>' +
    '<p class="err" id="err" role="alert"></p>' +
    '<button class="btn primary" type="submit" style="width:100%;margin-top:4px">Sign in</button></form></main>';
}

function viewGenerate() {
  var rows = D.patients.map(function (p) {
    return '<li>' + esc(p.seedCondition) + '</li>';
  }).join('');
  return bar('generate') + '<main class="wrap page">' +
    '<div class="page-head"><div><p class="eyebrow">Step 1</p><h1>Build a synthetic patient cohort</h1>' +
    '<p>Synthea simulates whole lives of fictional patients and exports their records as FHIR. Three patients come from runs that keep a patient only if the target cancer develops; two were picked from a larger simulated population.</p></div>' +
    (S.cohort ? '<a class="btn primary" href="#worklist">Open the worklist</a>' : '') + '</div>' +
    '<div class="gen"><section class="card params" aria-label="Generation settings">' +
      '<h2 style="font-size:17px;font-weight:600">Settings</h2>' +
      '<dl><dt>Generator</dt><dd>Synthea, ' + esc(D.synthea.version) + '</dd><dt>Format</dt><dd>FHIR ' + esc(D.synthea.fhir) + ' bundles</dd><dt>State</dt><dd>' + esc(D.synthea.state) + '</dd><dt>Patients</dt><dd>' + D.patients.length + '</dd><dt>History</dt><dd>Full life, last 12 years in detail</dd></dl>' +
      '<div><p class="eyebrow" style="margin-bottom:8px">Target conditions</p><div class="mods">' + D.patients.map(function (p) { return '<span class="pill blue">' + esc(p.seedCondition) + '</span>'; }).join('') + '</div></div>' +
      '<button class="btn primary" type="button" data-act="generate">' + (S.cohort ? 'Generate again' : 'Generate with Synthea') + '</button>' +
      '<p class="muted" style="font-size:12.5px">The run happened ahead of time; this step replays its log and loads the exported records.</p>' +
    '</section>' +
    '<section aria-label="Synthea log"><div class="console" id="console" aria-live="polite">' +
      (S.cohort ? consoleDone() : '<span class="dim">Ready. Press “Generate with Synthea”.</span>') + '</div>' +
      '<div class="cohort" id="cohort">' + (S.cohort ? D.patients.map(function (p) { return pcard(p, false); }).join('') : '') + '</div></section></div>' +
    '</main>' + foot();
}
function consoleLines() {
  var L = [['c', '$ ' + D.synthea.command], ['dim', 'Loading keep modules for colorectal, lung and prostate cancer…']];
  L.push(['c', '$ ' + D.synthea.populationCommand]);
  L.push(['dim', 'Simulated ' + D.synthea.populationSize + ' adults; searching them for target conditions…']);
  D.patients.forEach(function (p, i) {
    L.push(['', p.method === 'keep' ? 'Run with a keep module · keep only if: ' + p.seedCondition : 'Selected from the ' + D.synthea.populationSize + '-patient run · ' + p.seedCondition]);
    L.push(['ok', '  ✓ ' + p.name + ', ' + p.age + ' ' + sexShort(p) + ' · ' + p.total.toLocaleString() + ' FHIR resources · ' + (p.counts.Encounter || 0) + ' encounters']);
  });
  var tot = D.patients.reduce(function (a, p) { return a + p.total; }, 0);
  L.push(['ok', 'Exported ' + D.patients.length + ' bundles, ' + tot.toLocaleString() + ' resources.']);
  L.push(['', 'Added ' + D.exams.length + ' imaging orders to the worklist.']);
  return L;
}
function consoleDone() { return consoleLines().map(function (l) { return '<div class="' + l[0] + '">' + esc(l[1]) + '</div>'; }).join(''); }
function pcard(p, isNew) {
  return '<a class="card pcard' + (isNew ? ' new' : '') + '" href="#patient-' + p.id + '">' +
    '<div class="top"><span class="avatar" style="width:44px;height:44px;background:' + avatarColor(p.id) + '">' + esc(initials(p.name)) + '</span>' +
    '<div><h3>' + esc(p.name) + '</h3><div class="meta">' + p.age + ' ' + sexShort(p) + ' · ' + esc(p.mrn) + ' · ' + esc(p.city) + '</div></div></div>' +
    '<span class="pill blue" style="align-self:flex-start">' + esc(p.seedCondition) + '</span>' +
    '<div class="stats"><span><b class="num">' + p.total.toLocaleString() + '</b> resources</span><span><b>' + p.exams.length + '</b> ' + (p.exams.length === 1 ? 'order' : 'orders') + '</span><span><b class="num">' + (p.counts.DocumentReference || 0) + '</b> notes</span></div></a>';
}
function runGenerate() {
  var con = $('#console'), coh = $('#cohort'), btn = $('[data-act="generate"]');
  if (!con) return;
  btn.disabled = true; con.innerHTML = ''; coh.innerHTML = '';
  var L = consoleLines(), i = 0, pi = 0;
  (function next() {
    if (!$('#console')) return;
    if (i >= L.length) {
      S.cohort = true; save('cohort', true); btn.disabled = false; btn.textContent = 'Generate again';
      var head = $('.page-head');
      if (head && !$('.page-head .btn')) head.insertAdjacentHTML('beforeend', '<a class="btn primary" href="#worklist">Open the worklist</a>');
      return;
    }
    var l = L[i++];
    con.insertAdjacentHTML('beforeend', '<div class="' + l[0] + '">' + esc(l[1]) + '</div>');
    con.scrollTop = con.scrollHeight;
    if (l[0] === 'ok' && l[1].indexOf('✓') > -1) { coh.insertAdjacentHTML('beforeend', pcard(D.patients[pi++], true)); }
    setTimeout(next, reduceMotion ? 0 : (l[0] === 'ok' ? 380 : 520));
  })();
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
    band = '<rect x="0" y="' + Math.min(y1, y2).toFixed(1) + '" width="' + w + '" height="' + Math.abs(y2 - y1).toFixed(1) + '" fill="#E4F4EA"/>';
  }
  var d = points.map(function (p, i) { return (i ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(p[1]).toFixed(1); }).join(' ');
  var last = points[points.length - 1];
  var off = ref && ((ref[0] != null && last[1] < ref[0]) || (ref[1] != null && last[1] > ref[1]));
  return '<svg class="spark" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Trend ' + esc(points.map(function (p) { return p[1]; }).join(', ')) + '">' + band +
    '<path d="' + d + '" fill="none" stroke="#5A6676" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<circle cx="' + x(points.length - 1).toFixed(1) + '" cy="' + y(last[1]).toFixed(1) + '" r="3.2" fill="' + (off ? '#A8470A' : '#2462D8') + '"/></svg>';
}
function pOverview(p) {
  var active = p.problems.filter(function (x) { return x.kind === 'major' && x.status === 'active'; });
  var resolved = p.problems.filter(function (x) { return x.kind === 'major' && x.status !== 'active'; }).slice(0, 6);
  var vit = Object.keys(p.vitals).map(function (k) { var v = p.vitals[k]; return '<div class="it"><span class="t"><b style="font-weight:600">' + esc(k) + ':</b> ' + esc(v.value) + ' <span class="muted">· ' + esc(fdate(v.date)) + '</span></span>' + srcChips([v.ref]) + '</div>'; }).join('');
  var ex = p.exams.map(function (a) {
    var e = exam(a);
    return '<div class="exitem"><div class="row"><span class="pill ' + e.priority.toLowerCase() + '">' + esc(e.priority) + '</span>' + statusPill(a) + '</div><b>' + esc(e.exam) + '</b><span class="ind">“' + esc(e.indication) + '”</span>' +
      (S.runs[a] ? '<p style="font-size:13.5px">' + esc(e.macro) + '</p>' : '') + '<a class="btn small" style="align-self:flex-start" href="#study-' + a + '">' + (S.runs[a] ? 'Open study' : 'Open study and run HxSnap') + '</a></div>';
  }).join('');
  return '<div class="pgrid"><div style="display:flex;flex-direction:column;gap:18px">' +
    '<section class="card panel"><h2>Active problems</h2><div class="items">' + active.map(probRow).join('') + '</div>' +
    (resolved.length ? '<h2 style="margin-top:16px">Resolved</h2><div class="items">' + resolved.map(probRow).join('') + '</div>' : '') + '</section>' +
    '<section class="card panel"><h2>Most recent labs</h2><div class="labgrid">' + labCards(p, 6) + '</div></section></div>' +
    '<div style="display:flex;flex-direction:column;gap:18px"><section class="card panel"><h2>Imaging orders</h2><div class="exlist">' + ex + '</div></section>' +
    demoCard(p) + '<section class="card panel"><h2>Vitals and social</h2><div class="items">' + (vit || '<p class="none">None recorded.</p>') + '</div></section></div></div>';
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
function pLabs(p) { return '<section class="card panel"><h2>Lab trends</h2><div class="labgrid">' + labCards(p) + '</div></section>'; }
function pMeds(p) {
  return '<section class="card panel"><h2>Medications</h2><div class="scroll"><table class="tbl"><thead><tr><th>Medication</th><th>Status</th><th>Last ordered</th><th>Source</th></tr></thead><tbody>' +
    p.medications.map(function (m) { return '<tr><td>' + esc(m.name) + '</td><td>' + (m.status === 'active' ? '<span class="pill ready">active</span>' : '<span class="pill routine">' + esc(m.status) + '</span>') + '</td><td class="num">' + esc(fdate(m.date)) + '</td><td>' + srcChips([m.ref]) + '</td></tr>'; }).join('') +
    '</tbody></table></div></section>';
}
function pProcs(p) {
  return '<section class="card panel"><h2>Procedures</h2><div class="scroll"><table class="tbl"><thead><tr><th>Procedure</th><th>Times</th><th>First</th><th>Most recent</th><th>Source</th></tr></thead><tbody>' +
    p.procedures.map(function (g) { return '<tr><td>' + esc(g.name) + '</td><td class="num">' + g.count + '</td><td class="num">' + esc(fdate(g.first)) + '</td><td class="num">' + esc(fdate(g.last)) + '</td><td>' + srcChips(g.refs) + '</td></tr>'; }).join('') +
    '</tbody></table></div></section>';
}
function pNotes(p) {
  return '<section class="card panel"><h2>Clinical notes</h2><p class="muted" style="margin:-6px 0 12px;font-size:13.5px">Synthea writes short templated notes. Open one to see what the agent reads.</p><div class="items">' +
    p.notes.map(function (n) { return '<div class="it"><span class="t">' + esc(n.type) + ' <span class="muted">· ' + esc(fdate(n.date)) + '</span></span><button type="button" class="src" data-src="' + esc(n.ref) + '">Open note</button></div>'; }).join('') + '</div></section>';
}
function pRecord(p) {
  return '<div class="pgrid"><section class="card panel"><h2>FHIR R4 bundle</h2><p class="muted" style="font-size:13.5px;margin-bottom:12px">Exported by Synthea as <span class="mono" style="font-size:12px">' + esc(p.file) + '</span></p><div class="counts">' +
    Object.keys(p.counts).map(function (k) { return '<div><span>' + esc(k) + '</span><b class="num">' + p.counts[k].toLocaleString() + '</b></div>'; }).join('') + '</div></section>' +
    '<section class="card panel"><h2>Recent encounters</h2><div class="items">' + p.encounters.slice(0, 12).map(function (e) { return '<div class="it"><span class="t">' + esc(e.type) + ' <span class="muted">· ' + esc(fdate(e.date)) + '</span></span>' + srcChips([e.ref]) + '</div>'; }).join('') + '</div></section></div>';
}

/* ---------- source drawer ---------- */
var SOURCE_TITLE = { Condition: 'Condition', Observation: 'Lab result', Procedure: 'Procedure', MedicationRequest: 'Medication order', Encounter: 'Encounter', DocumentReference: 'Clinical note', DiagnosticReport: 'Report', ImagingStudy: 'Imaging study', Device: 'Device', AllergyIntolerance: 'Allergy' };
function drawerShell(title, body) {
  return '<div class="drawer-bg" data-act="closeDrawer"></div><aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="dTitle">' +
    '<header><div><p class="eyebrow">Source record · Synthea FHIR</p><h2 id="dTitle">' + esc(title) + '</h2></div><button type="button" class="x" data-act="closeDrawer" aria-label="Close">' + IC.close + '</button></header>' +
    '<div class="body">' + body + '</div></aside>';
}
function openSource(ref, all, fact) {
  var refs = (all || ref).split(' ');
  if (!live()) { var r = D.sources[ref]; if (r) showSource(r, ref, refs, fact, ''); return; }
  var title = SOURCE_TITLE[ref.split('/')[0]] || ref.split('/')[0];
  drawerRoot.innerHTML = drawerShell(title, '<div class="loading"><p class="eyebrow">Loading the source record from HxSnap</p><div class="skel" aria-hidden="true"><span style="width:80%"></span><span style="width:64%"></span><span style="width:72%"></span></div></div>');
  var p = S.cur ? patient(recorded(S.cur).patient) : null;
  api('GET', '/api/sources/' + ref + (p ? '?patient=' + p.fhirId : '')).then(function (doc) {
    if (!$('.drawer')) return; // closed while loading
    var rec = { type: ref.split('/')[0], id: ref.split('/')[1], text: doc.text, resource: doc.resource, withheld: doc.withheld };
    Object.keys(doc.record).forEach(function (k) { if (rec[k] === undefined) rec[k] = doc.record[k]; });
    showSource(rec, ref, refs, fact, '');
  }).catch(function (err) {
    if (!$('.drawer')) return;
    var r = D.sources[ref];
    if (r) { showSource(r, ref, refs, fact, 'The live record could not be loaded (' + err.message + '), so this is the copy recorded in the demo data.'); return; }
    drawerRoot.innerHTML = drawerShell(title, '<div class="callout err" role="alert"><h3>' + IC.alert + ' Could not load this record</h3><p>' + esc(err.message) + '</p>' +
      '<div class="row"><button type="button" class="btn small" data-src="' + esc(ref) + '" data-all="' + esc(refs.join(' ')) + '"' + (fact ? ' data-fact="' + esc(fact) + '"' : '') + '>Try again</button></div></div>');
  });
}
/* Does the fact's text cite this part of the record? */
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
/* Note text with the cited phrase marked: the fact's name (its text before " · "). */
function markNote(text, fact) {
  var html = esc(text);
  if (!fact) return html;
  var key = esc(fact.split(' · ')[0].trim());
  if (key.length < 4) return html;
  return html.replace(new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), function (m) { return '<mark class="cite">' + m + '</mark>'; });
}
function showSource(r, ref, refs, fact, warning) {
  var title = SOURCE_TITLE[r.type] || r.type;
  if (S.cur && /^(briefing|imaging|patient)$/.test(S.view)) audit(S.cur, 'clinician', 'Opened source: ' + title.toLowerCase() + ', ' + r.display + ' (' + fdate(r.date) + ')', { resource: r.type + '/' + r.id });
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
  drawerRoot.innerHTML = drawerShell(title,
    (warning ? '<div class="notice" role="status">' + esc(warning) + '</div>' : '') +
    (fact ? '<div class="citefor"><p class="eyebrow" style="margin-bottom:4px">Cited for</p><p>“' + esc(fact) + '”</p></div>' : '') +
    '<dl>' + rows.map(function (x) { var c = cites(fact, x[0], r); return '<dt>' + esc(x[0]) + '</dt><dd' + (c ? ' class="cite"' : '') + '>' + esc(x[1]) + '</dd>'; }).join('') + '</dl>' +
    (r.text ? '<div><p class="eyebrow" style="margin-bottom:6px">Note text' + (r.withheld ? ' <span style="text-transform:none;letter-spacing:0;font-weight:500">· ' + plural(r.withheld, 'social-history item') + ' withheld</span>' : '') + '</p><div class="notetext">' + markNote(r.text, fact) + '</div></div>' : '') + others +
    '<div><p class="eyebrow" style="margin-bottom:6px">' + (r.resource ? 'FHIR resource' : 'Resource (abridged)') + '</p><pre class="raw" style="max-height:340px">' + hl(raw) + '</pre></div>');
  var m = $('.drawer mark.cite'); if (m) m.scrollIntoView({ block: 'center' });
  var x = $('.drawer .x'); if (x) x.focus();
}
function closeDrawer() { drawerRoot.innerHTML = ''; }

/* ---------- router ---------- */
function render() {
  closeDrawer();
  var h = (location.hash || '#home').slice(1), m;
  if ((m = h.match(/^exam-(.+)$/))) { location.replace('#study-' + m[1]); return; }
  if ((m = h.match(/^patient-(p\d+)$/))) { var pp = patient(m[1]); if (pp) { location.replace('#study-' + pp.exams[0] + '-patient'); return; } }
  var needUser = /^(generate|worklist|study-)/.test(h);
  if (needUser && !S.user) { S.pending = h; location.hash = '#login'; return; }
  if (/^(worklist|study-)/.test(h) && !S.cohort) { location.hash = '#generate'; return; }
  S.view = null;
  if (h === 'login') app.innerHTML = viewLogin();
  else if (h === 'generate') app.innerHTML = viewGenerate();
  else if (h === 'worklist') { S.view = 'worklist'; app.innerHTML = viewWorklist(); if (live()) checkLive(); }
  else if ((m = h.match(/^study-(ACC-\d+)(?:-(patient|imaging|audit))?$/)) && exam(m[1])) {
    var acc = m[1];
    if (S.cur !== acc) { S.cur = acc; save('cur', acc); S.ptab = 'overview'; }
    ensureRun(acc);
    S.view = m[2] || 'briefing';
    if (live() && S.view === 'audit') { delete S.audit[acc]; S.auditState[acc] = null; }
    app.innerHTML = S.view === 'patient' ? viewPatientSection(acc) : S.view === 'imaging' ? viewImaging(acc) : S.view === 'audit' ? viewAudit(acc) : viewBriefing(acc);
  }
  else if (h === 'how') { app.innerHTML = viewHome(); var el = $('#how'); if (el) el.scrollIntoView(); return; }
  else if (h === 'home' || h === '') app.innerHTML = viewHome();
  else app.innerHTML = viewMissing();
  window.scrollTo(0, 0);
  if (h === 'login') { var nm = $('#nm'); if (nm) nm.focus(); }
}
window.addEventListener('hashchange', render);

/* ---------- Clinical History editing, shared by AI Briefing and Imaging ---------- */
function refreshHistoryBits(acc) {
  var d = S.drafts[acc], b = draftBadge(acc), el = $('#hxBadge');
  if (el) { el.textContent = b[0]; el.className = 'badge ' + b[1]; }
  var k = $('#keptNote'); if (k) k.hidden = !d.kept;
  var a = $('[data-act="approve"]'); if (a) a.disabled = !d.text.trim() || !!S.appr[acc];
  var line = $('#aprLine'); if (line) line.innerHTML = S.appr[acc] ? IC.check + ' Approved by ' + esc(S.appr[acc].by) + ' at ' + esc(hhmmss(S.appr[acc].at)) + '. Editing the text withdraws the approval.' : 'Nothing is final until you approve. HxSnap never overwrites what you dictate.';
  if (S.view === 'briefing') { var ap = $('#agentPanel'); if (ap) ap.innerHTML = agentPanel(acc); }
  $$('[data-status="' + acc + '"]').forEach(function (x) { var s = stateOf(acc); x.className = 'pill ' + s[1]; x.textContent = s[0]; });
  save('drafts', S.drafts);
}

/* ---------- events ---------- */
document.addEventListener('submit', function (ev) {
  if (ev.target.id !== 'loginForm') return;
  ev.preventDefault();
  var name = $('#nm').value.trim();
  if (!name) { $('#err').textContent = 'Type your name to continue.'; $('#nm').focus(); return; }
  S.user = { name: name.slice(0, 40), role: $('#role').value }; save('user', S.user);
  var go = S.pending && S.cohort ? S.pending : 'generate'; S.pending = null;
  location.hash = '#' + go;
});
document.addEventListener('click', function (ev) {
  var t = ev.target.closest('[data-act],[data-src],[data-acc],[data-tab],[data-afilter]');
  if (!t) return;
  if (t.hasAttribute('data-src')) { openSource(t.getAttribute('data-src'), t.getAttribute('data-all'), t.getAttribute('data-fact')); return; }
  if (t.hasAttribute('data-tab')) { S.ptab = t.getAttribute('data-tab'); app.innerHTML = viewPatientSection(S.cur); return; }
  if (t.hasAttribute('data-afilter')) { S.afilter = t.getAttribute('data-afilter'); app.innerHTML = viewAudit(S.cur); return; }
  if (t.hasAttribute('data-acc') && !t.hasAttribute('data-act')) { location.hash = '#study-' + t.getAttribute('data-acc'); return; }
  var a = t.getAttribute('data-act'), acc = S.cur;
  if (a === 'signout') { S.user = null; save('user', null); location.hash = '#home'; render(); return; }
  if (a === 'generate') { runGenerate(); return; }
  if (a === 'closeDrawer') { closeDrawer(); return; }
  if (a === 'mode-live' || a === 'mode-replay') {
    var want = a === 'mode-live' ? 'live' : 'replay';
    S.fallback = null;
    if (want !== S.mode) useMode(want);
    render();
    return;
  }
  if (a === 'audit-retry') { S.auditState[acc] = null; app.innerHTML = viewAudit(acc); return; }
  if (!acc || !R[acc]) return;
  var d = S.drafts[acc] || (S.drafts[acc] = { text: '', origin: 'none', kept: false });
  if (live() && (a === 'pause' || a === 'skip')) return;
  if (a === 'pause') { R[acc].playing = !R[acc].playing; if (R[acc].playing) schedule(acc); else clearTimeout(R[acc].timer); onRunChange(acc); }
  else if (a === 'skip') skip(acc);
  else if (a === 'replay') replay(acc);
  else if (a === 'approve') {
    if (live()) { approveLive(acc, t); return; }
    S.appr[acc] = { by: clinicianName(), at: Date.now() }; save('appr', S.appr);
    var ap = audit(acc, 'clinician', 'Approved the Clinical History for the report', { text: d.text }); ap.stage = 5; save('audit', S.audit);
    refreshHistoryBits(acc);
  }
  else if (a === 'clear') {
    S.drafts[acc] = { text: '', origin: 'none', kept: false };
    if (S.appr[acc]) { delete S.appr[acc]; save('appr', S.appr); }
    if (live()) pushDraft(acc, 'clear', true); else audit(acc, 'clinician', 'Cleared the Clinical History', null);
    var f = $('#hxField'); if (f) { f.value = ''; f.focus(); }
    refreshHistoryBits(acc);
  }
  else if (a === 'append') {
    d.text = d.text.replace(/\s+$/, '') + '\n' + exam(acc).macro; d.origin = 'user'; d.kept = false;
    if (live()) pushDraft(acc, 'append', true); else audit(acc, 'clinician', 'Added HxSnap’s draft below their own text', null);
    $('#hxField').value = d.text; refreshHistoryBits(acc);
  }
});
document.addEventListener('keydown', function (ev) {
  if (ev.key === 'Escape' && drawerRoot.innerHTML) closeDrawer();
  if (ev.key === 'Enter' && ev.target.matches && ev.target.matches('tr[data-acc]')) location.hash = '#study-' + ev.target.getAttribute('data-acc');
});
document.addEventListener('input', function (ev) {
  if (ev.target.id !== 'hxField' || !S.cur) return;
  var acc = S.cur, d = S.drafts[acc] || (S.drafts[acc] = { text: '', origin: 'none', kept: false });
  d.text = ev.target.value;
  if (d.text.trim() === '') { d.origin = 'none'; d.kept = false; } else if (d.text !== exam(acc).macro) d.origin = 'user';
  if (S.appr[acc]) { delete S.appr[acc]; save('appr', S.appr); if (!live()) audit(acc, 'clinician', 'Edited the Clinical History; approval withdrawn', null); }
  if (live()) pushDraft(acc, 'edit', false);
  refreshHistoryBits(acc);
});
document.addEventListener('change', function (ev) {
  if (ev.target.id !== 'hxField' || !S.cur) return;
  if (live()) pushDraft(S.cur, 'edit', true); else audit(S.cur, 'clinician', 'Edited the Clinical History', { text: ev.target.value });
});

render();
if (live() && S.view !== 'worklist') checkLive(); // the worklist checks on its own
})();
