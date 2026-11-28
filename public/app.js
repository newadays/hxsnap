/* HxSnap demo. Patients and records come from Synthea (FHIR R4); imaging orders are added for the demo.
   The agent works in the background: its steps are recorded in the activity log, not shown while it runs.
   No live model runs here; results are computed over the Synthea records ahead of time. */
(function () {
'use strict';

var D = window.HX_DATA;
var app = document.getElementById('app');
var drawerRoot = document.getElementById('drawerRoot');
var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- state ---------- */
function load(k, dflt) { try { var v = sessionStorage.getItem('hx4.' + k); return v ? JSON.parse(v) : dflt; } catch (e) { return dflt; } }
function save(k, v) { try { sessionStorage.setItem('hx4.' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable: keep in memory */ } }
var S = {
  user: load('user', null),
  done: load('done', {}),       // acc -> true once HxSnap has finished reading the chart
  drafts: load('drafts', {}),   // acc -> {text, origin, kept}
  appr: load('appr', {}),       // acc -> {by, at}
  audit: load('audit', {}),     // acc -> [{t, actor, to, action, stage, detail}]
  cur: load('cur', null), pending: null
};
var RUNNING = {}; // acc -> timer while HxSnap reads the chart
/* ---------- helpers ---------- */
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function $(sel, root) { return (root || document).querySelector(sel); }
function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fdate(iso) { if (!iso) return 'date not documented'; var p = iso.split('-'); return MONTHS[+p[1] - 1] + ' ' + (+p[2]) + ', ' + p[0]; }
function fmy(iso) { if (!iso) return ''; var p = iso.split('-'); return MONTHS[+p[1] - 1] + ' ' + p[0]; }
function initials(n) { return String(n || '?').trim().split(/\s+/).map(function (w) { return w[0]; }).slice(0, 2).join('').toUpperCase(); }
function patient(id) { return D.patients.filter(function (p) { return p.id === id; })[0]; }
function exam(acc) { return D.exams.filter(function (e) { return e.acc === acc; })[0]; }
function sexShort(p) { return p.sex === 'female' ? 'F' : 'M'; }
function avatarColor(id) { return ['#2462D8', '#0E7C86', '#7A4CC2', '#B4322A', '#D9650B'][(+String(id).replace(/\D/g, '') || 1) % 5]; }
function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
function clinicianName() { return S.user ? S.user.name : 'Guest'; }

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

function foot() {
  return '<footer class="foot"><div class="wrap">HxSnap demo. Patients and records generated by Synthea (FHIR R4); imaging orders added for the demo. ' +
    'HxSnap works in the background; its results are computed over those records ahead of time, not by a live model. Not for clinical use.</div></footer>';
}

/* ---------- views ---------- */
function viewHome() {
  return bar() + '<main class="wrap">' +
    '<section class="hero"><div>' +
      '<p class="eyebrow">Radiology workflow agent</p>' +
      '<h1 style="margin-top:10px">The right history for the right exam.</h1>' +
      '<p class="lead">When a study opens, HxSnap reads the chart, keeps only what matters for that exam, and writes a report-ready clinical history you can check line by line.</p>' +
      '<div class="cta"><a class="btn primary" href="' + (S.user ? '#reading' : '#login') + '">Start the demo</a><a class="btn" href="#how">How the agent works</a></div>' +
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
    '<section class="section" id="how"><h2>How the agent works</h2><p>Four actors: you, the HxSnap agent, a language model, and the EHR’s FHIR store. The demo replays each tool call and hand-off.</p><div class="steps6">' +
      step6(1, 'Identify the study', 'Accession, modality, anatomy and the indication on the order.') +
      step6(2, 'Retrieve from the EHR', 'Patient manifest, then targeted FHIR queries.') +
      step6(3, 'Filter for the exam', 'Keep what this exam needs; list what was left out.') +
      step6(4, 'Summarize twice', 'A detailed briefing and a short clinical history.') +
      step6(5, 'Integrate', 'Show the briefing beside PACS and fill the report field.') +
      step6(6, 'Verify', 'Check each fact against its source and flag gaps.') +
    '</div></section>' +
    '<section class="section"><h2>The demo</h2><p>Five synthetic patients generated with Synthea, with seven imaging orders written the way they usually arrive. Sign in with your name and open a study from the worklist.</p>' +
    '<div class="cta" style="margin-top:18px"><a class="btn primary" href="' + (S.user ? '#reading' : '#login') + '">Start the demo</a></div></section>' +
    '</main>' + foot();
}
function flowRow(bg, ic, h, p) { return '<div class="flow-row"><span class="flow-ic" style="background:' + bg + ';color:#2462D8">' + ic + '</span><div><h3>' + esc(h) + '</h3><p>' + esc(p) + '</p></div></div>'; }
function feat(ic, h, p) { return '<div class="card feat"><span class="flow-ic" style="background:var(--blue-soft);color:var(--blue)">' + ic + '</span><h3>' + esc(h) + '</h3><p>' + esc(p) + '</p></div>'; }
function step6(n, h, p) { return '<div class="step6"><span class="n">0' + n + '</span><h3>' + esc(h) + '</h3><p>' + esc(p) + '</p></div>'; }

function viewLogin() {
  return bar() + '<main class="login"><form class="card" id="loginForm" novalidate>' + sized(LOGO, 40) +
    '<h1>Who’s reading today?</h1><p>Type your name to start. There is no password; your name only labels this demo session.</p>' +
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
function srcChips(refs) {
  if (!refs || !refs.length) return '';
  var groups = {};
  refs.forEach(function (r) { var t = r.split('/')[0]; (groups[t] = groups[t] || []).push(r); });
  var label = { Condition: 'Condition', Observation: 'Lab', Procedure: 'Procedure', MedicationRequest: 'Medication', Encounter: 'Encounter', DocumentReference: 'Note', Device: 'Device' };
  return '<span class="srcs">' + Object.keys(groups).map(function (t) {
    var g = groups[t];
    return '<button type="button" class="src" data-src="' + esc(g[g.length - 1]) + '" data-all="' + esc(g.join(' ')) + '" title="Open the source record">' + esc(label[t] || t) + (g.length > 1 ? ' ×' + g.length : '') + '</button>';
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
  var list = S.audit[acc] || (S.audit[acc] = []);
  list.push({ t: Date.now(), actor: actor, to: to || null, action: action, stage: stage || null, detail: detail == null ? null : detail });
  save('audit', S.audit);
}
function bounds(e) {
  function at(prefix) { for (var i = 0; i < e.steps.length; i++) if (e.steps[i].chip.indexOf(prefix) === 0) return i; return e.steps.length; }
  return [0, at('Extract concise facts'), at('Verify every fact'), at('Write the briefing'), e.steps.length];
}
function startRun(acc) {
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
  if (S.cur === acc && $('#ctx')) {
    $('#ctx').innerHTML = ctxHtml(acc);
    var f = $('#hxField'); if (f && document.activeElement !== f) f.value = d.text;
    var c = $('#cmpField'); if (c) c.innerHTML = esc(comparisonText(e));
    var pr = $('#protoFlags'); if (pr) pr.innerHTML = protoFlags(e);
    refreshHx(acc);
  }
  refreshList();
}
function accState(acc) {
  if (S.appr[acc]) return ['Approved', 'ok'];
  if (RUNNING[acc]) return ['Reading chart…', 'run'];
  if (S.done[acc]) return ['History ready', 'ready'];
  return ['', ''];
}

/* ---------- workspace: accessions | PACS + report | clinical context ---------- */
function viewReading() {
  var acc = S.cur && exam(S.cur) ? S.cur : null;
  return bar() + '<main class="ws">' +
    '<nav class="acc-col" aria-label="Accessions"><h2 class="label">Open an accession</h2><div class="acc-list" id="accList">' + accList() + '</div></nav>' +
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
  [/^MRI pelvis \(prostate\)/, 'MRI prostate, multiparametric (T2, DWI, DCE)', 'Gadolinium for dynamic contrast-enhanced series']
];
function protocolOf(e) { for (var i = 0; i < PROTOCOL.length; i++) if (PROTOCOL[i][0].test(e.exam)) return PROTOCOL[i]; return [null, e.exam, '']; }
function protoFlags(e) {
  if (!S.done[e.acc]) return '';
  var safety = e.sections.filter(function (s) { return s.key === 'safety'; })[0];
  var flagged = safety ? safety.items.filter(function (i) { return i.flag; }) : [];
  var conflicts = e.discrepancies.filter(function (d) { return /contrast/.test(d.text); });
  if (!flagged.length && !conflicts.length) return '<p class="pflag ok">' + IC.check + '<span>No contrast or device concerns found in the chart.</span></p>';
  return flagged.map(function (i) { return '<p class="pflag">' + IC.alert + '<span>' + esc(i.text) + '</span>' + srcChips(i.src) + '</p>'; }).join('') +
    conflicts.map(function (d) { return '<p class="pflag">' + IC.alert + '<span>' + esc(d.text) + '</span>' + srcChips(d.src) + '</p>'; }).join('');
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
  if (RUNNING[acc] && !d.text.trim()) return ['HxSnap is reading the chart…', 'run'];
  if (!d.text.trim()) return ['Empty', ''];
  return d.origin === 'hxsnap' ? ['Filled by HxSnap · not yet approved', 'warn'] : ['Your text · not yet approved', 'warn'];
}
function centerHtml(acc) {
  var e = exam(acc), p = patient(e.patient), d = S.drafts[acc] || { text: '', kept: false }, b = hxBadge(acc), pr = protocolOf(e);
  return '<div class="pacs" role="img" aria-label="PACS viewer placeholder"><strong>PACS viewer · ' + esc(e.exam) + '</strong><span>Placeholder. Images stay in PACS. HxSnap runs when the accession opens.</span></div>' +
    '<form class="card report" id="report" autocomplete="off">' +
      '<div class="report-head"><h2 class="label">Report template</h2><span>' + esc(p.name) + ' · ' + p.age + ' ' + sexShort(p) + ' · ' + esc(p.mrn) + '</span></div>' +
      '<div class="field"><span class="flabel">EXAM</span><span>' + esc(e.exam) + ' <span class="muted">· ' + esc(e.acc) + ' · ordered by ' + esc(e.orderedBy) + '</span></span></div>' +
      '<div class="field hx"><div class="hx-head"><label for="hxField">CLINICAL HISTORY</label><span class="badge ' + b[1] + '" id="hxBadge">' + esc(b[0]) + '</span></div>' +
        '<textarea id="hxField" rows="4" placeholder="HxSnap fills this when the accession opens. You can type here at any time.">' + esc(d.text) + '</textarea>' +
        '<div class="kept" id="keptNote"' + (d.kept ? '' : ' hidden') + '><p>You already had text here, so HxSnap left it alone. Its draft is ready if you want it.</p><button type="button" class="btn small" data-act="append">Add HxSnap’s draft below my text</button></div>' +
        '<div class="row"><button type="button" class="btn primary" data-act="approve"' + (!d.text.trim() || S.appr[acc] ? ' disabled' : '') + '>Approve</button><button type="button" class="btn" data-act="clear">Clear</button>' +
        '<span class="hint" id="hxHint">' + (S.appr[acc] ? 'Approved. Editing the text withdraws the approval.' : 'Editable until you sign. HxSnap never overwrites what you dictate.') + '</span></div></div>' +
      '<div class="field"><span class="flabel">PROTOCOL <span class="from">· from the protocol</span></span><div class="pref"><b>' + esc(pr[1]) + '</b><br>' + esc(pr[2]) + '</div><div id="protoFlags">' + protoFlags(e) + '</div></div>' +
      '<div class="field"><span class="flabel">TECHNIQUE <span class="from">· from the protocol</span></span><div class="pref">' + esc(e.technique) + '</div></div>' +
      '<div class="field"><span class="flabel">COMPARISON <span class="from">· from the chart</span></span><div class="pref" id="cmpField">' + esc(comparisonText(e)) + '</div></div>' +
      '<div class="field"><label for="fFind">FINDINGS</label><textarea id="fFind" rows="6" placeholder="Dictate"></textarea></div>' +
      '<div class="field"><label for="fImp">IMPRESSION</label><textarea id="fImp" rows="3" placeholder="Dictate"></textarea></div>' +
    '</form>';
}
function ctxHtml(acc) {
  var e = exam(acc);
  var ident = '<dl class="ident"><dt>Accession</dt><dd class="mono">' + esc(e.acc) + '</dd><dt>Modality</dt><dd>' + esc(e.modality) + '</dd><dt>Anatomy</dt><dd>' + esc(e.anatomy) + '</dd><dt>Indication on order</dt><dd>“' + esc(e.indication) + '”</dd></dl>';
  if (!S.done[acc]) {
    return '<div class="ctx-head"><h2>Clinical context</h2><span class="ctxstat run"><span class="spin" aria-hidden="true"></span>Reading the chart…</span></div>' + ident +
      '<div class="skeleton" aria-hidden="true"><span style="width:90%"></span><span style="width:74%"></span><span style="width:84%"></span><span style="width:60%"></span><span style="width:80%"></span></div>';
  }
  var q = e.macro.split('. ').pop().replace(/\.$/, '');
  var callouts = (e.discrepancies.length ? '<div class="callout warn"><h3>' + IC.alert + ' Conflicting information</h3><ul>' + e.discrepancies.map(function (d) { return '<li>' + esc(d.text) + ' ' + srcChips(d.src) + '</li>'; }).join('') + '</ul></div>' : '') +
    (e.missing.length ? '<div class="callout gap"><h3>Searched for, not found</h3><ul>' + e.missing.map(function (m) { return '<li>' + esc(m) + '</li>'; }).join('') + '</ul></div>' : '');
  var secs = e.sections.map(function (s, i) {
    var body;
    if (s.key === 'labs') {
      body = s.items.length ? s.items.map(function (it) {
        return '<div class="lab"><span>' + esc(it.lab) + ' <small>' + esc(fdate(it.date)) + '</small></span>' +
          '<span class="v' + (it.flag ? ' flag' : '') + '">' + esc(it.last) + (it.flagCode ? ' ' + it.flagCode : '') + ' <small>' + esc(it.unit) + '</small></span>' +
          '<span class="lab-r">' + spark(it.trend, it.ref, 70, 22) + srcChips(it.src) + '</span></div>';
      }).join('') : '<p class="none">No results for this exam’s lab panel.</p>';
    } else {
      body = s.items.length ? s.items.map(function (it) { return '<div class="it' + (it.flag ? ' flag' : '') + '"><span class="t">' + esc(it.text) + '</span>' + srcChips(it.src) + '</div>'; }).join('') : '<p class="none">Nothing relevant found.</p>';
    }
    return '<details class="sec"' + (i < 2 || s.key === 'safety' ? ' open' : '') + '><summary>' + esc(s.title) + ' <span class="cnt">' + s.items.length + '</span></summary><div class="items">' + body + '</div></details>';
  }).join('');
  return '<div class="ctx-head"><h2>Clinical context</h2><span class="ctxstat ok">' + IC.check + e.kept + ' facts, all cited</span></div>' + ident +
    '<p class="question"><span>What the history needs to answer</span>' + esc(q) + '.</p>' + callouts + secs +
    '<details class="leftout"><summary>' + plural(e.leftOutCount, 'condition') + ' left out as not relevant' + (e.sensitiveHidden ? '; social history never shown' : '') + '</summary><ul>' + e.leftOut.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></details>' +
    '<div class="ctx-foot"><button type="button" class="linkbtn" data-act="chart">Full chart</button><button type="button" class="linkbtn" data-act="log">Activity log</button></div>';
}

/* ---------- drawers: source record, full chart, activity log ---------- */
function drawer(title, eyebrow, body, wide) {
  drawerRoot.innerHTML = '<div class="drawer-bg" data-act="closeDrawer"></div><aside class="drawer' + (wide ? ' wide' : '') + '" role="dialog" aria-modal="true" aria-labelledby="dTitle">' +
    '<header><div><p class="eyebrow">' + esc(eyebrow) + '</p><h2 id="dTitle">' + esc(title) + '</h2></div><button type="button" class="x" data-act="closeDrawer" aria-label="Close">' + IC.close + '</button></header>' +
    '<div class="body">' + body + '</div></aside>';
  var x = $('.drawer .x'); if (x) x.focus();
}
function closeDrawer() { drawerRoot.innerHTML = ''; }
function openSource(ref, all) {
  var r = D.sources[ref]; if (!r) return;
  var refs = (all || ref).split(' ');
  var title = { Condition: 'Condition', Observation: 'Lab result', Procedure: 'Procedure', MedicationRequest: 'Medication order', Encounter: 'Encounter', DocumentReference: 'Clinical note', Device: 'Device' }[r.type] || r.type;
  if (S.cur) audit(S.cur, 'clinician', 'Opened source: ' + title.toLowerCase() + ', ' + r.display + ' (' + fdate(r.date) + ')', { resource: r.type + '/' + r.id });
  var rows = [['Resource', r.type + '/' + r.id.slice(0, 13) + '…'], ['Date', fdate(r.date)], ['Description', r.display]];
  if (r.value != null) rows.push(['Value', r.value + ' ' + (r.unit || '')]);
  if (r.valueText) rows.push(['Value', r.valueText]);
  if (r.status) rows.push(['Status', r.status + (r.abated ? ' (' + fdate(r.abated) + ')' : '')]);
  if (r.code) rows.push(['Code', (r.system || '') + ' ' + r.code]);
  var others = refs.length > 1 ? '<div><p class="eyebrow" style="margin-bottom:6px">Also cited for this line</p><div class="items">' + refs.filter(function (x) { return x !== ref; }).map(function (x) { var o = D.sources[x]; return o ? '<div class="it"><span class="t">' + esc(fdate(o.date)) + ' · ' + esc(o.display) + (o.value != null ? ': ' + esc(o.value) + ' ' + esc(o.unit || '') : '') + '</span><button type="button" class="src" data-src="' + esc(x) + '">Open</button></div>' : ''; }).join('') + '</div></div>' : '';
  var raw = { resourceType: r.type, id: r.id, date: r.date, code: { system: r.system, code: r.code, display: r.display } };
  if (r.value != null) raw.valueQuantity = { value: r.value, unit: r.unit };
  if (r.status) raw.status = r.status;
  drawer(title, 'Source record · Synthea FHIR', '<dl>' + rows.map(function (x) { return '<dt>' + esc(x[0]) + '</dt><dd>' + esc(x[1]) + '</dd>'; }).join('') + '</dl>' +
    (r.text ? '<div><p class="eyebrow" style="margin-bottom:6px">Note text</p><div class="notetext">' + esc(r.text) + '</div></div>' : '') + others +
    '<div><p class="eyebrow" style="margin-bottom:6px">Resource (abridged)</p><pre class="raw">' + hl(raw) + '</pre></div>');
}
function openChart() {
  var e = exam(S.cur), p = patient(e.patient);
  var active = p.problems.filter(function (x) { return x.kind === 'major' && x.status === 'active'; });
  drawer(p.name + ', ' + p.age + ' ' + sexShort(p), 'Full chart · ' + p.mrn,
    '<section><h3 class="dh">Active problems</h3><div class="items">' + active.map(probRow).join('') + '</div></section>' +
    '<section><h3 class="dh">Lab trends</h3><div class="labgrid">' + labCards(p) + '</div></section>' + pTimeline(p), true);
}
function openLog() {
  var list = (S.audit[S.cur] || []).slice().reverse();
  var who = { clinician: 'Clinician', agent: 'HxSnap', model: 'Language model', ehr: 'EHR' };
  drawer('Activity log', exam(S.cur).acc + ' · newest first',
    '<p class="muted" style="font-size:13px">What HxSnap did in the background for this study, and what you changed. Times are from this session.</p><ol class="alist">' +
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

/* ---------- router ---------- */
function render() {
  closeDrawer();
  var h = (location.hash || '#home').slice(1), m;
  if (/^reading/.test(h) && !S.user) { S.pending = h; location.hash = '#login'; return; }
  if (h === 'login') app.innerHTML = viewLogin();
  else if (h === 'reading') app.innerHTML = viewReading();
  else if ((m = h.match(/^reading-(ACC-\d+)$/)) && exam(m[1])) { S.cur = m[1]; save('cur', S.cur); app.innerHTML = viewReading(); startRun(m[1]); refreshList(); }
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
  var go = S.pending || 'reading'; S.pending = null;
  location.hash = '#' + go;
});
document.addEventListener('click', function (ev) {
  var t = ev.target.closest('[data-act],[data-src],[data-acc]');
  if (!t) return;
  if (t.hasAttribute('data-src')) { openSource(t.getAttribute('data-src'), t.getAttribute('data-all')); return; }
  if (t.hasAttribute('data-acc')) { location.hash = '#reading-' + t.getAttribute('data-acc'); return; }
  var a = t.getAttribute('data-act'), acc = S.cur;
  if (a === 'signout') { S.user = null; save('user', null); location.hash = '#home'; render(); return; }
  if (a === 'closeDrawer') { closeDrawer(); return; }
  if (a === 'chart') { openChart(); return; }
  if (a === 'log') { openLog(); return; }
  if (!acc) return;
  var d = S.drafts[acc] || (S.drafts[acc] = { text: '', origin: 'none', kept: false });
  if (a === 'approve') { S.appr[acc] = { by: clinicianName(), at: Date.now() }; save('appr', S.appr); audit(acc, 'clinician', 'Approved the Clinical History', { text: d.text }, null, 5); refreshHx(acc); }
  else if (a === 'clear') {
    S.drafts[acc] = { text: '', origin: 'none', kept: false };
    if (S.appr[acc]) { delete S.appr[acc]; save('appr', S.appr); }
    audit(acc, 'clinician', 'Cleared the Clinical History', null);
    var f = $('#hxField'); if (f) { f.value = ''; f.focus(); }
    refreshHx(acc);
  }
  else if (a === 'append') {
    d.text = d.text.replace(/\s+$/, '') + '\n' + exam(acc).macro; d.origin = 'user'; d.kept = false;
    audit(acc, 'clinician', 'Added HxSnap’s draft below their own text', null);
    $('#hxField').value = d.text; refreshHx(acc);
  }
});
document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && drawerRoot.innerHTML) closeDrawer(); });
document.addEventListener('input', function (ev) {
  if (ev.target.id !== 'hxField' || !S.cur) return;
  var acc = S.cur, d = S.drafts[acc] || (S.drafts[acc] = { text: '', origin: 'none', kept: false });
  d.text = ev.target.value;
  if (d.text.trim() === '') { d.origin = 'none'; d.kept = false; } else if (d.text !== exam(acc).macro) d.origin = 'user';
  if (S.appr[acc]) { delete S.appr[acc]; save('appr', S.appr); audit(acc, 'clinician', 'Edited the Clinical History; approval withdrawn', null); }
  refreshHx(acc);
});
document.addEventListener('change', function (ev) { if (ev.target.id === 'hxField' && S.cur) audit(S.cur, 'clinician', 'Edited the Clinical History', { text: ev.target.value }); });

render();
})();
