/**
 * Model connections: a signed-in user's own API key for Anthropic or OpenAI pays for their runs,
 * rewrites and questions, on the model they choose for it. One connection per provider; the
 * user picks which one their runs use. The platform's key (ANTHROPIC_API_KEY) is only for the
 * machine itself: the simulated EHR's interface engine and scripts on localhost, and the tests.
 *
 * A key is checked with its provider before it is saved (listing models costs nothing), then
 * kept encrypted in D1 (`user_keys`): AES-256-GCM under KEY_ENCRYPTION_KEY, a Worker secret, with
 * a new IV each save and the user name (and provider) as associated data, so a ciphertext does
 * not open for another account or as the other provider's key. It is decrypted only for the
 * request that calls the model, and is never logged, returned to a browser or put in an error:
 * the page sees its last 4 characters.
 *
 * Models are those the account can use that HxSnap has prices for (spend.ts), so every call is
 * metered: Claude Sonnet 5.5 is the one the prompts were tuned and tested on.
 *
 *   GET    /api/me/connections                    connections, the one in use, spend and cap
 *   PUT    /api/me/connections/:provider          {key, use?} check the key, save it (replaces)
 *   GET    /api/me/connections/:provider/models   the models that connection can use
 *   PUT    /api/me/connections/:provider/model    {model} the model it runs
 *   PUT    /api/me/connections/active             {provider} which connection runs use
 *   DELETE /api/me/connections/:provider          remove it
 *   PUT    /api/me/cap                            {usd | null} the user's own daily cap
 */
import { HttpError, readJson, str } from './api';
import type { User } from './auth';
import { API_VERSION } from './claude';
import { json } from './http';
import { OPENAI_BASE, OPENAI_PREFIX } from './openai';
import { usesLocal, withModel } from './settings';
import { checkBudget, NoKeyError, priceOf, userBudget } from './spend';
import { apiKeyFor } from './claude';

declare global {
	interface Env {
		/** base64 of 32 random bytes (a Worker secret): encrypts the users' API keys. */
		KEY_ENCRYPTION_KEY?: string;
	}
}

export type Provider = 'anthropic' | 'openai';
interface ProviderInfo {
	name: string;
	/** What a key looks like, to catch a paste of the wrong thing before asking the provider. */
	shape: RegExp;
	placeholder: string;
	recommended: string;
	console: string;
	/** The account's models, as ids, or a refusal. */
	list: (key: string) => Promise<string[]>;
}

const FORMAT = 'v1:';
const enc = new TextEncoder();

async function modelsFrom(url: string, headers: Record<string, string>, name: string): Promise<string[]> {
	let r: Response;
	try {
		r = await fetch(url, { headers });
	} catch {
		throw new HttpError(502, 'key_unchecked', `${name} could not be reached to check the key. Try again.`);
	}
	if (r.status === 401 || r.status === 403) throw new HttpError(400, 'key_rejected', `${name} did not accept this key. Check it in the ${name} console and paste it again.`);
	if (!r.ok) throw new HttpError(502, 'key_unchecked', `${name} could not check the key just now (HTTP ${r.status}). Try again.`);
	const j = (await r.json().catch(() => ({}))) as { data?: { id?: string }[] };
	return (j.data ?? []).map((m) => String(m.id ?? '')).filter(Boolean);
}

export const PROVIDERS: Record<Provider, ProviderInfo> = {
	anthropic: {
		name: 'Anthropic',
		shape: /^sk-ant-[A-Za-z0-9_-]{20,250}$/,
		placeholder: 'sk-ant-…',
		recommended: 'claude-sonnet-5-5',
		console: 'https://console.anthropic.com',
		list: (key) => modelsFrom('https://api.anthropic.com/v1/models?limit=100', { 'x-api-key': key, 'anthropic-version': API_VERSION }, 'Anthropic'),
	},
	openai: {
		name: 'OpenAI',
		shape: /^sk-(?!ant-)[A-Za-z0-9_-]{20,300}$/,
		placeholder: 'sk-…',
		recommended: 'gpt-6.2-sol',
		console: 'https://platform.openai.com/api-keys',
		list: (key) => modelsFrom(`${OPENAI_BASE}/models`, { authorization: `Bearer ${key}` }, 'OpenAI'),
	},
};

function providerOf(p: string): Provider {
	if (p !== 'anthropic' && p !== 'openai') throw new HttpError(404, 'not_found', 'HxSnap connects to Anthropic or OpenAI');
	return p;
}

/** OpenAI variants of a priced model that do not write text in chat (audio, realtime, search, images…). */
const NOT_CHAT = /(audio|realtime|tts|transcribe|search|image|embedding|moderation|codex)/;

/** The models a connection offers: the account's own that HxSnap has prices for, the recommended first. */
export function offered(provider: Provider, ids: string[]): string[] {
	const ok = [...new Set(ids)].filter(
		(id) =>
			priceOf(provider === 'openai' ? `${OPENAI_PREFIX}${id}` : id) &&
			(provider === 'openai' ? !id.startsWith('claude') && !NOT_CHAT.test(id) : id.startsWith('claude-')),
	);
	const rec = PROVIDERS[provider].recommended;
	return ok.sort((a, b) => Number(b === rec) - Number(a === rec) || a.localeCompare(b));
}

// ------------------------------------------------------------------ encryption

function b64(bytes: ArrayBuffer | Uint8Array): string {
	let s = '';
	for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
	return btoa(s);
}
function unb64(s: string): Uint8Array {
	return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

async function kek(env: Env): Promise<CryptoKey> {
	let raw: Uint8Array | null = null;
	try {
		raw = env.KEY_ENCRYPTION_KEY ? unb64(env.KEY_ENCRYPTION_KEY.trim()) : null;
	} catch {
		raw = null;
	}
	if (!raw || raw.length !== 32) throw new HttpError(503, 'keys_unavailable', 'This server cannot keep API keys yet (KEY_ENCRYPTION_KEY is not set)');
	return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
// Anthropic keys keep the associated data they were first sealed with.
const aad = (user: string, provider: Provider) => enc.encode(provider === 'anthropic' ? `hxsnap-user-key:${user}` : `hxsnap-user-key:${user}:${provider}`);

/** Encrypts a user's key for storage. */
export async function sealKey(env: Env, user: string, key: string, provider: Provider = 'anthropic'): Promise<{ cipher: string; iv: string }> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(user, provider) }, await kek(env), enc.encode(key));
	return { cipher: FORMAT + b64(sealed), iv: b64(iv) };
}

/** Decrypts a stored key; throws if it was sealed for another user, provider or secret. */
export async function openKey(env: Env, user: string, cipher: string, iv: string, provider: Provider = 'anthropic'): Promise<string> {
	if (!cipher.startsWith(FORMAT)) throw new Error('unknown key format');
	const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv), additionalData: aad(user, provider) }, await kek(env), unb64(cipher.slice(FORMAT.length)));
	return new TextDecoder().decode(plain);
}

// ------------------------------------------------------------------ the model a call uses

/** The machine itself (the interface engine, scripts, tests): the platform key. */
const isMachine = (u: User | null) => u?.via === 'local';

/**
 * The environment a model call uses for this caller: the model and key of the connection their
 * runs use (no key when they have none), and `keyOwner` so spending is metered on their account.
 * The machine itself keeps the platform key and model. A browser user is never given the
 * platform key.
 */
export async function withUserModel<E extends Env>(env: E, user: User | null): Promise<E & { keyOwner?: string }> {
	if (isMachine(user)) return env;
	const none = { ...env, ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', keyOwner: user?.user };
	if (!user) return none;
	const row = await env.DB.prepare(
		'SELECT k.provider, k.model, k.cipher, k.iv FROM user_model m JOIN user_keys k ON k.user = m.user AND k.provider = m.provider WHERE m.user = ?',
	)
		.bind(user.user)
		.first<{ provider: Provider; model: string; cipher: string; iv: string }>();
	if (!row) return none;
	const key = await openKey(env, user.user, row.cipher, row.iv, row.provider).catch(() => {
		console.error('a saved API key could not be decrypted (was KEY_ENCRYPTION_KEY changed?)');
		return '';
	});
	if (!key) return none;
	return row.provider === 'openai'
		? { ...env, MODEL: `${OPENAI_PREFIX}${row.model}`, ANTHROPIC_API_KEY: '', OPENAI_API_KEY: key, keyOwner: user.user }
		: { ...env, MODEL: row.model, ANTHROPIC_API_KEY: key, OPENAI_API_KEY: '', keyOwner: user.user };
}

/**
 * The checked environment for one model call by this caller: the model chosen in Settings (a
 * hospital's local model wins) and their connection, within the cap that applies. Throws
 * NoKeyError when a provider is to be called and the user has no connection, and BudgetError
 * past the cap.
 */
export async function modelEnv(env: Env, user: User | null): Promise<Env & { keyOwner?: string; LOCAL_BASE_URL?: string }> {
	const menv = await withModel(await withUserModel(env, user));
	if (!usesLocal(menv)) {
		if (!apiKeyFor(menv)) throw new NoKeyError();
		await checkBudget(menv);
	}
	return menv;
}

// ------------------------------------------------------------------ routes

function own(u: User | null): User {
	if (!u || isMachine(u)) throw new HttpError(400, 'invalid_argument', 'Sign in to keep model connections of your own');
	return u;
}

/** GET /api/me/connections: the user's connections (last 4 characters of each key only), the one their runs use, spend and cap. */
export async function connectionsRoute(env: Env, user: User | null): Promise<Response> {
	const u = own(user);
	const [rows, active, b] = await Promise.all([
		env.DB.prepare('SELECT provider, hint, model, created_at FROM user_keys WHERE user = ? ORDER BY provider').bind(u.user).all<{ provider: Provider; hint: string; model: string; created_at: number }>(),
		env.DB.prepare('SELECT provider FROM user_model WHERE user = ?').bind(u.user).first<{ provider: Provider | null }>(),
		userBudget(env, u.user),
	]);
	const connections = rows.results.map((r) => ({ provider: r.provider, name: PROVIDERS[r.provider].name, hint: r.hint, model: r.model, addedAt: r.created_at }));
	const using = active?.provider && connections.some((c) => c.provider === active.provider) ? active.provider : null;
	return json({
		connections,
		active: using,
		spentToday: b.spent,
		spentMonth: b.month,
		cap: b.cap || null,
		day: b.day,
		canStore: !!env.KEY_ENCRYPTION_KEY,
		providers: (Object.keys(PROVIDERS) as Provider[]).map((id) => ({ id, name: PROVIDERS[id].name, recommended: PROVIDERS[id].recommended, placeholder: PROVIDERS[id].placeholder, console: PROVIDERS[id].console })),
		tested: 'claude-sonnet-5-5',
	});
}

async function setActive(env: Env, user: string, provider: Provider | null): Promise<void> {
	await env.DB.prepare('INSERT INTO user_model (user, provider) VALUES (?, ?) ON CONFLICT (user) DO UPDATE SET provider = excluded.provider').bind(user, provider).run();
}

/** PUT /api/me/connections/:provider {key, use?}: check the key with the provider, then keep it
 *  encrypted, on the recommended model when the account has it. The first connection is used for
 *  runs; `use` makes this one used. Answers with the models it offers. */
export async function saveConnectionRoute(env: Env, p: string, request: Request, user: User | null): Promise<Response> {
	const u = own(user);
	const provider = providerOf(p);
	const info = PROVIDERS[provider];
	const body = await readJson(request);
	const key = str(body, 'key', { max: 400, required: true })!.trim();
	if (provider === 'openai' && key.startsWith('sk-ant-')) throw new HttpError(400, 'invalid_argument', 'That is an Anthropic key: choose Anthropic as the provider');
	if (!info.shape.test(key)) throw new HttpError(400, 'invalid_argument', `That does not look like an ${info.name} API key: those start with ${info.placeholder.replace('…', '')}`);
	await kek(env); // before the provider is asked: a server that cannot keep keys says so first
	const models = offered(provider, await info.list(key));
	if (!models.length) throw new HttpError(400, 'no_models', `This ${info.name} account has none of the models HxSnap supports yet`);
	const { cipher, iv } = await sealKey(env, u.user, key, provider);
	const prev = await env.DB.prepare('SELECT model FROM user_keys WHERE user = ? AND provider = ?').bind(u.user, provider).first<{ model: string }>();
	const model = prev && models.includes(prev.model) ? prev.model : models[0];
	await env.DB.prepare(
		'INSERT INTO user_keys (user, provider, cipher, iv, hint, model, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user, provider) DO UPDATE SET cipher = excluded.cipher, iv = excluded.iv, hint = excluded.hint, model = excluded.model, created_at = excluded.created_at',
	)
		.bind(u.user, provider, cipher, iv, key.slice(-4), model, Date.now())
		.run();
	const active = await env.DB.prepare('SELECT provider FROM user_model WHERE user = ?').bind(u.user).first<{ provider: Provider | null }>();
	if (body.use === true || !active?.provider) await setActive(env, u.user, provider);
	const state = (await (await connectionsRoute(env, u)).json()) as Record<string, unknown>;
	return json({ ...state, models: { provider, ids: models } });
}

async function storedKey(env: Env, user: string, provider: Provider): Promise<string> {
	const row = await env.DB.prepare('SELECT cipher, iv FROM user_keys WHERE user = ? AND provider = ?').bind(user, provider).first<{ cipher: string; iv: string }>();
	if (!row) throw new HttpError(404, 'not_found', `No ${PROVIDERS[provider].name} connection yet`);
	return openKey(env, user, row.cipher, row.iv, provider);
}

/** GET /api/me/connections/:provider/models: the models this connection can run. */
export async function modelsRoute(env: Env, p: string, user: User | null): Promise<Response> {
	const u = own(user);
	const provider = providerOf(p);
	const ids = offered(provider, await PROVIDERS[provider].list(await storedKey(env, u.user, provider)));
	return json({ provider, ids, recommended: PROVIDERS[provider].recommended, tested: 'claude-sonnet-5-5' });
}

/** PUT /api/me/connections/:provider/model {model}: the model this connection runs. */
export async function setModelRoute(env: Env, p: string, request: Request, user: User | null): Promise<Response> {
	const u = own(user);
	const provider = providerOf(p);
	const model = str(await readJson(request), 'model', { max: 100, required: true })!.trim();
	const ids = offered(provider, await PROVIDERS[provider].list(await storedKey(env, u.user, provider)));
	if (!ids.includes(model)) throw new HttpError(400, 'invalid_argument', `That model is not offered for this ${PROVIDERS[provider].name} connection`);
	await env.DB.prepare('UPDATE user_keys SET model = ? WHERE user = ? AND provider = ?').bind(model, u.user, provider).run();
	return connectionsRoute(env, u);
}

/** PUT /api/me/connections/active {provider}: which connection the user's runs use. */
export async function useConnectionRoute(env: Env, request: Request, user: User | null): Promise<Response> {
	const u = own(user);
	const provider = providerOf(str(await readJson(request), 'provider', { max: 20, required: true })!);
	const has = await env.DB.prepare('SELECT 1 AS x FROM user_keys WHERE user = ? AND provider = ?').bind(u.user, provider).first();
	if (!has) throw new HttpError(409, 'no_key', `Connect ${PROVIDERS[provider].name} first`);
	await setActive(env, u.user, provider);
	return connectionsRoute(env, u);
}

/** DELETE /api/me/connections/:provider: forget that key. If runs used it, they use the other
 *  connection when there is one, else none. */
export async function deleteConnectionRoute(env: Env, p: string, user: User | null): Promise<Response> {
	const u = own(user);
	const provider = providerOf(p);
	await env.DB.prepare('DELETE FROM user_keys WHERE user = ? AND provider = ?').bind(u.user, provider).run();
	const active = await env.DB.prepare('SELECT provider FROM user_model WHERE user = ?').bind(u.user).first<{ provider: Provider | null }>();
	if (active?.provider === provider) {
		const other = await env.DB.prepare('SELECT provider FROM user_keys WHERE user = ? LIMIT 1').bind(u.user).first<{ provider: Provider }>();
		await setActive(env, u.user, other?.provider ?? null);
	}
	return connectionsRoute(env, u);
}

/** PUT /api/me/cap {usd}: the user's own daily cap across their connections; null or 0 for none. */
export async function capRoute(env: Env, request: Request, user: User | null): Promise<Response> {
	const u = own(user);
	const v = (await readJson(request)).usd;
	const usd = v === null || v === undefined || v === '' || v === 0 ? null : Number(v);
	if (usd !== null && (!Number.isFinite(usd) || usd < 0.5 || usd > 1000)) {
		throw new HttpError(400, 'invalid_argument', 'The daily cap must be between $0.50 and $1,000, or empty for none');
	}
	await env.DB.prepare('INSERT INTO user_model (user, provider, cap_usd) VALUES (?, NULL, ?) ON CONFLICT (user) DO UPDATE SET cap_usd = excluded.cap_usd').bind(u.user, usd).run();
	return connectionsRoute(env, u);
}
