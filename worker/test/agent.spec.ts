/**
 * The orchestrator end to end against Johnathon Cronin's fixture (ACC-260418), with the
 * Claude API replaced by a scripted fake. Expected facts come from the replay in data.js.
 */
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import replayJs from '../../public/data.js?raw';
import { type AgentEnv, type AgentEvent, type Briefing, MAX_TOOL_CALLS, briefingFacts, cacheKey, runAgent } from '../src/agent';
import { API_VERSION, type ContentBlock } from '../src/claude';
import { PROFILES, SOCIAL, getOrder } from '../src/config';
import { type FhirResource, getDocument } from '../src/ehr';
import { type Item, type LabItem, NO_ALLERGIES, NO_DEVICES } from '../src/rules';
import { hang, replayListed, fakeClaude as scripted } from './helpers';

const fixtures = import.meta.glob('./fixtures/fhir/*/*', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const ACC = 'ACC-260418';
const ORDER = getOrder(ACC)!;
const PID = ORDER.patientId;
const PROFILE = PROFILES.neuro;
const replay = JSON.parse(replayJs.slice(replayJs.indexOf('{'), replayJs.lastIndexOf('}') + 1));
const exam = replay.exams.find((e: { acc: string }) => e.acc === ACC);
const replayItems = (key: string): { text: string; src: string[] }[] => exam.sections.find((s: { key: string }) => s.key === key).items;
const conditions = fixtures[`./fixtures/fhir/${PID}/Condition.ndjson`].split('\n').filter(Boolean).map((l) => JSON.parse(l) as FhirResource);
const asthmaRef = `Condition/${conditions.find((c) => c.code.coding[0].display.startsWith('Asthma'))!.id}`;
const agentEnv = (): AgentEnv => ({ ...env, ANTHROPIC_API_KEY: 'test-key' });

beforeAll(async () => {
	for (const [path, body] of Object.entries(fixtures)) await env.FHIR.put(path.replace('./fixtures/', ''), body);
});

// ------------------------------------------------------------------ a scripted Claude API

interface Body {
	model: string;
	messages: { role: string; content: string | ContentBlock[] }[];
	tools?: { name: string }[];
	tool_choice?: { type: string };
	thinking?: { type: string };
	temperature?: number;
	output_config?: { effort: string; format?: { type: string; schema: { properties: Record<string, unknown> } } };
}
type Reply = { content: ContentBlock[]; stop_reason?: string } | Response;
type Kind = 'retrieve' | 'facts' | 'history' | 'review';
type ToolResult = { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };

function fakeClaude(script: Partial<Record<Kind, (body: Body, call: number) => Reply>>) {
	const calls: { kind: Kind; body: Body; headers: Headers }[] = [];
	const fetcher = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		const body = JSON.parse(String(init!.body)) as Body;
		const format = body.output_config?.format;
		const kind: Kind = !format ? 'retrieve' : 'fact_refs' in format.schema.properties ? 'history' : 'problems' in format.schema.properties ? 'review' : 'facts';
		calls.push({ kind, body, headers: new Headers(init!.headers) });
		// The review pass finds nothing unless the script says otherwise.
		const handler = script[kind] ?? (kind === 'review' ? () => text({ problems: [] }) : undefined);
		if (!handler) throw new Error(`no scripted reply for ${kind}`);
		const reply = handler(body, calls.filter((c) => c.kind === kind).length);
		if (reply instanceof Response) return reply;
		return Response.json({ stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 20 }, ...reply });
	}) as typeof fetch;
	return { fetcher, calls };
}

const toolUse = (id: string, name: string, input: Record<string, unknown>): ContentBlock => ({ type: 'tool_use', id, name, input });
const text = (t: unknown): Reply => ({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t) }] });

const RETRIEVE: Reply = {
	stop_reason: 'tool_use',
	content: [
		toolUse('q', 'state_clinical_question', { question: 'Evaluate for acute infarct.' }),
		toolUse('c', 'get_fhir_resource', { resource_type: 'Condition', match: PROFILE.cond }),
		toolUse('p', 'get_fhir_resource', { resource_type: 'Procedure', match: PROFILE.proc, since: '2016' }),
		toolUse('m', 'get_fhir_resource', { resource_type: 'MedicationRequest', match: PROFILE.meds, status: 'active' }),
		toolUse('e', 'get_fhir_resource', { resource_type: 'Encounter', limit: 10 }),
	],
};

const hist = replayItems('history');
const meds = replayItems('medications');
const FACTS = {
	clinical_question: 'Evaluate for acute infarct.',
	sections: [
		{
			key: 'history',
			items: [
				...hist.map((i) => ({ text: i.text, sources: i.src })),
				{ text: 'Asthma · since April 1981 · active', sources: [asthmaRef] }, // not shown to the model
				{ text: 'Essential hypertension · since 2011', sources: hist[1].src }, // wrong year
				{ text: 'Seizure disorder', sources: [] }, // no source
			],
		},
		{ key: 'labs', items: [{ text: 'eGFR 157', sources: [] }] }, // labs come from code
		{ key: 'procedures', items: replayItems('procedures').map((i) => ({ text: i.text, sources: i.src })) },
		{
			key: 'medications',
			items: [
				...meds.map((i) => ({ text: i.text, sources: i.src })),
				{ text: 'lisinopril 20 MG Oral Tablet · active since Dec 29, 2025', sources: meds[1].src }, // wrong dose
			],
		},
	],
};

const GOOD_HISTORY = {
	text: '65-year-old man presenting with weakness. Prior cerebrovascular accident May 2022 treated with alteplase in May 2022; essential hypertension since November 2015 and a known seizure disorder. Evaluate for acute infarct.',
	fact_refs: ['P', 'H1', 'H2', 'H3', 'M4', 'Q'],
};
const BAD_HISTORY = { text: '65-year-old man with a stroke in May 2022 and hypertension since 2009. Evaluate for acute infarct.', fact_refs: ['P', 'H1', 'H2', 'Q'] };

async function run(script: Parameters<typeof fakeClaude>[0], opts: { fresh?: boolean } = { fresh: true }) {
	const fake = fakeClaude(script);
	const events: AgentEvent[] = [];
	const summary = await runAgent(agentEnv(), ACC, (e) => events.push(e), { fetcher: fake.fetcher, fresh: opts.fresh });
	const briefing = events.find((e) => e.event === 'briefing')?.data as Briefing | undefined;
	return { events, summary, briefing, calls: fake.calls };
}

const section = (b: Briefing, key: string) => b.sections.find((s) => s.key === key)!.items;

describe('a full run for ACC-260418', () => {
	const happy = { retrieve: () => RETRIEVE, facts: () => text(FACTS), history: (_b: Body, n: number) => text(n === 1 ? BAD_HISTORY : GOOD_HISTORY) };

	it('emits the contract events in order and ends ready to send', async () => {
		const { events, summary } = await run(happy);
		expect(summary.ok).toBe(true);
		const kinds = events.map((e) => e.event);
		expect(kinds.at(-1)).toBe('done');
		expect(kinds.indexOf('briefing')).toBeLessThan(kinds.indexOf('history_draft'));
		expect(kinds).not.toContain('error');
		const stages = events.filter((e) => e.event === 'stage').map((e) => `${e.data.stage}:${e.data.status}`);
		expect(stages).toEqual(['1:running', '1:complete', '2:running', '2:complete', '3:running', '3:complete', '4:running', '4:complete', '5:complete']);
		const stepStages = events.filter((e) => e.event === 'step').map((e) => e.data.stage);
		expect(stepStages).toEqual([...stepStages].sort((a, b) => a - b));
		expect(events.find((e) => e.event === 'step' && e.data.chip === 'Clinical question: Evaluate for acute infarct.')).toBeDefined();
	});

	it('keeps the replay facts and drops the unsupported ones with a reason', async () => {
		const { briefing, summary } = await run(happy);
		expect(section(briefing!, 'history').map((i) => (i as Item).src)).toEqual(hist.map((i) => i.src));
		expect(section(briefing!, 'procedures').map((i) => (i as Item).text)).toEqual(replayItems('procedures').map((i) => i.text));
		expect(section(briefing!, 'medications').map((i) => (i as Item).src)).toEqual(meds.map((i) => i.src));
		const reasons = summary.dropped.map((d) => d.reason);
		expect(reasons).toEqual([
			`cites ${asthmaRef}, which the model was not shown in this run`,
			'no source',
			'labs come from code, not the model',
			// Repairable rejections are recorded after the repair round, which this fake skips.
			'date 2011 is not in its sources',
			'number 20 is not in its sources',
		]);
	});

	it('computes labs, gaps and the left-out list in code, as the replay does', async () => {
		const { briefing } = await run(happy);
		const labs = section(briefing!, 'labs') as LabItem[];
		const replayLabs = replayItems('labs') as unknown as LabItem[];
		expect(labs.map((l) => [l.lab, l.last, l.date, l.trend, l.src, l.flagCode])).toEqual(
			replayLabs.map((l) => [l.lab, l.last, l.date, l.trend, l.src, l.flagCode]),
		);
		// build.py's coded gap rules are the model's now (FACTS gives none); code keeps its safety absences.
		expect(briefing!.missing).toEqual([NO_ALLERGIES, NO_DEVICES]);
		expect(briefing!.discrepancies).toEqual([]);
		// The replay withheld findings, minor conditions and social history; the live list names them too.
		// The live list (newest first, 12 shown) now has more to choose from, so the replay's own
		// left-out conditions are counted, not shown: every one is still left out.
		expect(briefing!.leftOut).toHaveLength(12);
		expect(briefing!.leftOutCount).toBeGreaterThan(exam.leftOut.length);
		expect(briefing!.question).toBe('Evaluate for acute infarct.');
		expect(briefing!.technique).toBe(exam.technique);
	});

	it('shows no item without a source that resolves', async () => {
		const { briefing } = await run(happy);
		const refs = [...briefing!.sections.flatMap((s) => s.items.flatMap((i) => i.src)), ...briefing!.discrepancies.flatMap((d) => d.src)];
		for (const s of briefing!.sections) for (const i of s.items) expect(i.src.length, `${s.key}: ${JSON.stringify(i)}`).toBeGreaterThan(0);
		for (const ref of refs) expect(await getDocument(env.FHIR, PID, ref), ref).not.toBeNull();
	});

	it('rejects a history with a date its facts do not hold, and keeps the corrected one', async () => {
		const { events, calls } = await run(happy);
		expect(calls.filter((c) => c.kind === 'history')).toHaveLength(2);
		const rejected = events.find((e) => e.event === 'step' && e.data.chip.startsWith('Draft rejected'));
		expect((rejected!.data as { payload: { reason: string } }).payload.reason).toBe('date 2009 is not in its sources.');
		expect(calls.filter((c) => c.kind === 'review')).toHaveLength(1); // only the draft that passed code is reviewed
		expect(events.find((e) => e.event === 'history_draft')!.data).toEqual(GOOD_HISTORY);
	});

	it('gives the history writer every verified fact and nothing unverified; the prompt decides what belongs', async () => {
		const { calls } = await run(happy);
		const prompt = String(calls.find((c) => c.kind === 'history')!.body.messages[0].content);
		expect(prompt).toContain('P: 65-year-old man');
		expect(prompt).toContain('H1: ');
		expect(prompt).toMatch(/L\d: eGFR 157/); // kidney function is there; HISTORY_SYSTEM says when to leave it out
		expect(prompt).toContain(`G1: ${NO_ALLERGIES}`);
		expect(prompt).not.toContain('Asthma');
		expect(prompt).not.toContain('20 MG');
	});

	it('sends requests the model accepts: no sampling parameters, no forced tool choice, thinking off', async () => {
		const { calls } = await run(happy);
		for (const c of calls) {
			expect(c.body.model).toBe('claude-sonnet-5-5');
			expect(c.body.temperature).toBeUndefined();
			expect(c.body.thinking).toEqual({ type: 'between_tools' });
			expect(c.body.output_config?.effort).toBe('medium');
			if (c.body.tool_choice) expect(c.body.tool_choice.type).toBe('auto');
			expect(c.headers.get('anthropic-version')).toBe(API_VERSION);
			expect(c.headers.get('x-api-key')).toBe('test-key');
		}
		expect(calls.find((c) => c.kind === 'facts')!.body.output_config!.format!.type).toBe('json_schema');
	});
});

describe('repeated records', () => {
	it('a fact naming the first of repeated records also cites that record', async () => {
		const lisinopril = meds[1].src[0];
		const facts = {
			clinical_question: 'Evaluate for acute infarct.',
			sections: [{ key: 'medications', items: [{ text: 'lisinopril 10 MG Oral Tablet · active since Nov 2, 2015, latest Dec 29, 2025', sources: [lisinopril] }] }],
		};
		const history = { text: '65-year-old man on lisinopril since November 2015. Evaluate for acute infarct.', fact_refs: ['P', 'M1', 'Q'] };
		const { briefing } = await run({ retrieve: () => RETRIEVE, facts: () => text(facts), history: () => text(history) });
		const item = section(briefing!, 'medications')[0] as Item;
		expect(item.src).toHaveLength(2);
		expect(item.src[0]).toBe(lisinopril);
		const first = await getDocument(env.FHIR, PID, item.src[1]);
		expect(first!.record).toMatchObject({ date: '2015-11-02', display: 'lisinopril 10 MG Oral Tablet' });
	});
});

describe('tool calls', () => {
	const facts = { clinical_question: 'Evaluate for acute infarct.', sections: [{ key: 'history', items: [{ text: hist[0].text, sources: hist[0].src }] }] };
	const history = { text: '65-year-old man with a prior cerebrovascular accident in May 2022. Evaluate for acute infarct.', fact_refs: ['P', 'H1', 'Q'] };

	it(`caps the model at ${MAX_TOOL_CALLS} record requests`, async () => {
		const many: Reply = {
			stop_reason: 'tool_use',
			content: Array.from({ length: 14 }, (_, i) => toolUse(`t${i}`, 'get_fhir_resource', { resource_type: 'Condition', match: PROFILE.cond })),
		};
		const { calls, summary } = await run({ retrieve: () => many, facts: () => text(facts), history: () => text(history) });
		expect(summary.toolCalls).toBe(MAX_TOOL_CALLS);
		const results = (calls.find((c) => c.kind === 'facts')!.body.messages.at(-1)!.content as ContentBlock[]).filter((b) => b.type === 'tool_result') as ToolResult[];
		expect(results).toHaveLength(14);
		expect(results.filter((r) => r.is_error)).toHaveLength(2);
		expect(String(results.at(-1)!.content)).toMatch(/limit of 12 calls/);
	});

	it('returns invalid arguments to the model as errors instead of running them', async () => {
		const bad: Reply = {
			stop_reason: 'tool_use',
			content: [
				toolUse('a', 'get_fhir_resource', { resource_type: 'Claim' }),
				toolUse('b', 'get_fhir_resource', { resource_type: 'Condition', match: '(a+)+$' }),
				toolUse('c', 'get_fhir_resource', { resource_type: 'Condition', patient_id: 'someone-else' }),
				toolUse('d', 'get_fhir_resource', { resource_type: 'Condition', limit: 1000 }),
				toolUse('e', 'get_fhir_resource', { resource_type: 'Condition', match: PROFILE.cond }),
			],
		};
		const { calls } = await run({ retrieve: () => bad, facts: () => text(facts), history: () => text(history) });
		const results = (calls.find((c) => c.kind === 'facts')!.body.messages.at(-1)!.content as ContentBlock[]).filter((b) => b.type === 'tool_result') as ToolResult[];
		expect(results.map((r) => Boolean(r.is_error))).toEqual([true, true, true, true, false]);
		expect(String(results[2].content)).toMatch(/unknown argument: patient_id/);
	});

	it('nudges a model that states the question but fetches nothing, answering its call first', async () => {
		const onlyQuestion: Reply = { stop_reason: 'tool_use', content: [toolUse('q', 'state_clinical_question', { question: 'Evaluate for acute infarct.' })] };
		const { calls, summary } = await run({
			retrieve: (_b, n) => (n === 1 ? onlyQuestion : { stop_reason: 'tool_use', content: RETRIEVE.content.slice(1) }),
			facts: () => text(facts),
			history: () => text(history),
		});
		expect(summary.ok).toBe(true);
		const nudge = calls.filter((c) => c.kind === 'retrieve')[1].body.messages.at(-1)!.content as ContentBlock[];
		expect(nudge.map((b) => b.type)).toEqual(['tool_result', 'text']);
	});

	it('lets the model fetch more records before answering', async () => {
		const { calls, events } = await run({
			retrieve: () => RETRIEVE,
			facts: (_b, n) => (n === 1 ? { stop_reason: 'tool_use', content: [toolUse('n', 'get_fhir_resource', { resource_type: 'DocumentReference', limit: 3 })] } : text(facts)),
			history: () => text(history),
		});
		expect(calls.filter((c) => c.kind === 'facts')).toHaveLength(2);
		expect(events.some((e) => e.event === 'step' && e.data.chip === 'Tool call: get_fhir_resource (DocumentReference)' && e.data.stage === 2)).toBe(true);
	});
});

describe('failures', () => {
	it('returns the code-verified briefing and a clear error when the model fails mid-run', async () => {
		const manifestSha = JSON.parse(fixtures[`./fixtures/fhir/${PID}/manifest.json`]).source.sha256;
		await env.RUNS.delete(cacheKey(ACC, manifestSha, env.MODEL));
		const { events, summary, briefing } = await run({
			retrieve: () => RETRIEVE,
			facts: () => Response.json({ type: 'error', error: { type: 'api_error', message: 'Internal error' } }, { status: 500 }),
		});
		expect(summary.ok).toBe(false);
		const error = events.at(-1)!;
		expect(error.event).toBe('error');
		expect(error.data).toEqual({ stage: 2, message: 'Claude API returned 500 (api_error: Internal error)', partial: true });
		expect(section(briefing!, 'labs')).toHaveLength(3);
		expect(section(briefing!, 'history')).toEqual([]);
		expect(events.some((e) => e.event === 'history_draft')).toBe(false);
		expect(await env.RUNS.get(cacheKey(ACC, manifestSha, env.MODEL))).toBeNull(); // failed runs are not cached
	});

	it('gives up on a history that fails verification twice', async () => {
		const { events } = await run({ retrieve: () => RETRIEVE, facts: () => text(FACTS), history: () => text(BAD_HISTORY) });
		expect(events.at(-1)).toEqual({
			event: 'error',
			data: { stage: 4, message: 'The drafted history did not pass verification: date 2009 is not in its sources.', partial: true },
		});
		expect(events.some((e) => e.event === 'briefing')).toBe(true);
	});

	it('stops at the time budget and returns what is verified so far', async () => {
		const fake = scripted({ retrieve: () => RETRIEVE as never, facts: hang });
		const events: AgentEvent[] = [];
		const t0 = Date.now();
		const summary = await runAgent(agentEnv(), ACC, (e) => events.push(e), { fetcher: fake.fetcher, fresh: true, budgetMs: 1500 });
		expect(Date.now() - t0).toBeLessThan(5000);
		expect(summary.ok).toBe(false);
		expect(events.at(-1)).toEqual({ event: 'error', data: { stage: 2, message: 'The model did not answer in time', partial: true } });
		expect(events.some((e) => e.event === 'briefing')).toBe(true);
	});

	it('reports a refusal as an error', async () => {
		const { events } = await run({ retrieve: () => ({ stop_reason: 'refusal', content: [] }) });
		expect(events.at(-1)!.data).toMatchObject({ stage: 1, message: 'The model declined this request', partial: true });
	});
});

describe('the run cache', () => {
	it('serves a finished run from KV without calling the model again', async () => {
		const first = await run({ retrieve: () => RETRIEVE, facts: () => text(FACTS), history: () => text(GOOD_HISTORY) }, { fresh: true });
		expect(first.summary.ok).toBe(true);
		const second = await run({}, { fresh: false });
		expect(second.calls).toHaveLength(0);
		expect(second.summary.cached).toBe(true);
		expect(second.events).toEqual(first.events);
	});
});

describe('facts from notes', () => {
	const history = { text: '65-year-old man with hypertension. Evaluate for acute infarct.', fact_refs: ['P', 'H1', 'Q'] };
	/** The notes read_notes returned to the model, from the tool result in the facts call. */
	const notesShown = (b: Body) => {
		for (const m of b.messages) {
			if (typeof m.content === 'string') continue;
			for (const c of m.content as unknown as ToolResult[]) {
				if (c.type === 'tool_result' && c.tool_use_id === 'n') return (JSON.parse(c.content) as { notes: { ref: string; date: string; text: string }[] }).notes;
			}
		}
		throw new Error('no read_notes result');
	};
	const retrieve: Reply = { stop_reason: 'tool_use', content: [...(RETRIEVE as { content: ContentBlock[] }).content, toolUse('n', 'read_notes', { match: 'hypertension', limit: 5 })] };

	it('keeps a fact whose quote the cited note says, and drops a misquote, a missing quote and a date the note does not give', async () => {
		let note = { ref: '', date: '', text: '' };
		const facts = (b: Body) => {
			note = notesShown(b)[0];
			const said = /[^.\n]*hypertension[^.\n]*/i.exec(note.text)![0].trim();
			return text({
				clinical_question: 'Evaluate for acute infarct.',
				sections: [
					{
						key: 'history',
						items: [
							{ text: 'Hypertension', sources: [note.ref], quotes: [said.replace(/\s+/g, '  ').toUpperCase()] }, // case and spacing differ: still the note's words
							{ text: 'Right nephrectomy', sources: [note.ref], quotes: ['s/p right nephrectomy'] }, // not in the note
							{ text: 'Hypertension · per the note', sources: [note.ref], quotes: [] }, // no quote
							{ text: `Hypertension · since ${Number(note.date.slice(0, 4)) - 3}`, sources: [note.ref], quotes: [said] }, // a year the note does not give
						],
					},
				],
			});
		};
		const { briefing, summary, events } = await run({ retrieve: () => retrieve, facts, history: () => text(history) });
		const kept = section(briefing!, 'history') as Item[];
		expect(kept.map((i) => i.text)).toContain('Hypertension');
		expect(kept.find((i) => i.text === 'Hypertension')!.quote).toMatch(/HYPERTENSION/);
		const reasons = summary.dropped.map((d) => `${d.text}: ${d.reason}`).join('\n');
		expect(reasons).toMatch(/Right nephrectomy: quotes "s\/p right nephrectomy", which the cited note does not say/);
		expect(reasons).toMatch(/per the note: cites a note without quoting/);
		expect(reasons).toMatch(/since \d{4}: date \d{4} is not in its sources/);
		expect(events.some((e) => e.event === 'step' && /read_notes/.test((e.data as { chip: string }).chip))).toBe(true);
	});

	it('keeps prior imaging from a note in its own section, checked the same way, with I fact ids', async () => {
		const facts = (b: Body) => {
			const note = notesShown(b)[0];
			const said = /[^.\n]*hypertension[^.\n]*/i.exec(note.text)![0].trim();
			return text({
				clinical_question: 'Evaluate for acute infarct.',
				sections: [
					{
						key: 'imaging',
						items: [
							{ text: 'Hypertension · date not documented (mentioned in a note; report not in chart)', sources: [note.ref], quotes: [said] },
							{ text: 'CT head · date not documented', sources: [note.ref], quotes: ['CT head showed old infarct'] }, // not in the note
							{ text: `${(note as { title?: string }).title} · ${note.date.slice(0, 4)}`, sources: [note.ref], quotes: [said] }, // named by the record's own title
						],
					},
				],
			});
		};
		const { briefing, summary } = await run({ retrieve: () => retrieve, facts, history: () => text(history) });
		expect((section(briefing!, 'imaging') as Item[]).map((i) => i.text)).toHaveLength(2);
		expect((section(briefing!, 'imaging') as Item[])[0].text).toBe('Hypertension · date not documented (mentioned in a note; report not in chart)');
		expect(summary.dropped.map((d) => d.text)).toContain('CT head · date not documented');
		expect(briefingFacts(briefing!, { birthDate: '1960-01-01', gender: 'male' }).map((f) => f.id)).toContain('I1');
		// The note it cites is listed for the citations' labels, marked cited, with its date.
		const doc = Object.entries(briefing!.docs!).find(([, d]) => d.cited)!;
		expect(doc[0]).toMatch(/^DocumentReference\//);
		expect(doc[1].date).toMatch(/^\d{4}-\d{2}-\d{2}/);
		expect(doc[1].scan).toBeUndefined();
	});

	it('sends rejected facts back once with the reasons, and keeps a repair that passes the same checks', async () => {
		const facts = (b: Body, n: number) => {
			const note = notesShown(b)[0];
			const said = /[^.\n]*hypertension[^.\n]*/i.exec(note.text)![0].trim();
			const year = Number(note.date.slice(0, 4)) - 3;
			if (n === 1) {
				return text({ clinical_question: 'Evaluate for acute infarct.', sections: [{ key: 'history', items: [{ text: `Hypertension · since ${year}`, sources: [note.ref], quotes: [said] }] }] });
			}
			const last = b.messages.at(-1)!;
			expect(String(last.content)).toMatch(new RegExp(`Hypertension · since ${year}": date ${year} is not in its sources`));
			return text({ clinical_question: 'Evaluate for acute infarct.', sections: [{ key: 'history', items: [{ text: 'Hypertension', sources: [note.ref], quotes: [said] }] }] });
		};
		const { briefing, summary, calls, events } = await run({ retrieve: () => retrieve, facts, history: () => text(history) });
		expect(calls.filter((c) => c.kind === 'facts')).toHaveLength(2);
		expect((section(briefing!, 'history') as Item[]).map((i) => i.text)).toContain('Hypertension');
		// Repaired and kept, so not dropped; the rejected version is in the repair step's sent_back.
		expect(summary.dropped).toEqual([]);
		const step = events.find((e) => e.event === 'step' && /sent back: 1 repaired/.test((e.data as { chip: string }).chip));
		expect((step!.data as { payload: { sent_back: { text: string }[] } }).payload.sent_back[0].text).toMatch(/since \d{4}/);
	});

	it('counts only new facts as repaired, and a kept fact given again is not dropped from a full section', async () => {
		// Seven history facts kept and one rejected; the repair gives the fixed one first, which
		// fills the section to its cap of 8, then repeats every kept fact, as models often do.
		const keptHistory = [...hist.map((i) => ({ text: i.text, sources: i.src })), ...hist.slice(0, 3).map((i) => ({ text: i.text.split(' · ')[0], sources: i.src }))];
		const keptMeds = meds.map((i) => ({ text: i.text, sources: i.src }));
		const facts = (_b: Body, n: number) =>
			text({
				clinical_question: 'Evaluate for acute infarct.',
				sections: [
					{ key: 'history', items: n === 1 ? [...keptHistory, { text: 'Essential hypertension · since 2011', sources: hist[1].src }] : [{ text: 'Essential hypertension · since November 2015', sources: hist[1].src }, ...keptHistory] },
					{ key: 'medications', items: keptMeds },
				],
				conflicts: [],
				gaps: [],
			});
		const { briefing, summary, calls, events } = await run({ retrieve: () => RETRIEVE, facts, history: () => text(GOOD_HISTORY) });
		expect(calls.filter((c) => c.kind === 'facts')).toHaveLength(2);
		expect(section(briefing!, 'history')).toHaveLength(8);
		expect(summary.dropped).toEqual([]);
		const chips = events.filter((e) => e.event === 'step').map((e) => (e.data as { chip: string }).chip);
		expect(chips).toContain('1 rejected fact sent back: 1 repaired');
		const done = events.find((e) => e.event === 'stage' && e.data.stage === 3 && e.data.status === 'complete')!;
		expect((done.data as { detail: string }).detail).toMatch(/^12 facts checked: 12 kept, 0 dropped/);
	});

	it('accepts the cited note’s own date, and no date the note does not give', async () => {
		const facts = (b: Body) => {
			const note = notesShown(b)[0];
			const said = /[^.\n]*hypertension[^.\n]*/i.exec(note.text)![0].trim();
			const month = new Date(`${note.date}T12:00:00Z`).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
			return text({
				clinical_question: 'Evaluate for acute infarct.',
				sections: [
					{
						key: 'history',
						items: [
							{ text: `Hypertension · ${month} ${note.date.slice(0, 4)}`, sources: [note.ref], quotes: [said] }, // the note's date as the event's
							{ text: `Hypertension · noted ${month} ${note.date.slice(0, 4)}`, sources: [note.ref], quotes: [said] }, // says when it was noted
						],
					},
				],
			});
		};
		const { briefing, summary } = await run({ retrieve: () => retrieve, facts, history: () => text(history) });
		// Both stand on the note's date; whether a date belongs to the event is the review pass's call.
		expect((section(briefing!, 'history') as Item[]).map((i) => i.text).filter((t) => /Hypertension/.test(t))).toHaveLength(2);
		expect(summary.dropped).toEqual([]);
	});
});

describe('conflicts, gaps and safety from the model', () => {
	const hyper = () => hist[1].src[0];
	const facts = (extra: Record<string, unknown>) => () =>
		text({ clinical_question: 'Evaluate for acute infarct.', sections: [{ key: 'history', items: hist.map((i) => ({ text: i.text, sources: i.src, quotes: [] })) }], conflicts: [], gaps: [], ...extra });

	it('keeps a conflict that cites each side and drops one that cites only one record', async () => {
		const both = { text: 'Condition list: hypertension since November 2015; clopidogrel list since May 24, 2022', sources: [hyper(), meds[2].src[0]], quotes: [] };
		const one = { text: 'Hypertension listed twice', sources: [hyper()], quotes: [] };
		const { briefing, summary } = await run({ retrieve: () => RETRIEVE, facts: facts({ conflicts: [both, one] }), history: () => text(GOOD_HISTORY) });
		expect(briefing!.discrepancies.map((d) => d.text)).toEqual([both.text]);
		expect(summary.dropped).toContainEqual({ section: 'conflicts', text: one.text, reason: 'a conflict cites only one source; cite each record that disagrees' });
	});

	it('adds the model’s gaps after code’s, dropping one with a date no record gives', async () => {
		const { briefing, summary } = await run({
			retrieve: () => RETRIEVE,
			facts: facts({ gaps: ['No cardiac rhythm monitoring after the May 2022 stroke', 'No echocardiogram since March 2003'] }),
			history: () => text(GOOD_HISTORY),
		});
		expect(briefing!.missing).toEqual([NO_ALLERGIES, NO_DEVICES, 'No cardiac rhythm monitoring after the May 2022 stroke']);
		expect(summary.dropped).toContainEqual({ section: 'gaps', text: 'No echocardiogram since March 2003', reason: 'date 2003-3 is not in its sources' });
	});

	it('takes safety facts from the model beside code’s, checked the same way', async () => {
		const { briefing, summary } = await run({
			retrieve: () => RETRIEVE,
			facts: facts({ sections: [{ key: 'safety', items: [{ text: 'Hypertension · since November 2015', sources: [hyper()], quotes: [] }, { text: 'Pacemaker', sources: [], quotes: [] }] }] }),
			history: () => text({ text: '65-year-old man. Evaluate for acute infarct.', fact_refs: ['P', 'Q'] }),
		});
		expect((section(briefing!, 'safety') as Item[]).map((i) => i.text)).toEqual(['Hypertension · since November 2015']);
		expect(summary.dropped).toContainEqual({ section: 'safety', text: 'Pacemaker', reason: 'no source' });
	});
});

describe('the review pass', () => {
	const happy = { retrieve: () => RETRIEVE, facts: () => text(FACTS) };

	it('rejects a draft the review finds an error in, sends the reason back, and reviews the rewrite', async () => {
		const first = { text: '65-year-old man on alteplase. Evaluate for acute infarct.', fact_refs: ['P', 'M4', 'Q'] };
		const { events, calls } = await run({
			...happy,
			history: (_b, n) => text(n === 1 ? first : GOOD_HISTORY),
			review: (_b, n) => text({ problems: n === 1 ? [{ kind: 'misstatement', words: 'on alteplase', fact: '', fact_says: '', fix: 'Alteplase was given once in May 2022; do not write that he is on it.' }] : [] }),
		});
		expect(calls.filter((c) => c.kind === 'review')).toHaveLength(2);
		const second = calls.filter((c) => c.kind === 'history')[1].body.messages.at(-1)!;
		expect(String(second.content)).toContain('Alteplase was given once in May 2022');
		expect(events.find((e) => e.event === 'history_draft')!.data).toEqual(GOOD_HISTORY);
		const review = String(calls.find((c) => c.kind === 'review')!.body.messages[0].content);
		expect(review).toContain('<history>\n65-year-old man on alteplase.');
		expect(review).toContain('M4: Alteplase given May 24, 2022');
	});

	it('ignores a misstatement whose words are not in the draft, and never blocks on an omission', async () => {
		const { events, summary, calls } = await run({
			...happy,
			history: () => text(GOOD_HISTORY),
			review: () =>
				text({
					problems: [
						{ kind: 'misstatement', words: 'metastatic disease', fact: 'H1', fix: 'No fact gives metastases.' },
						{ kind: 'misstatement', words: 'essential hypertension', fact: 'Z9', fact_says: 'hypertension', fix: 'No such fact.' },
						// Names a real fact but quotes words it does not contain: a preference, not a contradiction.
						{ kind: 'misstatement', words: 'Evaluate', fact: 'Q', fact_says: 'words the question never says', fix: 'Word it differently.' },
						{ kind: 'omission', words: '', fact: 'H2', fix: 'Give the side of the stroke.' },
					],
				}),
		});
		expect(summary.ok).toBe(true);
		expect(calls.filter((c) => c.kind === 'history')).toHaveLength(4); // the omission asked for three times, then accepted
		expect(events.find((e) => e.event === 'history_draft')!.data).toEqual(GOOD_HISTORY);
		const review = events.find((e) => e.event === 'step' && e.data.chip.startsWith('Review:'))!.data as { payload: { ignored: string[] } };
		expect(review.payload.ignored).toHaveLength(3);
	});

	it('never accepts a draft the review keeps finding an error in', async () => {
		const { events, summary } = await run({ ...happy, history: () => text(GOOD_HISTORY), review: () => text({ problems: [{ kind: 'misstatement', words: 'a known seizure disorder', fact: '', fact_says: '', fix: 'The seizure disorder is family history.' }] }) });
		expect(summary.ok).toBe(false);
		expect(events.at(-1)).toMatchObject({ event: 'error', data: { stage: 4, message: 'The drafted history did not pass verification: "a known seizure disorder": The seizure disorder is family history.' } });
		expect(events.some((e) => e.event === 'history_draft')).toBe(false);
		// The block came only after a second, independent review found the same error.
		expect(events.some((e) => e.event === 'step' && /Second review: the error is confirmed/.test((e.data as { chip: string }).chip))).toBe(true);
	});

	it('never accepts the last draft when a review cannot be read', async () => {
		// The first review of every draft is unreadable: no second review can clear it.
		const unread = await run({ ...happy, history: () => text(GOOD_HISTORY), review: () => text('not json') });
		expect(unread.summary.ok).toBe(false);
		expect(unread.events.some((e) => e.event === 'history_draft')).toBe(false);
		// The last draft's first review objects and its second cannot be read: the objection stands.
		const objection = { kind: 'misstatement', words: 'a known seizure disorder', fact: '', fact_says: '', fix: 'The seizure disorder is family history.' };
		const second = await run({ ...happy, history: () => text(GOOD_HISTORY), review: (_b, n) => (n === 5 ? text('not json') : text({ problems: [objection] })) });
		expect(second.summary.ok).toBe(false);
		expect(second.events.some((e) => e.event === 'history_draft')).toBe(false);
	});

	it('asks again for a fourth sentence, and never withholds a history for it', async () => {
		const four = { ...GOOD_HISTORY, text: GOOD_HISTORY.text.replace('; essential hypertension', '. Essential hypertension') };
		const { events, summary, calls } = await run({ ...happy, history: () => text(four) });
		expect(summary.ok).toBe(true);
		expect(calls.filter((c) => c.kind === 'history')).toHaveLength(4); // asked three times, then accepted
		expect(events.find((e) => e.event === 'history_draft')!.data).toEqual(four);
	});

	it('accepts the last draft when a second review does not confirm the error', async () => {
		// Reviews 1 to 4 object; the second review of the last draft (call 5) finds nothing.
		const objection = { kind: 'misstatement', words: 'a known seizure disorder', fact: '', fact_says: '', fix: 'Write the date exactly.' };
		const { events, summary, calls } = await run({ ...happy, history: () => text(GOOD_HISTORY), review: (_b, n) => text({ problems: n <= 4 ? [objection] : [] }) });
		expect(summary.ok).toBe(true);
		expect(calls.filter((c) => c.kind === 'review')).toHaveLength(5);
		expect(events.find((e) => e.event === 'history_draft')!.data).toEqual(GOOD_HISTORY);
		expect(events.some((e) => e.event === 'step' && /no error confirmed; draft accepted/.test((e.data as { chip: string }).chip))).toBe(true);
	});
});
