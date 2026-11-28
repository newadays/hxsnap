/**
 * The code-side clinical rules and the date and number checker, on small hand-built charts.
 * Step 6 adds one test per rule on the cohort patients where each rule fires.
 */
import { describe, expect, it } from 'vitest';
import { PROFILES, getOrder } from '../src/config';
import type { CompactRecord } from '../src/ehr';
import { type Chart, ageOn, checks, fmt, labSection, technique } from '../src/rules';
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
	pathologyReports: [],
	allergies: [],
	devices: [],
	cea: [],
	smoking: [],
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

	it('flags hospice care followed by routine outpatient visits', () => {
		const hospice = rec('Procedure', 'Hospice care', '2024-03-10');
		const visit = rec('Encounter', 'General examination of patient', '2025-11-02', { class: 'AMB' });
		const { discrepancies } = run(PROSTATE, chart({ procedures: [hospice], encounters: [visit] }));
		expect(discrepancies).toEqual([
			{
				text: 'Hospice care was recorded in March 2024, but routine outpatient visits continue through Nov 2, 2025. Confirm current goals of care.',
				src: [hospice.ref, visit.ref],
			},
		]);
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

	it('checks implanted devices for MRI and cites them', () => {
		const pacer = rec('Device', 'Cardiac pacemaker', '2020-01-01');
		const dental = rec('Device', 'Dental x-ray system', '2020-01-01');
		expect(run(NEURO, chart({ devices: [pacer, dental] })).safety).toEqual([{ text: 'Implanted device recorded; check MRI safety', src: [pacer.ref], flag: true }]);
		expect(run(NEURO, chart({ devices: [dental] })).missing).toContain('No implanted devices recorded');
		expect(run(ABD, chart({ devices: [dental] })).missing).not.toContain('No implanted devices recorded');
	});

	it('cites recorded allergies, and lists their absence as a gap', () => {
		const allergy = rec('AllergyIntolerance', 'Iodinated contrast media', '2019-01-01');
		expect(run(ABD, chart({ allergies: [allergy] })).safety).toContainEqual({ text: 'Allergies recorded; review before contrast', src: [allergy.ref], flag: true });
		expect(run(ABD, chart()).missing).toContain('No allergies recorded, including contrast');
	});
});

describe('missing information', () => {
	it('oncology: no stage and no pathology report', () => {
		const cancer = rec('Condition', 'Malignant neoplasm of colon', '2024-01-01');
		const m = run(CHEST, chart({ conditions: [cancer] })).missing;
		expect(m).toContain('Cancer stage is not documented in the record');
		expect(m).toContain('No surgical pathology report found; only the biopsy or resection procedure is recorded');
		const staged = run(CHEST, chart({ conditions: [cancer, rec('Condition', 'Primary malignant neoplasm of colon, TNM stage 2', '2024-01-02')], pathologyReports: [rec('DiagnosticReport', 'Surgical pathology study', '2024-01-03')] }));
		expect(staged.missing.some((x) => /stage|pathology/.test(x))).toBe(false);
	});

	it('no CEA for a colon cancer patient, unless one is on file', () => {
		const cancer = rec('Condition', 'Malignant neoplasm of colon', '2024-01-01');
		expect(run(CHEST, chart({ conditions: [cancer] })).missing).toContain('No CEA tumor marker in the record');
		expect(run(CHEST, chart({ conditions: [cancer], cea: [rec('Observation', 'Carcinoembryonic Ag', '2025-01-01', { value: 3 })] })).missing).not.toContain('No CEA tumor marker in the record');
	});

	it('no prior imaging of the region', () => {
		expect(run(ABD, chart()).missing).toContain('No prior cross-sectional imaging of this region in the record, so there is nothing to compare against');
		expect(run(ABD, chart({ procedures: [rec('Procedure', 'Computed tomography of abdomen', '2023-01-01')] })).missing.some((x) => /prior cross-sectional/.test(x))).toBe(false);
	});

	it('a PSA more than two years old', () => {
		const c = (date: string) => chart({ labs: { PSA: [lab('PSA', date, 6.1, 'ng/mL')] } });
		expect(run(PROSTATE, c('2023-05-02')).missing).toContain('No PSA since May 2, 2023; a current value matters for recurrence assessment');
		expect(run(PROSTATE, c('2025-05-02')).missing.some((x) => x.startsWith('No PSA'))).toBe(false);
	});

	it('neuro: no atrial fibrillation workup and no hemoglobin A1c', () => {
		const m = run(NEURO, chart()).missing;
		expect(m).toContain('No atrial fibrillation or cardiac rhythm monitoring documented');
		expect(m).toContain('No hemoglobin A1c in the record');
		const covered = run(NEURO, chart({ conditions: [rec('Condition', 'Atrial fibrillation', '2020-01-01')], labs: { 'Hemoglobin A1c': [lab('Hemoglobin A1c', '2025-01-01', 6.1, '%')] } }));
		expect(covered.missing.some((x) => /atrial|A1c/.test(x))).toBe(false);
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
