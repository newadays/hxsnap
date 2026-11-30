/* A simulated dictation system (stands in for PowerScribe One) for the HxSnap demo.
   It plays two parts:
   - the HL7 interface: it receives ORM^O01 messages, from HxSnap in another tab of this site
     (BroadcastChannel, plus a localStorage outbox for messages sent while it was closed) or
     pasted by hand;
   - the report editor: opening an order loads a report template (AutoText) whose merge fields
     {History} and {Reason For Study} are filled from the order, as PowerScribe One does.
   A newer message for the same accession replaces the older one. Whether a real PowerScribe
   replaces or appends History is still to confirm (docs/integration/powerscribe-write-paths.md). */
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
    var parsed = X.parseOrm(msg);
    orders[parsed.acc] = { msg: msg, parsed: parsed, at: at || Date.now(), seen: parsed.acc === current };
    renderList();
    if (current === parsed.acc || !current) open(parsed.acc);
    return parsed;
  }

  function renderList() {
    var accs = Object.keys(orders).sort(function (a, b) { return orders[b].at - orders[a].at; });
    $('list').innerHTML = accs.length ? accs.map(function (acc) {
      var o = orders[acc], p = o.parsed;
      return '<li><button type="button" data-acc="' + esc(acc) + '" aria-current="' + (acc === current) + '">' +
        '<span>' + esc(p.patientName) + ' · ' + esc(p.exam) + '</span>' +
        '<span class="acc">' + esc(acc) + ' · received ' + time(o.at) + (o.seen ? '' : ' <span class="new">NEW</span>') + '</span></button></li>';
    }).join('') : '<li class="empty">No orders yet. Approve a Clinical History in HxSnap (open in another tab of this site), or paste an HL7 message below.</li>';
  }

  function mf(name, value) {
    return value ? '<span class="mf" title="Merge field {' + esc(name) + '}">' + esc(value) + '</span>'
      : '<span class="mf blank" title="Merge field {' + esc(name) + '} is empty">{' + esc(name) + '}</span>';
  }

  function open(acc) {
    var o = orders[acc];
    current = acc;
    if (!o) { $('main').innerHTML = '<p class="note">Select an order from the worklist.</p>'; return; }
    o.seen = true;
    var p = o.parsed;
    $('main').innerHTML =
      '<div class="head"><h2>' + esc(p.patientName) + '</h2><span class="muted">' + esc(age(p.birthDate)) + ' ' + esc(p.sex) + ' · MRN ' + esc(p.mrn) + ' · ' + esc(acc) + '</span></div>' +
      '<div class="doc" aria-label="Report">' +
        '<p><b>EXAM:</b> ' + mf('Procedure Description', p.exam) + '</p>' +
        '<p><b>INDICATION:</b> ' + mf('Reason For Study', p.reasonForStudy) + '</p>' +
        '<p><b>CLINICAL HISTORY:</b> ' + mf('History', p.history) + '</p>' +
        '<p><b>COMPARISON:</b> <span class="dictate">[dictate]</span></p>' +
        '<p><b>TECHNIQUE:</b> <span class="dictate">[dictate]</span></p>' +
        '<p><b>FINDINGS:</b> <span class="dictate">[dictate]</span></p>' +
        '<p><b>IMPRESSION:</b> <span class="dictate">[dictate]</span></p>' +
      '</div>' +
      '<p class="note">Highlighted text came in on the order and was placed by the template’s merge fields when the report opened. Nobody pasted it. The radiologist edits it like any other text and signs the report.</p>' +
      '<details><summary>HL7 message received ' + time(o.at) + '</summary>' +
        '<dl><dt>Message type</dt><dd>ORM^O01 · control ID ' + esc(p.controlId) + '</dd><dt>{History}</dt><dd>OBX, value type CE, code H</dd><dt>{Reason For Study}</dt><dd>OBR-31</dd></dl>' +
        '<pre>' + esc(o.msg.replace(/\r/g, '\n')) + '</pre></details>';
    renderList();
  }

  function showErr(msg) { var e = $('err'); e.textContent = msg || ''; e.hidden = !msg; }

  document.addEventListener('click', function (ev) {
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
  renderList();
  if (!current) open(null);
})();
