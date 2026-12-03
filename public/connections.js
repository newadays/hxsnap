/* Model connections: the signed-in user's own Anthropic or OpenAI API keys, the model each runs,
   which one HxSnap uses for their runs, and what they spend (the API side is worker/src/keys.ts).
   Used by My settings (settings.html#key) and the welcome tour (onboarding.js).

   HxConnections.mount(el, { api: function (method, path, body) -> Promise of JSON, onChange: fn(state) })
   draws it into el. A key is read from its field once, sent to be checked with its provider and
   saved encrypted, and the field is cleared at once: it never comes back from the API, which
   shows only its last 4 characters. */
(function (root) {
  'use strict';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(n) { return '$' + (Number(n) || 0).toFixed(2); }
  function day(t) { return new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); }
  /* claude-sonnet-5-5 → Claude Sonnet 5.5; gpt-6.2-sol → GPT-6.2 Sol. */
  function modelName(id) {
    var c = /^claude-([a-z]+)-(\d+)-(\d+)(.*)$/.exec(id);
    if (c) return 'Claude ' + c[1].charAt(0).toUpperCase() + c[1].slice(1) + ' ' + c[2] + '.' + c[3] + (c[4] ? ' (' + c[4].replace(/^-/, '') + ')' : '');
    var g = /^gpt-([\d.]+)(.*)$/.exec(id);
    if (g) return 'GPT-' + g[1] + g[2].split('-').map(function (w) { return w ? ' ' + w.charAt(0).toUpperCase() + w.slice(1) : ''; }).join('');
    return id;
  }

  var CSS = '.hxc .conn{border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin:0 0 10px}' +
    '.hxc .conn-h{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.hxc .conn-h b{font-size:15px}.hxc .grow{flex:1}' +
    '.hxc .conn-b{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px;font-size:14px;color:var(--muted)}' +
    '.hxc .conn-b select{max-width:260px}' +
    '.hxc .new{border:1px dashed var(--line);border-radius:12px;padding:14px;margin:4px 0 10px}' +
    '.hxc .new .row2{display:flex;gap:8px;align-items:stretch}.hxc .new .row2 .input{flex:1;min-width:0}' +
    '.hxc .eye{min-width:44px}' +
    '.hxc .lbl{display:block;font-size:13px;font-weight:600;margin:10px 0 2px}.hxc .lbl small{font-weight:400;color:var(--muted)}' +
    '.hxc .note{font-size:12.5px;color:var(--muted);margin:6px 0 0}' +
    '.hxc .chk{display:flex;gap:8px;align-items:center;font-size:14px;margin:12px 0 0}' +
    '.hxc .acts{display:flex;gap:8px;margin-top:12px;flex-wrap:wrap}' +
    '.hxc .add{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}' +
    '.hxc .meter{height:8px;border-radius:999px;background:var(--sunk);overflow:hidden;margin:8px 0 4px}.hxc .meter i{display:block;height:100%;background:var(--blue)}';
  var styled = false;

  function mount(el, opts) {
    if (!styled) { var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st); styled = true; }
    el.classList.add('hxc');
    var api = opts.api, S = null, busy = false, msg = '', bad = false, armed = null, adding = false, showKey = false, models = {}, provider = null;

    function say(text, isBad) { msg = text || ''; bad = !!isBad; }
    function take(s) {
      S = s;
      if (!provider) provider = (S.providers.filter(function (p) { return !S.connections.some(function (c) { return c.provider === p.id; }); })[0] || S.providers[0]).id;
      if (!S.connections.length) adding = true;
      paint();
      if (opts.onChange) opts.onChange(S);
    }
    function load() { return api('GET', '/api/me/connections').then(take, function (e) { say(e.message, true); paint(); }); }
    function prov(id) { return S.providers.filter(function (p) { return p.id === id; })[0] || { name: id }; }

    function connHtml(c) {
      var using = S.active === c.provider, list = models[c.provider], dis = busy ? ' disabled' : '';
      var model = list
        ? '<label class="sr-only" for="hxcModel-' + c.provider + '">Model</label><select class="input" id="hxcModel-' + c.provider + '" data-model="' + c.provider + '"' + dis + '>' +
            list.map(function (id) { return '<option value="' + esc(id) + '"' + (id === c.model ? ' selected' : '') + '>' + esc(modelName(id)) + (id === S.tested ? ' (tested)' : id === prov(c.provider).recommended ? ' (recommended)' : '') + '</option>'; }).join('') + '</select>'
        : '<span title="' + esc(c.model) + '">' + esc(modelName(c.model)) + '</span><button type="button" class="btn small" data-models="' + c.provider + '"' + dis + '>Change model</button>';
      return '<div class="conn"><div class="conn-h"><b>' + esc(c.name) + '</b>' +
        (using ? '<span class="tag green">Used for your runs</span>' : '<button type="button" class="btn small" data-use="' + c.provider + '"' + dis + '>Use this one</button>') +
        '<span class="grow"></span><button type="button" class="btn small" data-remove="' + c.provider + '"' + dis + '>' + (armed === c.provider ? 'Remove this connection?' : 'Remove') + '</button></div>' +
        '<div class="conn-b"><span>Key ending <code>' + esc(c.hint) + '</code>, added ' + esc(day(c.addedAt)) + '</span><span>·</span>' + model + '</div></div>';
    }

    function newHtml() {
      var p = prov(provider), has = S.connections.some(function (c) { return c.provider === provider; }), dis = busy ? ' disabled' : '';
      return '<form class="new" data-new novalidate>' +
        '<label class="lbl" for="hxcProv">Provider</label><select class="input" id="hxcProv"' + dis + '>' +
          S.providers.map(function (x) { return '<option value="' + esc(x.id) + '"' + (x.id === provider ? ' selected' : '') + '>' + esc(x.name) + '</option>'; }).join('') + '</select>' +
        '<label class="lbl" for="hxcKey">API key <small>(kept encrypted; only its last 4 characters are shown)</small></label>' +
        '<div class="row2"><input class="input" id="hxcKey" type="' + (showKey ? 'text' : 'password') + '" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="' + esc(p.placeholder || '') + '"' + dis + '>' +
          '<button type="button" class="btn eye" data-eye aria-pressed="' + showKey + '" aria-label="' + (showKey ? 'Hide the key' : 'Show the key') + '" title="' + (showKey ? 'Hide' : 'Show') + '">' + (showKey ? 'Hide' : 'Show') + '</button></div>' +
        '<p class="note">Get one in the <a href="' + esc(p.console || '#') + '" target="_blank" rel="noopener">' + esc(p.name) + ' console</a>; your account needs billing set up or credits. ' +
          (provider === 'anthropic' ? 'HxSnap was tuned and tested on Claude Sonnet 5.5.' : 'Other models go through the same fact checks as Claude Sonnet 5.5, the one HxSnap was tuned and tested on, but are less tested.') + '</p>' +
        '<label class="chk"><input type="checkbox" id="hxcUse"' + (!S.active || S.active === provider ? ' checked' : '') + dis + '> Use this connection for my runs</label>' +
        '<div class="acts"><button class="btn primary" type="submit"' + dis + '>' + (busy ? 'Checking the key…' : has ? 'Replace the key' : 'Create connection') + '</button>' +
          (S.connections.length ? '<button class="btn" type="button" data-cancel' + dis + '>Cancel</button>' : '') + '</div></form>';
    }

    function paint() {
      if (!S) { el.innerHTML = msg ? '<p class="err" role="alert">' + esc(msg) + '</p>' : '<p class="muted small">Loading…</p>'; return; }
      var html = '';
      if (!S.canStore) html += '<p class="err">This server cannot keep API keys yet: its administrator needs to set KEY_ENCRYPTION_KEY.</p>';
      if (!S.connections.length) html += '<div class="status"><span class="tag orange">No model connected</span><span>Histories already written are shown; new ones need a connection.</span></div>';
      html += S.connections.map(connHtml).join('');
      html += adding ? newHtml() : '<p><button type="button" class="btn" data-add' + (busy ? ' disabled' : '') + '>New connection</button></p>';
      if (msg) html += '<p class="' + (bad ? 'err' : 'muted small') + '" role="' + (bad ? 'alert' : 'status') + '">' + esc(msg) + '</p>';
      if (S.connections.length) {
        var pct = S.cap ? Math.min(100, Math.round(S.spentToday / S.cap * 100)) : 0, dis = busy ? ' disabled' : '';
        html += '<h3 class="small muted" style="margin:18px 0 6px">Spent on your connections (estimates)</h3>' +
          '<p class="sub">' + money(S.spentToday) + ' today (' + esc(S.day) + ' UTC) · ' + money(S.spentMonth) + ' this month' + (S.cap ? ' · daily cap ' + money(S.cap) : '') + '</p>' +
          (S.cap ? '<div class="meter" role="img" aria-label="' + pct + '% of your daily cap used"><i style="width:' + pct + '%"></i></div>' : '') +
          '<form class="add" data-cap><label class="sr-only" for="hxcCap">Daily cap in dollars</label>' +
          '<input class="input" id="hxcCap" type="number" min="0.5" max="1000" step="0.5" inputmode="decimal" style="max-width:160px" placeholder="No cap" value="' + (S.cap ? esc(S.cap) : '') + '"' + dis + '>' +
          '<button class="btn" type="submit"' + dis + '>' + (S.cap ? 'Change the cap' : 'Set a daily cap') + '</button>' +
          (S.cap ? '<button class="btn" type="button" data-nocap' + dis + '>No cap</button>' : '') + '</form>' +
          '<p class="note">Past the cap, nothing new calls a model on your keys until the next day (UTC). Your provider’s console is the record of what you spent.</p>';
      }
      el.innerHTML = html;
    }

    function act(p, done, after) {
      busy = true; paint();
      return p.then(function (s) { busy = false; armed = null; say(done, false); if (after) after(s); take(s); }, function (e) { busy = false; say(e.message, true); paint(); });
    }

    el.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (ev.target.hasAttribute('data-new')) {
        var input = el.querySelector('#hxcKey'), key = input.value.trim(), use = el.querySelector('#hxcUse').checked;
        input.value = '';
        if (!key) { say('Paste the API key first.', true); paint(); return; }
        var name = prov(provider).name;
        act(api('PUT', '/api/me/connections/' + provider, { key: key, use: use }), name + ' is connected: the key was checked with ' + name + '.', function (s) {
          if (s.models) models[s.models.provider] = s.models.ids;
          adding = false; showKey = false;
        });
      } else if (ev.target.hasAttribute('data-cap')) {
        var v = el.querySelector('#hxcCap').value;
        act(api('PUT', '/api/me/cap', { usd: v === '' ? null : Number(v) }), v === '' ? 'No daily cap.' : 'Daily cap saved.');
      }
    });
    el.addEventListener('change', function (ev) {
      var t = ev.target;
      if (t.id === 'hxcProv') { provider = t.value; paint(); var k = el.querySelector('#hxcKey'); if (k) k.focus(); }
      else if (t.hasAttribute && t.hasAttribute('data-model')) {
        act(api('PUT', '/api/me/connections/' + t.getAttribute('data-model') + '/model', { model: t.value }), modelName(t.value) + ' will write your new histories.');
      }
    });
    el.addEventListener('click', function (ev) {
      var t = ev.target.closest ? ev.target.closest('button') : null;
      if (!t || !el.contains(t)) return;
      if (t.hasAttribute('data-add')) { adding = true; say(''); paint(); var k = el.querySelector('#hxcKey'); if (k) k.focus(); }
      else if (t.hasAttribute('data-cancel')) { adding = false; showKey = false; say(''); paint(); }
      else if (t.hasAttribute('data-eye')) {
        var input = el.querySelector('#hxcKey'), typed = input ? input.value : '';
        showKey = !showKey; paint();
        var again = el.querySelector('#hxcKey'); again.value = typed; again.focus();
      } else if (t.hasAttribute('data-use')) {
        var p = t.getAttribute('data-use');
        act(api('PUT', '/api/me/connections/active', { provider: p }), prov(p).name + ' will write your new histories.');
      } else if (t.hasAttribute('data-models')) {
        var pm = t.getAttribute('data-models');
        busy = true; paint();
        api('GET', '/api/me/connections/' + pm + '/models').then(function (j) { busy = false; models[pm] = j.ids; say(''); paint(); var s = el.querySelector('#hxcModel-' + pm); if (s) s.focus(); }, function (e) { busy = false; say(e.message, true); paint(); });
      } else if (t.hasAttribute('data-remove')) {
        var pr = t.getAttribute('data-remove');
        // Two clicks: the first asks, the second removes (within 5 seconds).
        if (armed !== pr) { armed = pr; paint(); setTimeout(function () { if (armed === pr) { armed = null; paint(); } }, 5000); return; }
        delete models[pr];
        act(api('DELETE', '/api/me/connections/' + pr), 'Removed. HxSnap no longer has your ' + prov(pr).name + ' key.');
      } else if (t.hasAttribute('data-nocap')) {
        act(api('PUT', '/api/me/cap', { usd: null }), 'No daily cap.');
      }
    });

    paint();
    return { reload: load, ready: load() };
  }

  root.HxConnections = { mount: mount, modelName: modelName };
})(window);
