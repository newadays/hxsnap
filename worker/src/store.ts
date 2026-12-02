/**
 * D1 storage (binding DB): the audit trail, the Clinical History per study and its versions,
 * deliveries, preferences and feedback. Schema in migrations/.
 */

export type Actor = 'agent' | 'model' | 'ehr' | 'clinician';

export interface AuditEvent {
	id: number;
	t: number;
	actor: string;
	to: string | null;
	action: string;
	stage: number | null;
	detail: unknown;
}

export interface Draft {
	text: string;
	/** 'user' only on rows written before histories stopped being edited in HxSnap. */
	origin: 'hxsnap' | 'steered' | 'restored' | 'user' | 'none';
	updatedAt: number;
}

/** Agent actions that mark a run's start and end, used to tell whether a run is going. */
export const RUN_STARTED = 'Run started';
export const RUN_DONE = 'Clinical History ready to send';
export const RUN_FAILED = 'Run failed';

const MAX_DETAIL = 32_000;

export async function addAudit(
	db: D1Database,
	acc: string,
	e: { actor: Actor; to?: Actor | null; action: string; stage?: number | null; detail?: unknown },
	t = Date.now(),
): Promise<void> {
	let detail = e.detail === undefined || e.detail === null ? null : JSON.stringify(e.detail);
	if (detail && detail.length > MAX_DETAIL) detail = JSON.stringify({ truncated: true, preview: detail.slice(0, 2000) });
	await db
		.prepare('INSERT INTO audit (acc, t, actor, to_actor, action, stage, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
		.bind(acc, t, e.actor, e.to ?? null, e.action.slice(0, 500), e.stage ?? null, detail)
		.run();
}

/** Newest first. */
export async function listAudit(db: D1Database, acc: string, limit = 500): Promise<AuditEvent[]> {
	const { results } = await db
		.prepare('SELECT id, t, actor, to_actor, action, stage, detail_json FROM audit WHERE acc = ? ORDER BY id DESC LIMIT ?')
		.bind(acc, limit)
		.all<{ id: number; t: number; actor: string; to_actor: string | null; action: string; stage: number | null; detail_json: string | null }>();
	return results.map((r) => ({
		id: r.id,
		t: r.t,
		actor: r.actor,
		to: r.to_actor,
		action: r.action,
		stage: r.stage,
		detail: r.detail_json === null ? null : JSON.parse(r.detail_json),
	}));
}

export async function getDraft(db: D1Database, acc: string): Promise<Draft | null> {
	const r = await db.prepare('SELECT text, origin, updated_at FROM drafts WHERE acc = ?').bind(acc).first<{ text: string; origin: Draft['origin']; updated_at: number }>();
	return r ? { text: r.text, origin: r.origin, updatedAt: r.updated_at } : null;
}

export async function putDraft(db: D1Database, acc: string, text: string, origin: Draft['origin'], t = Date.now()): Promise<void> {
	await db
		.prepare('INSERT INTO drafts (acc, text, origin, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (acc) DO UPDATE SET text = excluded.text, origin = excluded.origin, updated_at = excluded.updated_at')
		.bind(acc, text, origin, t)
		.run();
}

// ------------------------------------------------------------------ worklist marks

/** What the worklist marks on a study: its safety lines (the page decides which are pinned,
 * public/glance.js) and how many conflicts its latest briefing has. */
export interface Marks {
	safety: { text: string; flag: boolean }[];
	conflicts: number;
}

export function marksOf(b: { sections: { key: string; items: { text?: string; flag?: boolean }[] }[]; discrepancies: unknown[] }): Marks {
	const safety = b.sections.find((s) => s.key === 'safety')?.items ?? [];
	return { safety: safety.map((i) => ({ text: String(i.text ?? ''), flag: !!i.flag })), conflicts: b.discrepancies.length };
}

export async function putMarks(db: D1Database, acc: string, m: Marks, t = Date.now()): Promise<void> {
	await db
		.prepare('INSERT INTO marks (acc, safety, conflicts, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (acc) DO UPDATE SET safety = excluded.safety, conflicts = excluded.conflicts, updated_at = excluded.updated_at')
		.bind(acc, JSON.stringify(m.safety), m.conflicts, t)
		.run();
}

export async function allMarks(db: D1Database): Promise<Map<string, Marks>> {
	const { results } = await db.prepare('SELECT acc, safety, conflicts FROM marks').all<{ acc: string; safety: string; conflicts: number }>();
	return new Map(results.map((r) => [r.acc, { safety: JSON.parse(r.safety) as Marks['safety'], conflicts: r.conflicts }]));
}

/** One study's latest run-lifecycle event: an indexed lookup, not a scan of the audit log. */
export async function latestRunEvent(db: D1Database, acc: string): Promise<{ action: string; t: number } | null> {
	return db
		.prepare(`SELECT action, t FROM audit WHERE acc = ? AND actor = 'agent' AND action IN (?, ?, ?) ORDER BY id DESC LIMIT 1`)
		.bind(acc, RUN_STARTED, RUN_DONE, RUN_FAILED)
		.first<{ action: string; t: number }>();
}

/** Whether a study has its worklist marks yet. */
export async function hasMarks(db: D1Database, acc: string): Promise<boolean> {
	return (await db.prepare('SELECT 1 AS x FROM marks WHERE acc = ?').bind(acc).first()) !== null;
}

/** The latest run-lifecycle event per accession (the worklist; uses the audit_runs index). */
export async function latestRunEvents(db: D1Database): Promise<Map<string, { action: string; t: number }>> {
	const { results } = await db
		.prepare(
			`SELECT a.acc, a.action, a.t FROM audit a
			 JOIN (SELECT acc, MAX(id) AS id FROM audit WHERE actor = 'agent' AND action IN (?, ?, ?) GROUP BY acc) last ON last.id = a.id`,
		)
		.bind(RUN_STARTED, RUN_DONE, RUN_FAILED)
		.all<{ acc: string; action: string; t: number }>();
	return new Map(results.map((r) => [r.acc, { action: r.action, t: r.t }]));
}

export async function allDrafts(db: D1Database): Promise<Map<string, Draft>> {
	const { results } = await db.prepare('SELECT acc, text, origin, updated_at FROM drafts').all<{ acc: string; text: string; origin: Draft['origin']; updated_at: number }>();
	return new Map(results.map((r) => [r.acc, { text: r.text, origin: r.origin, updatedAt: r.updated_at }]));
}

export type StudyStatus = 'Not opened' | 'Agent running' | 'History ready' | 'Sent';

/** A run that started this long ago without finishing is treated as dead. */
export const RUN_STALE_MS = 3 * 60_000;

/** Sent: the current history is the one last delivered. */
export function statusOf(run: { action: string; t: number } | undefined, draft: Draft | undefined | null, delivered: string | undefined, now = Date.now()): StudyStatus {
	if (run?.action === RUN_STARTED && now - run.t < RUN_STALE_MS) return 'Agent running';
	const text = draft?.text.trim() ? draft.text : '';
	if (text && delivered === text) return 'Sent';
	if (text) return 'History ready';
	return 'Not opened';
}

// ------------------------------------------------------------------ versions

export interface Version {
	n: number;
	text: string;
	/** restored: an earlier version made current again (focus names it, "v1"). */
	origin: 'hxsnap' | 'steered' | 'restored';
	focus: string | null;
	t: number;
}

export async function listVersions(db: D1Database, acc: string): Promise<Version[]> {
	const { results } = await db.prepare('SELECT n, text, origin, focus, t FROM versions WHERE acc = ? ORDER BY n DESC').bind(acc).all<Version>();
	return results;
}

/** Adds a version unless the text is the latest one; returns the latest version. */
export async function addVersion(db: D1Database, acc: string, text: string, origin: Version['origin'], focus: string | null, t = Date.now()): Promise<Version> {
	const last = await db.prepare('SELECT n, text, origin, focus, t FROM versions WHERE acc = ? ORDER BY n DESC LIMIT 1').bind(acc).first<Version>();
	if (last && last.text === text) return last;
	const v: Version = { n: (last?.n ?? 0) + 1, text, origin, focus, t };
	await db.prepare('INSERT INTO versions (acc, n, text, origin, focus, t) VALUES (?, ?, ?, ?, ?, ?)').bind(acc, v.n, text, origin, focus, t).run();
	return v;
}

// ------------------------------------------------------------------ deliveries

export interface Delivery {
	text: string;
	powerscribe: string | null;
	dragon: string | null;
	t: number;
}

export async function addDelivery(db: D1Database, acc: string, d: Omit<Delivery, 't'>, t = Date.now()): Promise<void> {
	await db.prepare('INSERT INTO deliveries (acc, text, powerscribe, dragon, t) VALUES (?, ?, ?, ?, ?)').bind(acc, d.text, d.powerscribe, d.dragon, t).run();
}

export async function latestDelivery(db: D1Database, acc: string): Promise<Delivery | null> {
	return db.prepare('SELECT text, powerscribe, dragon, t FROM deliveries WHERE acc = ? ORDER BY id DESC LIMIT 1').bind(acc).first<Delivery>();
}

/** The text last delivered per study. */
export async function deliveredTexts(db: D1Database): Promise<Map<string, string>> {
	const { results } = await db
		.prepare('SELECT d.acc, d.text FROM deliveries d JOIN (SELECT acc, MAX(id) AS id FROM deliveries GROUP BY acc) last ON last.id = d.id')
		.all<{ acc: string; text: string }>();
	return new Map(results.map((r) => [r.acc, r.text]));
}

// ------------------------------------------------------------------ preferences and feedback

export interface Preference {
	id: number;
	scope: string;
	text: string;
	by: string | null;
	t: number;
}

export async function listPreferences(db: D1Database): Promise<Preference[]> {
	const { results } = await db.prepare('SELECT id, scope, text, by_name AS "by", t FROM preferences ORDER BY id').all<Preference>();
	return results;
}

export async function addPreference(db: D1Database, scope: string, text: string, by: string | null, t = Date.now()): Promise<number> {
	const r = await db.prepare('INSERT INTO preferences (scope, text, by_name, t) VALUES (?, ?, ?, ?) RETURNING id').bind(scope, text, by, t).first<{ id: number }>();
	return r!.id;
}

export async function deletePreference(db: D1Database, id: number): Promise<boolean> {
	const r = await db.prepare('DELETE FROM preferences WHERE id = ?').bind(id).run();
	return (r.meta.changes ?? 0) > 0;
}

export interface Feedback {
	id: number;
	acc: string;
	kind: string;
	note: string;
	text: string;
	by: string | null;
	t: number;
}

export async function addFeedback(db: D1Database, f: Omit<Feedback, 'id' | 't'>, t = Date.now()): Promise<number> {
	const r = await db
		.prepare('INSERT INTO feedback (acc, kind, note, text, by_name, t) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
		.bind(f.acc, f.kind, f.note, f.text, f.by, t)
		.first<{ id: number }>();
	return r!.id;
}

export async function listFeedback(db: D1Database): Promise<Feedback[]> {
	const { results } = await db.prepare('SELECT id, acc, kind, note, text, by_name AS "by", t FROM feedback ORDER BY id DESC').all<Feedback>();
	return results;
}
