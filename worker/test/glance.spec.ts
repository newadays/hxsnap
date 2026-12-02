/**
 * What a glance at a study shows (public/glance.js): Rewrite or Ask, the pinned safety lines and
 * conflicts, the lines the history cites, the status words, the worklist's search and keys.
 */
import { describe, expect, it } from 'vitest';
import '../../public/glance.js';

type Briefing = { sections: { key: string; items: { text?: string; lab?: string; flag?: boolean }[] }[]; discrepancies: { text: string }[] };
const G = (globalThis as unknown as {
	HxGlance: {
		route(t: string): 'ask' | 'rewrite';
		pinned(b: Briefing | null): { flags: { text?: string }[]; conflicts: { text: string }[]; checked: number };
		used(refs: string[], b: Briefing): Record<string, boolean>;
		status(srv: string | undefined, local?: { running?: boolean; error?: boolean; ready?: boolean }): { text: string; cls: string };
		shortExam(n: string): string;
		matches(q: string, fields: string[]): boolean;
		shortcut(ev: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; inField?: boolean }): string | null;
		feedbackNote(reasons: string[], note: string): string;
		marks(m: { safety: { text: string; flag: boolean }[]; conflicts: number } | null): { safety: number; conflicts: number } | null;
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

describe('pinned lines', () => {
	it('pins safety lines and conflicts, not abnormal labs or code\'s reassurance', () => {
		const p = G.pinned(B);
		// The clip came from a note: code never flags those, and it must still be pinned before MRI.
		expect(p.flags.map((x) => x.text)).toEqual([
			'Kidney function for iodinated contrast: eGFR 8 on Nov 2, 2026 (low)',
			'Intracranial aneurysm clip, right side, placed 2014 (model not documented; scanned screening form)',
			'Device on the coded device list: Cardiac pacemaker; check MRI safety',
		]);
		expect(p.conflicts.map((x) => x.text)).toEqual(['Smoking: never vs 30 pack-years']);
		expect(p.checked).toBe(5);
	});
	it('is empty, with nothing checked, before the briefing', () => {
		expect(G.pinned(null)).toEqual({ flags: [], conflicts: [], checked: 0 });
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

describe('feedback reasons', () => {
	it('sends the reasons, with the note when there is one', () => {
		expect(G.feedbackNote(['Wrong fact', 'Too long'], '')).toBe('Wrong fact; Too long');
		expect(G.feedbackNote(['Missing history'], ' prior CABG ')).toBe('Missing history: prior CABG');
		expect(G.feedbackNote([], 'just a note')).toBe('just a note');
		expect(G.feedbackNote(['Made up'], '')).toBe('');
	});
});

describe('worklist marks', () => {
	it('counts what the strip would pin, from the API\'s safety lines and conflicts', () => {
		const safety = (B.sections.find((s) => s.key === 'safety')!.items as { text: string; flag?: boolean }[]).map((i) => ({ text: i.text, flag: !!i.flag }));
		expect(G.marks({ safety, conflicts: 2 })).toEqual({ safety: 3, conflicts: 2 });
		expect(G.marks({ safety: [{ text: 'No allergies on the coded allergy list, including contrast', flag: false }], conflicts: 0 })).toEqual({ safety: 0, conflicts: 0 });
		expect(G.marks(null)).toBeNull();
	});
});
