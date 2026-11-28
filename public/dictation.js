/* HxSnap dictation: turns what the browser's speech recognition hears into report text.
   Pure functions with no DOM, so they can be tested on their own; app.js drives the microphone
   and the fields. Dictated text is only ever inserted at the cursor: nothing already in a field
   is replaced, and "delete that" removes only the dictation's own last insertion. */
(function (root) {
  'use strict';

  // Longest first, so "new paragraph" wins over a bare "new". No "colon": in a radiology report
  // that is usually the organ.
  var COMMANDS = [
    ['new paragraph', { type: 'break', text: '\n\n' }],
    ['new line', { type: 'break', text: '\n' }],
    ['question mark', { type: 'punct', text: '?' }],
    ['full stop', { type: 'punct', text: '.' }],
    ['period', { type: 'punct', text: '.' }],
    ['comma', { type: 'punct', text: ',' }],
    ['next field', { type: 'cmd', cmd: 'next' }],
    ['delete that', { type: 'cmd', cmd: 'undo' }],
    ['stop dictating', { type: 'cmd', cmd: 'stop' }]
  ];
  var PATTERN = new RegExp('\\b(' + COMMANDS.map(function (c) { return c[0].replace(' ', '\\s+'); }).join('|') + ')\\b', 'gi');

  /* One heard phrase as tokens: {type:'text'}, {type:'punct'}, {type:'break'} or {type:'cmd', cmd}. */
  function parse(transcript) {
    var out = [], last = 0, m, said = String(transcript || '');
    PATTERN.lastIndex = 0;
    while ((m = PATTERN.exec(said))) {
      var before = said.slice(last, m.index).trim();
      if (before) out.push({ type: 'text', text: before });
      var key = m[1].toLowerCase().replace(/\s+/g, ' ');
      for (var i = 0; i < COMMANDS.length; i++) {
        if (COMMANDS[i][0] === key) { var c = COMMANDS[i][1]; out.push({ type: c.type, text: c.text, cmd: c.cmd }); break; }
      }
      last = PATTERN.lastIndex;
    }
    var rest = said.slice(last).trim();
    if (rest) out.push({ type: 'text', text: rest });
    return out;
  }

  function sentenceStart(s) { return /^\s*$/.test(s) || /[.?!]\s*$/.test(s) || /\n\s*$/.test(s); }

  /* Mid-sentence: the text so far ends in a word or a comma. */
  function continuing(s) { return /[A-Za-z0-9,;]\s*$/.test(s); }

  /* Safari, and Chrome on phones, start every phrase with a capital, even one that carries on a
     sentence. Lowercase it there, but only for a plain capitalised word: "I", "MRI" and "T2" stay.
     A name at the start of such a phrase is lowercased too; that is the trade-off. */
  function decapitalise(text) {
    var m = /^([A-Z][a-z]*)(?![A-Za-z0-9])/.exec(text);
    if (!m || m[1] === 'I') return text;
    return text.charAt(0).toLowerCase() + text.slice(1);
  }

  /* Insert text tokens at the caret. Returns the new value, the new caret and the inserted
     chunk ({start, end, text}) so it can be removed again. Existing text is never changed. */
  function insert(value, caret, tokens) {
    value = String(value || '');
    caret = Math.max(0, Math.min(caret == null ? value.length : caret, value.length));
    var before = value.slice(0, caret), after = value.slice(caret), add = '';
    tokens.forEach(function (t) {
      var sofar = before + add;
      if (t.type === 'text') {
        var text = t.text.replace(/\s+/g, ' ').trim();
        if (!text) return;
        if (sentenceStart(sofar)) text = text.charAt(0).toUpperCase() + text.slice(1);
        else if (continuing(sofar)) text = decapitalise(text);
        var space = sofar.length && !/[\s(\[]$/.test(sofar) && !/^[.,:;?!)\]]/.test(text);
        add += (space ? ' ' : '') + text;
      } else if (t.type === 'punct' || t.type === 'break') {
        add = add.replace(/[ \t]+$/, '') + t.text;
      }
    });
    if (add && /^[A-Za-z0-9(]/.test(after) && !/\s$/.test(add)) add += ' ';
    return { value: before + add + after, caret: before.length + add.length, chunk: { start: before.length, end: before.length + add.length, text: add } };
  }

  /* Remove a chunk this dictation inserted, only if it is still there unchanged. */
  function remove(value, chunk) {
    value = String(value || '');
    if (!chunk || !chunk.text || value.slice(chunk.start, chunk.end) !== chunk.text) return null;
    return { value: value.slice(0, chunk.start) + value.slice(chunk.end), caret: chunk.start };
  }

  function words(text) { return (String(text || '').match(/[A-Za-z0-9]+/g) || []).length; }

  (typeof window !== 'undefined' ? window : globalThis).HxDictation = { parse: parse, insert: insert, remove: remove, words: words };
})();
