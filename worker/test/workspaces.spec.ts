/**
 * Own workspaces (store.ts, api.ts): what a signed-in user changes stays in their workspace, copied
 * from the shared base the first time; the machine itself writes the base, and SHARED_WORKSPACE=1
 * (the simulated EHR) keeps everyone in it. Sign-in is on here; the Claude API is the scripted fake.
 */
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROFILES } from '../src/config';
import { deleteUserWorkspace } from '../src/api';
import worker from '../src/index';
import { fakeClaude, giveKey, readSse, replayExam, seedFhir, text, toolUse } from './helpers';

const ON = { ...env, AUTH: undefined } as Env;
const SHARED = { ...ON, SHARED_WORKSPACE: '1' } as Env;
const PUBLIC = 'https://hxsnap-api.test';
const LOCAL = 'http://localhost:8787';
const ACC = 'ACC-260418';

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

const exam = replayExam(ACC);
const item = (key: string) => exam.sections.find((s: { key: string }) => s.key === key).items as { text: string; src: string[] }[];
const BASE_TEXT = '65-year-old man presenting with weakness. Prior cerebrovascular accident May 2022. Evaluate for acute infarct.';
const STEERED = 'Prior cerebrovascular accident May 2022. 65-year-old man presenting with weakness. Evaluate for acute infarct.';
const script = (history: string) => ({
	retrieve: () => ({
		stop_reason: 'tool_use',
		content: [
			toolUse('q', 'state_clinical_question', { question: 'Evaluate for acute infarct.' }),
			toolUse('c', 'get_fhir_resource', { resource_type: 'Condition', match: PROFILES.neuro.cond }),
		],
	}),
	facts: () => text({ clinical_question: 'Evaluate for acute infarct.', sections: [{ key: 'history', items: item('history').map((i) => ({ text: i.text, sources: i.src })) }] }),
	history: () => text({ text: history, fact_refs: ['P', 'H1', 'Q'] }),
});

type Study = { status: string; draft: { text: string }; versions: { n: number; text: string; origin: string }[] };
const studyOf = async (token?: string, base = PUBLIC, e: Env = ON) => (await (await call(`/api/studies/${ACC}`, {}, token, base, e)).json()) as Study;
const statusIn = async (token?: string, base = PUBLIC) =>
	((await (await call('/api/worklist', {}, token, base)).json()) as { orders: { acc: string; status: string }[] }).orders.find((o) => o.acc === ACC)!.status;

/** The machine itself reads the chart: the shared base gets the history. */
async function baseRun(): Promise<void> {
	vi.stubGlobal('fetch', fakeClaude(script(BASE_TEXT)).fetcher);
	await readSse(await call(`/api/studies/${ACC}/run?fresh=1`, { method: 'POST' }, undefined, LOCAL));
}
async function steer(token: string, e: Env = ON): Promise<Response> {
	vi.stubGlobal('fetch', fakeClaude(script(STEERED)).fetcher);
	const r = await call(`/api/studies/${ACC}/steer`, { method: 'POST', body: JSON.stringify({ focus: 'Lead with the stroke' }) }, token, PUBLIC, e);
	if (r.ok) await readSse(r);
	return r;
}

beforeAll(seedFhir);
beforeEach(async () => {
	await env.DB.batch(['sessions', 'user_keys', 'user_spend', 'audit', 'drafts', 'versions', 'marks', 'ws_studies', 'deliveries'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
	const { keys } = await env.RUNS.list();
	await Promise.all(keys.map((k) => env.RUNS.delete(k.name)));
	await Promise.all(['rad', 'admin'].map((u) => giveKey(u)));
});
afterEach(() => vi.unstubAllGlobals());

describe('own workspaces', () => {
	it("keeps one user's steer from changing what others and the base see", async () => {
		await baseRun();
		const [rad, admin] = [await signIn('rad'), await signIn('admin')];
		// Before any change, everyone reads the shared base.
		expect((await studyOf(rad)).draft.text).toBe(BASE_TEXT);
		expect((await steer(rad)).status).toBe(200);
		const mine = await studyOf(rad);
		expect(mine.draft.text).toBe(STEERED);
		// The base's versions were copied first, then the steered one added after them.
		expect(mine.versions.map((v) => [v.n, v.origin])).toEqual([
			[2, 'steered'],
			[1, 'hxsnap'],
		]);
		expect((await studyOf(admin)).draft.text).toBe(BASE_TEXT);
		const base = await studyOf(undefined, LOCAL);
		expect(base.draft.text).toBe(BASE_TEXT);
		expect(base.versions).toHaveLength(1);
	});

	it("restores a version in the user's workspace only", async () => {
		await baseRun();
		const rad = await signIn('rad');
		await steer(rad);
		const r = await call(`/api/studies/${ACC}/restore`, { method: 'POST', body: JSON.stringify({ n: 1 }) }, rad);
		expect(r.status).toBe(200);
		expect((await studyOf(rad)).draft.text).toBe(BASE_TEXT);
		expect((await studyOf(rad)).versions[0]).toMatchObject({ n: 3, origin: 'restored' });
		expect((await studyOf(undefined, LOCAL)).versions).toHaveLength(1);
	});

	it("lays the user's own studies over the shared worklist", async () => {
		const [rad, admin] = [await signIn('rad'), await signIn('admin')];
		expect(await statusIn(rad)).toBe('Not opened');
		vi.stubGlobal('fetch', fakeClaude(script(BASE_TEXT)).fetcher);
		await readSse(await call(`/api/studies/${ACC}/run`, { method: 'POST' }, rad));
		expect(await statusIn(rad)).toBe('History ready');
		expect(await statusIn(admin)).toBe('Not opened');
		expect(await statusIn(undefined, LOCAL)).toBe('Not opened');
	});

	it("keeps a user's activity in their own log, beside the shared base's", async () => {
		await baseRun();
		const [rad, admin] = [await signIn('rad'), await signIn('admin')];
		await call(`/api/studies/${ACC}/events`, { method: 'POST', body: JSON.stringify({ action: 'Opened the study' }) }, rad);
		const actions = async (t?: string, base = PUBLIC) => ((await (await call(`/api/studies/${ACC}/audit`, {}, t, base)).json()) as { events: { action: string }[] }).events.map((e) => e.action);
		expect(await actions(rad)).toContain('Opened the study');
		expect(await actions(rad)).toContain('Run started'); // the base's run
		expect(await actions(admin)).not.toContain('Opened the study');
		expect(await actions(undefined, LOCAL)).not.toContain('Opened the study');
		// An event changes nothing about the study: it is not copied into the workspace.
		expect(await env.DB.prepare('SELECT 1 FROM ws_studies').first()).toBeNull();
	});

	it('shares one workspace where SHARED_WORKSPACE=1, as on the simulated EHR', async () => {
		await baseRun();
		const [rad, admin] = [await signIn('rad'), await signIn('admin')];
		expect((await steer(rad, SHARED)).status).toBe(200);
		expect((await studyOf(admin, PUBLIC, SHARED)).draft.text).toBe(STEERED);
		expect((await studyOf(undefined, LOCAL)).draft.text).toBe(STEERED);
		expect(await env.DB.prepare('SELECT 1 FROM ws_studies').first()).toBeNull();
	});

	it("deletes a user's whole workspace and nothing of the base", async () => {
		await baseRun();
		const rad = await signIn('rad');
		await steer(rad);
		expect(await env.RUNS.get(`latest:rad:${ACC}`)).not.toBeNull();
		await deleteUserWorkspace(env, 'rad');
		for (const table of ['audit', 'drafts', 'versions', 'marks', 'ws_studies']) {
			expect(await env.DB.prepare(`SELECT 1 FROM ${table} WHERE ws = 'rad'`).first()).toBeNull();
		}
		expect(await env.RUNS.get(`latest:rad:${ACC}`)).toBeNull();
		expect(await env.RUNS.get(`latest:${ACC}`)).not.toBeNull();
		expect((await studyOf(rad)).draft.text).toBe(BASE_TEXT);
	});
});
