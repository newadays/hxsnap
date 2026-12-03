/**
 * Getting started (src/onboarding.ts): the welcome tour's progress, kept beside the user's own
 * settings without either save undoing the other.
 */
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import worker from '../src/index';
import { DEFAULT_STYLE } from '../src/specialties';

const ON = { ...env, AUTH: undefined } as Env;
const PUBLIC = 'https://hxsnap-api.test';

async function call(path: string, init: RequestInit = {}, token?: string, base = PUBLIC): Promise<Response> {
	const headers = new Headers(init.headers);
	if (token) headers.set('Authorization', `Bearer ${token}`);
	if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
	return worker.fetch(new Request(`${base}${path}`, { ...init, headers }) as Request<unknown, IncomingRequestCfProperties>, ON, createExecutionContext());
}
async function signIn(user: string): Promise<string> {
	const r = await call('/api/auth/login', { method: 'POST', body: JSON.stringify({ user, password: 'demo' }) });
	return ((await r.json()) as { token: string }).token;
}
type O = { onboarding: Record<string, number> };
const mark = async (body: unknown, t: string) => (await (await call('/api/me/onboarding', { method: 'PUT', body: JSON.stringify(body) }, t)).json()) as O;
const settings = (t: string, lines: { text: string; on: boolean }[]) =>
	call('/api/me/settings', { method: 'PUT', body: JSON.stringify({ specialty: 'neuro', style: DEFAULT_STYLE, lines, questions: null }) }, t);

beforeEach(async () => {
	await env.DB.batch(['sessions', 'user_settings'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
});

describe('getting started', () => {
	it('marks steps once and keeps them across settings saves', async () => {
		const t = await signIn('rad');
		expect(((await (await call('/api/me/onboarding', {}, t)).json()) as O).onboarding).toEqual({});
		const first = (await mark({ video: true }, t)).onboarding.video;
		expect(first).toBeGreaterThan(0);
		// Saving settings keeps the progress, and marking a step keeps the settings.
		expect((await settings(t, [{ text: 'Give the date of any craniotomy.', on: true }])).status).toBe(200);
		const both = await mark({ opened: true, video: true }, t);
		expect(both.onboarding).toMatchObject({ video: first, opened: expect.any(Number) });
		const mine = (await (await call('/api/me/settings', {}, t)).json()) as { settings: { specialty: string; lines: { text: string }[] } };
		expect(mine.settings.specialty).toBe('neuro');
		expect(mine.settings.lines[0].text).toBe('Give the date of any craniotomy.');
		expect(await settings(t, [])).toBeTruthy();
		expect(((await (await call('/api/me/onboarding', {}, t)).json()) as O).onboarding).toMatchObject({ video: first, opened: expect.any(Number) });
	});

	it('records that the tour opened by itself, so it does so once', async () => {
		const t = await signIn('rad');
		const first = (await mark({ shown: true }, t)).onboarding.shown;
		expect(first).toBeGreaterThan(0);
		expect((await mark({ shown: true }, t)).onboarding.shown).toBe(first);
	});

	it('takes only known steps, and only for a signed-in user', async () => {
		const t = await signIn('rad');
		expect((await call('/api/me/onboarding', { method: 'PUT', body: JSON.stringify({ nope: true }) }, t)).status).toBe(400);
		expect((await call('/api/me/onboarding', {}, undefined, 'http://localhost:8787')).status).toBe(400);
	});
});
