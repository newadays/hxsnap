/**
 * The clinical rules on the real cohort: each order's chart (exported by
 * scripts/export-charts.mjs into test/fixtures/charts) against what the replay in data.js shows.
 * One test per rule uses a case where that rule fires. Two rules never fire in this cohort
 * (eGFR 30 to 44, and no eGFR before contrast); rules.spec.ts covers them on hand-built charts.
 * The outdated-eGFR safety line was added after the replay was recorded, so it is compared
 * separately: it must appear exactly where the last eGFR is at least CONTRAST_EGFR_DAYS old.
 *
 * build.py's coded gap rules (stage, pathology report, prior imaging, CEA, PSA age, atrial
 * fibrillation, A1c), its hospice conflict and its smoking line are the model's job in the live
 * agent now (rules.ts). The replay still shows them, so the comparison leaves them out.
 */
import { describe, expect, it } from 'vitest';
import { getOrder, ORDERS, PROFILES, TODAY } from '../src/config';
import { type Chart, CONTRAST_EGFR_DAYS, checks, daysBetween, labSection, NO_ALLERGIES, NO_DEVICES, OUTDATED_EGFR } from '../src/rules';
import { replayExam } from './helpers';

const charts = import.meta.glob('./fixtures/charts/*.json', { import: 'default', eager: true }) as Record<string, Chart>;
const chart = (acc: string) => charts[`./fixtures/charts/${acc}.json`];

/** What the code computes for one order. */
function rulesFor(acc: string) {
	const order = getOrder(acc)!;
	const profile = PROFILES[order.profile];
	const labs = labSection(profile, chart(acc));
	const c = checks(order, profile, chart(acc), labs.items);
	return { labs: labs.items, missing: c.missing, safety: c.safety, discrepancies: labs.discrepancies };
}

/** The replay's absence lines, and what code now writes for them. */
const ABSENCE: Record<string, string> = { 'No allergies recorded, including contrast': NO_ALLERGIES, 'No implanted devices recorded': NO_DEVICES };
const REPLAY_ALLERGIES = 'Allergies recorded; review before contrast';
/** Replay gaps that code still writes. */
const CODE_GAPS = /^No kidney function result/;

describe('the rules match the replay on every order', () => {
	it.each(ORDERS.map((o) => o.acc))('%s', (acc) => {
		const want = replayExam(acc);
		const got = rulesFor(acc);
		const safety = want.sections.find((s: { key: string }) => s.key === 'safety').items as { text: string; src: string[] }[];
		// Lines that cite nothing moved from Safety to "Searched for, not found".
		expect(got.missing).toEqual([...want.missing.filter((m: string) => CODE_GAPS.test(m)), ...safety.filter((s) => s.text in ABSENCE).map((s) => ABSENCE[s.text])]);
		const outdated = got.safety.filter((s) => s.text.startsWith(OUTDATED_EGFR));
		const kidney = got.safety.find((s) => s.text.startsWith('Kidney function'));
		const old = !!kidney && daysBetween(kidney.text.match(/on (\w+ \d+, \d{4})/) ? new Date(`${kidney.text.match(/on (\w+ \d+, \d{4})/)![1]} UTC`).toISOString().slice(0, 10) : TODAY, TODAY) >= CONTRAST_EGFR_DAYS;
		expect(outdated.length).toBe(old ? 1 : 0);
		if (old) expect(outdated[0].src).toEqual(kidney!.src);
		// The allergy line now names and cites every allergy (the replay cited the first three).
		const named = (t: string) => (t.startsWith('Allergies on the coded list:') ? REPLAY_ALLERGIES : t);
		expect(got.safety.filter((s) => !s.text.startsWith(OUTDATED_EGFR)).map((s) => [named(s.text), s.src.slice(0, 3)])).toEqual(safety.filter((s) => !(s.text in ABSENCE)).map((s) => [s.text, s.src]));
		expect(got.discrepancies.map((d) => d.text)).toEqual(want.discrepancies.map((d: { text: string }) => d.text).filter((t: string) => !t.startsWith('Hospice')));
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

	it('eGFR below 30 before iodinated contrast (Georgianna)', () => {
		expect(rulesFor('ACC-260411').safety[0]).toMatchObject({ text: 'Kidney function for iodinated contrast: eGFR 8 on Nov 24, 2026 (low)', flag: true });
	});

	it('metformin with iodinated contrast (Ezra, abdomen CT)', () => {
		expect(rulesFor('ACC-260420').safety.map((s) => s.text)).toContain('Taking metformin; follow local policy for iodinated contrast with reduced kidney function');
	});

	it('MRI device check: no implants in this cohort, so it is listed as searched for', () => {
		for (const acc of ['ACC-260416', 'ACC-260418', 'ACC-260422']) expect(rulesFor(acc).missing, acc).toContain(NO_DEVICES);
		expect(rulesFor('ACC-260411').missing).not.toContain(NO_DEVICES); // CT
	});
});
