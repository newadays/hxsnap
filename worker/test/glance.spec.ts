/**
 * What a glance at a study shows (public/glance.js): Rewrite or Ask, the pinned safety lines and
 * conflicts, the lines the history cites, the status words, the worklist's search and keys.
 */
import { describe, expect, it } from 'vitest';
import '../../public/glance.js';

type Doc = { title: string; date: string; cited: boolean; scan?: { pages: number; quotePage: Record<string, number> } };
type Briefing = { sections: { key: string; items: { text?: string; lab?: string; flag?: boolean }[] }[]; discrepancies: { text: string }[] };
const G = (globalThis as unknown as {
	HxGlance: {
		route(t: string): 'ask' | 'rewrite';
		safety(b: Briefing | null): { items: { text?: string }[]; stale: { text?: string } | null };
		conflicts(b: Briefing | null): { text: string }[];
		lineText(it: { text?: string }, sf: { stale: { text?: string } | null }): string;
		used(refs: string[], b: Briefing): Record<string, boolean>;
		status(srv: string | undefined, local?: { running?: boolean; error?: boolean; ready?: boolean }): { text: string; cls: string };
		shortExam(n: string): string;
		matches(q: string, fields: string[]): boolean;
		shortcut(ev: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; inField?: boolean }): string | null;
		marks(m: { safety: { text: string; flag: boolean }[]; conflicts: number } | null): { conflicts: number } | null;
		docLabel(d: Doc | undefined, quote?: string, withDate?: boolean): string;
		sources(b: unknown, refs: string[] | null): { ref: string; quote: string }[];
		documents(b: unknown): { ref: string }[];
	};
}).HxGlance;

const B: Briefing = {
	sections: [
		{ key: 'history', items: [{ text: 'Lung adenocarcinoma' }, { text: 'Lobectomy 2021' }] },
		{ key: 'labs', items: [{ lab: 'eGFR', flag: true }, { lab: 'WBC', flag: true }] },
		{
			key: 'safety',
			items: [
				{ text: 'Kidney function for iodinated contrast: eGFR 8 on Nov 2, 2026 (low)', flag: true },
				{ text: 'Kidney function for iodinated contrast: eGFR 74 on Nov 2, 2026' },
				{ text: 'No allergies recorded, including contrast' },
				{ text: 'Intracranial aneurysm clip, right side, placed 2014 (model not documented; scanned screening form)' },
				{ text: 'Device on the coded device list: Cardiac pacemaker; check MRI safety', flag: true },
			],
		},
	],
	discrepancies: [{ text: 'Smoking: never vs 30 pack-years' }],
};

describe('Rewrite or Ask', () => {
	it('asks only when the text ends in a question mark', () => {
		expect(G.route('Any prior surgery?')).toBe('ask');
		expect(G.route('When was the lobectomy?  ')).toBe('ask');
		// The review's examples, which the old guess sent to Ask.
		for (const t of ['Do not mention the PSA', 'Have it lead with the surgery', 'Is too long, shorten it', 'Any prior surgery first']) expect(G.route(t)).toBe('rewrite');
		expect(G.route('')).toBe('rewrite');
	});
});

describe('safety lines and conflicts', () => {
	it('keeps every safety line for the technologist, and the conflicts apart', () => {
		const sf = G.safety(B);
		expect(sf.items.map((x) => x.text)).toContain('Intracranial aneurysm clip, right side, placed 2014 (model not documented; scanned screening form)');
		expect(sf.items).toHaveLength(5);
		expect(sf.stale).toBeNull();
		expect(G.conflicts(B).map((x) => x.text)).toEqual(['Smoking: never vs 30 pack-years']);
	});
	it('is empty before the briefing', () => {
		expect(G.safety(null)).toEqual({ items: [], stale: null });
		expect(G.conflicts(null)).toEqual([]);
	});
});

describe('lines the history cites', () => {
	it('maps fact ids to briefing lines as the API numbers them', () => {
		expect(G.used(['H2', 'S1', ' L1 ', 'D1'], B)).toEqual({ 'history:1': true, 'safety:0': true, 'labs:0': true, 'conflict:0': true });
	});
	it('skips the patient, the question, gaps and ids past the end', () => {
		expect(G.used(['P', 'Q', 'G1', 'H9', 'C1'], B)).toEqual({});
		expect(G.used([], B)).toEqual({});
	});
});

describe('status words', () => {
	it('uses one vocabulary', () => {
		expect(G.status('Agent running')).toEqual({ text: 'Reading chart', cls: 'run' });
		expect(G.status('History ready', { running: true }).text).toBe('Reading chart');
		expect(G.status('History ready')).toEqual({ text: 'Ready', cls: 'ready' });
		expect(G.status('Sent')).toEqual({ text: 'Sent', cls: 'ok' });
		expect(G.status('Not opened', { error: true })).toEqual({ text: 'Stopped', cls: 'err' });
		expect(G.status('Stopped').text).toBe('Stopped');
		// A run that stopped after an earlier history keeps that history: Ready, not Stopped.
		expect(G.status(undefined, { error: true, ready: true }).text).toBe('Ready');
		expect(G.status('Not opened').text).toBe('');
	});
});

describe('worklist', () => {
	it('shortens exam names', () => {
		expect(G.shortExam('CT abdomen and pelvis with IV contrast')).toBe('CT A/P w/ contrast');
		expect(G.shortExam('CT chest, abdomen and pelvis with IV contrast')).toBe('CT C/A/P w/ contrast');
		expect(G.shortExam('MRI brain with and without contrast')).toBe('MRI brain w/wo contrast');
		expect(G.shortExam('XR chest 2 views')).toBe('XR chest 2 views');
	});
	it('finds every word of the search in any field', () => {
		const f = ['ACC-260411', 'CT chest with IV contrast', 'Malignancy', 'Ana Lopez'];
		expect(G.matches('', f)).toBe(true);
		expect(G.matches('ct lopez', f)).toBe(true);
		expect(G.matches('260411', f)).toBe(true);
		expect(G.matches('mri lopez', f)).toBe(false);
	});
});

describe('keys', () => {
	it('acts only outside fields and without modifiers', () => {
		expect(G.shortcut({ key: '/' })).toBe('focus-steer');
		expect(G.shortcut({ key: 'j' })).toBe('next');
		expect(G.shortcut({ key: '3' })).toBe('chip');
		expect(G.shortcut({ key: 'c', inField: true })).toBeNull();
		expect(G.shortcut({ key: 'c', metaKey: true })).toBeNull();
		expect(G.shortcut({ key: 'x' })).toBeNull();
	});
});

describe('kidney lines', () => {
	const KIDNEY = { text: 'Kidney function for iodinated contrast: eGFR 38 on Dec 13, 2020 (borderline)', flag: true };
	const STALE = { text: 'eGFR is not current: the last result is 5 years old. Get a current value before iodinated contrast', flag: true };
	const b = (items: { text: string; flag: boolean }[]) => ({ sections: [{ key: 'safety', title: 'Safety', items }], discrepancies: [] }) as unknown as Briefing;

	it('shows an old eGFR as one line, its staleness folded in', () => {
		const sf = G.safety(b([KIDNEY, STALE, { text: 'Allergy: iodinated contrast', flag: true }]));
		expect(sf.items.map((f) => f.text)).toEqual([KIDNEY.text, 'Allergy: iodinated contrast']);
		expect(sf.stale).toBe(STALE);
		expect(G.lineText(sf.items[0], sf)).toBe('Kidney function for iodinated contrast: eGFR 38 on Dec 13, 2020 (borderline); not current, 5 years old. Get a current value before iodinated contrast');
		expect(G.lineText(sf.items[1], sf)).toBe('Allergy: iodinated contrast');
	});

	it('keeps the staleness line when there is no value line to fold it into', () => {
		const sf = G.safety(b([STALE]));
		expect(sf.stale).toBeNull();
		expect(sf.items).toEqual([STALE]);
	});
});

describe('worklist marks', () => {
	it('counts the conflicts only: safety lines are the technologist\'s', () => {
		const safety = (B.sections.find((s) => s.key === 'safety')!.items as { text: string; flag?: boolean }[]).map((i) => ({ text: i.text, flag: !!i.flag }));
		expect(G.marks({ safety, conflicts: 2 })).toEqual({ conflicts: 2 });
		expect(G.marks(null)).toBeNull();
	});
});

describe('citations', () => {
	const ED: Doc = { title: 'Emergency department note', date: '2026-11-27T08:31:00Z', cited: true };
	const SCAN: Doc = { title: 'Outside operative report', date: '2003-12-29', cited: true, scan: { pages: 2, quotePage: { 'laparoscopic appendectomy': 2 } } };
	const OLD: Doc = { title: 'Progress note', date: '2021-06-08', cited: false };
	const b = {
		sections: [
			{ key: 'history', items: [{ text: 'Prior PE', src: ['DocumentReference/ed'], quote: 'hx PE 2020' }] },
			{ key: 'procedures', items: [{ text: 'Appendectomy', src: ['DocumentReference/scan', 'Procedure/x'], quote: 'Findings … laparoscopic appendectomy' }] },
		],
		discrepancies: [],
		docs: { 'DocumentReference/ed': ED, 'DocumentReference/scan': SCAN, 'DocumentReference/old': OLD },
	};

	it('names a note by its kind and date, and a scan by the page its quote is on', () => {
		expect(G.docLabel(ED)).toBe('ED note · Nov 27, 2026');
		expect(G.docLabel(SCAN, 'Findings … laparoscopic appendectomy')).toBe('Scan p.2 · Outside operative report');
		expect(G.docLabel(SCAN, 'not on any page', true)).toBe('Scan · Outside operative report · Dec 29, 2003');
		expect(G.docLabel(undefined)).toBe('Note'); // a briefing from before the docs map
	});

	it('lists the documents the history stands on, newest first, and every document read', () => {
		expect(G.sources(b, ['P', 'H1', 'R1', 'Q']).map((x) => x.ref)).toEqual(['DocumentReference/ed', 'DocumentReference/scan']);
		expect(G.sources(b, ['P', 'R1']).map((x) => x.quote)).toEqual(['Findings … laparoscopic appendectomy']);
		expect(G.sources(b, null)).toEqual([]);
		expect(G.documents(b).map((x) => x.ref)).toEqual(['DocumentReference/ed', 'DocumentReference/old', 'DocumentReference/scan']);
	});
});
