/**
 * Sign-in (src/auth.ts), roles, single sign-on through the simulated identity provider, the
 * prompt editor (src/promptstore.ts) and the subspecialty and personal guidance layers
 * (src/specialties.ts). The other test files run with AUTH=off; these pass an env with sign-in on.
 */
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getOrder, ORDERS, PROFILES } from '../src/config';
import worker from '../src/index';
import { compose, lockedRules, parse, PROMPTS } from '../src/promptstore';
import { DEFAULT_STYLE, myGuidance, specialtiesFor, styleLines } from '../src/specialties';
import { fakeClaude, giveKey, readSse, replayExam, seedFhir, text, toolUse } from './helpers';

const ON = { ...env, AUTH: undefined } as Env;
const PUBLIC = 'https://hxsnap-api.test';

async function call(path: string, init: RequestInit = {}, token?: string, base = PUBLIC): Promise<Response> {
	const headers = new Headers(init.headers);
	if (token) headers.set('Authorization', `Bearer ${token}`);
	if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
	const ctx = createExecutionContext();
	// Not waiting on ctx: a run streams from it, and the stream is read by the caller.
	return worker.fetch(new Request(`${base}${path}`, { ...init, headers, redirect: 'manual' }) as Request<unknown, IncomingRequestCfProperties>, ON, ctx);
}
async function signIn(user: string, password = 'demo'): Promise<string> {
	const r = await call('/api/auth/login', { method: 'POST', body: JSON.stringify({ user, password }) });
	expect(r.status).toBe(200);
	return ((await r.json()) as { token: string }).token;
}

const ACC = 'ACC-260418'; // CT head, from the emergency department: Neuro and ER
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
};

beforeAll(seedFhir);
beforeEach(async () => {
	await env.DB.batch(['sessions', 'sso_pending', 'user_settings', 'prompt_versions', 'settings', 'preferences'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
	await env.RUNS.delete(`latest:${ACC}`);
	// Signed-in users pay for model calls with their own keys (src/keys.ts, keys.spec.ts).
	await Promise.all(['rad', 'admin'].map((u) => giveKey(u)));
});
afterEach(() => vi.unstubAllGlobals());

describe('sign-in', () => {
	it('is needed for the API, except sign-in itself and the machine', async () => {
		expect((await call('/api/worklist')).status).toBe(401);
		expect((await call('/health')).status).toBe(200);
		expect((await call('/api/auth/config')).status).toBe(200);
		expect((await call('/api/worklist', {}, undefined, 'http://localhost:8787')).status).toBe(200);
		// Through a reverse proxy, a browser is not the machine.
		expect((await call('/api/worklist', { headers: { 'X-Forwarded-For': '192.0.2.7' } }, undefined, 'http://localhost:8787')).status).toBe(401);
		// Only the FHIRcast WebSocket is open without a session, not any route that claims an upgrade.
		expect((await call('/api/worklist', { headers: { Upgrade: 'websocket' } })).status).toBe(401);
		expect((await call(`/api/studies/${ACC}/ask`, { method: 'POST', headers: { Upgrade: 'websocket' }, body: JSON.stringify({ question: 'x' }) })).status).toBe(401);
		expect((await call('/api/auth/login', { method: 'POST', body: JSON.stringify({ user: 'rad', password: 'wrong' }) })).status).toBe(401);
		expect((await call('/api/auth/login', { method: 'POST', body: JSON.stringify({ user: 'nobody', password: 'demo' }) })).status).toBe(401);
		const t = await signIn('rad');
		expect((await call('/api/worklist', {}, t)).status).toBe(200);
		const me = (await (await call('/api/auth/me', {}, t)).json()) as { user: { user: string; role: string } };
		expect(me.user).toMatchObject({ user: 'rad', role: 'radiologist' });
		expect((await call('/api/auth/logout', { method: 'POST' }, t)).status).toBe(200);
		expect((await call('/api/worklist', {}, t)).status).toBe(401);
	});

	it('keeps only a hash of the token', async () => {
		const t = await signIn('admin');
		const rows = (await env.DB.prepare('SELECT token_hash FROM sessions').all<{ token_hash: string }>()).results;
		expect(rows).toHaveLength(1);
		expect(rows[0].token_hash).not.toContain(t);
		expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
	});

	it('lets a password set as a secret replace the demo one', async () => {
		const ctx = createExecutionContext();
		const r = await worker.fetch(new Request(`${PUBLIC}/api/auth/login`, { method: 'POST', body: JSON.stringify({ user: 'rad', password: 'demo' }) }) as Request<unknown, IncomingRequestCfProperties>, { ...ON, RAD_PASSWORD: 's3cret' } as Env, ctx);
		expect(r.status).toBe(401);
	});

	it('takes "demo" only where no shared password is set, and turns off an account without its own', async () => {
		const one = { ...ON, ADMIN_PASSWORD: 's3cret' } as Env;
		const login = async (user: string, password: string) =>
			(await worker.fetch(new Request(`${PUBLIC}/api/auth/login`, { method: 'POST', body: JSON.stringify({ user, password }) }) as Request<unknown, IncomingRequestCfProperties>, one, createExecutionContext())).status;
		expect(await login('admin', 'demo')).toBe(401);
		expect(await login('admin', 's3cret')).toBe(200);
		// rad has no password of its own here: it is off, not "demo".
		expect(await login('rad', 'demo')).toBe(401);
		const c = await worker.fetch(new Request(`${PUBLIC}/api/auth/config`) as Request<unknown, IncomingRequestCfProperties>, one, createExecutionContext());
		expect(((await c.json()) as { demoAccounts: boolean }).demoAccounts).toBe(false);
	});

	it('leaves institution settings, preferences and prompts to administrators', async () => {
		const rad = await signIn('rad');
		const admin = await signIn('admin');
		const put = (path: string, body: unknown, t: string, method = 'PUT') => call(path, { method, body: JSON.stringify(body) }, t);
		expect((await put('/api/settings', { provider: 'anthropic' }, rad)).status).toBe(403);
		expect((await put('/api/preferences', { scope: 'all', text: 'x' }, rad, 'POST')).status).toBe(403);
		const prompts = (await (await call('/api/prompts', {}, rad)).json()) as { prompts: { key: string; segments: unknown[] }[] };
		const history = prompts.prompts.find((p) => p.key === 'history')!;
		expect((await put('/api/prompts/history', { segments: history.segments }, rad)).status).toBe(403);
		expect((await put('/api/preferences', { scope: 'all', text: 'Give the side of every operation' }, admin, 'POST')).status).toBe(201);
		expect((await put('/api/specialties/neuro', { lines: [{ text: 'Lead with prior craniotomy.', on: true }], questions: ['Shunt?'] }, admin)).status).toBe(200);
		// Subspecialty standards steer everyone's runs, and anyone can make an account: administrators only.
		expect((await put('/api/specialties/neuro', { lines: [{ text: 'Give shunt valve settings.', on: true }], questions: ['Shunt?'] }, rad)).status).toBe(403);
	});
});

describe('single sign-on (simulated identity provider)', () => {
	it('signs in through the OIDC code flow with PKCE and hands the page a one-time code', async () => {
		const next = 'https://hxsnap.pages.dev/login.html?next=widget.html';
		const start = await call(`/api/auth/sso/start?next=${encodeURIComponent(next)}`);
		expect(start.status).toBe(302);
		const authorize = new URL(start.headers.get('Location')!);
		expect(authorize.pathname).toBe('/api/auth/idp/authorize');
		expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
		const page = await call(authorize.pathname + authorize.search);
		expect(page.status).toBe(200);
		expect(await page.text()).toContain('Demo Health System');
		const form = new URLSearchParams(authorize.searchParams);
		form.set('username', 'admin');
		form.set('password', 'wrong');
		expect((await call(authorize.pathname, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString() })).status).toBe(401);
		form.set('password', 'demo');
		const back = await call(authorize.pathname, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString() });
		expect(back.status).toBe(302);
		const cb = new URL(back.headers.get('Location')!);
		const done = await call(cb.pathname + cb.search);
		expect(done.status).toBe(302);
		const to = new URL(done.headers.get('Location')!);
		expect(to.origin + to.pathname).toBe('https://hxsnap.pages.dev/login.html');
		const code = new URLSearchParams(to.hash.slice(1)).get('sso')!;
		expect(code).toBeTruthy();
		// Until it is redeemed, no session (and no raw token) exists.
		const pending = await env.DB.prepare("SELECT value FROM sso_pending WHERE key LIKE 'handoff:%'").all<{ value: string }>();
		expect(pending.results.map((r) => r.value).join()).not.toContain('token');
		const redeem = await call('/api/auth/sso/redeem', { method: 'POST', body: JSON.stringify({ code }) });
		const s = (await redeem.json()) as { token: string; user: { user: string; role: string; via: string } };
		expect(s.user).toMatchObject({ user: 'admin', role: 'admin', via: 'sso' });
		expect((await call('/api/worklist', {}, s.token)).status).toBe(200);
		// Every code works once.
		expect((await call('/api/auth/sso/redeem', { method: 'POST', body: JSON.stringify({ code }) })).status).toBe(400);
		expect((await call(cb.pathname + cb.search)).status).toBe(400);
	});

	it('sends the session back only to an HxSnap page', async () => {
		expect((await call(`/api/auth/sso/start?next=${encodeURIComponent('https://evil.example/x')}`)).status).toBe(400);
		expect((await call(`/api/auth/idp/authorize?client_id=hxsnap-demo&redirect_uri=${encodeURIComponent('https://evil.example/cb')}&code_challenge=x&code_challenge_method=S256`)).status).toBe(400);
		// A forged X-Forwarded-Host does not make another site HxSnap's own.
		const forged = { headers: { 'X-Forwarded-Host': 'evil.example', 'X-Forwarded-Proto': 'https' } };
		expect((await call(`/api/auth/sso/start?next=${encodeURIComponent('https://evil.example/x')}`, forged)).status).toBe(400);
	});
});

describe('the prompt editor', () => {
	it('splits each prompt into text and rules and joins it back exactly', () => {
		for (const p of PROMPTS) {
			const segs = parse(p.text);
			expect(compose(segs)).toBe(p.text);
			expect(segs.some((s) => s.kind === 'rule')).toBe(true);
		}
		expect(lockedRules('history').some((l) => /Do not calculate/.test(l))).toBe(true);
		expect(lockedRules('agent').length).toBeGreaterThanOrEqual(2);
	});

	it('refuses an edit that drops a locked rule', async () => {
		const admin = await signIn('admin');
		const segs = parse(PROMPTS.find((p) => p.key === 'history')!.text).map((s) => (/Do not calculate/.test(s.text) ? { ...s, on: false } : s));
		const r = await call('/api/prompts/history', { method: 'PUT', body: JSON.stringify({ segments: segs }) }, admin);
		expect(r.status).toBe(400);
		expect(((await r.json()) as { error: string }).error).toBe('locked_rule');
	});

	it('runs with the edited prompt, keeps versions and resets to the built-in one', async () => {
		const admin = await signIn('admin');
		const segs = parse(PROMPTS.find((p) => p.key === 'history')!.text);
		segs.push({ kind: 'rule', text: 'Write "hx" for history.', on: true });
		segs[1] = { ...segs[1], on: false };
		expect((await call('/api/prompts/history', { method: 'PUT', body: JSON.stringify({ segments: segs, note: 'Shorter' }) }, admin)).status).toBe(200);
		const systems: string[] = [];
		vi.stubGlobal('fetch', fakeClaude({ ...SCRIPT, history: (_n, init) => (systems.push(JSON.parse(String(init.body)).system), SCRIPT.history()) }).fetcher);
		await readSse(await call(`/api/studies/${ACC}/run`, { method: 'POST' }, admin));
		expect(JSON.stringify(systems[0])).toContain('Write \\"hx\\" for history.');
		const versions = (await (await call('/api/prompts/history/versions', {}, admin)).json()) as { versions: { id: number; note: string }[] };
		expect(versions.versions[0].note).toBe('Shorter');
		const list = (await (await call('/api/prompts/history/reset', { method: 'POST' }, admin)).json()) as { prompts: { key: string; edited: boolean }[] };
		expect(list.prompts.find((p) => p.key === 'history')!.edited).toBe(false);
		const reverted = (await (await call('/api/prompts/history/revert', { method: 'POST', body: JSON.stringify({ id: versions.versions[0].id }) }, admin)).json()) as { prompts: { key: string; edited: boolean }[] };
		expect(reverted.prompts.find((p) => p.key === 'history')!.edited).toBe(true);
	});
});

describe('trying prompts and settings on a study', () => {
	it('sets aside an edit saved against an earlier built-in prompt', async () => {
		const segs = parse(PROMPTS.find((p) => p.key === 'history')!.text);
		segs.push({ kind: 'rule', text: 'An old edit.', on: true });
		await env.DB.prepare('INSERT INTO prompt_versions (key, segments, note, by_name, t) VALUES (?, ?, ?, ?, ?)')
			.bind('history', JSON.stringify({ base: 'an-earlier-version', segments: segs }), 'old', 'Admin', Date.now())
			.run();
		const systems: string[] = [];
		vi.stubGlobal('fetch', fakeClaude({ ...SCRIPT, history: (_n, init) => (systems.push(JSON.stringify(JSON.parse(String(init.body)).system)), SCRIPT.history()) }).fetcher);
		await readSse(await call(`/api/studies/${ACC}/run`, { method: 'POST' }, await signIn('admin')));
		expect(systems[0]).not.toContain('An old edit.');
		const list = (await (await call('/api/prompts', {}, await signIn('admin'))).json()) as { prompts: { key: string; stale: boolean }[] };
		expect(list.prompts.find((p) => p.key === 'history')!.stale).toBe(true);
	});

	it('writes a history from a draft or the saved settings, for whom it is allowed', async () => {
		const rad = await signIn('rad');
		const admin = await signIn('admin');
		const tryIt = (body: unknown, t: string) => call('/api/prompts/try', { method: 'POST', body: JSON.stringify(body) }, t);
		expect((await tryIt({ acc: ACC }, rad)).status).toBe(409); // nothing read yet
		vi.stubGlobal('fetch', fakeClaude(SCRIPT).fetcher);
		await readSse(await call(`/api/studies/${ACC}/run`, { method: 'POST' }, admin));
		const segs = parse(PROMPTS.find((p) => p.key === 'history')!.text);
		expect((await tryIt({ acc: ACC, key: 'history', segments: segs }, rad)).status).toBe(403);
		expect((await tryIt({ acc: ACC, key: 'nope', segments: segs }, admin)).status).toBe(404);
		const unlocked = segs.filter((s) => !(s.kind === 'rule' && /Do not calculate/.test(s.text)));
		expect((await tryIt({ acc: ACC, key: 'history', segments: unlocked }, admin)).status).toBe(400);
		const drafts: string[] = [];
		vi.stubGlobal('fetch', fakeClaude({ history: (_n, init) => (drafts.push(JSON.stringify(JSON.parse(String(init.body)).system)), SCRIPT.history()) }).fetcher);
		segs.push({ kind: 'rule', text: 'A drafted rule.', on: true });
		const r = await tryIt({ acc: ACC, key: 'history', segments: segs }, admin);
		expect(r.status).toBe(200);
		const out = (await r.json()) as { current: string; draft: { text: string; words: number; problem: string | null } };
		expect(out.current).toBe('65-year-old man presenting with weakness. Prior cerebrovascular accident May 2022. Evaluate for acute infarct.');
		expect(out.draft).toMatchObject({ text: expect.stringContaining('Prior cerebrovascular accident'), problem: null });
		expect(drafts[0]).toContain('A drafted rule.');
		// The draft was only tried: runs still use the saved prompt.
		expect(((await (await call('/api/prompts', {}, admin)).json()) as { prompts: { key: string; edited: boolean }[] }).prompts.find((p) => p.key === 'history')!.edited).toBe(false);
	});

	it('shows every guidance layer the model gets for a study', async () => {
		const rad = await signIn('rad');
		await call('/api/me/settings', { method: 'PUT', body: JSON.stringify({ specialty: 'neuro', style: { ...DEFAULT_STYLE, length: 'terse' }, lines: [{ text: 'Give the date of any craniotomy.', on: true }], questions: null }) }, rad);
		const p = (await (await call(`/api/prompts/preview?acc=${ACC}`, {}, rad)).json()) as { exam: string; guidance: string[]; history: string };
		expect(p.exam).toBe(getOrder(ACC)!.exam);
		expect(p.guidance.join('\n')).toContain("Radiologist's preference: Give the date of any craniotomy.");
		expect(p.history).toContain('Clinical History');
		expect((await call(`/api/prompts/preview?acc=${ACC}`)).status).toBe(401);
	});
});

describe('subspecialty and personal guidance', () => {
	it('picks the subspecialties from the exam catalog', () => {
		expect(specialtiesFor(getOrder(ACC)!)).toEqual(['neuro', 'er']);
		expect(specialtiesFor({ exam: 'CT abdomen and pelvis with IV contrast', anatomy: 'Abdomen and pelvis', modality: 'CT', orderedBy: 'Oncology clinic' })).toEqual(['body']);
		expect(specialtiesFor({ exam: 'MRI knee', anatomy: 'Knee', modality: 'MR', orderedBy: 'Orthopedics' })).toEqual(['msk']);
		expect(new Set(ORDERS.flatMap((o) => specialtiesFor(o))).size).toBeGreaterThan(1);
	});

	it('turns a style into the lines the radiologist sees', () => {
		expect(styleLines(DEFAULT_STYLE)).toEqual([]);
		const lines = myGuidance({ specialty: 'neuro', style: { ...DEFAULT_STYLE, length: 'terse', kidney: 'contrast' }, lines: [{ text: 'Give shunt valve settings.', on: true }, { text: 'off', on: false }], questions: null });
		expect(lines).toHaveLength(3);
		expect(lines.every((l) => l.startsWith("Radiologist's preference: "))).toBe(true);
	});

	it("steers a run with the exam's subspecialty lines, and the signed-in radiologist's own", async () => {
		const admin = await signIn('admin');
		const rad = await signIn('rad');
		await call('/api/specialties/neuro', { method: 'PUT', body: JSON.stringify({ lines: [{ text: 'Lead with prior craniotomy.', on: true }, { text: 'Not this one.', on: false }], questions: ['Shunt?'] }) }, admin);
		const saved = await call('/api/me/settings', { method: 'PUT', body: JSON.stringify({ specialty: 'neuro', style: { length: 'terse' }, lines: [{ text: 'Give shunt valve settings.', on: true }] }) }, rad);
		const mine = (await saved.json()) as { questions: string[]; guidance: string[] };
		expect(mine.questions).toEqual(['Shunt?']);
		const bodies: string[] = [];
		vi.stubGlobal('fetch', fakeClaude({ ...SCRIPT, retrieve: (_n, init) => (bodies.push(String(init.body)), SCRIPT.retrieve()) }).fetcher);
		await readSse(await call(`/api/studies/${ACC}/run`, { method: 'POST' }, rad));
		expect(bodies[0]).toContain('Neuroradiology standard: Lead with prior craniotomy.');
		expect(bodies[0]).not.toContain('Not this one.');
		expect(bodies[0]).toContain("Radiologist's preference: Give shunt valve settings.");
		// The automatic run (the interface engine, no one signed in) has no radiologist's lines.
		bodies.length = 0;
		await readSse(await call(`/api/studies/${ACC}/run`, { method: 'POST' }, undefined, 'http://localhost:8787'));
		expect(bodies[0]).toContain('Neuroradiology standard');
		expect(bodies[0]).not.toContain("Radiologist's preference");
	});

	it('keeps quick questions of their own', async () => {
		const rad = await signIn('rad');
		let r = (await (await call('/api/me/settings', {}, rad)).json()) as { questions: string[] };
		expect(r.questions[0]).toBe('Oncologic history?');
		await call('/api/me/settings', { method: 'PUT', body: JSON.stringify({ specialty: 'msk' }) }, rad);
		r = (await (await call('/api/me/settings', {}, rad)).json()) as { questions: string[] };
		expect(r.questions[0]).toBe('Prior hardware?');
		await call('/api/me/settings', { method: 'PUT', body: JSON.stringify({ specialty: 'msk', questions: ['ACL repair?', 'Gout?'] }) }, rad);
		r = (await (await call('/api/me/settings', {}, rad)).json()) as { questions: string[] };
		expect(r.questions).toEqual(['ACL repair?', 'Gout?']);
		expect((await call('/api/me/settings', { method: 'PUT', body: JSON.stringify({ specialty: 'nope' }) }, rad)).status).toBe(400);
	});
});
