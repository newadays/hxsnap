/**
 * What model calls cost, and the caps on it.
 *
 * Runs, rewrites and questions spend a Claude API key: a signed-in user's own (src/keys.ts), or
 * the platform's for the machine itself (the simulated EHR's interface engine and scripts). Each
 * call is metered from the token usage the API reports, per UTC day:
 * - on the platform key, against DAILY_BUDGET_USD (the simulated EHR sets it from
 *   HXSNAP_DAILY_BUDGET, default 10; unset or 0: no cap);
 * - on a user's key, against the daily cap they set themselves, if any.
 * Once a cap is reached nothing new calls the model until the next day (UTC): stored and cached
 * histories are still shown.
 */
import type { Usage } from './claude';

declare global {
	interface Env {
		/** Dollars of model use allowed per UTC day on the platform key; unset or 0 means no cap. */
		DAILY_BUDGET_USD?: string;
	}
}

/** The environment of a model call made with a signed-in user's own key (src/keys.ts). */
export type KeyedEnv = Env & { keyOwner?: string };

/** Dollars per million tokens: input, output, cache write, cache read. */
const PRICES: Record<string, [number, number, number, number]> = {
	'claude-sonnet-5-5': [2, 10, 2.5, 0.1],
	'claude-opus-5-5': [4, 20, 5, 0.2],
};
const FALLBACK = PRICES['claude-opus-5-5']; // an unlisted model is priced high, so the cap errs safe

/** What a model call (or a run's summed usage) cost, in dollars. */
export function costOf(usage: Usage, model: string): number {
	if (model.startsWith('local:')) return 0; // the hospital's own hardware
	const [inp, out, write, read] = PRICES[model] ?? FALLBACK;
	return (
		(usage.input_tokens * inp + usage.output_tokens * out + (usage.cache_creation_input_tokens ?? 0) * write + (usage.cache_read_input_tokens ?? 0) * read) /
		1_000_000
	);
}

/** The run, rewrite or question was refused because today's budget is spent. */
export class BudgetError extends Error {
	constructor(message = "The demo's model budget for today is used up: stored histories are still shown, and new ones resume tomorrow (UTC).") {
		super(message);
		this.name = 'BudgetError';
	}
}

export const NO_KEY_MESSAGE = 'Add your Claude API key in Settings to write new histories. Histories already written are still shown.';

/** The run, rewrite or question needs the model, and the signed-in user has not added a key. */
export class NoKeyError extends Error {
	readonly code = 'no_api_key';
	constructor() {
		super(NO_KEY_MESSAGE);
		this.name = 'NoKeyError';
	}
}

const today = () => new Date().toISOString().slice(0, 10);

function cap(env: Env): number {
	const n = Number(env.DAILY_BUDGET_USD ?? 0);
	return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Today's spend on the platform key and its cap (0: no cap). */
export async function budget(env: Env): Promise<{ day: string; spent: number; cap: number }> {
	const day = today();
	const row = await env.DB.prepare('SELECT usd FROM spend WHERE day = ?').bind(day).first<{ usd: number }>();
	return { day, spent: row?.usd ?? 0, cap: cap(env) };
}

/** A user's estimated spend on their own key today and this month (UTC), and their daily cap (0: none). */
export async function userBudget(env: Env, user: string): Promise<{ day: string; spent: number; month: number; cap: number }> {
	const day = today();
	const [spent, month, key] = await Promise.all([
		env.DB.prepare('SELECT usd FROM user_spend WHERE user = ? AND day = ?').bind(user, day).first<{ usd: number }>(),
		env.DB.prepare('SELECT SUM(usd) AS usd FROM user_spend WHERE user = ? AND day >= ?').bind(user, `${day.slice(0, 8)}01`).first<{ usd: number | null }>(),
		env.DB.prepare('SELECT cap_usd FROM user_keys WHERE user = ?').bind(user).first<{ cap_usd: number | null }>(),
	]);
	const c = key?.cap_usd ?? 0;
	return { day, spent: spent?.usd ?? 0, month: month?.usd ?? 0, cap: c > 0 ? c : 0 };
}

/** Throws BudgetError when the cap that applies (the user's own on their key, or the platform's)
 * is set and today's spend has reached it. */
export async function checkBudget(env: KeyedEnv): Promise<void> {
	if (env.keyOwner) {
		const b = await userBudget(env, env.keyOwner);
		if (b.cap && b.spent >= b.cap) {
			throw new BudgetError(
				`Today's spend on your key has reached your daily cap of $${b.cap.toFixed(2)}. Stored histories are still shown; raise or remove the cap in Settings, or new ones resume tomorrow (UTC).`,
			);
		}
		return;
	}
	if (!cap(env)) return;
	const b = await budget(env);
	if (b.spent >= b.cap) throw new BudgetError();
}

/** Adds what a call or run cost to today's spend: the user's, when their own key paid for it. */
export async function addSpend(env: KeyedEnv, usage: Usage, model: string): Promise<void> {
	const usd = costOf(usage, model);
	if (!usd) return;
	if (env.keyOwner) {
		await env.DB.prepare('INSERT INTO user_spend (user, day, usd) VALUES (?, ?, ?) ON CONFLICT (user, day) DO UPDATE SET usd = usd + excluded.usd')
			.bind(env.keyOwner, today(), usd)
			.run();
		return;
	}
	await env.DB.prepare('INSERT INTO spend (day, usd) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET usd = usd + excluded.usd').bind(today(), usd).run();
}
