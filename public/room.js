/* The reading room this page belongs to: where HxSnap's API (and its FHIRcast hub) is, and
   which FHIRcast topic to join. Shared by the workspace, the dictation page, the widget and
   the simulated PACS, so they follow one another wherever they are served.
   - Served by the API itself (the simulated EHR, or wrangler dev with the pages): same origin,
     and one shared topic, hxsnap-reading-room.
   - On hxsnap.pages.dev (or a local static server on 8788): the API on its own origin, and a
     topic of this browser's own, kept in localStorage, so visitors do not drive one another's
     pages while this browser's tabs and windows stay together.
   ?topic= overrides the topic. Pure logic: tested in worker/test/room.spec.ts. */
(function (root) {
  'use strict';
  var PUBLIC_API = 'https://hxsnap-api.workhelio.workers.dev';
  var SHARED = 'hxsnap-reading-room', KEY = 'hxsnap.room';

  function apiBase(loc) {
    var h = loc.hostname;
    if (h === 'hxsnap.pages.dev' || /\.hxsnap\.pages\.dev$/.test(h)) return PUBLIC_API;
    if (/^(localhost|127\.0\.0\.1)$/.test(h) && loc.port === '8788') return 'http://localhost:8787';
    return '';
  }

  function topic(base, search, store, random) {
    var q = null;
    try { q = new URLSearchParams(search || '').get('topic'); } catch (e) { /* none */ }
    if (q && /^[A-Za-z0-9._~-]{1,80}$/.test(q)) return q;
    if (!base) return SHARED;
    var t = null;
    try { t = store && store.getItem(KEY); } catch (e) { /* storage blocked */ }
    if (!t || !/^room-[a-z0-9]{8,24}$/.test(t)) {
      t = 'room-' + random();
      try { if (store) store.setItem(KEY, t); } catch (e) { /* this page alone, then */ }
    }
    return t;
  }

  /* The subscriber's WebSocket. The API's own hub names its origin in the endpoint; the simulated
     EHR's hub is reached through this page's origin (and its reverse proxy). */
  function socketUrl(endpoint, base, loc) {
    if (base) return endpoint;
    return (loc.protocol === 'https:' ? 'wss://' : 'ws://') + loc.host + new URL(endpoint).pathname;
  }

  function random() {
    var a = new Uint8Array(8), s = '';
    (root.crypto || { getRandomValues: function (x) { for (var i = 0; i < x.length; i++) x[i] = Math.floor(Math.random() * 256); return x; } }).getRandomValues(a);
    for (var i = 0; i < a.length; i++) s += (a[i] % 36).toString(36);
    return s + Date.now().toString(36).slice(-4);
  }

  var api = typeof location !== 'undefined' ? apiBase(location) : '';
  var store = null;
  try { store = root.localStorage; } catch (e) { /* blocked */ }
  root.HxRoom = {
    apiBase: apiBase, topicFor: topic, socketUrl: socketUrl,
    api: api,
    topic: typeof location !== 'undefined' ? topic(api, location.search, store, random) : SHARED,
    hub: api + '/api/hub',
    topicOf: function (base) { return topic(base, typeof location !== 'undefined' ? location.search : '', store, random); },
    socket: function (endpoint, base) { return socketUrl(endpoint, base == null ? api : base, location); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
