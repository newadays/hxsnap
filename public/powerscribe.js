/* A simulated dictation system (stands in for PowerScribe One) for the HxSnap demo.
   It plays two parts:
   - the HL7 interface: it receives ORM^O01 messages, from HxSnap in another tab of this site
     (BroadcastChannel, plus a localStorage outbox for messages sent while it was closed) or
     pasted by hand;
   - the report editor: opening an order loads a report template (AutoText) whose merge fields
     {History} and {Reason For Study} are filled from the order, as PowerScribe One does.
   A newer message for the same accession replaces the older one, except in a report that is
   open: merge fields are filled when the template loads, so the open report keeps its text and
   shows a notice with the new one. Whether a real PowerScribe replaces or appends History is
   still to confirm (docs/integration/powerscribe-write-paths.md). */
(function () {
  'use strict';

  var X = window.HxExport;
  var OUTBOX = 'hxsnap.interface.outbox';
  var CHANNEL = 'hxsnap-interface';
  var orders = {};   // acc -> {msg, parsed, at, seen}
  var current = null;

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function time(t) { var d = new Date(t); return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
  function age(birth) {
    if (!birth) return '';
    var b = new Date(birth + 'T00:00:00'), n = new Date(), a = n.getFullYear() - b.getFullYear();
    if (n.getMonth() < b.getMonth() || (n.getMonth() === b.getMonth() && n.getDate() < b.getDate())) a--;
    return a;
  }

  function receive(msg, at) {
    var parsed = X.parseOrm(msg), had = orders[parsed.acc];
    if (had && (had.msg === msg || (had.newer && had.newer.msg === msg))) return parsed; // already have it
    if (had && current === parsed.acc) {
      // The report is open: its merge fields were filled when it loaded. Offer the new text.
      had.newer = { msg: msg, parsed: parsed, at: at || Date.now() };
      open(parsed.acc);
      return parsed;
    }
    orders[parsed.acc] = { msg: msg, parsed: parsed, at: at || Date.now(), seen: parsed.acc === current };
    renderList();
    if (current === parsed.acc) open(parsed.acc); // a report opens when someone opens it (FHIRcast tells others)
    return parsed;
  }

  var STATUS = { signed: 'Signed', prelim: 'Prelim', draft: 'Draft' };
  function renderList() {
    var accs = Object.keys(orders).sort(function (a, b) { return orders[b].at - orders[a].at; });
    $('listN').textContent = '(' + accs.length + ')';
    $('list').innerHTML = accs.length ? accs.map(function (acc) {
      var o = orders[acc], p = o.parsed;
      var st = o.status ? '<span class="st' + (o.status === 'signed' ? ' signed' : '') + '">' + STATUS[o.status] + '</span>' : (o.seen ? '' : '<span class="st new">NEW</span>');
      return '<li><button type="button" data-acc="' + esc(acc) + '" aria-current="' + (acc === current) + '">' +
        '<span class="who">' + esc(p.patientName) + ' · ' + esc(p.exam) + '</span>' +
        '<span class="meta">' + esc(acc) + ' · ' + time(o.at) + st + '</span></button></li>';
    }).join('') : '<li class="empty">No orders yet. When HxSnap has a Clinical History for an order, the order arrives here over HL7. You can also paste a message under HL7 interface.</li>';
    var d = accs.filter(function (a) { return orders[a].status === 'draft'; }).length;
    $('drafts').textContent = 'Drafts (' + d + ')';
  }

  function fld(name) { return '<span class="fld empty" data-field="' + esc(name) + '" title="Field: ' + esc(name) + '"></span>'; }
  var FIELDS = [['Procedure Description', 'EXAM'], ['Reason For Study', 'INDICATION'], ['History', 'CLINICAL HISTORY'],
    ['Comparison', 'COMPARISON'], ['Technique', 'TECHNIQUE'], ['Findings', 'FINDINGS'], ['Impression', 'IMPRESSION']];

  function mf(name, value) {
    return value ? '<span class="mf" data-field="' + esc(name) + '" title="Merge field {' + esc(name) + '}">' + esc(value) + '</span>'
      : '<span class="mf blank" data-field="' + esc(name) + '" title="Merge field {' + esc(name) + '} is empty"></span>';
  }

  function open(acc) {
    var o = orders[acc];
    current = acc;
    cast(o ? acc : null);
    ribbon();
    if (!o) {
      $('main').innerHTML = '<div class="blankpage"><b>No report open.</b><br>Open an order from the worklist on the left.' +
        '<span class="teach"> Its report template loads with the merge fields filled from the order, including the Clinical History HxSnap sent.</span>' +
        (closedMsg ? '<br><br>' + esc(closedMsg) : '') + '</div>';
      $('fields').innerHTML = '<li class="plain">Open a report to list its fields.</li>';
      $('custom').textContent = 'None';
      $('launch').hidden = true;
      renderList();
      return;
    }
    closedMsg = '';
    o.seen = true;
    var p = o.parsed, status = o.status ? STATUS[o.status] : 'New';
    var values = { 'Procedure Description': p.exam, 'Reason For Study': p.reasonForStudy, 'History': p.history };
    $('main').innerHTML =
      '<div class="edhead"><span class="pill' + (o.status === 'signed' ? ' signed' : '') + '">(' + status + ')</span>' +
        '<span class="title">' + esc(p.patientName) + ' · ' + esc(age(p.birthDate)) + ' ' + esc(p.sex) + ' · MRN ' + esc(p.mrn) + ' · ' + esc(acc) + ' · ' + esc(p.exam) + '</span></div>' +
      '<div class="page">' +
      (o.newer ? '<div class="doc infobar" role="status"><p><b>A newer Clinical History arrived at ' + time(o.newer.at) + ', after this report opened.</b> Merge fields are filled when the template loads, so the report below has not changed.</p>' +
        '<p class="new">' + esc(o.newer.parsed.history) + '</p><div class="btnrow"><button type="button" class="rb" data-ps="copy">Copy the new text</button><button type="button" class="rb primary" data-ps="reload">Reload the template</button></div></div>' : '') +
      '<div class="doc" aria-label="Report">' +
        FIELDS.map(function (f) { return '<p><b>' + f[1] + ':</b> ' + (f[0] in values ? mf(f[0], values[f[0]]) : fld(f[0])) + '</p>'; }).join('') +
      '</div>' +
      '<p class="note teach">Green text in brackets came in on the order and was placed by the template’s merge fields when the report opened. Nobody pasted it. The radiologist edits it like any other text and signs the report.</p>' +
      '<details class="raw-hl7 teach"><summary>HL7 message received ' + time(o.at) + '</summary>' +
        '<dl><dt>Message type</dt><dd>ORM^O01 · control ID ' + esc(p.controlId) + '</dd><dt>{History}</dt><dd>OBX, value type CE, code H</dd><dt>{Reason For Study}</dt><dd>OBR-31</dd></dl>' +
        '<pre>' + esc(o.msg.replace(/\r/g, '\n')) + '</pre></details>' +
      '</div>';
    $('fields').innerHTML = FIELDS.map(function (f) { return '<li><button type="button" data-goto="' + esc(f[0]) + '">' + esc(f[0]) + '</button></li>'; }).join('');
    $('custom').innerHTML = p.history ? 'HxSnap Clinical History <span style="color:var(--faint)">(fills {History})</span>' : 'None';
    $('launch').hidden = false;
    $('launch').innerHTML = '<svg width="16" height="16" aria-hidden="true"><use href="#i-hx"/></svg><span class="teach">Without FHIRcast:&nbsp;</span><a href="/launch?accession=' + encodeURIComponent(acc) + '" target="hxsnap">Open in HxSnap</a><span class="teach">&nbsp;(a PACS URL-launch button)</span>';
    renderList();
  }

  /* ---------- the ribbon: report actions (Home), tools, review ---------- */
  var tab = 'home', closedMsg = '';
  function ribbon() {
    var o = current && orders[current], off = o ? '' : ' disabled';
    var html = {
      home: '<button type="button" class="rb primary" data-action="signed"' + off + '>Sign</button>' +
        '<button type="button" class="rb" data-action="draft"' + off + '>Draft</button>' +
        '<button type="button" class="rb" disabled title="Correct opens a signed report for an addendum (not simulated)">Correct</button>' +
        '<button type="button" class="rb" data-action="prelim"' + off + '>Prelim</button>' +
        '<button type="button" class="rb" data-action="close"' + off + '>Close</button>' +
        '<button type="button" class="rb" data-action="discard"' + off + '>Discard</button>' +
        '<span class="rsep"></span><span class="pacs" title="PACS sync is not simulated">PACS <svg width="12" height="12"><use href="#i-down"/></svg></span>',
      tools: '<button type="button" class="rb flat" disabled><svg width="16" height="16"><use href="#i-guide"/></svg>Clinical Guidance</button>' +
        '<button type="button" class="rb flat" disabled>AI Findings</button><button type="button" class="rb flat" disabled>Follow-up</button>' +
        '<button type="button" class="rb flat" disabled>Ambient Mode</button><span class="rsep"></span>' +
        '<button type="button" class="rb flat" data-action="hxsnap"' + off + ' title="Open this study in HxSnap (URL launch)"><svg width="16" height="16"><use href="#i-hx"/></svg>HxSnap context ↗</button>',
      review: ['Spelling', 'Find/Replace', 'Set Overreader', 'Change Attending', 'Report Comparison'].map(function (t) { return '<button type="button" class="rb" disabled>' + t + '</button>'; }).join('')
    }[tab];
    $('ribbon').innerHTML = html;
    [].forEach.call(document.querySelectorAll('.tab[data-tab]'), function (t) { t.setAttribute('aria-selected', String(t.getAttribute('data-tab') === tab)); });
  }
  function act(a) {
    var o = current && orders[current];
    if (!o) return;
    if (a === 'hxsnap') { window.open('/launch?accession=' + encodeURIComponent(current), 'hxsnap'); return; }
    var acc = current;
    if (a === 'signed' || a === 'draft' || a === 'prelim') o.status = a;
    closedMsg = { signed: acc + ' signed. In this simulation nothing is sent on.', draft: acc + ' saved as a draft.', prelim: acc + ' saved as preliminary.', close: acc + ' closed.', discard: 'Changes to ' + acc + ' discarded.' }[a];
    open(null); // closing the report ends its FHIRcast context: HxSnap shows it as closed
  }

  /* ---------- FHIRcast: this page is the driving application ----------
     Opening a report publishes DiagnosticReport-open (report, patient and study, matched by
     accession number) to the reading room's hub; leaving it publishes DiagnosticReport-close.
     Subscribers such as HxSnap follow. Spec: FHIRcast 3.0, IHE Integrated Reporting Applications.
     The topic would come from the session's sign-in; the demo's comes from room.js (?topic=). */
  var TOPIC = HxRoom.topic;
  var casting = null, hubOk = null;
  function castContext(acc) {
    var p = orders[acc].parsed;
    var mrn = { type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0203', code: 'MR' }] }, value: p.mrn };
    var accn = { type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0203', code: 'ACSN' }] }, value: acc };
    return [
      { key: 'report', resource: { resourceType: 'DiagnosticReport', id: 'report-' + acc.toLowerCase(), status: 'preliminary',
        subject: { identifier: mrn }, imagingStudy: [{ identifier: accn }] } },
      { key: 'patient', resource: { resourceType: 'Patient', id: 'mrn-' + p.mrn.toLowerCase(), identifier: [mrn] } },
      { key: 'study', resource: { resourceType: 'ImagingStudy', id: 'study-' + acc.toLowerCase(), identifier: [accn], subject: { identifier: mrn } } }
    ];
  }
  function publish(name, acc) {
    var ctx = castContext(acc);
    return fetch(HxRoom.hub, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timestamp: new Date().toISOString(), id: 'ps-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
        event: { 'hub.topic': TOPIC, 'hub.event': name, context: ctx } }) })
      .then(function (r) { hubOk = r.ok; showCast(); }, function () { hubOk = false; showCast(); });
  }
  function cast(acc) {
    if (acc === casting) return;
    var was = casting;
    casting = acc;
    (was && orders[was] ? publish('DiagnosticReport-close', was) : Promise.resolve()).then(function () { if (acc) publish('DiagnosticReport-open', acc); });
  }
  function showCast() {
    var el = $('fc');
    if (hubOk === null) return;
    el.hidden = false;
    el.title = 'FHIRcast topic ' + TOPIC;
    el.innerHTML = '<span class="dot' + (hubOk ? '' : ' off') + '" aria-hidden="true"></span>' +
      (hubOk ? 'FHIRcast: ' + (casting ? 'sharing ' + esc(casting) : 'no report open') : 'FHIRcast hub unreachable');
  }
  window.addEventListener('pagehide', function () {
    // keepalive lets the close reach the hub as the page goes (a beacon cannot send JSON across origins).
    if (casting && orders[casting]) {
      try {
        fetch(HxRoom.hub, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ timestamp: new Date().toISOString(), id: 'ps-' + Date.now(),
          event: { 'hub.topic': TOPIC, 'hub.event': 'DiagnosticReport-close', context: castContext(casting) } }) });
      } catch (e) { /* leaving anyway */ }
    }
  });

  function showErr(msg) { var e = $('err'); e.textContent = msg || ''; e.hidden = !msg; }

  /* Explain: shows the teaching text (what a merge field is, the raw HL7) for demos. */
  function explain(on) {
    document.body.classList.toggle('explain', on);
    $('explain').setAttribute('aria-pressed', String(on));
    try { localStorage.setItem('ps.explain', on ? '1' : ''); } catch (e) { /* storage unavailable */ }
  }
  try { explain(localStorage.getItem('ps.explain') === '1'); } catch (e) { explain(false); }
  $('explain').addEventListener('click', function () { explain(!document.body.classList.contains('explain')); });

  document.addEventListener('click', function (ev) {
    var ps = ev.target.closest('[data-ps]'), o = current && orders[current];
    if (ps && o && o.newer) {
      if (ps.getAttribute('data-ps') === 'copy') {
        var t = o.newer.parsed.history;
        if (navigator.clipboard) navigator.clipboard.writeText(t).then(function () { ps.textContent = 'Copied'; }, function () { showErr('Could not copy: select the text and copy it.'); });
      } else {
        orders[current] = { msg: o.newer.msg, parsed: o.newer.parsed, at: o.newer.at, seen: true };
        open(current);
      }
      return;
    }
    var t = ev.target.closest('.tab[data-tab]');
    if (t) { tab = t.getAttribute('data-tab'); ribbon(); return; }
    var a = ev.target.closest('[data-action]');
    if (a && !a.disabled) { act(a.getAttribute('data-action')); return; }
    var g = ev.target.closest('[data-goto]');
    if (g) {
      var el = document.querySelector('#main [data-field="' + g.getAttribute('data-goto') + '"]');
      if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
      return;
    }
    var b = ev.target.closest('[data-acc]');
    if (b) open(b.getAttribute('data-acc'));
  });
  $('receive').addEventListener('click', function () {
    try { var p = receive($('raw').value); showErr(''); $('raw').value = ''; open(p.acc); }
    catch (e) { showErr('Not received: ' + e.message); }
  });
  $('clearAll').addEventListener('click', function () {
    orders = {}; current = null;
    try { localStorage.removeItem(OUTBOX); } catch (e) { /* storage unavailable */ }
    renderList(); open(null);
  });

  // Messages sent while this page was closed.
  try {
    (JSON.parse(localStorage.getItem(OUTBOX) || '[]') || []).forEach(function (m) {
      try { receive(m.msg, m.at); } catch (e) { /* skip an unreadable message */ }
    });
  } catch (e) { /* storage unavailable: only live messages arrive */ }
  // Messages sent while it is open.
  if (window.BroadcastChannel) {
    new BroadcastChannel(CHANNEL).onmessage = function (ev) {
      try { receive(ev.data.msg, ev.data.at); } catch (e) { showErr('A message from HxSnap could not be read: ' + e.message); }
    };
  } else {
    $('conn').textContent = 'Live interface unavailable in this browser: reload to see new orders';
  }
  // On the simulated EHR, the interface engine delivers orders over HL7 (MLLP) with no browser
  // involved; HxSnap's API shows what this "listener" received. Elsewhere the route is absent:
  // the public API answers 404, and a static host (hxsnap.pages.dev) may answer with its home page.
  function poll() {
    fetch(HxRoom.api + '/api/interface/inbox', { cache: 'no-store' }).then(function (r) {
      if (r.status === 404 || (r.ok && !/json/.test(r.headers.get('Content-Type') || ''))) return null;
      return r.ok ? r.json() : Promise.reject(new Error('the interface engine is not running'));
    }).then(function (box) {
      if (!box) { fromHxSnap(); return; }
      $('conn').innerHTML = '<span class="dot" aria-hidden="true"></span>HL7 interface listening (MLLP)';
      (box.hl7 || []).forEach(function (m) { try { receive(m.msg, m.at); } catch (e) { /* skip */ } });
      setTimeout(poll, 5000);
    }).catch(function (e) { $('conn').textContent = 'HL7 interface: ' + e.message; setTimeout(poll, 15000); });
  }
  // With no interface engine (the public demo), ask HxSnap for today's studies that have a history
  // and file each as the HL7 order an interface engine would have sent, STAT first, so a visitor
  // can open a report straight away. The history is HxSnap's current version (steered or not).
  var seeded = false;
  function fromHxSnap() {
    if (seeded || !X) return; seeded = true;
    $('conn').textContent = 'No interface engine on this site: orders come from HxSnap\u2019s worklist';
    var rank = { STAT: 0, Urgent: 1, Routine: 2 };
    fetch(HxRoom.api + '/api/worklist', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : Promise.reject(); }).then(function (w) {
      var list = (w.orders || []).filter(function (o) { return o.status === 'History ready' || o.status === 'Sent'; }).sort(function (a, b) {
        return ((rank[a.priority] == null ? 3 : rank[a.priority]) - (rank[b.priority] == null ? 3 : rank[b.priority])) || String(a.time || '').localeCompare(String(b.time || ''));
      });
      // The worklist shows the newest arrival first, so the first study gets the latest time.
      var base = Date.now(), i = 0;
      function next() {
        if (i >= list.length) return null;
        var o = list[i], at = base - i * 60000; i++;
        if (orders[o.acc]) return next();
        return fetch(HxRoom.api + '/api/studies/' + encodeURIComponent(o.acc), { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (st) {
          var text = st && ((st.draft && st.draft.text) || (st.history && st.history.text));
          if (!text) return;
          var p = st.patient || o.patient || {}, name = String(p.name || '').trim(), cut = name.lastIndexOf(' ');
          try {
            receive(X.toOrm({ order: { acc: o.acc, exam: o.exam, indication: o.indication },
              patient: { mrn: p.mrn, given: cut > 0 ? name.slice(0, cut) : name, family: cut > 0 ? name.slice(cut + 1) : '', birthDate: p.birthDate, sex: p.sex }, history: text }), at);
          } catch (e) { /* skip a study that cannot be made into an order */ }
        }, function () { /* skip it */ }).then(next);
      }
      for (var k = 0; k < 4; k++) next();
    }).catch(function () { $('conn').textContent = 'No interface engine on this site, and HxSnap\u2019s worklist did not load: reload to try again'; });
  }
  poll();
  renderList();
  if (!current) open(null);
})();
