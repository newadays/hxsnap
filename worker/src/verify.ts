/**
 * Checks that the model's text says nothing its sources don't: every date must match a source
 * date at the precision written ("2022", "May 2022", "May 24, 2022"), and every other number
 * must appear in a source. Used for the facts (stage 3) and the Clinical History (stage 4).
 */
import type { CompactRecord } from './ehr';

export interface DateRef {
	y: number;
	m?: number;
	d?: number;
}

export interface Evidence {
	dates: DateRef[];
	numbers: number[];
}

const MONTH = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const MONTH_INDEX: Record<string, number> = {
	jan: 1,
	feb: 2,
	mar: 3,
	apr: 4,
	may: 5,
	jun: 6,
	jul: 7,
	aug: 8,
	sep: 9,
	oct: 10,
	nov: 11,
	dec: 12,
};
const monthOf = (name: string) => MONTH_INDEX[name.slice(0, 3).toLowerCase()];

const DATE_PATTERNS: [RegExp, (m: RegExpExecArray) => DateRef][] = [
	[new RegExp(`\\b${MONTH}\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, 'g'), (m) => ({ y: +m[3], m: monthOf(m[1]), d: +m[2] })],
	[new RegExp(`\\b(\\d{1,2})\\s+${MONTH}\\.?\\s+(\\d{4})\\b`, 'g'), (m) => ({ y: +m[3], m: monthOf(m[2]), d: +m[1] })],
	[/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m) => ({ y: +m[1], m: +m[2], d: +m[3] })],
	[/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, (m) => ({ y: +m[3], m: +m[1], d: +m[2] })],
	// Month and year as notes write them: "4/2019".
	[/\b(\d{1,2})\/(\d{4})\b/g, (m) => ({ y: +m[2], m: +m[1] })],
	[new RegExp(`\\b${MONTH}\\.?\\s+(\\d{4})\\b`, 'g'), (m) => ({ y: +m[2], m: monthOf(m[1]) })],
	[/\b(\d{4})-(\d{2})\b/g, (m) => ({ y: +m[1], m: +m[2] })],
];
const NUMBER = /\d+(?:\.\d+)?/g;
const isYear = (n: number) => Number.isInteger(n) && n >= 1900 && n <= 2099;

/** Dates and numbers written in a piece of text. Bare four-digit years count as dates. */
export function evidenceIn(text: string): Evidence {
	const dates: DateRef[] = [];
	let rest = text;
	for (const [re, read] of DATE_PATTERNS) {
		rest = rest.replace(re, (...args) => {
			const groups = args.slice(0, -2) as string[];
			dates.push(read(Object.assign(groups, { index: 0, input: '' }) as unknown as RegExpExecArray));
			return ' ';
		});
	}
	// A number joined to a word is part of a name, not a value: "COVID-19", "TTF-1", "p40",
	// "HER2", "pT3N1a", "CD20".
	rest = rest.replace(/\b[A-Za-z]{2,}-\d+\b|\b[A-Za-z]+\d+[A-Za-z0-9]*\b/g, ' ');
	const numbers: number[] = [];
	for (const n of rest.match(NUMBER) ?? []) {
		const v = Number(n);
		if (isYear(v)) dates.push({ y: v });
		else numbers.push(v);
	}
	return { dates, numbers };
}

function isoDate(s: string | undefined): DateRef[] {
	if (!s) return [];
	const [y, m, d] = s.split('-').map(Number);
	return [{ y, m, d }];
}

/** What a source record supports: its dates and every number in its fields. */
export function evidenceFrom(rec: CompactRecord): Evidence {
	const inText = evidenceIn([rec.display, rec.valueText, rec.unit, rec.reason].filter(Boolean).join(' '));
	const numbers = [...inText.numbers];
	if (typeof rec.value === 'number') numbers.push(rec.value);
	if (typeof rec.count === 'number') numbers.push(rec.count);
	return { dates: [...isoDate(rec.date), ...isoDate(rec.first), ...isoDate(rec.abated), ...inText.dates], numbers };
}

export function mergeEvidence(list: Evidence[]): Evidence {
	return { dates: list.flatMap((e) => e.dates), numbers: list.flatMap((e) => e.numbers) };
}

function dateSupported(want: DateRef, have: DateRef[]): boolean {
	return have.some((h) => h.y === want.y && (want.m === undefined || h.m === want.m) && (want.d === undefined || h.d === want.d));
}

const sameNumber = (a: number, b: number) => Math.abs(a - b) < 1e-9;

/** Why `text` is not supported by `support`, or null when every date and number checks out. */
export function unsupported(text: string, support: Evidence): string | null {
	const said = evidenceIn(text);
	for (const date of said.dates) {
		if (!dateSupported(date, support.dates)) {
			return `date ${[date.y, date.m, date.d].filter((x) => x !== undefined).join('-')} is not in its sources`;
		}
	}
	for (const n of said.numbers) {
		if (!support.numbers.some((s) => sameNumber(s, n))) return `number ${n} is not in its sources`;
	}
	return null;
}

/** Whether the text writes this ISO date, at any precision (year, month and year, or full). */
export function mentionsDate(text: string, iso: string): boolean {
	const [y, m, d] = iso.split('-').map(Number);
	return evidenceIn(text).dates.some((x) => x.y === y && (x.m === undefined || x.m === m) && (x.d === undefined || x.d === d));
}

/** Sentences in a short paragraph (split after ".", "?" or "!" followed by a space). */
export function sentences(text: string): string[] {
	return text
		.trim()
		.split(/(?<=[.?!])\s+(?=[A-Z0-9])/)
		.filter(Boolean);
}

/** Words too general to show that a fact and its source are about the same thing. */
const GENERIC = new Set(['with', 'since', 'active', 'given', 'last', 'from', 'history', 'recorded', 'ordered', 'order', 'listed', 'latest', 'first', 'sessions', 'session', 'date', 'documented', 'that', 'this', 'into', 'during', 'after', 'before', 'prior', 'recent', 'note', 'record', 'records', 'patient', 'known', 'status', 'resolved', 'current']);

/**
 * Why a fact's name (its text before the first " · ") is not about its sources, or null. At
 * least one specific word of the name must appear in a source, matched on its first five
 * letters so that "carcinoma" and "carcinomas" agree. Catches a true record cited for a fact
 * it does not support, which the date and number check cannot see when the fact has neither.
 */
export function nameUnsupported(text: string, sources: CompactRecord[]): string | null {
	const name = text.split(' · ')[0];
	const words = (name.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !GENERIC.has(w));
	if (!words.length) return null;
	const said = sources.map((r) => [r.display, r.valueText, r.reason].filter(Boolean).join(' ')).join(' ').toLowerCase();
	return words.some((w) => said.includes(w.slice(0, 5))) ? null : `names "${name}", which its sources do not mention`;
}

// ------------------------------------------------------------------ timing and qualifiers

/** What the history must respect about one lab: how old its last result is, and whether
 * every result predates a treatment (a PSA before a prostatectomy). */
export interface LabTiming {
	lab: string;
	outdated: boolean;
	/** Display name of the treatment every result predates. */
	before?: string;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Words that present a result as up to date. "No current eGFR" and "get a current eGFR" are
 * fine: they ask for one rather than call the old one current. */
const CURRENT = /(?<!\bno |\bnot |\ba )\b(current|currently|recent|recently|now)\b/i;
/** Words that only say a result is the last one: fine when the sentence also says it is old
 * ("the latest eGFR, from 2020, is outdated"), wrong on their own ("most recent eGFR 5"). */
const LATEST = /\b(most recent|latest)\b/i;
/** Words that say a result is old. */
const OUTDATED = /\boutdated\b|\bnot current\b|\bno (?:recent|current)\b|\byears? (?:ago|old|earlier|before)\b|\blast (?:available|measured|checked|recorded)\b/i;
/** Words that place results before a treatment. */
const BEFORE = /\bbefore\b|\bprior to\b|\bpre-?(?:operative|operatively|treatment|surgical)\b|\bpre-[a-z]+/i;
/** Words that place the patient after a treatment. */
const AFTER_TREATMENT = /\bstatus post\b|\bs\/p\b|\bpost-?(?:operative|operatively|[a-z]*ectomy)\b|\bafter\b|\bfollowing\b/i;

/** The first specific word of a procedure name, less its ending, to spot it in prose:
 * "Prostatectomy" matches "prostatectomy" and "prostatectomies" but not "prostate". */
function keyWord(display: string): string {
	const w = (display.match(/[A-Za-z]{5,}/g) ?? [display])[0];
	return w.length > 7 ? w.slice(0, -2) : w;
}

/**
 * Why the history misstates when a lab was measured, or null. Every sentence that names an
 * outdated lab must say it is old and must not call it current or recent. When every result of
 * a lab predates a treatment, and the history mentions that treatment or the patient's state
 * after it, the sentence naming the lab must place the results before it.
 */
export function timingProblem(text: string, labs: LabTiming[]): string | null {
	// The clinical question ("Evaluate ... given rising PSA") is fixed text: it names the lab
	// without giving a result, so the timing rules apply to the history's own sentences.
	const every = sentences(text);
	const all = every.filter((s) => !/^evaluate\b/i.test(s.trim()));
	for (const l of labs) {
		const names = new RegExp(`\\b${escapeRe(l.lab)}\\b`, 'i');
		const said = all.filter((s) => names.test(s));
		if (!said.length) continue;
		if (l.outdated) {
			for (const s of said) {
				if (CURRENT.test(s.replace(/\bmost recent\b/gi, ''))) return `it calls the ${l.lab} result current or recent, but the last one is outdated`;
				if (!OUTDATED.test(s)) return LATEST.test(s) ? `it calls the ${l.lab} result the latest without saying it is outdated` : `it gives the ${l.lab} result without saying it is outdated`;
			}
		}
		if (l.before) {
			const treatment = new RegExp(escapeRe(keyWord(l.before)), 'i');
			const treated = every.some((s) => treatment.test(s) || AFTER_TREATMENT.test(s));
			// Results that all predate a treatment mean little without it: a pre-operative PSA
			// given alone reads as a rising PSA in an intact gland.
			if (!treated) return `it gives ${l.lab} results that all predate ${l.before} without mentioning ${l.before}`;
			if (said.some((s) => !BEFORE.test(s))) {
				return `it gives ${l.lab} results next to ${l.before} without saying they are all from before it`;
			}
		}
	}
	return null;
}

/**
 * Why the history drops a "suspected" from a condition, or null: "Suspected prostate cancer"
 * must not become "prostate cancer", unless another fact names the condition unqualified.
 */
export function qualifierProblem(text: string, facts: string[]): string | null {
	const lower = text.toLowerCase();
	if (/\bsuspect/.test(lower)) return null;
	for (const f of facts) {
		const m = /\bsuspected\s+([^·;,.()]+)/i.exec(f);
		if (!m) continue;
		const condition = m[1].trim().toLowerCase();
		if (condition.length < 4 || !lower.includes(condition)) continue;
		const confirmed = facts.some((g) => g.toLowerCase().includes(condition) && !/\bsuspected\b/i.test(g));
		if (!confirmed) return `it states "${condition}" as fact, but the record only says it was suspected`;
	}
	return null;
}

/** Words in medication names that say nothing about which drug it is. */
const DOSE_FORM = /^(tablets?|capsules?|injection|injectable|solution|extended|release|delayed|prefilled|syringe|inhaler|inhalation|topical|cream|patch|transdermal|suspension|chewable|disintegrating|metered|actuation|hydrochloride|sodium|potassium|calcium|product|prescribed|completed|stopped)$/;
const ENDED = /·\s*(completed|stopped|discontinued|cancelled|inactive)\b/i;

/**
 * The history says the patient is on (taking) a medication the record shows as completed or
 * stopped: "on combined oral contraceptive (Levora...)" when the course was completed. A
 * medication that another fact shows as still active is left alone.
 */
export function statusProblem(text: string, facts: string[]): string | null {
	for (const f of facts) {
		const ended = ENDED.exec(f);
		if (!ended) continue;
		const name = f.split(' · ')[0];
		for (const w of (name.toLowerCase().match(/[a-z]{6,}/g) ?? []).filter((x) => !DOSE_FORM.test(x))) {
			if (facts.some((g) => g !== f && !ENDED.test(g) && g.toLowerCase().includes(w))) continue;
			const said = new RegExp(`\\b(on|taking|takes|currently)\\b[^.;]{0,60}\\b${w}[^.;]{0,40}`, 'i').exec(text);
			if (said && !/\b(completed|prior|previous|past|finished|stopped|former|course ended)\b/i.test(said[0])) {
				return `it says the patient is on ${name.split(' (')[0]}, which the record shows as ${ended[1].toLowerCase()}; say it was a past medication`;
			}
		}
	}
	return null;
}

/**
 * A trend the history cuts short: "trending down from 5.2 to 5" when code's trend for that lab
 * is 5.2 → 5 → 3.5. A "from A to B" for a lab must end at its last value.
 */
export function trendProblem(text: string, facts: string[]): string | null {
	for (const f of facts) {
		const m = /^(.+?) [\d.]+ .*?\btrend ([\d.]+(?: → [\d.]+)+)/.exec(f);
		if (!m) continue;
		const lab = m[1].trim();
		const values = m[2].split(' → ');
		const last = values[values.length - 1];
		for (const s of sentences(text).filter((x) => new RegExp(`\\b${escapeRe(lab)}\\b`, 'i').test(x))) {
			const n = '(\\d+(?:\\.\\d+)?)';
			for (const t of s.matchAll(new RegExp(`\\bfrom ${n}(?:\\s*(?:to|→)\\s*\\d+(?:\\.\\d+)?)*\\s*(?:to|→)\\s*${n}`, 'gi'))) {
				if (values.includes(t[1]) && values.includes(t[2]) && t[2] !== last) {
					return `it gives the ${lab} trend as ending at ${t[2]}, but the last value is ${last}; give the trend in order, ending with ${last}`;
				}
			}
		}
	}
	return null;
}
