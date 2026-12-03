/**
 * Sign-in. Every page asks for it first (public/auth.js), and every API route but a few needs a
 * signed-in session, so only people who signed in can make HxSnap call the model.
 *
 * Three ways in:
 * - An account of one's own: a user name and password, created at /signup.html and confirmed
 *   by a link sent to the email address (Resend, src/mail.ts). Passwords are kept as PBKDF2
 *   hashes; a forgotten one is reset by an emailed link. Verified emails listed in ADMIN_EMAILS
 *   (a secret) sign in as administrators. Each account brings its own Claude API key (keys.ts).
 * - The two shared accounts: rad (a radiologist) and admin (an administrator, who also edits
 *   prompts and settings), with the passwords set as RAD_PASSWORD and ADMIN_PASSWORD (Worker
 *   secrets). Where neither is set (local development) both take "demo"; where one is set, an
 *   account without its own password is off.
 * - Single sign-on with OpenID Connect (authorization code flow with PKCE), the protocol of
 *   Microsoft Entra ID, Okta and Google. Set OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET;
 *   OIDC_ADMIN_GROUP (a "groups" claim value) or OIDC_ADMIN_EMAILS (comma-separated) make an
 *   administrator, anyone else signs in as a radiologist. With no OIDC_ISSUER, a simulated
 *   identity provider in this Worker (/api/auth/idp, "Demo Health System") stands in, so the
 *   whole redirect flow can be shown without a hospital's directory.
 *
 * A session is a random token the page keeps in localStorage and sends as a Bearer token (the
 * page and the API are on different sites on hxsnap.pages.dev, where cookies would be
 * third-party). Only its SHA-256 is stored. Sessions last 12 hours.
 *
 * Requests to localhost (the interface engine and scripts on the same machine) need no session,
 * as before; AUTH=off (tests only) turns the check off.
 */
import { deleteUserWorkspace, HttpError, readJson, str } from './api';
import { isAllowedOrigin, json } from './http';
import { MailError, sendMail } from './mail';

declare global {
	interface Env {
		/** "off" in tests only: no sign-in needed. */
		AUTH?: string;
		RAD_PASSWORD?: string;
		ADMIN_PASSWORD?: string;
		/** Verified emails, comma-separated, whose own accounts are administrators (a secret). */
		ADMIN_EMAILS?: string;
		/** The site the emailed links open, e.g. https://hxsnap.pages.dev. Unset: the page's own. */
		APP_URL?: string;
		/** Cloudflare Turnstile on sign-up and the emailed links: the site key (public, handed to the
		 * page) and the secret, both set as Worker secrets. The check runs only when both are set, so
		 * a half-set pair never locks people out (and there is none locally or in tests). */
		TURNSTILE_SITE_KEY?: string;
		TURNSTILE_SECRET?: string;
		OIDC_ISSUER?: string;
		OIDC_CLIENT_ID?: string;
		OIDC_CLIENT_SECRET?: string;
		OIDC_ADMIN_GROUP?: string;
		OIDC_ADMIN_EMAILS?: string;
		/** The SSO button's label, e.g. "Mercy Health" (defaults to "your organization"). */
		OIDC_NAME?: string;
		/** "1" only behind HxSnap's own reverse proxy (the simulated EHR): trust X-Forwarded-Host. */
		TRUST_PROXY?: string;
	}
}

export type Role = 'radiologist' | 'admin';
export interface User {
	user: string;
	name: string;
	role: Role;
	via: 'password' | 'sso' | 'local';
}

const SESSION_MS = 12 * 3600_000;
const PENDING_MS = 10 * 60_000;
const VERIFY_MS = 24 * 3600_000;
const RESET_MS = 3600_000;
const RESEND_MS = 60_000;
/** An account whose email was never confirmed is removed after a week. */
const UNVERIFIED_MS = 7 * 24 * 3600_000;
const PBKDF2_ITERATIONS = 100_000; // the most Workers' WebCrypto allows
const USER_NAME = /^[a-z][a-z0-9._-]{2,29}$/;
const RESERVED = new Set(['rad', 'admin', 'service', 'demo', 'hxsnap', 'root', 'system']);
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@.]{2,}$/;

/** Where neither shared password is set (local development), both shared accounts take "demo". */
const demoMode = (env: Env) => !env.RAD_PASSWORD && !env.ADMIN_PASSWORD;
const ACCOUNTS: Record<string, { name: string; role: Role; secret: (env: Env) => string | undefined; email: string }> = {
	rad: { name: 'Demo Radiologist', role: 'radiologist', secret: (env) => env.RAD_PASSWORD, email: 'rad@demo-health.example' },
	admin: { name: 'Demo Administrator', role: 'admin', secret: (env) => env.ADMIN_PASSWORD, email: 'admin@demo-health.example' },
};
/** The machine itself (interface engine, scripts) and the tests. */
const SERVICE: User = { user: 'service', name: 'HxSnap service', role: 'admin', via: 'local' };
const DEMO_CLIENT = 'hxsnap-demo';

const enc = new TextEncoder();
function b64url(bytes: ArrayBuffer | Uint8Array): string {
	let s = '';
	for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlJson(v: unknown): string {
	return b64url(enc.encode(JSON.stringify(v)));
}
function random(n = 32): string {
	return b64url(crypto.getRandomValues(new Uint8Array(n)));
}
function unb64url(s: string): Uint8Array {
	return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}
async function sha256(s: string): Promise<string> {
	return [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** Compares two secrets without leaking where they differ. */
async function same(a: string, b: string): Promise<boolean> {
	const [x, y] = await Promise.all([sha256(a), sha256(b)]);
	let d = 0;
	for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
	return d === 0;
}

/** A caller on this machine itself (the interface engine), not a browser through a proxy. */
const isLocalHost = (request: Request, url: URL) =>
	(url.hostname === 'localhost' || url.hostname === '127.0.0.1') &&
	!request.headers.has('X-Forwarded-For') && !request.headers.has('X-Forwarded-Host') && !request.headers.has('Forwarded');

/** The origin the browser sees. Anyone can send X-Forwarded-Host, so it counts only behind
 * HxSnap's own reverse proxy (TRUST_PROXY=1); otherwise a forged one could send an SSO sign-in
 * back to another site. */
export function publicOrigin(request: Request, url: URL, env: Env): string {
	const host = env.TRUST_PROXY === '1' ? request.headers.get('X-Forwarded-Host') : null;
	const proto = request.headers.get('X-Forwarded-Proto');
	return host ? `${proto || url.protocol.replace(':', '')}://${host}` : url.origin;
}

// ------------------------------------------------------------------ sessions

async function newSession(env: Env, u: Omit<User, 'via'>, via: User['via']): Promise<{ token: string; user: User; expires: number }> {
	const token = random();
	const expires = Date.now() + SESSION_MS;
	await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()).run();
	await env.DB.prepare('INSERT INTO sessions (token_hash, user, name, role, via, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
		.bind(await sha256(token), u.user, u.name, u.role, via, expires)
		.run();
	return { token, user: { ...u, via }, expires };
}

function tokenOf(request: Request, url: URL): string | null {
	const h = request.headers.get('Authorization');
	if (h?.startsWith('Bearer ')) return h.slice(7).trim() || null;
	// An <img> cannot send a header: a scanned page's image carries the token in its URL.
	if (request.method === 'GET' && url.pathname.startsWith('/api/scans/')) return url.searchParams.get('t');
	return null;
}

async function sessionUser(env: Env, token: string | null): Promise<User | null> {
	if (!token || token.length > 100) return null;
	const row = await env.DB.prepare('SELECT user, name, role, via, expires_at FROM sessions WHERE token_hash = ?')
		.bind(await sha256(token))
		.first<{ user: string; name: string; role: Role; via: User['via']; expires_at: number }>();
	if (!row || row.expires_at < Date.now()) return null;
	return { user: row.user, name: row.name, role: row.role, via: row.via };
}

/** Routes anyone may call: liveness, sign-in itself, the PACS launch redirect, the simulated
 * EHR's page data (synthetic, loaded by a <script> before sign-in can add a header), and a
 * FHIRcast WebSocket (its address is an unguessable capability, given only to a signed-in
 * subscriber, and a browser cannot add a header to it). */
function isOpen(request: Request, url: URL): boolean {
	const p = url.pathname;
	return (
		p === '/health' ||
		p.startsWith('/api/auth/') ||
		p === '/launch' ||
		p === '/data.js' ||
		!p.startsWith('/api/') ||
		(p.startsWith('/api/hub/ws/') && request.headers.get('Upgrade')?.toLowerCase() === 'websocket')
	);
}

/**
 * Who is calling. Throws 401 when a route needs a session and there is none. Returns null for an
 * open route called without one.
 */
export async function authenticate(request: Request, env: Env, url: URL): Promise<User | null> {
	const u = await sessionUser(env, tokenOf(request, url));
	if (u) return u;
	if (env.AUTH === 'off' || isLocalHost(request, url)) return SERVICE;
	if (isOpen(request, url)) return null;
	throw new HttpError(401, 'unauthenticated', 'Sign in to use HxSnap');
}

export function requireAdmin(u: User | null): User {
	if (!u || u.role !== 'admin') throw new HttpError(403, 'forbidden', 'Only an administrator can change this');
	return u;
}

// ------------------------------------------------------------------ routes

/** /api/auth/...: null when the path is not one of them. */
export async function authRoute(request: Request, env: Env, url: URL): Promise<Response | null> {
	const p = url.pathname;
	const m = request.method;
	if (p === '/api/auth/config' && m === 'GET') return json(config(env));
	if (p === '/api/auth/login' && m === 'POST') return login(request, env);
	if (p === '/api/auth/signup' && m === 'POST') return signup(request, env, url);
	if (p === '/api/auth/verify' && m === 'POST') return verify(request, env);
	if (p === '/api/auth/resend' && m === 'POST') return resend(request, env, url);
	if (p === '/api/auth/forgot' && m === 'POST') return forgot(request, env, url);
	if (p === '/api/auth/reset' && m === 'POST') return reset(request, env);
	if (p === '/api/auth/account' && m === 'DELETE') return deleteAccount(request, env, url);
	if (p === '/api/auth/logout' && m === 'POST') {
		const t = tokenOf(request, url);
		if (t) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(t)).run();
		return json({ ok: true });
	}
	if (p === '/api/auth/me' && m === 'GET') {
		const u = await sessionUser(env, tokenOf(request, url));
		if (!u) throw new HttpError(401, 'unauthenticated', 'Not signed in');
		return json({ user: u });
	}
	if (p === '/api/auth/sso/start' && m === 'GET') return ssoStart(request, env, url);
	if (p === '/api/auth/sso/callback' && m === 'GET') return ssoCallback(request, env, url);
	if (p === '/api/auth/sso/redeem' && m === 'POST') return ssoRedeem(request, env);
	if (p === '/api/auth/idp/.well-known/openid-configuration' && m === 'GET') return json(demoDiscovery(publicOrigin(request, url, env)));
	if (p === '/api/auth/idp/authorize') return demoAuthorize(request, env, url);
	if (p === '/api/auth/idp/token' && m === 'POST') {
		const form = new URLSearchParams(await request.text());
		return json(await demoToken(env, form, publicOrigin(request, url, env)));
	}
	if (p.startsWith('/api/auth/')) return json({ error: 'not_found' }, 404);
	return null;
}

function config(env: Env) {
	const real = !!env.OIDC_ISSUER;
	return {
		sso: { enabled: true, simulated: !real, name: real ? env.OIDC_NAME || 'your organization' : 'Demo Health System' },
		demoAccounts: demoMode(env),
		signup: true,
		turnstileSiteKey: env.TURNSTILE_SECRET && env.TURNSTILE_SITE_KEY ? env.TURNSTILE_SITE_KEY : null,
	};
}

/** A shared account's password: its own secret, or "demo" in local development; an account
 *  without one where the other is set is off. Compares even for an unknown or switched-off
 *  account, so the answer takes as long either way. */
async function passwordOk(env: Env, a: (typeof ACCOUNTS)[string] | undefined, password: string): Promise<boolean> {
	const secret = a ? (a.secret(env) ?? (demoMode(env) ? 'demo' : undefined)) : undefined;
	const ok = await same(password, secret ?? random());
	return !!secret && ok;
}

const BAD_CREDENTIALS = 'That user name and password do not match';

async function login(request: Request, env: Env): Promise<Response> {
	const body = await readJson(request);
	const name = str(body, 'user', { max: 254, required: true })!.trim().toLowerCase();
	const password = str(body, 'password', { max: 200, required: true, allowEmpty: true })!;
	const a = ACCOUNTS[name];
	if (a) {
		if (!(await passwordOk(env, a, password))) throw new HttpError(401, 'bad_credentials', BAD_CREDENTIALS);
		return json(await newSession(env, { user: name, name: a.name, role: a.role }, 'password'));
	}
	// An account of one's own, by user name or email.
	const u = await env.DB.prepare('SELECT user, email, name, pass, verified_at FROM users WHERE user = ? OR email = ?').bind(name, name).first<UserRow>();
	const ok = await checkPassword(password, u?.pass ?? null);
	if (!u || !ok) throw new HttpError(401, 'bad_credentials', BAD_CREDENTIALS);
	if (!u.verified_at) throw new HttpError(403, 'unverified', 'Confirm your email first: open the link we sent you, or ask for a new one.');
	await env.DB.prepare('UPDATE users SET last_login_at = ? WHERE user = ?').bind(Date.now(), u.user).run();
	return json(await newSession(env, { user: u.user, name: u.name, role: roleOf(env, u) }, 'password'));
}

// ------------------------------------------------------------------ accounts of one's own

interface UserRow {
	user: string;
	email: string;
	name: string;
	pass: string;
	verified_at: number | null;
}

/** PBKDF2-SHA256 with a random salt, kept as pbkdf2-sha256$<iterations>$<salt>$<hash>. */
async function hashPassword(password: string, salt: Uint8Array = crypto.getRandomValues(new Uint8Array(16)), iterations = PBKDF2_ITERATIONS): Promise<string> {
	const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
	const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
	return `pbkdf2-sha256$${iterations}$${b64url(salt)}$${b64url(bits)}`;
}

/** Whether the password matches the stored hash. With no stored hash it still hashes once, so an
 *  unknown user takes as long to refuse as a wrong password. */
async function checkPassword(password: string, stored: string | null): Promise<boolean> {
	const [alg, iterations, salt, hash] = (stored ?? '').split('$');
	if (alg !== 'pbkdf2-sha256' || !salt || !hash || !Number(iterations)) {
		await hashPassword(password);
		return false;
	}
	return same(await hashPassword(password, unb64url(salt), Number(iterations)), stored!);
}

/** An administrator: a verified email on ADMIN_EMAILS. */
function roleOf(env: Env, u: Pick<UserRow, 'email' | 'verified_at'>): Role {
	const admins = (env.ADMIN_EMAILS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
	return u.verified_at && admins.includes(u.email) ? 'admin' : 'radiologist';
}

function emailOf(body: Record<string, unknown>): string {
	const email = str(body, 'email', { max: 254, required: true })!.trim().toLowerCase();
	if (!EMAIL.test(email)) throw new HttpError(400, 'invalid_argument', 'Enter a valid email address');
	return email;
}

function newPassword(body: Record<string, unknown>, user: string, email: string): string {
	const password = str(body, 'password', { max: 200, required: true, allowEmpty: true })!;
	if (password.length < 10) throw new HttpError(400, 'weak_password', 'Use a password of at least 10 characters');
	const p = password.toLowerCase();
	if (p === user || p === email || p.includes(user)) throw new HttpError(400, 'weak_password', 'Use a password that is not your user name or email');
	return password;
}

/** Cloudflare Turnstile: that the form came from a person. Only with both the site key and the
 *  secret: without the site key the page cannot show the check, and every form would fail it. */
async function checkTurnstile(env: Env, request: Request, body: Record<string, unknown>): Promise<void> {
	if (!env.TURNSTILE_SECRET || !env.TURNSTILE_SITE_KEY) return;
	const form = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: typeof body.turnstile === 'string' ? body.turnstile.slice(0, 2048) : '' });
	const ip = request.headers.get('CF-Connecting-IP');
	if (ip) form.set('remoteip', ip);
	const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form })
		.then((res) => res.json() as Promise<{ success?: boolean }>)
		.catch(() => null);
	if (!r?.success) throw new HttpError(400, 'bot_check', 'The check that you are a person did not pass. Try again.');
}

/** The site the emailed links open: the HxSnap page that asked (the Pages site or a preview of
 *  it; a localhost page only from this machine), the simulated EHR's own address behind its
 *  proxy, or APP_URL. */
function appUrl(env: Env, request: Request, url: URL): string {
	const origin = request.headers.get('Origin');
	if (origin && isAllowedOrigin(origin) && (origin.startsWith('https:') || isLocalHost(request, url))) return origin;
	if (env.TRUST_PROXY === '1' || !env.APP_URL) return publicOrigin(request, url, env);
	return env.APP_URL.replace(/\/$/, '');
}

/**
 * Sends an email. On this machine without RESEND_API_KEY (local development) nothing is sent:
 * the answer carries the link instead (devLink), so sign-up can be tried without email.
 */
async function deliver(env: Env, request: Request, url: URL, to: string, subject: string, text: string, link: string): Promise<{ devLink?: string }> {
	if (!env.RESEND_API_KEY && isLocalHost(request, url)) return { devLink: link };
	try {
		await sendMail(env, { to, subject, text });
	} catch (err) {
		if (err instanceof MailError) throw new HttpError(503, 'mail_unavailable', 'HxSnap could not send email just now. Try again later.');
		throw err;
	}
	return {};
}

const FOOTER = '\n\nHxSnap is a research prototype: its patients are synthetic, and it is not for clinical use.';

function verifyText(app: string, user: string, link: string): string {
	return (
		`Confirm your email to finish creating your HxSnap account, ${user}:\n\n${link}\n\n` +
		'The link works once, for 24 hours. If you did not sign up, ignore this email.\n\n' +
		`Getting started:\n1. Watch HxSnap in 90 seconds: ${app}/video\n` +
		'2. Connect a model in Settings (an Anthropic or OpenAI API key): HxSnap writes new histories with it.\n' +
		'3. Open a study from today’s worklist.' +
		FOOTER
	);
}

/** A once-only link: only the token's SHA-256 is stored. */
async function linkToken(env: Env, kind: 'verify' | 'reset', user: string, ttl: number): Promise<string> {
	const token = random(32);
	await putPending(env, `${kind}:${await sha256(token)}`, { user }, ttl);
	return token;
}

/** At most one email of a kind per address a minute: true when one may go now. */
async function cooldown(env: Env, kind: string, email: string): Promise<boolean> {
	const key = `cooldown:${kind}:${await sha256(email)}`;
	const row = await env.DB.prepare('SELECT expires_at FROM sso_pending WHERE key = ?').bind(key).first<{ expires_at: number }>();
	if (row && row.expires_at > Date.now()) return false;
	await env.DB.prepare('DELETE FROM sso_pending WHERE key = ?').bind(key).run();
	await putPending(env, key, 1, RESEND_MS);
	return true;
}

const CHECK_EMAIL = 'Check your email: we sent a link to confirm the address. It works for 24 hours.';

/** POST /api/auth/signup {user, email, name?, password, turnstile?}: an account of one's own, to
 *  be confirmed by email. A taken email gets the same answer (and its owner an email saying so),
 *  so the form does not tell who has an account. */
async function signup(request: Request, env: Env, url: URL): Promise<Response> {
	const body = await readJson(request);
	await checkTurnstile(env, request, body);
	const user = str(body, 'user', { max: 30, required: true })!.trim().toLowerCase();
	if (!USER_NAME.test(user) || RESERVED.has(user)) {
		throw new HttpError(400, 'invalid_argument', 'A user name is 3 to 30 characters: lowercase letters, digits, dots, dashes or underscores, starting with a letter');
	}
	const email = emailOf(body);
	const name = (str(body, 'name', { max: 80, allowEmpty: true }) ?? '').trim() || user;
	const password = newPassword(body, user, email);
	await env.DB.prepare('DELETE FROM users WHERE verified_at IS NULL AND created_at < ?').bind(Date.now() - UNVERIFIED_MS).run();
	const { results } = await env.DB.prepare('SELECT user, email FROM users WHERE user = ? OR email = ?').bind(user, email).all<{ user: string; email: string }>();
	if (results.some((r) => r.user === user)) throw new HttpError(409, 'user_taken', 'That user name is taken: choose another');
	const app = appUrl(env, request, url);
	if (results.length) {
		await hashPassword(password); // as long as a new account takes, so the answer gives nothing away
		const sent = (await cooldown(env, 'signup', email))
			? await deliver(
					env,
					request,
					url,
					email,
					'Your HxSnap account',
					`Someone, maybe you, tried to create an HxSnap account with this email, which already has one.\n\nForgot your password? Reset it here: ${app}/reset.html\n\nIf it was not you, ignore this email.${FOOTER}`,
					`${app}/reset.html`,
				)
			: {};
		return json({ ok: true, message: CHECK_EMAIL, ...sent });
	}
	await env.DB.prepare('INSERT INTO users (user, email, name, pass, role, verified_at, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)')
		.bind(user, email, name, await hashPassword(password), 'radiologist', Date.now())
		.run();
	const link = `${app}/verify.html#t=${await linkToken(env, 'verify', user, VERIFY_MS)}`;
	await cooldown(env, 'verify', email);
	return json({ ok: true, message: CHECK_EMAIL, ...(await deliver(env, request, url, email, 'Confirm your email for HxSnap', verifyText(app, user, link), link)) });
}

/** POST /api/auth/verify {token}: confirms the email and signs in. */
async function verify(request: Request, env: Env): Promise<Response> {
	const token = str(await readJson(request), 'token', { max: 100, required: true })!;
	const p = await takePending<{ user: string }>(env, `verify:${await sha256(token)}`);
	if (!p) throw new HttpError(400, 'link_expired', 'This link expired or was already used. Sign in, or ask for a new one.');
	await env.DB.prepare('UPDATE users SET verified_at = ? WHERE user = ? AND verified_at IS NULL').bind(Date.now(), p.user).run();
	const u = await env.DB.prepare('SELECT user, email, name, pass, verified_at FROM users WHERE user = ?').bind(p.user).first<UserRow>();
	if (!u) throw new HttpError(400, 'link_expired', 'This account no longer exists. Sign up again.');
	return json({ ...(await newSession(env, { user: u.user, name: u.name, role: roleOf(env, u) }, 'password')), firstSignIn: true });
}

/** POST /api/auth/resend {email, turnstile?}: a new confirmation link. The same answer for any email. */
async function resend(request: Request, env: Env, url: URL): Promise<Response> {
	const body = await readJson(request);
	await checkTurnstile(env, request, body);
	const email = emailOf(body);
	const u = await env.DB.prepare('SELECT user FROM users WHERE email = ? AND verified_at IS NULL').bind(email).first<{ user: string }>();
	let sent = {};
	if (u && (await cooldown(env, 'verify', email))) {
		const app = appUrl(env, request, url);
		const link = `${app}/verify.html#t=${await linkToken(env, 'verify', u.user, VERIFY_MS)}`;
		sent = await deliver(env, request, url, email, 'Confirm your email for HxSnap', verifyText(app, u.user, link), link);
	}
	return json({ ok: true, message: 'If that email is waiting to be confirmed, a new link is on its way.', ...sent });
}

/** POST /api/auth/forgot {email, turnstile?}: a link to set a new password. The same answer for any email. */
async function forgot(request: Request, env: Env, url: URL): Promise<Response> {
	const body = await readJson(request);
	await checkTurnstile(env, request, body);
	const email = emailOf(body);
	const u = await env.DB.prepare('SELECT user FROM users WHERE email = ? AND verified_at IS NOT NULL').bind(email).first<{ user: string }>();
	let sent = {};
	if (u && (await cooldown(env, 'reset', email))) {
		const link = `${appUrl(env, request, url)}/reset.html#t=${await linkToken(env, 'reset', u.user, RESET_MS)}`;
		sent = await deliver(
			env,
			request,
			url,
			email,
			'Reset your HxSnap password',
			`Set a new password for your HxSnap account, ${u.user}, here:\n\n${link}\n\nThe link works once, for an hour. Setting a new password signs you out everywhere else. If you did not ask, ignore this email.${FOOTER}`,
			link,
		);
	}
	return json({ ok: true, message: 'If that email has an account, a link to reset the password is on its way.', ...sent });
}

/** POST /api/auth/reset {token, password}: sets the new password, signs out every other session and signs in. */
async function reset(request: Request, env: Env): Promise<Response> {
	const body = await readJson(request);
	const token = str(body, 'token', { max: 100, required: true })!;
	const key = `reset:${await sha256(token)}`;
	const expired = new HttpError(400, 'link_expired', 'This link expired or was already used. Ask for a new one.');
	// Read the link first and use it up only once the new password is acceptable, so a weak one
	// can be corrected without asking for another email.
	const row = await env.DB.prepare('SELECT value, expires_at FROM sso_pending WHERE key = ?').bind(key).first<{ value: string; expires_at: number }>();
	if (!row || row.expires_at < Date.now()) throw expired;
	const u = await env.DB.prepare('SELECT user, email, name, pass, verified_at FROM users WHERE user = ?')
		.bind((JSON.parse(row.value) as { user: string }).user)
		.first<UserRow>();
	if (!u) throw expired;
	const password = newPassword(body, u.user, u.email);
	if (!(await takePending<{ user: string }>(env, key))) throw expired;
	await env.DB.batch([
		env.DB.prepare('UPDATE users SET pass = ? WHERE user = ?').bind(await hashPassword(password), u.user),
		env.DB.prepare('DELETE FROM sessions WHERE user = ?').bind(u.user),
	]);
	return json(await newSession(env, { user: u.user, name: u.name, role: roleOf(env, u) }, 'password'));
}

/** DELETE /api/auth/account {password}: removes the signed-in user's own account and everything of
 *  theirs: their key and spend, settings, sessions and workspace. The shared accounts and single
 *  sign-on users have no account here to delete. */
async function deleteAccount(request: Request, env: Env, url: URL): Promise<Response> {
	const me = await sessionUser(env, tokenOf(request, url));
	if (!me) throw new HttpError(401, 'unauthenticated', 'Not signed in');
	const password = str(await readJson(request), 'password', { max: 200, required: true, allowEmpty: true })!;
	const u = await env.DB.prepare('SELECT user, email, name, pass, verified_at FROM users WHERE user = ?').bind(me.user).first<UserRow>();
	if (!u || me.via !== 'password') throw new HttpError(400, 'invalid_argument', 'Only an account created here can be deleted here');
	if (!(await checkPassword(password, u.pass))) throw new HttpError(401, 'bad_credentials', 'That password is not right');
	await deleteUserWorkspace(env, u.user);
	await env.DB.batch(
		['users', 'user_keys', 'user_model', 'user_spend', 'user_settings', 'sessions'].map((table) => env.DB.prepare(`DELETE FROM ${table} WHERE user = ?`).bind(u.user)),
	);
	return json({ ok: true });
}

// ------------------------------------------------------------------ single sign-on (OIDC)

interface Discovery {
	issuer: string;
	authorization_endpoint: string;
	token_endpoint: string;
}

function issuerOf(env: Env, origin: string): string {
	return env.OIDC_ISSUER ? env.OIDC_ISSUER.replace(/\/$/, '') : `${origin}/api/auth/idp`;
}

async function discover(env: Env, origin: string): Promise<Discovery> {
	if (!env.OIDC_ISSUER) return demoDiscovery(origin);
	const r = await fetch(`${issuerOf(env, origin)}/.well-known/openid-configuration`);
	if (!r.ok) throw new HttpError(502, 'sso_unavailable', 'The identity provider could not be reached');
	return r.json();
}

/** Where the page asked to go back to: one of HxSnap's own pages, never another site. */
function checkNext(next: string | null, origin: string): string {
	let u: URL;
	try {
		u = new URL(next ?? '');
	} catch {
		throw new HttpError(400, 'invalid_argument', 'next must be a URL of an HxSnap page');
	}
	if (u.origin !== origin && !isAllowedOrigin(u.origin)) throw new HttpError(400, 'invalid_argument', 'next must be a URL of an HxSnap page');
	u.hash = '';
	return u.toString();
}

async function putPending(env: Env, key: string, value: unknown, ttl = PENDING_MS): Promise<void> {
	await env.DB.prepare('DELETE FROM sso_pending WHERE expires_at < ?').bind(Date.now()).run();
	await env.DB.prepare('INSERT INTO sso_pending (key, value, expires_at) VALUES (?, ?, ?)').bind(key, JSON.stringify(value), Date.now() + ttl).run();
}
/** Reads and deletes: each state and code works once. */
async function takePending<T>(env: Env, key: string): Promise<T | null> {
	const row = await env.DB.prepare('DELETE FROM sso_pending WHERE key = ? RETURNING value, expires_at').bind(key).first<{ value: string; expires_at: number }>();
	if (!row || row.expires_at < Date.now()) return null;
	return JSON.parse(row.value) as T;
}

async function ssoStart(request: Request, env: Env, url: URL): Promise<Response> {
	const origin = publicOrigin(request, url, env);
	const next = checkNext(url.searchParams.get('next'), origin);
	const d = await discover(env, origin);
	const state = random(24);
	const verifier = random(48);
	const nonce = random(24);
	await putPending(env, `state:${state}`, { verifier, nonce, next });
	const challenge = b64url(await crypto.subtle.digest('SHA-256', enc.encode(verifier)));
	const to = new URL(d.authorization_endpoint);
	to.search = new URLSearchParams({
		response_type: 'code',
		client_id: env.OIDC_ISSUER ? (env.OIDC_CLIENT_ID ?? '') : DEMO_CLIENT,
		redirect_uri: `${origin}/api/auth/sso/callback`,
		scope: 'openid profile email',
		state,
		nonce,
		code_challenge: challenge,
		code_challenge_method: 'S256',
	}).toString();
	return new Response(null, { status: 302, headers: { Location: to.toString(), 'Cache-Control': 'no-store' } });
}

/** The ID token's claims. It came straight from the token endpoint over TLS, with the client's
 * credentials, so TLS stands in for its signature (OpenID Connect Core 3.1.3.7). */
function claimsOf(idToken: unknown): Record<string, unknown> {
	if (typeof idToken !== 'string') throw new HttpError(502, 'sso_failed', 'The identity provider sent no ID token');
	try {
		const part = idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
		return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (c) => c.charCodeAt(0))));
	} catch {
		throw new HttpError(502, 'sso_failed', 'The ID token could not be read');
	}
}

export function roleFromClaims(env: Env, c: Record<string, unknown>): Role {
	const email = String(c.email ?? '').toLowerCase();
	const groups = Array.isArray(c.groups) ? c.groups.map(String) : [];
	const admins = (env.OIDC_ADMIN_EMAILS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
	if (env.OIDC_ADMIN_GROUP && groups.includes(env.OIDC_ADMIN_GROUP)) return 'admin';
	if (email && admins.includes(email)) return 'admin';
	if (!env.OIDC_ISSUER && groups.includes('hxsnap-admins')) return 'admin';
	return 'radiologist';
}

async function ssoCallback(request: Request, env: Env, url: URL): Promise<Response> {
	const origin = publicOrigin(request, url, env);
	const state = url.searchParams.get('state') ?? '';
	const pending = await takePending<{ verifier: string; nonce: string; next: string }>(env, `state:${state}`);
	if (!pending) throw new HttpError(400, 'sso_failed', 'This sign-in expired or was already used. Start again.');
	const back = (hash: string) => new Response(null, { status: 302, headers: { Location: `${pending.next}#${hash}`, 'Cache-Control': 'no-store' } });
	if (url.searchParams.get('error')) return back(`sso_error=${encodeURIComponent(url.searchParams.get('error_description') || url.searchParams.get('error') || 'refused')}`);
	const code = url.searchParams.get('code') ?? '';
	const form = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: `${origin}/api/auth/sso/callback`, code_verifier: pending.verifier });
	let tokens: Record<string, unknown>;
	if (env.OIDC_ISSUER) {
		form.set('client_id', env.OIDC_CLIENT_ID ?? '');
		if (env.OIDC_CLIENT_SECRET) form.set('client_secret', env.OIDC_CLIENT_SECRET);
		const d = await discover(env, origin);
		const r = await fetch(d.token_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: form });
		if (!r.ok) return back('sso_error=' + encodeURIComponent('The identity provider refused the sign-in'));
		tokens = await r.json();
	} else {
		form.set('client_id', DEMO_CLIENT);
		tokens = await demoToken(env, form, origin);
	}
	const c = claimsOf(tokens.id_token);
	const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
	const clientId = env.OIDC_ISSUER ? env.OIDC_CLIENT_ID : DEMO_CLIENT;
	if (c.iss !== issuerOf(env, origin) || !aud.includes(clientId) || Number(c.exp) * 1000 < Date.now() || c.nonce !== pending.nonce) {
		return back('sso_error=' + encodeURIComponent('The sign-in could not be verified'));
	}
	const user = String(c.preferred_username && !env.OIDC_ISSUER ? c.preferred_username : (c.email ?? c.sub ?? '')).slice(0, 120);
	if (!user) return back('sso_error=' + encodeURIComponent('The identity provider sent no user'));
	// The page redeems a one-time code for the session, so the token never appears in a URL; the
	// session itself is made only then, so no raw token is ever stored.
	const handoff = random(24);
	await putPending(env, `handoff:${handoff}`, { user, name: String(c.name ?? c.email ?? user).slice(0, 80), role: roleFromClaims(env, c) });
	return back(`sso=${handoff}`);
}

async function ssoRedeem(request: Request, env: Env): Promise<Response> {
	const code = str(await readJson(request), 'code', { max: 100, required: true })!;
	const u = await takePending<Omit<User, 'via'>>(env, `handoff:${code}`);
	if (!u) throw new HttpError(400, 'sso_failed', 'This sign-in expired or was already used. Start again.');
	return json(await newSession(env, u, 'sso'));
}

// ------------------------------------------------------------------ the simulated identity provider

function demoDiscovery(origin: string): Discovery & Record<string, unknown> {
	const iss = `${origin}/api/auth/idp`;
	return {
		issuer: iss,
		authorization_endpoint: `${iss}/authorize`,
		token_endpoint: `${iss}/token`,
		response_types_supported: ['code'],
		code_challenge_methods_supported: ['S256'],
		scopes_supported: ['openid', 'profile', 'email'],
		id_token_signing_alg_values_supported: ['none'],
	};
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function demoPage(params: URLSearchParams, error = ''): Response {
	const hidden = ['client_id', 'redirect_uri', 'state', 'nonce', 'code_challenge', 'code_challenge_method', 'scope', 'response_type']
		.map((k) => `<input type="hidden" name="${k}" value="${esc(params.get(k) ?? '')}">`)
		.join('');
	const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Demo Health System sign-in</title>
<style>:root{--bg:#eef1f5;--card:#fff;--text:#1b2430;--muted:#5d6876;--line:#d6dce4;--accent:#5b3fa0}
@media (prefers-color-scheme:dark){:root{--bg:#14171c;--card:#1d2127;--text:#e6e9ee;--muted:#9aa3ad;--line:#2f353d;--accent:#b49cf0}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:16px}
main{width:100%;max-width:380px;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:26px}
.org{display:flex;align-items:center;gap:10px;font-weight:700}.org i{width:30px;height:30px;border-radius:8px;background:var(--accent);display:inline-block}
.sim{font-size:12px;color:var(--muted);margin:4px 0 18px}label{display:block;font-size:13px;color:var(--muted);margin:12px 0 4px}
input[type=text],input[type=password]{width:100%;font:inherit;padding:9px 10px;border:1px solid var(--line);border-radius:8px;background:transparent;color:var(--text)}
button{margin-top:18px;width:100%;font:inherit;font-weight:600;padding:10px;border:0;border-radius:8px;background:var(--accent);color:#fff;cursor:pointer}
.err{color:#c2410c;font-size:13px;margin-top:10px}.hint{font-size:12px;color:var(--muted);margin-top:14px}</style></head>
<body><main><div class="org"><i aria-hidden="true"></i>Demo Health System</div>
<p class="sim">Simulated identity provider (OpenID Connect) for the HxSnap demo. Not a real organization.</p>
<form method="post">${hidden}<label for="u">User name</label><input id="u" name="username" type="text" autocomplete="username" required autofocus>
<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required>
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}<button type="submit">Sign in</button></form>
<p class="hint">Directory: rad (Radiologists group) and admin (HxSnap administrators group).</p></main></body></html>`;
	return new Response(html, { status: error ? 401 : 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' } });
}

async function demoAuthorize(request: Request, env: Env, url: URL): Promise<Response> {
	const origin = publicOrigin(request, url, env);
	const params = request.method === 'POST' ? new URLSearchParams(await request.text()) : url.searchParams;
	if (params.get('client_id') !== DEMO_CLIENT || params.get('redirect_uri') !== `${origin}/api/auth/sso/callback` || params.get('code_challenge_method') !== 'S256' || !params.get('code_challenge')) {
		return json({ error: 'invalid_request', message: 'Unknown client or redirect URI' }, 400);
	}
	if (request.method !== 'POST') return demoPage(params);
	const name = (params.get('username') ?? '').trim().toLowerCase();
	const a = ACCOUNTS[name];
	if (!(await passwordOk(env, a, params.get('password') ?? ''))) return demoPage(params, 'That user name and password do not match.');
	const code = random(24);
	await putPending(env, `idp:${code}`, { user: name, challenge: params.get('code_challenge'), nonce: params.get('nonce') ?? '', redirect: params.get('redirect_uri') });
	const to = new URL(params.get('redirect_uri')!);
	to.searchParams.set('code', code);
	to.searchParams.set('state', params.get('state') ?? '');
	return new Response(null, { status: 302, headers: { Location: to.toString(), 'Cache-Control': 'no-store' } });
}

async function demoToken(env: Env, form: URLSearchParams, origin: string): Promise<Record<string, unknown>> {
	const p = await takePending<{ user: string; challenge: string; nonce: string; redirect: string }>(env, `idp:${form.get('code') ?? ''}`);
	if (!p || form.get('client_id') !== DEMO_CLIENT || form.get('redirect_uri') !== p.redirect) throw new HttpError(400, 'invalid_grant', 'Unknown or expired code');
	const challenge = b64url(await crypto.subtle.digest('SHA-256', enc.encode(form.get('code_verifier') ?? '')));
	if (challenge !== p.challenge) throw new HttpError(400, 'invalid_grant', 'PKCE verification failed');
	const a = ACCOUNTS[p.user];
	const now = Math.floor(Date.now() / 1000);
	const claims = {
		iss: `${origin}/api/auth/idp`,
		aud: DEMO_CLIENT,
		sub: `demo-${p.user}`,
		iat: now,
		exp: now + 300,
		nonce: p.nonce,
		preferred_username: p.user,
		name: a.name,
		email: a.email,
		groups: [a.role === 'admin' ? 'hxsnap-admins' : 'radiologists'],
	};
	// Unsigned: the simulated provider hands it to HxSnap directly, never through the browser.
	return { token_type: 'Bearer', access_token: random(), expires_in: 300, id_token: `${b64urlJson({ alg: 'none', typ: 'JWT' })}.${b64urlJson(claims)}.` };
}
