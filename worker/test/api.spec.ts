/**
 * The API routes through the Worker's fetch handler, with D1 and KV from the test runtime and
 * the Claude API replaced by a scripted fake (global fetch is stubbed).
 */
import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Briefing } from '../src/agent';
import { PROFILES, getOrder } from '../src/config';
import { fakeClaude, readSse, replayExam, seedFhir, text, toolUse } from './helpers';

const ACC = 'ACC-260418';
const PID = getOrder(ACC)!.patientId;
const exam = replayExam(ACC);
const item = (key: string) => exam.sections.find((s: { key: string }) => s.key === key).items as { text: string; src: string[] }[];

const api = (path: string, init?: RequestInit) => exports.default.fetch(`https://hxsnap-api.test${path}`, init);
const local = (path: string, init?: RequestInit) => exports.default.fetch(`http://localhost:8787${path}`, init);
const send = (path: string, method: string, body: unknown) =>
	api(path, { method, headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const getJson = async (path: string) => (await api(path)).json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any

const HISTORY = {
	text: '65-year-old man presenting with weakness. Prior cerebrovascular accident May 2022. Evaluate for acute infarct.',
	fact_refs: ['P', 'H1', 'Q'],
};
const SCRIPT = {
	retrieve: () => ({
		stop_reason: 'tool_use',
		content: [
			toolUse('q', 'state_clinical_question', { question: 'Evaluate for acute infarct.' }),
			toolUse('c', 'get_fhir_resource', { resource_type: 'Condition', match: PROFILES.neuro.cond }),
			toolUse('m', 'get_fhir_resource', { resource_type: 'MedicationRequest', match: PROFILES.neuro.meds, status: 'active' }),
		],
	}),
	facts: () =>
		text({
			clinical_question: 'Evaluate for acute infarct.',
			sections: [
				{ key: 'history', items: item('history').map((i) => ({ text: i.text, sources: i.src })) },
				{ key: 'medications', items: item('medications').map((i) => ({ text: i.text, sources: i.src })) },
			],
		}),
	history: () => text(HISTORY),
};

/** Run ACC-260418 through the stream route, skipping the cache. */
async function runStudy(script: Parameters<typeof fakeClaude>[0] = SCRIPT): Promise<AgentEvent[]> {
	vi.stubGlobal('fetch', fakeClaude(script).fetcher);
	const res = await local(`/api/studies/${ACC}/run?fresh=1`, { method: 'POST' });
	expect(res.headers.get('Content-Type')).toMatch(/^text\/event-stream/);
	return readSse(res);
}
const actions = async () => ((await getJson(`/api/studies/${ACC}/audit`)).events as { action: string; actor: string }[]).map((e) => e.action);
const status = async () => ((await getJson('/api/worklist')).orders as { acc: string; status: string }[]).find((o) => o.acc === ACC)!.status;

beforeAll(seedFhir);
beforeEach(async () => {
	await env.DB.batch(['DELETE FROM audit', 'DELETE FROM drafts', 'DELETE FROM approvals', 'DELETE FROM report_fields'].map((q) => env.DB.prepare(q)));
	await env.RUNS.delete(`latest:${ACC}`);
});
afterEach(() => vi.unstubAllGlobals());

describe('GET /api/worklist', () => {
	it('lists the seven orders with a patient summary and status', async () => {
		const res = await api('/api/worklist', { headers: { Origin: 'https://hxsnap.pages.dev' } });
		expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://hxsnap.pages.dev');
		const body = (await res.json()) as { date: string; orders: Record<string, any>[] }; // eslint-disable-line @typescript-eslint/no-explicit-any
		expect(body.date).toBe('2026-11-27');
		expect(body.orders.map((o) => o.acc)).toEqual(['ACC-260411', 'ACC-260412', 'ACC-260415', 'ACC-260416', 'ACC-260418', 'ACC-260420', 'ACC-260422']);
		expect(body.orders.find((o) => o.acc === ACC)).toMatchObject({
			exam: 'MRI brain without contrast',
			indication: 'Weakness',
			priority: 'STAT',
			patient: { id: PID, name: 'Johnathon Cronin', age: 65, sex: 'male', mrn: 'SYN-8584191' },
			status: 'Not opened',
		});
		expect(body.orders.every((o) => o.patientId === undefined)).toBe(true);
	});
});

describe('GET /api/patients/:id', () => {
	it('returns the Patient-section record', async () => {
		const p = await getJson(`/api/patients/${PID}`);
		expect(p).toMatchObject({ id: PID, name: 'Johnathon Cronin', mrn: 'SYN-8584191', exams: [ACC] });
		expect(p.problems.length).toBeGreaterThan(0);
	});

	it('404s for anyone outside the cohort', async () => {
		expect((await api('/api/patients/00000000-0000-0000-0000-000000000000')).status).toBe(404);
		expect((await api('/api/patients/not-a-uuid')).status).toBe(404);
	});
});

describe('POST /api/studies/:acc/run', () => {
	it('streams the events in contract order and records every step in the audit trail', async () => {
		const events = await runStudy();
		const kinds = events.map((e) => e.event);
		expect(kinds.filter((k) => k !== 'step' && k !== 'stage')).toEqual(['briefing', 'history_draft', 'waiting_for_approval']);
		const stages = events.filter((e) => e.event === 'stage').map((e) => `${e.data.stage}:${e.data.status}`);
		expect(stages).toEqual(['1:running', '1:complete', '2:running', '2:complete', '3:running', '3:complete', '4:running', '4:complete', '5:running']);
		expect(kinds.indexOf('briefing')).toBeGreaterThan(stages.indexOf('3:running'));

		const audited = await actions();
		const steps = events.filter((e) => e.event === 'step').map((e) => e.data.chip);
		expect(audited.at(-1)).toBe('Run started'); // newest first
		expect(audited[0]).toBe('Waiting for radiologist approval');
		expect([...audited].reverse()).toEqual(expect.arrayContaining(steps));
		expect(audited).toContain('Filled the Clinical History field');
	});

	it('fills an empty Clinical History field with the draft and reports the study as awaiting approval', async () => {
		await runStudy();
		const s = await getJson(`/api/studies/${ACC}`);
		expect(s.draft).toMatchObject({ text: HISTORY.text, origin: 'hxsnap' });
		expect(s.history).toEqual(HISTORY);
		expect(s.status).toBe('Awaiting approval');
		expect(s.question).toBe('Evaluate for acute infarct.');
		expect((s.briefing as Briefing).sections.find((x) => x.key === 'history')!.items).toHaveLength(4);
		expect(s.stages.map((x: { status: string }) => x.status)).toEqual(['complete', 'complete', 'complete', 'complete', 'running']);
		expect(await status()).toBe('Awaiting approval');
	});

	it("never overwrites the radiologist's own text: it keeps it and offers the draft", async () => {
		await send(`/api/studies/${ACC}/draft`, 'PUT', { text: 'Dictated: left arm weakness since this morning.' });
		await runStudy();
		const s = await getJson(`/api/studies/${ACC}`);
		expect(s.draft).toMatchObject({ text: 'Dictated: left arm weakness since this morning.', origin: 'user' });
		expect(s.history.text).toBe(HISTORY.text);
		expect(await actions()).toContain('Left the radiologist’s Clinical History unchanged and offered the draft');
	});

	it('streams the verified briefing and the failed stage when the model fails mid-run', async () => {
		const events = await runStudy({ ...SCRIPT, facts: () => Response.json({ error: { type: 'overloaded_error', message: 'Overloaded' } }, { status: 529 }) });
		expect(events.at(-1)).toEqual({ event: 'error', data: { stage: 2, message: 'Claude API returned 529 (overloaded_error: Overloaded)', partial: true } });
		const briefing = events.find((e) => e.event === 'briefing')!.data as Briefing;
		expect(briefing.sections.find((x) => x.key === 'labs')!.items).toHaveLength(3);
		expect((await actions())[0]).toBe('Run failed');
		const s = await getJson(`/api/studies/${ACC}`);
		expect(s.error).toMatchObject({ stage: 2, partial: true });
		expect(s.stages[1]).toMatchObject({ stage: 2, status: 'failed' });
		expect(s.status).toBe('Not opened');
	});

	it('404s an unknown accession and 405s other methods', async () => {
		expect((await api('/api/studies/ACC-999999/run', { method: 'POST' })).status).toBe(404);
		expect((await api(`/api/studies/${ACC}/run`)).status).toBe(405);
	});
});

describe('approve, edit and withdraw', () => {
	it('persists and audits each step', async () => {
		await runStudy();
		let r = await send(`/api/studies/${ACC}/approve`, 'POST', { by: 'Dr. Test Reader', text: HISTORY.text });
		expect(r.status).toBe(200);
		expect(await status()).toBe('Approved');
		let s = await getJson(`/api/studies/${ACC}`);
		expect(s.approval).toMatchObject({ by: 'Dr. Test Reader', text: HISTORY.text });
		expect(s.stages[4]).toEqual({ stage: 5, status: 'complete', detail: 'Approved by Dr. Test Reader' });

		const edited = `${HISTORY.text} Left-sided.`;
		r = await send(`/api/studies/${ACC}/draft`, 'PUT', { text: edited });
		expect(await r.json()).toMatchObject({ withdrawn: true, approval: null, draft: { text: edited, origin: 'user' } });
		expect(await status()).toBe('Awaiting approval');
		s = await getJson(`/api/studies/${ACC}`);
		expect(s.approval).toBeNull();

		r = await send(`/api/studies/${ACC}/draft`, 'PUT', { text: edited });
		expect(await r.json()).toMatchObject({ withdrawn: false });

		await send(`/api/studies/${ACC}/approve`, 'POST', { by: 'Dr. Test Reader', text: edited });
		await send(`/api/studies/${ACC}/draft`, 'PUT', { text: '' });
		expect((await getJson(`/api/studies/${ACC}`)).draft).toMatchObject({ text: '', origin: 'none' });

		const trail = (await actions()).slice(0, 7);
		expect(trail).toEqual([
			'Cleared the Clinical History',
			'Edited the Clinical History; approval withdrawn',
			'Approved the Clinical History',
			'Edited the Clinical History',
			'Edited the Clinical History; approval withdrawn',
			'Approved the Clinical History',
			'Waiting for radiologist approval',
		]);
	});

	it('approving different text saves it as the field first', async () => {
		await send(`/api/studies/${ACC}/approve`, 'POST', { by: 'Dr. Test Reader', text: 'Typed and approved at once.' });
		const s = await getJson(`/api/studies/${ACC}`);
		expect(s.draft).toMatchObject({ text: 'Typed and approved at once.', origin: 'user' });
		expect(s.approval.text).toBe('Typed and approved at once.');
	});

	it('rejects bad input', async () => {
		expect((await send(`/api/studies/${ACC}/approve`, 'POST', { text: 'x' })).status).toBe(400);
		expect((await send(`/api/studies/${ACC}/approve`, 'POST', { by: 'A', text: '  ' })).status).toBe(400);
		expect((await send(`/api/studies/${ACC}/draft`, 'PUT', 'not json')).status).toBe(400);
		expect((await send(`/api/studies/${ACC}/draft`, 'PUT', { text: 'x'.repeat(4001) })).status).toBe(400);
		expect((await send(`/api/studies/${ACC}/draft`, 'PUT', { text: 'x', reason: 'delete' })).status).toBe(400);
		expect((await send(`/api/studies/ACC-999999/draft`, 'PUT', { text: 'x' })).status).toBe(404);
	});
});

describe('dictated report fields', () => {
	it('saves Findings and Impression, returns them with the study and logs typed edits', async () => {
		expect((await getJson(`/api/studies/${ACC}`)).report).toEqual({ findings: '', impression: '', updatedAt: null });
		let r = await send(`/api/studies/${ACC}/report`, 'PUT', { findings: 'No acute infarct.' });
		expect(r.status).toBe(200);
		r = await send(`/api/studies/${ACC}/report`, 'PUT', { impression: 'Normal MRI brain.' });
		expect(((await r.json()) as { report: unknown }).report).toMatchObject({ findings: 'No acute infarct.', impression: 'Normal MRI brain.' });
		expect((await getJson(`/api/studies/${ACC}`)).report).toMatchObject({ findings: 'No acute infarct.', impression: 'Normal MRI brain.' });
		expect((await actions()).slice(0, 2)).toEqual(['Edited the Impression', 'Edited the Findings']);
	});

	it('does not log an edit for dictated text: the page logs each dictation once', async () => {
		await send(`/api/studies/${ACC}/report`, 'PUT', { findings: 'Dictated findings.', reason: 'dictation' });
		expect((await getJson(`/api/studies/${ACC}`)).report.findings).toBe('Dictated findings.');
		expect(await actions()).toEqual([]);
	});

	it('withdraws an approval when the history is dictated into, without a separate edit entry', async () => {
		await send(`/api/studies/${ACC}/approve`, 'POST', { by: 'Dr. Test Reader', text: 'Approved text.' });
		const r = await send(`/api/studies/${ACC}/draft`, 'PUT', { text: 'Approved text. Dictated addition.', reason: 'dictation' });
		expect(await r.json()).toMatchObject({ withdrawn: true, approval: null });
		expect((await actions()).slice(0, 2)).toEqual(['Edited the Clinical History; approval withdrawn', 'Approved the Clinical History']);
	});

	it('rejects bad input', async () => {
		expect((await send(`/api/studies/${ACC}/report`, 'PUT', {})).status).toBe(400);
		expect((await send(`/api/studies/${ACC}/report`, 'PUT', { findings: 'x'.repeat(8001) })).status).toBe(400);
		expect((await send(`/api/studies/${ACC}/report`, 'PUT', { findings: 'x', reason: 'clear' })).status).toBe(400);
		expect((await send(`/api/studies/${ACC}/report`, 'PUT', { findings: 3 })).status).toBe(400);
	});
});

describe('clinician events and the audit trail', () => {
	it('records UI events, newest first', async () => {
		let r = await send(`/api/studies/${ACC}/events`, 'POST', { action: 'Opened the study', detail: { accession: ACC } });
		expect(r.status).toBe(201);
		r = await send(`/api/studies/${ACC}/events`, 'POST', { action: 'Opened source: condition, Cerebrovascular accident (May 24, 2022)', detail: { resource: 'Condition/x' } });
		const { events } = await getJson(`/api/studies/${ACC}/audit`);
		expect(events.map((e: { action: string }) => e.action)).toEqual(['Opened source: condition, Cerebrovascular accident (May 24, 2022)', 'Opened the study']);
		expect(events[0]).toMatchObject({ actor: 'clinician', to: null, detail: { resource: 'Condition/x' } });
		expect(typeof events[0].t).toBe('number');
	});

	it('rejects events without an action or with a bad stage', async () => {
		expect((await send(`/api/studies/${ACC}/events`, 'POST', { detail: {} })).status).toBe(400);
		expect((await send(`/api/studies/${ACC}/events`, 'POST', { action: 'x', stage: 9 })).status).toBe(400);
	});
});

describe('GET /api/sources/:type/:id', () => {
	const cva = item('history')[0].src[0];

	it('finds the record without a patient hint, with decoded note text for notes', async () => {
		const doc = await getJson(`/api/sources/${cva}`);
		expect(doc).toMatchObject({ patientId: PID, ref: cva, record: { display: 'Cerebrovascular accident', date: '2022-05-24' } });
	});

	it('gives the latest of repeated records its count and first date', async () => {
		const lisinopril = item('medications')[1].src[0];
		const doc = await getJson(`/api/sources/${lisinopril}`);
		expect(doc.record).toMatchObject({ first: '2015-11-02', firstRef: expect.stringMatching(/^MedicationRequest\//) });
		expect(doc.record.count).toBeGreaterThan(1);
	});

	it('404s a record that is not there, 400s an unsupported type', async () => {
		expect((await api(`/api/sources/${cva}?patient=00000000-0000-0000-0000-000000000000`)).status).toBe(404);
		expect((await api('/api/sources/Condition/00000000-0000-0000-0000-000000000000')).status).toBe(404);
		expect((await api(`/api/sources/Claim/${cva.split('/')[1]}`)).status).toBe(400);
	});
});

describe('CORS', () => {
	it('allows PUT from the Pages site', async () => {
		const res = await api(`/api/studies/${ACC}/draft`, { method: 'OPTIONS', headers: { Origin: 'https://hxsnap.pages.dev' } });
		expect(res.status).toBe(204);
		expect(res.headers.get('Access-Control-Allow-Methods')).toContain('PUT');
	});
});
