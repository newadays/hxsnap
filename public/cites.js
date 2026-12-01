/* HxSnap: where a note's cited words are, for highlighting them in the source drawer.
   Pure functions with no DOM, so they can be tested on their own; app.js draws the marks. */
(function (root) {
  'use strict';

  /* A quote found as code checks it: the same words, whatever the case, punctuation or line breaks. */
  function quoteRe(q) {
    var w = String(q || '').match(/[A-Za-z0-9]+/g);
    if (!w || w.join('').length < 4) return null;
    return new RegExp(w.map(function (x) { return x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('[^A-Za-z0-9]+'), 'gi');
  }

  /* The marks to draw in a note's text for the briefing lines that cite it ({text, quote}).
     A quote of several pieces joined by "…" is found piece by piece; a line with no quote falls
     back to its name (its text before " · "). Passages that overlap become one mark carrying
     every line that cites it ({a, b, lines}), so each found line has a mark to jump to. */
  function marks(text, cites) {
    var spans = [], found = cites.map(function () { return false; });
    cites.forEach(function (c, i) {
      var parts = c.quote ? c.quote.split(/\s*(?:…|\.\.\.)\s*/) : [String(c.text).split(' · ')[0].trim()];
      parts.forEach(function (q) {
        var re = quoteRe(q), m;
        if (!re) return;
        while ((m = re.exec(text))) { spans.push({ a: m.index, b: m.index + m[0].length, i: i }); found[i] = true; }
      });
    });
    spans.sort(function (x, y) { return x.a - y.a || y.b - x.b; });
    var out = [];
    spans.forEach(function (sp) {
      var last = out[out.length - 1];
      if (last && sp.a < last.b) {
        last.b = Math.max(last.b, sp.b);
        if (last.lines.indexOf(sp.i) < 0) last.lines.push(sp.i);
      } else out.push({ a: sp.a, b: sp.b, lines: [sp.i] });
    });
    return { marks: out, found: found };
  }

  root.HxCites = { quoteRe: quoteRe, marks: marks };
})(typeof window !== 'undefined' ? window : globalThis);
