/**
 * Provenance checks in code: the model's text says nothing its sources don't. Every date must
 * match a source date at the precision written ("2022", "May 2022", "May 24, 2022"), every
 * other number must appear in a source, and a fact's name must be about its sources. Used for
 * the facts (stage 3), the Clinical History (stage 4) and answers.
 *
 * What the words mean (an outdated result called current, a suspected condition stated as
 * fact, a stopped drug written as current, a trend cut short) is checked by a second model
 * pass (REVIEW_SYSTEM in prompts/index.ts), not by patterns over the wording.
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
	// "HER2", "pT3N1a", "CD20". Notes' "x1 day", "C-section x2" are counts: "x" is "times".
	rest = rest.replace(/\bx(\d+)\b/gi, ' $1 ');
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
