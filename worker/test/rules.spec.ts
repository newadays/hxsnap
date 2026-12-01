/**
 * The code-side clinical rules and the date and number checker, on small hand-built charts.
 * Step 6 adds one test per rule on the cohort patients where each rule fires.
 */
import { describe, expect, it } from 'vitest';
import { PROFILES, getOrder } from '../src/config';
import type { CompactRecord } from '../src/ehr';
import { type Chart, ageOn, checks, fmt, labSection, NO_ALLERGIES, NO_DEVICES, technique, ageSex } from '../src/rules';
import { evidenceFrom, evidenceIn, nameUnsupported, sentences, unsupported } from '../src/verify';

let n = 0;
const rec = (type: string, display: string, date: string, extra: Partial<CompactRecord> = {}): CompactRecord => ({
	ref: `${type}/00000000-0000-0000-0000-${String(++n).padStart(12, '0')}`,
	date,
	display,
	code: '',
	system: '',
	...extra,
});
const lab = (name: string, date: string, value: number, unit = 'mL/min/1.73 m²') => rec('Observation', name, date, { value, unit, category: 'laboratory' });
const chart = (over: Partial<Chart> = {}): Chart => ({
	conditions: [],
	procedures: [],
	medications: [],
	encounters: [],
	labs: {},
	allergies: [],
	devices: [],
	...over,
});

const ABD = getOrder('ACC-260420')!; // CT abdomen and pelvis, iodinated contrast
const PROSTATE = getOrder('ACC-260422')!; // MRI pelvis, gadolinium
const CHEST = getOrder('ACC-260411')!; // CT chest, oncology
const NEURO = getOrder('ACC-260418')!; // MRI brain, no contrast
const run = (order: typeof ABD, c: Chart) => checks(order, PROFILES[order.profile], c, labSection(PROFILES[order.profile], c).items);

describe('labs', () => {
	it('keeps the first result of each day, trends the last four days and flags the latest', () => {
		const c = chart({
			labs: {
				eGFR: [
					lab('eGFR', '2026-06-01', 28),
					lab('eGFR', '2026-06-01', 29),
					lab('eGFR', '2025-06-01', 50),
					lab('eGFR', '2024-06-01', 61),
					lab('eGFR', '2023-06-01', 70),
					lab('eGFR', '2022-06-01', 80),
				],
			},
		});
		const { items } = labSection(PROFILES.abd_pain, c);
		const egfr = items.find((i) => i.lab === 'eGFR')!;
		expect(egfr.trend).toEqual([
			['2023-06-01', 70],
			['2024-06-01', 61],
			['2025-06-01', 50],
			['2026-06-01', 28],
		]);
		expect([egfr.last, egfr.flagCode, egfr.flag]).toEqual([28, 'L', true]);
	});

	it('falls back to the latest result when nothing is inside the lookback', () => {
		const { items } = labSection(PROFILES.neuro, chart({ labs: { 'LDL cholesterol': [lab('LDL cholesterol', '2010-01-01', 130, 'mg/dL')] } }));
		expect(items[0]).toMatchObject({ lab: 'LDL cholesterol', last: 130, date: '2010-01-01', flagCode: 'H' });
	});
});

describe('conflicts', () => {
	it('flags two same-day results that differ by more than 25%, within 200 days', () => {
		const c = chart({ labs: { eGFR: [lab('eGFR', '2026-09-01', 40), lab('eGFR', '2026-09-01', 61)] } });
		const { discrepancies } = labSection(PROFILES.abd_pain, c);
		expect(discrepancies).toEqual([
			{
				text: 'Two eGFR results on Sep 1, 2026 disagree (40 and 61 mL/min/1.73 m²). Confirm which value to trust before giving contrast.',
				src: c.labs.eGFR.map((r) => r.ref),
			},
		]);
	});

	it('ignores small or old same-day differences', () => {
		expect(labSection(PROFILES.abd_pain, chart({ labs: { eGFR: [lab('eGFR', '2026-09-01', 50), lab('eGFR', '2026-09-01', 55)] } })).discrepancies).toEqual([]);
		expect(labSection(PROFILES.abd_pain, chart({ labs: { eGFR: [lab('eGFR', '2025-01-01', 40), lab('eGFR', '2025-01-01', 61)] } })).discrepancies).toEqual([]);
	});
});

describe('safety', () => {
	const egfr = (v: number) => run(ABD, chart({ labs: { eGFR: [lab('eGFR', '2026-10-01', v)] } })).safety[0];

	it('grades kidney function for contrast at eGFR 30 and 45', () => {
		expect(egfr(29)).toMatchObject({ text: 'Kidney function for iodinated contrast: eGFR 29 on Oct 1, 2026 (low)', flag: true });
		expect(egfr(44)).toMatchObject({ text: 'Kidney function for iodinated contrast: eGFR 44 on Oct 1, 2026 (borderline)', flag: true });
		expect(egfr(60)).toMatchObject({ text: 'Kidney function for iodinated contrast: eGFR 60 on Oct 1, 2026', flag: false });
	});

	it('lists a missing eGFR under "searched for, not found" when contrast is planned', () => {
		expect(run(ABD, chart()).missing).toContain('No kidney function result (eGFR) found before contrast');
		expect(run(NEURO, chart()).missing).not.toContain('No kidney function result (eGFR) found before contrast');
	});

	it('warns about active metformin with iodinated contrast only', () => {
		const metformin = rec('MedicationRequest', '24 HR metformin hydrochloride 500 MG Extended Release Oral Tablet', '2025-01-01', { status: 'active' });
		expect(run(ABD, chart({ medications: [metformin] })).safety).toContainEqual({
			text: 'Taking metformin; follow local policy for iodinated contrast with reduced kidney function',
			src: [metformin.ref],
			flag: true,
		});
		expect(run(PROSTATE, chart({ medications: [metformin] })).safety.some((s) => /metformin/.test(s.text))).toBe(false);
		expect(run(ABD, chart({ medications: [{ ...metformin, status: 'stopped' }] })).safety.some((s) => /metformin/.test(s.text))).toBe(false);
	});

	it('flags every device before MRI except known outside equipment, and names it', () => {
		const pacer = rec('Device', 'Cardiac pacemaker', '2020-01-01', { status: 'active' });
		const vad = rec('Device', 'Ventricular assist device', '2021-01-01', { status: 'active' });
		const dental = rec('Device', 'Dental x-ray system', '2020-01-01');
		const cpap = rec('Device', 'Home continuous positive airway pressure unit', '2020-01-01');
		const removed = rec('Device', 'Implantable loop recorder', '2018-01-01', { status: 'inactive' });
		expect(run(NEURO, chart({ devices: [pacer, vad, dental, cpap, removed] })).safety).toEqual([
			{ text: 'Device on the coded device list: Cardiac pacemaker, Ventricular assist device; check MRI safety', src: [pacer.ref, vad.ref], flag: true },
		]);
		// A device code has not heard of is flagged: a missed implant can injure, a wrong flag costs a glance.
		const clip = rec('Device', 'Intracranial aneurysm clip', '2015-01-01');
		expect(run(NEURO, chart({ devices: [clip] })).safety[0].text).toMatch(/aneurysm clip/);
		expect(run(NEURO, chart({ devices: [dental, cpap] })).missing).toContain(NO_DEVICES);
		// Implanted, whatever else the name says; an outside hearing aid is flagged too (it comes off).
		const baha = rec('Device', 'Bone-anchored hearing aid', '2019-01-01');
		expect(run(NEURO, chart({ devices: [baha] })).safety[0].text).toMatch(/Bone-anchored hearing aid/);
		expect(run(ABD, chart({ devices: [pacer] })).safety.some((s) => /MRI/.test(s.text))).toBe(false);
	});

	it('names and cites every coded allergy, however long the list', () => {
		const list = ['Mold', 'Animal dander', 'House dust mite', 'Tree pollen', 'Shellfish', 'Latex', 'Omnipaque'].map((n, i) => rec('AllergyIntolerance', n, `201${i}-01-01`, { status: 'active' }));
		expect(run(ABD, chart({ allergies: list })).safety).toContainEqual({
			text: 'Allergies on the coded list: Mold, Animal dander, House dust mite, Tree pollen, Shellfish, Latex, Omnipaque; review before contrast',
			src: list.map((a) => a.ref),
			flag: true,
		});
		expect(run(ABD, chart()).missing).toContain(NO_ALLERGIES);
		// A resolved contrast reaction still shows, labelled; the list is not "empty".
		const resolved = run(ABD, chart({ allergies: [{ ...list[6], status: 'resolved' }] }));
		expect(resolved.safety.map((x) => x.text)).toContain('Allergies on the coded list: Omnipaque (resolved); review before contrast');
		expect(resolved.missing).not.toContain(NO_ALLERGIES);
	});

	it('shows a creatinine, flagged, when no eGFR is on record before contrast', () => {
		const cr = rec('Observation', 'Creatinine', '2026-10-01', { value: 1.9, unit: 'mg/dL' });
		const got = run(ABD, chart({ labs: { Creatinine: [cr] } }));
		expect(got.safety[0]).toEqual({ text: 'Kidney function for iodinated contrast: no eGFR on record; creatinine 1.9 mg/dL on Oct 1, 2026', src: [cr.ref], flag: true });
		expect(got.missing).not.toContain('No kidney function result (eGFR) found before contrast');
		const old = { ...cr, date: '2020-03-01' };
		expect(run(ABD, chart({ labs: { Creatinine: [old] } })).safety.map((s) => s.text)).toContainEqual(expect.stringMatching(/^eGFR is not current: the last creatinine is from Mar 1, 2020/));
	});
});

describe('missing information', () => {
	it('code reports only the absences of its own safety checks; the model reports the rest', () => {
		expect(run(CHEST, chart({ conditions: [rec('Condition', 'Malignant neoplasm of colon', '2024-01-01')] })).missing).toEqual(['No kidney function result (eGFR) found before contrast', NO_ALLERGIES]);
		expect(run(NEURO, chart()).missing).toEqual([NO_ALLERGIES, NO_DEVICES]);
	});
});

describe('formatting', () => {
	it('dates, ages and technique text match build.py', () => {
		expect(fmt('2025-12-29')).toBe('Dec 29, 2025');
		expect(fmt('')).toBe('date not documented');
		expect(ageOn('1961-02-13')).toBe(65);
		expect(ageOn('1961-11-28')).toBe(64);
		expect(technique(ABD)).toBe('Axial CT images of the abdomen and pelvis were obtained after intravenous contrast. Coronal and sagittal reformats were generated. Dose reduction techniques were used.');
		expect(technique(PROSTATE)).toBe('Multiplanar, multisequence MR images of the pelvis were obtained before and after intravenous gadolinium.');
	});
});

describe('verify: dates and numbers must come from the sources', () => {
	const cva = rec('Condition', 'Cerebrovascular accident', '2022-05-24', { abated: '2022-05-24' });
	const med = rec('MedicationRequest', 'lisinopril 10 MG Oral Tablet', '2025-12-29', { status: 'active' });
	const egfr = lab('eGFR', '2025-12-29', 157);

	it('reads dates at the precision written, and other numbers', () => {
		expect(evidenceIn('since May 2022; seen Dec 29, 2025 and 2024-01-03; in 1961; 10 MG')).toEqual({
			dates: [{ y: 2025, m: 12, d: 29 }, { y: 2024, m: 1, d: 3 }, { y: 2022, m: 5 }, { y: 1961 }],
			numbers: [10],
		});
	});

	it('accepts text that its sources support', () => {
		expect(unsupported('Cerebrovascular accident · since May 2022 · resolved May 2022', evidenceFrom(cva))).toBeNull();
		expect(unsupported('lisinopril 10 MG Oral Tablet · active since Dec 29, 2025', evidenceFrom(med))).toBeNull();
		expect(unsupported('eGFR 157 mL/min/1.73 m² in 2025', evidenceFrom(egfr))).toBeNull();
		expect(unsupported('Seizure disorder · date not documented', evidenceFrom(rec('Condition', 'Seizure disorder', '')))).toBeNull();
	});

	it('rejects invented dates and numbers', () => {
		expect(unsupported('Cerebrovascular accident · since June 2022', evidenceFrom(cva))).toBe('date 2022-6 is not in its sources');
		expect(unsupported('lisinopril 20 MG Oral Tablet', evidenceFrom(med))).toBe('number 20 is not in its sources');
		expect(unsupported('Seizure disorder · since 1961', evidenceFrom(rec('Condition', 'Seizure disorder', '')))).toBe('date 1961 is not in its sources');
	});

	it('rejects a fact whose name its sources do not mention', () => {
		expect(nameUnsupported('Stress', [cva])).toBe('names "Stress", which its sources do not mention');
		expect(nameUnsupported('Cerebrovascular accidents · resolved', [cva])).toBeNull();
		expect(nameUnsupported('Lisinopril · active since Dec 29, 2025', [med])).toBeNull();
		expect(nameUnsupported('Emergency admission for asthma', [rec('Encounter', 'Emergency room admission', '2025-03-23', { reason: 'Asthma' })])).toBeNull();
	});

	it('counts sentences', () => {
		expect(sentences('65-year-old man. Prior stroke May 2022. Evaluate for acute infarct.')).toHaveLength(3);
		expect(sentences('Ex-smoker with eGFR 1.73 m². Evaluate.')).toHaveLength(2);
	});
});

describe('age and sex as the history opens', () => {
	it('says man or woman from 18, boy or girl below, months under two', () => {
		expect(ageSex('1956-03-14', 'male', '2026-12-01')).toBe('70-year-old man');
		expect(ageSex('2008-12-02', 'female', '2026-12-01')).toBe('17-year-old girl');
		expect(ageSex('2019-04-10', 'female', '2026-12-01')).toBe('7-year-old girl');
		expect(ageSex('2024-12-01', 'male', '2026-12-01')).toBe('2-year-old boy');
		expect(ageSex('2026-03-15', 'male', '2026-12-01')).toBe('8-month-old boy');
		expect(ageSex('2026-11-20', 'female', '2026-12-01')).toBe('newborn girl');
	});
});
