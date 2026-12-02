/**
 * The API routes through the Worker's fetch handler, with D1 and KV from the test runtime and
 * the Claude API replaced by a scripted fake (global fetch is stubbed).
 */
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Briefing } from '../src/agent';
import { ORDERS, PROFILES, getOrder } from '../src/config';
import worker from '../src/index';
import { addSpend, budget, costOf } from '../src/spend';
import { fakeClaude, type Reply, readSse, replayExam, seedFhir, text, toolUse } from './helpers';

const ACC = 'ACC-260418';
const PID = getOrder(ACC)!.patientId;
const exam = replayExam(ACC);
const item = (key: string) => exam.sections.find((s: { key: string }) => s.key === key).items as { text: string; src: string[] }[];

const api = (path: string, init?: RequestInit) => exports.default.fetch(`https://hxsnap-api.test${path}`, init);
const local = (path: string, init?: RequestInit) => exports.default.fetch(`http://localhost:8787${path}`, init);
const send = (path: string, method: string, body: unknown) =>
	api(path, { method, headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const sendLocal = (path: string, method: string, body: unknown) =>
	local(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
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
	await env.DB.batch(['audit', 'drafts', 'versions', 'deliveries', 'preferences', 'feedback', 'marks'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
	await env.RUNS.delete(`latest:${ACC}`);
});
afterEach(() => vi.unstubAllGlobals());

describe('GET /api/worklist', () => {
	it('lists every order with a patient summary and status', async () => {
		const res = await api('/api/worklist', { headers: { Origin: 'https://hxsnap.pages.dev' } });
		expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://hxsnap.pages.dev');
		const body = (await res.json()) as { date: string; orders: Record<string, any>[] }; // eslint-disable-line @typescript-eslint/no-explicit-any
		expect(body.date).toBe('2026-11-27');
		expect(body.orders.map((o) => o.acc)).toEqual(ORDERS.map((o) => o.acc));
		expect(body.orders.length).toBeGreaterThanOrEqual(25);
		expect(body.orders.find((o) => o.acc === ACC)).toMatchObject({
			exam: 'MRI brain without contrast',
			indication: 'Weakness',
			priority: 'STAT',
			patient: { id: PID, name: 'Johnathon Cronin', age: 65, sex: 'male', mrn: 'SYN-8584191' },
			status: 'Not opened',
			stopped: false,
			marks: null,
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
		expect(kinds.filter((k) => k !== 'step' && k !== 'stage')).toEqual(['briefing', 'history_draft', 'done']);
		const stages = events.filter((e) => e.event === 'stage').map((e) => `${e.data.stage}:${e.data.status}`);
		expect(stages).toEqual(['1:running', '1:complete', '2:running', '2:complete', '3:running', '3:complete', '4:running', '4:complete', '5:complete']);
		expect(kinds.indexOf('briefing')).toBeGreaterThan(stages.indexOf('3:running'));

		const audited = await actions();
		const steps = events.filter((e) => e.event === 'step').map((e) => e.data.chip);
		expect(audited.at(-1)).toBe('Run started'); // newest first
		expect(audited[0]).toBe('Clinical History ready to send');
		expect([...audited].reverse()).toEqual(expect.arrayContaining(steps));
		expect(audited).toContain('Wrote version 1 of the Clinical History');
	});

	it('makes the history current and version 1, ready to send', async () => {
		await runStudy();
		const s = await getJson(`/api/studies/${ACC}`);
		expect(s.draft).toMatchObject({ text: HISTORY.text, origin: 'hxsnap' });
		expect(s.versions).toEqual([expect.objectContaining({ n: 1, text: HISTORY.text, origin: 'hxsnap', focus: null })]);
		expect(s.history).toEqual(HISTORY);
		expect(s.status).toBe('History ready');
		expect(s.delivery).toBeNull();
		expect(s.question).toBe('Evaluate for acute infarct.');
		expect((s.briefing as Briefing).sections.find((x) => x.key === 'history')!.items).toHaveLength(4);
		expect(s.stages.map((x: { status: string }) => x.status)).toEqual(['complete', 'complete', 'complete', 'complete', 'complete']);
		expect(await status()).toBe('History ready');
	});

	it('marks the study on the worklist: its safety lines and conflicts, also for a run from before the marks', async () => {
		await runStudy();
		const order = async () => ((await getJson('/api/worklist')).orders as Record<string, any>[]).find((o) => o.acc === ACC)!; // eslint-disable-line @typescript-eslint/no-explicit-any
		const b = (await getJson(`/api/studies/${ACC}`)).briefing as Briefing;
		const safety = b.sections.find((x) => x.key === 'safety')?.items ?? [];
		const want = { safety: safety.map((i) => ({ text: 'text' in i ? i.text : '', flag: !!i.flag })), conflicts: b.discrepancies.length };
		expect(await order()).toMatchObject({ stopped: false, marks: want });
		// A run stored before the marks table: opening the study marks it.
		await env.DB.prepare('DELETE FROM marks').run();
		expect((await order()).marks).toBeNull();
		await getJson(`/api/studies/${ACC}`);
		expect((await order()).marks).toEqual(want);
	});

	it('does not add a version when a run writes the same text again', async () => {
		await runStudy();
		await runStudy();
		expect((await getJson(`/api/studies/${ACC}`)).versions).toHaveLength(1);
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
		expect(s.versions).toEqual([]);		expect(((await getJson('/api/worklist')).orders as { acc: string; stopped: boolean }[]).find((o) => o.acc === ACC)!.stopped).toBe(true);
	});

	it('404s an unknown accession and 405s other methods', async () => {
		expect((await api('/api/studies/ACC-999999/run', { method: 'POST' })).status).toBe(404);
		expect((await api(`/api/studies/${ACC}/run`)).status).toBe(405);
	});

	it('has no approval, draft or report routes any more', async () => {
		expect((await send(`/api/studies/${ACC}/approve`, 'POST', { by: 'x', text: 'y' })).status).toBe(404);
		expect((await send(`/api/studies/${ACC}/draft`, 'PUT', { text: 'y' })).status).toBe(404);
		expect((await send(`/api/studies/${ACC}/report`, 'PUT', { findings: 'y' })).status).toBe(404);
	});
});

describe('evaluation runs', () => {
	it('?dry=1 streams a full run but records nothing: no audit, no version, no latest run', async () => {
		vi.stubGlobal('fetch', fakeClaude(SCRIPT).fetcher);
		const events = await readSse(await local(`/api/studies/${ACC}/run?dry=1&focus=${encodeURIComponent('Include eGFR')}`, { method: 'POST' }));
		expect(events.some((e) => e.event === 'history_draft')).toBe(true);
		expect(events.at(-1)).toMatchObject({ event: 'summary', data: { ok: true, usage: expect.any(Object) } });
		expect(await actions()).toEqual([]);
		expect((await getJson(`/api/studies/${ACC}`)).versions).toEqual([]);
		expect(await env.RUNS.get(`latest:${ACC}`)).toBeNull();
		expect(await status()).toBe('Not opened');
	});

	it('is local only', async () => {
		vi.stubGlobal('fetch', fakeClaude(SCRIPT).fetcher);
		await readSse(await api(`/api/studies/${ACC}/run?dry=1`, { method: 'POST' }));
		expect((await actions()).length).toBeGreaterThan(0);
	});
});

describe('steering', () => {
	const STEERED = { text: '65-year-old man with weakness and a prior cerebrovascular accident in May 2022. Evaluate for acute infarct.', fact_refs: ['P', 'H1', 'Q'] };
	const steerStudy = async (focus: string, script: Parameters<typeof fakeClaude>[0] = { ...SCRIPT, history: () => text(STEERED) }) => {
		const fake = fakeClaude(script);
		vi.stubGlobal('fetch', fake.fetcher);
		const res = await local(`/api/studies/${ACC}/steer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ focus }) });
		expect(res.headers.get('Content-Type')).toMatch(/^text\/event-stream/);
		return { events: await readSse(res), fake };
	};

	it('reruns with the focus in the prompts and keeps both versions', async () => {
		await runStudy();
		const prompts: string[] = [];
		const capture = (reply: () => Reply) => (_n: number, init: RequestInit) => {
			prompts.push(String(init.body));
			return reply();
		};
		const { events } = await steerStudy('focus on stroke history', { retrieve: capture(SCRIPT.retrieve), facts: SCRIPT.facts, history: capture(() => text(STEERED)) });
		expect(events.at(-1)!.event).toBe('done');
		expect(prompts).toHaveLength(2);
		for (const p of prompts) expect(p).toContain('For this study: focus on stroke history');
		const s = await getJson(`/api/studies/${ACC}`);
		expect(s.draft).toMatchObject({ text: STEERED.text, origin: 'steered' });
		expect(s.versions.map((v: { n: number; origin: string; focus: string | null }) => [v.n, v.origin, v.focus])).toEqual([
			[2, 'steered', 'focus on stroke history'],
			[1, 'hxsnap', null],
		]);
		expect(s.steering).toEqual({ focus: 'focus on stroke history', preferences: [] });
		const audited = await actions();
		expect(audited).toContain('Steered the Clinical History: “focus on stroke history”');
		expect(audited).toContain('Wrote version 2 of the Clinical History, steered: “focus on stroke history”');
	});

	it('rewrites from the verified facts without reading the chart again, still reviewed', async () => {
		await runStudy();
		const SHORT = { text: '65M, prior CVA May 2022. Evaluate for acute infarct.', fact_refs: ['P', 'H1', 'Q'] };
		const fake = fakeClaude({ history: () => text(SHORT) });
		vi.stubGlobal('fetch', fake.fetcher);
		const res = await local(`/api/studies/${ACC}/rewrite`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ focus: 'Make it shorter' }) });
		const events = await readSse(res);
		expect(events.at(-1)!.event).toBe('done');
		// History and its review only: no retrieval, no fact extraction.
		expect(fake.calls).toEqual(['history', 'review']);
		expect(events.find((e) => e.event === 'history_draft')!.data).toEqual(SHORT);
		const s = await getJson(`/api/studies/${ACC}`);
		expect(s.draft).toMatchObject({ text: SHORT.text, origin: 'steered' });
		expect(s.versions[0]).toMatchObject({ n: 2, origin: 'steered', focus: 'Make it shorter' });
		// The briefing the rewrite stood on is the study's briefing still.
		expect((s.briefing as Briefing).sections.find((x) => x.key === 'history')!.items).toHaveLength(4);
		expect(await actions()).toContain('Rewrote the Clinical History: “Make it shorter”');
	});

	it('rewrites in the radiologist\'s own style with no focus, and needs a run first', async () => {
		expect((await local(`/api/studies/${ACC}/rewrite`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(409);
		await runStudy();
		vi.stubGlobal('fetch', fakeClaude({ history: () => text({ ...HISTORY, text: HISTORY.text.replace('presenting with', 'w/') }) }).fetcher);
		const events = await readSse(await local(`/api/studies/${ACC}/rewrite`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));
		expect(events.at(-1)!.event).toBe('done');
		expect((await getJson(`/api/studies/${ACC}`)).versions[0]).toMatchObject({ n: 2, focus: 'in my style' });
	});

	it('restores an earlier version without a model call, as the newest version', async () => {
		await runStudy();
		await steerStudy('focus on stroke history');
		vi.stubGlobal('fetch', (() => { throw new Error('no model call expected'); }) as unknown as typeof fetch);
		const r = await sendLocal(`/api/studies/${ACC}/restore`, 'POST', { n: 1 });
		expect(r.status).toBe(200);
		const s = await getJson(`/api/studies/${ACC}`);
		expect(s.draft).toMatchObject({ text: HISTORY.text, origin: 'restored' });
		expect(s.versions.map((v: { n: number; origin: string; focus: string | null }) => [v.n, v.origin, v.focus])).toEqual([
			[3, 'restored', 'v1'],
			[2, 'steered', 'focus on stroke history'],
			[1, 'hxsnap', null],
		]);
		expect(s.status).toBe('History ready');
		expect((await actions())[0]).toBe('Restored version 1 of the Clinical History (now version 3)');
		expect((await sendLocal(`/api/studies/${ACC}/restore`, 'POST', { n: 1 })).status).toBe(409); // already current
		expect((await sendLocal(`/api/studies/${ACC}/restore`, 'POST', { n: 9 })).status).toBe(404);
		expect((await sendLocal(`/api/studies/${ACC}/restore`, 'POST', { n: 'x' })).status).toBe(400);
	});

	// Who may steer (anyone signed in) and who may set preferences (administrators): auth.spec.ts.
	it('needs a focus', async () => {
		const r = await local(`/api/studies/${ACC}/steer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ focus: '  ' }) });
		expect(r.status).toBe(400);
	});

	it('gives standing preferences to every run of the exam type they name', async () => {
		let r = await sendLocal('/api/preferences', 'POST', { scope: 'neuro', text: 'Always give the date of any prior stroke', by: 'Dr. Test' });
		expect(r.status).toBe(201);
		r = await sendLocal('/api/preferences', 'POST', { scope: 'onc_chest', text: 'Lead with the cancer' });
		const prefs = (await getJson('/api/preferences')).preferences as { id: number; scope: string }[];
		expect(prefs.map((p) => p.scope)).toEqual(['neuro', 'onc_chest']);
		const bodies: string[] = [];
		vi.stubGlobal('fetch', fakeClaude({ ...SCRIPT, retrieve: (_n, init) => (bodies.push(String(init.body)), SCRIPT.retrieve()) }).fetcher);
		await readSse(await local(`/api/studies/${ACC}/run`, { method: 'POST' }));
		expect(bodies[0]).toContain('Standing preference: Always give the date of any prior stroke');
		expect(bodies[0]).not.toContain('Lead with the cancer');
		expect((await sendLocal('/api/preferences', 'POST', { scope: 'nonsense', text: 'x' })).status).toBe(400);
		expect((await local(`/api/preferences/${prefs[1].id}`, { method: 'DELETE' })).status).toBe(200);
		expect(((await getJson('/api/preferences')).preferences as unknown[]).length).toBe(1);
	});
});

describe('asking the chart', () => {
	const askIt = (question: string, reply: () => ReturnType<typeof text>) => {
		vi.stubGlobal('fetch', fakeClaude({ ask: reply }).fetcher);
		return local(`/api/studies/${ACC}/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question }) });
	};

	it('answers from the run’s verified facts, with their sources', async () => {
		await runStudy();
		const res = await askIt('When was the stroke?', () => text({ answer: 'A cerebrovascular accident is recorded in May 2022.', fact_refs: ['H1'], found: true }));
		expect(res.status).toBe(200);
		const a = (await res.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
		expect(a).toMatchObject({ question: 'When was the stroke?', found: true, fact_refs: ['H1'] });
		expect(a.facts[0].src).toEqual(item('history')[0].src);
		expect(await actions()).toContain('Asked the chart: “When was the stroke?”');
	});

	it('refuses an answer whose numbers are not in its facts', async () => {
		await runStudy();
		const res = await askIt('What was the NIHSS?', () => text({ answer: 'The NIHSS was 14 in May 2022.', fact_refs: ['H1'], found: true }));
		expect(res.status).toBe(502);
		expect(await res.json()).toMatchObject({ error: 'no_answer', message: expect.stringMatching(/did not pass verification: number 14/) });
	});

	it('needs a finished run first', async () => {
		expect((await askIt('Anything?', () => text({ answer: 'x', fact_refs: [], found: false }))).status).toBe(409);
	});
});

describe('deliveries', () => {
	it('records what the interface engine sent and marks the study sent while the text is current', async () => {
		await runStudy();
		const report = (body: unknown) =>
			local(`/api/studies/${ACC}/delivery`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
		expect((await report({ text: HISTORY.text, powerscribe: 'AA', dragon: '201' })).status).toBe(201);
		let s = await getJson(`/api/studies/${ACC}`);
		expect(s.delivery).toMatchObject({ text: HISTORY.text, powerscribe: 'AA', dragon: '201', current: true });
		expect(s.status).toBe('Sent');
		expect(await status()).toBe('Sent');
		expect((await actions())[0]).toBe('Sent the Clinical History to the dictation system (PowerScribe: AA; Dragon Copilot: 201)');
		await report({ text: 'an older text', powerscribe: 'AA' });
		s = await getJson(`/api/studies/${ACC}`);
		expect(s.delivery.current).toBe(false);
		expect(s.status).toBe('History ready');
	});

	it('accepts reports from this machine only', async () => {
		expect((await send(`/api/studies/${ACC}/delivery`, 'POST', { text: 'x' })).status).toBe(403);
	});
});

describe('feedback', () => {
	it('stores feedback with the history it was about', async () => {
		await runStudy();
		expect((await send(`/api/studies/${ACC}/feedback`, 'POST', { kind: 'missing', note: 'No mention of the carotid stenosis', by: 'Dr. Test' })).status).toBe(201);
		const { feedback } = await getJson('/api/feedback');
		expect(feedback[0]).toMatchObject({ acc: ACC, kind: 'missing', note: 'No mention of the carotid stenosis', text: HISTORY.text, by: 'Dr. Test' });
		expect(await actions()).toContain('Feedback on the Clinical History: missing');
	});

	it('needs a note unless the history was good', async () => {
		expect((await send(`/api/studies/${ACC}/feedback`, 'POST', { kind: 'wrong', note: '' })).status).toBe(400);
		expect((await send(`/api/studies/${ACC}/feedback`, 'POST', { kind: 'meh', note: 'x' })).status).toBe(400);
		expect((await send(`/api/studies/${ACC}/feedback`, 'POST', { kind: 'good' })).status).toBe(201);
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
	it('allows DELETE from the Pages site', async () => {
		const res = await api('/api/preferences/1', { method: 'OPTIONS', headers: { Origin: 'https://hxsnap.pages.dev' } });
		expect(res.status).toBe(204);
		expect(res.headers.get('Access-Control-Allow-Methods')).toContain('DELETE');
	});
});

describe('PACS integration routes', () => {
	it('URL launch opens the study for a known accession', async () => {
		const acc = ORDERS[0].acc;
		const res = await api(`/launch?accession=${acc.toLowerCase()}`, { redirect: 'manual' });
		expect(res.status).toBe(302);
		expect(res.headers.get('Location')).toBe(`/#reading-${acc}`);
	});

	it('URL launch with an unknown accession opens the worklist and says so', async () => {
		const res = await api('/launch?accession=ACC-999999', { redirect: 'manual' });
		expect(res.headers.get('Location')).toBe('/?notfound=ACC-999999#reading');
		expect((await api('/launch', { redirect: 'manual' })).headers.get('Location')).toBe('/#reading');
	});

	it("serves the API's own FHIRcast hub where the simulated EHR's is not configured (test/hub.spec.ts)", async () => {
		const res = await api('/api/hub', { method: 'POST' });
		expect(res.status).toBe(400); // an empty subscription, refused by the hub rather than a 404
	});
});

describe('daily spending cap', () => {
	const capped = (usd: string) => ({ ...env, DAILY_BUDGET_USD: usd }) as Env;
	const call = async (path: string, init: RequestInit, e: Env) => {
		const ctx = createExecutionContext();
		const res = await worker.fetch(new Request(`http://localhost:8787${path}`, init) as Request<unknown, IncomingRequestCfProperties>, e, ctx);
		return { res, done: () => waitOnExecutionContext(ctx) };
	};

	it('prices token usage per model', () => {
		expect(costOf({ input_tokens: 1_000_000, output_tokens: 100_000 }, 'claude-sonnet-5-5')).toBeCloseTo(3);
		expect(costOf({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000 }, 'claude-opus-5-5')).toBeCloseTo(0.2);
		expect(costOf({ input_tokens: 1_000_000, output_tokens: 0 }, 'some-new-model')).toBeCloseTo(4); // priced high: errs safe
	});

	it('meters what runs spend', async () => {
		vi.stubGlobal('fetch', fakeClaude(SCRIPT).fetcher);
		const { res, done } = await call(`/api/studies/${ACC}/run`, { method: 'POST' }, capped('10'));
		await readSse(res);
		await done();
		const b = await budget(capped('10'));
		expect(b.cap).toBe(10);
		expect(b.spent).toBeGreaterThan(0);
	});

	it('past the cap, refuses rewrites and questions, and runs call no model', async () => {
		const fake = fakeClaude(SCRIPT);
		vi.stubGlobal('fetch', fake.fetcher);
		await addSpend(env, { input_tokens: 1_000_000, output_tokens: 0 }, 'claude-sonnet-5-5'); // $2
		const e = capped('1');
		const steer = await call(`/api/studies/${ACC}/steer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ focus: 'Lead with the stroke' }) }, e);
		expect(steer.res.status).toBe(429);
		expect(((await steer.res.json()) as { error: string }).error).toBe('budget');
		const run = await call(`/api/studies/${ACC}/run?fresh=1`, { method: 'POST' }, e);
		const events = await readSse(run.res);
		await run.done();
		expect(events.at(-1)).toMatchObject({ event: 'error', data: { message: expect.stringMatching(/budget for today is used up/) } });
		expect(fake.calls?.length ?? 0).toBe(0);
		const open = await call(`/api/studies/${ACC}/run?fresh=1`, { method: 'POST' }, capped('0')); // no cap: runs
		expect(open.res.status).toBe(200);
		await readSse(open.res);
		await open.done();
	});
});

describe('daily spending cap: failed calls', () => {
	it('counts a call that ends in max_tokens in the run usage', async () => {
		const fake = fakeClaude({ ...SCRIPT, history: () => ({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '' }] }) });
		vi.stubGlobal('fetch', fake.fetcher);
		const events = await readSse(await local(`/api/studies/${ACC}/run?dry=1`, { method: 'POST' }));
		const summary = events.at(-1)!.data as unknown as { ok: boolean; usage: { input_tokens: number } };
		expect(summary.ok).toBe(false);
		// every call the fake answered, the failed one included, is in the usage
		expect(fake.calls).toEqual(['retrieve', 'facts', 'history']);
		expect(summary.usage.input_tokens).toBe(300); // the failed history call included
	});
});
