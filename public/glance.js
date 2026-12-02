/* HxSnap: what a glance at a study must show, as pure functions with no DOM, tested in
   worker/test/glance.spec.ts. app.js (the workspace) and widget.html draw them.
   - route: whether the steering box's text asks the chart or rewrites the history.
   - pinned: the safety lines that need a look, and the conflicts, before anything else.
   - used: the briefing lines the history stands on (its fact_refs).
   - status: one word for where a study's history is, the same everywhere.
   - matches / shortExam: the worklist's search and its short exam names.
   - shortcut: what a key does in the workspace. */
(function (root) {
  'use strict';

  /* Enter asks only a question: text that ends in "?". Everything else rewrites. The two buttons
     say which one they do, so the radiologist never depends on this guess. */
  function route(text) { return /\?\s*$/.test(String(text || '')) ? 'ask' : 'rewrite'; }

  /* Safety lines and conflicts come first. Every safety line is pinned except code's own
     reassurance (an in-range eGFR, "no allergies / devices recorded"): the model puts a line from
     the notes in Safety only when it bears on this exam, and code does not flag those (an aneurysm
     clip on a scanned form, an allergy missing from the coded list), so a flag alone would miss
     them. Abnormal labs stay in Labs. checked: how many safety lines there were, so "nothing
     pinned" is not mistaken for "not checked yet". */
  var REASSURE = /^(Kidney function for \w+ contrast: eGFR |No allergies (recorded|on the coded)|No implanted devices (recorded|on the coded))/;
  function reassurance(it) { return !it.flag && REASSURE.test(String(it.text || '')); }
  function pinned(b) {
    var safety = [];
    ((b && b.sections) || []).forEach(function (s) { if (s.key === 'safety') safety = s.items || []; });
    return {
      flags: safety.filter(function (it) { return !reassurance(it); }),
      conflicts: ((b && b.discrepancies) || []).slice(),
      checked: safety.length
    };
  }

  /* Fact ids as the API numbers them (worker/src/agent.ts, briefingFacts): a section's prefix and
     the line's place in it, D for conflicts. */
  var PREFIX = { history: 'H', labs: 'L', pathology: 'C', procedures: 'R', medications: 'M', safety: 'S' };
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

  /* One-tap reasons for a thumbs-down; the note is optional once a reason is picked. */
  var REASONS = ['Wrong fact', 'Missing history', 'Not relevant', 'Too long'];
  function feedbackNote(reasons, note) {
    var r = (reasons || []).filter(function (x) { return REASONS.indexOf(x) > -1; }), n = String(note || '').trim();
    return r.length ? r.join('; ') + (n ? ': ' + n : '') : n;
  }

  /* A worklist row's marks from the API's {safety, conflicts}: how many lines would be pinned. */
  function marks(m) {
    if (!m) return null;
    var p = pinned({ sections: [{ key: 'safety', items: m.safety || [] }], discrepancies: new Array(m.conflicts || 0) });
    return { safety: p.flags.length, conflicts: m.conflicts || 0 };
  }

  root.HxGlance = { route: route, pinned: pinned, reassurance: reassurance, used: used, status: status, shortExam: shortExam, matches: matches, shortcut: shortcut, SHORTCUTS: SHORTCUTS, PREFIX: PREFIX, REASONS: REASONS, feedbackNote: feedbackNote, marks: marks };
})(typeof window !== 'undefined' ? window : globalThis);
