/* Dragon Copilot (simulated), docked beside the simulated dictation system.

   Its structure follows Microsoft's public help for Dragon Copilot for radiologists
   (support.microsoft.com/dragon-copilot/radiologists): four tabs, Chat first; Chat stays in step
   with the open study and resets when it closes, shows its steps with a blinking blue dot, cites
   its sources and has Stop, Retry and Clear history; Summary has three headings, a citation
   status line, referenced priors and three-face feedback; AI draft holds third-party AI content
   to review and copy into the report; a tab that is not enabled says "Functionality is not
   supported". Nothing here is Microsoft's: every answer and summary comes from HxSnap's verified
   facts, and the AI draft is the pre-draft HxSnap's interface engine sent (draft-report-ai-results).
   The real product's look is not public in text form; colors and spacing are generic. */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  // HxSnap's API: same origin on the simulated EHR; the local API beside a static page; the
  // public API from the public site (which refuses questions: they call the model).
  var API = /pages\.dev$/.test(location.hostname) ? 'https://hxsnap-api.workhelio.workers.dev'
    : /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && location.port !== '8787' ? 'http://localhost:8787' : '';

  var study = null;          // {acc, order, draft} from the dictation page
  var tab = 'chat';
  var chats = {};            // acc -> [{q, state: working|done|error|stopped, answer, steps, error}]
  var summaries = {};        // acc -> {state: loading|done|error, data}
  var faces = {};            // acc -> 'ok' | 'minor' | 'bad'
  var seenDraft = {};        // acc -> draft JSON the AI draft tab has shown
  var busy = null;           // the AbortController of the question in flight

  var PROMPTS = ['Summarize the relevant history', 'Any prior surgery?', 'Any implanted device?', 'What does the record say about kidney function?'];

  /* ---------- header: the study Dragon Copilot is in step with ---------- */
  function ctx() {
    $('dcCtx').innerHTML = study
      ? '<span class="dc-sync" aria-hidden="true"></span><span>In sync with</span><b>' + esc(study.order.patientName) + ' · ' + esc(study.order.exam) + ' · ' + esc(study.acc) + '</b>'
      : '<span class="dc-sync off" aria-hidden="true"></span><span>No study open in the dictation system</span>';
    var t = document.querySelector('.dc-tab[data-dct=draft]');
    var unseen = study && study.draft && seenDraft[study.acc] !== JSON.stringify(study.draft);
    t.innerHTML = 'AI draft' + (unseen && tab !== 'draft' ? '<span class="new" title="New AI draft"></span>' : '');
  }

  function render() {
    [].forEach.call(document.querySelectorAll('.dc-tab'), function (b) { b.setAttribute('aria-selected', String(b.getAttribute('data-dct') === tab)); });
    ctx();
    var body = { chat: chatHtml, summary: summaryHtml, draft: draftHtml }[tab]();
    $('dcBody').innerHTML = body;
    $('dcCompose').hidden = tab !== 'chat';
    if (tab === 'chat') { composer(); $('dcBody').scrollTop = $('dcBody').scrollHeight; }
  }

  /* ---------- Chat: questions answered from HxSnap's verified facts ---------- */
  function chatHtml() {
    if (!study) return '<div class="dc-empty">Open a study in the dictation system to ask about the patient’s history.<br><br><span class="dc-sub">Chat stays in step with the open study and starts over when it closes.</span></div>';
    var log = chats[study.acc] || [];
    if (!log.length) return '<div class="dc-empty">Ask about ' + esc(study.order.patientName) + '’s history, or pick a prompt below.<br><br><span class="dc-sub">Answers come only from facts HxSnap verified against the record, with their sources.</span></div>';
    return log.map(function (m, i) {
      var out = '<div class="dc-msg user"><span>' + esc(m.q) + '</span></div><div class="dc-msg">';
      var steps = '<ol>' + m.steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>';
      if (m.state === 'working') {
        out += '<div class="dc-status"><span class="dc-dot" aria-hidden="true"></span>' + esc(m.steps[m.steps.length - 1]) + '</div>';
      } else {
        out += '<details class="dc-steps"><summary>How Chat answered</summary>' + steps + '</details>';
        if (m.state === 'done') {
          var a = m.answer;
          out += '<div class="dc-card"><p>' + esc(a.answer) + '</p>' +
            (a.facts && a.facts.length ? '<div class="dc-src"><b>Referenced sources</b><ol>' + a.facts.map(function (f) {
              return '<li>' + esc(f.text) + ' <a href="/launch?accession=' + encodeURIComponent(study.acc) + '" target="hxsnap" title="Open in HxSnap: ' + f.src.length + ' record(s)">' + f.src.length + ' record' + (f.src.length === 1 ? '' : 's') + ' ↗</a></li>';
            }).join('') + '</ol></div>' : '') + '</div>';
        } else if (m.state === 'stopped') {
          out += '<div class="dc-sub">Stopped.</div>';
        } else {
          out += '<div class="dc-card"><p class="dc-sub">' + esc(m.error) + '</p><div class="dc-row"><button type="button" class="dc-btn" data-dc="retry" data-i="' + i + '">Retry</button></div></div>';
        }
      }
      return out + '</div>';
    }).join('');
  }
  function composer() {
    var off = !study, working = !!busy, typed = $('dcQ') ? $('dcQ').value : '';
    $('dcCompose').innerHTML =
      (study && !(chats[study.acc] || []).length ? '<div class="dc-prompts" role="group" aria-label="Prompts">' + PROMPTS.map(function (p) { return '<button type="button" data-dc="prompt">' + esc(p) + '</button>'; }).join('') + '</div>' : '') +
      '<form class="dc-box" id="dcForm"><label class="sr-only" for="dcQ">Ask Dragon Copilot</label>' +
        '<textarea id="dcQ" rows="1" maxlength="300" placeholder="' + (off ? 'Open a study to ask a question' : 'Ask about this patient') + '"' + (off ? ' disabled' : '') + '></textarea>' +
        (working ? '<button type="button" class="dc-send" data-dc="stop" title="Stop" aria-label="Stop"><svg width="12" height="12" viewBox="0 0 12 12"><rect width="12" height="12" rx="2" fill="currentColor"/></svg></button>'
          : '<button type="submit" class="dc-send" title="Send" aria-label="Send"' + (off ? ' disabled' : '') + '><svg width="16" height="16" viewBox="0 0 24 24"><path d="M4 12 20 4l-6 16-2.5-6.5z" fill="currentColor"/></svg></button>') +
      '</form>' +
      '<div class="dc-tools"><span>Review AI responses against their sources.</span><button type="button" data-dc="clear"' + (off ? ' disabled' : '') + '>Clear history</button></div>';
    if (typed && !off) $('dcQ').value = typed;
  }
  function ask(q, retryOf) {
    q = String(q || '').trim();
    if (!study || !q || busy) return;
    var acc = study.acc, log = chats[acc] = chats[acc] || [];
    var m = retryOf != null ? log[retryOf] : { q: q.slice(0, 300) };
    if (retryOf == null && $('dcQ')) $('dcQ').value = '';
    m.state = 'working'; m.steps = ['Reading the facts HxSnap verified for ' + acc]; m.answer = null; m.error = null;
    if (retryOf == null) log.push(m);
    busy = new AbortController();
    render();
    var t = setTimeout(function () { if (m.state === 'working') { m.steps.push('Checking every date and number in the answer against its source'); if (study && study.acc === acc && tab === 'chat') render(); } }, 1800);
    fetch(API + '/api/studies/' + encodeURIComponent(acc) + '/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: m.q }), signal: busy.signal })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.message || 'HTTP ' + r.status); return j; }); })
      .then(function (a) {
        m.answer = a; m.state = 'done';
        m.steps.push(a.found ? 'Answered from ' + a.facts.length + ' verified fact' + (a.facts.length === 1 ? '' : 's') : 'Not in the verified facts');
      }, function (err) {
        if (err.name === 'AbortError') { m.state = 'stopped'; m.steps.push('Stopped'); return; }
        m.state = 'error';
        m.error = /forbidden|simulated EHR/i.test(err.message) ? 'Chat runs on the simulated EHR, where HxSnap may call the model. This deployment shows recorded results only.' : 'The response was interrupted: ' + err.message;
        m.steps.push('Interrupted');
      })
      .then(function () { clearTimeout(t); busy = null; if (study && study.acc === acc) render(); });
  }

  /* ---------- Summary: three headings from HxSnap's briefing, with citations ---------- */
  function loadSummary(acc) {
    if (summaries[acc]) return;
    summaries[acc] = { state: 'loading' };
    fetch(API + '/api/studies/' + encodeURIComponent(acc), { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)); })
      .then(function (s) { summaries[acc] = { state: 'done', data: s }; }, function () { summaries[acc] = { state: 'error' }; })
      .then(function () { if (study && study.acc === acc && tab === 'summary') render(); });
  }
  function itemsOf(b, keys) {
    var out = [];
    (b.sections || []).forEach(function (s) { if (keys.indexOf(s.key) >= 0) s.items.forEach(function (i) { out.push({ s: s.key, i: i }); }); });
    return out;
  }
  function labText(i) { return i.lab + ' ' + i.last + (i.unit ? ' ' + i.unit : '') + ' (' + i.date + ')' + (i.flagCode ? ' ' + (i.flagCode === 'H' ? 'high' : i.flagCode === 'L' ? 'low' : i.flagCode) : ''); }
  function summaryHtml() {
    if (!study) return '<div class="dc-empty">The summary appears when a study is opened in the dictation system.</div>';
    var acc = study.acc, sm = summaries[acc];
    loadSummary(acc);
    if (!sm || sm.state === 'loading') return '<div class="dc-status"><span class="dc-dot" aria-hidden="true"></span>Attempting to load citations</div>';
    if (sm.state === 'error' || !sm.data.briefing) return '<div class="dc-empty">No summary yet: HxSnap has not read this chart.</div>';
    var s = sm.data, b = s.briefing, n = 0, cites = [];
    function cite(src) { if (!src || !src.length) return ''; cites.push(src); n++; return '<a class="dc-cite" href="/launch?accession=' + encodeURIComponent(acc) + '" target="hxsnap" title="Source: ' + src.length + ' record' + (src.length === 1 ? '' : 's') + ' (opens in HxSnap)">' + n + '</a>'; }
    function li(x) { return '<li>' + esc(x.i.text || labText(x.i)) + cite(x.i.src) + '</li>'; }
    var acute = itemsOf(b, ['labs', 'safety', 'medications']).filter(function (x) { return x.i.flag || x.i.flagCode; });
    var chronic = itemsOf(b, ['history', 'pathology', 'procedures']).filter(function (x) { return /active|device|since/i.test(x.i.text || ''); });
    var priors = itemsOf(b, ['procedures']).filter(function (x) { return /tomograph|resonance|radiograph|x-ray|ultraso|imaging|mammogra|scan/i.test(x.i.text || ''); });
    var reason = s.order && s.order.indication;
    var f = faces[acc];
    return '<div class="dc-status"><svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5 9-10" fill="none" stroke="#56c271" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>Citations loaded</div>' +
      '<div class="dc-card"><h3>Prior reports summary</h3>' +
        '<h4>History + Reason for exam</h4><ul>' + (s.history && s.history.text ? '<li>' + esc(s.history.text) + '</li>' : '') + (reason ? '<li>Reason for exam: ' + esc(reason) + '</li>' : '') + '</ul>' +
        '<h4>Acute + relevant findings</h4>' + (acute.length ? '<ul>' + acute.map(li).join('') + '</ul>' : '<p class="dc-sub">None recorded.</p>') +
        '<h4>Chronic + incidental findings</h4>' + (chronic.length ? '<ul>' + chronic.slice(0, 8).map(li).join('') + '</ul>' : '<p class="dc-sub">None recorded.</p>') +
        '<div class="dc-faces" role="group" aria-label="Rate this summary">' +
          [['ok', '🙂', 'Acceptable'], ['minor', '😐', 'Needs minor improvement'], ['bad', '🙁', 'Unacceptable']].map(function (x) {
            return '<button type="button" data-dc="face" data-face="' + x[0] + '" aria-pressed="' + (f === x[0]) + '" title="' + x[2] + '" aria-label="' + x[2] + '">' + x[1] + '</button>';
          }).join('') + (f ? '<span class="dc-sub">Thanks for the feedback.</span>' : '') + '</div>' +
      '</div>' +
      '<div class="dc-card"><h3>Referenced priors</h3>' + (priors.length
        ? '<ul>' + priors.map(function (x) { return '<li>' + esc(x.i.text) + '<br><span class="dc-sub">No report text in this synthetic record.</span></li>'; }).join('') + '</ul>'
        : '<p class="dc-sub">No prior radiology reports in this record.</p>') + '</div>' +
      '<p class="dc-sub">Simulated: built from the facts HxSnap verified against the patient’s record (synthetic data). The real feature summarizes prior radiology reports.</p>';
  }

  /* ---------- AI draft: the pre-draft HxSnap's interface engine sent ---------- */
  function draftHtml() {
    if (!study) return '<div class="dc-empty">Open a study to see its AI draft.</div>';
    var b = study.draft;
    seenDraft[study.acc] = JSON.stringify(b);
    if (!b) return '<div class="dc-empty">No AI draft for this study.<br><br><span class="dc-sub">On the simulated EHR, HxSnap’s interface engine sends one with each Clinical History.</span></div>';
    var d = b.draftReport || {}, secs = ((d.reportContent || {}).structuredReport || {}).sections || [];
    return '<div class="dc-card dc-draft"><h3>Draft report</h3>' +
      '<p class="dc-sub" style="margin-bottom:8px" title="' + esc('Extension ' + (b.manifestName || '') + ', tool ' + (b.toolName || '')) + '">HxSnap · Clinical History · third-party AI</p>' +
      secs.map(function (s, i) {
        return '<b>' + esc(String(s.name || '').replace(/_/g, ' ').toUpperCase()) + '</b><p>' + esc(s.content) + '</p>' +
          '<div class="dc-row"><button type="button" class="dc-btn" data-dc="copy" data-i="' + i + '"><svg width="14" height="14"><use href="#i-copy"/></svg>Copy</button></div>';
      }).join('') + '</div>' +
      '<p class="dc-sub">Review the generated content, then copy what is relevant into the report and edit it there. HxSnap also filled the report’s {History} field over HL7.</p>';
  }

  /* ---------- events ---------- */
  document.addEventListener('ps:study', function (ev) {
    var was = study && study.acc;
    if (busy && (!ev.detail || ev.detail.acc !== was)) { busy.abort(); busy = null; }
    if (was && (!ev.detail || ev.detail.acc !== was)) { delete chats[was]; delete summaries[was]; } // the session resets when the study closes
    study = ev.detail;
    render();
  });
  document.addEventListener('click', function (ev) {
    var t = ev.target.closest('.dc-tab');
    if (t) { if (t.getAttribute('aria-disabled') !== 'true') { tab = t.getAttribute('data-dct'); render(); } return; }
    var a = ev.target.closest('[data-dc]');
    var menu = $('dcMenu');
    if (!a) { if (!menu.hidden && !ev.target.closest('#dcMenu')) { menu.hidden = true; } return; }
    var k = a.getAttribute('data-dc');
    if (k !== 'menu') menu.hidden = true;
    if (k === 'menu') { menu.hidden = !menu.hidden; a.setAttribute('aria-expanded', String(!menu.hidden)); return; }
    if (k === 'collapse') { document.querySelector('.body').classList.add('dc-min'); remember(true); return; }
    if (k === 'expand') { document.querySelector('.body').classList.remove('dc-min'); remember(false); return; }
    if (k === 'about') { alert('A simulation of Dragon Copilot’s radiology panel for the HxSnap demo. Its structure follows Microsoft’s public help; every answer, summary and draft comes from HxSnap’s verified facts on synthetic data. Not affiliated with Microsoft.'); return; }
    if (k === 'clear') { if (study) { if (busy) { busy.abort(); busy = null; } delete chats[study.acc]; tab = 'chat'; render(); } return; }
    if (k === 'prompt') { ask(a.textContent); return; }
    if (k === 'stop') { if (busy) busy.abort(); return; }
    if (k === 'retry') { ask('x', Number(a.getAttribute('data-i'))); return; }
    if (k === 'face' && study) { faces[study.acc] = a.getAttribute('data-face'); render(); return; }
    if (k === 'copy' && study && study.draft) {
      var secs = (((study.draft.draftReport || {}).reportContent || {}).structuredReport || {}).sections || [];
      var txt = (secs[Number(a.getAttribute('data-i'))] || {}).content || '';
      if (navigator.clipboard) navigator.clipboard.writeText(txt).then(function () { a.lastChild.textContent = 'Copied'; }, function () { a.lastChild.textContent = 'Select and copy'; });
      return;
    }
  });
  document.addEventListener('submit', function (ev) {
    if (ev.target.id !== 'dcForm') return;
    ev.preventDefault();
    ask($('dcQ').value);
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.target.id === 'dcQ' && ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); ask(ev.target.value); }
    if (ev.key === 'Escape') $('dcMenu').hidden = true;
  });
  function remember(min) { try { localStorage.setItem('ps.dcMin', min ? '1' : ''); } catch (e) { /* storage unavailable */ } }
  try { if (localStorage.getItem('ps.dcMin') === '1') document.querySelector('.body').classList.add('dc-min'); } catch (e) { /* storage unavailable */ }
  render();
})();
