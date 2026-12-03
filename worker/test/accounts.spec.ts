/**
 * Accounts of one's own (src/auth.ts, src/mail.ts): sign-up confirmed by email, sign-in by user
 * name or email, password reset, administrators from ADMIN_EMAILS, Turnstile and deleting an
 * account. Email goes to a fake Resend; every address is an example.test one.
 */
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { giveKey } from './helpers';

const MAIL = { ...env, AUTH: undefined, RESEND_API_KEY: 'test-resend', EMAIL_FROM: 'HxSnap <no-reply@example.test>', APP_URL: 'https://hxsnap.example.test' } as Env;
const PUBLIC = 'https://hxsnap-api.test';
const LOCAL = 'http://localhost:8787';
const PASSWORD = 'correct horse battery';

type Sent = { from: string; to: string[]; subject: string; text: string };
let outbox: Sent[] = [];
let turnstileOk = true;

function stubNetwork() {
	vi.stubGlobal('fetch', (async (url: RequestInfo | URL, init?: RequestInit) => {
		const u = String(url);
		if (u === 'https://api.resend.com/emails') {
			outbox.push(JSON.parse(String(init!.body)));
			return Response.json({ id: 'test' });
		}
		if (u.startsWith('https://challenges.cloudflare.com/turnstile/')) return Response.json({ success: turnstileOk });
		throw new Error(`unexpected fetch ${u}`);
	}) as typeof fetch);
}

async function call(path: string, init: RequestInit = {}, opts: { token?: string; base?: string; e?: Env } = {}): Promise<Response> {
	const headers = new Headers(init.headers);
	if (opts.token) headers.set('Authorization', `Bearer ${opts.token}`);
	if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
	return worker.fetch(new Request(`${opts.base ?? PUBLIC}${path}`, { ...init, headers }) as Request<unknown, IncomingRequestCfProperties>, opts.e ?? MAIL, createExecutionContext());
}
const post = (path: string, body: unknown, opts: { token?: string; base?: string; e?: Env } = {}) => call(path, { method: 'POST', body: JSON.stringify(body) }, opts);
const tokenIn = (mail: Sent) => /#t=([A-Za-z0-9_-]+)/.exec(mail.text)![1];

async function signUp(user = 'drlee', email = 'dr.lee@example.test', e: Env = MAIL): Promise<Response> {
	return post('/api/auth/signup', { user, email, name: 'Dr Lee', password: PASSWORD }, { e });
}
async function verified(user = 'drlee', email = 'dr.lee@example.test', e: Env = MAIL): Promise<string> {
	expect((await signUp(user, email, e)).status).toBe(200);
	const r = await post('/api/auth/verify', { token: tokenIn(outbox.at(-1)!) }, { e });
	expect(r.status).toBe(200);
	return ((await r.json()) as { token: string }).token;
}
const login = (user: string, password = PASSWORD, e: Env = MAIL) => post('/api/auth/login', { user, password }, { e });

beforeEach(async () => {
	outbox = [];
	turnstileOk = true;
	stubNetwork();
	await env.DB.batch(['users', 'sessions', 'sso_pending', 'user_keys', 'user_spend', 'user_settings', 'ws_studies', 'drafts', 'versions', 'audit'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
});
afterEach(() => vi.unstubAllGlobals());

describe('signing up', () => {
	it('confirms the email, then signs in by user name or email', async () => {
		const r = await signUp();
		expect(r.status).toBe(200);
		expect(((await r.json()) as { devLink?: string }).devLink).toBeUndefined();
		expect(outbox).toHaveLength(1);
		expect(outbox[0]).toMatchObject({ to: ['dr.lee@example.test'], subject: 'Confirm your email for HxSnap' });
		expect(outbox[0].text).toContain('https://hxsnap.example.test/verify.html#t=');
		expect(outbox[0].text).toContain('https://hxsnap.example.test/video');
		// Not yet confirmed: no sign-in.
		const early = await login('drlee');
		expect(early.status).toBe(403);
		expect(((await early.json()) as { error: string }).error).toBe('unverified');
		const v = await post('/api/auth/verify', { token: tokenIn(outbox[0]) });
		expect(v.status).toBe(200);
		const s = (await v.json()) as { token: string; user: { user: string; role: string }; firstSignIn: boolean };
		expect(s).toMatchObject({ user: { user: 'drlee', role: 'radiologist' }, firstSignIn: true });
		expect((await call('/api/auth/me', {}, { token: s.token })).status).toBe(200);
		// The link works once.
		expect((await post('/api/auth/verify', { token: tokenIn(outbox[0]) })).status).toBe(400);
		expect((await login('drlee')).status).toBe(200);
		expect((await login('DR.LEE@example.test')).status).toBe(200);
		expect((await login('drlee', 'wrong password')).status).toBe(401);
	});

	it('keeps only a hash of the password and of the link', async () => {
		await signUp();
		const row = await env.DB.prepare('SELECT pass FROM users').first<{ pass: string }>();
		expect(row!.pass).toMatch(/^pbkdf2-sha256\$100000\$/);
		expect(row!.pass).not.toContain(PASSWORD);
		const keys = (await env.DB.prepare("SELECT key FROM sso_pending WHERE key LIKE 'verify:%'").all<{ key: string }>()).results;
		expect(keys).toHaveLength(1);
		expect(keys[0].key).not.toContain(tokenIn(outbox[0]));
	});

	it('refuses a taken user name, and answers a taken email the same as a new one', async () => {
		await verified();
		expect((await signUp('drlee', 'other@example.test')).status).toBe(409);
		outbox = [];
		const again = await signUp('drlee2', 'dr.lee@example.test');
		expect(again.status).toBe(200);
		expect(((await again.json()) as { message: string }).message).toMatch(/^Check your email/);
		expect(outbox).toHaveLength(1);
		expect(outbox[0].text).toContain('already has one');
		expect(await env.DB.prepare("SELECT 1 FROM users WHERE user = 'drlee2'").first()).toBeNull();
	});

	it('checks user names, emails and passwords', async () => {
		const bad = async (body: Record<string, string>) => (await post('/api/auth/signup', { user: 'drlee', email: 'dr.lee@example.test', password: PASSWORD, ...body })).status;
		expect(await bad({ user: 'admin' })).toBe(400); // reserved
		expect(await bad({ user: 'x' })).toBe(400);
		expect(await bad({ user: 'Dr Lee' })).toBe(400);
		expect(await bad({ email: 'not-an-email' })).toBe(400);
		expect(await bad({ password: 'short' })).toBe(400);
		expect(await bad({ password: 'drlee-password' })).toBe(400);
		expect(outbox).toHaveLength(0);
	});

	it('sends a new link on request, at most one a minute, and says the same for any email', async () => {
		await signUp();
		const r = await post('/api/auth/resend', { email: 'dr.lee@example.test' });
		expect(r.status).toBe(200);
		expect(outbox).toHaveLength(1); // the sign-up's own email was under a minute ago
		await env.DB.prepare("DELETE FROM sso_pending WHERE key LIKE 'cooldown:%'").run();
		await post('/api/auth/resend', { email: 'dr.lee@example.test' });
		expect(outbox).toHaveLength(2);
		const unknown = await post('/api/auth/resend', { email: 'nobody@example.test' });
		expect(((await unknown.json()) as { message: string }).message).toBe(((await r.json()) as { message: string }).message);
		expect(outbox).toHaveLength(2);
	});

	it('gives the link in the answer instead of an email only on this machine without Resend', async () => {
		const bare = { ...env, AUTH: undefined } as Env;
		const local = await post('/api/auth/signup', { user: 'drlee', email: 'dr.lee@example.test', password: PASSWORD }, { base: LOCAL, e: bare });
		expect(((await local.json()) as { devLink: string }).devLink).toMatch(/\/verify\.html#t=/);
		expect(outbox).toHaveLength(0);
		const remote = await post('/api/auth/signup', { user: 'drkim', email: 'dr.kim@example.test', password: PASSWORD }, { e: bare });
		expect(remote.status).toBe(503);
		// Through a reverse proxy, a browser is not this machine.
		const proxied = await post('/api/auth/signup', { user: 'drpark', email: 'dr.park@example.test', password: PASSWORD }, { base: LOCAL, e: bare, token: undefined });
		expect(proxied.status).toBe(200);
		const viaProxy = await worker.fetch(
			new Request(`${LOCAL}/api/auth/signup`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '192.0.2.7' }, body: JSON.stringify({ user: 'drcho', email: 'dr.cho@example.test', password: PASSWORD }) }) as Request<unknown, IncomingRequestCfProperties>,
			bare,
			createExecutionContext(),
		);
		expect(viaProxy.status).toBe(503);
	});

	it('skips Turnstile while only its secret is set, so a half-set pair locks nobody out', async () => {
		const half = { ...MAIL, TURNSTILE_SECRET: 'test-secret' } as Env;
		const config = (await (await call('/api/auth/config', {}, { e: half })).json()) as { turnstileSiteKey: string | null };
		expect(config.turnstileSiteKey).toBeNull();
		turnstileOk = false; // would refuse, were it asked
		expect((await signUp('drlee', 'dr.lee@example.test', half)).status).toBe(200);
		expect(outbox).toHaveLength(1);
	});

	it('asks Turnstile once its site key and secret are set', async () => {
		const guarded = { ...MAIL, TURNSTILE_SECRET: 'test-secret', TURNSTILE_SITE_KEY: 'test-site' } as Env;
		const config = (await (await call('/api/auth/config', {}, { e: guarded })).json()) as { turnstileSiteKey: string; demoAccounts: boolean; signup: boolean };
		expect(config).toMatchObject({ turnstileSiteKey: 'test-site', signup: true });
		turnstileOk = false;
		expect((await signUp('drlee', 'dr.lee@example.test', guarded)).status).toBe(400);
		expect(outbox).toHaveLength(0);
		turnstileOk = true;
		expect((await signUp('drlee', 'dr.lee@example.test', guarded)).status).toBe(200);
	});
});

describe('administrators', () => {
	it('come from ADMIN_EMAILS, once the email is confirmed', async () => {
		const admins = { ...MAIL, ADMIN_EMAILS: ' Dr.Lee@example.test , someone@example.test' } as Env;
		const t = await verified('drlee', 'dr.lee@example.test', admins);
		const me = (await (await call('/api/auth/me', {}, { token: t, e: admins })).json()) as { user: { role: string } };
		expect(me.user.role).toBe('admin');
		const other = await verified('drkim', 'dr.kim@example.test', admins);
		expect(((await (await call('/api/auth/me', {}, { token: other, e: admins })).json()) as { user: { role: string } }).user.role).toBe('radiologist');
	});
});

describe('a forgotten password', () => {
	it('is reset by an emailed link, which signs out every other session', async () => {
		const first = await verified();
		outbox = [];
		const r = await post('/api/auth/forgot', { email: 'dr.lee@example.test' });
		expect(r.status).toBe(200);
		expect(outbox).toHaveLength(1);
		expect(outbox[0].text).toContain('https://hxsnap.example.test/reset.html#t=');
		const token = tokenIn(outbox[0]);
		expect((await post('/api/auth/reset', { token, password: 'short' })).status).toBe(400);
		const done = await post('/api/auth/reset', { token, password: 'a brand new passphrase' });
		expect(done.status).toBe(200);
		expect((await call('/api/auth/me', {}, { token: first })).status).toBe(401);
		expect((await call('/api/auth/me', {}, { token: ((await done.json()) as { token: string }).token })).status).toBe(200);
		expect((await login('drlee')).status).toBe(401);
		expect((await login('drlee', 'a brand new passphrase')).status).toBe(200);
		expect((await post('/api/auth/reset', { token, password: 'yet another passphrase' })).status).toBe(400);
	});

	it('sends nothing for an email with no confirmed account, and says the same', async () => {
		await signUp();
		outbox = [];
		const a = await post('/api/auth/forgot', { email: 'dr.lee@example.test' }); // not confirmed yet
		const b = await post('/api/auth/forgot', { email: 'nobody@example.test' });
		expect(outbox).toHaveLength(0);
		expect(((await a.json()) as { message: string }).message).toBe(((await b.json()) as { message: string }).message);
	});
});

describe('deleting an account', () => {
	it('removes the account and everything of it, with the password', async () => {
		const t = await verified();
		await giveKey('drlee');
		await env.DB.prepare("INSERT INTO ws_studies (ws, acc, forked_at) VALUES ('drlee', 'ACC-260418', 1)").run();
		await env.DB.prepare("INSERT INTO drafts (ws, acc, text, origin, updated_at) VALUES ('drlee', 'ACC-260418', 'x', 'hxsnap', 1)").run();
		const del = (password: string) => call('/api/auth/account', { method: 'DELETE', body: JSON.stringify({ password }) }, { token: t });
		expect((await del('wrong password')).status).toBe(401);
		expect((await del(PASSWORD)).status).toBe(200);
		for (const [table, col] of [['users', 'user'], ['user_keys', 'user'], ['user_model', 'user'], ['sessions', 'user'], ['ws_studies', 'ws'], ['drafts', 'ws']]) {
			expect(await env.DB.prepare(`SELECT 1 FROM ${table} WHERE ${col} = 'drlee'`).first()).toBeNull();
		}
		expect((await call('/api/auth/me', {}, { token: t })).status).toBe(401);
		expect((await login('drlee')).status).toBe(401);
	});

	it('is not for the shared accounts', async () => {
		const r = await login('rad', 'demo');
		const t = ((await r.json()) as { token: string }).token;
		expect((await call('/api/auth/account', { method: 'DELETE', body: JSON.stringify({ password: 'demo' }) }, { token: t })).status).toBe(400);
	});
});
