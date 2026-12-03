/**
 * Bring your own key: a signed-in user's own Claude API key pays for their runs, rewrites and
 * questions. The platform's key (ANTHROPIC_API_KEY) is only for the machine itself: the simulated
 * EHR's interface engine and scripts on localhost, and the tests.
 *
 * The key is checked with Anthropic before it is saved (listing models costs nothing), then kept
 * encrypted in D1 (`user_keys`): AES-256-GCM under KEY_ENCRYPTION_KEY, a Worker secret, with a new
 * IV each save and the user name as associated data, so a ciphertext copied to another account
 * does not open. It is decrypted only for the request that calls the model, and is never logged,
 * returned to a browser or put in an error: the page sees its last 4 characters.
 *
 *   GET    /api/me/key          {key: {hint, addedAt} | null, spentToday, spentMonth, cap, day, canStore}
 *   PUT    /api/me/key          {key} check it with Anthropic, then save it (replaces the old one)
 *   DELETE /api/me/key          remove it
 *   PUT    /api/me/key/cap      {usd | null} the user's own daily cap on their key
 */
import { HttpError, readJson, str } from './api';
import type { User } from './auth';
import { API_VERSION } from './claude';
import { json } from './http';
import { usesLocal, withModel } from './settings';
import { checkBudget, NoKeyError, userBudget } from './spend';

declare global {
	interface Env {
		/** base64 of 32 random bytes (a Worker secret): encrypts the users' API keys. */
		KEY_ENCRYPTION_KEY?: string;
	}
}

const MODELS_URL = 'https://api.anthropic.com/v1/models?limit=1';
const KEY_SHAPE = /^sk-ant-[A-Za-z0-9_-]{20,250}$/;
const FORMAT = 'v1:';
const enc = new TextEncoder();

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
const aad = (user: string) => enc.encode(`hxsnap-user-key:${user}`);

/** Encrypts a user's key for storage. */
export async function sealKey(env: Env, user: string, key: string): Promise<{ cipher: string; iv: string }> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(user) }, await kek(env), enc.encode(key));
	return { cipher: FORMAT + b64(sealed), iv: b64(iv) };
}

/** Decrypts a stored key; throws if it was sealed for another user or under another secret. */
export async function openKey(env: Env, user: string, cipher: string, iv: string): Promise<string> {
	if (!cipher.startsWith(FORMAT)) throw new Error('unknown key format');
	const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv), additionalData: aad(user) }, await kek(env), unb64(cipher.slice(FORMAT.length)));
	return new TextDecoder().decode(plain);
}

/** The machine itself (the interface engine, scripts, tests): the platform key. */
const isMachine = (u: User | null) => u?.via === 'local';

/**
 * The environment a model call uses for this caller: a signed-in user's own key (empty when they
 * have none), and `keyOwner` so spending is metered on their account. The machine itself keeps
 * the platform key. A browser user is never given the platform key.
 */
export async function withUserKey<E extends Env>(env: E, user: User | null): Promise<E & { keyOwner?: string }> {
	if (isMachine(user)) return env;
	let key = '';
	if (user) {
		const row = await env.DB.prepare('SELECT cipher, iv FROM user_keys WHERE user = ?').bind(user.user).first<{ cipher: string; iv: string }>();
		if (row) {
			key = await openKey(env, user.user, row.cipher, row.iv).catch(() => {
				console.error('a saved API key could not be decrypted (was KEY_ENCRYPTION_KEY changed?)');
				return '';
			});
		}
	}
	return { ...env, ANTHROPIC_API_KEY: key, keyOwner: user?.user };
}

/**
 * The checked environment for one model call by this caller: the model chosen in Settings and
 * their key, within the cap that applies. Throws NoKeyError when Claude is to be called and the
 * user has no key, and BudgetError past the cap. A local model needs neither.
 */
export async function modelEnv(env: Env, user: User | null): Promise<Env & { keyOwner?: string; LOCAL_BASE_URL?: string }> {
	const menv = await withModel(await withUserKey(env, user));
	if (!usesLocal(menv)) {
		if (!menv.ANTHROPIC_API_KEY) throw new NoKeyError();
		await checkBudget(menv);
	}
	return menv;
}

// ------------------------------------------------------------------ routes

function own(u: User | null): User {
	if (!u || isMachine(u)) throw new HttpError(400, 'invalid_argument', 'Sign in to keep a Claude API key of your own');
	return u;
}

/** GET /api/me/key: whether the user has a key (its last 4 characters only), and their spend on it. */
export async function keyRoute(env: Env, user: User | null): Promise<Response> {
	const u = own(user);
	const [row, b] = await Promise.all([
		env.DB.prepare('SELECT hint, created_at FROM user_keys WHERE user = ?').bind(u.user).first<{ hint: string; created_at: number }>(),
		userBudget(env, u.user),
	]);
	return json({
		key: row ? { hint: row.hint, addedAt: row.created_at } : null,
		spentToday: b.spent,
		spentMonth: b.month,
		cap: b.cap || null,
		day: b.day,
		canStore: !!env.KEY_ENCRYPTION_KEY,
	});
}

/** Whether Anthropic accepts the key: listing models is free. */
async function checkWithAnthropic(key: string): Promise<void> {
	let r: Response;
	try {
		r = await fetch(MODELS_URL, { headers: { 'x-api-key': key, 'anthropic-version': API_VERSION } });
	} catch {
		throw new HttpError(502, 'key_unchecked', 'Anthropic could not be reached to check the key. Try again.');
	}
	if (r.status === 401 || r.status === 403) throw new HttpError(400, 'key_rejected', 'Anthropic did not accept this key. Check it in the Anthropic Console and paste it again.');
	if (!r.ok) throw new HttpError(502, 'key_unchecked', `Anthropic could not check the key just now (HTTP ${r.status}). Try again.`);
}

/** PUT /api/me/key {key}: check the key with Anthropic, then keep it encrypted. Its cap stays. */
export async function saveKeyRoute(env: Env, request: Request, user: User | null): Promise<Response> {
	const u = own(user);
	const key = str(await readJson(request), 'key', { max: 300, required: true })!.trim();
	if (!KEY_SHAPE.test(key)) throw new HttpError(400, 'invalid_argument', 'That does not look like a Claude API key: those start with sk-ant-');
	await kek(env); // before Anthropic is asked: a server that cannot keep keys says so first
	await checkWithAnthropic(key);
	const { cipher, iv } = await sealKey(env, u.user, key);
	await env.DB.prepare(
		'INSERT INTO user_keys (user, cipher, iv, hint, cap_usd, created_at) VALUES (?, ?, ?, ?, NULL, ?) ON CONFLICT (user) DO UPDATE SET cipher = excluded.cipher, iv = excluded.iv, hint = excluded.hint, created_at = excluded.created_at',
	)
		.bind(u.user, cipher, iv, key.slice(-4), Date.now())
		.run();
	return keyRoute(env, u);
}

/** DELETE /api/me/key: forget the key (and its cap). */
export async function deleteKeyRoute(env: Env, user: User | null): Promise<Response> {
	const u = own(user);
	await env.DB.prepare('DELETE FROM user_keys WHERE user = ?').bind(u.user).run();
	return keyRoute(env, u);
}

/** PUT /api/me/key/cap {usd}: the user's own daily cap on their key; null or 0 for none. */
export async function capRoute(env: Env, request: Request, user: User | null): Promise<Response> {
	const u = own(user);
	const v = (await readJson(request)).usd;
	const usd = v === null || v === undefined || v === '' || v === 0 ? null : Number(v);
	if (usd !== null && (!Number.isFinite(usd) || usd < 0.5 || usd > 1000)) {
		throw new HttpError(400, 'invalid_argument', 'The daily cap must be between $0.50 and $1,000, or empty for none');
	}
	const r = await env.DB.prepare('UPDATE user_keys SET cap_usd = ? WHERE user = ?').bind(usd, u.user).run();
	if (!r.meta.changes) throw new HttpError(409, 'no_key', 'Add your key first, then set a cap on it');
	return keyRoute(env, u);
}
