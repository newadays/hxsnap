/**
 * D1 storage (binding DB): the audit trail, the Clinical History per study and its versions,
 * deliveries, preferences and feedback. Schema in migrations/.
 *
 * Per-study rows belong to a workspace (`ws`): '' is the shared base, written by the platform
 * (and by everyone where SHARED_WORKSPACE=1); a signed-in user's own workspace is their user name.
 * A study is copied into a user's workspace the first time they change it (forkStudy), and they
 * read the base until then (src/api.ts decides which).
 */

export type Actor = 'agent' | 'model' | 'ehr' | 'clinician';

/** The shared base workspace. */
export const BASE = '';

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
	ws: string,
	acc: string,
	e: { actor: Actor; to?: Actor | null; action: string; stage?: number | null; detail?: unknown },
	t = Date.now(),
): Promise<void> {
	let detail = e.detail === undefined || e.detail === null ? null : JSON.stringify(e.detail);
	if (detail && detail.length > MAX_DETAIL) detail = JSON.stringify({ truncated: true, preview: detail.slice(0, 2000) });
	await db
		.prepare('INSERT INTO audit (ws, acc, t, actor, to_actor, action, stage, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
		.bind(ws, acc, t, e.actor, e.to ?? null, e.action.slice(0, 500), e.stage ?? null, detail)
		.run();
}

/** Newest first: the shared base's events and, for a user's workspace, theirs. */
export async function listAudit(db: D1Database, ws: string, acc: string, limit = 500): Promise<AuditEvent[]> {
	const { results } = await db
		.prepare('SELECT id, t, actor, to_actor, action, stage, detail_json FROM audit WHERE ws IN (?, ?) AND acc = ? ORDER BY id DESC LIMIT ?')
		.bind(BASE, ws, acc, limit)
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

export async function getDraft(db: D1Database, ws: string, acc: string): Promise<Draft | null> {
	const r = await db
		.prepare('SELECT text, origin, updated_at FROM drafts WHERE ws = ? AND acc = ?')
		.bind(ws, acc)
		.first<{ text: string; origin: Draft['origin']; updated_at: number }>();
	return r ? { text: r.text, origin: r.origin, updatedAt: r.updated_at } : null;
}

export async function putDraft(db: D1Database, ws: string, acc: string, text: string, origin: Draft['origin'], t = Date.now()): Promise<void> {
	await db
		.prepare(
			'INSERT INTO drafts (ws, acc, text, origin, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (ws, acc) DO UPDATE SET text = excluded.text, origin = excluded.origin, updated_at = excluded.updated_at',
		)
		.bind(ws, acc, text, origin, t)
		.run();
}

// ------------------------------------------------------------------ workspaces

/** Whether a user has changed this study, and so reads it from their own workspace. */
export async function isForked(db: D1Database, ws: string, acc: string): Promise<boolean> {
	if (ws === BASE) return false;
	return (await db.prepare('SELECT 1 AS x FROM ws_studies WHERE ws = ? AND acc = ?').bind(ws, acc).first()) !== null;
}

/** The studies a user has changed. */
export async function forkedStudies(db: D1Database, ws: string): Promise<Set<string>> {
	if (ws === BASE) return new Set();
	const { results } = await db.prepare('SELECT acc FROM ws_studies WHERE ws = ?').bind(ws).all<{ acc: string }>();
	return new Set(results.map((r) => r.acc));
}

/**
 * Copies a study's history, versions and worklist marks from the base into a user's workspace,
 * once, before their first change to it. Safe to call again, and from two requests at once.
 * The run itself (KV) is copied by the caller.
 */
export async function forkStudy(db: D1Database, ws: string, acc: string, t = Date.now()): Promise<boolean> {
	if (ws === BASE || (await isForked(db, ws, acc))) return false;
	await db.batch([
		db.prepare('INSERT OR IGNORE INTO versions (ws, acc, n, text, origin, focus, t) SELECT ?, acc, n, text, origin, focus, t FROM versions WHERE ws = ? AND acc = ?').bind(ws, BASE, acc),
		db.prepare('INSERT OR IGNORE INTO drafts (ws, acc, text, origin, updated_at) SELECT ?, acc, text, origin, updated_at FROM drafts WHERE ws = ? AND acc = ?').bind(ws, BASE, acc),
		db.prepare('INSERT OR IGNORE INTO marks (ws, acc, safety, conflicts, updated_at) SELECT ?, acc, safety, conflicts, updated_at FROM marks WHERE ws = ? AND acc = ?').bind(ws, BASE, acc),
		db.prepare('INSERT OR IGNORE INTO ws_studies (ws, acc, forked_at) VALUES (?, ?, ?)').bind(ws, acc, t),
	]);
	return true;
}

/** Deletes a user's whole workspace (their account is going). Never the base. */
export async function deleteWorkspace(db: D1Database, ws: string): Promise<void> {
	if (ws === BASE) throw new Error('the base workspace is not a user’s');
	await db.batch(['audit', 'drafts', 'versions', 'marks', 'deliveries', 'ws_studies'].map((table) => db.prepare(`DELETE FROM ${table} WHERE ws = ?`).bind(ws)));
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

export async function putMarks(db: D1Database, ws: string, acc: string, m: Marks, t = Date.now()): Promise<void> {
	await db
		.prepare(
			'INSERT INTO marks (ws, acc, safety, conflicts, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (ws, acc) DO UPDATE SET safety = excluded.safety, conflicts = excluded.conflicts, updated_at = excluded.updated_at',
		)
		.bind(ws, acc, JSON.stringify(m.safety), m.conflicts, t)
		.run();
}

export async function allMarks(db: D1Database, ws: string): Promise<Map<string, Marks>> {
	const { results } = await db.prepare('SELECT acc, safety, conflicts FROM marks WHERE ws = ?').bind(ws).all<{ acc: string; safety: string; conflicts: number }>();
	return new Map(results.map((r) => [r.acc, { safety: JSON.parse(r.safety) as Marks['safety'], conflicts: r.conflicts }]));
}

/** One study's latest run-lifecycle event: an indexed lookup, not a scan of the audit log. */
export async function latestRunEvent(db: D1Database, ws: string, acc: string): Promise<{ action: string; t: number } | null> {
	return db
		.prepare(`SELECT action, t FROM audit WHERE ws = ? AND acc = ? AND actor = 'agent' AND action IN (?, ?, ?) ORDER BY id DESC LIMIT 1`)
		.bind(ws, acc, RUN_STARTED, RUN_DONE, RUN_FAILED)
		.first<{ action: string; t: number }>();
}

/** Whether a study has its worklist marks yet. */
export async function hasMarks(db: D1Database, ws: string, acc: string): Promise<boolean> {
	return (await db.prepare('SELECT 1 AS x FROM marks WHERE ws = ? AND acc = ?').bind(ws, acc).first()) !== null;
}

/** The latest run-lifecycle event per accession (the worklist). INDEXED BY: left to itself, SQLite
 * picks audit_ws_acc to save a sort and reads the workspace's whole log; audit_runs reads only
 * its run events (D1 counts every row read against the daily allowance). */
export async function latestRunEvents(db: D1Database, ws: string): Promise<Map<string, { action: string; t: number }>> {
	const { results } = await db
		.prepare(
			`SELECT a.acc, a.action, a.t FROM audit a
			 JOIN (SELECT acc, MAX(id) AS id FROM audit INDEXED BY audit_runs WHERE ws = ? AND actor = 'agent' AND action IN (?, ?, ?) GROUP BY acc) last ON last.id = a.id`,
		)
		.bind(ws, RUN_STARTED, RUN_DONE, RUN_FAILED)
		.all<{ acc: string; action: string; t: number }>();
	return new Map(results.map((r) => [r.acc, { action: r.action, t: r.t }]));
}

export async function allDrafts(db: D1Database, ws: string): Promise<Map<string, Draft>> {
	const { results } = await db
		.prepare('SELECT acc, text, origin, updated_at FROM drafts WHERE ws = ?')
		.bind(ws)
		.all<{ acc: string; text: string; origin: Draft['origin']; updated_at: number }>();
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

export async function listVersions(db: D1Database, ws: string, acc: string): Promise<Version[]> {
	const { results } = await db.prepare('SELECT n, text, origin, focus, t FROM versions WHERE ws = ? AND acc = ? ORDER BY n DESC').bind(ws, acc).all<Version>();
	return results;
}

/** Adds a version unless the text is the latest one; returns the latest version. */
export async function addVersion(db: D1Database, ws: string, acc: string, text: string, origin: Version['origin'], focus: string | null, t = Date.now()): Promise<Version> {
	const last = await db.prepare('SELECT n, text, origin, focus, t FROM versions WHERE ws = ? AND acc = ? ORDER BY n DESC LIMIT 1').bind(ws, acc).first<Version>();
	if (last && last.text === text) return last;
	const v: Version = { n: (last?.n ?? 0) + 1, text, origin, focus, t };
	await db.prepare('INSERT INTO versions (ws, acc, n, text, origin, focus, t) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(ws, acc, v.n, text, origin, focus, t).run();
	return v;
}

// ------------------------------------------------------------------ deliveries

export interface Delivery {
	text: string;
	powerscribe: string | null;
	dragon: string | null;
	t: number;
}

export async function addDelivery(db: D1Database, ws: string, acc: string, d: Omit<Delivery, 't'>, t = Date.now()): Promise<void> {
	await db.prepare('INSERT INTO deliveries (ws, acc, text, powerscribe, dragon, t) VALUES (?, ?, ?, ?, ?, ?)').bind(ws, acc, d.text, d.powerscribe, d.dragon, t).run();
}

export async function latestDelivery(db: D1Database, ws: string, acc: string): Promise<Delivery | null> {
	return db.prepare('SELECT text, powerscribe, dragon, t FROM deliveries WHERE ws = ? AND acc = ? ORDER BY id DESC LIMIT 1').bind(ws, acc).first<Delivery>();
}

/** The text last delivered per study. */
export async function deliveredTexts(db: D1Database, ws: string): Promise<Map<string, string>> {
	const { results } = await db
		.prepare('SELECT d.acc, d.text FROM deliveries d JOIN (SELECT acc, MAX(id) AS id FROM deliveries WHERE ws = ? GROUP BY acc) last ON last.id = d.id')
		.bind(ws)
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
