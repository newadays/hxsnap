/**
 * OpenAI's Chat Completions API, for a user who connects an OpenAI key (src/keys.ts). The agent
 * keeps speaking Claude's message format; the translation is the one local models use
 * (src/local.ts: tools, tool results and JSON-schema answers), with OpenAI's own rules:
 * max_completion_tokens, strict structured outputs where a schema allows them, cached input
 * counted as such, and a refusal reported as one. Everything the model writes is checked by the
 * same code as Claude's: provenance, quotes and the review pass.
 *
 * The key is sent only in the Authorization header and never logged or returned.
 */
import { type ClaudeConfig, ClaudeError, type ClaudeRequest, type ClaudeResponse } from './claude';
import { chatBody, fromChat } from './local';

declare global {
	interface Env {
		/** A signed-in user's own OpenAI key, set per request from their connection (keys.ts). Never a Worker secret. */
		OPENAI_API_KEY?: string;
	}
}

export const OPENAI_PREFIX = 'openai:';
export const OPENAI_BASE = 'https://api.openai.com/v1';
const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

export function isOpenAI(model: string): boolean {
	return model.startsWith(OPENAI_PREFIX);
}

const STRICT_KEYWORDS = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'description', 'anyOf', 'const', 'title']);

/** Whether OpenAI's strict structured outputs take this schema: every object closed, every property
 *  required, and only the plainest keywords. Otherwise the schema still guides the answer, which
 *  the agent checks as it checks any model's. */
export function strictOk(schema: unknown): boolean {
	if (Array.isArray(schema)) return schema.every(strictOk);
	if (!schema || typeof schema !== 'object') return true;
	const s = schema as Record<string, unknown>;
	if (Object.keys(s).some((k) => !STRICT_KEYWORDS.has(k))) return false;
	const types = Array.isArray(s.type) ? s.type : [s.type];
	if (types.includes('object')) {
		const props = (s.properties ?? {}) as Record<string, unknown>;
		const required = Array.isArray(s.required) ? s.required : [];
		if (s.additionalProperties !== false) return false;
		if (Object.keys(props).some((k) => !required.includes(k))) return false;
		if (!Object.values(props).every(strictOk)) return false;
	}
	if (s.items !== undefined && !strictOk(s.items)) return false;
	if (s.anyOf !== undefined && !strictOk(s.anyOf)) return false;
	return true;
}

export function openAIBody(cfg: ClaudeConfig, req: ClaudeRequest, strict: boolean): Record<string, unknown> {
	const body = chatBody(cfg, req);
	// OpenAI counts the reply's tokens (reasoning included) with max_completion_tokens.
	delete body.max_tokens;
	body.max_completion_tokens = req.maxTokens;
	if (req.schema) body.response_format = { type: 'json_schema', json_schema: { name: 'answer', schema: req.schema, strict } };
	return body;
}

export async function callOpenAI(cfg: ClaudeConfig, req: ClaudeRequest): Promise<ClaudeResponse> {
	const fetcher = cfg.fetcher ?? fetch;
	let strict = !!req.schema && strictOk(req.schema);
	for (let attempt = 0; ; attempt++) {
		let res: Response;
		try {
			res = await fetcher(`${OPENAI_BASE}/chat/completions`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
				body: JSON.stringify(openAIBody(cfg, req, strict)),
				signal: AbortSignal.timeout(cfg.timeoutMs ?? 60_000),
			});
		} catch (err) {
			const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
			if (attempt === 0 && !timedOut) continue;
			throw new ClaudeError(timedOut ? 'timeout' : 'network', timedOut ? 'The model did not answer in time' : 'Could not reach the OpenAI API');
		}
		if (!res.ok) {
			let detail = '';
			try {
				const j = (await res.json()) as { error?: { type?: string; code?: string; message?: string } };
				detail = [j.error?.code ?? j.error?.type, j.error?.message].filter(Boolean).join(': ');
			} catch {
				// not JSON
			}
			// A schema strict mode refuses: ask again with the schema as guidance only.
			if (res.status === 400 && strict && /schema|strict|response_format/i.test(detail)) {
				strict = false;
				continue;
			}
			if (attempt === 0 && RETRY_STATUS.has(res.status)) {
				const wait = Math.min(Number(res.headers.get('retry-after')) || 1, 5);
				await new Promise((r) => setTimeout(r, wait * 1000));
				continue;
			}
			if (res.status === 401) throw new ClaudeError('http', 'OpenAI did not accept your API key: check it in Settings, Model connections', 401);
			throw new ClaudeError('http', `OpenAI API returned ${res.status}${detail ? ` (${detail.slice(0, 300)})` : ''}`, res.status);
		}
		const j = (await res.json()) as Parameters<typeof fromChat>[0] & { choices?: { message?: { refusal?: string | null } }[] };
		const out = fromChat(j);
		await cfg.onUsage?.(out.usage);
		if (j.choices?.[0]?.message?.refusal) throw new ClaudeError('refusal', 'The model declined this request');
		if (out.stop_reason === 'max_tokens') throw new ClaudeError('max_tokens', 'The model ran out of output tokens');
		return out;
	}
}
