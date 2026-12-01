/**
 * The clinical rules that run in code, never in the model: lab trends and flags, conflicts,
 * missing information, exam safety, ages and the technique line. Ported from
 * data-pipeline/build.py (run_agent), so the live briefing matches the replay.
 *
 * One deliberate change from build.py: absence statements such as "No allergies recorded"
 * have no source record to cite, so they go under "Searched for, not found" (missing) instead
 * of the Safety section, where every line must cite a source.
 */
import { type Order, type Profile, REF_RANGES, SHORT_LAB, TODAY } from './config';
import type { CompactRecord } from './ehr';

/** Everything the rules read, fetched by code (agent.ts loadChart). Lists are newest first. */
export interface Chart {
	/** All listed conditions, one per name. */
	conditions: CompactRecord[];
	/** All listed procedures, one per name. */
	procedures: CompactRecord[];
	/** All medications, one per name, with the latest status. */
	medications: CompactRecord[];
	/** The 40 most recent encounters. */
	encounters: CompactRecord[];
	/** Lab results per short name ("eGFR"), from the last 12 years. */
	labs: Record<string, CompactRecord[]>;
	pathologyReports: CompactRecord[];
	allergies: CompactRecord[];
	devices: CompactRecord[];
	/** Carcinoembryonic antigen results, for the colon cancer rule. */
	cea: CompactRecord[];
	/** The latest tobacco smoking status. */
	smoking: CompactRecord[];
}

export interface Item {
	text: string;
	src: string[];
	flag?: boolean;
	/** The words of a cited note or report that state the fact. */
	quote?: string;
}

export interface LabItem {
	lab: string;
	unit: string;
	ref: [number | null, number | null];
	last: number;
	date: string;
	flagCode: '' | 'H' | 'L';
	trend: [string, number][];
	src: string[];
	flag: boolean;
	/** Whole years between the last result and the study, when at least STALE_DAYS old. */
	ageYears?: number;
	/** A treatment after the last result that changes what the values mean (PSA before a
	 * prostatectomy): every result shown predates it. */
	before?: { display: string; date: string; ref: string };
	/** The two above in words, for the briefing and the history writer. */
	note?: string;
}

export interface Discrepancy {
	text: string;
	src: string[];
}

export const SECTION_TITLES = {
	history: 'Clinical history and symptoms',
	labs: 'Laboratory values and trends',
	pathology: 'Surgical pathology and oncologic history',
	procedures: 'Surgeries and procedures',
	medications: 'Medications that matter for this exam',
	safety: 'Safety for this exam',
} as const;
export type SectionKey = keyof typeof SECTION_TITLES;

// ------------------------------------------------------------------ dates (build.py fmt, fmt_my, age_on)

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "Dec 29, 2025", or "date not documented". */
export function fmt(date: string): string {
	if (!date) return 'date not documented';
	const [y, m, d] = date.split('-').map(Number);
	return `${MONTHS[m - 1].slice(0, 3)} ${d}, ${y}`;
}

/** "December 2025". */
export function fmtMonthYear(date: string): string {
	const [y, m] = date.split('-').map(Number);
	return `${MONTHS[m - 1]} ${y}`;
}

export function ageOn(birthDate: string, on = TODAY): number {
	const [by, bm, bd] = birthDate.split('-').map(Number);
	const [y, m, d] = on.split('-').map(Number);
	return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

function daysBefore(date: string, days: number): string {
	const t = new Date(`${date}T00:00:00Z`).getTime() - days * 86_400_000;
	return new Date(t).toISOString().slice(0, 10);
}

const TODAY_YEAR = Number(TODAY.slice(0, 4));

/** Start of the profile's lookback window, as build.py writes it: "2016". */
export function sinceFor(profile: Profile): string {
	return String(TODAY_YEAR - profile.lookback);
}

// ------------------------------------------------------------------ labs

/** Short lab names the profile asks for, in its order (build.py SHORT_LAB.get(key, key)). */
export function labNames(profile: Profile): string[] {
	const names = profile.labs.map((key) => SHORT_LAB.find(([prefix]) => prefix === key)?.[1] ?? key);
	return [...new Set(names)];
}

function flagFor(name: string, v: number): '' | 'H' | 'L' {
	const [lo, hi] = REF_RANGES[name] ?? [null, null];
	if (lo !== null && v < lo) return 'L';
	if (hi !== null && v > hi) return 'H';
	return '';
}

/** Oldest first; same-day results keep their record order. */
function ascending(records: CompactRecord[]): CompactRecord[] {
	return [...records].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// ------------------------------------------------------------------ lab timing (not in build.py)

/** A lab whose last result is at least this old is outdated: never "current" or "most recent". */
export const STALE_DAYS = 365;
/** An eGFR older than this does not clear a patient for contrast. */
export const CONTRAST_EGFR_DAYS = 180;
/** Treatments that change what a lab means, so results from before one describe the patient
 * before it: a PSA before a prostatectomy says nothing about recurrence after it. */
export const TREATMENT_FOR: Record<string, RegExp> = {
	PSA: /prostatectomy|radiotherapy|radiation therapy|brachytherapy|androgen|orchiectomy|hormone/i,
	CEA: /colectomy|resection of (colon|rectum)|proctectomy|chemotherapy/i,
	eGFR: /transplant|nephrectomy|dialysis/i,
	Creatinine: /transplant|nephrectomy|dialysis/i,
};

/** Days from one ISO date to another. */
export function daysBetween(from: string, to: string): number {
	return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Whole years from one ISO date to another, as a birthday count would give them. */
export function yearsBetween(from: string, to: string): number {
	return ageOn(from, to);
}

/** The first treatment of this lab's kind that started after its last result, if any. A
 * result from the day of the treatment counts as before it: same-day labs are drawn pre-op. */
function treatmentAfter(name: string, lastDate: string, procedures: CompactRecord[]): LabItem['before'] {
	const kind = TREATMENT_FOR[name];
	if (!kind) return undefined;
	const after = procedures
		.filter((p) => kind.test(p.display) && (p.first ?? p.date).slice(0, 10) >= lastDate.slice(0, 10))
		.sort((a, b) => ((a.first ?? a.date) < (b.first ?? b.date) ? -1 : 1))[0];
	if (!after) return undefined;
	const first = after.first ?? after.date;
	return { display: after.display, date: first, ref: after.firstRef && after.first ? after.firstRef : after.ref };
}

/** Adds ageYears, before and note to a lab item. */
function timeLab(item: LabItem, procedures: CompactRecord[]): LabItem {
	const notes: string[] = [];
	const before = treatmentAfter(item.lab, item.date, procedures);
	if (before) {
		item.before = before;
		notes.push(`all ${item.lab} results shown are from before ${before.display} on ${fmt(before.date)}; none since`);
	}
	if (daysBetween(item.date, TODAY) >= STALE_DAYS) {
		const years = Math.max(1, yearsBetween(item.date, TODAY));
		item.ageYears = years;
		notes.push(`outdated: the last result is ${years === 1 ? 'over a year' : `${years} years`} old`);
	}
	if (notes.length) item.note = notes.join('; ');
	return item;
}

/**
 * build.py lab section: per lab, the first result of each day since the lookback (or the last
 * result if none is that recent), the latest value with its flag, the last four days as the
 * trend, and a conflict when two results on one recent day differ by more than 25%.
 */
export function labSection(profile: Profile, chart: Chart): { items: LabItem[]; discrepancies: Discrepancy[] } {
	const since = sinceFor(profile);
	const items: LabItem[] = [];
	const discrepancies: Discrepancy[] = [];
	for (const name of labNames(profile)) {
		const points = ascending(chart.labs[name] ?? []).slice(-24);
		if (!points.length) continue;
		const recent = points.filter((p) => p.date >= since);
		const byDay = new Map<string, CompactRecord>();
		for (const p of recent.length ? recent : points.slice(-1)) if (!byDay.has(p.date)) byDay.set(p.date, p);
		const days = [...byDay.values()];
		const last = days.at(-1)!;
		const trend = days.slice(-4);
		const flagCode = flagFor(name, last.value!);
		const item: LabItem = {
			lab: name,
			unit: points[0].unit ?? '',
			ref: REF_RANGES[name] ?? [null, null],
			last: last.value!,
			date: last.date,
			flagCode,
			trend: trend.map((p) => [p.date, p.value!]),
			src: trend.map((p) => p.ref),
			flag: flagCode !== '',
		};
		items.push(timeLab(item, chart.procedures));
		const cutoff = daysBefore(TODAY, 200);
		for (const day of [...byDay.keys()].reverse()) {
			if (day < cutoff) break;
			const same = points.filter((p) => p.date === day);
			const vals = [...new Set(same.map((p) => p.value!))].sort((a, b) => a - b);
			const [lo, hi] = [vals[0], vals.at(-1)!];
			if (vals.length > 1 && (hi - lo) / hi > 0.25) {
				const beforeContrast = profile.contrast && (name === 'eGFR' || name === 'Creatinine');
				discrepancies.push({
					text:
						`Two ${name} results on ${fmt(day)} disagree (${vals.join(' and ')} ${points[0].unit ?? ''}).`.replace(' ).', ').') +
						` Confirm which value to trust${beforeContrast ? ' before giving contrast.' : '.'}`,
					src: same.map((p) => p.ref),
				});
				break;
			}
		}
	}
	return { items, discrepancies };
}

// ------------------------------------------------------------------ safety, conflicts, gaps

/** Start of the safety line flagging an outdated eGFR before contrast. */
export const OUTDATED_EGFR = 'eGFR is not current:';

const ONCOLOGIC = /neoplasm|cancer|carcinoma|metasta|polyp/i;
const IMPLANT = /pacemaker|defibrillator|stent|implant|neurostimulator|cochlear|pump/i;
const PRIOR_IMAGING = /tomograph|resonance|X-ray of chest/i;

export interface Checks {
	safety: Item[];
	missing: string[];
	discrepancies: Discrepancy[];
}

/** build.py safety, missing-information and hospice rules. `labs` is this exam's lab section. */
export function checks(order: Order, profile: Profile, chart: Chart, labs: LabItem[]): Checks {
	const safety: Item[] = [];
	const missing: string[] = [];
	const discrepancies: Discrepancy[] = [];
	const isOnc = order.profile.startsWith('onc');
	const onc = chart.conditions.filter((c) => ONCOLOGIC.test(c.display));

	if (isOnc) {
		if (!onc.some((c) => c.display.includes('TNM stage'))) missing.push('Cancer stage is not documented in the record');
		if (!chart.pathologyReports.length) {
			missing.push('No surgical pathology report found; only the biopsy or resection procedure is recorded');
		}
	}

	if (profile.contrast) {
		const fromExam = labs.find((l) => l.lab === 'eGFR');
		const series = ascending(chart.labs.eGFR ?? []);
		const latest = fromExam
			? { value: fromExam.last, date: fromExam.date, ref: fromExam.src.at(-1)! }
			: series.length
				? { value: series.at(-1)!.value!, date: series.at(-1)!.date, ref: series.at(-1)!.ref }
				: null;
		if (latest) {
			const level = latest.value < 30 ? 'low' : latest.value < 45 ? 'borderline' : '';
			safety.push({
				text: `Kidney function for ${profile.contrast} contrast: eGFR ${latest.value} on ${fmt(latest.date)}${level ? ` (${level})` : ''}`,
				src: [latest.ref],
				flag: level !== '',
			});
			// Not in build.py: an old eGFR does not clear the patient for contrast today.
			if (daysBetween(latest.date, TODAY) >= CONTRAST_EGFR_DAYS) {
				const years = yearsBetween(latest.date, TODAY);
				const age = years >= 1 ? `${years === 1 ? 'over a year' : `${years} years`} old` : `from ${fmt(latest.date)}`;
				safety.push({
					text: `${OUTDATED_EGFR} the last result is ${age}. Get a current value before ${profile.contrast} contrast`,
					src: [latest.ref],
					flag: true,
				});
			}
		} else {
			missing.push('No kidney function result (eGFR) found before contrast');
		}
		const metformin = chart.medications.find((m) => /metformin/i.test(m.display) && m.status === 'active');
		if (profile.contrast === 'iodinated' && metformin) {
			safety.push({
				text: 'Taking metformin; follow local policy for iodinated contrast with reduced kidney function',
				src: [metformin.ref],
				flag: true,
			});
		}
	}

	if (chart.allergies.length) {
		safety.push({ text: 'Allergies recorded; review before contrast', src: chart.allergies.slice(0, 3).map((a) => a.ref), flag: true });
	}
	if (order.modality === 'MR') {
		const implants = chart.devices.filter((d) => IMPLANT.test(d.display));
		if (implants.length) {
			safety.push({ text: 'Implanted device recorded; check MRI safety', src: implants.slice(0, 2).map((d) => d.ref), flag: true });
		}
	}

	if (!chart.procedures.some((p) => PRIOR_IMAGING.test(p.display) && !/retina|dental/i.test(p.display))) {
		missing.push('No prior cross-sectional imaging of this region in the record, so there is nothing to compare against');
	}
	if (order.profile === 'onc_prostate') {
		const psa = ascending(chart.labs.PSA ?? []).at(-1);
		if (psa && psa.date < String(TODAY_YEAR - 2)) {
			missing.push(`No PSA since ${fmt(psa.date)}; a current value matters for recurrence assessment`);
		}
	}
	if ((order.profile === 'onc_abdomen' || order.profile === 'onc_chest') && onc.some((c) => /colon/i.test(c.display)) && !chart.cea.length) {
		missing.push('No CEA tumor marker in the record');
	}
	const hospice = chart.procedures.find((p) => p.display.startsWith('Hospice'));
	if (hospice) {
		const later = chart.encounters.find((e) => e.date > hospice.date && e.class === 'AMB');
		if (later) {
			discrepancies.push({
				text: `Hospice care was recorded in ${fmtMonthYear(hospice.date)}, but routine outpatient visits continue through ${fmt(later.date)}. Confirm current goals of care.`,
				src: [hospice.ref, later.ref],
			});
		}
	}
	if (order.profile === 'neuro') {
		if (!chart.conditions.some((c) => /atrial/i.test(c.display))) missing.push('No atrial fibrillation or cardiac rhythm monitoring documented');
		if (!(chart.labs['Hemoglobin A1c'] ?? []).length) missing.push('No hemoglobin A1c in the record');
	}

	if (!chart.allergies.length) missing.push('No allergies recorded, including contrast');
	if (order.modality === 'MR' && !chart.devices.some((d) => IMPLANT.test(d.display))) missing.push('No implanted devices recorded');
	return { safety, missing, discrepancies };
}

/** History lines that come from code, as in build.py: smoking status for chest exams. */
export function codeHistory(order: Order, chart: Chart): Item[] {
	const smoke = chart.smoking[0];
	if (order.anatomy !== 'Chest' || !smoke?.valueText) return [];
	return [{ text: `Smoking status: ${smoke.valueText.toLowerCase()} (${fmt(smoke.date)})`, src: [smoke.ref], flag: false }];
}

/** build.py technique text for the report template. */
export function technique(order: Order): string {
	const anatomy = order.anatomy.toLowerCase();
	if (order.modality === 'CT') {
		const contrast = order.exam.includes('contrast') && !order.exam.includes('without') ? ' after intravenous contrast' : '';
		return `Axial CT images of the ${anatomy} were obtained${contrast}. Coronal and sagittal reformats were generated. Dose reduction techniques were used.`;
	}
	const gad = order.exam.includes('with and without') ? ' before and after intravenous gadolinium' : ' without contrast';
	return `Multiplanar, multisequence MR images of the ${anatomy} were obtained${gad}.`;
}
