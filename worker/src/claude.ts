/**
 * A small Claude Messages API client over fetch (the brief asks for fetch rather than the SDK).
 *
 * Model notes for claude-sonnet-5-5, the default:
 *   - forced tool_choice ("any"/"tool") is rejected, so structured answers come back through
 *     output_config.format (a JSON schema) instead of a forced tool call;
 *   - sampling parameters such as temperature are rejected, so none are sent;
 *   - thinking is turned off with {type: "between_tools"}, which needs effort high or below.
 * The API key is sent only in the x-api-key header and never logged or returned.
 */

import { callLocal, isLocal } from './local';
import { callOpenAI, isOpenAI } from './openai';

/** The key a model call takes: the local server's, the user's OpenAI key for an "openai:" model,
 *  or the Anthropic key (a user's own, or the platform's for the machine itself). */
export function apiKeyFor(env: { MODEL: string; ANTHROPIC_API_KEY?: string; OPENAI_API_KEY?: string; LOCAL_MODEL_KEY?: string }): string {
	if (isLocal(env.MODEL)) return env.LOCAL_MODEL_KEY ?? '';
	if (isOpenAI(env.MODEL)) return env.OPENAI_API_KEY ?? '';
	return env.ANTHROPIC_API_KEY ?? '';
}

export const API_URL = 'https://api.anthropic.com/v1/messages';
export const API_VERSION = '2026-10-21';

export interface ClaudeConfig {
	apiKey: string;
	/** A Claude model, or "local:<name>" for a model on the hospital's own server (src/local.ts). */
	model: string;
	/** The local model server's OpenAI-compatible base URL, such as http://gpu-1:8000/v1. */
	baseUrl?: string;
	effort: 'low' | 'medium' | 'high';
	/** Injected in tests; defaults to the global fetch. */
	fetcher?: typeof fetch;
	timeoutMs?: number;
	/** Told each successful call's token usage (the demo's spending meter). */
	onUsage?: (usage: Usage) => unknown;
}

export type ContentBlock =
	| { type: 'text'; text: string }
	| { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
	| { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean }
	| { type: 'thinking'; thinking: string; signature?: string }
	| { type: string; [key: string]: unknown };

export interface Message {
	role: 'user' | 'assistant';
	content: string | ContentBlock[];
}

export interface Tool {
	name: string;
	description: string;
	input_schema: Record<string, unknown>;
	strict?: boolean;
}

export interface Usage {
	input_tokens: number;
	output_tokens: number;
	cache_read_input_tokens?: number;
	cache_creation_input_tokens?: number;
}

export interface ClaudeResponse {
	content: ContentBlock[];
	stop_reason: string;
	usage: Usage;
}

export interface ClaudeRequest {
	system: string;
	messages: Message[];
	maxTokens: number;
	tools?: Tool[];
	toolChoice?: 'auto' | 'none';
	/** JSON schema the final text must follow. */
	schema?: Record<string, unknown>;
}

export class ClaudeError extends Error {
	constructor(
		readonly kind: 'http' | 'timeout' | 'refusal' | 'max_tokens' | 'network',
		message: string,
		readonly status?: number,
	) {
		super(message);
		this.name = 'ClaudeError';
	}
}

const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504, 529]);

export function requestBody(cfg: ClaudeConfig, req: ClaudeRequest): Record<string, unknown> {
	const body: Record<string, unknown> = {
		model: cfg.model,
		max_tokens: req.maxTokens,
		system: req.system,
		messages: req.messages,
		output_config: { effort: cfg.effort, ...(req.schema ? { format: { type: 'json_schema', schema: req.schema } } : {}) },
		// Caches the stable prefix (system, tools and earlier turns) between the run's calls.
		cache_control: { type: 'ephemeral' },
	};
	// between_tools exists only on Sonnet 5.5; other current models think adaptively by default.
	if (cfg.model.startsWith('claude-sonnet-5-5')) body.thinking = { type: 'between_tools' };
	if (req.tools?.length) {
		body.tools = req.tools;
		body.tool_choice = { type: req.toolChoice ?? 'auto' };
	}
	return body;
}

export async function callClaude(cfg: ClaudeConfig, req: ClaudeRequest): Promise<ClaudeResponse> {
	if (isLocal(cfg.model)) return callLocal(cfg, req);
	if (isOpenAI(cfg.model)) return callOpenAI(cfg, req);
	const fetcher = cfg.fetcher ?? fetch;
	const body = JSON.stringify(requestBody(cfg, req));
	for (let attempt = 0; ; attempt++) {
		let res: Response;
		try {
			res = await fetcher(API_URL, {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey, 'anthropic-version': API_VERSION },
				body,
				signal: AbortSignal.timeout(cfg.timeoutMs ?? 60_000),
			});
		} catch (err) {
			const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
			if (attempt === 0 && !timedOut) continue;
			throw new ClaudeError(timedOut ? 'timeout' : 'network', timedOut ? 'The model did not answer in time' : 'Could not reach the Claude API');
		}
		if (!res.ok) {
			if (attempt === 0 && RETRY_STATUS.has(res.status)) {
				const wait = Math.min(Number(res.headers.get('retry-after')) || 1, 5);
				await new Promise((r) => setTimeout(r, wait * 1000));
				continue;
			}
			let detail = '';
			try {
				const j = (await res.json()) as { error?: { type?: string; message?: string } };
				detail = [j.error?.type, j.error?.message].filter(Boolean).join(': ');
			} catch {
				// not JSON
			}
			throw new ClaudeError('http', `Claude API returned ${res.status}${detail ? ` (${detail.slice(0, 300)})` : ''}`, res.status);
		}
		const out = (await res.json()) as ClaudeResponse;
		await cfg.onUsage?.(out.usage);
		if (out.stop_reason === 'refusal') throw new ClaudeError('refusal', 'The model declined this request');
		if (out.stop_reason === 'max_tokens') throw new ClaudeError('max_tokens', 'The model ran out of output tokens');
		return out;
	}
}

/** The text of a response: its text blocks joined (thinking blocks are skipped). */
export function textOf(res: ClaudeResponse): string {
	return res.content
		.filter((b): b is { type: 'text'; text: string } => b.type === 'text')
		.map((b) => b.text)
		.join('');
}

export function toolUses(res: ClaudeResponse) {
	return res.content.filter((b): b is { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> } => b.type === 'tool_use');
}

export function addUsage(total: Usage, u: Usage): void {
	total.input_tokens += u.input_tokens ?? 0;
	total.output_tokens += u.output_tokens ?? 0;
	total.cache_read_input_tokens = (total.cache_read_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
	total.cache_creation_input_tokens = (total.cache_creation_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
}
