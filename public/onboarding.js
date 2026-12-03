/* Getting started (the API side is worker/src/onboarding.ts): a welcome tour in a popup. It opens
   by itself on a user's first sign-in, and again from "Getting started" in the workspace menu and
   the help page.
     1. What HxSnap is: the 90-second video (media/hxsnap-pitch.mp4, as video.html plays it).
     2. Connect a model (Anthropic or OpenAI): the same piece as My settings (connections.js).
     3. Try it: a study, a steer, the sources, the reading room.
   HxOnboard.open({ step, videoOnly }) opens it; videoOnly (the sign-in pages) shows the video alone
   and calls no API. HxOnboard.note(step) records a step done once (video, opened, steered, done,
   dismissed, hidden); HxOnboard.load() gives the user's progress. Load after room.js and auth.js. */
(function (root) {
  'use strict';
  var API = root.HxRoom ? root.HxRoom.api : '';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function api(method, path, body) {
    return fetch(API + path, { method: method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.message || j.error || 'HTTP ' + r.status); return j; }); });
  }

  /* ------------------------------------------------------------ progress */
  var STATE = null, loading = null;
  function load() {
    if (!loading) loading = api('GET', '/api/me/onboarding').then(function (j) { STATE = j.onboarding || {}; return STATE; }, function () { loading = null; return null; });
    return loading;
  }
  function note(step) {
    if (STATE && STATE[step]) return Promise.resolve(STATE);
    var body = {}; body[step] = true;
    return api('PUT', '/api/me/onboarding', body).then(function (j) {
      STATE = j.onboarding || STATE;
      if (HxOnboard.onChange) HxOnboard.onChange(STATE);
      return STATE;
    }, function () { return STATE; });
  }

  /* ------------------------------------------------------------ the popup */
  var CSS =
    '.hxon{border:0;padding:0;border-radius:18px;max-width:min(720px,calc(100vw - 24px));width:100%;max-height:calc(100vh - 24px);background:var(--surface,#fff);color:var(--text,#1b2430);box-shadow:0 24px 80px rgba(0,0,0,.35)}' +
    '.hxon::backdrop{background:rgba(10,14,20,.55)}' +
    '.hxon-in{position:relative;padding:26px 28px 22px}' +
    '.hxon h2{font-size:24px;font-weight:600;margin:0 0 6px;outline:none}' +
    '.hxon-lead{color:var(--muted);margin:0 0 14px}' +
    '.hxon video{display:block;width:100%;aspect-ratio:16/9;border-radius:12px;background:#000}' +
    '.hxon-points{margin:14px 0 0;padding:0;list-style:none;display:grid;gap:6px;font-size:15px}' +
    '.hxon-points li{display:flex;gap:8px}.hxon-points li::before{content:"\\2713";color:var(--ok);font-weight:700}' +
    '.hxon-steps{margin:10px 0 14px;padding-left:22px;display:grid;gap:6px;font-size:15px}' +
    '.hxon-small{font-size:13px;color:var(--muted);margin:10px 0 0}' +
    '.hxon-row{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}' +
    '.hxon-key{margin-top:8px;padding:14px 16px;border:1px solid var(--line);border-radius:12px}' +
    '.hxon-key .status{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px;font-size:14px;color:var(--muted)}' +
    '.hxon-key .add{display:flex;gap:8px;margin-top:8px}.hxon-key .add .input{flex:1;min-width:0}' +
    '.hxon-key .meter{height:8px;border-radius:999px;background:var(--sunk);overflow:hidden;margin:8px 0 4px}.hxon-key .meter i{display:block;height:100%;background:var(--blue)}' +
    '.hxon-nav{display:flex;align-items:center;gap:8px;margin-top:20px}.hxon-nav .grow{flex:1}' +
    '.hxon-x{position:absolute;top:12px;right:14px;border:0;background:none;font-size:24px;line-height:1;color:var(--muted);cursor:pointer;padding:4px 8px;border-radius:8px}' +
    '.hxon-x:hover,.hxon-x:focus-visible{background:var(--sunk);color:var(--text)}' +
    '.hxon-dots{display:flex;gap:6px;list-style:none;padding:0;margin:0 0 12px}.hxon-dots li{width:26px;height:4px;border-radius:2px;background:var(--line)}.hxon-dots li[aria-current]{background:var(--blue)}' +
    '@media (max-width:560px){.hxon-in{padding:20px 16px 16px}.hxon h2{font-size:20px}.hxon-nav{flex-wrap:wrap}.hxon-nav .btn{flex:1}}';

  var dlg = null, box = null, step = 0, opts = {};
  var VIDEO = '<video id="hxonVideo" controls playsinline preload="metadata" poster="media/hxsnap-pitch-cover.jpg"><source src="media/hxsnap-pitch.mp4" type="video/mp4">' +
    'This browser cannot play the video: <a href="video.html">open it on its own page</a>.</video>';
  var POINTS = '<ul class="hxon-points">' +
    '<li>When a study is ordered, HxSnap reads the patient’s chart.</li>' +
    '<li>It writes a short Clinical History for the report, about 30 words, each fact cited to the record it came from.</li>' +
    '<li>Code checks every fact against its source before anything is sent.</li></ul>' +
    '<p class="hxon-small">A demonstration for illustration only, not a finished or approved product. <a href="help.html#disclaimer" target="_blank" rel="noopener">Read the disclaimer</a></p>';
  var KEY_TEXT = '<p class="hxon-lead">New histories are written with your own API key, from Anthropic or OpenAI, so what you run is billed to your own account with that provider.</p>' +
    '<ol class="hxon-steps"><li>Create a key: in the <a href="https://console.anthropic.com" target="_blank" rel="noopener">Anthropic Console</a> (Settings, then API keys) or <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener">OpenAI’s API keys page</a>. The account needs billing set up or credits.</li>' +
    '<li>Choose the provider below and paste the key. HxSnap checks it with that provider and keeps it encrypted; only its last 4 characters are ever shown.</li>' +
    '<li>Pick the model. HxSnap was tuned and tested on Claude Sonnet 5.5; any model’s history goes through the same fact checks.</li></ol>';
  var COST = '<p class="hxon-small">About $0.17 for a new history with Claude Sonnet 5.5 (measured on this demo); other models cost more or less in proportion to their prices. A rewrite or a question costs less, and a history that is already written costs nothing. You can set a daily cap, or remove a connection, at any time. Without one you can still read the histories already written.</p>';
  var TRY = '<ol class="hxon-steps">' +
    '<li><b>Open a study</b> from today’s worklist, a STAT one first. Its Clinical History is at the top; if HxSnap has not read that chart yet, it does now, with your key.</li>' +
    '<li><b>Steer it:</b> Shorter, Lead with oncologic, or your own words. A line ending in “?” asks the chart instead.</li>' +
    '<li><b>Check the sources</b> in Chart detail: every fact links to the record it came from.</li>' +
    '<li><b>Try the reading room:</b> the dictation system and HxSnap side by side, as you would read.</li></ol>' +
    '<div class="hxon-row"><a class="btn primary" href="index.html#reading" data-on="done">Open today’s worklist</a><a class="btn" href="demo.html" data-on="done">Open the reading room</a><a class="btn" href="help.html" data-on="done">How to use HxSnap</a></div>';

  function ensure() {
    if (dlg) return;
    var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    dlg = document.createElement('dialog');
    dlg.className = 'hxon';
    dlg.setAttribute('aria-labelledby', 'hxonT');
    dlg.innerHTML = '<div class="hxon-in"><button type="button" class="hxon-x" data-on="close" aria-label="Close">×</button><div id="hxonBox"></div></div>';
    document.body.appendChild(dlg);
    box = dlg.querySelector('#hxonBox');
    dlg.addEventListener('click', function (ev) {
      if (ev.target === dlg) { dlg.close(); return; } // a click on the backdrop
      var a = ev.target.closest && ev.target.closest('[data-on]'); if (!a) return;
      var act = a.getAttribute('data-on');
      if (act === 'close') dlg.close();
      else if (act === 'next') go(step + 1);
      else if (act === 'back') go(step - 1);
      else if (act === 'done') { opts.finished = true; if (!opts.videoOnly) note('done'); dlg.close(); }
    });
    // Esc, the close button or the backdrop: the tour is set aside, and opens again only when asked.
    dlg.addEventListener('close', function () { pause(); if (!opts.videoOnly && !opts.finished) note('dismissed'); });
  }
  function pause() { var v = dlg && dlg.querySelector('video'); if (v && !v.paused) v.pause(); }
  function dots() {
    return '<ol class="hxon-dots" aria-label="Step ' + (step + 1) + ' of 3">' + [0, 1, 2].map(function (i) { return '<li' + (i === step ? ' aria-current="step"' : '') + '></li>'; }).join('') + '</ol>';
  }
  function nav(back, next, act) {
    return '<div class="hxon-nav">' + (back ? '<button type="button" class="btn" data-on="back">Back</button>' : '') + '<span class="grow"></span>' +
      '<button type="button" class="btn" data-on="close">Skip for now</button><button type="button" class="btn primary" data-on="' + (act || 'next') + '">' + esc(next) + '</button></div>';
  }
  function paint() {
    if (opts.videoOnly) {
      box.innerHTML = '<h2 id="hxonT">HxSnap in 90 seconds</h2><p class="hxon-lead">What it does, before you sign in.</p>' + VIDEO + POINTS +
        '<div class="hxon-nav"><a href="video.html" target="_blank" rel="noopener">Open in a new tab</a><span class="grow"></span><button type="button" class="btn primary" data-on="close">Close</button></div>';
    } else if (step === 0) {
      box.innerHTML = dots() + '<h2 id="hxonT">Welcome to HxSnap</h2><p class="hxon-lead">What it does, in 90 seconds.</p>' + VIDEO + POINTS +
        '<p class="hxon-small"><a href="video.html" target="_blank" rel="noopener">Open the video in a new tab</a></p>' + nav(false, 'Next: connect a model');
    } else if (step === 1) {
      box.innerHTML = dots() + '<h2 id="hxonT">Connect a model</h2>' + KEY_TEXT + '<div class="hxon-key" id="hxonKey"></div>' + COST + nav(true, 'Next: try it');
      if (root.HxConnections) root.HxConnections.mount(box.querySelector('#hxonKey'), { api: api });
      else box.querySelector('#hxonKey').innerHTML = '<a class="btn" href="settings.html#key">Connect a model in Settings</a>';
    } else {
      box.innerHTML = dots() + '<h2 id="hxonT">Try it</h2>' + TRY + nav(true, 'Done', 'done');
    }
    var v = box.querySelector('video');
    if (v && !opts.videoOnly) v.addEventListener('play', function () { note('video'); }, { once: true });
    var h = box.querySelector('h2'); h.tabIndex = -1; h.focus();
  }
  function go(n) { pause(); step = Math.max(0, Math.min(2, n)); paint(); }
  function open(o) {
    ensure();
    opts = o || {};
    step = opts.step || 0;
    paint();
    if (!dlg.open) dlg.showModal();
    var h = box.querySelector('h2'); if (h) h.focus();
  }

  /* On a page with a session: open the tour when asked (tour=1, or welcome=1 from the emailed
     link), and by itself only once, for a user who has never seen it. Opening it by itself is
     recorded at once (shown), so leaving the page with the tour still open (a reload, the back
     button, a link) does not bring it back on every visit; "Getting started" reopens it. */
  function auto() {
    var q = new URLSearchParams(location.search);
    var asked = q.get('welcome') === '1' || q.get('tour') === '1';
    if (asked) { q.delete('welcome'); q.delete('tour'); history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash); }
    return load().then(function (s) {
      var unseen = s && !s.shown && !s.done && !s.dismissed;
      if (asked || unseen) { open(); if (s && !s.shown) note('shown'); }
      return s;
    });
  }

  var HxOnboard = root.HxOnboard = { open: open, note: note, load: load, auto: auto, onChange: null };
})(window);
