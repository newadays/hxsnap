/* Sign-in for every HxSnap page (the API side is worker/src/auth.ts).
   - HxAuth.guard() sends a visitor who has not signed in to login.html, and back afterwards.
   - The session token is kept in localStorage, so the workspace, the widget, the dictation page
     and the PACS (same site) share one sign-in, and sent as a Bearer token on every call to
     HxSnap's API: fetch is wrapped once here, so the pages call fetch as before.
   - A 401 from the API (expired or signed out elsewhere) returns to the sign-in page.
   Load after room.js (it gives the API's address). Pure helpers are tested in
   worker/test/authjs.spec.ts. */
(function (root) {
  'use strict';
  var KEY = 'hxsnap.session';

  /* Whether a URL is a call to HxSnap's API (and so gets the token). */
  function isApi(url, apiBase, origin) {
    var u;
    try { u = new URL(url, origin + '/'); } catch (e) { return false; }
    var base = apiBase ? new URL(apiBase).origin : origin;
    return u.origin === base && u.pathname.indexOf('/api/') === 0 && u.pathname.indexOf('/api/auth/login') !== 0;
  }
  /* Where to go after signing in: a page of this site only; the widget (the radiologist's view)
     unless the visitor was on its way somewhere. */
  function safeNext(next, loc) {
    if (!next) return 'widget.html';
    var u;
    try { u = new URL(next, loc.href); } catch (e) { return 'widget.html'; }
    if (u.origin !== loc.origin || /\/login(\.html)?$/.test(u.pathname)) return 'widget.html';
    return u.pathname + u.search + u.hash;
  }
  function valid(s, now) { return !!(s && s.token && s.user && s.expires > now); }

  var api = { isApi: isApi, safeNext: safeNext, valid: valid };
  if (typeof module === 'object' && module.exports) { module.exports = api; return; }

  var store = null;
  try { store = root.localStorage; } catch (e) { /* storage blocked: sign-in lasts this page */ }
  var memory = null;
  function read() {
    try { return JSON.parse((store && store.getItem(KEY)) || 'null') || memory; } catch (e) { return memory; }
  }
  function write(s) {
    memory = s;
    try { if (store) { if (s) store.setItem(KEY, JSON.stringify(s)); else store.removeItem(KEY); } } catch (e) { /* in memory only */ }
  }
  function session() { var s = read(); return valid(s, Date.now()) ? s : null; }
  var leaving = false;   // once: a second redirect would cancel the first
  function toLogin(why) {
    if (leaving) return;
    leaving = true;
    var here = location.pathname + location.search + location.hash;
    location.replace('login.html?next=' + encodeURIComponent(here) + (why ? '&why=' + encodeURIComponent(why) : ''));
  }

  var API = (root.HxRoom && root.HxRoom.api) || '';
  var realFetch = root.fetch.bind(root);
  root.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : input && input.url;
    if (!isApi(url, API, location.origin)) return realFetch(input, init);
    var s = session();
    if (s) {
      init = init || {};
      var headers = new Headers(init.headers || (typeof input !== 'string' && input.headers) || {});
      if (!headers.has('Authorization')) headers.set('Authorization', 'Bearer ' + s.token);
      init = Object.assign({}, init, { headers: headers });
    }
    // A 401 sends the page to sign in, also when the session ran out while it was open (then no
    // token went with the call): a page left open must not keep failing quietly.
    return realFetch(input, init).then(function (r) {
      if (r.status === 401 && !/\/api\/auth\//.test(url)) { write(null); toLogin('expired'); }
      return r;
    });
  };

  root.HxAuth = {
    session: session,
    user: function () { var s = session(); return s ? s.user : null; },
    isAdmin: function () { var s = session(); return !!(s && s.user.role === 'admin'); },
    save: function (s) { write(s); },
    /* For an <img>: it cannot send a header, so the token goes in the URL (scanned pages only). */
    img: function (url) { var s = session(); return s ? url + (url.indexOf('?') < 0 ? '?' : '&') + 't=' + encodeURIComponent(s.token) : url; },
    /* Call first on every page but login.html. role: 'admin' for administrator-only pages. */
    guard: function (role) {
      var s = session();
      if (!s) { toLogin(); return false; }
      if (role === 'admin' && s.user.role !== 'admin') { location.replace('settings.html'); return false; }
      // Signed out in another tab: leave too.
      root.addEventListener('storage', function (e) { if (e.key === KEY && !session()) toLogin(); });
      return true;
    },
    signOut: function () {
      var s = session();
      write(null);
      var done = function () { location.replace('login.html'); };
      if (!s) { done(); return; }
      realFetch(API + '/api/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + s.token } }).then(done, done);
    },
    safeNext: safeNext
  };
})(typeof window !== 'undefined' ? window : globalThis);
