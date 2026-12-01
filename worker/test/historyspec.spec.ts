/**
 * What the Clinical History may say (historyspec.ts): which verified facts the history writer
 * sees, and the style rules on what it writes. Steering can ask for what is left out by default.
 */
import { describe, expect, it } from 'vitest';
import type { Fact } from '../src/agent';
import { profileFor } from '../src/fhirserver';
import { historyFacts, leftOut, styleProblem } from '../src/historyspec';

const fact = (id: string, text: string, more: Partial<Fact> = {}): Fact => ({ id, text, src: [], evidence: { dates: [], numbers: [] }, ...more });
const lab = (id: string, name: string, more: Partial<Fact> = {}) => fact(id, `${name} ...`, { timing: { lab: name, outdated: false }, ...more });
const chest = { profile: 'chest' };

describe('facts the history writer sees', () => {
	it('leaves out kidney function, safety lines and gaps by default', () => {
		const facts = [
			fact('P', '55-year-old man'),
			fact('Q', 'Evaluate for acute pulmonary embolism.'),
			fact('H1', 'Acute pulmonary embolism · since December 2020 · resolved March 2021'),
			lab('L1', 'eGFR'),
			lab('L2', 'Creatinine'),
			fact('S1', 'eGFR is not current: last measured Dec 13, 2020'),
			fact('G1', 'No prior cross-sectional imaging of this region in the record'),
			fact('D1', 'Two eGFR results on Nov 10, 2026 disagree'),
			fact('M1', 'Metformin 500 MG · active', { flag: true }),
		];
		expect(historyFacts(facts, chest).map((f) => f.id)).toEqual(['P', 'Q', 'H1']);
	});

	it('keeps routine labs only when abnormal and current', () => {
		expect(leftOut(lab('L1', 'Platelets'), chest)).toMatch(/routine/);
		expect(leftOut(lab('L1', 'WBC', { abnormal: true, timing: { lab: 'WBC', outdated: true } }), chest)).toMatch(/routine/);
		expect(leftOut(lab('L1', 'WBC', { abnormal: true }), chest)).toBeNull();
		expect(leftOut(lab('L1', 'Hemoglobin A1c', { abnormal: true }), chest)).toMatch(/risk-factor/);
		expect(leftOut(lab('L1', 'LDL cholesterol', { abnormal: true }), chest)).toMatch(/risk-factor/);
		expect(leftOut(lab('L1', 'PSA', { timing: { lab: 'PSA', outdated: true } }), { profile: 'onc_prostate' })).toBeNull();
	});

	it('keeps smoking status for chest CT, not for PE angiography or other exams', () => {
		const smoke = fact('H1', 'Smoking status: ex-smoker (Mar 2024)');
		expect(leftOut(smoke, { profile: 'chest', exam: 'CT angiography chest (PE protocol)' })).toMatch(/smoking/);
		expect(leftOut(smoke, { profile: 'chest', exam: 'CT chest with IV contrast' })).toBeNull();
		expect(leftOut(smoke, { profile: 'onc_chest' })).toBeNull();
		expect(leftOut(smoke, { profile: 'abd_pain' })).toMatch(/smoking/);
	});

	it('brings left-out facts back when the radiologist asks for them', () => {
		const egfr = lab('L1', 'eGFR');
		expect(leftOut(egfr, { profile: 'abd_pain', guidance: ['Always include eGFR'] })).toBeNull();
		expect(leftOut(fact('G1', 'No prior imaging'), { profile: 'chest', guidance: ['mention comparison availability'] })).toBeNull();
		expect(leftOut(fact('H1', 'Smoking status: current'), { profile: 'chest', guidance: ['add smoking history'] })).toBeNull();
		const hospice = fact('D1', 'Hospice care was recorded in August 2025, but routine outpatient visits continue. Confirm current goals of care.');
		expect(leftOut(hospice, { profile: 'onc_abdomen' })).toMatch(/conflict/);
		expect(leftOut(hospice, { profile: 'onc_abdomen', guidance: ['mention the goals of care'] })).toBeNull();
	});
});

describe('history style', () => {
	it('accepts a short history that says only what the record shows', () => {
		expect(styleProblem('70-year-old man with prostate cancer, status post prostatectomy in September 2021. Evaluate for local recurrence.', chest)).toBeNull();
	});

	it('flags length, kidney function, absence statements, day dates and the current visit', () => {
		expect(styleProblem(Array(45).fill('word').join(' '), chest)).toMatch(/45 words/);
		expect(styleProblem('60-year-old woman with eGFR 26. Evaluate for obstruction.', chest)).toMatch(/kidney/);
		expect(styleProblem('22-year-old woman. No prior cross-sectional imaging is available. Evaluate the nodule.', chest)).toMatch(/missing/);
		expect(styleProblem('51-year-old woman; no eGFR is not available. Evaluate.', { profile: 'chest', guidance: ['include eGFR'] })).toMatch(/missing/);
		expect(styleProblem('60-year-old man after polypectomy on Oct 20, 2026. Evaluate.', chest)).toMatch(/month and year/);
		expect(styleProblem('22-year-old woman with a nodule. Clinical question: evaluate the nodule.', chest)).toMatch(/labels the question/);
		expect(styleProblem('36-year-old man presenting to the emergency room with pain. Evaluate.', chest)).toMatch(/current visit/);
	});

	it('allows "date not documented" and what steering asks for', () => {
		expect(styleProblem('80-year-old man with a pacemaker, date not documented. Evaluate.', chest)).toBeNull();
		expect(styleProblem('76-year-old woman with eGFR 26 in Nov 2026. Evaluate.', { profile: 'abd_pain', guidance: ['Include eGFR'] })).toBeNull();
	});
});

describe('exam profile', () => {
	const exam = { profile: 'chest', oncologyIf: 'nodule|mass|cancer|\\bca\\b|metasta|\\bmets\\b|staging' };
	it('uses the oncology profile only for oncologic chest indications', () => {
		expect(profileFor(exam, 'f/u nodule')).toBe('onc_chest');
		expect(profileFor(exam, 'hx breast CA, eval for mets')).toBe('onc_chest');
		expect(profileFor(exam, 'SOB')).toBe('chest');
		expect(profileFor(exam, 'fever unk source')).toBe('chest');
		expect(profileFor({ profile: 'chest' }, 'r/o PE, known DVT')).toBe('chest');
	});
	it('uses the prostate profile for an abdomen and pelvis CT ordered for PSA', () => {
		expect(profileFor({ profile: 'abd_pain' }, 'elevated PSA')).toBe('onc_prostate');
		expect(profileFor({ profile: 'onc_abdomen' }, 'prostate ca staging')).toBe('onc_prostate');
		expect(profileFor({ profile: 'abd_pain' }, 'RLQ pain')).toBe('abd_pain');
	});
});
