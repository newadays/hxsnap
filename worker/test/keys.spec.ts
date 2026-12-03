/**
 * Model connections (src/keys.ts, src/openai.ts): a signed-in user's own Anthropic or OpenAI key,
 * kept encrypted, pays for their model calls on the model they chose; the platform key is only
 * for the machine itself. Sign-in is on here, as in auth.spec.ts, and both providers are scripted
 * fakes: Claude's Messages API and OpenAI's Chat Completions.
 */
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from '../src/agent';
import { PROFILES } from '../src/config';
import worker from '../src/index';
import { offered, openKey, sealKey } from '../src/keys';
import { openAIBody, strictOk } from '../src/openai';
import { ASK_SCHEMA, FACTS_SCHEMA, HISTORY_SCHEMA, REVIEW_SCHEMA } from '../src/prompts';
import { budget, costOf } from '../src/spend';
import { type ContentBlock } from '../src/claude';
import { fakeClaude, giveKey, readSse, replayExam, seedFhir, text, toolUse } from './helpers';

const ON = { ...env, AUTH: undefined } as Env;
const PUBLIC = 'https://hxsnap-api.test';
const LOCAL = 'http://localhost:8787';
const ACC = 'ACC-260418';
const KEY = 'sk-ant-api03-userkey-AAAAAAAAAAAAAAAAAAAAAAAAwxyz';
const OKEY = 'sk-proj-userkey-BBBBBBBBBBBBBBBBBBBBBBBBopqr';

async function call(path: string, init: RequestInit = {}, token?: string, base = PUBLIC, e: Env = ON): Promise<Response> {
	const headers = new Headers(init.headers);
	if (token) headers.set('Authorization', `Bearer ${token}`);
	if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
	return worker.fetch(new Request(`${base}${path}`, { ...init, headers }) as Request<unknown, IncomingRequestCfProperties>, e, createExecutionContext());
}
async function signIn(user: string): Promise<string> {
	const r = await call('/api/auth/login', { method: 'POST', body: JSON.stringify({ user, password: 'demo' }) });
	expect(r.status).toBe(200);
	return ((await r.json()) as { token: string }).token;
}
const put = (path: string, body: unknown, token: string) => call(path, { method: 'PUT', body: JSON.stringify(body) }, token);
type State = { connections: { provider: string; hint: string; model: string }[]; active: string | null; spentToday: number; spentMonth: number; cap: number | null; models?: { provider: string; ids: string[] } };
const state = async (t: string) => (await (await call('/api/me/connections', {}, t)).json()) as State;

const exam = replayExam(ACC);
const item = (key: string) => exam.sections.find((s: { key: string }) => s.key === key).items as { text: string; src: string[] }[];
const HISTORY = '65-year-old man presenting with weakness. Prior cerebrovascular accident May 2022. Evaluate for acute infarct.';
const RETRIEVE: ContentBlock[] = [
	toolUse('q', 'state_clinical_question', { question: 'Evaluate for acute infarct.' }),
	toolUse('c', 'get_fhir_resource', { resource_type: 'Condition', match: PROFILES.neuro.cond }),
];
const ANSWERS = {
	facts: { clinical_question: 'Evaluate for acute infarct.', sections: [{ key: 'history', items: item('history').map((i) => ({ text: i.text, sources: i.src })) }] },
	history: { text: HISTORY, fact_refs: ['P', 'H1', 'Q'] },
	ask: { found: true, answer: 'Prior cerebrovascular accident, May 2022.', fact_refs: ['H1'] },
	review: { problems: [] },
};
const SCRIPT = {
	retrieve: () => ({ stop_reason: 'tool_use', content: RETRIEVE }),
	facts: () => text(ANSWERS.facts),
	history: () => text(ANSWERS.history),
	ask: () => text(ANSWERS.ask),
};

/** OpenAI's Chat Completions, answering the same script: tool calls first, then JSON answers. */
function openAIReply(body: { response_format?: { json_schema?: { schema?: { properties?: Record<string, unknown> } } } }): Response {
	const props = body.response_format?.json_schema?.schema?.properties ?? {};
	const usage = { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 400 } };
	if (!body.response_format) {
		const tool_calls = RETRIEVE.map((b) => {
			const t = b as { id: string; name: string; input: unknown };
			return { id: t.id, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.input) } };
		});
		return Response.json({ choices: [{ message: { content: null, tool_calls }, finish_reason: 'tool_calls' }], usage });
	}
	const answer = 'found' in props ? ANSWERS.ask : 'fact_refs' in props ? ANSWERS.history : 'problems' in props ? ANSWERS.review : ANSWERS.facts;
	return Response.json({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }], usage });
}

/** Both providers' fakes and their model lists. Records each call's provider, key and body. */
function providers(opts: { anthropicModels?: number; openaiModels?: number } = {}) {
	const claude = fakeClaude(SCRIPT);
	const calls: { provider: string; key: string; body: Record<string, unknown> }[] = [];
	const fetcher = (async (url: RequestInfo | URL, init?: RequestInit) => {
		const u = String(url);
		const h = new Headers(init?.headers as HeadersInit);
		if (u.startsWith('https://api.anthropic.com/v1/models')) {
			return Response.json({ data: [{ id: 'claude-haiku-5-5' }, { id: 'claude-sonnet-5-5' }, { id: 'claude-3-old' }] }, { status: opts.anthropicModels ?? 200 });
		}
		if (u === 'https://api.openai.com/v1/models') {
			return Response.json({ data: ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-realtime', 'gpt-6.2-sol-audio-preview', 'dall-e-3', 'whisper-1'].map((id) => ({ id })) }, { status: opts.openaiModels ?? 200 });
		}
		if (u === 'https://api.openai.com/v1/chat/completions') {
			const body = JSON.parse(String(init!.body));
			calls.push({ provider: 'openai', key: h.get('authorization') ?? '', body });
			return openAIReply(body);
		}
		calls.push({ provider: 'anthropic', key: h.get('x-api-key') ?? '', body: JSON.parse(String(init!.body)) });
		return claude.fetcher(url, init);
	}) as typeof fetch;
	vi.stubGlobal('fetch', fetcher);
	return calls;
}

async function run(token?: string, base = PUBLIC): Promise<AgentEvent[]> {
	return readSse(await call(`/api/studies/${ACC}/run${base === LOCAL ? '?fresh=1' : ''}`, { method: 'POST' }, token, base));
}
const ask = (t: string) => call(`/api/studies/${ACC}/ask`, { method: 'POST', body: JSON.stringify({ question: 'Any prior stroke?' }) }, t);
const auditCount = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM audit WHERE acc = ?').bind(ACC).first<{ n: number }>())!.n;

beforeAll(seedFhir);
beforeEach(async () => {
	await env.DB.batch(['sessions', 'user_keys', 'user_model', 'user_spend', 'audit', 'drafts', 'versions', 'marks', 'spend', 'ws_studies'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
	const { keys } = await env.RUNS.list();
	await Promise.all(keys.map((k) => env.RUNS.delete(k.name)));
});
afterEach(() => vi.unstubAllGlobals());

describe('keeping a key', () => {
	it('encrypts it so only the same account opens it, as the same provider', async () => {
		const { cipher, iv } = await sealKey(env, 'rad', KEY);
		expect(cipher).toMatch(/^v1:/);
		expect(cipher).not.toContain(KEY.slice(7));
		expect(await openKey(env, 'rad', cipher, iv)).toBe(KEY);
		await expect(openKey(env, 'admin', cipher, iv)).rejects.toThrow();
		await expect(openKey({ ...env, KEY_ENCRYPTION_KEY: btoa('x'.repeat(32)) } as Env, 'rad', cipher, iv)).rejects.toThrow();
		expect((await sealKey(env, 'rad', KEY)).cipher).not.toBe(cipher);
		// An OpenAI key does not open as an Anthropic one.
		const o = await sealKey(env, 'rad', OKEY, 'openai');
		expect(await openKey(env, 'rad', o.cipher, o.iv, 'openai')).toBe(OKEY);
		await expect(openKey(env, 'rad', o.cipher, o.iv, 'anthropic')).rejects.toThrow();
	});

	it('checks a key with its provider, saves it encrypted with a model, and never sends it back', async () => {
		const t = await signIn('rad');
		expect(await state(t)).toMatchObject({ connections: [], active: null, spentToday: 0, cap: null });
		providers();
		expect((await put('/api/me/connections/anthropic', { key: 'not-a-key' }, t)).status).toBe(400);
		const saved = await put('/api/me/connections/anthropic', { key: ` ${KEY} ` }, t);
		expect(saved.status).toBe(200);
		const body = await saved.text();
		expect(body).not.toContain(KEY);
		const s = JSON.parse(body) as State;
		// The first connection is the one runs use, on the recommended model; models HxSnap cannot price are not offered.
		expect(s).toMatchObject({ active: 'anthropic', connections: [{ provider: 'anthropic', hint: 'wxyz', model: 'claude-sonnet-5-5' }] });
		expect(s.models).toEqual({ provider: 'anthropic', ids: ['claude-sonnet-5-5', 'claude-haiku-5-5'] });
		const row = await env.DB.prepare('SELECT cipher FROM user_keys WHERE user = ?').bind('rad').first<{ cipher: string }>();
		expect(row!.cipher).not.toContain(KEY.slice(7));
		expect(await (await call('/api/me/connections', {}, t)).text()).not.toContain(KEY);
	});

	it('adds an OpenAI connection beside it, offering only chat models it can price, and switches on request', async () => {
		const t = await signIn('rad');
		providers();
		await put('/api/me/connections/anthropic', { key: KEY }, t);
		const o = (await (await put('/api/me/connections/openai', { key: OKEY }, t)).json()) as State;
		expect(o.active).toBe('anthropic'); // adding one does not switch
		expect(o.models!.ids).toEqual(['gpt-6.2-sol', 'gpt-6.2-astra']);
		expect(o.connections.map((c) => [c.provider, c.model])).toEqual([
			['anthropic', 'claude-sonnet-5-5'],
			['openai', 'gpt-6.2-sol'],
		]);
		expect(((await (await put('/api/me/connections/active', { provider: 'openai' }, t)).json()) as State).active).toBe('openai');
		// A model must be one the connection offers.
		expect((await put('/api/me/connections/openai/model', { model: 'gpt-realtime' }, t)).status).toBe(400);
		const m = (await (await put('/api/me/connections/openai/model', { model: 'gpt-6.2-astra' }, t)).json()) as State;
		expect(m.connections.find((c) => c.provider === 'openai')!.model).toBe('gpt-6.2-astra');
		expect(((await (await call('/api/me/connections/openai/models', {}, t)).json()) as { ids: string[] }).ids).toEqual(['gpt-6.2-sol', 'gpt-6.2-astra']);
	});

	it('refuses a key its provider does not accept, or the other provider’s key, and keeps nothing', async () => {
		const t = await signIn('rad');
		providers({ anthropicModels: 401 });
		const r = await put('/api/me/connections/anthropic', { key: KEY }, t);
		expect(r.status).toBe(400);
		expect(((await r.json()) as { error: string }).error).toBe('key_rejected');
		const wrong = await put('/api/me/connections/openai', { key: KEY }, t);
		expect(wrong.status).toBe(400);
		expect(((await wrong.json()) as { message: string }).message).toMatch(/Anthropic key/);
		expect(await env.DB.prepare('SELECT 1 FROM user_keys').first()).toBeNull();
	});

	it('says so when the server has no secret to encrypt keys with', async () => {
		const t = await signIn('rad');
		providers();
		const r = await call('/api/me/connections/anthropic', { method: 'PUT', body: JSON.stringify({ key: KEY }) }, t, PUBLIC, { ...ON, KEY_ENCRYPTION_KEY: undefined } as Env);
		expect(r.status).toBe(503);
	});

	it('is for signed-in users only, not the machine', async () => {
		expect((await call('/api/me/connections', {}, undefined, LOCAL)).status).toBe(400);
	});
});

describe('paying with the user’s connection', () => {
	it("calls Claude with the user's own key, never the platform's, and meters it on their account", async () => {
		const t = await signIn('rad');
		await giveKey('rad', KEY);
		const calls = providers();
		const platformBefore = (await budget(env)).spent;
		const events = await run(t);
		expect(events.some((e) => e.event === 'history_draft')).toBe(true);
		expect(calls.length).toBeGreaterThan(0);
		expect(new Set(calls.map((c) => `${c.provider} ${c.key}`))).toEqual(new Set([`anthropic ${KEY}`]));
		const s = await state(t);
		expect(s.spentToday).toBeGreaterThan(0);
		expect(s.spentMonth).toBeCloseTo(s.spentToday);
		expect((await budget(env)).spent).toBe(platformBefore);
		expect((await ask(t)).status).toBe(200);
		expect(new Set(calls.map((c) => c.key))).toEqual(new Set([KEY]));
	});

	it('runs on OpenAI with the user’s key as a Bearer token, and the facts are still verified', async () => {
		const t = await signIn('rad');
		await giveKey('rad', OKEY, 'openai');
		const calls = providers();
		const events = await run(t);
		const draft = events.find((e) => e.event === 'history_draft') as Extract<AgentEvent, { event: 'history_draft' }> | undefined;
		expect(draft?.data.text).toBe(HISTORY);
		expect(events.some((e) => e.event === 'error')).toBe(false);
		expect(calls.length).toBeGreaterThan(0);
		expect(calls.every((c) => c.provider === 'openai' && c.key === `Bearer ${OKEY}`)).toBe(true);
		expect(calls.every((c) => c.body.model === 'gpt-6.2-sol' && c.body.max_completion_tokens && !('max_tokens' in c.body))).toBe(true);
		// Spend priced as gpt-6.2-sol, cached input as a cache read.
		const s = await state(t);
		expect(s.spentToday).toBeCloseTo(calls.length * costOf({ input_tokens: 600, output_tokens: 50, cache_read_input_tokens: 400 }, 'openai:gpt-6.2-sol'), 6);
		expect((await ask(t)).status).toBe(200);
		expect(calls.at(-1)!.provider).toBe('openai');
	});

	it('switches provider with the connection the user picks, and falls back when it is removed', async () => {
		const t = await signIn('rad');
		await giveKey('rad', KEY);
		await giveKey('rad', OKEY, 'openai');
		const calls = providers();
		await run(t);
		expect(calls.at(-1)!.provider).toBe('openai');
		await put('/api/me/connections/active', { provider: 'anthropic' }, t);
		expect((await ask(t)).status).toBe(200);
		expect(calls.at(-1)!.provider).toBe('anthropic');
		// Removing the one in use moves runs to the other; removing the last leaves none.
		expect(((await (await call('/api/me/connections/anthropic', { method: 'DELETE' }, t)).json()) as State).active).toBe('openai');
		expect(((await (await call('/api/me/connections/openai', { method: 'DELETE' }, t)).json()) as State).active).toBeNull();
		const r = await ask(t);
		expect(r.status).toBe(403);
		expect(((await r.json()) as { error: string }).error).toBe('no_api_key');
	});

	it('keeps the platform key for the machine itself', async () => {
		const calls = providers();
		const events = await run(undefined, LOCAL);
		expect(events.some((e) => e.event === 'history_draft')).toBe(true);
		expect(new Set(calls.map((c) => `${c.provider} ${c.key}`))).toEqual(new Set(['anthropic test-key']));
		expect((await budget(env)).spent).toBeGreaterThan(0);
	});

	it('with no connection, serves a run already written but starts none, and records nothing', async () => {
		const t = await signIn('rad');
		const calls = providers();
		const refused = await run(t);
		const err = refused.find((e) => e.event === 'error') as Extract<AgentEvent, { event: 'error' }>;
		expect(err.data.code).toBe('no_api_key');
		expect(calls).toEqual([]);
		expect(await auditCount()).toBe(0);
		expect(await env.RUNS.get(`latest:${ACC}`)).toBeNull();

		await giveKey('rad', KEY);
		await run(t);
		const n = calls.length;
		await env.DB.batch([env.DB.prepare('DELETE FROM user_keys'), env.DB.prepare('DELETE FROM user_model')]);
		const served = await run(t);
		expect(served.some((e) => e.event === 'history_draft')).toBe(true);
		expect(served.some((e) => e.event === 'error')).toBe(false);
		expect(calls.length).toBe(n);
	});

	it('refuses a question or a steer without a connection, before anything is recorded', async () => {
		const t = await signIn('rad');
		await giveKey('rad', KEY);
		providers();
		await run(t);
		await env.DB.batch([env.DB.prepare('DELETE FROM user_keys'), env.DB.prepare('DELETE FROM user_model')]);
		const before = await auditCount();
		for (const [path, body] of [
			['ask', { question: 'Any prior stroke?' }],
			['steer', { focus: 'Lead with the stroke' }],
			['rewrite', { focus: 'Shorter' }],
		] as const) {
			const r = await call(`/api/studies/${ACC}/${path}`, { method: 'POST', body: JSON.stringify(body) }, t);
			expect(r.status).toBe(403);
			expect(((await r.json()) as { error: string }).error).toBe('no_api_key');
		}
		expect(await auditCount()).toBe(before);
	});
});

describe('the user’s own daily cap', () => {
	it('stops new model calls once reached, whichever provider runs', async () => {
		const t = await signIn('rad');
		expect((await put('/api/me/cap', { usd: 0.1 }, t)).status).toBe(400);
		expect(((await (await put('/api/me/cap', { usd: 0.5 }, t)).json()) as State).cap).toBe(0.5);
		await giveKey('rad', KEY);
		await giveKey('rad', OKEY, 'openai');
		providers();
		await run(t);
		await env.DB.prepare("UPDATE user_spend SET usd = 0.75 WHERE user = 'rad'").run();
		for (const provider of ['openai', 'anthropic']) {
			await put('/api/me/connections/active', { provider }, t);
			const r = await ask(t);
			expect(r.status).toBe(429);
			expect(((await r.json()) as { message: string }).message).toMatch(/your daily cap of \$0\.50/);
		}
		expect(((await (await put('/api/me/cap', { usd: null }, t)).json()) as State).cap).toBeNull();
		expect((await ask(t)).status).toBe(200);
	});
});

describe('OpenAI requests', () => {
	it('use strict structured outputs only where a schema allows them', () => {
		expect(strictOk({ type: 'object', properties: { a: { type: 'string' } }, required: ['a'], additionalProperties: false })).toBe(true);
		expect(strictOk({ type: 'object', properties: { a: { type: 'string' } }, required: [], additionalProperties: false })).toBe(false);
		expect(strictOk({ type: 'object', properties: { a: { type: 'string', maxLength: 5 } }, required: ['a'], additionalProperties: false })).toBe(false);
		for (const schema of [FACTS_SCHEMA, HISTORY_SCHEMA, REVIEW_SCHEMA, ASK_SCHEMA]) {
			const body = openAIBody({ apiKey: 'k', model: 'openai:gpt-6.2-sol', effort: 'medium' }, { system: 'S', messages: [{ role: 'user', content: 'x' }], maxTokens: 100, schema }, strictOk(schema));
			expect(body).toMatchObject({ model: 'gpt-6.2-sol', max_completion_tokens: 100, response_format: { type: 'json_schema', json_schema: { strict: strictOk(schema) } } });
			expect(body).not.toHaveProperty('max_tokens');
		}
	});

	it('ask again without strict mode when OpenAI refuses a schema', async () => {
		const t = await signIn('rad');
		await giveKey('rad', OKEY, 'openai');
		providers();
		await run(t);
		const stricts: unknown[] = [];
		const inner = globalThis.fetch;
		vi.stubGlobal('fetch', (async (url: RequestInfo | URL, init?: RequestInit) => {
			if (String(url).endsWith('/chat/completions')) {
				const body = JSON.parse(String(init!.body));
				stricts.push(body.response_format?.json_schema?.strict);
				if (body.response_format?.json_schema?.strict) return Response.json({ error: { code: 'invalid_json_schema', message: 'Invalid schema for response_format' } }, { status: 400 });
			}
			return inner(url, init);
		}) as typeof fetch);
		const r = await ask(t);
		expect(r.status).toBe(200);
		if (strictOk(ASK_SCHEMA)) expect(stricts.slice(0, 2)).toEqual([true, false]);
		else expect(stricts[0]).toBe(false);
	});

	it('price an unknown model at its provider’s dearest rate, and match dated ids', () => {
		const u = { input_tokens: 1_000_000, output_tokens: 0 };
		expect(costOf(u, 'openai:gpt-6.2-sol')).toBe(2);
		expect(costOf(u, 'openai:gpt-6.2-sol-2026-11-01')).toBe(2);
		expect(costOf(u, 'openai:some-new-model')).toBe(10);
		expect(costOf(u, 'claude-haiku-5-5')).toBe(0.1);
		expect(costOf(u, 'claude-unknown')).toBe(4);
		expect(offered('openai', ['gpt-6.2-sol', 'gpt-6.2-sol-audio-preview', 'o-unknown'])).toEqual(['gpt-6.2-sol']);
	});
});
