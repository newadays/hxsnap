/**
 * Which model runs: Claude through Anthropic's API (the default), or a model on the hospital's
 * own server (src/local.ts). Chosen in the page's Settings drawer and kept in D1, so every run,
 * steer and question uses it. A local model costs nothing on the daily budget.
 */
import { HttpError, readJson } from './api';
import { json } from './http';
import { isLocal, LOCAL_PREFIX, testLocal } from './local';

declare global {
	interface Env {
		/** Bearer token for a local model server that needs one (worker/.dev.vars); most do not. */
		LOCAL_MODEL_KEY?: string;
	}
}

export interface ModelSettings {
	provider: 'anthropic' | 'local';
	local: { baseUrl: string; model: string };
}

const DEFAULT: ModelSettings = { provider: 'anthropic', local: { baseUrl: '', model: '' } };

export async function getModelSettings(env: Env): Promise<ModelSettings> {
	const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'model'").first<{ value: string }>().catch(() => null);
	if (!row) return DEFAULT;
	try {
		const v = JSON.parse(row.value) as ModelSettings;
		return { provider: v.provider === 'local' ? 'local' : 'anthropic', local: { baseUrl: v.local?.baseUrl ?? '', model: v.local?.model ?? '' } };
	} catch {
		return DEFAULT;
	}
}

/** The environment a run uses: MODEL is "local:<name>" and LOCAL_BASE_URL is set when a local model is chosen. */
export async function withModel<E extends Env>(env: E): Promise<E & { LOCAL_BASE_URL?: string }> {
	const s = await getModelSettings(env);
	if (s.provider !== 'local' || !s.local.baseUrl || !s.local.model) return env;
	return { ...env, MODEL: `${LOCAL_PREFIX}${s.local.model}`, LOCAL_BASE_URL: s.local.baseUrl };
}

export function usesLocal(env: { MODEL: string }): boolean {
	return isLocal(env.MODEL);
}

/**
 * Suggested models for a local deployment. Speeds are rough single-request estimates, at 4-bit
 * (or the model's native) quantization and a short context; the Settings drawer's Test button
 * measures the real one. Suggestions as of 2026: check for newer releases.
 */
export const SUGGESTED_MODELS = [
	{ name: 'gpt-oss-120b', maker: 'OpenAI (open weights)', params: '117B total, 5.1B active (MoE)', memory: '~65 GB (native MXFP4)', hardware: 'One 80 GB GPU (H100, A100)', speed: '~100–200 tok/s', note: 'Strong reasoning and tool use; the best fit for the agent among these.' },
	{ name: 'Qwen3-235B-A22B', maker: 'Alibaba Qwen', params: '235B total, 22B active (MoE)', memory: '~130 GB (4-bit)', hardware: '2× 80 GB GPUs, or a 192 GB+ Apple Silicon Mac', speed: '~20–40 tok/s', note: 'Largest here; near frontier quality on long charts.' },
	{ name: 'Llama 3.3 70B Instruct', maker: 'Meta', params: '70B dense', memory: '~40 GB (4-bit)', hardware: 'One 48 GB GPU, or 2× 24 GB', speed: '~15–25 tok/s (H100 FP8: ~30–40)', note: 'Widely deployed; reliable tool calling.' },
	{ name: 'Qwen3-32B', maker: 'Alibaba Qwen', params: '32.8B dense', memory: '~20 GB (4-bit)', hardware: 'One 24 GB GPU (RTX 4090, L4 ×2, A10)', speed: '~30–40 tok/s', note: 'Good balance of quality and cost.' },
	{ name: 'MedGemma 27B', maker: 'Google (Health AI Developer Foundations)', params: '27B dense', memory: '~17 GB (4-bit)', hardware: 'One 24 GB GPU', speed: '~30–45 tok/s', note: 'Trained for medical text; check its terms and that your server supports its tool calling.' },
	{ name: 'Qwen3-30B-A3B', maker: 'Alibaba Qwen', params: '30.5B total, 3.3B active (MoE)', memory: '~18 GB (4-bit)', hardware: 'One 24 GB GPU, or a 32 GB Apple Silicon Mac', speed: '~80–150 tok/s', note: 'Fast for its size; a good pilot model.' },
	{ name: 'gpt-oss-20b', maker: 'OpenAI (open weights)', params: '21B total, 3.6B active (MoE)', memory: '~14 GB (native MXFP4)', hardware: 'One 16 GB GPU, or a 16 GB+ Apple Silicon Mac', speed: '~80–200 tok/s (Mac: ~40–70)', note: 'Runs on a workstation; expect more omissions on long charts.' },
	{ name: 'Qwen2.5-1.5B Instruct', maker: 'Alibaba Qwen', params: '1.5B dense', memory: '~1 GB', hardware: 'CPU only', speed: 'Under 1 to ~15 tok/s on CPU (0.2 measured on the demo machine, shared with the EHR)', note: 'For testing the connection only: far too small for clinical use.' },
];

/** GET /api/settings: the chosen model, the deployment's Claude model, and suggestions. */
export async function settingsRoute(env: Env): Promise<Response> {
	return json({ model: await getModelSettings(env), claudeModel: env.MODEL, suggested: SUGGESTED_MODELS });
}

function checkUrl(u: unknown): string {
	if (typeof u !== 'string' || u.length > 300) throw new HttpError(400, 'invalid_argument', 'baseUrl must be a URL');
	let url: URL;
	try {
		url = new URL(u);
	} catch {
		throw new HttpError(400, 'invalid_argument', 'baseUrl must be a URL such as http://127.0.0.1:11434/v1');
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new HttpError(400, 'invalid_argument', 'baseUrl must be http or https');
	return u.replace(/\/$/, '');
}

/** PUT /api/settings {provider, local: {baseUrl, model}, by?}: choose the model every run uses. */
export async function saveSettingsRoute(env: Env, request: Request): Promise<Response> {
	const body = (await readJson(request)) as { provider?: unknown; local?: { baseUrl?: unknown; model?: unknown }; by?: unknown };
	if (body.provider !== 'anthropic' && body.provider !== 'local') throw new HttpError(400, 'invalid_argument', 'provider must be anthropic or local');
	const local = { baseUrl: '', model: '' };
	if (body.provider === 'local') {
		local.baseUrl = checkUrl(body.local?.baseUrl);
		if (typeof body.local?.model !== 'string' || !body.local.model.trim() || body.local.model.length > 200) throw new HttpError(400, 'invalid_argument', 'Choose a model');
		local.model = body.local.model.trim();
	}
	const value: ModelSettings = { provider: body.provider, local };
	const by = typeof body.by === 'string' ? body.by.slice(0, 100) : null;
	await env.DB.prepare("INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('model', ?1, ?2, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = ?1, updated_by = ?2, updated_at = datetime('now')")
		.bind(JSON.stringify(value), by)
		.run();
	return json({ model: value });
}

/** POST /api/settings/test {baseUrl, model?}: the server's models, and this model's measured speed. */
export async function testSettingsRoute(env: Env, request: Request, fetcher?: typeof fetch): Promise<Response> {
	const body = (await readJson(request)) as { baseUrl?: unknown; model?: unknown };
	const baseUrl = checkUrl(body.baseUrl);
	const model = typeof body.model === 'string' ? body.model.trim().slice(0, 200) : '';
	try {
		return json(await testLocal(baseUrl, model, env.LOCAL_MODEL_KEY ?? '', fetcher));
	} catch (err) {
		throw new HttpError(502, 'local_model', err instanceof Error ? err.message : 'The local model server did not answer');
	}
}
