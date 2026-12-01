/**
 * The demo's daily model spending cap.
 *
 * Runs, rewrites and questions spend the Claude API key. With DAILY_BUDGET_USD set (the
 * simulated EHR sets it from HXSNAP_DAILY_BUDGET, default 10), each day's spend is metered from
 * the token usage the API reports, and once it reaches the cap nothing new calls the model until
 * the next day (UTC): stored and cached histories are still shown. Unset or 0: no cap.
 */
import type { Usage } from './claude';

declare global {
	interface Env {
		/** Dollars of model use allowed per UTC day; unset or 0 means no cap. */
		DAILY_BUDGET_USD?: string;
	}
}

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
	constructor() {
		super("The demo's model budget for today is used up: stored histories are still shown, and new ones resume tomorrow (UTC).");
		this.name = 'BudgetError';
	}
}

const today = () => new Date().toISOString().slice(0, 10);

function cap(env: Env): number {
	const n = Number(env.DAILY_BUDGET_USD ?? 0);
	return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Today's spend and the cap (0: no cap). */
export async function budget(env: Env): Promise<{ day: string; spent: number; cap: number }> {
	const day = today();
	const row = await env.DB.prepare('SELECT usd FROM spend WHERE day = ?').bind(day).first<{ usd: number }>();
	return { day, spent: row?.usd ?? 0, cap: cap(env) };
}

/** Throws BudgetError when a cap is set and today's spend has reached it. */
export async function checkBudget(env: Env): Promise<void> {
	if (!cap(env)) return;
	const b = await budget(env);
	if (b.spent >= b.cap) throw new BudgetError();
}

/** Adds what a call or run cost to today's spend. */
export async function addSpend(env: Env, usage: Usage, model: string): Promise<void> {
	const usd = costOf(usage, model);
	if (!usd) return;
	await env.DB.prepare('INSERT INTO spend (day, usd) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET usd = usd + excluded.usd').bind(today(), usd).run();
}
