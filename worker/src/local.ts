/**
 * A locally hosted model, through the OpenAI-compatible chat API that vLLM, llama.cpp, Ollama
 * and LM Studio serve inside a hospital's network. The agent keeps speaking Claude's message
 * format; this file translates a request to /chat/completions and the answer back, so tools,
 * tool results and JSON-schema answers work the same way. Nothing leaves the network.
 *
 * Everything a local model writes is checked by the same code as Claude's: provenance, quotes and
 * the review pass. A weaker model leaves more out or gets a history blocked; it cannot add an
 * uncited fact.
 */
import { type ClaudeConfig, ClaudeError, type ClaudeRequest, type ClaudeResponse, type ContentBlock, type Message } from './claude';

export const LOCAL_PREFIX = 'local:';

export function isLocal(model: string): boolean {
	return model.startsWith(LOCAL_PREFIX);
}

interface ChatMessage {
	role: 'system' | 'user' | 'assistant' | 'tool';
	content: string | null;
	tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
	tool_call_id?: string;
}

/** Claude's messages as chat messages: tool uses become tool_calls, tool results "tool" messages. */
export function chatMessages(system: string, messages: Message[]): ChatMessage[] {
	const out: ChatMessage[] = [{ role: 'system', content: system }];
	for (const m of messages) {
		if (typeof m.content === 'string') {
			out.push({ role: m.role, content: m.content });
			continue;
		}
		const blocks = m.content as ContentBlock[];
		const text = blocks.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n');
		if (m.role === 'assistant') {
			const calls = blocks.filter((b) => b.type === 'tool_use') as { id: string; name: string; input: unknown }[];
			out.push({ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) } })) } : {}) });
		} else {
			for (const b of blocks.filter((x) => x.type === 'tool_result') as { tool_use_id: string; content: unknown; is_error?: boolean }[]) {
				const content = typeof b.content === 'string' ? b.content : JSON.stringify(b.content);
				out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: b.is_error ? `Error: ${content}` : content });
			}
			if (text) out.push({ role: 'user', content: text });
		}
	}
	return out;
}

export function chatBody(cfg: ClaudeConfig, req: ClaudeRequest): Record<string, unknown> {
	const body: Record<string, unknown> = {
		// "local:<name>" here, "openai:<name>" for OpenAI (src/openai.ts): the server takes the name.
		model: cfg.model.replace(/^(local|openai):/, ''),
		messages: chatMessages(req.system, req.messages),
		max_tokens: req.maxTokens,
	};
	if (req.tools?.length) {
		body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
		body.tool_choice = req.toolChoice ?? 'auto';
	}
	if (req.schema) body.response_format = { type: 'json_schema', json_schema: { name: 'answer', schema: req.schema, strict: true } };
	return body;
}

/** The chat answer as Claude's: text and tool_use blocks, stop reason and usage. Reasoning models' <think> text is dropped. */
export function fromChat(j: {
	choices?: { message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string }[];
	usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
}): ClaudeResponse {
	const choice = j.choices?.[0];
	if (!choice?.message) throw new ClaudeError('http', 'The model returned no answer');
	const content: ContentBlock[] = [];
	const text = (choice.message.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
	if (text) content.push({ type: 'text', text });
	for (const [i, c] of (choice.message.tool_calls ?? []).entries()) {
		let input: Record<string, unknown> = {};
		try {
			input = JSON.parse(c.function?.arguments || '{}');
		} catch {
			input = { _unparsed: c.function?.arguments ?? '' }; // rejected by the tool's argument check, which tells the model
		}
		content.push({ type: 'tool_use', id: c.id || `call_${i}`, name: c.function?.name ?? '', input });
	}
	const finish = choice.finish_reason;
	return {
		content,
		stop_reason: finish === 'length' ? 'max_tokens' : content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn',
		// Input read from the provider's prompt cache (OpenAI reports it) is priced as a cache read.
		usage: {
			input_tokens: (j.usage?.prompt_tokens ?? 0) - (j.usage?.prompt_tokens_details?.cached_tokens ?? 0),
			output_tokens: j.usage?.completion_tokens ?? 0,
			...(j.usage?.prompt_tokens_details?.cached_tokens ? { cache_read_input_tokens: j.usage.prompt_tokens_details.cached_tokens } : {}),
		},
	};
}

export async function callLocal(cfg: ClaudeConfig, req: ClaudeRequest): Promise<ClaudeResponse> {
	if (!cfg.baseUrl) throw new ClaudeError('http', 'No local model server is set (Settings)');
	const fetcher = cfg.fetcher ?? fetch;
	let res: Response;
	try {
		res = await fetcher(`${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
			body: JSON.stringify(chatBody(cfg, req)),
			signal: AbortSignal.timeout(cfg.timeoutMs ?? 300_000),
		});
	} catch (err) {
		const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
		throw new ClaudeError(timedOut ? 'timeout' : 'network', timedOut ? 'The local model did not answer in time' : 'Could not reach the local model server');
	}
	if (!res.ok) {
		const detail = (await res.text().catch(() => '')).slice(0, 300);
		throw new ClaudeError('http', `The local model server returned ${res.status}${detail ? ` (${detail})` : ''}`, res.status);
	}
	const out = fromChat(await res.json());
	await cfg.onUsage?.(out.usage);
	if (out.stop_reason === 'max_tokens') throw new ClaudeError('max_tokens', 'The local model ran out of output tokens');
	return out;
}

/** One short generation, timed: the server's models and this model's speed on this hardware. */
export async function testLocal(baseUrl: string, model: string, apiKey = '', fetcher: typeof fetch = fetch): Promise<{ models: string[]; tokensPerSec: number | null; outputTokens: number; seconds: number; sample: string }> {
	const base = baseUrl.replace(/\/$/, '');
	const auth: Record<string, string> = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
	const list = await fetcher(`${base}/models`, { headers: auth, signal: AbortSignal.timeout(10_000) });
	if (!list.ok) throw new ClaudeError('http', `The server's model list returned ${list.status}`, list.status);
	const models = (((await list.json()) as { data?: { id: string }[] }).data ?? []).map((m) => m.id);
	if (!model) return { models, tokensPerSec: null, outputTokens: 0, seconds: 0, sample: '' };
	const t0 = Date.now();
	const res = await fetcher(`${base}/chat/completions`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...auth },
		body: JSON.stringify({
			model,
			max_tokens: 200,
			messages: [{ role: 'user', content: 'Write a three-sentence clinical history for a CT chest: 64-year-old man, 40 pack-year smoker, 2.1 cm right upper lobe nodule. Use standard abbreviations.' }],
		}),
		signal: AbortSignal.timeout(300_000),
	});
	if (!res.ok) throw new ClaudeError('http', `The model returned ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`, res.status);
	const out = fromChat(await res.json());
	const seconds = (Date.now() - t0) / 1000;
	const sample = out.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join(' ');
	return { models, tokensPerSec: out.usage.output_tokens && seconds ? Math.round((out.usage.output_tokens / seconds) * 10) / 10 : null, outputTokens: out.usage.output_tokens, seconds: Math.round(seconds * 10) / 10, sample: sample.slice(0, 400) };
}
