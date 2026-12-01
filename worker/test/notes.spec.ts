/**
 * Free text for the model: social-history sections removed from notes, the read_notes search,
 * and the quote check that facts from notes stand on.
 */
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { quoteIn } from '../src/agent';
import { getOrder } from '../src/config';
import { readNotes, redactSocial } from '../src/ehr';

const fixtures = import.meta.glob('./fixtures/fhir/*/*', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const PID = getOrder('ACC-260418')!.patientId;

beforeAll(async () => {
	for (const [path, body] of Object.entries(fixtures)) await env.FHIR.put(path.replace('./fixtures/', ''), body);
});

describe('redactSocial on free-text notes', () => {
	it('drops a one-line "SH:" section up to the blank line, and keeps the rest', () => {
		const { text, withheld } = redactSocial('PMH: GERD, HTN\nSH: drinks 12 beers/day, prior IV heroin use\nlives in a shelter\n\nFHx: mother HTN\nPSH: TIPS 02/16/2023');
		expect(text).toBe('PMH: GERD, HTN\n\nFHx: mother HTN\nPSH: TIPS 02/16/2023');
		expect(withheld).toBe(2);
	});

	it('drops a "SOCIAL HISTORY:" block with its sub-headings up to the next section', () => {
		const note = 'HPI: abd girth x3 wks.\nSOCIAL HISTORY:\nTobacco: never\nEtOH: 12 beers/day until 1/2023\n\nHousing: shelter\n** UPDATE 11/20/2026: sober, methadone program\nALLERGIES: NKDA\nA/P: CT A/P w contrast';
		const { text } = redactSocial(note);
		expect(text).toBe('HPI: abd girth x3 wks.\nALLERGIES: NKDA\nA/P: CT A/P w contrast');
		expect(text).not.toMatch(/beers|shelter|methadone|Tobacco/);
	});

	it('drops a Markdown "# Social History" section of a Synthea note up to the next heading', () => {
		const { text } = redactSocial('# Chief Complaint\nNo complaints.\n\n# Social History\n Patient quit smoking at age 22.\n\n\nPatient currently has UnitedHealthcare.\n\n# Allergies\nNo Known Allergies.');
		expect(text).toBe('# Chief Complaint\nNo complaints.\n\n# Allergies\nNo Known Allergies.');
	});

	it('leaves "Shortness of breath:" and family history alone', () => {
		const note = 'Shortness of breath: on exertion\nFHx: brother lung ca';
		expect(redactSocial(note).text).toBe(note);
	});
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
