/* Shared by the account pages, signup.html, verify.html and reset.html (the API side is
   worker/src/auth.ts): calls to the API, messages, and Cloudflare Turnstile where the API asks for
   it. Load after room.js and auth.js. */
(function (root) {
  'use strict';
  var API = root.HxRoom.api;
  function $(id) { return document.getElementById(id); }

  /* POST to the API: the JSON answer, or an Error with the API's message (and .code). */
  function post(path, body) {
    return fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) { var e = new Error(j.message || 'HTTP ' + r.status); e.code = j.error; throw e; }
          return j;
        });
      }, function () { throw new Error('HxSnap’s API is not reachable right now.'); });
  }

  function show(el, text, kind) { el.textContent = text || ''; el.className = 'msg ' + (kind || 'err'); el.hidden = !text; }

  /* A link the API gave instead of sending an email: only on a developer's own machine. */
  function devLink(el, link) {
    if (!link) return;
    var a = document.createElement('a');
    a.href = link; a.textContent = 'Local development: open the link';
    el.appendChild(document.createTextNode(' ')); el.appendChild(a);
  }

  /* Cloudflare Turnstile, drawn into el when the API has a site key; token() is '' until it passes. */
  function bot(el) {
    var st = { id: null, token: '' };
    var ready = fetch(API + '/api/auth/config').then(function (r) { return r.json(); }).then(function (c) {
      if (!c.turnstileSiteKey) return;
      return new Promise(function (resolve) {
        root.hxTurnstileLoaded = function () {
          st.id = root.turnstile.render(el, {
            sitekey: c.turnstileSiteKey,
            callback: function (t) { st.token = t; },
            'expired-callback': function () { st.token = ''; }
          });
          resolve();
        };
        var s = document.createElement('script');
        s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=hxTurnstileLoaded&render=explicit';
        s.async = true;
        document.head.appendChild(s);
      });
    }).catch(function () {});
    return {
      ready: ready,
      token: function () { return st.token; },
      reset: function () { st.token = ''; if (st.id !== null && root.turnstile) root.turnstile.reset(st.id); }
    };
  }

  /* The token from an emailed link (#t=…), taken out of the address bar at once. */
  function linkToken() {
    var t = new URLSearchParams(location.hash.slice(1)).get('t');
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    return t;
  }

  root.HxAccount = { $: $, post: post, show: show, devLink: devLink, bot: bot, linkToken: linkToken };
})(window);
