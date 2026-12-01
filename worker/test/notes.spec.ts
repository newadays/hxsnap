/**
 * Free text for the model: the read_notes search, and the quote check that facts from notes
 * stand on.
 */
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { quoteIn } from '../src/agent';
import { getOrder } from '../src/config';
import { readNotes } from '../src/ehr';

const fixtures = import.meta.glob('./fixtures/fhir/*/*', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const PID = getOrder('ACC-260418')!.patientId;

beforeAll(async () => {
	for (const [path, body] of Object.entries(fixtures)) await env.FHIR.put(path.replace('./fixtures/', ''), body);
});

describe('readNotes', () => {
	it('returns the passages around a match, newest first, with every note whole for the quote check', async () => {
		const { hits, matched, full } = await readNotes(env.FHIR, PID, { match: 'hypertension|asthma', limit: 3 });
		expect(hits.length).toBe(3);
		expect(matched).toBeGreaterThan(3);
		expect(hits.every((h) => /hypertension|asthma/i.test(h.text))).toBe(true);
		expect(hits.map((h) => h.date)).toEqual([...hits.map((h) => h.date)].sort().reverse());
		for (const h of hits) expect(full.get(h.ref)!.text.length).toBe(h.length);
	});

	it('marks where it cut a passage, so a cut never reads as the end of the note', async () => {
		const { hits, full } = await readNotes(env.FHIR, PID, { match: 'hypertension', limit: 5 });
		const long = hits.find((h) => h.length > 1200)!;
		expect(long).toBeDefined();
		const whole = full.get(long.ref)!.text;
		// Every passage that does not reach the note's start or end says so.
		for (const piece of long.text.split(/(?=\[…\] )/)) {
			const inner = piece.replace(/^\[…\] /, '').replace(/ \[…\]$/, '');
			expect(whole.includes(inner.trim().slice(0, 40))).toBe(true);
		}
		if (!whole.startsWith(long.text.slice(0, 20))) expect(long.text.startsWith('[…] ')).toBe(true);
		if (!whole.trim().endsWith(long.text.slice(-20))) expect(long.text.endsWith(' […]')).toBe(true);
	});

	it('reads one note whole by ref, filters by date, and rejects bad arguments', async () => {
		const [first] = (await readNotes(env.FHIR, PID, { limit: 1 })).hits;
		const one = await readNotes(env.FHIR, PID, { ref: first.ref });
		expect(one.hits).toHaveLength(1);
		expect(one.hits[0].text).toBe(one.full.get(first.ref)!.text); // short enough to come whole
		const since = await readNotes(env.FHIR, PID, { since: first.date.slice(0, 4), limit: 40 });
		expect(since.hits.every((h) => !h.date || h.date >= first.date.slice(0, 4))).toBe(true);
		await expect(readNotes(env.FHIR, PID, { match: '(' })).rejects.toThrow(/regular expression/);
		await expect(readNotes(env.FHIR, PID, { limit: 99 })).rejects.toThrow(/limit/);
	});
});

describe('quoteIn', () => {
	it('matches the note’s words, ignoring case, punctuation and line breaks', () => {
		const note = 'PSH: s/p lap R hemicolectomy\n4/2019 for cecal adenoCA (pT3N1a).';
		expect(quoteIn('S/P LAP R HEMICOLECTOMY 4/2019', note)).toBe(true);
		expect(quoteIn('cecal adenoCA pT3N1a', note)).toBe(true);
		expect(quoteIn('s/p lap L hemicolectomy', note)).toBe(false);
		expect(quoteIn('..', note)).toBe(false);
	});
});
