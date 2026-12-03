/* The "Your Claude API key" card: add, replace or remove the signed-in user's own key, and see and
   cap what it has spent. The API side is worker/src/keys.ts. Used by My settings, and meant for
   the onboarding popup too.

   HxKey.mount(el, { api: function (method, path, body) -> Promise of JSON, onChange: fn(state) })
   draws the card into el. The key is read from its field once, sent to be checked with Anthropic
   and saved encrypted, and the field is cleared at once: it never comes back from the API, which
   shows only its last 4 characters. */
(function (root) {
  'use strict';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(n) { return '$' + (Number(n) || 0).toFixed(2); }
  function day(t) { return new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); }

  function mount(el, opts) {
    var api = opts.api, state = null, busy = false, msg = '', bad = false, armed = null;

    function say(text, isBad) { msg = text; bad = !!isBad; }
    function load() {
      return api('GET', '/api/me/key').then(take, function (e) { state = null; say(e.message, true); paint(); });
    }
    function take(s) { state = s; paint(); if (opts.onChange) opts.onChange(s); }

    function paint() {
      if (!state) { el.innerHTML = msg ? '<p class="err" role="alert">' + esc(msg) + '</p>' : '<p class="muted small">Loading…</p>'; return; }
      var k = state.key, dis = busy ? ' disabled' : '';
      var html = '<div class="status">' + (k
        ? '<span class="tag green">Added</span><span>Key ending <code>' + esc(k.hint) + '</code>, added ' + esc(day(k.addedAt)) + '</span>'
        : '<span class="tag orange">No key yet</span><span>Histories already written are shown; new ones need your key.</span>') + '</div>';
      if (!state.canStore) html += '<p class="err">This server cannot keep API keys yet: its administrator needs to set KEY_ENCRYPTION_KEY.</p>';
      html += '<form class="add" data-key-form><label class="sr-only" for="hxKeyIn">Claude API key</label>' +
        '<input class="input" id="hxKeyIn" type="password" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="' + (k ? 'Paste a new key to replace it' : 'sk-ant-…') + '"' + dis + '>' +
        '<button class="btn primary" type="submit"' + dis + '>' + (busy ? 'Checking…' : k ? 'Replace' : 'Save') + '</button>' +
        (k ? '<button class="btn" type="button" data-key-remove' + dis + '>' + (armed === 'key' ? 'Remove the key?' : 'Remove') + '</button>' : '') + '</form>';
      if (msg) html += '<p class="' + (bad ? 'err' : 'muted small') + '" role="' + (bad ? 'alert' : 'status') + '">' + esc(msg) + '</p>';
      if (k) {
        var pct = state.cap ? Math.min(100, Math.round(state.spentToday / state.cap * 100)) : 0;
        html += '<h3 class="small muted" style="margin:18px 0 6px">Spent on your key (estimates)</h3>' +
          '<p class="sub">' + money(state.spentToday) + ' today (' + esc(state.day) + ' UTC) · ' + money(state.spentMonth) + ' this month' +
          (state.cap ? ' · daily cap ' + money(state.cap) : '') + '</p>' +
          (state.cap ? '<div class="meter" role="img" aria-label="' + pct + '% of your daily cap used"><i style="width:' + pct + '%"></i></div>' : '') +
          '<form class="add" data-cap-form><label class="sr-only" for="hxCapIn">Daily cap in dollars</label>' +
          '<input class="input" id="hxCapIn" type="number" min="0.5" max="1000" step="0.5" inputmode="decimal" style="max-width:160px" placeholder="No cap" value="' + (state.cap ? esc(state.cap) : '') + '"' + dis + '>' +
          '<button class="btn" type="submit"' + dis + '>' + (state.cap ? 'Change the cap' : 'Set a daily cap') + '</button>' +
          (state.cap ? '<button class="btn" type="button" data-cap-clear' + dis + '>No cap</button>' : '') + '</form>' +
          '<p class="muted small">Past the cap, nothing new calls the model on your key until the next day (UTC). Your Anthropic Console is the record of what you spent.</p>';
      }
      el.innerHTML = html;
    }

    function act(p, done) {
      busy = true; paint();
      p.then(function (s) { busy = false; armed = null; say(done, false); take(s); }, function (e) { busy = false; say(e.message, true); paint(); });
    }

    el.addEventListener('submit', function (ev) {
      if (ev.target.hasAttribute('data-key-form')) {
        ev.preventDefault();
        var input = el.querySelector('#hxKeyIn'), key = input.value.trim();
        input.value = '';
        if (!key) { say('Paste your key first.', true); paint(); return; }
        act(api('PUT', '/api/me/key', { key: key }), 'Saved. Anthropic accepted the key.');
      } else if (ev.target.hasAttribute('data-cap-form')) {
        ev.preventDefault();
        var v = el.querySelector('#hxCapIn').value;
        act(api('PUT', '/api/me/key/cap', { usd: v === '' ? null : Number(v) }), v === '' ? 'No daily cap.' : 'Daily cap saved.');
      }
    });
    el.addEventListener('click', function (ev) {
      var t = ev.target;
      if (t.hasAttribute && t.hasAttribute('data-key-remove')) {
        // Two clicks: the first asks, the second removes (within 5 seconds).
        if (armed !== 'key') { armed = 'key'; paint(); setTimeout(function () { if (armed === 'key') { armed = null; paint(); } }, 5000); return; }
        act(api('DELETE', '/api/me/key'), 'Removed. HxSnap no longer has your key.');
      } else if (t.hasAttribute && t.hasAttribute('data-cap-clear')) {
        act(api('PUT', '/api/me/key/cap', { usd: null }), 'No daily cap.');
      }
    });

    paint();
    return { reload: load, ready: load() };
  }

  root.HxKey = { mount: mount };
})(window);
