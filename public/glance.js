/* HxSnap: what a glance at a study must show, as pure functions with no DOM, tested in
   worker/test/glance.spec.ts. app.js (the workspace) and widget.html draw them.
   - route: whether the steering box's text asks the chart or rewrites the history.
   - safety / conflicts: the technologist's safety lines (one kidney line), and the conflicts
     between records, pinned at the bottom.
   - used: the briefing lines the history stands on (its fact_refs).
   - status: one word for where a study's history is, the same everywhere.
   - matches / shortExam: the worklist's search and its short exam names.
   - shortcut: what a key does in the workspace. */
(function (root) {
  'use strict';

  /* Enter asks only a question: text that ends in "?". Everything else rewrites. The two buttons
     say which one they do, so the radiologist never depends on this guess. */
  function route(text) { return /\?\s*$/.test(String(text || '')) ? 'ask' : 'rewrite'; }

  /* Safety lines are a protocol sheet for the technologist before the scan (contrast, kidney
     function, MRI devices, sedation): the radiologist reads after it, so nothing there is pinned and
     Clinical context keeps them, folded. A device that bears on the read is in the history itself
     (the history rules). What is pinned, at the bottom, are the conflicts between records.
     Code writes two kidney lines when the only eGFR is old, its value and that it is not current:
     they are shown as one, the value line with the staleness after it (stale: the line folded in). */
  var KIDNEY = /^Kidney function for \w+ contrast: eGFR /, STALE = /^eGFR is not current: the last result is ([^.]+)\.\s*(.*)$/;
  function safety(b) {
    var items = [];
    ((b && b.sections) || []).forEach(function (s) { if (s.key === 'safety') items = s.items || []; });
    var kidney = items.filter(function (it) { return KIDNEY.test(String(it.text || '')); })[0];
    var stale = items.filter(function (it) { return STALE.test(String(it.text || '')); })[0];
    if (!kidney || !stale) stale = null;
    return { items: stale ? items.filter(function (it) { return it !== stale; }) : items.slice(), stale: stale };
  }
  function conflicts(b) { return ((b && b.discrepancies) || []).slice(); }
  /* A safety line's text as shown: the kidney value line carries the staleness folded into it. */
  function lineText(it, sf) {
    var t = String(it.text || '');
    if (!sf || !sf.stale || !KIDNEY.test(t)) return t;
    var m = STALE.exec(String(sf.stale.text || ''));
    return t + '; not current, ' + m[1] + '. ' + m[2];
  }

  /* Fact ids as the API numbers them (worker/src/agent.ts, briefingFacts): a section's prefix and
     the line's place in it, D for conflicts. */
  var PREFIX = { history: 'H', imaging: 'I', labs: 'L', pathology: 'C', procedures: 'R', medications: 'M', safety: 'S' };
  /* The lines a history cites, as "section:index" (zero-based) and "conflict:index" keys. Ids that
     name no line (P the patient, Q the question, G gaps, or a line no longer there) are skipped. */
  function used(refs, b) {
    var byId = {}, out = {};
    ((b && b.sections) || []).forEach(function (s) {
      var p = PREFIX[s.key]; if (!p) return;
      (s.items || []).forEach(function (_, i) { byId[p + (i + 1)] = s.key + ':' + i; });
    });
    ((b && b.discrepancies) || []).forEach(function (_, i) { byId['D' + (i + 1)] = 'conflict:' + i; });
    (refs || []).forEach(function (r) { var k = byId[String(r).trim()]; if (k) out[k] = true; });
    return out;
  }

  /* One vocabulary for a study's state: Reading chart, Ready, Sent, Stopped (or nothing yet).
     srv: the API's status; local: {running, error, ready} from the page. */
  function status(srv, local) {
    local = local || {};
    if (local.running || srv === 'Agent running') return { text: 'Reading chart', cls: 'run' };
    if (srv === 'Sent') return { text: 'Sent', cls: 'ok' };
    if (local.error && !local.ready) return { text: 'Stopped', cls: 'err' };
    if (srv === 'History ready' || local.ready) return { text: 'Ready', cls: 'ready' };
    if (srv === 'Stopped') return { text: 'Stopped', cls: 'err' };
    return { text: '', cls: '' };
  }

  /* Short exam names for a narrow worklist; the full name stays in the title and the strip. */
  var SHORT = [
    [/\babdomen and pelvis\b/gi, 'A/P'], [/\bchest, abdomen and pelvis\b/gi, 'C/A/P'],
    [/\bwith and without\b/gi, 'w/wo'], [/\bwithout\b/gi, 'wo'], [/\bwith\b/gi, 'w/'],
    [/\bIV contrast\b/gi, 'contrast'], [/\bangiography\b/gi, 'angio'], [/\bultrasound\b/gi, 'US']
  ];
  function shortExam(name) {
    var s = String(name || '');
    // The longer phrase first, so "chest, abdomen and pelvis" is not cut to "chest, A/P".
    s = s.replace(SHORT[1][0], SHORT[1][1]);
    SHORT.forEach(function (r, i) { if (i !== 1) s = s.replace(r[0], r[1]); });
    return s.replace(/\s+/g, ' ').trim();
  }

  /* The worklist's search: every word must appear in the accession, exam, indication or name. */
  function matches(query, fields) {
    var hay = (fields || []).join(' ').toLowerCase();
    return String(query || '').toLowerCase().split(/\s+/).filter(Boolean).every(function (w) { return hay.indexOf(w) > -1; });
  }

  /* Workspace keys. Ignored while a field has focus or a modifier is held, so typing never
     triggers them. Returns an action name, or null. */
  var KEYS = { '/': 'focus-steer', c: 'copy', j: 'next', k: 'prev', q: 'quotes', '?': 'help', '1': 'chip', '2': 'chip', '3': 'chip', '4': 'chip' };
  function shortcut(ev) {
    if (!ev || ev.ctrlKey || ev.metaKey || ev.altKey || ev.inField) return null;
    return KEYS[ev.key] || null;
  }
  var SHORTCUTS = [['/', 'Steer or ask'], ['c', 'Copy the history'], ['j / k', 'Next or previous study'], ['1 to 4', 'Quick chips'], ['q', 'Show or hide quotes'], ['?', 'This list'], ['Alt+D', 'Dictate'], ['Esc', 'Close']];


  /* A worklist row's marks from the API's {safety, conflicts}: the conflicts, which are pinned. */
  function marks(m) { return m ? { conflicts: m.conflicts || 0 } : null; }

  root.HxGlance = { route: route, safety: safety, conflicts: conflicts, lineText: lineText, used: used, status: status, shortExam: shortExam, matches: matches, shortcut: shortcut, SHORTCUTS: SHORTCUTS, PREFIX: PREFIX, marks: marks };
})(typeof window !== 'undefined' ? window : globalThis);
