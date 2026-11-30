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
  var drafts = {};   // acc -> Dragon Copilot pre-draft body, from the interface engine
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

  function renderList() {
    var accs = Object.keys(orders).sort(function (a, b) { return orders[b].at - orders[a].at; });
    $('list').innerHTML = accs.length ? accs.map(function (acc) {
      var o = orders[acc], p = o.parsed;
      return '<li><button type="button" data-acc="' + esc(acc) + '" aria-current="' + (acc === current) + '">' +
        '<span>' + esc(p.patientName) + ' · ' + esc(p.exam) + '</span>' +
        '<span class="acc">' + esc(acc) + ' · received ' + time(o.at) + (o.seen ? '' : ' <span class="new">NEW</span>') + '</span></button></li>';
    }).join('') : '<li class="empty">No orders yet. Open a study in HxSnap (in another tab of this site): its Clinical History arrives here when it is ready. Or paste an HL7 message below.</li>';
  }

  function mf(name, value) {
    return value ? '<span class="mf" title="Merge field {' + esc(name) + '}">' + esc(value) + '</span>'
      : '<span class="mf blank" title="Merge field {' + esc(name) + '} is empty">{' + esc(name) + '}</span>';
  }

  function open(acc) {
    var o = orders[acc];
    current = acc;
    cast(o ? acc : null);
    if (!o) { $('main').innerHTML = '<p class="note">Select an order from the worklist.</p>'; return; }
    o.seen = true;
    var p = o.parsed;
    $('main').innerHTML =
      '<div class="head"><h2>' + esc(p.patientName) + '</h2><span class="muted">' + esc(age(p.birthDate)) + ' ' + esc(p.sex) + ' · MRN ' + esc(p.mrn) + ' · ' + esc(acc) + '</span>' +
        '<span class="launch">Without FHIRcast: <a href="/launch?accession=' + encodeURIComponent(acc) + '" target="hxsnap">Open in HxSnap</a> (a PACS URL-launch button)</span></div>' +
      (o.newer ? '<div class="doc" style="background:#fff7e0" role="status"><p><b>A newer Clinical History arrived at ' + time(o.newer.at) + ', after this report opened.</b> Merge fields are filled when the template loads, so the text below has not changed.</p>' +
        '<p>' + esc(o.newer.parsed.history) + '</p><div class="row"><button type="button" class="btn" style="background:#fff;color:#1c1e21" data-ps="copy">Copy the new text</button><button type="button" class="btn" style="background:#fff;color:#1c1e21" data-ps="reload">Reload the template</button></div></div>' : '') +
      '<div class="doc" aria-label="Report">' +
        '<p><b>EXAM:</b> ' + mf('Procedure Description', p.exam) + '</p>' +
        '<p><b>INDICATION:</b> ' + mf('Reason For Study', p.reasonForStudy) + '</p>' +
        '<p><b>CLINICAL HISTORY:</b> ' + mf('History', p.history) + '</p>' +
        '<p><b>COMPARISON:</b> <span class="dictate">[dictate]</span></p>' +
        '<p><b>TECHNIQUE:</b> <span class="dictate">[dictate]</span></p>' +
        '<p><b>FINDINGS:</b> <span class="dictate">[dictate]</span></p>' +
        '<p><b>IMPRESSION:</b> <span class="dictate">[dictate]</span></p>' +
      '</div>' +
      dragonPanel(acc) +
      '<p class="note">Highlighted text came in on the order and was placed by the template’s merge fields when the report opened. Nobody pasted it. The radiologist edits it like any other text and signs the report.</p>' +
      '<details><summary>HL7 message received ' + time(o.at) + '</summary>' +
        '<dl><dt>Message type</dt><dd>ORM^O01 · control ID ' + esc(p.controlId) + '</dd><dt>{History}</dt><dd>OBX, value type CE, code H</dd><dt>{Reason For Study}</dt><dd>OBR-31</dd></dl>' +
        '<pre>' + esc(o.msg.replace(/\r/g, '\n')) + '</pre></details>';
    renderList();
  }

  /* ---------- FHIRcast: this page is the driving application ----------
     Opening a report publishes DiagnosticReport-open (report, patient and study, matched by
     accession number) to the reading room's hub; leaving it publishes DiagnosticReport-close.
     Subscribers such as HxSnap follow. Spec: FHIRcast 3.0, IHE Integrated Reporting Applications.
     The topic would come from the session's sign-in; the demo uses one shared topic, or ?topic=. */
  var TOPIC = new URLSearchParams(location.search).get('topic') || 'hxsnap-reading-room';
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
    return fetch('/api/hub', { method: 'POST', headers: { 'Content-Type': 'application/json' },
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
      (hubOk ? 'FHIRcast: sharing the open report' + (casting ? ' (' + esc(casting) + ')' : '') : 'FHIRcast hub unreachable');
  }
  window.addEventListener('pagehide', function () {
    if (casting && orders[casting] && navigator.sendBeacon) {
      navigator.sendBeacon('/api/hub', new Blob([JSON.stringify({ timestamp: new Date().toISOString(), id: 'ps-' + Date.now(),
        event: { 'hub.topic': TOPIC, 'hub.event': 'DiagnosticReport-close', context: castContext(casting) } })], { type: 'application/json' }));
    }
  });

  /* The pre-draft the interface engine also sent to (simulated) Dragon Copilot for this order. */
  function dragonPanel(acc) {
    var b = drafts[acc];
    if (!b) return '';
    var secs = ((b.draftReport || {}).reportContent || {}).structuredReport;
    var hist = ((secs && secs.sections) || []).filter(function (s) { return s.name === 'clinical_history'; })[0];
    return '<section class="doc" style="background:#eef3fb" aria-label="Dragon Copilot pre-draft">' +
      '<p><b>Dragon Copilot · AI draft</b> <span class="muted" style="font-size:12px">' + esc(b.manifestName + ' / ' + b.toolName) + ' · AI-generated</span></p>' +
      '<p><b>CLINICAL HISTORY:</b> ' + esc(hist ? hist.content : '') + '</p></section>';
  }

  function showErr(msg) { var e = $('err'); e.textContent = msg || ''; e.hidden = !msg; }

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
  // involved; HxSnap's API shows what this "listener" received. Elsewhere the route is absent.
  function poll() {
    fetch('/api/interface/inbox', { cache: 'no-store' }).then(function (r) {
      if (r.status === 404) return null;
      return r.ok ? r.json() : Promise.reject(new Error('the interface engine is not running'));
    }).then(function (box) {
      if (!box) return;
      $('conn').innerHTML = '<span class="dot" aria-hidden="true"></span>HL7 interface listening (MLLP, from the interface engine)';
      (box.dragon || []).forEach(function (d) { drafts[d.acc] = d.body; });
      (box.hl7 || []).forEach(function (m) { try { receive(m.msg, m.at); } catch (e) { /* skip */ } });
      setTimeout(poll, 5000);
    }).catch(function (e) { $('conn').textContent = 'HL7 interface: ' + e.message; setTimeout(poll, 15000); });
  }
  poll();
  renderList();
  if (!current) open(null);
})();
