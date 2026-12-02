/**
 * The export functions in public/export.js: the Clinical History as an HL7 ORM^O01
 * (for PowerScribe One's History merge field) and as a Dragon Copilot pre-draft report, plus the
 * parser powerscribe.html uses to read the HL7 back. Synthetic patients only.
 */
import { describe, expect, it } from 'vitest';
import '../../public/export.js';

type Input = {
	order: { acc: string; exam: string; indication: string };
	patient: { mrn: string; given: string; family: string; birthDate: string; sex: string };
	history: string;
	now?: Date;
	controlId?: string;
};
type Parsed = {
	controlId: string;
	aiDrafted: boolean;
	acc: string;
	mrn: string;
	patientName: string;
	birthDate: string;
	sex: string;
	procedureCode: string;
	exam: string;
	reasonForStudy: string;
	history: string;
};
const X = (globalThis as unknown as {
	HxExport: {
		HISTORY_MAX: number;
		AI_METHOD: string;
		escapeHl7(s: string): string;
		unescapeHl7(s: string): string;
		chunks(s: string, max: number): string[];
		toOrm(i: Input): string;
		parseOrm(m: string): Parsed;
		toDragonDraft(i: Input & { studyUid?: string; identifier?: string }): any;
	};
}).HxExport;

const NOW = new Date(2026, 10, 30, 9, 5, 7);
const input = (history: string): Input => ({
	order: { acc: 'ACC-260432', exam: 'MRI brain without contrast', indication: 'Weakness' },
	patient: { mrn: 'SYN-0001', given: 'Jane', family: 'Doe', birthDate: '1960-01-02', sex: 'female' },
	history,
	now: NOW,
	controlId: 'HX0001',
});

describe('toOrm', () => {
	const msg = X.toOrm(input('66-year-old woman with prior stroke in May 2022. Evaluate for acute infarct.'));
	const segs = msg.split('\r');

	it('builds MSH, PID, ORC, OBR and OBX segments joined by carriage returns', () => {
		expect(segs.map((s) => s.slice(0, 3))).toEqual(['MSH', 'PID', 'ORC', 'OBR', 'OBX']);
		expect(msg).not.toContain('\n');
		expect(segs[0]).toBe('MSH|^~\\&|HXSNAP|HXSNAP|PSONE|HOSP|20261130090507||ORM^O01|HX0001|P|2.3');
		expect(segs[1]).toBe('PID|1||SYN-0001||Doe^Jane||19600102|F');
		expect(segs[2]).toBe('ORC|SC|ACC-260432|||SC');
	});

	it('puts the history in OBX as CE with code H, and the indication in OBR-31', () => {
		expect(segs[4]).toBe('OBX|1|CE|MRBRAINWO^MRI brain without contrast||H^66-year-old woman with prior stroke in May 2022. Evaluate for acute infarct.||||||||||||AIDRAFT^Drafted by AI (HxSnap)^L');
		const obr = segs[3].split('|');
		expect(obr[3]).toBe('ACC-260432');
		expect(obr[4]).toBe('MRBRAINWO^MRI brain without contrast');
		expect(obr[31]).toBe('Weakness');
	});

	it('marks the history as AI-drafted in OBX-17 only, never in the text', () => {
		const obx = segs[4].split('|');
		expect(obx[17]).toBe(X.AI_METHOD);
		const parsed = X.parseOrm(msg);
		expect(parsed.aiDrafted).toBe(true);
		expect(parsed.history).toBe('66-year-old woman with prior stroke in May 2022. Evaluate for acute infarct.');
		expect(parsed.history).not.toMatch(/AI|HxSnap/);
		// A message from another sender, without the method, is read as before.
		expect(X.parseOrm(msg.replace(/\|AIDRAFT\^[^\r]*/, '')).aiDrafted).toBe(false);
	});

	it('refuses an empty history', () => {
		expect(() => X.toOrm(input('   '))).toThrow(/No Clinical History to send/);
	});

	it('splits a history longer than 400 characters over several OBX segments, at spaces', () => {
		const long = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');
		const obx = X.toOrm(input(long)).split('\r').filter((s) => s.startsWith('OBX'));
		expect(obx.length).toBeGreaterThan(1);
		obx.forEach((s, i) => {
			expect(s.startsWith(`OBX|${i + 1}|CE|`)).toBe(true);
			expect(s.split('|')[5].slice(2).length).toBeLessThanOrEqual(X.HISTORY_MAX);
		});
		expect(X.parseOrm(X.toOrm(input(long))).history).toBe(long);
	});
});

describe('HL7 escaping', () => {
	it('escapes the delimiters and line breaks, and reverses exactly', () => {
		const s = 'a|b^c&d~e\\f\nline two';
		expect(X.escapeHl7(s)).toBe('a\\F\\b\\S\\c\\T\\d\\R\\e\\E\\f\\.br\\line two');
		expect(X.unescapeHl7(X.escapeHl7(s))).toBe(s);
	});

	it('keeps text that already looks like an escape sequence', () => {
		const s = 'literal \\F\\ here';
		expect(X.unescapeHl7(X.escapeHl7(s))).toBe(s);
	});
});

describe('parseOrm', () => {
	it('reads back what toOrm wrote, delimiters in the history included', () => {
		const history = 'Hx of A|B ^ C & D ~ E.\nSecond line.';
		const p = X.parseOrm(X.toOrm(input(history)));
		expect(p).toMatchObject({
			controlId: 'HX0001',
			acc: 'ACC-260432',
			mrn: 'SYN-0001',
			patientName: 'Jane Doe',
			birthDate: '1960-01-02',
			sex: 'F',
			procedureCode: 'MRBRAINWO',
			exam: 'MRI brain without contrast',
			reasonForStudy: 'Weakness',
			history,
		});
	});

	it('accepts line feeds between segments, as pasted text has', () => {
		const p = X.parseOrm(X.toOrm(input('Short history.')).replace(/\r/g, '\n'));
		expect(p.history).toBe('Short history.');
	});

	it('reads the example message in docs/integration/powerscribe-write-paths.md', () => {
		const doc = [
			'MSH|^~\\&|HXSNAP|HOSP|PSONE|HOSP|202611300900||ORM^O01|HX0001|P|2.3',
			'PID|1||MRN0001||DOE^JANE||19600101|F',
			'ORC|SC|ACC-260432||||SC',
			'OBR|1||ACC-260432|CTCAP^CT CHEST ABD PELVIS W|||20261130090000',
			'OBX|1|CE|CTCAP^CT CHEST ABD PELVIS W||H^Metastatic breast cancer on letrozole; new back pain.||',
		].join('\r');
		expect(X.parseOrm(doc)).toMatchObject({ acc: 'ACC-260432', exam: 'CT CHEST ABD PELVIS W', history: 'Metastatic breast cancer on letrozole; new back pain.' });
	});

	it('rejects text that is not an ORM', () => {
		expect(() => X.parseOrm('hello')).toThrow(/must start with MSH/);
		expect(() => X.parseOrm('MSH|^~\\&|A|B|C|D|20260101||ADT^A01|1|P|2.3\rOBR|1||ACC-1|X^Y')).toThrow(/Expected ORM\^O01/);
		expect(() => X.parseOrm('MSH|^~\\&|A|B|C|D|20260101||ORM^O01|1|P|2.3\rPID|1')).toThrow(/no accession/);
	});
});

describe('toDragonDraft', () => {
	it('builds a partnerInitiated draft with one clinical_history section, matched by accession', () => {
		const dc = X.toDragonDraft({ ...input('History text.'), studyUid: '2.25.1' });
		expect(dc).toEqual({
			manifestName: 'hxsnap',
			toolName: 'hxsnapClinicalHistory',
			version: '0.1.0',
			draftReport: {
				identifier: 'ACC-260432-20261130090507',
				imagingStudy: { accessionNumber: 'ACC-260432', studyUid: '2.25.1' },
				aiSystemInfo: { version: '0.1.0' },
				reportContent: {
					format: 'structured_report',
					structuredReport: { format: 'plain_text', sections: [{ name: 'clinical_history', content: 'History text.', aiGenerated: true, aiConfidence: 1, sectionOrder: 1 }] },
				},
			},
		});
	});

	it('makes a demo Study Instance UID under the 2.25 root when none is given', () => {
		expect(X.toDragonDraft(input('x')).draftReport.imagingStudy.studyUid).toMatch(/^2\.25\.\d+$/);
	});
});
