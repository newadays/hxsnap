/**
 * Bring your own key (src/keys.ts): a signed-in user's own Claude API key, kept encrypted, pays
 * for their model calls; the platform key is only for the machine itself. Sign-in is on here, as
 * in auth.spec.ts, and the Claude API is the scripted fake.
 */
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from '../src/agent';
import { PROFILES } from '../src/config';
import worker from '../src/index';
import { openKey, sealKey } from '../src/keys';
import { budget } from '../src/spend';
import { fakeClaude, giveKey, readSse, replayExam, seedFhir, text, toolUse } from './helpers';

const ON = { ...env, AUTH: undefined } as Env;
const PUBLIC = 'https://hxsnap-api.test';
const LOCAL = 'http://localhost:8787';
const ACC = 'ACC-260418';
const KEY = 'sk-ant-api03-userkey-AAAAAAAAAAAAAAAAAAAAAAAAwxyz';

async function call(path: string, init: RequestInit = {}, token?: string, base = PUBLIC): Promise<Response> {
	const headers = new Headers(init.headers);
	if (token) headers.set('Authorization', `Bearer ${token}`);
	if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
	return worker.fetch(new Request(`${base}${path}`, { ...init, headers }) as Request<unknown, IncomingRequestCfProperties>, ON, createExecutionContext());
}
async function signIn(user: string): Promise<string> {
	const r = await call('/api/auth/login', { method: 'POST', body: JSON.stringify({ user, password: 'demo' }) });
	expect(r.status).toBe(200);
	return ((await r.json()) as { token: string }).token;
}
const put = (path: string, body: unknown, token: string) => call(path, { method: 'PUT', body: JSON.stringify(body) }, token);

const exam = replayExam(ACC);
const item = (key: string) => exam.sections.find((s: { key: string }) => s.key === key).items as { text: string; src: string[] }[];
const SCRIPT = {
	retrieve: () => ({
		stop_reason: 'tool_use',
		content: [
			toolUse('q', 'state_clinical_question', { question: 'Evaluate for acute infarct.' }),
			toolUse('c', 'get_fhir_resource', { resource_type: 'Condition', match: PROFILES.neuro.cond }),
		],
	}),
	facts: () => text({ clinical_question: 'Evaluate for acute infarct.', sections: [{ key: 'history', items: item('history').map((i) => ({ text: i.text, sources: i.src })) }] }),
	history: () => text({ text: '65-year-old man presenting with weakness. Prior cerebrovascular accident May 2022. Evaluate for acute infarct.', fact_refs: ['P', 'H1', 'Q'] }),
	ask: () => text({ found: true, answer: 'Prior cerebrovascular accident, May 2022.', fact_refs: ['H1'] }),
};

/** The scripted Claude API, plus Anthropic's model list for checking a key: `models` is the status
 * it answers with. Records the key every model call was made with. */
function anthropic(models = 200) {
	const fake = fakeClaude(SCRIPT);
	const keys: string[] = [];
	const fetcher = (async (url: RequestInfo | URL, init?: RequestInit) => {
		const h = (init?.headers ?? {}) as Record<string, string>;
		if (String(url).startsWith('https://api.anthropic.com/v1/models')) return new Response('{"data":[]}', { status: models });
		keys.push(h['x-api-key']);
		return fake.fetcher(url, init);
	}) as typeof fetch;
	vi.stubGlobal('fetch', fetcher);
	return { keys, calls: fake.calls };
}

async function run(token?: string, base = PUBLIC): Promise<AgentEvent[]> {
	return readSse(await call(`/api/studies/${ACC}/run${base === LOCAL ? '?fresh=1' : ''}`, { method: 'POST' }, token, base));
}
const auditCount = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM audit WHERE acc = ?').bind(ACC).first<{ n: number }>())!.n;

beforeAll(seedFhir);
beforeEach(async () => {
	await env.DB.batch(['sessions', 'user_keys', 'user_spend', 'audit', 'drafts', 'versions', 'marks', 'spend'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
	const { keys } = await env.RUNS.list();
	await Promise.all(keys.map((k) => env.RUNS.delete(k.name)));
});
afterEach(() => vi.unstubAllGlobals());

describe('keeping a key', () => {
	it('encrypts it so only the same account opens it', async () => {
		const { cipher, iv } = await sealKey(env, 'rad', KEY);
		expect(cipher).toMatch(/^v1:/);
		expect(cipher).not.toContain(KEY.slice(7));
		expect(await openKey(env, 'rad', cipher, iv)).toBe(KEY);
		await expect(openKey(env, 'admin', cipher, iv)).rejects.toThrow();
		await expect(openKey({ ...env, KEY_ENCRYPTION_KEY: btoa('x'.repeat(32)) } as Env, 'rad', cipher, iv)).rejects.toThrow();
		// A new IV every time: the same key never seals the same way twice.
		expect((await sealKey(env, 'rad', KEY)).cipher).not.toBe(cipher);
	});

	it('checks a key with Anthropic, saves it encrypted and never sends it back', async () => {
		const t = await signIn('rad');
		expect(await (await call('/api/me/key', {}, t)).json()).toMatchObject({ key: null, spentToday: 0, cap: null, canStore: true });
		anthropic(200);
		expect((await put('/api/me/key', { key: 'not-a-key' }, t)).status).toBe(400);
		const saved = await put('/api/me/key', { key: ` ${KEY} ` }, t);
		expect(saved.status).toBe(200);
		const body = await saved.text();
		expect(body).not.toContain(KEY);
		expect(JSON.parse(body).key).toMatchObject({ hint: 'wxyz' });
		const row = await env.DB.prepare('SELECT cipher, hint FROM user_keys WHERE user = ?').bind('rad').first<{ cipher: string; hint: string }>();
		expect(row!.cipher).not.toContain(KEY.slice(7));
		expect(await (await call('/api/me/key', {}, t)).text()).not.toContain(KEY);
		expect(((await (await call('/api/me/key', { method: 'DELETE' }, t)).json()) as { key: unknown }).key).toBeNull();
	});

	it('refuses a key Anthropic does not accept, and keeps nothing', async () => {
		const t = await signIn('rad');
		anthropic(401);
		const r = await put('/api/me/key', { key: KEY }, t);
		expect(r.status).toBe(400);
		expect(((await r.json()) as { error: string }).error).toBe('key_rejected');
		expect(await env.DB.prepare('SELECT 1 FROM user_keys').first()).toBeNull();
	});

	it('says so when the server has no secret to encrypt keys with', async () => {
		const t = await signIn('rad');
		anthropic(200);
		const r = await worker.fetch(
			new Request(`${PUBLIC}/api/me/key`, { method: 'PUT', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ key: KEY }) }) as Request<unknown, IncomingRequestCfProperties>,
			{ ...ON, KEY_ENCRYPTION_KEY: undefined } as Env,
			createExecutionContext(),
		);
		expect(r.status).toBe(503);
	});

	it('is for signed-in users only, not the machine', async () => {
		expect((await call('/api/me/key', {}, undefined, LOCAL)).status).toBe(400);
	});
});

describe('paying with the user’s key', () => {
	it("calls the model with the user's own key, never the platform's, and meters it on their account", async () => {
		const t = await signIn('rad');
		await giveKey('rad', KEY);
		const fake = anthropic();
		const platformBefore = (await budget(env)).spent;
		const events = await run(t);
		expect(events.some((e) => e.event === 'history_draft')).toBe(true);
		expect(fake.keys.length).toBeGreaterThan(0);
		expect(new Set(fake.keys)).toEqual(new Set([KEY]));
		const mine = (await (await call('/api/me/key', {}, t)).json()) as { spentToday: number; spentMonth: number };
		expect(mine.spentToday).toBeGreaterThan(0);
		expect(mine.spentMonth).toBeCloseTo(mine.spentToday);
		expect((await budget(env)).spent).toBe(platformBefore);
		// A question about the study is paid the same way.
		const ask = await call(`/api/studies/${ACC}/ask`, { method: 'POST', body: JSON.stringify({ question: 'Any prior stroke?' }) }, t);
		expect(ask.status).toBe(200);
		expect(new Set(fake.keys)).toEqual(new Set([KEY]));
	});

	it('keeps the platform key for the machine itself', async () => {
		const fake = anthropic();
		const events = await run(undefined, LOCAL);
		expect(events.some((e) => e.event === 'history_draft')).toBe(true);
		expect(new Set(fake.keys)).toEqual(new Set(['test-key']));
		expect((await budget(env)).spent).toBeGreaterThan(0);
	});

	it('with no key, serves a run already written but starts none, and records nothing', async () => {
		const t = await signIn('rad');
		const fake = anthropic();
		const refused = await run(t);
		const err = refused.find((e) => e.event === 'error') as Extract<AgentEvent, { event: 'error' }>;
		expect(err.data.code).toBe('no_api_key');
		expect(fake.keys).toEqual([]);
		expect(await auditCount()).toBe(0);
		expect(await env.RUNS.get(`latest:${ACC}`)).toBeNull();

		// Once someone with a key has read the chart, the same run costs nothing to serve.
		await giveKey('rad', KEY);
		await run(t);
		const calls = fake.keys.length;
		await env.DB.prepare('DELETE FROM user_keys').run();
		const served = await run(t);
		expect(served.some((e) => e.event === 'history_draft')).toBe(true);
		expect(served.some((e) => e.event === 'error')).toBe(false);
		expect(fake.keys.length).toBe(calls);
	});

	it('refuses a question or a steer without a key, before anything is recorded', async () => {
		const t = await signIn('rad');
		await giveKey('rad', KEY);
		anthropic();
		await run(t);
		await env.DB.prepare('DELETE FROM user_keys').run();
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
	it('stops new model calls on their key once reached', async () => {
		const t = await signIn('rad');
		expect((await put('/api/me/key/cap', { usd: 2 }, t)).status).toBe(409); // no key yet
		await giveKey('rad', KEY);
		expect((await put('/api/me/key/cap', { usd: 0.1 }, t)).status).toBe(400);
		const capped = (await (await put('/api/me/key/cap', { usd: 0.5 }, t)).json()) as { cap: number };
		expect(capped.cap).toBe(0.5);
		anthropic();
		await run(t);
		await env.DB.prepare("UPDATE user_spend SET usd = 0.75 WHERE user = 'rad'").run();
		const r = await call(`/api/studies/${ACC}/ask`, { method: 'POST', body: JSON.stringify({ question: 'Any prior stroke?' }) }, t);
		expect(r.status).toBe(429);
		expect(((await r.json()) as { message: string }).message).toMatch(/your daily cap of \$0\.50/);
		// Removing the cap lets them go on; the platform's budget never applied to them.
		expect(((await (await put('/api/me/key/cap', { usd: null }, t)).json()) as { cap: unknown }).cap).toBeNull();
		expect((await call(`/api/studies/${ACC}/ask`, { method: 'POST', body: JSON.stringify({ question: 'Any prior stroke?' }) }, t)).status).toBe(200);
	});
});
