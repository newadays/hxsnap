/**
 * The system prompts as an administrator edits them: each rule a card that can be switched off,
 * reworded, moved or added, and every save a version that can be reverted.
 *
 * A prompt in prompts/index.ts is lines of text and "- " rules. parse() splits it into segments
 * (a run of text lines, or one rule) and compose() joins them back exactly. The built-in prompt
 * is used until an administrator saves a version; a reset saves "built-in" again.
 *
 * Locked rules are the ones code also enforces (cite every fact, never calculate, nothing from
 * general knowledge, no speculation): an edit must keep them, word for word and switched on, so
 * the editor can show that guarantee instead of letting it be removed by accident. Code checks
 * every fact either way.
 *
 * An edited prompt changes the run's cache key (cacheKey's prompt tag), so cached runs are not
 * served after an edit, as PROMPT_VERSION does for edits in code.
 */
import { HttpError, readJson, str } from './api';
import type { User } from './auth';
import { json } from './http';
import { AGENT_SYSTEM, ASK_SYSTEM, HISTORY_SYSTEM, PROMPT_VERSION, REVIEW_SYSTEM } from './prompts';

export interface Segment {
	kind: 'text' | 'rule';
	text: string;
	on: boolean;
}
export interface SystemPrompts {
	agent: string;
	history: string;
	review: string;
	ask: string;
	/** '' for the built-in prompts; otherwise a short hash of the edited ones. */
	tag: string;
}
export type PromptKey = 'agent' | 'history' | 'review' | 'ask';

export const PROMPTS: { key: PromptKey; name: string; about: string; text: string }[] = [
	{ key: 'history', name: 'Clinical History', about: 'Writes the history line for the report from the verified facts. Most style changes belong here.', text: HISTORY_SYSTEM },
	{ key: 'agent', name: 'Chart reading', about: 'Reads the record and notes and picks the facts that matter for the exam, each cited.', text: AGENT_SYSTEM },
	{ key: 'review', name: 'Review pass', about: 'A second model checks what the history or an answer says against the facts.', text: REVIEW_SYSTEM },
	{ key: 'ask', name: 'Questions', about: 'Answers a radiologist’s question from the verified facts.', text: ASK_SYSTEM },
];
const KEYS = PROMPTS.map((p) => p.key);

export const BUILTIN: SystemPrompts = { agent: AGENT_SYSTEM, history: HISTORY_SYSTEM, review: REVIEW_SYSTEM, ask: ASK_SYSTEM, tag: '' };

/** Rules code also enforces: kept word for word in any edit. Matched over the prompt's own text. */
const LOCKED = [/Do not calculate/, /Cite every fact/, /Never add facts from general knowledge/, /No speculation or interpretation/, /Every number and every date you write must appear/];

export function parse(text: string): Segment[] {
	const out: Segment[] = [];
	for (const line of text.split('\n')) {
		if (line.startsWith('- ')) out.push({ kind: 'rule', text: line.slice(2), on: true });
		else {
			const last = out[out.length - 1];
			if (last?.kind === 'text') last.text += `\n${line}`;
			else out.push({ kind: 'text', text: line, on: true });
		}
	}
	return out;
}

export function compose(segments: Segment[]): string {
	return segments
		.filter((s) => s.on)
		.map((s) => (s.kind === 'rule' ? `- ${s.text}` : s.text))
		.join('\n');
}

export function lockedRules(key: PromptKey): string[] {
	const p = PROMPTS.find((x) => x.key === key)!;
	return parse(p.text)
		.filter((s) => s.kind === 'rule' && LOCKED.some((re) => re.test(s.text)))
		.map((s) => s.text);
}

/** FNV-1a, 32 bits, as hex: a cache-key part, not a security hash. */
function hash(s: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
	return (h >>> 0).toString(16).padStart(8, '0');
}

interface Saved {
	id: number;
	key: PromptKey;
	segments: { base: string; segments: Segment[] } | null;
	note: string | null;
	by: string | null;
	t: number;
}

async function current(env: Env): Promise<Partial<Record<PromptKey, Saved>>> {
	const { results } = await env.DB.prepare(
		'SELECT p.id, p.key, p.segments, p.note, p.by_name AS "by", p.t FROM prompt_versions p JOIN (SELECT key, MAX(id) AS id FROM prompt_versions GROUP BY key) m ON p.id = m.id',
	)
		.all<{ id: number; key: PromptKey; segments: string | null; note: string | null; by: string | null; t: number }>()
		.catch(() => ({ results: [] as never[] }));
	const out: Partial<Record<PromptKey, Saved>> = {};
	for (const r of results) out[r.key] = { ...r, segments: r.segments ? JSON.parse(r.segments) : null };
	return out;
}

/** The prompts every run, rewrite and question uses now. An edit saved against an earlier
 * PROMPT_VERSION is set aside (the settings page shows it as stale) until an administrator saves
 * it again, so a prompt fix made in code is never silently overridden by an old edit. */
export async function getPrompts(env: Env): Promise<SystemPrompts> {
	const saved = await current(env);
	const edited = KEYS.filter((k) => saved[k]?.segments && saved[k]!.segments!.base === PROMPT_VERSION);
	if (!edited.length) return BUILTIN;
	const p = { ...BUILTIN };
	for (const k of edited) p[k] = compose(saved[k]!.segments!.segments);
	p.tag = hash(edited.map((k) => `${k}:${p[k]}`).join('\n'));
	return p;
}

/** A prompt as built-in or with these segments, for "Try on a study". */
export function withDraft(base: SystemPrompts, key: PromptKey, segments: Segment[]): SystemPrompts {
	const p = { ...base, [key]: compose(segments) };
	p.tag = hash(`draft:${KEYS.map((k) => p[k]).join('\n')}`);
	return p;
}

/** Checks an edit: segments of the right shape, and every locked rule kept. */
export function checkSegments(key: PromptKey, v: unknown): Segment[] {
	if (!Array.isArray(v) || !v.length || v.length > 120) throw new HttpError(400, 'invalid_argument', 'segments must be a list of 1 to 120');
	const segs = v.map((s) => {
		const o = s as Record<string, unknown>;
		if ((o.kind !== 'text' && o.kind !== 'rule') || typeof o.text !== 'string' || o.text.length > 4000) throw new HttpError(400, 'invalid_argument', 'each segment needs kind (text or rule) and text');
		if (o.kind === 'rule' && (!o.text.trim() || o.text.includes('\n'))) throw new HttpError(400, 'invalid_argument', 'a rule is one non-empty line');
		return { kind: o.kind, text: o.kind === 'rule' ? o.text.trim() : o.text, on: o.on !== false } as Segment;
	});
	if (compose(segs).length > 40_000) throw new HttpError(400, 'invalid_argument', 'The prompt is too long');
	for (const l of lockedRules(key)) {
		if (!segs.some((s) => s.kind === 'rule' && s.on && s.text === l)) throw new HttpError(400, 'locked_rule', `This rule is locked and must stay as it is: “${l}”`);
	}
	return segs;
}

export const keyOf = (k: string): PromptKey => {
	if (!KEYS.includes(k as PromptKey)) throw new HttpError(404, 'not_found', 'Unknown prompt');
	return k as PromptKey;
};

/** GET /api/prompts: each prompt as segments, whether it is edited, and its locked rules. */
export async function promptsRoute(env: Env): Promise<Response> {
	const saved = await current(env);
	return json({
		promptVersion: PROMPT_VERSION,
		prompts: PROMPTS.map((p) => {
			const s = saved[p.key];
			const builtin = parse(p.text);
			return {
				key: p.key,
				name: p.name,
				about: p.about,
				edited: !!s?.segments,
				// An edit made on an older built-in prompt: the built-in has changed since.
				stale: !!s?.segments && s.segments.base !== PROMPT_VERSION,
				segments: s?.segments?.segments ?? builtin,
				builtin,
				locked: lockedRules(p.key),
				version: s ? { id: s.id, note: s.note, by: s.by, t: s.t } : null,
			};
		}),
	});
}

/** GET /api/prompts/:key/versions: newest first. */
export async function versionsRoute(env: Env, k: string): Promise<Response> {
	const key = keyOf(k);
	const { results } = await env.DB.prepare('SELECT id, segments, note, by_name AS "by", t FROM prompt_versions WHERE key = ? ORDER BY id DESC LIMIT 50')
		.bind(key)
		.all<{ id: number; segments: string | null; note: string | null; by: string | null; t: number }>();
	return json({
		versions: results.map((r) => {
			const segs = r.segments ? (JSON.parse(r.segments).segments as Segment[]) : null;
			return { id: r.id, note: r.note, by: r.by, t: r.t, builtin: !segs, rules: segs ? segs.filter((s) => s.kind === 'rule' && s.on).length : null };
		}),
	});
}

async function saveVersion(env: Env, key: PromptKey, segments: Segment[] | null, note: string, by: User): Promise<void> {
	await env.DB.prepare('INSERT INTO prompt_versions (key, segments, note, by_name, t) VALUES (?, ?, ?, ?, ?)')
		.bind(key, segments ? JSON.stringify({ base: PROMPT_VERSION, segments }) : null, note.slice(0, 200), by.name, Date.now())
		.run();
}

/** PUT /api/prompts/:key {segments, note}: save a new version. */
export async function savePromptRoute(env: Env, k: string, request: Request, by: User): Promise<Response> {
	const key = keyOf(k);
	const b = await readJson(request);
	const segs = checkSegments(key, b.segments);
	const note = str(b, 'note', { max: 200, allowEmpty: true }) ?? '';
	// Identical to the built-in prompt: saved as "built-in", so the cache key does not change.
	const same = compose(segs) === PROMPTS.find((p) => p.key === key)!.text;
	await saveVersion(env, key, same ? null : segs, note || (same ? 'Same as built-in' : ''), by);
	return promptsRoute(env);
}

/** POST /api/prompts/:key/reset: back to the built-in prompt. */
export async function resetPromptRoute(env: Env, k: string, by: User): Promise<Response> {
	await saveVersion(env, keyOf(k), null, 'Reset to built-in', by);
	return promptsRoute(env);
}

/** POST /api/prompts/:key/revert {id}: a new version with an earlier one's content. */
export async function revertPromptRoute(env: Env, k: string, request: Request, by: User): Promise<Response> {
	const key = keyOf(k);
	const id = Number((await readJson(request)).id);
	const row = await env.DB.prepare('SELECT segments FROM prompt_versions WHERE id = ? AND key = ?').bind(id, key).first<{ segments: string | null }>();
	if (!row) throw new HttpError(404, 'not_found', 'Unknown version');
	const segs = row.segments ? (JSON.parse(row.segments).segments as Segment[]) : null;
	if (segs) checkSegments(key, segs);
	await saveVersion(env, key, segs, `Reverted to version ${id}`, by);
	return promptsRoute(env);
}
