/**
 * The clinical rules on the real cohort: each order's chart (exported by
 * scripts/export-charts.mjs into test/fixtures/charts) against what the replay in data.js shows.
 * One test per rule uses a case where that rule fires. Two rules never fire in this cohort
 * (eGFR 30 to 44, and no eGFR before contrast); rules.spec.ts covers them on hand-built charts.
 * The outdated-eGFR safety line was added after the replay was recorded, so it is compared
 * separately: it must appear exactly where the last eGFR is at least CONTRAST_EGFR_DAYS old.
 */
import { describe, expect, it } from 'vitest';
import { getOrder, ORDERS, PROFILES, TODAY } from '../src/config';
import { type Chart, CONTRAST_EGFR_DAYS, checks, codeHistory, daysBetween, labSection, OUTDATED_EGFR } from '../src/rules';
import { replayExam } from './helpers';

const charts = import.meta.glob('./fixtures/charts/*.json', { import: 'default', eager: true }) as Record<string, Chart>;
const chart = (acc: string) => charts[`./fixtures/charts/${acc}.json`];

/** What the code computes for one order. */
function rulesFor(acc: string) {
	const order = getOrder(acc)!;
	const profile = PROFILES[order.profile];
	const labs = labSection(profile, chart(acc));
	const c = checks(order, profile, chart(acc), labs.items);
	return { labs: labs.items, missing: c.missing, safety: c.safety, discrepancies: [...labs.discrepancies, ...c.discrepancies] };
}

const ABSENCE = ['No allergies recorded, including contrast', 'No implanted devices recorded'];

describe('the rules match the replay on every order', () => {
	it.each(ORDERS.map((o) => o.acc))('%s', (acc) => {
		const want = replayExam(acc);
		const got = rulesFor(acc);
		const safety = want.sections.find((s: { key: string }) => s.key === 'safety').items as { text: string; src: string[] }[];
		// Lines that cite nothing moved from Safety to "Searched for, not found".
		expect(got.missing).toEqual([...want.missing, ...safety.filter((s) => ABSENCE.includes(s.text)).map((s) => s.text)]);
		const outdated = got.safety.filter((s) => s.text.startsWith(OUTDATED_EGFR));
		const kidney = got.safety.find((s) => s.text.startsWith('Kidney function'));
		const old = !!kidney && daysBetween(kidney.text.match(/on (\w+ \d+, \d{4})/) ? new Date(`${kidney.text.match(/on (\w+ \d+, \d{4})/)![1]} UTC`).toISOString().slice(0, 10) : TODAY, TODAY) >= CONTRAST_EGFR_DAYS;
		expect(outdated.length).toBe(old ? 1 : 0);
		if (old) expect(outdated[0].src).toEqual(kidney!.src);
		expect(got.safety.filter((s) => !s.text.startsWith(OUTDATED_EGFR)).map((s) => [s.text, s.src])).toEqual(safety.filter((s) => !ABSENCE.includes(s.text)).map((s) => [s.text, s.src]));
		expect(got.discrepancies.map((d) => d.text)).toEqual(want.discrepancies.map((d: { text: string }) => d.text));
		const labs = want.sections.find((s: { key: string }) => s.key === 'labs').items;
		expect(got.labs.map((l) => [l.lab, l.last, l.date, l.flagCode, l.trend, l.src])).toEqual(
			labs.map((l: { lab: string; last: number; date: string; flagCode: string; trend: unknown; src: string[] }) => [l.lab, l.last, l.date, l.flagCode, l.trend, l.src]),
		);
	});
});

describe('each rule on a cohort case where it fires', () => {
	it('same-day lab disagreement over 25% within 200 days (Broderick, chest CT)', () => {
		expect(rulesFor('ACC-260415').discrepancies.map((d) => d.text)).toEqual([
			'Two eGFR results on Aug 14, 2026 disagree (32 and 85 mL/min/1.73 m²). Confirm which value to trust before giving contrast.',
			'Two Creatinine results on May 22, 2026 disagree (1.88 and 2.7 mg/dL). Confirm which value to trust before giving contrast.',
		]);
	});

	it('hospice care followed by outpatient visits (Abel, prostate MRI)', () => {
		const d = rulesFor('ACC-260422').discrepancies;
		expect(d).toHaveLength(1);
		expect(d[0].text).toBe('Hospice care was recorded in April 2020, but routine outpatient visits continue through Aug 18, 2026. Confirm current goals of care.');
		expect(d[0].src).toHaveLength(2);
	});

	it('no cancer stage (Georgianna, chest CT)', () => {
		expect(rulesFor('ACC-260411').missing).toContain('Cancer stage is not documented in the record');
		expect(rulesFor('ACC-260415').missing).not.toContain('Cancer stage is not documented in the record'); // Broderick is staged
	});

	it('no pathology report (every oncology order)', () => {
		for (const acc of ['ACC-260411', 'ACC-260412', 'ACC-260415', 'ACC-260416', 'ACC-260422']) {
			expect(rulesFor(acc).missing, acc).toContain('No surgical pathology report found; only the biopsy or resection procedure is recorded');
		}
	});

	it('no prior imaging of the region (Johnathon, brain MRI), but not when there is (Broderick)', () => {
		const gap = 'No prior cross-sectional imaging of this region in the record, so there is nothing to compare against';
		expect(rulesFor('ACC-260418').missing).toContain(gap);
		expect(rulesFor('ACC-260416').missing).not.toContain(gap);
	});

	it('a PSA more than two years old (Abel)', () => {
		expect(rulesFor('ACC-260422').missing).toContain('No PSA since Jun 12, 2017; a current value matters for recurrence assessment');
	});

	it('no CEA for colon cancer (Georgianna, chest and abdomen CT)', () => {
		expect(rulesFor('ACC-260411').missing).toContain('No CEA tumor marker in the record');
		expect(rulesFor('ACC-260412').missing).toContain('No CEA tumor marker in the record');
	});

	it('no atrial fibrillation workup and no hemoglobin A1c (Johnathon, stroke MRI)', () => {
		expect(rulesFor('ACC-260418').missing).toEqual(expect.arrayContaining(['No atrial fibrillation or cardiac rhythm monitoring documented', 'No hemoglobin A1c in the record']));
	});

	it('eGFR below 30 before iodinated contrast (Georgianna)', () => {
		expect(rulesFor('ACC-260411').safety[0]).toMatchObject({ text: 'Kidney function for iodinated contrast: eGFR 8 on Nov 24, 2026 (low)', flag: true });
	});

	it('metformin with iodinated contrast (Ezra, abdomen CT)', () => {
		expect(rulesFor('ACC-260420').safety.map((s) => s.text)).toContain('Taking metformin; follow local policy for iodinated contrast with reduced kidney function');
	});

	it('smoking status for chest exams (Georgianna and Broderick), as the replay shows it', () => {
		for (const acc of ['ACC-260411', 'ACC-260415']) {
			const want = replayExam(acc).sections[0].items.filter((i: { text: string }) => i.text.startsWith('Smoking status'));
			expect(codeHistory(getOrder(acc)!, chart(acc)).map((i) => [i.text, i.src]), acc).toEqual(want.map((i: { text: string; src: string[] }) => [i.text, i.src]));
		}
		expect(codeHistory(getOrder('ACC-260412')!, chart('ACC-260412'))).toEqual([]); // not a chest exam
	});

	it('MRI device check: no implants in this cohort, so it is listed as searched for', () => {
		for (const acc of ['ACC-260416', 'ACC-260418', 'ACC-260422']) expect(rulesFor(acc).missing, acc).toContain('No implanted devices recorded');
		expect(rulesFor('ACC-260411').missing).not.toContain('No implanted devices recorded'); // CT
	});
});
