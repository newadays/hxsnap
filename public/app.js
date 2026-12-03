/* HxSnap demo. Patients and records come from Synthea (FHIR R4); imaging orders are added for the demo.
   The agent works in the background: its steps are recorded in the activity log, not shown while it runs.
   Two modes, switched above the accession list:
   - Live (default): the agent runs on the HxSnap API (a Cloudflare Worker calling Claude); its events
     stream in, and the history's versions, deliveries and the activity log are stored by the API.
   - Replay: results computed over the Synthea records ahead of time (data.js), kept in sessionStorage.
   Replay is also the automatic fallback when the API cannot be reached, so the demo never breaks.
   Served by the simulated EHR (ehr/), data.js comes from the API (D.ehr is set): the day's orders
   from its FHIR server, Live only (nothing is recorded to replay), and the API on this page's origin.
   The history is not edited or approved here: it goes to the dictation system on its own (the
   interface engine on the simulated EHR, this page otherwise) and the radiologist reviews and signs
   it in the report. Here they read it, steer it (a focus, a question, standing preferences) and say
   what was wrong. */
(function () {
'use strict';
// Signed in first (auth.js): a visitor who is not goes to login.html.
if (!window.HxAuth || !HxAuth.guard()) return;

var D = window.HX_DATA;
var app = document.getElementById('app');
var drawerRoot = document.getElementById('drawerRoot');
var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- state ---------- */
function load(k, dflt) { try { var v = sessionStorage.getItem('hxsnap.' + k); return v ? JSON.parse(v) : dflt; } catch (e) { return dflt; } }
var REPLAY_ONLY = { done: 1, drafts: 1, sent: 1, audit: 1 }; // Live mode keeps these in the API instead
function save(k, v) { if (REPLAY_ONLY[k] && S.mode === 'live') return; try { sessionStorage.setItem('hxsnap.' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable: keep in memory */ } }
/* Each mode has its own study state; S.done, S.drafts, S.sent and S.audit point at the current one. */
var STORE = {
  replay: { done: load('done', {}), drafts: load('drafts', {}), sent: load('sent', {}), audit: load('audit', {}) },
  live: { done: {}, drafts: {}, sent: {}, audit: {} }
};
var S = {
  user: HxAuth.user(),           // the signed-in user (auth.js): {user, name, role}
  done: null,                   // acc -> true once HxSnap has finished reading the chart
  quotes: true,                 // the notes' words shown under each fact (Hide quotes turns them off)
  drafts: null,                 // acc -> {text, origin}: the current history
  sent: null,                   // acc -> {text, at}: sent by this page (no interface engine)
  audit: null,                  // acc -> [{t, actor, to, action, stage, detail}] (Replay; Live reads the API)
  meta: {},                     // Live: acc -> {versions, delivery, steering} from GET /api/studies/:acc
  answers: {},                  // acc -> the last answer from the chart, or an error
  cur: load('cur', null), back: null, // back: where Sign in returns to
  mode: load('mode', 'live'),   // 'live' (the HxSnap API) or 'replay' (data.js)
  fallback: null,               // why Live fell back to Replay, if it did
  liveStatus: {},               // acc -> status from GET /api/worklist
  marks: {},                    // acc -> {safety, conflicts} from GET /api/worklist
  stopped: {},                  // acc -> true when its last run stopped
  q: '',                        // the worklist's search
  listOpen: false               // following the dictation system: the worklist opened over the page
};
var RUNNING = {}; // Replay: acc -> timer while HxSnap reads the chart
var LR = {};      // Live: acc -> {loading, done, error, briefing, elsewhere, got, stages} for its run
var L = {};       // Live: acc -> an object shaped like a data.js exam, filled from the run's events
function useMode(m, remember) {
  S.mode = m; if (remember !== false) save('mode', m); // a fallback to Replay is not the user's choice
  var st = STORE[m]; S.done = st.done; S.drafts = st.drafts; S.sent = st.sent; S.audit = st.audit;
}
// Nothing recorded to replay when the API served the worklist (the simulated EHR, or the public
// demo's exported cohort: D.liveOnly).
var LIVE_ONLY = !!(D.ehr || D.liveOnly);
useMode(S.mode === 'replay' && !LIVE_ONLY ? 'replay' : 'live');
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
function avatarColor(id) { return ['#1F4E8C', '#3D6C99', '#5E7FA6', '#2C3E5C', '#6A86A8'][(+String(id).replace(/\D/g, '') || 1) % 5]; }
function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
function clinicianName() { return S.user ? S.user.name : 'Guest'; }

/* ---------- the HxSnap API (Live mode) ---------- */
var API_BASE = D.ehr ? '' : /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? 'http://localhost:8787' : 'https://hxsnap-api.workhelio.workers.dev';
var LIVE_DOWN = LIVE_ONLY ? 'The HxSnap API could not be reached.' : 'The live HxSnap API could not be reached, so this session is replaying recorded results.';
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
  if (LIVE_ONLY) { if (!shown) render(); return; } // nothing recorded to replay: say so once and stay Live
  useMode('replay', false);
  render();
}
/* The API must answer the worklist route; anything else (offline, not deployed, error) means Replay. */
function checkLive() {
  return api('GET', '/api/worklist').then(function (w) {
    takeWorklist(w);
    checkKey();
  }).catch(function () { fallBack(LIVE_DOWN); });
}
/* New histories are written with the signed-in user's own model connection (Anthropic or OpenAI):
   without one, the worklist says so (once a page load; the machine itself and older APIs answer
   an error: no banner). */
var KEY = { checked: false, missing: false };
function checkKey() {
  if (KEY.checked) return; KEY.checked = true;
  api('GET', '/api/me/connections').then(function (k) {
    KEY.missing = !k.active;
    var box = $('#noticeBox'); if (box && KEY.missing) box.innerHTML = notice();
    refreshGettingStarted();
  }).catch(function () {});
}
function takeWorklist(w) {
  w.orders.forEach(function (o) { S.liveStatus[o.acc] = o.status; S.marks[o.acc] = o.marks || null; S.stopped[o.acc] = !!o.stopped; });
  refreshList();
  var hs = $('#homeStat'); if (hs) hs.textContent = homeStat(D.exams.length, w.orders.filter(function (o) { return o.status === 'History ready' || o.status === 'Sent'; }).length);
}
var LAUNCH_MISS = (function () { try { return new URLSearchParams(location.search).get('notfound'); } catch (e) { return null; } })();
function notice() {
  if (LAUNCH_MISS) return '<div class="notice" role="status">' + IC.alert + '<span>The PACS asked for ' + esc(LAUNCH_MISS) + ', which is not on today\u2019s worklist.</span></div>';
  if (live() && KEY.missing) return '<div class="notice" role="status">' + IC.alert + '<span>New histories are written with your own model connection (an Anthropic or OpenAI API key). Histories already written are shown without one.</span><a class="btn small" href="settings.html#key">Connect a model</a></div>';
  if (!S.fallback || (live() && !LIVE_ONLY)) return '';
  return '<div class="notice" role="status">' + IC.alert + '<span>' + esc(S.fallback) + '</span><button type="button" class="btn small" data-act="mode-live">' + (LIVE_ONLY ? 'Try again' : 'Try Live again') + '</button></div>';
}
function modeSwitch() {
  if (D.ehr) return '<span class="note" title="Orders and records from the simulated EHR\u2019s FHIR server">Simulated EHR</span>';
  if (D.liveOnly) return '<span class="note" title="Synthetic patients exported from the simulated EHR, read live by the HxSnap API">Demo EHR</span>';
  return '<div class="modesw" role="group" aria-label="How HxSnap runs">' +
    '<button type="button" data-act="mode-live" aria-pressed="' + live() + '" title="Run HxSnap live on the HxSnap API">Live</button>' +
    '<button type="button" data-act="mode-replay" aria-pressed="' + !live() + '" title="Replay recorded results; no model calls">Replay</button></div>';
}

/* ---------- icons (drawn for this demo) ---------- */
var LOGO = '<svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true"><rect x="1" y="1" width="30" height="30" rx="9" fill="#1F4E8C"/><path d="M9 9v14M23 9v14M9 16h14" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/><circle cx="23" cy="9" r="3" fill="#F6EDE5" stroke="#1F4E8C" stroke-width="1.5"/></svg>';
function sized(svg, px) { return svg.replace(/width="\d+" height="\d+"/, 'width="' + px + '" height="' + px + '"'); }
var IC = {
  agent: '<svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true"><g fill="none" stroke-width="2.4" stroke-linejoin="round"><path d="M20 5l6 6-6 6-6-6z" stroke="#1F4E8C"/><path d="M29 14l6 6-6 6-6-6z" stroke="#1F4E8C"/><path d="M11 14l6 6-6 6-6-6z" stroke="#8AA6C8"/><path d="M20 23l6 6-6 6-6-6z" stroke="#8AA6C8"/></g><circle cx="20" cy="20" r="2.6" fill="#1F4E8C"/></svg>',
  model: '<svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true"><path d="M20 4c1.6 8 4 10.4 12 12-8 1.6-10.4 4-12 12-1.6-8-4-10.4-12-12 8-1.6 10.4-4 12-12z" fill="#EEF3F9" stroke="#1F4E8C" stroke-width="2.2" stroke-linejoin="round"/><path d="M31 25c.6 3 1.6 4 4.6 4.6-3 .6-4 1.6-4.6 4.6-.6-3-1.6-4-4.6-4.6 3-.6 4-1.6 4.6-4.6z" fill="#8AA6C8"/></svg>',
  ehr: '<svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true"><ellipse cx="20" cy="9" rx="12" ry="4.5" fill="#F6EDE5" stroke="#A8643A" stroke-width="2.2"/><path d="M8 9v20c0 2.5 5.4 4.5 12 4.5s12-2 12-4.5V9" fill="none" stroke="#A8643A" stroke-width="2.2"/><path d="M8 19c0 2.5 5.4 4.5 12 4.5s12-2 12-4.5" fill="none" stroke="#A8643A" stroke-width="2.2"/><path d="M20 25.5v6M17 28.5h6" stroke="#A8643A" stroke-width="2.2" stroke-linecap="round"/></svg>',
  doc: '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/></svg>',
  filter: '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5h18l-7 8v6l-4-2v-4z"/></svg>',
  check: '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12l5 5L20 6"/></svg>',
  alert: '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/></svg>',
  mic: '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  panel: '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16M17.5 8h1M17.5 11h1"/></svg>',
  gear: '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1"/></svg>',
  close: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'
};

function foot() {
  return '<footer class="foot"><div class="wrap">HxSnap demo. Patients and records generated by Synthea (FHIR R4); imaging orders added for the demo. ' +
    (live() ? 'HxSnap works in the background, live on the HxSnap API, which calls Claude over those records. ' : 'HxSnap works in the background; its results are computed over those records ahead of time, not by a live model. ') + 'Not for clinical use. <a href="help.html#disclaimer">Disclaimer</a></div></footer>';
}

/* ---------- views ---------- */
/* Home after sign-in: where to go, in plain words. The widget (the radiologist's view) first,
   then chart detail (the worklist, every fact with its source), the simulated
   dictation system and settings. What HxSnap is was said before sign-in (login.html). */
function viewHome() {
  var n = D.exams.length, ready = D.exams.filter(function (e) { var s = S.liveStatus[e.acc]; return s === 'History ready' || s === 'Sent'; }).length;
  var first = clinicianName().replace(/^Demo /, '');
  return bar(true) + '<main class="wrap home">' +
    '<div class="home-head"><h1>Hello, ' + esc(first) + '</h1><p class="muted" id="homeStat">' + homeStat(n, ready) + '</p></div>' +
    '<div id="gsBox">' + gettingStarted() + '</div>' +
    // The reading room on one page (demo.html): the dictation system and HxSnap side by side.
    '<a class="card try" href="demo.html"><span class="try-h">Try the reading room</span>' +
      '<span class="try-steps"><span><i aria-hidden="true">1</i><span><b>Open a study in the dictation system.</b> Its Clinical History is already in the report.</span></span>' +
      '<span><i aria-hidden="true">2</i><span><b>Read it in HxSnap, beside it.</b> Sources, conflicts, ask the chart, rewrite.</span></span></span>' +
      '<span class="btn primary try-go">Open the reading room \u2192</span></a>' +
    // The widget on its own, as a radiologist would keep it beside the dictation system: a small window.
    '<a class="card door main" href="widget.html" target="hxsnap-widget" onclick="window.open(this.href,\'hxsnap-widget\',\'popup,width=420,height=820\');return false;"><span class="door-ic">' + sized(IC.panel, 26) + '</span><span class="door-t"><b>HxSnap widget <small>\u2197</small></b>' +
      '<span>Opens in its own small window and follows the study open in the dictation system or PACS: the patient, the history sent to the report and the notes it stands on. Ask the chart or rewrite the history.</span></span><span class="door-go" aria-hidden="true">\u2197</span></a>' +
    '<div class="doors">' +
      '<a class="card door" href="#reading"><span class="door-ic">' + IC.doc + '</span><span class="door-t"><b>Chart detail</b><span>Today\u2019s worklist, and for each study every fact with its source, the versions and the activity log.</span></span></a>' +
      '<a class="card door" href="powerscribe.html" target="hxsnap-dictation"><span class="door-ic">' + IC.mic + '</span><span class="door-t"><b>Dictation <small>\u2197</small></b><span>The simulated PowerScribe report. HxSnap\u2019s history arrives in its Clinical History field. Opens in its own window.</span></span></a>' +
      '<a class="card door" href="settings.html"><span class="door-ic">' + IC.gear + '</span><span class="door-t"><b>Settings</b><span>Your style, your quick questions and your subspecialty\u2019s standards' + (S.user.role === 'admin' ? '; the admin console' : '') + '.</span></span></a>' +
    '</div>' +
    '<p class="home-foot"><a href="video.html">HxSnap in 90 seconds (video)</a> \u00b7 <a href="help.html">How to use HxSnap</a> \u00b7 Research prototype \u00b7 synthetic patients only (Synthea) \u00b7 not for clinical use \u00b7 <a href="help.html#disclaimer">Disclaimer</a></p>' +
    '</main>';
}
/* Getting started (onboarding.js): what a new user has done, until all of it is, or they hide it. */
var ONB = null;
function gettingStarted() {
  if (!ONB || ONB.hidden || !live()) return '';
  var items = [
    ['Watch HxSnap in 90 seconds', !!ONB.video, '<button type="button" class="linkish" data-act="tour">Watch it</button>'],
    ['Connect a model', KEY.checked && !KEY.missing, '<a href="settings.html#key">Connect one</a>'],
    ['Open a study', !!ONB.opened, '<a href="#reading">Open one</a>'],
    ['Steer a history', !!ONB.steered, '<a href="#reading">Try it</a>']
  ];
  var done = items.filter(function (x) { return x[1]; }).length;
  if (done === items.length) return '';
  return '<section class="card gs" aria-labelledby="gsT"><div class="gs-h"><h2 id="gsT">Getting started</h2><span class="muted small">' + done + ' of ' + items.length + ' done</span><span class="grow"></span>' +
    '<button type="button" class="btn small" data-act="tour">Open the tour</button><button type="button" class="ib" data-act="gs-hide" aria-label="Hide getting started" title="Hide">✕</button></div>' +
    '<ul class="gs-list">' + items.map(function (x) {
      return '<li' + (x[1] ? ' class="done"' : '') + '><span class="gs-tick" aria-hidden="true">' + (x[1] ? '✓' : '') + '</span><span class="sr-only">' + (x[1] ? 'Done: ' : 'To do: ') + '</span><span>' + esc(x[0]) + '</span>' + (x[1] ? '' : ' ' + x[2]) + '</li>';
    }).join('') + '</ul></section>';
}
function refreshGettingStarted() { var box = $('#gsBox'); if (box) box.innerHTML = gettingStarted(); }
function onboarded(step) { if (window.HxOnboard && live()) HxOnboard.note(step); }
function homeStat(n, ready) { return n + (n === 1 ? ' study' : ' studies') + ' on today\u2019s worklist' + (live() && ready ? ' \u00b7 ' + ready + ' with a history ready' : ''); }

function hl(json) {
  var s = esc(JSON.stringify(json, null, 2));
  return s.replace(/(&quot;[^&]*?&quot;)(\s*:)/g, '<span class="k">$1</span>$2')
          .replace(/:\s(&quot;.*?&quot;)/g, ': <span class="s">$1</span>')
          .replace(/:\s(-?\d+\.?\d*)/g, ': <span class="n">$1</span>');
}
function curDocs() { try { return (S.cur && exam(S.cur) || {}).docs || {}; } catch (e) { return {}; } }
/* A note's citation: a link to the note itself, named by kind and date ("ED note · Nov 27, 2026")
   or scan page, that opens it with the cited words marked. */
function docChip(ref, fact, quote, withDate) {
  var d = curDocs()[ref];
  return '<button type="button" class="src doc' + (d && d.scan ? ' scan' : '') + '" data-src="' + esc(ref) + '" data-all="' + esc(ref) + '"' + (fact ? ' data-fact="' + esc(fact) + '"' : '') +
    ' title="Open the ' + (d && d.scan ? 'scanned document' : 'note') + ', cited words marked">' + IC.doc + esc(HxGlance.docLabel(d, quote, withDate)) + '</button>';
}
function srcChips(refs, fact, quote) {
  if (!refs || !refs.length) return '';
  var groups = {}, docs = curDocs(), notes = [];
  refs.forEach(function (r) {
    var t = r.split('/')[0];
    if (docs[r]) { notes.push(r); return; } // a note, scan or report the agent read
    (groups[t] = groups[t] || []).push(r);
  });
  var label = { Condition: 'Condition', Observation: 'Lab', Procedure: 'Procedure', MedicationRequest: 'Medication', Encounter: 'Encounter', DocumentReference: 'Note', Device: 'Device' };
  return '<span class="srcs">' + Object.keys(groups).map(function (t) {
    var g = groups[t];
    return '<button type="button" class="src" data-src="' + esc(g[g.length - 1]) + '" data-all="' + esc(g.join(' ')) + '"' + (fact ? ' data-fact="' + esc(fact) + '"' : '') + ' title="Open the source record">' + esc(label[t] || t) + (g.length > 1 ? ' ×' + g.length : '') + '</button>';
  }).join('') + notes.map(function (r) { return docChip(r, fact, quote); }).join('') + '</span>';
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
    band = '<rect x="0" y="' + Math.min(y1, y2).toFixed(1) + '" width="' + w + '" height="' + Math.abs(y2 - y1).toFixed(1) + '" style="fill:var(--ok-soft)"/>';
  }
  var d = points.map(function (p, i) { return (i ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(p[1]).toFixed(1); }).join(' ');
  var last = points[points.length - 1];
  var off = ref && ((ref[0] != null && last[1] < ref[0]) || (ref[1] != null && last[1] > ref[1]));
  return '<svg class="spark" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Trend ' + esc(points.map(function (p) { return p[1]; }).join(', ')) + '">' + band +
    '<path d="' + d + '" fill="none" stroke="#8994A3" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<circle cx="' + x(points.length - 1).toFixed(1) + '" cy="' + y(last[1]).toFixed(1) + '" r="3.2" fill="' + (off ? '#B07A14' : '#1F4E8C') + '"/></svg>';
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
/* The header: where you are, the other windows of the reading room, and one menu for you. */
/* home: the home page's header has only the logo and the account menu (its cards are the way on). */
function bar(home) {
  var u = S.user, admin = u.role === 'admin';
  var menu = '<details class="umenu"><summary aria-label="Your account"><span class="avatar" style="width:30px;height:30px;font-size:11px">' + esc(initials(u.name)) + '</span><span class="whoname">' + esc(u.name) + '</span></summary>' +
    '<div class="umenu-pop" role="menu"><div class="umenu-who"><b>' + esc(u.name) + '</b><span>' + (admin ? 'Administrator' : 'Radiologist') + (u.via === 'sso' ? ' · single sign-on' : '') + '</span></div>' +
    '<a role="menuitem" href="#home">Home</a><button type="button" role="menuitem" data-act="tour">Getting started</button><a role="menuitem" href="help.html">How to use HxSnap</a><button type="button" role="menuitem" data-act="keys">Keyboard shortcuts <kbd>?</kbd></button><a role="menuitem" href="settings.html">My settings</a><a role="menuitem" href="settings.html#questions">Quick questions</a>' +
    (admin ? '<a role="menuitem" href="settings.html#prompts">Admin console</a>' : '') +
    '<div class="umenu-theme" role="group" aria-label="Appearance"><span>Appearance</span><span class="modesw">' +
      [['light', 'Light'], ['dark', 'Dark'], ['system', 'System']].map(function (t) { return '<button type="button" data-act="theme" data-theme="' + t[0] + '" aria-pressed="' + (HxTheme.get() === t[0]) + '">' + t[1] + '</button>'; }).join('') + '</span></div>' +
    '<button type="button" role="menuitem" data-act="signout">Sign out</button></div></details>';
  return '<header class="bar"><div class="wrap"><a class="logo" href="#home" title="Home">' + LOGO + 'HxSnap</a>' +
    '<span class="spacer"></span>' + (home ? '<span class="syn" title="Every patient is synthetic (Synthea)">Synthetic data</span>' + menu + '</div></header>' : barTools(menu));
}
function barTools(menu) {
  return '<span id="fcChip">' + fcChip() + '</span>' + toolsMenu() + '<span class="syn" title="Every patient is synthetic (Synthea)">Synthetic data</span>' +
    '<a class="btn small dictlink" href="powerscribe.html" target="hxsnap-dictation" title="The simulated PowerScribe One report template, where HxSnap\u2019s history arrives. Opens in its own window.">' + IC.doc + '<span>Dictation</span></a>' +
    '<a class="btn small" href="widget.html" target="hxsnap-widget" title="HxSnap\u2019s compact panel: follows the open study in its own small window" onclick="window.open(this.href,\'hxsnap-widget\',\'popup,width=400,height=780\');return false;">Widget \u2197</a>' +
    menu + '</div></header>';
}

/* Demo tools, out of the way: how HxSnap runs (Live or Replay) and new test orders. */
function toolsMenu() {
  return '<details class="umenu tools"><summary>Demo tools</summary><div class="umenu-pop" role="group" aria-label="Demo tools">' +
    '<div class="tool-row"><span>Runs on</span>' + modeSwitch() + '</div><div id="demoBox">' + demoBox() + '</div></div></details>';
}

/* ---------- background run: no steps on screen, everything goes to the activity log ---------- */
var STAGES = ['Retrieve patient records', 'Extract relevant clinical facts', 'Verify and reconcile information', 'Generate clinical history', 'Send to the report'];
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
  audit(acc, 'clinician', 'Opened the study', { accession: acc });
  RUNNING[acc] = setTimeout(function () { finishRun(acc); }, reduceMotion ? 500 : 2200);
}
function finishRun(acc) {
  delete RUNNING[acc];
  var e = exam(acc), b = bounds(e);
  e.steps.forEach(function (s, i) { audit(acc, s.frm, s.chip, s.payload, s.to, i >= b[3] ? 4 : i >= b[2] ? 3 : i >= b[1] ? 2 : 1); });
  if (e.macro) {
    var prev = S.drafts[acc];
    S.drafts[acc] = { text: e.macro, origin: LR[acc] && LR[acc].focus ? 'steered' : 'hxsnap' };
    if (!live() && !(prev && prev.text === e.macro)) audit(acc, 'agent', 'Wrote the Clinical History', { text: e.macro }, null, 4);
  }
  S.done[acc] = true; save('done', S.done); save('drafts', S.drafts);
  if (!live()) audit(acc, 'agent', 'Clinical History ready to send', null, null, 5);
  if (e.macro && !D.ehr) sendToDictation(acc, e.macro); // the simulated EHR's interface engine sends it there
  if (live()) loadMeta(acc);
  paint(acc);
}
/* Redraw what a study's result changes: the context panel and the Clinical History card. */
function paint(acc) {
  if (S.cur === acc && $('#ctx')) {
    $('#ctx').innerHTML = ctxHtml(acc);
    refreshGlance(acc);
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
  x.macro = ''; x.question = ''; x.kept = 0; x.docs = null;
  return x;
}
function applyBriefing(acc, b) {
  var x = L[acc];
  ['sections', 'missing', 'discrepancies', 'leftOut', 'leftOutCount', 'sensitiveHidden', 'kept', 'technique', 'profileName', 'question', 'docs'].forEach(function (k) { if (b[k] !== undefined) x[k] = b[k]; });
  LR[acc].briefing = true;
}
/* Opening a study: show its stored run if it has one, otherwise start one. */
function ensureLive(acc) {
  if (LR[acc]) return;
  L[acc] = blankLive(acc);
  var r = LR[acc] = { loading: true, done: false, stages: [], error: null, got: 0 };
  api('GET', '/api/studies/' + acc).then(function (s) {
    if (LR[acc] !== r) return;
    takeStudy(acc, s);
    if (D.ehr && s.status === 'History ready') META_T[acc] = setTimeout(function () { loadMeta(acc); }, 4000);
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
  if (s.history) { L[acc].macro = s.history.text; (S.meta[acc] = S.meta[acc] || {}).refs = s.history.fact_refs || null; }
  if (!r.error) S.done[acc] = true;
  // Without the simulated EHR there is no interface engine: the page sends a stored history to
  // the simulated dictation system itself, as it does for a run that finishes here.
  if (s.history && !D.ehr) {
    // The current history is the API's draft (a restored or rewritten version), else the run's.
    var text = (s.draft && s.draft.text) || s.history.text, d = S.drafts[acc], sent = S.sent[acc];
    if (!d || d.text !== text) { S.drafts[acc] = { text: text, origin: (s.draft && s.draft.origin) || 'hxsnap' }; save('drafts', S.drafts); }
    if (!sent || sent.text !== text) sendToDictation(acc, text);
  }
  paint(acc);
}
/* focus: steer this run (POST /steer); otherwise a plain run. */
function startLive(acc, opened, focus, how) {
  // A rewrite or a new run keeps the last briefing on screen, dimmed, until the new one arrives.
  var prev = LR[acc] && LR[acc].briefing && L[acc];
  var r = LR[acc] = { done: false, stages: [], error: null, got: 0, focus: focus || (how === 'rewrite' ? 'in my style' : null), stale: !!prev };
  L[acc] = prev || blankLive(acc);
  delete S.done[acc];
  if (opened) audit(acc, 'clinician', 'Opened the study', { accession: acc });
  paint(acc);
  var path = how === 'rewrite' ? '/rewrite' : focus ? '/steer' : '/run';
  var req = path !== '/run' ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(focus ? { focus: focus } : {}) } : { method: 'POST' };
  fetch(API_BASE + '/api/studies/' + acc + path, req).then(function (res) {
    if (!res.ok && path !== '/run') return res.json().catch(function () { return {}; }).then(function (j) { r.done = true; r.error = { stage: 4, message: 'Not steered: ' + (j.message || 'HTTP ' + res.status), partial: false }; delete LR[acc]; ensureLive(acc); hxError(r.error.message); });
    if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
    if (path !== '/run') onboarded('steered');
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
  else if (kind === 'briefing') { r.stale = false; applyBriefing(acc, data); paint(acc); } // verified results, shown at once
  else if (kind === 'history_draft') { L[acc].macro = data.text; (S.meta[acc] = S.meta[acc] || {}).refs = data.fact_refs || null; }
  // An API from before automatic delivery ends a run with waiting_for_approval instead of done
  // (the public prototype runs on it until its next deploy).
  else if (kind === 'done' || kind === 'waiting_for_approval') { r.done = true; finishRun(acc); refreshStatuses(); }
  else if (kind === 'error') {
    r.error = data; r.done = true;
    if (data.stage <= 4) r.stages[data.stage - 1] = { status: 'failed', detail: data.message };
    paint(acc); refreshStatuses();
  }
}
/* On the simulated EHR, new orders arrive during the day and the interface engine sends their
   histories: pick up both without a reload. */
/* ---------- Demo orders (simulated EHR): order a test patient's exam now and watch it arrive ---------- */
var DEMO = { list: null, key: '', open: false, busy: false, msg: '', bad: false, waitFor: null };
function demoBox() {
  if (!D.ehr || !live()) return '';
  if (!DEMO.list) { loadDemo(); return ''; }
  if (!DEMO.list.length) return '';
  return '<details class="demo"' + (DEMO.open ? ' open' : '') + '><summary>New test order</summary>' +
    '<p class="hint">Order a hard case now. HxSnap reads the chart and sends the history to the report in about 20 seconds.</p>' +
    '<label class="sr-only" for="demoKey">Test patient</label><select id="demoKey">' +
    DEMO.list.map(function (s) { return '<option value="' + esc(s.key) + '"' + (s.key === DEMO.key ? ' selected' : '') + '>' + esc(s.about.replace(/\s*\(the bug of [^)]*\)/, '')) + '</option>'; }).join('') + '</select>' +
    '<button type="button" class="btn small primary" data-act="demo-order"' + (DEMO.busy ? ' disabled' : '') + '>' + (DEMO.busy ? 'Ordering\u2026' : 'Order it') + '</button>' +
    (DEMO.msg ? '<p class="hint' + (DEMO.bad ? ' err' : '') + '" role="status">' + esc(DEMO.msg) + '</p>' : '') + '</details>';
}
function refreshDemo() { var b = $('#demoBox'); if (b) { var d = b.querySelector('details'); if (d) DEMO.open = d.open; b.innerHTML = demoBox(); } }
function loadDemo() {
  if (DEMO.loading) return; DEMO.loading = true;
  api('GET', '/api/demo/scenarios').then(function (j) { DEMO.list = j.scenarios || []; refreshDemo(); }).catch(function () { DEMO.list = []; });
}
function placeDemo() {
  var sel = $('#demoKey'); if (!sel || DEMO.busy) return;
  DEMO.key = sel.value; DEMO.busy = true; DEMO.open = true; DEMO.msg = ''; refreshDemo();
  api('POST', '/api/demo/order', { key: sel.value }).then(function (j) {
    DEMO.msg = 'Ordered ' + j.acc + '. It opens here as soon as it reaches the worklist.'; DEMO.bad = false; DEMO.waitFor = j.acc;
    pollOrders(true);
  }).catch(function (err) { DEMO.msg = err.message; DEMO.bad = true; })
    .then(function () { DEMO.busy = false; refreshDemo(); });
}
function pollOrders(once) {
  if (!D.ehr) return;
  if (!once) setTimeout(pollOrders, 5000);
  fetch('/data.js', { cache: 'no-store' }).then(function (r) { return r.ok ? r.text() : Promise.reject(); }).then(function (t) {
    var fresh = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)), added = 0;
    fresh.patients.forEach(function (p) { if (!patient(p.id)) D.patients.push(p); });
    fresh.exams.forEach(function (e) { if (!recorded(e.acc)) { D.exams.push(e); added++; } });
    refreshStatuses();
    if (DEMO.waitFor && recorded(DEMO.waitFor)) { var acc = DEMO.waitFor; DEMO.waitFor = null; DEMO.msg = ''; refreshDemo(); location.hash = '#reading-' + acc; }
  }).catch(function () { /* try again next time */ });
}
setTimeout(pollOrders, 5000);
function refreshStatuses() {
  api('GET', '/api/worklist').then(takeWorklist).catch(function () {});
}

/* ---------- Live: the study's history, versions and delivery, from the API ---------- */
function takeStudy(acc, s) {
  S.liveStatus[acc] = s.status;
  if (s.draft && s.draft.text) S.drafts[acc] = { text: s.draft.text, origin: s.draft.origin };
  var cur = s.draft && s.draft.text;
  S.meta[acc] = { versions: s.versions || [], delivery: s.delivery || null, steering: s.steering || null, refs: s.history && s.history.text === cur ? s.history.fact_refs || null : null };
}
/* Reload the study's versions and delivery; while it is not yet sent, check again (the interface
   engine sends within seconds on the simulated EHR). */
var META_T = {};
function loadMeta(acc) {
  clearTimeout(META_T[acc]);
  return api('GET', '/api/studies/' + acc).then(function (s) {
    var before = JSON.stringify((S.meta[acc] || {}).refs || null);
    takeStudy(acc, s);
    // The lines the history cites changed (a new version): mark them in the briefing.
    if (S.cur === acc && JSON.stringify(S.meta[acc].refs) !== before) paint(acc);
    else if (S.cur === acc) refreshHx(acc);
    refreshList();
    if (D.ehr && s.status === 'History ready' && S.cur === acc) META_T[acc] = setTimeout(function () { loadMeta(acc); }, 4000);
  }).catch(function () { /* the card keeps what it has */ });
}
/* Steering and questions call the model, so the public prototype API refuses them. */
function canSteer() { return live(); } // signed in (auth.js), so the API lets them steer
var HX_ERR = {};
function hxError(msg) { if (S.cur) { HX_ERR[S.cur] = msg; refreshHx(S.cur); } }
/* One vocabulary everywhere (glance.js): Reading chart, Ready, Sent, Stopped. */
function accState(acc) {
  var st;
  if (live()) {
    var r = LR[acc], ready = !!(S.drafts[acc] && S.drafts[acc].text);
    st = HxGlance.status(S.liveStatus[acc], { running: !!(r && !r.done), error: !!(r && r.error) || (!r && !!S.stopped[acc]), ready: ready || !!(r && r.done && !r.error) });
    if (r && !r.done && r.focus) st = { text: 'Rewriting', cls: 'run' };
  } else {
    var sent = S.sent[acc] && S.drafts[acc] && S.sent[acc].text === S.drafts[acc].text;
    st = HxGlance.status(RUNNING[acc] ? 'Agent running' : sent ? 'Sent' : S.done[acc] ? 'History ready' : '', {});
  }
  return [st.text, st.cls];
}

/* ---------- workspace: accessions | PACS + report | clinical context ---------- */
function viewReading() {
  var acc = S.cur && exam(S.cur) ? S.cur : null;
  return bar() + '<main class="ws' + (following() ? ' follow' : '') + (S.listOpen ? ' listopen' : '') + '">' +
    '<nav class="acc-col" aria-label="Worklist"><button type="button" class="rail" data-act="list-toggle" aria-expanded="' + !!S.listOpen + '" title="The worklist (the dictation system chooses the study)">' + IC.doc + '<span>Worklist</span></button>' +
    '<div class="acc-top"><h2 class="label">Worklist <span class="cnt" id="accCount"></span></h2></div><div id="noticeBox">' + notice() + '</div>' +
    '<label class="sr-only" for="accSearch">Search the worklist</label><input type="search" id="accSearch" class="acc-search" placeholder="Search name, exam, accession, indication" value="' + esc(S.q) + '" autocomplete="off">' +
    '<div class="acc-list" id="accList">' + accList() + '</div></nav>' +
    '<div class="center">' + (acc ? '<div id="glance">' + glanceHtml(acc) + '</div>' + centerHtml(acc) : emptyCenter()) + '</div>' +
    '<aside class="card ctx' + (S.quotes ? ' showq' : '') + '" id="ctx" aria-label="Clinical context" aria-live="polite">' + (acc ? ctxHtml(acc) : '<div class="ctx-empty"><h2>Clinical context</h2><p>Open an accession. HxSnap reads the chart in the background and sends the Clinical History to your report template.</p></div>') + '</aside>' +
    '</main>' + foot();
}
function prio(e) { return { STAT: 0, Urgent: 1, Routine: 2 }[e.priority]; }
function accList() {
  var all = D.exams.slice().sort(function (a, b) { return prio(a) - prio(b) || a.time.localeCompare(b.time); });
  var shown = all.filter(function (e) { var p = patient(e.patient); return HxGlance.matches(S.q, [e.acc, e.exam, e.indication, p.name, p.mrn]); });
  var c = $('#accCount'); if (c) c.textContent = S.q ? shown.length + ' of ' + all.length : String(all.length);
  if (!shown.length) return '<p class="hint">No study matches “' + esc(S.q) + '”.</p>';
  return shown.map(function (e) {
    var p = patient(e.patient), st = accState(e.acc), mk = rowMarks(e.acc);
    var marks = (mk && mk.conflicts ? '<span class="mk conflict" title="' + plural(mk.conflicts, 'conflict') + ' in the record">' + plural(mk.conflicts, 'conflict') + '</span>' : '');
    return '<button type="button" class="acc" data-acc="' + e.acc + '" title="' + esc(e.exam + ' · ' + e.acc + (e.indication ? ' · ' + e.indication : '')) + '" aria-pressed="' + (e.acc === S.cur) + '">' +
      '<span class="acc-exam">' + esc(HxGlance.shortExam(e.exam)) + '</span>' +
      '<small class="acc-who"><span class="prio ' + e.priority.toLowerCase() + '">' + esc(e.priority) + '</span> · ' + esc(p.name) + ' · ' + p.age + ' ' + sexShort(p) + '</small>' +
      (e.indication ? '<small class="acc-ind">' + esc(e.indication) + '</small>' : '') +
      (marks || st[0] ? '<span class="acc-marks">' + marks + (st[0] ? '<span class="ast ' + st[1] + '">' + esc(st[0]) + '</span>' : '') + '</span>' : '') + '</button>';
  }).join('');
}
/* The pinned-line count and conflicts for a row: the study's own briefing once loaded here,
   otherwise the worklist's marks from the API. */
function rowMarks(acc) {
  var e = live() ? L[acc] : (S.done[acc] ? recorded(acc) : null);
  if (e && (live() ? LR[acc] && LR[acc].briefing : true)) return { conflicts: HxGlance.conflicts(e).length };
  return live() ? HxGlance.marks(S.marks[acc]) : null;
}
function refreshList() { var l = $('#accList'); if (l) l.innerHTML = accList(); }
function emptyCenter() {
  return '<div class="pacs" role="note"><strong>Clinical History</strong><span>Select a study on the left to see the history HxSnap sent to its report.</span></div>';
}
/* ---------- the glance strip: who, what, why, and what must not be missed ----------
   Identity (name, age and sex, MRN, date of birth, exam, accession, priority, whether HxSnap is
   following the dictation system), the order's indication and the question HxSnap inferred, then
   the safety lines and the conflicts (glance.js) under the history, quietly. */
function glanceHtml(acc) {
  var e = exam(acc), p = patient(e.patient);
  var id = '<div class="ident"><b class="pname">' + esc(p.name) + '</b><span>' + p.age + ' ' + sexShort(p) + '</span>' +
    (p.mrn ? '<span><small>MRN</small> ' + esc(p.mrn) + '</span>' : '') + (p.birthDate ? '<span><small>DOB</small> ' + esc(fdate(p.birthDate)) + '</span>' : '') +
    followChip(acc) + '</div>' +
    '<div class="ident2"><span class="prio ' + esc(String(e.priority || '').toLowerCase()) + '">' + esc(e.priority) + '</span><b>' + esc(e.exam) + '</b><span class="num">' + esc(e.acc) + '</span></div>';
  var why = (e.indication ? 'Ordered for <q>' + esc(e.indication) + '</q>.' : 'No indication on the order.') +
    (e.question ? ' <span class="rq">Reading for: ' + esc(e.question) + '</span>' : '');
  return '<section class="glance" aria-label="Patient and study">' + id + '<p class="why">' + why + '</p></section>';
}
/* Whether the study on screen is the one open in the dictation system: a mismatch is a wrong-patient risk. */
function followChip(acc) {
  if (FC.state !== 'on') return '';
  if (FC.open && FC.open !== acc) return '<span class="fstate warn" role="status">' + IC.alert + 'Dictation system has ' + esc(FC.open) + ' open</span>';
  return '<span class="fstate on"><i aria-hidden="true"></i>' + (FC.open === acc ? 'Following the dictation system' : 'Following the reading session') + '</span>';
}
/* Conflicts between records, at the bottom of the page. Nothing when there are none or the chart
   is not read yet. Safety lines are the technologist's: Clinical context keeps them (ctxFacts). */
function pinsHtml(acc) {
  var e = exam(acc), lr = live() ? LR[acc] : null;
  var have = live() ? !!(lr && (lr.briefing || lr.stale)) || !!S.done[acc] : !!S.done[acc];
  var cs = have ? HxGlance.conflicts(e) : [];
  if (!cs.length) return '';
  var used = usedLines(acc);
  return '<div class="pins"><h3 class="label">Conflicts between records</h3><ul aria-label="Conflicts between records">' + cs.map(function (d, i) {
    return '<li class="pin conflict' + (used['conflict:' + i] ? ' used' : '') + '" data-line="conflict:' + i + '"><span class="t">' + IC.alert + esc(d.text) + '</span>' + srcChips(d.src, d.text, d.quote) + '</li>';
  }).join('') + '</ul></div>';
}
/* The briefing lines the current history cites (glance.js maps the API's fact ids). */
function usedLines(acc) { var r = (S.meta[acc] || {}).refs; return r ? HxGlance.used(r, exam(acc)) : {}; }
function refreshGlance(acc) {
  if (S.cur !== acc) return;
  var g = $('#glance'), p = $('#pins');
  if (g) g.innerHTML = glanceHtml(acc);
  if (p) p.innerHTML = pinsHtml(acc);
}
function hhmm(t) { var d = new Date(t); return (d.getHours() < 10 ? '0' : '') + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes(); }
/* Quick rewrites; each writes a new version. 'quick' ones change only how it reads and are
   written again from the verified facts in seconds (POST /rewrite); the others may need facts the
   briefing left out, so HxSnap reads the chart again (POST /steer). */
var REWRITES = [
  ['Shorter', 'Make it shorter: one or two sentences', 'quick'],
  ['My style', '', 'quick'],
  ['Lead with oncologic', 'Lead with the oncologic history: diagnoses, stage, treatments and their dates'],
  ['Lead with surgical', 'Lead with the surgical history: operations and their dates']
];
/* Quick questions go to the chart and never change the report: the radiologist's own
   (settings.html), or their subspecialty's, after "Why this exam?". */
var WHY = 'Why was this exam ordered?';
var QUESTIONS = ['Oncologic history?', 'Surgical history?', 'Any implanted device?'];
api('GET', '/api/me/settings').then(function (j) { if (j && j.questions && j.questions.length) { QUESTIONS = j.questions; refreshChips(); } }).catch(function () { /* the defaults */ });
function chips() {
  var off = canSteer() ? '' : ' disabled';
  return '<div class="qchips" role="group" aria-label="Quick questions"><span class="qlab">Ask</span>' + [WHY].concat(QUESTIONS).slice(0, 5).map(function (q, i) {
      return '<button type="button" class="qchip ask" data-act="ask" data-q="' + esc(q) + '"' + off + ' title="Ask the chart' + (i < 4 ? ' (' + (i + 1) + ')' : '') + '">' + esc(q === WHY ? 'Why this exam?' : q) + '</button>';
    }).join('') + '</div>' +
    '<div class="qchips" role="group" aria-label="Quick rewrites"><span class="qlab">Rewrite</span>' + REWRITES.map(function (c) {
      var quick = c[2] === 'quick';
      return '<button type="button" class="qchip rw" data-act="' + (quick ? 'rewrite' : 'steer') + '" data-focus="' + esc(c[1]) + '"' + off +
        ' title="' + (c[1] ? '' : 'Your style from My settings. ') + (quick ? 'Written again from the verified facts in a few seconds' : 'HxSnap reads the chart again with this focus') + '; the new version goes to the report">' + esc(c[0]) + '</button>';
    }).join('') + '</div>';
}
function refreshChips() { var c = $('#chips'); if (c) c.innerHTML = chips(); }
function centerHtml(acc) {
  var ok = canSteer(), off = ok ? '' : ' disabled';
  return '<section class="card report hxcard" aria-labelledby="hxTitle">' +
      '<div class="report-head"><h2 class="label" id="hxTitle">Clinical History</h2></div>' +
      '<div class="field hx" id="hxBody">' + hxBody(acc) + '</div>' +
    '</section>' +
    '<section class="card report steercard" aria-label="Ask the chart or rewrite the history">' +
      '<form class="field steer" id="steerForm" autocomplete="off">' +
        '<div class="steerbox"><label class="sr-only" for="steerField">Steer the history or ask the chart</label>' +
        '<textarea id="steerField" rows="1" maxlength="300" placeholder="' + (ok ? 'Ask the chart, or say how to rewrite the history…' : 'Steering needs Live mode') + '"' + off + '></textarea>' +
        (ok ? micBtn('steerField') : '') +
        '<button type="button" class="btn small" data-act="ask" id="askGo"' + off + ' title="Answer from the verified facts; the report does not change">Ask</button>' +
        '<button type="button" class="btn small" data-act="steer" id="steerGo"' + off + ' title="Write a new version and send it to the report">Rewrite</button></div>' + (ok ? dictP('steerField') : '') +
        '<div id="chips">' + chips() + '</div>' +
        '<div id="askOut" aria-live="polite">' + askHtml(acc) + '</div>' +
      '</form>' +
    '</section>' +
    '<div id="pins">' + pinsHtml(acc) + '</div>';
}
/* The history as sent, where it went, and its versions. */
function hxBody(acc) {
  var d = S.drafts[acc] || { text: '' }, r = live() ? LR[acc] : null, busy = running(acc), m = S.meta[acc] || {};
  var dl = m.delivery, sentAt = dl && dl.current ? dl.t : !live() && S.sent[acc] && S.sent[acc].text === d.text ? S.sent[acc].at : null;
  var badge = busy ? [r && r.focus ? 'Rewriting…' : 'Reading chart…', 'run'] : accState(acc)[0] === 'Sent' ? ['Sent' + (sentAt ? ' ' + hhmm(sentAt) : ''), 'ok'] : d.text ? ['Ready', 'ready'] : r && r.error ? ['Stopped', 'err'] : ['', ''];
  var out = '<div class="hx-head">' + (d.origin === 'steered' ? '<span class="muted">Steered</span>' : d.origin === 'restored' ? '<span class="muted">Restored</span>' : '<span></span>') + (badge[0] ? '<span class="badge ' + badge[1] + '">' + esc(badge[0]) + '</span>' : '') + '</div>';
  var linked = Object.keys(usedLines(acc)).length > 0;
  if (d.text) out += '<p class="hxtext' + (linked ? ' linked' : '') + '" id="hxText"' + (linked ? ' role="button" tabindex="0" data-act="show-used" aria-pressed="' + !!S.hlUsed + '" title="Highlight the briefing lines this history stands on"' : '') + '>' + esc(d.text) + '</p>';
  else if (r && r.error && r.error.code === 'no_api_key') out += '<p class="hxtext none">Not written yet: HxSnap needs a model connection of yours to read this chart. <a href="settings.html#key">Connect a model</a></p>';
  else if (r && r.error) out += '<p class="hxtext none">HxSnap stopped: ' + esc(r.error.message) + ' Nothing was sent; the report shows the order’s indication.</p>';
  else out += '<p class="hxtext none">' + (busy ? 'The history appears here and in the report when HxSnap finishes.' : 'Nothing yet.') + '</p>';
  if (HX_ERR[acc]) out += '<p class="err" role="alert">' + esc(HX_ERR[acc]) + '</p>';
  // Sent after the report was opened: the report keeps its earlier text, so copying is the way in.
  var late = live() && D.ehr && dl && dl.current && FC.open === acc && FC.openedAt && dl.t > FC.openedAt;
  if (d.text) out += '<div class="row"><button type="button" class="btn small' + (late ? ' primary' : '') + '" data-act="copy">Copy</button>' + deliveryText(acc) + '</div>';
  // The notes and scans this history stands on, each a link to the note itself.
  var srcs = d.text ? HxGlance.sources(exam(acc), m.refs) : [];
  if (srcs.length) out += '<div class="srcline"><span class="lab">Sources</span>' + srcs.map(function (x) { return docChip(x.ref, '', x.quote, true); }).join('') + '</div>';
  var vs = m.versions || [];
  if (vs.length > 1) {
    out += '<details class="vers"' + (S.versOpen ? ' open' : '') + '><summary>' + plural(vs.length, 'version') + '</summary><ol class="vlist">' + vs.map(function (v) {
      var current = v.text === d.text && v.n === vs[0].n;
      return '<li><span class="muted">v' + v.n + ' · ' + hhmm(v.t) + ' · ' + (v.origin === 'steered' ? 'steered: “' + esc(v.focus || '') + '”' : v.origin === 'restored' ? 'restored from ' + esc(v.focus || 'an earlier version') : 'automatic') + (current ? ' · current' : '') + '</span><span>' + esc(v.text) + '</span>' +
        (current || v.text === d.text || !canSteer() || busy ? '' : '<span><button type="button" class="btn small" data-act="restore" data-n="' + v.n + '" title="Make this the current history; it goes to the report again">Use this version</button></span>') + '</li>';
    }).join('') + '</ol></details>';
  }
  return out;
}
/* Where the history went, in a few words; protocol details in the tooltip. */
function deliveryText(acc) {
  var d = S.drafts[acc] || { text: '' }, line = function (cls, text, title) { return '<span class="hint deliv ' + cls + '" id="hxDeliv"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + text + '</span>'; };
  if (live() && D.ehr) {
    var dl = (S.meta[acc] || {}).delivery;
    if (dl && dl.current) {
      // A report already open when this version arrived keeps its earlier text.
      var stale = FC.open === acc && FC.openedAt && dl.t > FC.openedAt;
      return line(stale ? 'warn' : 'ok', stale ? 'Sent ' + hhmm(dl.t) + ', after the report was opened: copy it in' : '✓ Sent ' + hhmm(dl.t) + ' to the report',
        'PowerScribe {History}: ' + (dl.powerscribe || 'not sent') + ' · Dragon Copilot: ' + (dl.dragon || 'not sent'));
    }
    return line('', 'Sending…');
  }
  var sent = S.sent[acc];
  return sent && sent.text === d.text ? line('ok', '✓ Sent ' + hhmm(sent.at) + ' to the simulated dictation system') : line('', 'Not sent yet');
}
function askHtml(acc) {
  var a = S.answers[acc];
  if (!a) return '';
  if (a.pending) return '<p class="hint">Looking in the verified facts…</p>';
  if (a.error) return '<div class="answer err" role="alert">' + esc(a.error) + '</div>';
  return '<div class="answer"><p class="flabel">“' + esc(a.question) + '”</p><p>' + esc(a.answer) + '</p>' +
    (a.facts.length ? '<div class="items">' + a.facts.map(function (f) { return '<div class="it"><span class="t">' + esc(f.text) + '</span>' + srcChips(f.src, f.text, f.quote) + '</div>'; }).join('') + '</div>' : '') +
    '<div class="row">' + (a.found ? '<button type="button" class="btn small" data-act="add-answer">Add to the history</button>' : '<span class="hint">Not in the verified facts.</span><button type="button" class="btn small" data-act="search-chart" title="Run HxSnap again with this as the focus: it searches the whole chart and writes a new version">Search the whole chart</button>') + '</div></div>';
}
function ctxHtml(acc) {
  var e = exam(acc), ident = '';
  var lr = live() ? LR[acc] : null;
  if (lr && lr.error && lr.error.code === 'no_api_key') {
    // Not a failure: nothing was read or recorded. The user's own key pays for new histories.
    return '<div class="ctx-head"><h2>Clinical context</h2></div>' + ctxLinks() +
      '<div class="callout" role="status"><h3>' + IC.alert + ' Connect a model to read this chart</h3><p>HxSnap has not read this chart yet, and new histories are written with your own API key, from Anthropic or OpenAI: about $0.17 for a new history with Claude Sonnet 5.5, nothing for one already written. Keys are kept encrypted, and you can remove one or cap your daily spend at any time.</p>' +
      '<div class="row"><a class="btn small primary" href="settings.html#key">Connect a model</a><button type="button" class="btn small" data-act="rerun">Read the chart</button></div></div>';
  }
  if (lr && lr.error) {
    return '<div class="ctx-head"><h2>Clinical context</h2><span class="ctxstat err">' + IC.alert + 'HxSnap stopped</span></div>' + ctxLinks() +
      '<div class="callout err" role="alert"><h3>' + IC.alert + ' HxSnap could not finish reading the chart</h3><p>' + esc(lr.error.message) + '</p><p>' +
      (lr.briefing ? 'What it had checked before it stopped is shown below. ' : 'Nothing had been checked yet. ') + (LIVE_ONLY ? 'Run it again.</p>' : 'Run it again, or switch to Replay to see a recorded result.</p>') +
      '<div class="row"><button type="button" class="btn small" data-act="rerun">Run again</button>' + (LIVE_ONLY ? '' : '<button type="button" class="btn small" data-act="mode-replay">Switch to Replay</button>') + '</div></div>' +
      (lr.briefing ? ctxFacts(e) : '');
  }
  var busy = lr && !lr.done;
  if (busy && (lr.briefing || lr.stale)) {
    // The briefing is verified before the history is written: show it now. During a rewrite the
    // previous one stays, dimmed, until the new one arrives.
    return '<div class="ctx-head"><h2>Clinical context</h2><span class="ctxstat run"><span class="spin" aria-hidden="true"></span>' + (lr.stale ? (lr.focus ? 'Rewriting…' : 'Reading the chart again…') : 'Writing the history…') + '</span></div>' + ctxLinks() +
      '<div class="' + (lr.stale ? 'stale' : '') + '" aria-busy="' + !!lr.stale + '">' + ctxFacts(e) + '</div>';
  }
  if (!S.done[acc]) {
    return '<div class="ctx-head"><h2>Clinical context</h2><span class="ctxstat run"><span class="spin" aria-hidden="true"></span>Reading the chart…</span></div>' + ident +
      '<div class="skeleton" aria-hidden="true"><span style="width:90%"></span><span style="width:74%"></span><span style="width:84%"></span><span style="width:60%"></span><span style="width:80%"></span></div>';
  }
  return '<div class="ctx-head"><h2>Clinical context</h2><span class="ctxstat ok">' + IC.check + e.kept + ' facts, all cited</span><button type="button" class="qtoggle" data-act="quotes" aria-pressed="' + !!S.quotes + '">' + (S.quotes ? 'Hide quotes' : 'Show quotes') + '</button></div>' + ctxLinks() + ctxFacts(e);
}
/* The chart, notes, activity log and what was sent: in the panel's header, not under every fact. */
function ctxLinks() { return '<div class="ctx-links"><button type="button" class="linkbtn" data-act="chart">Full chart</button><button type="button" class="linkbtn" data-act="notes">Notes</button><button type="button" class="linkbtn" data-act="log">Activity log</button><button type="button" class="linkbtn" data-act="export">What was sent</button></div>'; }

/* ---------- Sending the history to the dictation system (export.js, powerscribe.html) ----------
   The history goes out as an HL7 ORM^O01, the way an interface engine carries it into PowerScribe
   One's {History} merge field. On the simulated EHR the interface engine (ehr/interface) sends it.
   Elsewhere this page does, as soon as the history is ready: a BroadcastChannel to powerscribe.html
   in another tab, plus a localStorage outbox for when that tab is closed. */
var HX_CHANNEL = 'hxsnap-interface', HX_OUTBOX = 'hxsnap.interface.outbox';
function exportInput(acc, text) {
  var e = exam(acc), p = patient(e.patient);
  return { order: { acc: e.acc, exam: e.exam, indication: e.indication }, patient: { mrn: p.mrn, given: p.given, family: p.family, birthDate: p.birthDate, sex: p.sex }, history: text };
}
function sendToDictation(acc, text) {
  if (!window.HxExport || !String(text || '').trim()) return;
  var at = Date.now(), msg;
  try { msg = window.HxExport.toOrm(exportInput(acc, text)); } catch (err) { hxError('Not sent to the report: ' + err.message); return; }
  try {
    var box = JSON.parse(localStorage.getItem(HX_OUTBOX) || '[]') || [];
    box = box.filter(function (m) { return m.acc !== acc; }).concat([{ acc: acc, at: at, msg: msg }]).slice(-100);
    localStorage.setItem(HX_OUTBOX, JSON.stringify(box));
  } catch (err) { /* storage unavailable: an open dictation tab still gets it below */ }
  try { if (window.BroadcastChannel) { var ch = new BroadcastChannel(HX_CHANNEL); ch.postMessage({ acc: acc, at: at, msg: msg }); ch.close(); } } catch (err) { /* no channel */ }
  S.sent[acc] = { text: text, at: at }; save('sent', S.sent);
  audit(acc, 'clinician', 'Sent the Clinical History to the dictation system (HL7 ORM^O01, History field)', { message: msg.split('\r') }, null, 5);
}
function openExport() {
  var acc = S.cur, d = S.drafts[acc] || { text: '' }, X = window.HxExport;
  var head = '<p class="muted" style="font-size:13px">' + esc(d.text ? deliveryText(acc).replace(/\{History\}/, '{History}') : 'Nothing has been sent: there is no Clinical History yet.') + '</p>' +
    '<div class="row"><a class="btn small primary" href="powerscribe.html" target="hxsnap-dictation">Open the dictation system</a></div>';
  if (!X || !d.text.trim()) { drawer('What was sent', acc, head, true); return; }
  var input = exportInput(acc, d.text), hl7 = X.toOrm(input), dc = X.toDragonDraft(input);
  drawer('What was sent', acc + ' · synthetic data',
    head +
    '<section><h3 class="dh">PowerScribe One · HL7 ORM^O01</h3><p class="muted" style="font-size:13px">The history goes in OBX (value type CE, code H), which fills the template’s {History} merge field when the report opens; the indication goes in OBR-31, {Reason For Study}. Times and control IDs differ in the message actually sent.</p><pre class="raw">' + esc(hl7.replace(/\r/g, '\n')) + '</pre></section>' +
    '<section><h3 class="dh">Dragon Copilot · pre-draft report</h3><p class="muted" style="font-size:13px">The body POSTed as a partnerInitiated tool, matched by accession number. Valid against Microsoft’s published draft-report schema; not yet sent to a real Dragon Copilot tenant.</p><pre class="raw">' + esc(JSON.stringify(dc, null, 2)) + '</pre></section>', true);
}
/* The question, conflicts, gaps, cited facts and what was left out. */
/* Short section names for the panel (the briefing's own titles are longer). */
var TITLE = { history: 'History', imaging: 'Prior imaging', labs: 'Labs', pathology: 'Pathology', procedures: 'Procedures', medications: 'Medications', safety: 'Protocol safety (technologist)' };
function ctxFacts(e) {
  // Conflicts are pinned at the bottom (pinsHtml), not repeated here. Safety lines are the
  // technologist's, before the scan: their section stays folded, with one kidney line (glance.js).
  var callouts = (e.missing.length ? '<details class="gaps"><summary>' + plural(e.missing.length, 'gap') + ' in the record</summary><ul>' + e.missing.map(function (m) { return '<li>' + esc(m) + '</li>'; }).join('') + '</ul></details>' : '');
  var empty = e.sections.filter(function (s) { return !s.items.length; }).map(function (s) { return TITLE[s.key] || s.title; });
  var used = usedLines(S.cur);
  var sf = HxGlance.safety(e);
  var pinnedHere = function (s, it) { return s.key === 'safety' && it === sf.stale; }; // folded into the kidney line
  var secs = e.sections.filter(function (s) { return s.items.some(function (it) { return !pinnedHere(s, it); }); }).map(function (s, i) {
    var body;
    if (s.key === 'labs') {
      body = s.items.map(function (it) {
        return '<div class="lab' + (used['labs:' + s.items.indexOf(it)] ? ' used' : '') + '" data-line="labs:' + s.items.indexOf(it) + '"><span>' + esc(it.lab) + ' <small>' + esc(fdate(it.date)) + (it.note ? ' · ' + esc(it.note) : '') + '</small></span>' +
          '<span class="v' + (it.flag ? ' flag' : '') + '">' + esc(it.last) + (it.flagCode ? ' ' + it.flagCode : '') + ' <small>' + esc(it.unit) + '</small></span>' +
          '<span class="lab-r">' + spark(it.trend, it.ref, 70, 22) + srcChips(it.src, it.lab + ' ' + it.unit + ' ' + it.trend.map(function (t) { return t[1] + ' on ' + fdate(t[0]); }).join(', ')) + '</span></div>';
      }).join('');
    } else {
      body = s.items.map(function (it, n) {
        if (pinnedHere(s, it)) return '';
        // A fact from a note shows the words it stands on.
        var q = it.quote ? '<span class="quote" title="The note’s words, checked by code">“' + esc(it.quote) + '”</span>' : '';
        return '<div class="it' + (it.flag ? ' flag' : '') + (used[s.key + ':' + n] ? ' used' : '') + '" data-line="' + s.key + ':' + n + '"><span class="t">' + esc(s.key === 'safety' ? HxGlance.lineText(it, sf) : it.text) + q + '</span>' + srcChips(it.src, it.text, it.quote) + '</div>';
      }).join('');
    }
    var shown = s.items.filter(function (it) { return !pinnedHere(s, it); }).length;
    return '<details class="sec"' + (i < 3 && s.key !== 'safety' ? ' open' : '') + '><summary>' + esc(TITLE[s.key] || s.title) + ' <span class="cnt">' + shown + '</span></summary><div class="items">' + body + '</div></details>';
  }).join('') + (empty.length ? '<p class="none-in">Nothing relevant in ' + esc(empty.join(', ').toLowerCase()) + '.</p>' : '');
  var docs = HxGlance.documents(e);
  var docList = docs.length ? '<details class="sec docs"><summary>Documents read <span class="cnt">' + docs.length + '</span></summary><div class="items">' + docs.map(function (x) {
    return '<div class="it"><span class="t">' + esc(x.doc.title) + (x.doc.cited ? '' : ' <span class="muted">· not cited</span>') + '</span><span class="srcs">' + docChip(x.ref, '', '', true) + '</span></div>';
  }).join('') + '</div></details>' : '';
  return callouts + secs + docList +
    '<details class="leftout"><summary>' + plural(e.leftOutCount, 'condition') + ' left out as not relevant' + '</summary><ul>' + e.leftOut.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></details>';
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
    var rec = { type: type, id: ref.split('/')[1], text: doc.text, resource: doc.resource, scan: doc.scan };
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
/* The briefing lines that cite this record, each with the note's words it stands on. */
function citesOf(ref) {
  var out = [], e;
  try { e = S.cur && exam(S.cur); } catch (err) { e = null; }
  if (!e || !e.sections) return out;
  function add(it, text) { if (it.src && it.src.indexOf(ref) > -1 && !out.some(function (c) { return c.text === text; })) out.push({ text: text, quote: it.quote || '' }); }
  e.sections.forEach(function (s) { s.items.forEach(function (it) { add(it, s.key === 'labs' ? it.lab : it.text); }); });
  (e.discrepancies || []).forEach(function (d) { add(d, d.text); });
  return out;
}
/* Note text with every cited passage marked (public/cites.js finds them); the line opened from
   is marked "cur". A mark lists every line that cites its words. Returns which lines were found. */
function markNote(text, cites, current) {
  var r = HxCites.marks(text, cites), html = '', at = 0;
  r.marks.forEach(function (mk) {
    var cur = mk.lines.some(function (i) { return cites[i].text === current; });
    html += esc(text.slice(at, mk.a)) + '<mark class="cite' + (cur ? ' cur' : '') + '" data-n="' + mk.lines.join(' ') + '" title="' + esc('Cited for: ' + mk.lines.map(function (i) { return cites[i].text; }).join('; ')) + '">' + esc(text.slice(mk.a, mk.b)) + '</mark>';
    at = mk.b;
  });
  return { html: html + esc(text.slice(at)), found: r.found };
}
/* What this note was cited for, each line a button that jumps to its highlighted words. */
function citeList(cites, found, current) {
  if (!cites.length) return '<p class="hint">Nothing in this briefing cites this note.</p>';
  return '<div class="citelist"><p class="eyebrow" style="margin-bottom:6px">Cited in this briefing · ' + plural(cites.length, 'line') + '</p>' + cites.map(function (c, i) {
    return '<button type="button" class="citeline' + (c.text === current ? ' cur' : '') + '"' + (found[i] ? ' data-act="jump" data-n="' + i + '"' : ' disabled') + '>' +
      '<span class="t">' + esc(c.text) + '</span>' + (c.quote ? '<span class="quote">“' + esc(c.quote) + '”</span>' : '') +
      (found[i] ? '' : '<span class="hint">These words are not in this note’s text.</span>') + '</button>';
  }).join('') + '</div>';
}
function jumpTo(n) {
  var all = document.querySelectorAll('.drawer mark.cite'), first = null;
  Array.prototype.forEach.call(all, function (m) { var on = m.getAttribute('data-n').split(' ').indexOf(String(n)) > -1; m.classList.toggle('cur', on); if (on && !first) first = m; });
  Array.prototype.forEach.call(document.querySelectorAll('.drawer .citeline'), function (b) { b.classList.toggle('cur', b.getAttribute('data-n') === String(n)); });
  if (first) { first.scrollIntoView({ block: 'center', behavior: 'smooth' }); first.classList.remove('flash'); void first.offsetWidth; first.classList.add('flash'); }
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
  // A note shows every line the briefing cites it for, its words highlighted in the text.
  var noteCites = r.text ? citesOf(ref) : [];
  if (r.text && fact && !noteCites.some(function (c) { return c.text === fact; })) noteCites.unshift({ text: fact, quote: '' });
  var marked = r.text ? markNote(r.text, noteCites, fact) : null;
  var noteBody = r.text ? '<div><p class="eyebrow" style="margin-bottom:6px">Note text' + (noteCites.length ? ' · cited words highlighted' : '') + '</p><div class="notetext">' + marked.html + '</div></div>' : '';
  if (r.scan) {
    // A scanned document: its page images beside the OCR text, so the reader can check the OCR.
    var pages = r.scan.pages, low = pages.filter(function (p) { return p.conf < 80; });
    noteBody = '<div class="notice' + (low.length ? ' warn' : '') + '" role="status"><b>Scanned document, read by OCR.</b> ' + pages.map(function (p) {
        return 'Page ' + p.n + ': ' + Math.round(p.conf) + '%' + (p.engine === 'tesseract' ? '' : ' (re-read by ' + esc(p.engine) + ')');
      }).join(' · ') + (low.length ? '. Some text may be misread: check it against the page image.' : '. Check anything that matters against the page image.') + '</div>' +
      '<div class="scanview"><div class="scanpages">' + pages.map(function (p) {
        var src = esc(HxAuth.img(API_BASE + '/api/scans/' + r.id + '/' + p.n + '.png'));
        return '<figure><a href="' + src + '" target="_blank" rel="noopener"><img src="' + src + '" alt="Page ' + p.n + ' of ' + pages.length + ' as scanned" loading="lazy"></a><figcaption>Page ' + p.n + ' of ' + pages.length + ' · OCR ' + Math.round(p.conf) + '%</figcaption></figure>';
      }).join('') + '</div>' +
      '<div><p class="eyebrow" style="margin-bottom:6px">OCR text' + (noteCites.length ? ' · cited words highlighted' : '') + '</p><div class="notetext">' + marked.html + '</div></div></div>';
  }
  drawer(r.scan ? 'Scanned document' : title, r.scan ? 'Source record · scanned document' : 'Source record · Synthea FHIR',
    (warning ? '<div class="notice" role="status">' + esc(warning) + '</div>' : '') +
    (r.text ? citeList(noteCites, marked.found, fact) : fact ? '<div class="citefor"><p class="eyebrow" style="margin-bottom:4px">Cited for</p><p>“' + esc(fact) + '”</p></div>' : '') +
    '<dl>' + rows.map(function (x) { return '<dt>' + esc(x[0]) + '</dt><dd' + (cites(fact, x[0], r) ? ' class="cite"' : '') + '>' + esc(x[1]) + '</dd>'; }).join('') + '</dl>' +
    noteBody + others +
    '<details class="rawbox"><summary class="eyebrow">' + (r.resource ? 'FHIR resource' : 'Resource (abridged)') + '</summary><pre class="raw" style="max-height:340px">' + hl(raw) + '</pre></details>', !!r.scan);
  var m = $('.drawer mark.cite.cur') || $('.drawer mark.cite'); if (m) m.scrollIntoView({ block: 'center' });
}
function openChart() {
  var e = exam(S.cur), p = patient(e.patient);
  if (!p.problems) { loadChart(p); return; }
  var active = p.problems.filter(function (x) { return x.kind === 'major' && x.status === 'active'; });
  drawer(p.name + ', ' + p.age + ' ' + sexShort(p), 'Full chart · ' + p.mrn,
    '<section><h3 class="dh">Active problems</h3><div class="items">' + active.map(probRow).join('') + '</div></section>' +
    notesSection(p) +
    '<section><h3 class="dh">Lab trends</h3><div class="labgrid">' + labCards(p) + '</div></section>' + pTimeline(p), true);
  if (S.chartAt) { var at = document.getElementById(S.chartAt); S.chartAt = null; if (at) at.scrollIntoView({ block: 'start' }); }
}
var NOTES_SHOWN = 25;
/* Every note and text report, newest first; the ones this briefing cites come first, marked. */
function notesSection(p) {
  if (!p.notes) return '';
  var cited = [], rest = [];
  p.notes.forEach(function (n) { var c = citesOf(n.ref).length; (c ? cited : rest).push({ n: n, c: c }); });
  function row(x) {
    return '<div class="it"><span class="t">' + esc(fdate(x.n.date)) + ' · ' + esc(x.n.type) +
      (x.c ? ' <span class="badge cited">Cited for ' + plural(x.c, 'line') + '</span>' : '') + '</span>' +
      '<button type="button" class="src" data-src="' + esc(x.n.ref) + '">' + (x.c ? 'Open, highlighted' : 'Open') + '</button></div>';
  }
  var more = S.notesAll ? rest : rest.slice(0, NOTES_SHOWN);
  return '<section id="chartNotes"><h3 class="dh">Notes and reports <span class="cnt">' + p.notes.length + '</span></h3>' +
    (cited.length ? '<p class="eyebrow" style="margin:4px 0 6px">Cited in this briefing</p><div class="items">' + cited.map(row).join('') + '</div>' : '<p class="hint">No note is cited in this briefing.</p>') +
    (rest.length ? '<p class="eyebrow" style="margin:12px 0 6px">' + (cited.length ? 'Other notes and reports' : 'All notes and reports') + ', newest first</p><div class="items">' + more.map(row).join('') + '</div>' +
      (more.length < rest.length ? '<div class="row"><button type="button" class="btn small" data-act="notes-all">Show all ' + rest.length + '</button></div>' : '') : '') +
    '</section>';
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
  var b = $('#hxBody'); if (b && S.cur === acc) b.innerHTML = hxBody(acc);
  var a = $('#askOut'); if (a && S.cur === acc) a.innerHTML = askHtml(acc);
  save('drafts', S.drafts); refreshList();
}

/* ---------- voice dictation into the steering box: the browser's own speech recognition ----------
   The radiologist can say what they are looking for instead of typing it. Heard words go in at the
   cursor and never replace existing text; dictation.js turns spoken commands into punctuation and
   actions. The browser sends speech to its own speech service; HxSnap never receives or stores
   audio. The activity log records how long dictation ran and how many words it added. */
var DFIELDS = [['steerField', 'Focus or question']];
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
  if (words > 0) audit(acc, 'clinician', 'Dictated a ' + name.toLowerCase(), { field: name, seconds: secs, words: words });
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
  if (!el) { note(d, 'Say “stop dictating” when you are done.'); return; }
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
  if (h === 'login') { location.replace('login.html'); return; }
  if (h === 'reading') { app.innerHTML = viewReading(); if (live()) checkLive(); }
  else if ((m = h.match(/^reading-(ACC-\d+)$/)) && exam(m[1])) { S.cur = m[1]; save('cur', S.cur); app.innerHTML = viewReading(); startRun(m[1]); refreshHx(m[1]); if (live()) { checkLive(); onboarded('opened'); } }
  else if (h === 'home') { app.innerHTML = viewHome(); if (live()) checkLive(); }
  else { location.replace('#home'); return; }
  if (!/^reading-/.test(h)) window.scrollTo(0, 0);
}
window.addEventListener('hashchange', render);

/* ---------- FHIRcast: follow the study open in the PACS or dictation system ----------
   HxSnap subscribes to the reading room's FHIRcast hub (/api/hub: the simulated EHR's
   ehr/fhircast, or the API's own, src/hub.ts; room.js picks the topic). When the driving application opens a report or study, HxSnap opens the
   same accession, so it can sit on a second monitor with no clicks. FHIRcast 3.0: subscribe
   with a form POST, then events arrive on a WebSocket and are acknowledged. */
var FC = { topic: HxRoom.topicOf(API_BASE),
  want: load('fc', true), state: 'off', last: null, ws: null, retry: 0, timer: null,
  // The study this page was opened on by a link (a citation, the PACS plugin), if any.
  linked: (/^#reading-(.+)$/.exec(location.hash) || [])[1] || null, ackAt: 0 };
var FC_EVENTS = 'DiagnosticReport-open,DiagnosticReport-close,ImagingStudy-open,ImagingStudy-close';
/* The reading-session state as a chip in the header; click to turn following on or off. */
function fcChip() {
  var head = { off: 'Not following', connecting: 'Connecting\u2026', on: 'Following', down: 'Session unavailable' }[FC.state];
  var sub = FC.state === 'on' ? (FC.last || 'Opens whatever study is open in the dictation system') : FC.state === 'down' ? 'FHIRcast hub unreachable; retrying' : FC.state === 'off' ? 'Turn on to follow the study open in the dictation system (FHIRcast)' : 'FHIRcast';
  return '<button type="button" class="fcchip ' + FC.state + '" data-act="fc" aria-pressed="' + (FC.want ? 'true' : 'false') + '" title="' + esc(sub + '. FHIRcast topic: ' + FC.topic + '. Click to turn ' + (FC.want ? 'off' : 'on') + '.') + '"><i aria-hidden="true"></i>' + head + '</button>';
}
/* The dictation system is choosing the study: connected, with a study open there. */
function following() { return FC.state === 'on' && !!FC.open; }
function fcPaint() {
  var el = document.getElementById('fcChip'); if (el) el.innerHTML = fcChip();
  var ws = $('.ws'); if (ws) ws.classList.toggle('follow', following());
  if (S.cur) refreshGlance(S.cur);
}
function fcToggle() {
  FC.want = !FC.want; save('fc', FC.want);
  if (FC.want) fcStart(); else fcStop();
}
function fcStop() {
  clearTimeout(FC.timer);
  if (FC.ws) { var w = FC.ws; FC.ws = null; try { w.close(); } catch (e) { /* already closed */ } }
  FC.state = 'off'; fcPaint();
}
function fcRetry() {
  FC.ws = null;
  if (!FC.want) return;
  FC.state = 'down'; fcPaint();
  clearTimeout(FC.timer);
  FC.timer = setTimeout(fcStart, Math.min(30000, 2000 * Math.pow(2, FC.retry++)));
}
function fcStart() {
  if (!FC.want || FC.ws || !window.WebSocket) return;
  FC.state = 'connecting'; fcPaint();
  var form = new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.channel.type': 'websocket', 'hub.topic': FC.topic, 'hub.events': FC_EVENTS,
    'hub.lease_seconds': '28800', 'subscriber.name': 'HxSnap' });
  fetch(API_BASE + '/api/hub', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString() })
    .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)); })
    .then(function (j) {
      var ws = FC.ws = new WebSocket(HxRoom.socket(j['hub.channel.endpoint'], API_BASE));
      ws.onmessage = function (m) { fcMessage(ws, m.data); };
      ws.onclose = function () { if (FC.ws === ws) fcRetry(); };
    })
    .catch(fcRetry);
}
function fcMessage(ws, raw) {
  var d; try { d = JSON.parse(raw); } catch (e) { return; }
  if (d['hub.mode'] === 'subscribe') { FC.state = 'on'; FC.retry = 0; FC.ackAt = Date.now(); fcPaint(); return; }
  if (d['hub.mode'] === 'denied' || d['hub.mode'] === 'unsubscribe') { try { ws.close(); } catch (e) { /* closing */ } return; }
  if (!d.event) return;
  ws.send(JSON.stringify({ id: d.id, status: '200' }));
  var name = d.event['hub.event'] || '', ctx = d.event.context || [], acc = null;
  ctx.forEach(function (c) {
    var r = c.resource || {};
    var ids = (r.identifier || []).concat((r.imagingStudy || []).map(function (x) { return x.identifier; }));
    ids.forEach(function (i) { if (!acc && i && i.type && (i.type.coding || []).some(function (x) { return x.code === 'ACSN'; })) acc = i.value; });
  });
  if (/-close$/i.test(name)) {
    FC.ackAt = 0;
    if (!acc || FC.open === acc) FC.open = null;
    FC.last = (acc ? acc + ' closed' : 'Report closed') + ' in the dictation system'; fcPaint();
    if (acc) refreshHx(acc);
    // The study left the reading session: do not keep its patient on screen, where the next
    // focus or question would steer the wrong patient. Back to the worklist.
    if (acc && location.hash === '#reading-' + acc) { S.cur = null; save('cur', null); location.hash = '#reading'; }
    return;
  }
  if (!acc) return;
  FC.open = acc; FC.openedAt = Date.now();
  // On subscribing, the hub resends the study already open in the dictation system: the first
  // event, within seconds of the subscription. A page opened on a link to another study keeps
  // that study and names the one open in dictation; every later open is followed.
  var resent = FC.ackAt && Date.now() - FC.ackAt < 3000, linked = FC.linked;
  FC.ackAt = 0; FC.linked = null;
  if (resent && linked && linked !== acc && location.hash === '#reading-' + linked) {
    FC.last = acc + ' is open in the dictation system; showing ' + linked + ', the study you opened'; fcPaint();
    return;
  }
  fcOpen(acc, 0);
}
function fcOpen(acc, tries) {
  // Only the study open now: a later open (or a close) supersedes a pending one.
  if (FC.open !== acc) return;
  if (!exam(acc)) {
    // A brand-new order may not be on this page's worklist yet: fetch the worklist now and keep
    // trying for about a minute.
    FC.last = acc + ' opened; waiting for it to reach the worklist'; fcPaint();
    if (tries === 0 || tries % 3 === 0) pollOrders(true);
    if (tries < 20) setTimeout(function () { fcOpen(acc, tries + 1); }, 3000);
    else { FC.last = acc + ' opened in the dictation system; not on this worklist'; fcPaint(); }
    return;
  }
  FC.last = acc + ' opened in the dictation system'; fcPaint();
  var h = location.hash.slice(1);
  // Follow only in the workspace: the landing and sign-in pages stay where they are.
  if (!/^reading/.test(h) || h === 'reading-' + acc) return;
  audit(acc, 'clinician', 'Opened by the reading session (FHIRcast)', null);
  location.hash = '#reading-' + acc;
}
setTimeout(fcStart, 300);

/* ---------- events ---------- */
document.addEventListener('submit', function (ev) {
  ev.preventDefault();
  if (ev.target.id === 'steerForm') { steerFromField(); return; }
});
// The account menu closes when you click elsewhere.
document.addEventListener('click', function (ev) {
  $$('details.umenu[open]').forEach(function (d) { if (!d.contains(ev.target)) d.open = false; });
});
document.addEventListener('click', function (ev) {
  var t = ev.target.closest('[data-act],[data-src],[data-acc]');
  if (!t) return;
  if (t.hasAttribute('data-src')) { openSource(t.getAttribute('data-src'), t.getAttribute('data-all'), t.getAttribute('data-fact')); return; }
  if (t.hasAttribute('data-acc')) { S.listOpen = false; location.hash = '#reading-' + t.getAttribute('data-acc'); return; }
  var a = t.getAttribute('data-act'), acc = S.cur;
  if (a === 'signout') { HxAuth.signOut(); return; }
  if (a === 'theme') { HxTheme.set(t.getAttribute('data-theme')); $$('[data-act="theme"]').forEach(function (b) { b.setAttribute('aria-pressed', String(b === t)); }); return; }
  if (a === 'closeDrawer') { closeDrawer(); return; }
  if (a === 'keys') { onKey({ key: '?', target: document.body }); return; }
  if (a === 'tour') { if (window.HxOnboard) HxOnboard.open(); return; }
  if (a === 'gs-hide') { if (window.HxOnboard) HxOnboard.note('hidden'); if (ONB) ONB.hidden = Date.now(); refreshGettingStarted(); return; }
  if (a === 'show-used') { showUsed(!S.hlUsed); return; }
  if (a === 'search-chart') { var sq = S.answers[acc]; if (sq && sq.question) steerWith('Search the whole chart for: ' + sq.question); return; }
  if (a === 'quotes') { S.quotes = !S.quotes; document.body.classList.toggle('showq', !!S.quotes); t.setAttribute('aria-pressed', String(S.quotes)); t.textContent = S.quotes ? 'Hide quotes' : 'Show quotes'; return; }
  if (a === 'fc') { fcToggle(); return; }
  if (a === 'list-toggle') { S.listOpen = !S.listOpen; var ws = $('.ws'); if (ws) ws.classList.toggle('listopen', S.listOpen); t.setAttribute('aria-expanded', String(S.listOpen)); if (S.listOpen) { var q = $('#accSearch'); if (q) q.focus(); } return; }
  if (a === 'demo-order') { placeDemo(); return; }
  if (a === 'chart') { S.notesAll = false; openChart(); return; }
  if (a === 'notes') { S.notesAll = false; S.chartAt = 'chartNotes'; openChart(); return; }
  if (a === 'notes-all') { S.notesAll = true; S.chartAt = 'chartNotes'; openChart(); return; }
  if (a === 'jump') { jumpTo(t.getAttribute('data-n')); return; }
  if (a === 'log') { openLog(); return; }
  if (a === 'export') { openExport(); return; }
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
  if (a === 'rewrite') { quickRewrite(t.getAttribute('data-focus')); return; }
  if (a === 'restore') { restoreVersion(acc, +t.getAttribute('data-n'), t); return; }
  if (a === 'steer') { if (t.hasAttribute('data-focus')) steerWith(t.getAttribute('data-focus')); else steerFromField('rewrite'); return; }
  if (a === 'ask') { if (t.hasAttribute('data-q')) askChart(t.getAttribute('data-q')); else steerFromField('ask'); return; }
  if (a === 'add-answer') { var q = S.answers[acc]; if (q && q.question) steerWith('Include the answer to: “' + q.question + '”'); return; }
  if (a === 'copy') { copyHistory(acc, t); return; }
});
/* The briefing lines the history cites, highlighted (and the first one brought into view). */
function showUsed(on) {
  S.hlUsed = on; document.body.classList.toggle('hlused', on);
  var t = $('#hxText'); if (t) t.setAttribute('aria-pressed', String(on));
  var first = on && $('.used'); if (first) first.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
}
/* Steering: a new run with the radiologist's focus. Its history becomes a new version and is sent. */
function steerWith(focus) {
  var acc = S.cur; focus = String(focus || '').trim();
  if (!acc || !focus || !canSteer() || running(acc)) return;
  delete HX_ERR[acc]; delete S.answers[acc];
  stopDictation();
  startLive(acc, false, focus.slice(0, 300));
}
/* A rewrite from the verified facts: shorter, or the radiologist's own style (no focus). */
function quickRewrite(focus) {
  var acc = S.cur; focus = String(focus || '').trim();
  if (!acc || !canSteer() || running(acc)) return;
  delete HX_ERR[acc]; delete S.answers[acc];
  stopDictation();
  startLive(acc, false, focus.slice(0, 300) || null, 'rewrite');
}
/* An earlier version made current again: no model call, but it goes to the report again, so
   the button asks once before it does. */
function restoreVersion(acc, n, btn) {
  if (!btn.classList.contains('confirm')) {
    btn.classList.add('confirm', 'primary'); btn.textContent = 'Send v' + n + ' to the report?';
    setTimeout(function () { if (btn.isConnected) { btn.classList.remove('confirm', 'primary'); btn.textContent = 'Use this version'; } }, 5000);
    return;
  }
  btn.disabled = true;
  api('POST', '/api/studies/' + acc + '/restore', { n: n }).then(function (j) {
    S.drafts[acc] = { text: j.draft.text, origin: 'restored' };
    if (!D.ehr) sendToDictation(acc, j.draft.text); // no interface engine: this page sends it
    loadMeta(acc).then(function () { paint(acc); });
  }).catch(function (err) { hxError('Not restored: ' + err.message); });
}
/* Enter: a question (ends in "?") asks the chart; anything else rewrites (glance.js). */
function steerFromField(how) {
  var f = $('#steerField'); if (!f || !f.value.trim()) { if (f) f.focus(); return; }
  if ((how || HxGlance.route(f.value)) === 'ask') { askChart(); return; }
  var v = f.value; f.value = ''; steerLabel(); steerWith(v);
}
/* Enter's button is the primary one: Ask for a question, Rewrite otherwise. */
function steerLabel() {
  var f = $('#steerField'), ask = f && HxGlance.route(f.value) === 'ask';
  var a = $('#askGo'), b = $('#steerGo');
  if (a) a.classList.toggle('primary', !!ask);
  if (b) b.classList.toggle('primary', !ask && !!(f && f.value.trim()));
}
/* q: a quick question; otherwise the steering box's text. */
function askChart(q) {
  var acc = S.cur, f = $('#steerField'), fromBox = q == null;
  if (fromBox) q = f ? f.value.trim() : '';
  if (!acc || !canSteer()) return;
  if (!q) { if (f) f.focus(); return; }
  stopDictation();
  S.answers[acc] = { pending: true }; refreshHx(acc);
  api('POST', '/api/studies/' + acc + '/ask', { question: q.slice(0, 300) }).then(function (a) {
    S.answers[acc] = a; if (f && fromBox) f.value = ''; steerLabel(); refreshHx(acc);
  }).catch(function (err) { S.answers[acc] = { error: 'No answer: ' + err.message }; refreshHx(acc); });
}
function copyHistory(acc, btn) {
  var d = S.drafts[acc]; if (!d || !d.text) return;
  var done = function () { btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = 'Copy'; }, 1500); audit(acc, 'clinician', 'Copied the Clinical History', null); };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(d.text).then(done, function () { hxError('Could not copy: select the text and copy it.'); });
  else hxError('Could not copy: select the text and copy it.');
}
document.addEventListener('input', function (ev) {
  if (ev.target.id === 'steerField') steerLabel();
  if (ev.target.id === 'accSearch') { S.q = ev.target.value; refreshList(); }
});
document.addEventListener('change', function (ev) {
  if (ev.target.name === 'prov') { var box = $('#localBox'); if (box) box.hidden = ev.target.value !== 'local'; }
});
/* Workspace keys (glance.js): never while typing in a field. */
function inField(t) { return !!(t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))); }
function studyOrder() { return $$('#accList [data-acc]').map(function (b) { return b.getAttribute('data-acc'); }); }
function onKey(ev) {
  var act = HxGlance.shortcut({ key: ev.key, ctrlKey: ev.ctrlKey, metaKey: ev.metaKey, altKey: ev.altKey, inField: inField(ev.target) });
  if (!act || !/^#reading/.test(location.hash || '#reading')) return false;
  if (act === 'help') { drawer('Keyboard shortcuts', 'Chart detail', '<dl class="keys">' + HxGlance.SHORTCUTS.map(function (k) { return '<dt><kbd>' + esc(k[0]) + '</kbd></dt><dd>' + esc(k[1]) + '</dd>'; }).join('') + '</dl><p class="hint">They do nothing while you type in a field.</p>'); return true; }
  if (act === 'next' || act === 'prev') {
    var list = studyOrder(), i = list.indexOf(S.cur), n = act === 'next' ? i + 1 : i - 1;
    if (i < 0) n = 0;
    if (list[n]) { location.hash = '#reading-' + list[n]; var b = $('[data-acc="' + list[n] + '"]'); if (b) b.scrollIntoView({ block: 'nearest' }); }
    return true;
  }
  if (!S.cur || drawerRoot.innerHTML) return false;
  var el = act === 'focus-steer' ? $('#steerField') : act === 'copy' ? $('[data-act="copy"]') : act === 'quotes' ? $('[data-act="quotes"]') : act === 'chip' ? $$('.qchip.ask')[+ev.key - 1] : null;
  if (!el || el.disabled) return false;
  if (act === 'focus-steer') el.focus(); else el.click();
  return true;
}
document.addEventListener('keydown', function (ev) {
  if (ev.key === 'Escape' && drawerRoot.innerHTML) closeDrawer();
  if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.id === 'hxText' && ev.target.getAttribute('data-act')) { ev.preventDefault(); showUsed(!S.hlUsed); return; }
  if (onKey(ev)) { ev.preventDefault(); return; }
  // Alt+D (Option+D on a Mac) starts or stops dictation into the steering box.
  if (ev.altKey && !ev.ctrlKey && !ev.metaKey && ev.code === 'KeyD' && S.cur && $('#steerField') && !$('#steerField').disabled) {
    ev.preventDefault();
    if (DICT) stopDictation(); else startDictation('steerField');
  }
  // Enter asks a question (ends in "?") or rewrites; Shift+Enter is a new line.
  if (ev.key === 'Enter' && !ev.shiftKey && ev.target.id === 'steerField') { ev.preventDefault(); steerFromField(); }
});
// The versions list stays open when the card is redrawn (it is, every few seconds, until sent).
document.addEventListener('toggle', function (ev) { if (ev.target.classList && ev.target.classList.contains('vers')) S.versOpen = ev.target.open; }, true);
document.addEventListener('focusout', function (ev) { if (fieldName(ev.target.id)) CARET[ev.target.id] = ev.target.selectionStart; });
render();
// Getting started: the welcome tour on a first sign-in, and the home page's checklist.
if (window.HxOnboard && live()) {
  HxOnboard.onChange = function (s) { ONB = s; refreshGettingStarted(); };
  HxOnboard.auto().then(function (s) { if (s) { ONB = s; refreshGettingStarted(); } });
}
})();
