/**
 * Free text for the model: the read_notes search, and the quote check that facts from notes
 * stand on.
 */
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { quoteIn } from '../src/agent';
import { getOrder } from '../src/config';
import { documentsOnFile, listNotes, readNotes, type ScanSource } from '../src/ehr';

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

describe('scanned documents', () => {
	// A fake docindex: one scanned page, and a search that finds it by meaning.
	const scan = { ref: 'DocumentReference/11111111-2222-3333-4444-555555555555', title: 'Outside operative report (faxed)', date: '2021-03-14', filed: '2021-03-30', mean_conf: 83, pages: [{ n: 1, text: 'PROCEDURE: Laparoscopic left adrenalectomy.', conf: 83, engine: 'tesseract' }] };
	const asked: string[] = [];
	const scans: ScanSource = {
		url: 'http://docindex.test',
		fetcher: (async (url: string, init?: RequestInit) => {
			asked.push(String(url));
			if (String(url).endsWith('/docs')) return Response.json({ docs: [scan] });
			const body = JSON.parse(String(init?.body));
			return Response.json({ results: body.query ? [{ ref: scan.ref, page: 1, text: scan.pages[0].text }] : [] });
		}) as typeof fetch,
	};

	it('reads them as OCR text with each page labelled, for the model and the quote check', async () => {
		const { hits, full } = await readNotes(env.FHIR, PID, { match: 'adrenalectomy' }, scans);
		const hit = hits.find((h) => h.ref === scan.ref)!;
		expect(hit.title).toBe('Outside operative report (faxed) (scanned) · OCR, 1 page');
		expect(full.get(scan.ref)!.text).toBe('[page 1 of 1 · OCR 83%]\nPROCEDURE: Laparoscopic left adrenalectomy.');
	});

	it('finds them by meaning with about, and lists them as scanned in the chart', async () => {
		const { hits } = await readNotes(env.FHIR, PID, { about: 'surgery on the adrenal gland' }, scans);
		expect(hits.map((h) => h.ref)).toEqual([scan.ref]);
		expect(hits[0].text).toBe('[page 1] PROCEDURE: Laparoscopic left adrenalectomy.');
		expect(asked.some((u) => u.endsWith('/search'))).toBe(true);
		const listed = await listNotes(env.FHIR, PID, scans);
		expect(listed.find((n) => n.ref === scan.ref)).toMatchObject({ scanned: true, date: '2021-03-14' });
	});

	it('lists them, with radiology reports and not clinical notes or other reports, as documents on file', async () => {
		const lines = (await documentsOnFile(env.FHIR, PID, scans)).split('\n');
		expect(lines).toContain(`- 2021-03-14 Scanned: Outside operative report (faxed) (scanned) · OCR, 1 page (${scan.ref})`);
		expect(lines.every((l) => /^- .* (Scanned|Radiology report): /.test(l))).toBe(true);
		expect(await documentsOnFile(env.FHIR, PID)).not.toMatch(/Clinical note|History and physical/);
		// A radiology report (category RAD, as an interface engine files it) is listed; a pathology one is not.
		const pid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
		const report = (id: string, cat: string, title: string, date: string) => JSON.stringify({ resourceType: 'DiagnosticReport', id, status: 'final', subject: { reference: `Patient/${pid}` },
			category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0074', code: cat }] }], code: { coding: [{ system: 'http://loinc.org', code: '18748-4', display: title }], text: title }, effectiveDateTime: `${date}T09:00:00Z`,
			presentedForm: [{ contentType: 'text/plain', data: btoa(`${title}\nIMPRESSION: Normal.`) }] });
		await env.FHIR.put(`fhir/${pid}/DiagnosticReport.ndjson`, [report('11111111-0000-4000-8000-000000000001', 'RAD', 'CT angiography chest', '2020-03-30'), report('11111111-0000-4000-8000-000000000002', 'SP', 'Surgical pathology report', '2019-05-01')].join('\n'));
		const listed = await documentsOnFile(env.FHIR, pid);
		expect(listed).toBe('- 2020-03-30 Radiology report: CT angiography chest (DiagnosticReport/11111111-0000-4000-8000-000000000001)');
	});

	it('works without an index (outside the simulated EHR) and when it is down', async () => {
		const down: ScanSource = { url: 'http://docindex.test', fetcher: (async () => { throw new Error('refused'); }) as unknown as typeof fetch };
		for (const s of [undefined, down]) expect((await readNotes(env.FHIR, PID, { about: 'adrenal surgery' }, s)).hits).toEqual([]);
	});
});
