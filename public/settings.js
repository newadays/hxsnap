/* HxSnap settings (settings.html). Every radiologist: their subspecialty, writing style, guidance
   lines and the quick questions the workspace and the widget show, and a preview of what the model is told for a
   study. Administrators also: the system prompts as rule cards (versions, revert, try on a
   study), the subspecialty standards, the institution's standing guidance, the model and the
   daily budget, and sign-in and single sign-on. The API checks every role (worker/src/auth.ts).
   Plain browser JavaScript; every value put into HTML goes through esc(). */
(function () {
  'use strict';
  if (!HxAuth.session()) return;

  var API = HxRoom.api, U = HxAuth.user(), ADMIN = U.role === 'admin';
  var main = document.getElementById('main'), nav = document.getElementById('nav');
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function clone(v) { return JSON.parse(JSON.stringify(v)); }
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function api(method, path, body) {
    return fetch(API + path, { method: method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.message || j.error || 'HTTP ' + r.status); return j; }); });
  }
  var toastTimer;
  function toast(t) {
    var el = document.querySelector('.toast') || document.body.appendChild(Object.assign(document.createElement('div'), { className: 'toast', role: 'status' }));
    el.textContent = t; el.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(function () { el.hidden = true; }, 2600);
  }
  function when(t) { var d = new Date(t); return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); }

  document.getElementById('who').textContent = U.name + (ADMIN ? ' · Administrator' : ' · Radiologist');
  document.getElementById('av').textContent = U.name.split(/\s+/).map(function (w) { return w[0]; }).slice(0, 2).join('').toUpperCase();
  document.getElementById('signout').addEventListener('click', HxAuth.signOut);
  // Appearance: light (the default), dark or the system's (theme.js).
  var themeSw = document.querySelector('.theme-sw');
  themeSw.querySelector('input[value="' + HxTheme.get() + '"]').checked = true;
  themeSw.addEventListener('change', function (e) { HxTheme.set(e.target.value); });

  /* ---------------------------------------------------------------- navigation */
  var SECTIONS = [
    { h: 'Your settings' },
    { id: 'key', label: 'Model connections' },
    { id: 'account', label: 'Your account' },
    { id: 'mine', label: 'Subspecialty and style' },
    { id: 'questions', label: 'Quick questions' },
    { id: 'specialties', label: 'Subspecialty standards' },
    { id: 'try', label: 'See it on a study' },
    { h: 'Administration', admin: true },
    { id: 'prompts', label: 'Prompts', admin: true },
    { id: 'institution', label: 'Institution guidance', admin: true },
    { id: 'model', label: 'Model and budget', admin: true },
    { id: 'sso', label: 'Sign-in and SSO', admin: true }
  ].filter(function (s) { return !s.admin || ADMIN; });
  function current() { var h = location.hash.slice(1); return SECTIONS.some(function (s) { return s.id === h; }) ? h : 'mine'; }
  function paintNav() {
    var cur = current();
    nav.innerHTML = SECTIONS.map(function (s) {
      return s.h ? '<h2>' + esc(s.h) + '</h2>' : '<a href="#' + s.id + '"' + (s.id === cur ? ' aria-current="page"' : '') + '>' + esc(s.label) + '</a>';
    }).join('');
  }
  function render() {
    paintNav();
    var v = { key: viewKey, account: viewAccount, mine: viewMine, questions: viewQuestions, try: viewTry, prompts: viewPrompts, specialties: viewSpecialties, institution: viewInstitution, model: viewModel, sso: viewSso }[current()];
    v();
  }
  window.addEventListener('hashchange', function () { render(); window.scrollTo(0, 0); });
  window.addEventListener('beforeunload', function (e) { if (dirtyAny()) { e.preventDefault(); e.returnValue = ''; } });
  function dirtyAny() { return (ME && !same(DRAFT, ME.settings)) || (P && Object.keys(PD).some(function (k) { return !same(PD[k], promptOf(k).segments); })); }
  function head(title, text) { return '<div class="head"><h1>' + esc(title) + '</h1>' + (text ? '<p>' + text + '</p>' : '') + '</div>'; }
  function fail(e) { main.innerHTML = '<div class="card"><p class="err" role="alert">' + esc(e.message) + '</p></div>'; }

  /* Rule cards, shared by personal lines, subspecialty lines and prompts. */
  function lineHtml(path, text, on, opts) {
    opts = opts || {};
    return '<div class="line' + (on ? '' : ' off') + '" data-path="' + esc(path) + '">' +
      (opts.locked ? '<span class="lock" title="Code enforces this rule too: it cannot be switched off or reworded">Locked</span>'
        : '<label class="sw" title="' + (on ? 'On' : 'Off') + '"><input type="checkbox" data-act="toggle"' + (on ? ' checked' : '') + ' aria-label="Use this line"><i></i></label>') +
      '<span class="txt" data-edit="' + esc(path) + '">' + esc(text) + '</span>' +
      '<span class="tools">' +
        (opts.move ? '<button type="button" class="ib" data-act="up" title="Move up" aria-label="Move up"' + (opts.first ? ' disabled' : '') + '>↑</button><button type="button" class="ib" data-act="down" title="Move down" aria-label="Move down"' + (opts.last ? ' disabled' : '') + '>↓</button>' : '') +
        (opts.locked ? '' : '<button type="button" class="ib" data-act="edit" title="Edit" aria-label="Edit">✎</button><button type="button" class="ib" data-act="del" title="Remove" aria-label="Remove">✕</button>') +
      '</span></div>';
  }
  /* Click ✎: the line becomes editable; Enter or leaving it saves the text through commit(). */
  function startEdit(el, commit) {
    el.contentEditable = 'true'; el.focus();
    var r = document.createRange(); r.selectNodeContents(el); r.collapse(false);
    var s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
    function finish() { el.removeEventListener('blur', finish); el.contentEditable = 'false'; commit(el.textContent.replace(/\s+/g, ' ').trim()); }
    el.addEventListener('blur', finish);
    el.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey && !el.classList.contains('prose')) { e.preventDefault(); el.blur(); } if (e.key === 'Escape') { el.textContent = el.getAttribute('data-was') || el.textContent; el.blur(); } });
  }

  /* ---------------------------------------------------------------- model connections (connections.js) */
  function viewKey() {
    main.innerHTML = head('Model connections', 'HxSnap reads charts and writes histories with your own API key, from Anthropic or OpenAI, so what you run is billed to your own account with that provider.') +
      '<section class="card"><h2>Your connections</h2><p class="sub">One connection per provider; pick the one your runs use and the model it runs. HxSnap checks each key with its provider, keeps it encrypted and never shows it again: only its last 4 characters.</p><div id="keyCard"></div></section>' +
      '<section class="card"><h2>What it costs</h2><p class="sub">About $0.17 for a new history with Claude Sonnet 5.5 (measured on this demo); other models cost more or less in proportion to their providers’ prices. A rewrite or a question costs less, and opening a history that is already written costs nothing. The figures here are estimates from the tokens each call used.</p></section>' +
      '<section class="card"><h2>Which model</h2><p class="sub">HxSnap’s instructions were tuned and tested on Claude Sonnet 5.5. Whatever model you pick, code checks every fact it writes against the record and a second pass reviews the history, so a model cannot add an uncited fact; a less tested one may leave more out.</p></section>';
    HxConnections.mount(document.getElementById('keyCard'), { api: api });
  }

  /* ---------------------------------------------------------------- your account */
  function viewAccount() {
    main.innerHTML = head('Your account', 'Signed in as <b>' + esc(U.name) + '</b> (' + esc(U.user) + '). Patients here are synthetic; HxSnap is a research prototype, not for clinical use.') +
      '<section class="card"><h2>What HxSnap keeps</h2><p class="sub">For an account you created here: your user name, name and email, a hash of your password (never the password itself), your Anthropic and OpenAI API keys encrypted, what you spent on them, your settings, and your own versions of the histories you changed with their activity log.</p>' +
        '<p><button type="button" class="btn" data-act="tour">Open the getting-started tour</button> <a class="btn" href="reset.html">Change your password</a></p></section>' +
      '<section class="card"><h2>Delete your account</h2><p class="sub">Removes your account and everything above, at once. It cannot be undone. The shared demo accounts and single sign-on users have no account here to delete.</p>' +
        '<form class="add" data-form="delete-account" style="flex-wrap:wrap"><label class="sr-only" for="delPass">Your password</label>' +
        '<input class="input" id="delPass" type="password" autocomplete="current-password" placeholder="Your password" style="max-width:260px" required>' +
        '<label style="display:flex;gap:6px;align-items:center;font-size:14px"><input type="checkbox" id="delSure"> I understand this cannot be undone</label>' +
        '<button class="btn" type="submit" style="color:var(--red)">Delete my account</button></form><p id="delMsg" class="err" role="alert" hidden></p></section>';
  }
  document.addEventListener('submit', function (ev) {
    if (!ev.target.matches || !ev.target.matches('[data-form="delete-account"]')) return;
    ev.preventDefault();
    var msg = document.getElementById('delMsg');
    if (!document.getElementById('delSure').checked) { msg.textContent = 'Tick the box to confirm first.'; msg.hidden = false; return; }
    var pass = document.getElementById('delPass').value;
    api('DELETE', '/api/auth/account', { password: pass }).then(function () {
      try { localStorage.removeItem('hxsnap.session'); } catch (e) { /* storage blocked */ }
      location.replace('login.html?why=deleted');
    }, function (e) { msg.textContent = e.message; msg.hidden = false; });
  });
  document.addEventListener('click', function (ev) {
    if (ev.target.closest && ev.target.closest('[data-act="tour"]')) location.href = 'index.html?tour=1#home';
  });

  /* ---------------------------------------------------------------- your settings */
  var ME = null, DRAFT = null, WORK = null;
  function loadMe() { return ME ? Promise.resolve(ME) : api('GET', '/api/me/settings').then(function (j) { ME = j; DRAFT = clone(j.settings); return j; }); }

  var STYLE = [
    ['length', 'Length', [['terse', 'Terse · about 15 words'], ['standard', 'Standard · 15 to 30'], ['detailed', 'Detailed · up to 40']]],
    ['lead', 'Lead with', [['indication', 'What bears on the question'], ['oncologic', 'Oncologic history'], ['surgical', 'Surgical history']]],
    ['kidney', 'Kidney function', [['default', 'Only when asked'], ['contrast', 'Contrast exams'], ['always', 'Always']]],
    ['social', 'Social history', [['relevant', 'When it bears on the exam'], ['always', 'Always']]]
  ];
  /* The same lines worker/src/specialties.ts styleLines() writes. */
  function styleLines(s) {
    var out = [];
    if (s.length === 'terse') out.push('Keep the history very short: about 15 words, never more than 25.');
    if (s.length === 'detailed') out.push('The history may run up to 40 words when the facts warrant it.');
    if (s.lead === 'oncologic') out.push('Lead with the oncologic history: diagnoses, stage, treatments and their dates.');
    if (s.lead === 'surgical') out.push('Lead with the surgical history: operations and their dates.');
    if (s.kidney === 'contrast') out.push('For an exam with IV contrast, include the latest kidney function (eGFR or creatinine) with its date.');
    if (s.kidney === 'always') out.push('Include the latest kidney function (eGFR or creatinine) with its date.');
    if (s.social === 'always') out.push('Include tobacco, alcohol and drug use whenever the records give them.');
    return out;
  }
  function saveBarMine() {
    if (same(DRAFT, ME.settings)) return '';
    return '<div class="savebar" role="region" aria-label="Unsaved changes"><span>Unsaved changes</span><span class="sp"></span>' +
      '<button type="button" class="btn" data-act="mine-discard">Discard</button><button type="button" class="btn primary" data-act="mine-save">Save</button></div>';
  }
  function viewMine() {
    loadMe().then(function () {
      var specs = ME.specialties, s = DRAFT;
      var mineLines = styleLines(s.style).concat(s.lines.filter(function (l) { return l.on; }).map(function (l) { return l.text; }));
      main.innerHTML = head('Subspecialty and style', 'How HxSnap writes histories for you. Your choices apply when you open or re-run a study in HxSnap, rewrite a history, or press <i>Read the chart</i> in the widget. The history written automatically when an order arrives uses the department’s settings.') +
        '<section class="card"><h2>Subspecialty</h2><p class="sub">Sets your quick questions, and shows your subspecialty’s standards.</p><div class="grid" role="radiogroup" aria-label="Subspecialty">' +
          '<label class="opt"><input type="radio" name="spec" value=""' + (!s.specialty ? ' checked' : '') + '><b>General</b><small>No subspecialty</small></label>' +
          specs.map(function (x) { return '<label class="opt"><input type="radio" name="spec" value="' + esc(x.key) + '"' + (s.specialty === x.key ? ' checked' : '') + '><b>' + esc(x.name) + '</b><small>' + esc(x.covers) + '</small></label>'; }).join('') +
        '</div></section>' +
        '<section class="card"><h2>Writing style</h2><p class="sub">Each choice becomes a line of guidance. Guidance changes what is chosen and put first, never the checks: every fact is still verified against the record.</p>' +
          STYLE.map(function (row) {
            return '<div class="seg-row"><span>' + esc(row[1]) + '</span><div class="seg" role="radiogroup" aria-label="' + esc(row[1]) + '">' + row[2].map(function (o) {
              return '<label><input type="radio" name="st-' + row[0] + '" value="' + o[0] + '"' + (s.style[row[0]] === o[0] ? ' checked' : '') + '>' + esc(o[1]) + '</label>';
            }).join('') + '</div></div>';
          }).join('') +
          '<div class="becomes">The model is told' + (mineLines.length ? ':<ul>' + mineLines.map(function (l) { return '<li>' + esc(l) + '</li>'; }).join('') + '</ul>' : ' nothing extra: the department’s defaults apply.') + '</div>' +
        '</section>' +
        '<section class="card"><h2>Your guidance</h2><p class="sub">Lines of your own, in plain words. Switch one off to keep it for later.</p><div class="lines">' +
          (s.lines.length ? s.lines.map(function (l, i) { return lineHtml('mine.' + i, l.text, l.on); }).join('') : '<p class="muted small">None yet. Example: “For a head CT, give the date of any prior craniotomy.”</p>') +
          '</div><form class="add" data-form="mine-add"><label class="sr-only" for="mineNew">New guidance line</label><input class="input" id="mineNew" maxlength="300" placeholder="Add a line of guidance…"' + (s.lines.length >= 10 ? ' disabled' : '') + '><button class="btn" type="submit"' + (s.lines.length >= 10 ? ' disabled' : '') + '>Add</button></form></section>' +
        specialtyNote(specs, s.specialty) + saveBarMine();
    }).catch(fail);
  }
  function specialtyNote(specs, key) {
    var sp = specs.filter(function (x) { return x.key === key; })[0];
    if (!sp) return '';
    var on = sp.lines.filter(function (l) { return l.on; });
    return '<section class="card"><h2>' + esc(sp.name) + ' standards</h2><p class="sub">Shared by every radiologist in the subspecialty, for every ' + esc(sp.covers.toLowerCase()) + ' study, whoever reads it. <a href="#specialties">Edit</a></p>' +
      (on.length ? '<ul>' + on.map(function (l) { return '<li>' + esc(l.text) + '</li>'; }).join('') + '</ul>' : '<p class="muted small">None switched on.</p>') + '</section>';
  }

  function defaultQuestions(key) {
    var sp = ME.specialties.filter(function (x) { return x.key === key; })[0];
    return sp ? sp.questions : ['Oncologic history?', 'Surgical history?', 'Any implanted device?'];
  }
  function viewQuestions() {
    loadMe().then(function () {
      var own = DRAFT.questions !== null, list = own ? DRAFT.questions : defaultQuestions(DRAFT.specialty);
      var sp = ME.specialties.filter(function (x) { return x.key === DRAFT.specialty; })[0];
      main.innerHTML = head('Quick questions', 'The buttons beside <i>Ask</i> in the workspace and under <i>Ask the chart</i> in the widget. Each asks about the open study; the answer comes only from facts HxSnap verified, with its sources.') +
        '<section class="card"><h2>Your buttons</h2><p class="sub">' + (own ? 'Your own list.' : 'The ' + esc(sp ? sp.name : 'general') + ' defaults. Change one to make the list your own.') + '</p>' +
          '<div class="chips">' + list.map(function (q, i) { return '<span class="chip">' + esc(q) + '<button type="button" data-act="q-del" data-i="' + i + '" aria-label="Remove ' + esc(q) + '">✕</button></span>'; }).join('') + '</div>' +
          '<form class="add" data-form="q-add"><label class="sr-only" for="qNew">New question</label><input class="input" id="qNew" maxlength="80" placeholder="Add a question, e.g. “Prior hardware?”"' + (list.length >= 8 ? ' disabled' : '') + '><button class="btn" type="submit"' + (list.length >= 8 ? ' disabled' : '') + '>Add</button></form>' +
          (own ? '<p style="margin-top:12px"><button type="button" class="btn quiet" data-act="q-reset">Use the subspecialty’s defaults</button></p>' : '') +
          '<p class="muted small" style="margin-top:10px">Up to 8 questions, 80 characters each.</p>' +
        '</section>' + saveBarMine();
    }).catch(fail);
  }
  function ownQuestions() { if (DRAFT.questions === null) DRAFT.questions = defaultQuestions(DRAFT.specialty).slice(); return DRAFT.questions; }

  /* ---------------------------------------------------------------- see it on a study */
  function loadWork() { return WORK ? Promise.resolve(WORK) : api('GET', '/api/worklist').then(function (j) { WORK = j.orders; return WORK; }); }
  function studySelect(id, chosen) {
    var ready = WORK.filter(function (o) { return /ready|sent/i.test(o.status || ''); });
    var list = ready.length ? ready : WORK;
    return '<label class="sr-only" for="' + id + '">Study</label><select class="input" id="' + id + '" style="max-width:420px">' + list.map(function (o) {
      return '<option value="' + esc(o.acc) + '"' + (o.acc === chosen ? ' selected' : '') + '>' + esc(o.acc + ' · ' + o.exam + ' · ' + (o.patient && o.patient.name || '')) + '</option>';
    }).join('') + '</select>';
  }
  var TRY = { acc: null, preview: null, result: null, busy: false, err: '' };
  function layerOf(line) {
    if (/^For this study: /.test(line)) return ['This study', line.replace(/^For this study: /, '')];
    if (/^Radiologist's preference: /.test(line)) return ['You', line.replace(/^Radiologist's preference: /, '')];
    if (/^Standing preference: /.test(line)) return ['Institution', line.replace(/^Standing preference: /, '')];
    var m = /^(.+?) standard: (.*)$/.exec(line);
    return m ? [m[1], m[2]] : ['', line];
  }
  function guidanceList(lines) {
    if (!lines.length) return '<p class="muted small">No extra guidance: the prompts alone.</p>';
    return '<table><thead><tr><th style="width:150px">From</th><th>Guidance</th></tr></thead><tbody>' + lines.map(function (l) { var x = layerOf(l); return '<tr><td><span class="tag' + (x[0] === 'You' ? '' : x[0] === 'Institution' ? ' orange' : ' green') + '">' + esc(x[0]) + '</span></td><td>' + esc(x[1]) + '</td></tr>'; }).join('') + '</tbody></table>';
  }
  function resultHtml(r) {
    if (!r) return '';
    var d = r.draft;
    return '<div class="two" style="margin-top:14px"><div class="hx"><h3>Current history</h3>' + (r.current ? esc(r.current) : '<span class="muted">None yet</span>') + '</div>' +
      '<div class="hx mine"><h3>With these settings · ' + d.words + ' words</h3>' + (d.text ? esc(d.text) : '') +
      (d.problem ? '<p class="err" style="margin-top:6px">Code check: ' + esc(d.problem) + '</p>' : '<p class="ok small" style="margin-top:6px">Every date and number is in a cited fact.</p>') + '</div></div>' +
      '<p class="muted small" style="margin-top:8px">A preview from this study’s verified facts: not sent anywhere, and without the review pass a real run adds.</p>';
  }
  function viewTry() {
    Promise.all([loadMe(), loadWork()]).then(function () {
      if (!TRY.acc) { var r = WORK.filter(function (o) { return /ready|sent/i.test(o.status || ''); })[0]; TRY.acc = (r || WORK[0] || {}).acc; }
      main.innerHTML = head('See it on a study', 'What the model is told for a study with your settings, and the history your saved settings would give.') +
        '<section class="card"><h2>Study</h2><div class="row" style="margin-top:8px">' + studySelect('tryAcc', TRY.acc) +
          '<button type="button" class="btn" data-act="preview">Show the guidance</button>' +
          '<button type="button" class="btn primary" data-act="try"' + (TRY.busy ? ' disabled' : '') + '>' + (TRY.busy ? 'Writing…' : 'Try my settings') + '</button></div>' +
          '<p class="muted small" style="margin-top:8px">Try writes one history from the facts HxSnap already verified for the study: one model call, counted in the daily budget.' + (!same(DRAFT, ME.settings) ? ' <b>Save your changes first: it uses saved settings.</b>' : '') + '</p>' +
          (TRY.err ? '<p class="err" role="alert" style="margin-top:8px">' + esc(TRY.err) + '</p>' : '') +
          (TRY.preview ? '<h2 style="margin-top:16px">What the model is told</h2><p class="sub">Every layer, in order, for ' + esc(TRY.preview.exam) + '. Then the History prompt' + (TRY.preview.edited ? ' (edited by an administrator)' : '') + '.</p>' + guidanceList(TRY.preview.guidance) : '') +
          resultHtml(TRY.result) +
        '</section>';
    }).catch(fail);
  }

  /* ---------------------------------------------------------------- prompts (admin) */
  var P = null, PK = 'history', PD = {}, PV = {}, PT = { acc: null, result: null, busy: false, err: '' };
  function promptOf(k) { return P.prompts.filter(function (p) { return p.key === k; })[0]; }
  function loadPrompts() { return P ? Promise.resolve(P) : api('GET', '/api/prompts').then(function (j) { P = j; PD = {}; return j; }); }
  function draftOf(k) { if (!PD[k]) PD[k] = clone(promptOf(k).segments); return PD[k]; }
  function viewPrompts() {
    Promise.all([loadPrompts(), loadWork()]).then(function () {
      var p = promptOf(PK), segs = draftOf(PK), locked = p.locked, changed = !same(segs, p.segments);
      var rules = segs.map(function (s, i) { return s.kind === 'rule' ? i : -1; }).filter(function (i) { return i >= 0; });
      var body = '';
      segs.forEach(function (s, i) {
        if (s.kind === 'text') {
          if (!s.text.trim()) return;
          body += '<div class="prose-wrap"><div class="prose" data-edit="p.' + i + '">' + esc(s.text) + '</div><button type="button" class="ib" data-act="edit" data-path="p.' + i + '" title="Edit this text" aria-label="Edit this text">✎</button></div>';
        } else {
          var isLocked = locked.indexOf(s.text) >= 0;
          body += lineHtml('p.' + i, s.text, s.on, { locked: isLocked, move: true, first: i === rules[0], last: i === rules[rules.length - 1] });
        }
        var nxt = segs[i + 1];
        if (s.kind === 'rule' && (!nxt || nxt.kind === 'text')) body += '<p style="margin:6px 0 4px"><button type="button" class="btn quiet" data-act="p-add" data-i="' + i + '">+ Add a rule here</button></p>';
      });
      var on = segs.filter(function (s) { return s.kind === 'rule' && s.on; }).length;
      if (!PT.acc && WORK.length) { var r = WORK.filter(function (o) { return /ready|sent/i.test(o.status || ''); })[0]; PT.acc = (r || WORK[0]).acc; }
      main.innerHTML = head('Prompts', 'The instructions each model call starts from, one rule per card. Switch a rule off, reword it, move it or add one; every save is a version you can go back to. Locked rules are also enforced by code.') +
        '<div class="tabs" role="tablist">' + P.prompts.map(function (x) { return '<button type="button" role="tab" data-act="p-tab" data-k="' + x.key + '" aria-selected="' + (x.key === PK) + '">' + esc(x.name) + (x.edited ? ' ·  edited' : '') + '</button>'; }).join('') + '</div>' +
        '<section class="card"><div class="status">' + esc(p.about) + '</div><div class="status">' +
          (p.edited ? '<span class="tag">Edited</span> by ' + esc(p.version.by || 'someone') + ', ' + esc(when(p.version.t)) + (p.version.note ? ' · “' + esc(p.version.note) + '”' : '') : '<span class="tag green">Built-in</span> prompt version ' + esc(P.promptVersion)) +
          (p.stale ? ' <span class="tag orange" title="HxSnap’s own prompt changed after this edit was made. Runs use the built-in prompt until this edit is saved again.">Built-in changed: save again to use this edit</span>' : '') +
          ' · ' + on + ' rules on</div>' + body + '</section>' +
        '<section class="card"><h2>Try on a study</h2><p class="sub">' + (PK === 'history' ? 'Writes one history from a study’s verified facts with this draft, beside the current one. One model call.' : 'Trying shows History prompt edits; this prompt takes effect on the next run.') + '</p>' +
          (PK === 'history' ? '<div class="row">' + studySelect('ptAcc', PT.acc) + '<button type="button" class="btn primary" data-act="p-try"' + (PT.busy ? ' disabled' : '') + '>' + (PT.busy ? 'Writing…' : 'Try this draft') + '</button></div>' + (PT.err ? '<p class="err" style="margin-top:8px">' + esc(PT.err) + '</p>' : '') + resultHtml(PT.result) : '') +
        '</section>' +
        '<section class="card"><h2>Versions</h2><p class="sub">Newest first. Reverting saves a new version with the earlier content.</p><div id="pVersions"><p class="muted small">Loading…</p></div>' +
          (p.edited ? '<p style="margin-top:12px"><button type="button" class="btn danger" data-act="p-reset">Reset to built-in</button></p>' : '') + '</section>' +
        (changed ? '<div class="savebar" role="region" aria-label="Unsaved prompt changes"><span>Unsaved changes to ' + esc(p.name) + '</span><span class="sp"></span><label class="sr-only" for="pNote">Note</label><input class="input" id="pNote" maxlength="200" placeholder="What changed (optional)"><button type="button" class="btn" data-act="p-discard">Discard</button><button type="button" class="btn primary" data-act="p-save">Save version</button></div>' : '');
      api('GET', '/api/prompts/' + PK + '/versions').then(function (j) {
        var el = document.getElementById('pVersions'); if (!el) return;
        el.innerHTML = j.versions.length ? '<ul class="versions">' + j.versions.map(function (v, n) {
          return '<li><span><b>v' + v.id + '</b> · ' + esc(when(v.t)) + ' · ' + esc(v.by || '') + ' · ' + (v.builtin ? 'built-in' : v.rules + ' rules') + (v.note ? ' · “' + esc(v.note) + '”' : '') + '</span>' + (n ? '<button type="button" class="btn quiet" data-act="p-revert" data-id="' + v.id + '">Revert to this</button>' : '<span class="tag">In use</span>') + '</li>';
        }).join('') + '</ul>' : '<p class="muted small">No edits yet: the built-in prompt is in use.</p>';
      }).catch(function () {});
    }).catch(fail);
  }

  /* ---------------------------------------------------------------- subspecialty standards (any radiologist) */
  var SP = null, SD = {}, SOPEN = {};
  function loadSpecs() { return SP ? Promise.resolve(SP) : api('GET', '/api/specialties').then(function (j) { SP = j.specialties; SD = {}; SP.forEach(function (s) { SD[s.key] = { lines: clone(s.lines), questions: clone(s.questions) }; }); return SP; }); }
  function viewSpecialties() {
    loadSpecs().then(function () {
      main.innerHTML = head('Subspecialty standards', 'Shared by the radiologists of each subspecialty: guidance for every study it covers, whoever reads it, and the quick questions its radiologists start with. A change applies to everyone’s histories, so agree it with your colleagues. Suggested lines ship switched off, so histories change only when someone turns one on.') +
        SP.map(function (s) {
          var d = SD[s.key], changed = !same(d, { lines: s.lines, questions: s.questions }), on = d.lines.filter(function (l) { return l.on; }).length;
          return '<details class="acc" data-key="' + s.key + '"' + (SOPEN[s.key] ? ' open' : '') + '><summary><b>' + esc(s.name) + '</b><span class="muted small">' + esc(s.covers) + '</span><span class="sp"></span>' +
            (on ? '<span class="tag">' + on + ' on</span>' : '<span class="tag orange">Off</span>') + (s.edited ? ' <span class="tag green">Edited</span>' : '') + '</summary><div>' +
            '<h3 class="small muted" style="margin:6px 0">Guidance lines</h3><div class="lines">' + d.lines.map(function (l, i) { return lineHtml('s.' + s.key + '.' + i, l.text, l.on); }).join('') + '</div>' +
            '<form class="add" data-form="s-add" data-key="' + s.key + '"><input class="input" maxlength="300" placeholder="Add a guidance line…" aria-label="New guidance line for ' + esc(s.name) + '"><button class="btn" type="submit">Add</button></form>' +
            '<h3 class="small muted" style="margin:14px 0 6px">Default quick questions</h3><div class="chips">' + d.questions.map(function (q, i) { return '<span class="chip">' + esc(q) + '<button type="button" data-act="sq-del" data-key="' + s.key + '" data-i="' + i + '" aria-label="Remove ' + esc(q) + '">✕</button></span>'; }).join('') + '</div>' +
            '<form class="add" data-form="sq-add" data-key="' + s.key + '"><input class="input" maxlength="80" placeholder="Add a question…" aria-label="New question for ' + esc(s.name) + '"' + (d.questions.length >= 8 ? ' disabled' : '') + '><button class="btn" type="submit"' + (d.questions.length >= 8 ? ' disabled' : '') + '>Add</button></form>' +
            '<div class="row" style="margin-top:14px"><button type="button" class="btn primary" data-act="s-save" data-key="' + s.key + '"' + (changed ? '' : ' disabled') + '>Save</button>' +
            (changed ? '<button type="button" class="btn" data-act="s-discard" data-key="' + s.key + '">Discard</button>' : '') +
            (s.edited ? '<button type="button" class="btn quiet" data-act="s-reset" data-key="' + s.key + '">Back to the suggestions</button>' : '') + '</div></div></details>';
        }).join('');
    }).catch(fail);
  }

  /* ---------------------------------------------------------------- institution guidance (admin) */
  function viewInstitution() {
    api('GET', '/api/preferences').then(function (j) {
      var names = j.profiles || {};
      main.innerHTML = head('Institution guidance', 'Standing preferences for every run: all exams, or one exam profile. They steer what is chosen, never the checks.') +
        '<section class="card"><div class="lines">' + (j.preferences.length ? j.preferences.map(function (p) {
          return '<div class="line"><span class="tag' + (p.scope === 'all' ? '' : ' green') + '" style="flex:none;margin-top:3px">' + esc(p.scope === 'all' ? 'All exams' : names[p.scope] || p.scope) + '</span><span class="txt">' + esc(p.text) + '</span><span class="muted small" style="flex:none;margin-top:4px">' + esc(p.by || '') + '</span><span class="tools"><button type="button" class="ib" data-act="pref-del" data-id="' + p.id + '" aria-label="Remove">✕</button></span></div>';
        }).join('') : '<p class="muted small">None yet.</p>') + '</div>' +
        '<form class="add" data-form="pref-add"><label class="sr-only" for="prefScope">Applies to</label><select class="input" id="prefScope" style="max-width:220px"><option value="all">All exams</option>' +
          Object.keys(names).map(function (k) { return '<option value="' + esc(k) + '">' + esc(names[k]) + '</option>'; }).join('') + '</select>' +
          '<label class="sr-only" for="prefText">Preference</label><input class="input" id="prefText" maxlength="300" placeholder="e.g. Give the side of every operation"><button class="btn" type="submit">Add</button></form></section>';
    }).catch(fail);
  }

  /* ---------------------------------------------------------------- model and budget (admin) */
  var MD = null;
  function viewModel() {
    Promise.all([api('GET', '/api/settings'), api('GET', '/api/budget')]).then(function (r) {
      var s = r[0], b = r[1];
      if (!MD) MD = clone(s.model);
      var pct = b.cap ? Math.min(100, Math.round(b.spent / b.cap * 100)) : 0;
      main.innerHTML = head('Model and budget', 'Which model reads the chart and writes the history, and what the platform’s own key may spend in a day. Signed-in users pay with their own keys; the platform key is only for the simulated EHR’s own runs.') +
        '<section class="card"><h2>Today</h2><p class="sub">' + (b.cap ? '$' + b.spent.toFixed(2) + ' of the $' + b.cap.toFixed(2) + ' daily budget (' + esc(b.day) + ' UTC)' : 'No daily budget set (DAILY_BUDGET_USD).') + '</p>' +
          (b.cap ? '<div class="meter" role="img" aria-label="' + pct + '% of the daily budget used"><i style="width:' + pct + '%"></i></div><p class="muted small">Past the budget, runs are served from the cache and new ones wait for tomorrow. A local model costs nothing here.</p>' : '') + '</section>' +
        '<section class="card"><h2>Model</h2><p class="sub">Whichever runs, code checks every fact against the record and a second pass reviews the history.</p><div class="grid" style="grid-template-columns:1fr 1fr">' +
          '<label class="opt"><input type="radio" name="prov" value="anthropic"' + (MD.provider !== 'local' ? ' checked' : '') + '><b>Claude · ' + esc(s.claudeModel) + '</b><small>Through Anthropic’s API, or Amazon Bedrock and Google Vertex AI. Available under a Business Associate Agreement (HIPAA): confirm it covers your use.</small></label>' +
          '<label class="opt"><input type="radio" name="prov" value="local"' + (MD.provider === 'local' ? ' checked' : '') + '><b>Local model</b><small>On your own servers: nothing leaves your network. Any OpenAI-compatible server (vLLM, llama.cpp, Ollama, LM Studio).</small></label></div>' +
          '<div id="localBox"' + (MD.provider === 'local' ? '' : ' hidden') + ' style="margin-top:14px"><div class="two"><label class="field"><span>Server URL</span><input class="input" id="lmUrl" value="' + esc(MD.local.baseUrl) + '" placeholder="http://127.0.0.1:11434/v1"></label>' +
          '<label class="field"><span>Model</span><input class="input" id="lmModel" value="' + esc(MD.local.model) + '" placeholder="qwen3:32b"></label></div>' +
          '<div class="row"><button type="button" class="btn" data-act="lm-test">Test the server</button><span id="lmOut" class="muted small"></span></div></div>' +
          '<div class="row" style="margin-top:14px"><button type="button" class="btn primary" data-act="model-save">Save</button></div></section>' +
        '<details class="acc"><summary><b>Suggested local models</b><span class="sp"></span><span class="muted small">' + s.suggested.length + ' models</span></summary><div><table><thead><tr><th>Model</th><th>Size</th><th>Hardware</th><th>Speed</th></tr></thead><tbody>' +
          s.suggested.map(function (m) { return '<tr><td><b>' + esc(m.name) + '</b><br><span class="muted small">' + esc(m.maker) + '</span></td><td>' + esc(m.params) + '<br><span class="muted small">' + esc(m.memory) + '</span></td><td>' + esc(m.hardware) + '</td><td>' + esc(m.speed) + '<br><span class="muted small">' + esc(m.note) + '</span></td></tr>'; }).join('') +
        '</tbody></table></div></details>';
    }).catch(fail);
  }

  /* ---------------------------------------------------------------- sign-in and SSO (admin) */
  function viewSso() {
    api('GET', '/api/auth/config').then(function (c) {
      main.innerHTML = head('Sign-in and SSO', 'Everyone signs in before HxSnap shows a page or calls the model.') +
        '<section class="card"><h2>Accounts</h2><table><thead><tr><th>User</th><th>Role</th><th>Can</th></tr></thead><tbody>' +
          '<tr><td><code>rad</code></td><td>Radiologist</td><td>Read, ask, rewrite; their own settings and questions, and their subspecialty’s standards</td></tr>' +
          '<tr><td><code>admin</code></td><td>Administrator</td><td>All of that, and prompts, institution guidance, model and budget</td></tr></tbody></table>' +
          '<p class="muted small" style="margin-top:10px">' + (c.demoAccounts ? 'Both use the demo password. Set <code>RAD_PASSWORD</code> and <code>ADMIN_PASSWORD</code> as Worker secrets to change them.' : 'Passwords are set as Worker secrets.') + ' Sessions last 12 hours.</p></section>' +
        '<section class="card"><h2>Single sign-on</h2><p class="sub">OpenID Connect (authorization code with PKCE): Microsoft Entra ID, Okta, Google Workspace and most hospital identity providers.</p>' +
          '<div class="status">' + (c.sso.simulated ? '<span class="tag orange">Simulated</span> Demo Health System, an identity provider built into HxSnap for the demo' : '<span class="tag green">Connected</span> ' + esc(c.sso.name)) + '</div>' +
          '<p><button type="button" class="btn" data-act="sso-try">Sign in again with single sign-on</button></p>' +
          '<h3 class="small muted" style="margin:16px 0 6px">Connect your organization</h3><table><tbody>' +
            '<tr><td><code>OIDC_ISSUER</code></td><td>The provider’s issuer URL, e.g. <code>https://login.microsoftonline.com/&lt;tenant&gt;/v2.0</code></td></tr>' +
            '<tr><td><code>OIDC_CLIENT_ID</code>, <code>OIDC_CLIENT_SECRET</code></td><td>HxSnap’s registration with the provider (the secret as a Worker secret). Redirect URI: <code>' + esc((API || location.origin) + '/api/auth/sso/callback') + '</code></td></tr>' +
            '<tr><td><code>OIDC_ADMIN_GROUP</code> or <code>OIDC_ADMIN_EMAILS</code></td><td>Who signs in as an administrator; everyone else is a radiologist</td></tr>' +
            '<tr><td><code>OIDC_NAME</code></td><td>The button’s label, e.g. your organization’s name</td></tr></tbody></table></section>';
    }).catch(fail);
  }

  /* ---------------------------------------------------------------- events */
  function pathTarget(path) {
    var p = path.split('.');
    if (p[0] === 'mine') return { list: DRAFT.lines, i: +p[1], redraw: viewMine };
    if (p[0] === 's') return { list: SD[p[1]].lines, i: +p[2], redraw: viewSpecialties };
    if (p[0] === 'p') return { list: draftOf(PK), i: +p[1], redraw: viewPrompts };
    return null;
  }
  main.addEventListener('change', function (e) {
    var t = e.target;
    if (t.name === 'spec') { DRAFT.specialty = t.value || null; viewMine(); return; }
    if (/^st-/.test(t.name)) { DRAFT.style[t.name.slice(3)] = t.value; viewMine(); return; }
    if (t.name === 'prov') { MD.provider = t.value; document.getElementById('localBox').hidden = t.value !== 'local'; return; }
    if (t.id === 'tryAcc') { TRY.acc = t.value; TRY.preview = null; TRY.result = null; TRY.err = ''; viewTry(); return; }
    if (t.id === 'ptAcc') { PT.acc = t.value; PT.result = null; PT.err = ''; return; }
    if (t.getAttribute('data-act') === 'toggle') { var x = pathTarget(t.closest('[data-path]').getAttribute('data-path')); x.list[x.i].on = t.checked; x.redraw(); }
  });
  main.addEventListener('toggle', function (e) { var d = e.target; if (d.classList && d.classList.contains('acc') && d.getAttribute('data-key')) SOPEN[d.getAttribute('data-key')] = d.open; }, true);
  main.addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target, kind = f.getAttribute('data-form'), input = f.querySelector('input'), v = input && input.value.trim();
    if (kind === 'mine-add' && v) { DRAFT.lines.push({ text: v, on: true }); viewMine(); }
    if (kind === 'q-add' && v) { ownQuestions().push(v); viewQuestions(); }
    if (kind === 's-add' && v) { SD[f.getAttribute('data-key')].lines.push({ text: v, on: true }); viewSpecialties(); }
    if (kind === 'sq-add' && v) { SD[f.getAttribute('data-key')].questions.push(v); viewSpecialties(); }
    if (kind === 'pref-add') {
      var text = document.getElementById('prefText').value.trim(); if (!text) return;
      api('POST', '/api/preferences', { scope: document.getElementById('prefScope').value, text: text, by: U.name }).then(function () { toast('Added'); viewInstitution(); }).catch(function (er) { toast(er.message); });
    }
  });
  main.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]'); if (!b || b.disabled) return;
    var act = b.getAttribute('data-act'), row = b.closest('[data-path]'), x = row && pathTarget(row.getAttribute('data-path'));
    if (act === 'toggle') return;
    if (act === 'edit') {
      var path = b.getAttribute('data-path') || row.getAttribute('data-path'), el = main.querySelector('[data-edit="' + path + '"]'), t = pathTarget(path);
      el.setAttribute('data-was', el.textContent);
      startEdit(el, function (text) { if (text && text !== t.list[t.i].text) { t.list[t.i].text = t.list[t.i].kind === 'text' ? el.innerText.replace(/\n$/, '') : text; } t.redraw(); });
      return;
    }
    if (act === 'del' && x) { x.list.splice(x.i, 1); x.redraw(); return; }
    if ((act === 'up' || act === 'down') && x) { moveRule(x.list, x.i, act === 'up' ? -1 : 1); x.redraw(); return; }
    if (act === 'mine-discard') { DRAFT = clone(ME.settings); render(); return; }
    if (act === 'mine-save') {
      b.disabled = true;
      api('PUT', '/api/me/settings', DRAFT).then(function (j) { ME = j; DRAFT = clone(j.settings); toast('Saved'); render(); }).catch(function (er) { b.disabled = false; toast(er.message); });
      return;
    }
    if (act === 'q-del') { ownQuestions().splice(+b.getAttribute('data-i'), 1); viewQuestions(); return; }
    if (act === 'q-reset') { DRAFT.questions = null; viewQuestions(); return; }
    if (act === 'preview') {
      api('GET', '/api/prompts/preview?acc=' + encodeURIComponent(document.getElementById('tryAcc').value)).then(function (j) { TRY.preview = j; TRY.err = ''; viewTry(); }).catch(function (er) { TRY.err = er.message; viewTry(); });
      return;
    }
    if (act === 'try') {
      TRY.acc = document.getElementById('tryAcc').value; TRY.busy = true; TRY.err = ''; viewTry();
      api('POST', '/api/prompts/try', { acc: TRY.acc }).then(function (j) { TRY.result = j; TRY.preview = TRY.preview || null; }, function (er) { TRY.err = er.message; })
        .then(function () { TRY.busy = false; if (current() === 'try') viewTry(); });
      return;
    }
    if (act === 'p-tab') { PK = b.getAttribute('data-k'); PT.result = null; PT.err = ''; viewPrompts(); return; }
    if (act === 'p-add') { var segs = draftOf(PK), at = +b.getAttribute('data-i') + 1; segs.splice(at, 0, { kind: 'rule', text: 'New rule', on: true }); viewPrompts(); var ne = main.querySelector('[data-edit="p.' + at + '"]'); if (ne) { var tt = pathTarget('p.' + at); ne.setAttribute('data-was', ne.textContent); startEdit(ne, function (text) { tt.list[tt.i].text = text || 'New rule'; viewPrompts(); }); document.execCommand && document.execCommand('selectAll', false, null); } return; }
    if (act === 'p-discard') { delete PD[PK]; viewPrompts(); return; }
    if (act === 'p-save') {
      b.disabled = true;
      api('PUT', '/api/prompts/' + PK, { segments: draftOf(PK), note: document.getElementById('pNote').value.trim() }).then(function (j) { P = j; delete PD[PK]; toast('Saved: the next run uses it'); viewPrompts(); }).catch(function (er) { b.disabled = false; toast(er.message); });
      return;
    }
    if (act === 'p-reset') { if (!confirm('Go back to the built-in ' + promptOf(PK).name + ' prompt? The current version stays in the list.')) return; api('POST', '/api/prompts/' + PK + '/reset').then(function (j) { P = j; delete PD[PK]; toast('Back to built-in'); viewPrompts(); }).catch(function (er) { toast(er.message); }); return; }
    if (act === 'p-revert') { api('POST', '/api/prompts/' + PK + '/revert', { id: +b.getAttribute('data-id') }).then(function (j) { P = j; delete PD[PK]; toast('Reverted'); viewPrompts(); }).catch(function (er) { toast(er.message); }); return; }
    if (act === 'p-try') {
      PT.acc = document.getElementById('ptAcc').value; PT.busy = true; PT.err = ''; viewPrompts();
      api('POST', '/api/prompts/try', { acc: PT.acc, key: PK, segments: draftOf(PK) }).then(function (j) { PT.result = j; }, function (er) { PT.err = er.message; })
        .then(function () { PT.busy = false; if (current() === 'prompts') viewPrompts(); });
      return;
    }
    if (act === 'sq-del') { SD[b.getAttribute('data-key')].questions.splice(+b.getAttribute('data-i'), 1); viewSpecialties(); return; }
    if (act === 's-discard') { var k0 = b.getAttribute('data-key'), s0 = SP.filter(function (s) { return s.key === k0; })[0]; SD[k0] = { lines: clone(s0.lines), questions: clone(s0.questions) }; viewSpecialties(); return; }
    if (act === 's-save' || act === 's-reset') {
      var k = b.getAttribute('data-key');
      api('PUT', '/api/specialties/' + k, act === 's-reset' ? { reset: true } : SD[k]).then(function (j) { SP = null; ME = null; return loadSpecs(); }).then(function () { toast('Saved'); viewSpecialties(); }).catch(function (er) { toast(er.message); });
      return;
    }
    if (act === 'pref-del') { api('DELETE', '/api/preferences/' + b.getAttribute('data-id')).then(function () { toast('Removed'); viewInstitution(); }).catch(function (er) { toast(er.message); }); return; }
    if (act === 'lm-test') {
      var out = document.getElementById('lmOut'); out.textContent = 'Testing…';
      api('POST', '/api/settings/test', { baseUrl: document.getElementById('lmUrl').value.trim(), model: document.getElementById('lmModel').value.trim() })
        .then(function (j) { out.textContent = j.tokensPerSec != null ? j.tokensPerSec + ' tokens/s · ' + j.models.length + ' models on the server' : j.models.length + ' models: ' + j.models.slice(0, 6).join(', '); }, function (er) { out.textContent = er.message; });
      return;
    }
    if (act === 'model-save') {
      var body = { provider: MD.provider, local: { baseUrl: (document.getElementById('lmUrl') || {}).value || '', model: (document.getElementById('lmModel') || {}).value || '' }, by: U.name };
      api('PUT', '/api/settings', body).then(function (j) { MD = clone(j.model); toast('Saved: the next run uses it'); }).catch(function (er) { toast(er.message); });
      return;
    }
    if (act === 'sso-try') {
      var back = location.origin + location.pathname.replace(/settings(\.html)?$/, 'login.html') + '?next=' + encodeURIComponent('settings.html#sso');
      location.href = API + '/api/auth/sso/start?next=' + encodeURIComponent(back);
    }
  });
  /* Rules move among rules only; text blocks stay put. */
  function moveRule(list, i, dir) {
    var j = i + dir;
    while (list[j] && list[j].kind === 'text') j += dir;
    if (!list[j]) return;
    var t = list[i]; list[i] = list[j]; list[j] = t;
  }

  render();
})();
