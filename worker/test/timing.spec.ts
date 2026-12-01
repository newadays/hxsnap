/**
 * When labs were measured: code works out how old a result is and whether every result
 * predates a treatment, after two drafts on the simulated EHR (2026-11-30) read wrong to a
 * radiologist (whether a history keeps that timing is the review pass's job, REVIEW_SYSTEM):
 *   - "status post prostatectomy in September 2021, with a rising PSA (0.98 to 4.55 ng/mL, last
 *     measured August 2021)": every PSA predates the surgery, and the record says "suspected".
 *   - "Most recent renal function (Dec 2020) showed eGFR 5": six years old, called most recent.
 */
import { describe, expect, it } from 'vitest';
import { getOrder, PROFILES } from '../src/config';
import type { CompactRecord } from '../src/ehr';
import { type Chart, checks, labSection, OUTDATED_EGFR } from '../src/rules';

let n = 0;
const rec = (type: string, display: string, date: string, extra: Partial<CompactRecord> = {}): CompactRecord => ({
	ref: `${type}/00000000-0000-0000-0000-${String(++n).padStart(12, '0')}`,
	date,
	display,
	code: '',
	system: '',
	...extra,
});
const lab = (name: string, date: string, value: number, unit = 'ng/mL') => rec('Observation', name, date, { value, unit, category: 'laboratory' });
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
const PROSTATE = getOrder('ACC-260422')!; // MRI pelvis (prostate), gadolinium
const ABD = getOrder('ACC-260420')!; // CT abdomen and pelvis, iodinated contrast

describe('lab timing', () => {
	const psa = ['2018-08-05', '2019-08-05', '2020-08-16', '2021-08-16'].map((d, i) => lab('PSA', d, [0.98, 1.41, 2.99, 4.55][i]));
	const prostatectomy = rec('Procedure', 'Prostatectomy', '2021-09-05');

	it('marks results that all predate a treatment, and old results as outdated', () => {
		const [item] = labSection(PROFILES.onc_prostate, chart({ labs: { PSA: psa }, procedures: [prostatectomy] })).items;
		expect(item.before).toEqual({ display: 'Prostatectomy', date: '2021-09-05', ref: prostatectomy.ref });
		expect(item.ageYears).toBe(5);
		expect(item.note).toBe('all PSA results shown are from before Prostatectomy on Sep 5, 2021; none since; outdated: the last result is 5 years old');
	});

	it('counts a result from the day of the treatment as before it (drawn pre-op)', () => {
		const sameDay = [lab('PSA', '2026-05-01', 1.81), lab('PSA', '2026-06-11', 6.57)];
		const surgery = rec('Procedure', 'Radical prostatectomy', '2026-06-11');
		const [item] = labSection(PROFILES.onc_prostate, chart({ labs: { PSA: sameDay }, procedures: [surgery] })).items;
		expect(item.before).toMatchObject({ display: 'Radical prostatectomy', date: '2026-06-11' });
	});

	it('leaves results alone when one follows the treatment, or the treatment does not apply', () => {
		const after = [...psa, lab('PSA', '2026-10-01', 0.04)];
		const [item] = labSection(PROFILES.onc_prostate, chart({ labs: { PSA: after }, procedures: [prostatectomy] })).items;
		expect(item.before).toBeUndefined();
		expect(item.note).toBeUndefined();
		const [egfr] = labSection(PROFILES.abd_pain, chart({ labs: { eGFR: [lab('eGFR', '2026-10-01', 70)] }, procedures: [rec('Procedure', 'Colonoscopy', '2026-11-01')] })).items;
		expect(egfr.before).toBeUndefined();
	});

	it('counts a drug treatment from its first prescription (hormone therapy, chemotherapy)', () => {
		const lupron = rec('MedicationRequest', 'leuprolide acetate 22.5 MG Injection', '2026-06-01', { first: '2021-11-01', count: 9, firstRef: 'MedicationRequest/00000000-0000-0000-0000-888888888888' });
		const [item] = labSection(PROFILES.onc_prostate, chart({ labs: { PSA: psa }, medications: [lupron] })).items;
		expect(item.before).toEqual({ display: lupron.display, date: '2021-11-01', ref: 'MedicationRequest/00000000-0000-0000-0000-888888888888' });
	});

	it('counts only a kidney transplant for kidney function, not a cornea or a marrow', () => {
		const egfr = [lab('eGFR', '2020-01-01', 12)];
		for (const [display, applies] of [['Transplantation of cornea', false], ['Bone marrow transplant', false], ['Transplantation of kidney', true]] as const) {
			const [item] = labSection(PROFILES.abd_pain, chart({ labs: { eGFR: egfr }, procedures: [rec('Procedure', display, '2021-01-01')] })).items;
			expect(!!item.before, display).toBe(applies);
		}
	});

	it('times a repeated treatment from its first session', () => {
		const radiation = rec('Procedure', 'Teleradiotherapy procedure', '2022-03-01', { first: '2021-10-01', count: 20, firstRef: 'Procedure/00000000-0000-0000-0000-999999999999' });
		const [item] = labSection(PROFILES.onc_prostate, chart({ labs: { PSA: psa }, procedures: [radiation] })).items;
		expect(item.before).toEqual({ display: 'Teleradiotherapy procedure', date: '2021-10-01', ref: 'Procedure/00000000-0000-0000-0000-999999999999' });
	});
});

describe('contrast safety with an outdated eGFR', () => {
	const run = (egfr: CompactRecord[]) => {
		const c = chart({ labs: { eGFR: egfr } });
		return checks(ABD, PROFILES[ABD.profile], c, labSection(PROFILES[ABD.profile], c).items).safety;
	};
	it('flags an eGFR six months old or more, citing it', () => {
		const old = lab('eGFR', '2020-12-13', 5, 'mL/min/1.73 m²');
		const safety = run([old]);
		expect(safety.map((s) => s.text)).toEqual([
			'Kidney function for iodinated contrast: eGFR 5 on Dec 13, 2020 (low)',
			`${OUTDATED_EGFR} the last result is 5 years old. Get a current value before iodinated contrast`,
		]);
		expect(safety[1]).toMatchObject({ src: [old.ref], flag: true });
		expect(run([lab('eGFR', '2026-03-01', 70)]).map((s) => s.text)[1]).toBe(`${OUTDATED_EGFR} the last result is from Mar 1, 2026. Get a current value before iodinated contrast`);
	});
	it('says nothing more when the eGFR is recent', () => {
		expect(run([lab('eGFR', '2026-10-01', 70)]).map((s) => s.text)).toEqual(['Kidney function for iodinated contrast: eGFR 70 on Oct 1, 2026']);
	});
	it('runs for gadolinium too', () => {
		const c = chart({ labs: { eGFR: [lab('eGFR', '2024-01-14', 19)] } });
		const safety = checks(PROSTATE, PROFILES.onc_prostate, c, labSection(PROFILES.onc_prostate, c).items).safety;
		expect(safety.some((s) => s.text.startsWith(OUTDATED_EGFR) && s.text.endsWith('gadolinium contrast'))).toBe(true);
	});
});

describe('numbers inside names', () => {
	it('does not read COVID-19 as the number 19', async () => {
		const { evidenceIn } = await import('../src/verify');
		expect(evidenceIn('Pneumonia due to COVID-19 in March 2020; eGFR 19').numbers).toEqual([19]);
		expect(evidenceIn('History of COVID-19').numbers).toEqual([]);
		// Marker and stage names are names: TTF-1, p40, HER2, pT3N1a; the 2.8 cm is a value.
		expect(evidenceIn('TTF-1 positive, p40 negative, HER2 negative, pT3N1a, 2.8 cm mass').numbers).toEqual([2.8]);
		// Notes write counts and durations as "x1", "x2": those are numbers.
		expect(evidenceIn('RLQ pain x1 day; C-section x2; blood cx x2').numbers).toEqual([1, 2, 2]);
	});
});
