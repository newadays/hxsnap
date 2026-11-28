/**
 * D1 storage (binding DB): the audit trail, the Clinical History field per study and its
 * approval. Schema in migrations/0001_init.sql.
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
	origin: 'hxsnap' | 'user' | 'none';
	updatedAt: number;
}

export interface Approval {
	by: string;
	text: string;
	approvedAt: number;
}

/** Agent actions that mark a run's start and end, used to tell whether a run is going. */
export const RUN_STARTED = 'Run started';
export const RUN_WAITING = 'Waiting for radiologist approval';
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

export async function getApproval(db: D1Database, acc: string): Promise<Approval | null> {
	const r = await db.prepare('SELECT by_name, text, approved_at FROM approvals WHERE acc = ?').bind(acc).first<{ by_name: string; text: string; approved_at: number }>();
	return r ? { by: r.by_name, text: r.text, approvedAt: r.approved_at } : null;
}

export async function putApproval(db: D1Database, acc: string, by: string, text: string, t = Date.now()): Promise<void> {
	await db
		.prepare('INSERT INTO approvals (acc, by_name, text, approved_at) VALUES (?, ?, ?, ?) ON CONFLICT (acc) DO UPDATE SET by_name = excluded.by_name, text = excluded.text, approved_at = excluded.approved_at')
		.bind(acc, by, text, t)
		.run();
}

/** Removes the approval; returns whether there was one. */
export async function deleteApproval(db: D1Database, acc: string): Promise<boolean> {
	const r = await db.prepare('DELETE FROM approvals WHERE acc = ?').bind(acc).run();
	return (r.meta.changes ?? 0) > 0;
}

export interface ReportFields {
	findings: string;
	impression: string;
	updatedAt: number | null;
}

export async function getReport(db: D1Database, acc: string): Promise<ReportFields> {
	const r = await db.prepare('SELECT findings, impression, updated_at FROM report_fields WHERE acc = ?').bind(acc).first<{ findings: string; impression: string; updated_at: number }>();
	return r ? { findings: r.findings, impression: r.impression, updatedAt: r.updated_at } : { findings: '', impression: '', updatedAt: null };
}

export async function putReport(db: D1Database, acc: string, findings: string, impression: string, t = Date.now()): Promise<void> {
	await db
		.prepare('INSERT INTO report_fields (acc, findings, impression, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (acc) DO UPDATE SET findings = excluded.findings, impression = excluded.impression, updated_at = excluded.updated_at')
		.bind(acc, findings, impression, t)
		.run();
}

/** The latest run-lifecycle event per accession. */
export async function latestRunEvents(db: D1Database): Promise<Map<string, { action: string; t: number }>> {
	const { results } = await db
		.prepare(
			`SELECT a.acc, a.action, a.t FROM audit a
			 JOIN (SELECT acc, MAX(id) AS id FROM audit WHERE actor = 'agent' AND action IN (?, ?, ?) GROUP BY acc) last ON last.id = a.id`,
		)
		.bind(RUN_STARTED, RUN_WAITING, RUN_FAILED)
		.all<{ acc: string; action: string; t: number }>();
	return new Map(results.map((r) => [r.acc, { action: r.action, t: r.t }]));
}

export async function allDrafts(db: D1Database): Promise<Map<string, Draft>> {
	const { results } = await db.prepare('SELECT acc, text, origin, updated_at FROM drafts').all<{ acc: string; text: string; origin: Draft['origin']; updated_at: number }>();
	return new Map(results.map((r) => [r.acc, { text: r.text, origin: r.origin, updatedAt: r.updated_at }]));
}

export async function allApprovals(db: D1Database): Promise<Set<string>> {
	const { results } = await db.prepare('SELECT acc FROM approvals').all<{ acc: string }>();
	return new Set(results.map((r) => r.acc));
}

export type StudyStatus = 'Not opened' | 'Agent running' | 'Awaiting approval' | 'Approved';

/** A run that started this long ago without finishing is treated as dead. */
export const RUN_STALE_MS = 3 * 60_000;

export function statusOf(run: { action: string; t: number } | undefined, draft: Draft | undefined | null, approved: boolean, now = Date.now()): StudyStatus {
	if (run?.action === RUN_STARTED && now - run.t < RUN_STALE_MS) return 'Agent running';
	if (approved) return 'Approved';
	if (run?.action === RUN_WAITING || (draft && draft.text.trim() !== '')) return 'Awaiting approval';
	return 'Not opened';
}
