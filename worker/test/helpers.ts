/** Shared test helpers: the R2 fixture, the replay, a scripted Claude API and an SSE reader. */
import { env } from 'cloudflare:workers';
import replayJs from '../../public/data.js?raw';
import type { AgentEvent } from '../src/agent';
import type { ContentBlock } from '../src/claude';
import { SOCIAL } from '../src/config';
import { MINOR_CONDITION } from '../src/ehr';
import { sealKey } from '../src/keys';

const fixtures = import.meta.glob('./fixtures/fhir/*/*', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

/** Put test/fixtures/fhir into the test bucket under the real keys (fhir/<pid>/<file>). */
export async function seedFhir(): Promise<void> {
	for (const [path, body] of Object.entries(fixtures)) await env.FHIR.put(path.replace('./fixtures/', ''), body);
}

export const replay = JSON.parse(replayJs.slice(replayJs.indexOf('{'), replayJs.lastIndexOf('}') + 1));
export const replayExam = (acc: string) => replay.exams.find((e: { acc: string }) => e.acc === acc);

/** Connect a model for a signed-in test user, as PUT /api/me/connections/:provider would (without
 * asking the provider), and make it the one their runs use: a signed-in user's model calls are
 * paid with their own key. Returns the key. */
export async function giveKey(
	user: string,
	key = `sk-ant-test-${user}-0000000000000000000000`,
	provider: 'anthropic' | 'openai' = 'anthropic',
	model = provider === 'openai' ? 'gpt-6.2-sol' : 'claude-sonnet-5-5',
): Promise<string> {
	const { cipher, iv } = await sealKey(env, user, key, provider);
	await env.DB.batch([
		env.DB.prepare(
			'INSERT INTO user_keys (user, provider, cipher, iv, hint, model, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user, provider) DO UPDATE SET cipher = excluded.cipher, iv = excluded.iv, hint = excluded.hint, model = excluded.model',
		).bind(user, provider, cipher, iv, key.slice(-4), model, Date.now()),
		env.DB.prepare('INSERT INTO user_model (user, provider) VALUES (?, ?) ON CONFLICT (user) DO UPDATE SET provider = excluded.provider').bind(user, provider),
	]);
	return key;
}

export type Kind = 'retrieve' | 'facts' | 'history' | 'ask' | 'review';
export type Reply = { content: ContentBlock[]; stop_reason?: string } | Response | Promise<Response>;

/** A fetch that answers Claude API calls from a script, by kind of request. The review pass
 * finds no problems unless the script says otherwise. */
export function fakeClaude(script: Partial<Record<Kind, (call: number, init: RequestInit) => Reply>>) {
	const calls: Kind[] = [];
	const fetcher = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		const body = JSON.parse(String(init!.body));
		const format = body.output_config?.format;
		const props = format?.schema.properties ?? {};
		const kind: Kind = !format ? 'retrieve' : 'found' in props ? 'ask' : 'fact_refs' in props ? 'history' : 'problems' in props ? 'review' : 'facts';
		calls.push(kind);
		const handler = script[kind] ?? (kind === 'review' ? () => text({ problems: [] }) : undefined);
		if (!handler) throw new Error(`no scripted reply for ${kind}`);
		const reply = await handler(calls.filter((c) => c === kind).length, init!);
		if (reply instanceof Response) return reply;
		return Response.json({ stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 20 }, ...reply });
	}) as typeof fetch;
	return { fetcher, calls };
}

export const toolUse = (id: string, name: string, input: Record<string, unknown>): ContentBlock => ({ type: 'tool_use', id, name, input });
export const text = (t: unknown): Reply => ({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t) }] });

/** A reply that never comes, until the request is aborted (by its timeout). */
export const hang = (_n: number, init: RequestInit): Promise<Response> =>
	new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)));

/** Read a whole server-sent events response. */
export async function readSse(res: Response): Promise<AgentEvent[]> {
	const out: AgentEvent[] = [];
	for (const block of (await res.text()).split('\n\n')) {
		const event = /^event: (.*)$/m.exec(block)?.[1];
		const data = /^data: (.*)$/m.exec(block)?.[1];
		if (event) out.push({ event, data: data ? JSON.parse(data) : null } as AgentEvent);
	}
	return out;
}

/**
 * Whether build.py would have listed a condition: it dropped findings (except prediabetes and
 * "history of"), minor conditions (the chart view kept these, labelled; pass minor) and social
 * history. The live tools list all of them now, so comparisons with the replay leave them out.
 */
export function replayListed(display: string, { minor = false } = {}): boolean {
	const finding = /\((finding|situation)\)$/i.test(display) || /^(Stress|Full-time employment|Part-time employment|Social isolation|Limited social contact|Received higher education|Not in labor force|Has a criminal record|Victim of intimate partner abuse|Body mass index|Chronic pain|Leaking dental filling|Medication review due)/i.test(display);
	return !(finding && !/prediabetes|history of/i.test(display)) && (minor || !MINOR_CONDITION.test(display)) && !SOCIAL.test(display);
}

/** build.py's procedure filter, which also dropped dental operations and extractions. */
export const REPLAY_ADMIN_PROCEDURE =
	/dental|gingiv|teeth|tooth|plaque|fluoride|oral health|screening for|assessment|depression|anxiety|certification|notifications|reconciliation|care needs|individualized plan|initial patient|fall scale|impression|denture|restoration/i;
