/**
 * A locally hosted model: Claude's message format translated to the OpenAI-compatible chat API
 * that vLLM, llama.cpp and Ollama serve, and back; and the Settings routes that choose it.
 */
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { Message } from '../src/claude';
import { callClaude } from '../src/claude';
import { chatBody, chatMessages, fromChat } from '../src/local';
import { withModel } from '../src/settings';
import { costOf } from '../src/spend';

const cfg = { apiKey: '', model: 'local:qwen3-32b', baseUrl: 'http://gpu.test/v1', effort: 'medium' as const };

describe('the local model translation', () => {
	const messages: Message[] = [
		{ role: 'user', content: 'Read the chart.' },
		{ role: 'assistant', content: [{ type: 'text', text: 'Searching.' }, { type: 'tool_use', id: 't1', name: 'read_notes', input: { match: 'ectomy' } }] },
		{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{"notes":[]}' }, { type: 'text', text: 'Now extract.' }] },
	];

	it('sends tool uses as tool_calls and tool results as tool messages', () => {
		expect(chatMessages('SYSTEM', messages)).toEqual([
			{ role: 'system', content: 'SYSTEM' },
			{ role: 'user', content: 'Read the chart.' },
			{ role: 'assistant', content: 'Searching.', tool_calls: [{ id: 't1', type: 'function', function: { name: 'read_notes', arguments: '{"match":"ectomy"}' } }] },
			{ role: 'tool', tool_call_id: 't1', content: '{"notes":[]}' },
			{ role: 'user', content: 'Now extract.' },
		]);
	});

	it('sends tools as functions and a schema as a JSON-schema response format, with the bare model name', () => {
		const body = chatBody(cfg, { system: 'S', messages, maxTokens: 900, tools: [{ name: 'read_notes', description: 'd', input_schema: { type: 'object' } }], schema: { type: 'object' } });
		expect(body).toMatchObject({
			model: 'qwen3-32b',
			max_tokens: 900,
			tools: [{ type: 'function', function: { name: 'read_notes', description: 'd', parameters: { type: 'object' } } }],
			tool_choice: 'auto',
			response_format: { type: 'json_schema', json_schema: { name: 'answer', schema: { type: 'object' }, strict: true } },
		});
	});

	it("reads the answer back as Claude's: text without <think>, tool uses, stop reason and usage", () => {
		const out = fromChat({
			choices: [{ message: { content: '<think>hmm</think>Done.', tool_calls: [{ id: 'c1', function: { name: 'read_notes', arguments: '{"about":"surgery"}' } }] }, finish_reason: 'tool_calls' }],
			usage: { prompt_tokens: 1200, completion_tokens: 80 },
		});
		expect(out).toEqual({
			content: [{ type: 'text', text: 'Done.' }, { type: 'tool_use', id: 'c1', name: 'read_notes', input: { about: 'surgery' } }],
			stop_reason: 'tool_use',
			usage: { input_tokens: 1200, output_tokens: 80 },
		});
		expect(fromChat({ choices: [{ message: { content: 'x' }, finish_reason: 'length' }] }).stop_reason).toBe('max_tokens');
	});

	it('callClaude goes to the local server for a "local:" model, and a local model costs nothing', async () => {
		const seen: string[] = [];
		const fetcher = (async (url: string) => {
			seen.push(String(url));
			return Response.json({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
		}) as typeof fetch;
		const res = await callClaude({ ...cfg, fetcher }, { system: 'S', messages: [{ role: 'user', content: 'hi' }], maxTokens: 50 });
		expect(seen).toEqual(['http://gpu.test/v1/chat/completions']);
		expect(res.content).toEqual([{ type: 'text', text: '{"ok":true}' }]);
		expect(costOf(res.usage, cfg.model)).toBe(0);
	});
});

describe('the Settings routes', () => {
	const call = (path: string, method = 'GET', body?: unknown) =>
		exports.default.fetch(`http://localhost:8787${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

	it('default to Claude, list suggested local models, and switch every run to a local model', async () => {
		const first = (await (await call('/api/settings')).json()) as { model: { provider: string }; suggested: { name: string; speed: string }[] };
		expect(first.model.provider).toBe('anthropic');
		expect(first.suggested.length).toBeGreaterThan(4);
		for (const m of first.suggested) expect(m.speed).toMatch(/tok\/s/);

		expect((await call('/api/settings', 'PUT', { provider: 'local', local: { baseUrl: 'ftp://x', model: 'm' } })).status).toBe(400);
		expect((await call('/api/settings', 'PUT', { provider: 'local', local: { baseUrl: 'http://127.0.0.1:11434/v1/', model: 'qwen3:32b' } })).status).toBe(200);
		const run = await withModel(env);
		expect(run.MODEL).toBe('local:qwen3:32b');
		expect(run.LOCAL_BASE_URL).toBe('http://127.0.0.1:11434/v1');

		expect((await call('/api/settings', 'PUT', { provider: 'anthropic' })).status).toBe(200);
		expect((await withModel(env)).MODEL).toBe(env.MODEL);
	});
});
