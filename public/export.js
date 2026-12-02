/* HxSnap export: the Clinical History in the two shapes a dictation system can take it.
   Pure functions with no DOM, so they can be tested on their own. The interface engine
   (ehr/interface/engine.mjs) and app.js send what they produce; powerscribe.html parses it.

   1. An HL7 v2.3 ORM^O01 order update. The history goes in OBX with value type CE and code H,
      which PowerScribe One maps to the History merge field (525); the indication goes in OBR-31
      (Reason For Study, 507). Each history OBX says it was drafted by AI in OBX-17 (Observation
      Method), so the receiving system and its audit can tell, without words added to the text
      the radiologist signs. See docs/integration/powerscribe-write-paths.md.
   2. A Dragon Copilot (radiologists) pre-draft report with one clinical_history section. Shape
      from docs/integration/dragon-copilot.md; not yet validated in Microsoft's sandbox.

   All patients are synthetic. Segments are joined with a carriage return, as HL7 requires. */
(function () {
  'use strict';

  var HISTORY_MAX = 400; // characters per History value (PowerScribe One HL7 specification)
  // OBX-17 Observation Method on each history OBX: metadata, never part of the History text.
  var AI_METHOD = 'AIDRAFT^Drafted by AI (HxSnap)^L';

  // Order of replacement matters: the escape character itself goes first.
  function escapeHl7(s) {
    return String(s == null ? '' : s)
      .replace(/\\/g, '\\E\\')
      .replace(/\|/g, '\\F\\')
      .replace(/\^/g, '\\S\\')
      .replace(/&/g, '\\T\\')
      .replace(/~/g, '\\R\\')
      .replace(/\r\n|\r|\n/g, '\\.br\\');
  }
  function unescapeHl7(s) {
    return String(s == null ? '' : s).replace(/\\(E|F|S|T|R|\.br)\\/g, function (_, c) {
      return { E: '\\', F: '|', S: '^', T: '&', R: '~', '.br': '\n' }[c];
    });
  }

  /** Splits text into pieces of at most max characters, at spaces where it can. */
  function chunks(text, max) {
    var out = [], rest = String(text || '').trim();
    while (rest.length > max) {
      var cut = rest.lastIndexOf(' ', max);
      if (cut <= 0) cut = max;
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
    return out;
  }

  // Demo procedure codes for the exam names in data.js. A real site uses its own (Epic EAP, CPT).
  var PROCEDURES = [
    [/^CT chest/i, 'CTCHESTC'],
    [/^CT abdomen and pelvis/i, 'CTAPC'],
    [/^MRI brain with and without/i, 'MRBRAINWWO'],
    [/^MRI brain without/i, 'MRBRAINWO'],
    [/^MRI pelvis \(prostate\)/i, 'MRPROSTWWO']
  ];
  function procedureCode(exam) {
    for (var i = 0; i < PROCEDURES.length; i++) if (PROCEDURES[i][0].test(exam)) return PROCEDURES[i][1];
    return String(exam || 'EXAM').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  }

  function pad(n, w) { n = String(n); while (n.length < (w || 2)) n = '0' + n; return n; }
  /** HL7 timestamp in local time: YYYYMMDDHHMMSS. */
  function ts(date) {
    var d = date instanceof Date ? date : new Date(date);
    return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  }

  /**
   * opts: { order: {acc, exam, indication}, patient: {mrn, given, family, birthDate, sex},
   *         history: string, now?: Date, controlId?: string }
   * Returns the message as one string, segments separated by \r.
   */
  function toOrm(opts) {
    var o = opts.order, p = opts.patient, now = opts.now || new Date();
    var history = String(opts.history || '').trim();
    if (!history) throw new Error('No Clinical History to send.');
    var code = procedureCode(o.exam), service = code + '^' + escapeHl7(o.exam);
    var sex = p.sex === 'female' ? 'F' : p.sex === 'male' ? 'M' : 'U';
    var obr = ['OBR', '1', '', escapeHl7(o.acc), service, '', '', ts(now)];
    while (obr.length < 31) obr.push('');
    obr.push(escapeHl7(o.indication || '')); // OBR-31 Reason For Study
    var segs = [
      ['MSH', '^~\\&', 'HXSNAP', 'HXSNAP', 'PSONE', 'HOSP', ts(now), '', 'ORM^O01', opts.controlId || 'HX' + ts(now), 'P', '2.3'].join('|'),
      ['PID', '1', '', escapeHl7(p.mrn), '', escapeHl7(p.family) + '^' + escapeHl7(p.given), '', String(p.birthDate || '').replace(/-/g, ''), sex].join('|'),
      ['ORC', 'SC', escapeHl7(o.acc), '', '', 'SC'].join('|'),
      obr.join('|')
    ];
    chunks(history, HISTORY_MAX).forEach(function (piece, i) {
      var obx = ['OBX', String(i + 1), 'CE', service, '', 'H^' + escapeHl7(piece)];
      while (obx.length < 17) obx.push('');
      obx.push(AI_METHOD); // OBX-17
      segs.push(obx.join('|'));
    });
    return segs.join('\r');
  }

  /** Splits one field into components and unescapes each. */
  function comps(field) { return String(field || '').split('^').map(unescapeHl7); }

  /**
   * Reads an ORM the way a dictation system fills its merge fields.
   * Returns { controlId, acc, mrn, patientName, birthDate, sex, procedureCode, exam,
   *           reasonForStudy, history, aiDrafted } or throws on a message it cannot read.
   * aiDrafted: a history OBX carries the AI-drafted method (OBX-17).
   */
  function parseOrm(message) {
    var segs = String(message || '').replace(/\r\n|\n/g, '\r').split('\r').filter(function (s) { return s.trim(); });
    if (!segs.length || segs[0].slice(0, 3) !== 'MSH') throw new Error('Not an HL7 message: it must start with MSH.');
    var out = { history: '' }, hist = [];
    segs.forEach(function (seg) {
      var f = seg.split('|'), type = f[0];
      // In MSH the separator itself is field 1, so MSH fields sit one place to the left.
      if (type === 'MSH') { out.messageType = f[8]; out.controlId = f[9]; }
      else if (type === 'PID') {
        var n = comps(f[5]);
        out.mrn = unescapeHl7(f[3]); out.patientName = [n[1], n[0]].filter(Boolean).join(' ');
        out.birthDate = (f[7] || '').replace(/^(\d{4})(\d{2})(\d{2}).*/, '$1-$2-$3'); out.sex = f[8] || '';
      }
      else if (type === 'ORC') { out.acc = out.acc || unescapeHl7(f[2]); }
      else if (type === 'OBR') {
        var s = comps(f[4]);
        out.acc = unescapeHl7(f[3]) || out.acc; out.procedureCode = s[0]; out.exam = s[1] || s[0];
        out.relevantClinicalInfo = unescapeHl7((f[13] || '').replace(/~/g, '\\.br\\'));
        out.reasonForStudy = unescapeHl7(f[31] || '');
      }
      else if (type === 'OBX' && f[2] === 'CE') {
        var v = comps(f[5]);
        if (v[0] === 'H') { hist.push(v[1] || ''); if (comps(f[17])[0] === 'AIDRAFT') out.aiDrafted = true; }
      }
    });
    if (!out.acc) throw new Error('The message has no accession number (OBR-3 or ORC-2).');
    if (out.messageType !== 'ORM^O01') throw new Error('Expected ORM^O01, got ' + (out.messageType || 'nothing') + '.');
    out.history = hist.join(' ');
    out.aiDrafted = !!out.aiDrafted;
    return out;
  }

  /** A synthetic DICOM Study Instance UID (2.25 root) derived from the accession, for the demo. */
  function demoStudyUid(acc) {
    var digits = String(acc).replace(/\D/g, '') || '0';
    return '2.25.' + digits.replace(/^0+/, '') + '0001';
  }

  /**
   * opts: { order: {acc}, history, studyUid?, identifier?, now?: Date, version? }
   * The body of POST .../draft-report-ai-results for a partnerInitiated tool. Checked against
   * Microsoft's draft-report-ingest-request-schema.json (dragon-copilot-extension-samples,
   * radiologists/partner-initiated). Names are camelCase; aiConfidence is required. HxSnap has
   * no probability to give, so it sends 1: the text is only sent after every date and number
   * in it was checked against its cited record.
   */
  function toDragonDraft(opts) {
    var history = String(opts.history || '').trim();
    if (!history) throw new Error('No Clinical History to send.');
    var now = opts.now || new Date(), version = opts.version || '0.1.0';
    return {
      manifestName: 'hxsnap',
      toolName: 'hxsnapClinicalHistory',
      version: version,
      draftReport: {
        identifier: opts.identifier || opts.order.acc + '-' + ts(now),
        imagingStudy: { accessionNumber: opts.order.acc, studyUid: opts.studyUid || demoStudyUid(opts.order.acc) },
        aiSystemInfo: { version: version },
        reportContent: {
          format: 'structured_report',
          structuredReport: {
            format: 'plain_text',
            sections: [{ name: 'clinical_history', content: history, aiGenerated: true, aiConfidence: 1, sectionOrder: 1 }]
          }
        }
      }
    };
  }

  (typeof window !== 'undefined' ? window : globalThis).HxExport = {
    HISTORY_MAX: HISTORY_MAX, escapeHl7: escapeHl7, unescapeHl7: unescapeHl7, chunks: chunks,
    procedureCode: procedureCode, ts: ts, AI_METHOD: AI_METHOD, toOrm: toOrm, parseOrm: parseOrm, toDragonDraft: toDragonDraft
  };
})();
