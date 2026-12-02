/**
 * Sign-in. Every page asks for it first (public/auth.js), and every API route but a few needs a
 * signed-in session, so only people who signed in can make HxSnap call the model.
 *
 * Two ways in:
 * - A user name and password. Two demo accounts: rad (a radiologist) and admin (an administrator,
 *   who also edits prompts and settings). Their passwords are "demo" unless RAD_PASSWORD and
 *   ADMIN_PASSWORD are set (Worker secrets).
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
import { HttpError, readJson, str } from './api';
import { isAllowedOrigin, json } from './http';

declare global {
	interface Env {
		/** "off" in tests only: no sign-in needed. */
		AUTH?: string;
		RAD_PASSWORD?: string;
		ADMIN_PASSWORD?: string;
		/** TEMPORARY, for the RSNA 2026 hackathon judging: "1" (wrangler.jsonc) lets "demo" sign in
		 *  to both demo accounts even where RAD_PASSWORD or ADMIN_PASSWORD is set. Remove after judging. */
		DEMO_LOGINS?: string;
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
const ACCOUNTS: Record<string, { name: string; role: Role; password: (env: Env) => string; email: string }> = {
	rad: { name: 'Demo Radiologist', role: 'radiologist', password: (env) => env.RAD_PASSWORD || 'demo', email: 'rad@demo-health.example' },
	admin: { name: 'Demo Administrator', role: 'admin', password: (env) => env.ADMIN_PASSWORD || 'demo', email: 'admin@demo-health.example' },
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
		demoAccounts: env.DEMO_LOGINS === '1' || (!env.RAD_PASSWORD && !env.ADMIN_PASSWORD),
	};
}

/** A demo account's password, or "demo" while DEMO_LOGINS is "1" (temporary, for the hackathon
 *  judging). Compares even for an unknown user, so the answer takes as long either way. */
async function passwordOk(env: Env, a: (typeof ACCOUNTS)[string] | undefined, password: string): Promise<boolean> {
	const own = await same(password, a ? a.password(env) : random());
	const demo = await same(password, env.DEMO_LOGINS === '1' ? 'demo' : random());
	return !!a && (own || demo);
}

async function login(request: Request, env: Env): Promise<Response> {
	const body = await readJson(request);
	const name = str(body, 'user', { max: 80, required: true })!.trim().toLowerCase();
	const password = str(body, 'password', { max: 200, required: true, allowEmpty: true })!;
	const a = ACCOUNTS[name];
	if (!(await passwordOk(env, a, password))) throw new HttpError(401, 'bad_credentials', 'That user name and password do not match');
	return json(await newSession(env, { user: name, name: a.name, role: a.role }, 'password'));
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

async function putPending(env: Env, key: string, value: unknown): Promise<void> {
	await env.DB.prepare('DELETE FROM sso_pending WHERE expires_at < ?').bind(Date.now()).run();
	await env.DB.prepare('INSERT INTO sso_pending (key, value, expires_at) VALUES (?, ?, ?)').bind(key, JSON.stringify(value), Date.now() + PENDING_MS).run();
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
