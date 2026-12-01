/**
 * When labs were measured, and qualifiers: the rules and checks added after two drafts on the
 * simulated EHR (2026-11-30) read wrong to a radiologist:
 *   - "status post prostatectomy in September 2021, with a rising PSA (0.98 to 4.55 ng/mL, last
 *     measured August 2021)": every PSA predates the surgery, and the record says "suspected".
 *   - "Most recent renal function (Dec 2020) showed eGFR 5": six years old, called most recent.
 */
import { describe, expect, it } from 'vitest';
import { getOrder, PROFILES } from '../src/config';
import type { CompactRecord } from '../src/ehr';
import { type Chart, checks, labSection, OUTDATED_EGFR } from '../src/rules';
import { qualifierProblem, statusProblem, timingProblem, trendProblem } from '../src/verify';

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
	pathologyReports: [],
	allergies: [],
	devices: [],
	cea: [],
	smoking: [],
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

describe('timingProblem', () => {
	const PSA = { lab: 'PSA', outdated: true, before: 'Prostatectomy' };
	it('rejects the prostate draft from the simulated EHR', () => {
		const draft =
			'70-year-old man with prostate cancer status post prostatectomy in September 2021, with a rising PSA (0.98 to 4.55 ng/mL, last measured August 2021). Evaluate for residual or recurrent prostate cancer after prostatectomy.';
		expect(timingProblem(draft, [{ ...PSA, outdated: false }])).toMatch(/without saying they are all from before it/);
	});
	it('accepts PSA placed before the surgery and called outdated', () => {
		const ok =
			'70-year-old man with suspected prostate cancer whose PSA rose from 0.98 to 4.55 ng/mL before his prostatectomy in September 2021; no PSA since, so the last result is outdated. Evaluate for residual or recurrent prostate cancer.';
		expect(timingProblem(ok, [PSA])).toBeNull();
	});
	it('rejects the PE draft from the simulated EHR', () => {
		const draft =
			'55-year-old man with prior acute pulmonary embolism in December 2020. Most recent renal function (Dec 2020) showed eGFR 5 mL/min, low, relevant to iodinated contrast. Evaluate for acute pulmonary embolism.';
		expect(timingProblem(draft, [{ lab: 'eGFR', outdated: true }])).toMatch(/the latest without saying it is outdated/);
		expect(timingProblem('Renal function showed eGFR 5 in December 2020. Evaluate for PE.', [{ lab: 'eGFR', outdated: true }])).toMatch(/without saying it is outdated/);
		expect(timingProblem('No current eGFR; the last, 5 in December 2020, is outdated. Evaluate for PE.', [{ lab: 'eGFR', outdated: true }])).toBeNull();
		expect(timingProblem('The most recent eGFR, 5 in December 2020, is outdated.', [{ lab: 'eGFR', outdated: true }])).toBeNull();
		expect(timingProblem('The last eGFR, 38 in December 2020, is outdated; a current eGFR is needed before contrast.', [{ lab: 'eGFR', outdated: true }])).toBeNull();
		expect(timingProblem('The latest eGFR was 5 in December 2020.', [{ lab: 'eGFR', outdated: true }])).toMatch(/the latest without saying it is outdated/);
		expect(timingProblem('His current eGFR, 5 in December 2020, is outdated.', [{ lab: 'eGFR', outdated: true }])).toMatch(/current or recent/);
	});
	it('ignores labs the history does not name', () => {
		expect(timingProblem('65-year-old man with suspected prostate cancer. Evaluate for local spread.', [PSA])).toBeNull();
	});
	it('rejects pre-treatment results given without the treatment (battery round 3, ACC-933103)', () => {
		expect(timingProblem('65-year-old man whose PSA rose to 4.55 ng/mL, outdated. Evaluate for prostate cancer.', [{ ...PSA, outdated: true }])).toMatch(/without mentioning/);
	});
});

describe('qualifierProblem', () => {
	it('rejects a suspected condition written as a diagnosis', () => {
		expect(qualifierProblem('70-year-old man with prostate cancer. Evaluate.', ['Suspected prostate cancer · September 2021 · resolved September 2021'])).toMatch(/only says it was suspected/);
	});
	it('accepts it kept suspected, or when another fact confirms it', () => {
		expect(qualifierProblem('70-year-old man with suspected prostate cancer. Evaluate.', ['Suspected prostate cancer · September 2021'])).toBeNull();
		expect(qualifierProblem('70-year-old man with prostate cancer. Evaluate.', ['Suspected prostate cancer · 2021', 'Prostate cancer · since October 2021 · active'])).toBeNull();
	});
});

describe('numbers inside names', () => {
	it('does not read COVID-19 as the number 19', async () => {
		const { evidenceIn } = await import('../src/verify');
		expect(evidenceIn('Pneumonia due to COVID-19 in March 2020; eGFR 19').numbers).toEqual([19]);
		expect(evidenceIn('History of COVID-19').numbers).toEqual([]);
		// Marker and stage names are names: TTF-1, p40, HER2, pT3N1a; the 2.8 cm is a value.
		expect(evidenceIn('TTF-1 positive, p40 negative, HER2 negative, pT3N1a, 2.8 cm mass').numbers).toEqual([2.8]);
	});
});

describe('medication status', () => {
	const ocp = 'Ethinyl estradiol / levonorgestrel (Seasonique) · last prescribed Jan 16, 2025 · completed';
	it('rejects "on" a medication the record shows as completed', () => {
		expect(statusProblem('32-year-old woman with dyspnea, on combined oral contraceptive (Seasonique, levonorgestrel). Evaluate.', [ocp])).toMatch(/Ethinyl estradiol.*completed/);
	});
	it('allows it as a past medication, or when another fact shows it active', () => {
		expect(statusProblem('32-year-old woman with prior oral contraceptive use (levonorgestrel, completed January 2025). Evaluate.', [ocp])).toBeNull();
		expect(statusProblem('Patient on levonorgestrel. Evaluate.', [ocp, 'Levonorgestrel 1.5 MG Oral Tablet · active since Feb 2026'])).toBeNull();
	});
});

describe('the clinical question', () => {
	it('is not held to the lab timing rules: it names the lab without a result', () => {
		const psa = { lab: 'PSA', outdated: true, before: 'Prostatectomy' };
		const text = '70-year-old man with prostate cancer, prostatectomy September 2021; PSA rose to 4.55 ng/mL before the prostatectomy and is outdated (August 2021). Evaluate for recurrence given the elevated PSA.';
		expect(timingProblem(text, [psa])).toBeNull();
		expect(timingProblem('70-year-old man after prostatectomy; PSA 4.55 ng/mL. Evaluate for recurrence.', [psa])).toMatch(/outdated/);
	});
});

describe('results that predate a treatment', () => {
	it('must come with the treatment they predate', () => {
		const psa = { lab: 'PSA', outdated: false, before: 'Prostatectomy' };
		expect(timingProblem('62-year-old man with prostate cancer; PSA rose from 1.81 to 6.57 ng/mL. Evaluate for metastases.', [psa])).toMatch(/without mentioning Prostatectomy/);
		expect(timingProblem('62-year-old man; PSA rose from 1.81 to 6.57 ng/mL before the prostatectomy in June 2026. Evaluate.', [psa])).toBeNull();
	});
	it('allows "on" for a medication when the same phrase says it ended', () => {
		const amox = 'Amoxicillin 250 MG / Clavulanate 125 MG Oral Tablet · last prescribed Feb 2, 2026 · completed';
		expect(statusProblem('50-year-old man with sepsis, recently on amoxicillin-clavulanate, completed February 2026. Evaluate.', [amox])).toBeNull();
		expect(statusProblem('50-year-old man with sepsis, on amoxicillin-clavulanate. Evaluate.', [amox])).toMatch(/completed/);
	});
});

describe('trendProblem (battery rounds 7, 9, 10: ACC-933109)', () => {
	const wbc = 'WBC 3.5 ×10³/µL on 2026-04-02; trend 5.2 → 5 → 3.5 (low)';
	it('rejects a trend that stops before the last value', () => {
		expect(trendProblem('50-year-old man with a low WBC of 3.5 ×10³/µL in April 2026, trending down from 5.2 to 5. Evaluate.', [wbc])).toMatch(/last value is 3.5/);
	});
	it('accepts the whole trend, or a single value', () => {
		expect(trendProblem('50-year-old man; WBC fell from 5.2 to 5 to 3.5 ×10³/µL by April 2026. Evaluate.', [wbc])).toBeNull();
		expect(trendProblem('50-year-old man; WBC fell from 5.2 to 3.5 ×10³/µL. Evaluate.', [wbc])).toBeNull();
		expect(trendProblem('50-year-old man; low WBC 3.5 ×10³/µL in April 2026. Evaluate.', [wbc])).toBeNull();
	});
});
