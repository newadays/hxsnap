/* Light (the default), dark, or the system's: the reader's choice, kept in this browser and shared
   by HxSnap's pages (a change in one window reaches the others). Load it in <head>, before the
   page draws, so a dark page never flashes light. The widget follows the system unless the
   reader chose light or dark (widget.html). */
(function (root) {
  'use strict';
  var KEY = 'hxsnap.theme';
  var media = root.matchMedia ? root.matchMedia('(prefers-color-scheme: dark)') : null;

  function get() {
    var t = null;
    try { t = root.localStorage.getItem(KEY); } catch (e) { /* storage blocked: the default */ }
    return t === 'dark' || t === 'system' ? t : 'light';
  }
  function isDark(t) { return t === 'dark' || (t === 'system' && !!media && media.matches); }
  function apply() {
    var dark = isDark(get());
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', dark ? '#101214' : '#F7F6F3');
  }
  function set(t) {
    try { root.localStorage.setItem(KEY, t); } catch (e) { /* this page only, then */ }
    apply();
  }

  apply();
  if (media && media.addEventListener) media.addEventListener('change', function () { if (get() === 'system') apply(); });
  root.addEventListener('storage', function (e) { if (e.key === KEY) apply(); });
  root.HxTheme = { get: get, set: set, KEY: KEY };
})(window);
