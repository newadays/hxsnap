/**
 * What runs in code, never in the model: calculations (lab trends, flags, ages, how old a
 * result is) and the hard safety checks on coded records (kidney function before contrast,
 * metformin, the allergy list, implanted devices before MRI), plus the technique line. Ported
 * from data-pipeline/build.py (run_agent).
 *
 * Clinical judgement is the model's (prompts/index.ts): which history matters, conflicts
 * between records, and what the exam needs that the record lacks. build.py's coded gap and
 * hospice rules (no stage, no pathology report, no prior imaging, no CEA, an old PSA, no
 * atrial fibrillation workup) moved there, because they matched coded names only and were
 * wrong whenever the answer was in a note. The replay still shows build.py's output.
 *
 * The safety checks fail safe on names code has not seen: before MRI every active device that
 * is not known outside equipment is flagged, and every coded allergy is named and cited, however
 * long the list. When no eGFR is on record, the latest creatinine is shown and flagged. Which of
 * them matters (a brand-name contrast agent, a device's MRI status) is the reader's call.
 *
 * Absence statements such as "No allergies on the coded allergy list" have no source record to
 * cite, so they go under "Searched for, not found" (missing) instead of the Safety section,
 * where every line must cite a source.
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
	allergies: CompactRecord[];
	devices: CompactRecord[];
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
	/** The words of cited notes, when the conflict comes from the model. */
	quote?: string;
}

export const SECTION_TITLES = {
	history: 'Clinical history and symptoms',
	imaging: 'Prior imaging',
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

/**
 * Age and sex as a report's history opens: "70-year-old man", "7-year-old girl", "8-month-old
 * boy" (under two years, in months). A child is never a man or a woman, and an infant never
 * "0-year-old".
 */
export function ageSex(birthDate: string, gender: string, on = TODAY): string {
	const years = ageOn(birthDate, on);
	const male = gender === 'male';
	if (years >= 18) return `${years}-year-old ${male ? 'man' : 'woman'}`;
	if (years >= 2) return `${years}-year-old ${male ? 'boy' : 'girl'}`;
	const [by, bm, bd] = birthDate.split('-').map(Number);
	const [y, m, d] = on.split('-').map(Number);
	const months = Math.max(0, (y - by) * 12 + (m - bm) - (d < bd ? 1 : 0));
	return months < 1 ? `newborn ${male ? 'boy' : 'girl'}` : `${months}-month-old ${male ? 'boy' : 'girl'}`;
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
/** Treatments, operations or drugs, that change what a lab means, so results from before one
 * describe the patient before it: a PSA before a prostatectomy or before androgen deprivation
 * says nothing about recurrence after it. Drugs count from their first prescription; hormone
 * therapy and chemotherapy are usually recorded only as medications. Kidney function counts
 * only a kidney transplant (build.py's "transplant" also matched a cornea or a marrow). */
const KIDNEY = /(kidney|renal) transplant|transplantation of kidney|nephrectomy|dialysis/i;
export const TREATMENT_FOR: Record<string, RegExp> = {
	PSA: /prostatectomy|transurethral resection of prostate|prostate (ablation|cryo)|radiotherapy|radiation therapy|brachytherapy|androgen|orchiectomy|hormone therapy|leuprolide|goserelin|triptorelin|degarelix|relugolix|bicalutamide|enzalutamide|apalutamide|darolutamide|abiraterone/i,
	CEA: /colectomy|resection of (colon|rectum)|anterior resection|abdominoperineal|proctectomy|chemotherapy|fluorouracil|capecitabine|oxaliplatin|irinotecan/i,
	eGFR: KIDNEY,
	Creatinine: KIDNEY,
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
function treatmentAfter(name: string, lastDate: string, treatments: CompactRecord[]): LabItem['before'] {
	const kind = TREATMENT_FOR[name];
	if (!kind) return undefined;
	const after = treatments
		.filter((p) => kind.test(p.display) && (p.first ?? p.date).slice(0, 10) >= lastDate.slice(0, 10))
		.sort((a, b) => ((a.first ?? a.date) < (b.first ?? b.date) ? -1 : 1))[0];
	if (!after) return undefined;
	const first = after.first ?? after.date;
	return { display: after.display, date: first, ref: after.firstRef && after.first ? after.firstRef : after.ref };
}

/** Adds ageYears, before and note to a lab item. */
function timeLab(item: LabItem, treatments: CompactRecord[]): LabItem {
	const notes: string[] = [];
	const before = treatmentAfter(item.lab, item.date, treatments);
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
		items.push(timeLab(item, [...chart.procedures, ...chart.medications]));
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

/**
 * Equipment that stays outside the body or comes off before a scan. Before MRI every other
 * active device on the coded list is flagged, whatever it is called: build.py flagged only names
 * matching pacemaker|defibrillator|stent|implant|neurostimulator|cochlear|pump, which missed a
 * ventricular assist device, a heart valve, an aneurysm clip, a shunt, a tissue expander, a
 * loop recorder. A wrong flag costs a glance; a missed device can injure the patient.
 */
const EXTERNAL_DEVICE =
	/glucose meter|wheelchair|nebuli[sz]er|positive airway pressure|cpap|humidifier|hospital bed|walker|crutch|cane\b|commode|lifting|oxygen|apnea monitor|polysomnograph|analy[sz]er|appliance for sleep apnea|x-ray system|operating room|laryngoscope|mechanical ventilator|denture|spectacles|glasses|thermometer|blood pressure cuff|sphygmomanometer/i;
/** How many devices a safety line names and cites. Allergies are all named: no word list can
 * tell a contrast agent from its brand name ("Omnipaque", "Visipaque"), and the reader can. */
const NAMED = 6;
/** The absence lines for the coded safety lists. They say "coded" because a note can still
 * record an allergy or device; the model reads the notes for those (safety facts). */
export const NO_ALLERGIES = 'No allergies on the coded allergy list, including contrast';
export const NO_DEVICES = 'No implanted devices on the coded device list';

const names = (recs: CompactRecord[]) => recs.slice(0, NAMED).map((r) => r.display).join(', ') + (recs.length > NAMED ? ` and ${recs.length - NAMED} more` : '');

/** Names that say a device is implanted, whatever else they say ("implantable hearing aid"). */
const IMPLANTED = /implant|bone-anchored|cochlear|subcutaneous|intracardiac|intracranial|intravascular|indwelling/i;

/** Devices that may be in or on the patient during an MRI: active, and not known equipment. */
export function mriDevices(chart: Chart): CompactRecord[] {
	return chart.devices.filter((d) => d.status !== 'inactive' && d.status !== 'entered-in-error' && (IMPLANTED.test(d.display) || !EXTERNAL_DEVICE.test(d.display)));
}

export interface Checks {
	safety: Item[];
	missing: string[];
}

/** build.py's safety rules on coded records. `labs` is this exam's lab section. */
export function checks(order: Order, profile: Profile, chart: Chart, labs: LabItem[]): Checks {
	const safety: Item[] = [];
	const missing: string[] = [];

	if (profile.contrast) {
		const fromExam = labs.find((l) => l.lab === 'eGFR');
		const series = ascending(chart.labs.eGFR ?? []);
		const latest = fromExam
			? { value: fromExam.last, date: fromExam.date, ref: fromExam.src.at(-1)! }
			: series.length
				? { value: series.at(-1)!.value!, date: series.at(-1)!.date, ref: series.at(-1)!.ref }
				: null;
		// Many charts carry a creatinine with no eGFR beside it (outside labs, older systems). Code
		// does not estimate an eGFR from it (that needs age, sex and the lab's method): it shows the
		// value and flags it for the radiologist.
		const creatinine = ascending((chart.labs.Creatinine ?? []).filter((r) => typeof r.value === 'number')).at(-1);
		if (!latest && creatinine) {
			safety.push({
				text: `Kidney function for ${profile.contrast} contrast: no eGFR on record; creatinine ${creatinine.value}${creatinine.unit ? ` ${creatinine.unit}` : ''} on ${fmt(creatinine.date)}`,
				src: [creatinine.ref],
				flag: true,
			});
			if (daysBetween(creatinine.date, TODAY) >= CONTRAST_EGFR_DAYS) {
				safety.push({ text: `${OUTDATED_EGFR} the last creatinine is from ${fmt(creatinine.date)}. Get a current value before ${profile.contrast} contrast`, src: [creatinine.ref], flag: true });
			}
		} else if (latest) {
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

	// Every coded allergy, inactive or resolved ones labelled: a contrast reaction marked
	// resolved still matters before contrast.
	const allergies = chart.allergies;
	if (allergies.length) {
		const named = allergies.map((a) => (a.status === 'inactive' || a.status === 'resolved' ? `${a.display} (${a.status})` : a.display));
		safety.push({ text: `Allergies on the coded list: ${named.join(', ')}; review before contrast`, src: allergies.map((a) => a.ref), flag: true });
	}
	const devices = order.modality === 'MR' ? mriDevices(chart) : [];
	if (devices.length) {
		safety.push({ text: `Device on the coded device list: ${names(devices)}; check MRI safety`, src: devices.slice(0, NAMED).map((d) => d.ref), flag: true });
	}

	if (!allergies.length) missing.push(NO_ALLERGIES);
	if (order.modality === 'MR' && !devices.length) missing.push(NO_DEVICES);
	return { safety, missing };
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
