/**
 * Route handlers for the HxSnap API (AGENT_INSTRUCTIONS.md, Step 4). index.ts does the
 * routing and CORS; these do the work. Everything is JSON except the run stream, which is
 * server-sent events.
 */
import { type AgentEvent, type Briefing, runAgent, type RunSummary } from './agent';
import { getOrder, ORDERS, type Order, TODAY } from './config';
import { EhrError, getDocument, getFhirResources, getPatientManifest, parseRef } from './ehr';
import { json } from './http';
import { getPatientRecord } from './patients';
import { ageOn } from './rules';
import {
	addAudit,
	allApprovals,
	allDrafts,
	deleteApproval,
	type Draft,
	getApproval,
	getDraft,
	getReport,
	latestRunEvents,
	listAudit,
	putApproval,
	putDraft,
	putReport,
	RUN_FAILED,
	RUN_STARTED,
	RUN_WAITING,
	statusOf,
} from './store';

export class HttpError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

/** The latest run per accession (finished or failed), for GET /api/studies/:acc. */
interface LatestRun {
	events: AgentEvent[];
	summary: RunSummary | null;
	finishedAt: number;
}
const latestKey = (acc: string) => `latest:${acc}`;

const MAX_TEXT = 4000;

async function readJson(request: Request): Promise<Record<string, unknown>> {
	const text = await request.text();
	if (text.length > 64_000) throw new HttpError(413, 'too_large', 'Request body is too large');
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		throw new HttpError(400, 'invalid_json', 'Request body must be JSON');
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'invalid_json', 'Request body must be a JSON object');
	return body as Record<string, unknown>;
}

function str(body: Record<string, unknown>, field: string, opts: { max: number; required?: boolean; allowEmpty?: boolean }): string | undefined {
	const v = body[field];
	if (v === undefined && !opts.required) return undefined;
	if (typeof v !== 'string') throw new HttpError(400, 'invalid_argument', `${field} must be a string`);
	if (v.length > opts.max) throw new HttpError(400, 'invalid_argument', `${field} is longer than ${opts.max} characters`);
	if (!opts.allowEmpty && v.trim() === '') throw new HttpError(400, 'invalid_argument', `${field} must not be empty`);
	return v;
}

// ------------------------------------------------------------------ worklist and patients

const patientSummary = async (bucket: R2Bucket, patientId: string) => {
	const m = await getPatientManifest(bucket, patientId);
	const p = m.patient;
	return { id: patientId, name: p.name, age: ageOn(p.birthDate), sex: p.gender, mrn: p.mrn, city: p.city, state: p.state };
};

export async function worklist(env: Env): Promise<Response> {
	const ids = [...new Set(ORDERS.map((o) => o.patientId))];
	const [patients, runs, drafts, approvals] = await Promise.all([
		Promise.all(ids.map((id) => patientSummary(env.FHIR, id))),
		latestRunEvents(env.DB),
		allDrafts(env.DB),
		allApprovals(env.DB),
	]);
	const byId = new Map(patients.map((p) => [p.id, p]));
	return json({
		date: TODAY,
		orders: ORDERS.map((o) => ({ ...orderFields(o), patient: byId.get(o.patientId), status: statusOf(runs.get(o.acc), drafts.get(o.acc), approvals.has(o.acc)) })),
	});
}

function orderFields(o: Order) {
	const { patientId: _p, ...rest } = o;
	return rest;
}

export async function patient(env: Env, id: string): Promise<Response> {
	const record = await getPatientRecord(env.FHIR, id);
	return record ? json(record) : json({ error: 'not_found' }, 404);
}

// ------------------------------------------------------------------ one study

export async function study(env: Env, acc: string): Promise<Response> {
	const order = getOrder(acc)!;
	const [latest, draft, approval, runs, patientInfo, report] = await Promise.all([
		env.RUNS.get<LatestRun>(latestKey(acc), 'json'),
		getDraft(env.DB, acc),
		getApproval(env.DB, acc),
		latestRunEvents(env.DB),
		patientSummary(env.FHIR, order.patientId),
		getReport(env.DB, acc),
	]);
	const events = latest?.events ?? [];
	const last = <K extends AgentEvent['event']>(kind: K) => [...events].reverse().find((e) => e.event === kind) as Extract<AgentEvent, { event: K }> | undefined;
	const briefing = last('briefing')?.data as Briefing | undefined;
	const stages = [1, 2, 3, 4, 5].map((n) => {
		const e = [...events].reverse().find((x) => x.event === 'stage' && x.data.stage === n) as Extract<AgentEvent, { event: 'stage' }> | undefined;
		return { stage: n, status: e?.data.status ?? 'pending', detail: e?.data.detail ?? '' };
	});
	if (approval) stages[4] = { stage: 5, status: 'complete', detail: `Approved by ${approval.by}` };
	const status = statusOf(runs.get(acc), draft, approval !== null);
	return json({
		acc,
		order: orderFields(order),
		patient: patientInfo,
		status,
		stages,
		question: briefing?.question ?? null,
		briefing: briefing ?? null,
		history: last('history_draft')?.data ?? null,
		error: last('error')?.data ?? null,
		run: latest?.summary
			? {
					ok: latest.summary.ok,
					cached: latest.summary.cached,
					model: latest.summary.model,
					promptVersion: latest.summary.promptVersion,
					ms: latest.summary.ms,
					usage: latest.summary.usage,
					toolCalls: latest.summary.toolCalls,
					dropped: latest.summary.dropped,
					finishedAt: latest.finishedAt,
				}
			: null,
		draft: draft ?? { text: '', origin: 'none', updatedAt: null },
		approval,
		report,
	});
}

/** The agent's latest drafted history for a study, if any. */
async function agentHistory(env: Env, acc: string): Promise<string | null> {
	const latest = await env.RUNS.get<LatestRun>(latestKey(acc), 'json');
	const h = latest?.events.findLast((e) => e.event === 'history_draft') as Extract<AgentEvent, { event: 'history_draft' }> | undefined;
	return h?.data.text ?? null;
}

function originOf(text: string, history: string | null): Draft['origin'] {
	if (text.trim() === '') return 'none';
	return history !== null && text === history ? 'hxsnap' : 'user';
}

/** PUT /api/studies/:acc/draft {text, reason?}: save the field; a change withdraws any approval.
 * reason "dictation" means the text came from voice dictation, which the page logs once per
 * dictation, so no "Edited" entry is added here (an approval withdrawal still is). */
export async function saveDraft(env: Env, acc: string, request: Request): Promise<Response> {
	const body = await readJson(request);
	const text = str(body, 'text', { max: MAX_TEXT, required: true, allowEmpty: true })!;
	const reason = str(body, 'reason', { max: 20 });
	if (reason !== undefined && !['edit', 'clear', 'append', 'dictation'].includes(reason)) {
		throw new HttpError(400, 'invalid_argument', 'reason must be edit, clear, append or dictation');
	}
	const prev = await getDraft(env.DB, acc);
	if (prev && prev.text === text) return json({ draft: prev, approval: await getApproval(env.DB, acc), withdrawn: false });

	const origin = originOf(text, await agentHistory(env, acc));
	await putDraft(env.DB, acc, text, origin);
	const withdrawn = await deleteApproval(env.DB, acc);
	if (withdrawn) await addAudit(env.DB, acc, { actor: 'clinician', action: 'Edited the Clinical History; approval withdrawn' });
	if (text.trim() === '') await addAudit(env.DB, acc, { actor: 'clinician', action: 'Cleared the Clinical History' });
	else if (reason === 'append') await addAudit(env.DB, acc, { actor: 'clinician', action: 'Added HxSnap’s draft below their own text', detail: { text } });
	else if (reason !== 'dictation') await addAudit(env.DB, acc, { actor: 'clinician', action: 'Edited the Clinical History', detail: { text } });
	return json({ draft: await getDraft(env.DB, acc), approval: null, withdrawn });
}

/** POST /api/studies/:acc/approve {by, text}: the approved text becomes the field's text. */
export async function approve(env: Env, acc: string, request: Request): Promise<Response> {
	const body = await readJson(request);
	const by = str(body, 'by', { max: 100, required: true })!.trim();
	const text = str(body, 'text', { max: MAX_TEXT, required: true })!;
	const draft = await getDraft(env.DB, acc);
	if (!draft || draft.text !== text) {
		await putDraft(env.DB, acc, text, originOf(text, await agentHistory(env, acc)));
		await addAudit(env.DB, acc, { actor: 'clinician', action: 'Edited the Clinical History', detail: { text } });
	}
	await putApproval(env.DB, acc, by, text);
	await addAudit(env.DB, acc, { actor: 'clinician', action: 'Approved the Clinical History', stage: 5, detail: { text, by } });
	return json({ approval: await getApproval(env.DB, acc), draft: await getDraft(env.DB, acc) });
}

/** PUT /api/studies/:acc/report {findings?, impression?, reason?}: save the dictated report fields.
 * Typed changes are logged as edits; reason "dictation" is logged by the page, once per dictation. */
export async function saveReport(env: Env, acc: string, request: Request): Promise<Response> {
	const body = await readJson(request);
	const findings = str(body, 'findings', { max: 8000, allowEmpty: true });
	const impression = str(body, 'impression', { max: 8000, allowEmpty: true });
	const reason = str(body, 'reason', { max: 20 });
	if (reason !== undefined && !['edit', 'dictation'].includes(reason)) throw new HttpError(400, 'invalid_argument', 'reason must be edit or dictation');
	if (findings === undefined && impression === undefined) throw new HttpError(400, 'invalid_argument', 'send findings, impression or both');
	const prev = await getReport(env.DB, acc);
	const next = { findings: findings ?? prev.findings, impression: impression ?? prev.impression };
	if (next.findings === prev.findings && next.impression === prev.impression) return json({ report: prev });
	await putReport(env.DB, acc, next.findings, next.impression);
	if (reason !== 'dictation') {
		if (next.findings !== prev.findings) await addAudit(env.DB, acc, { actor: 'clinician', action: 'Edited the Findings', detail: { text: next.findings } });
		if (next.impression !== prev.impression) await addAudit(env.DB, acc, { actor: 'clinician', action: 'Edited the Impression', detail: { text: next.impression } });
	}
	return json({ report: await getReport(env.DB, acc) });
}

export async function audit(env: Env, acc: string): Promise<Response> {
	return json({ acc, events: await listAudit(env.DB, acc) });
}

/** POST /api/studies/:acc/events {action, detail?, stage?}: a clinician event from the UI. */
export async function clinicianEvent(env: Env, acc: string, request: Request): Promise<Response> {
	const body = await readJson(request);
	const action = str(body, 'action', { max: 300, required: true })!;
	const stage = body.stage;
	if (stage !== undefined && !(Number.isInteger(stage) && (stage as number) >= 1 && (stage as number) <= 5)) {
		throw new HttpError(400, 'invalid_argument', 'stage must be a whole number from 1 to 5');
	}
	await addAudit(env.DB, acc, { actor: 'clinician', action, stage: (stage as number | undefined) ?? null, detail: body.detail ?? null });
	return json({ ok: true }, 201);
}

// ------------------------------------------------------------------ sources

const UUID_HEAD = 18; // Synthea derives resource ids from the patient id's first groups

/** GET /api/sources/:type/:id[?patient=<id>]: one source record for the drawer. */
export async function source(env: Env, type: string, id: string, patientHint: string | null): Promise<Response> {
	const ref = `${type}/${id}`;
	parseRef(ref); // 400 on a malformed ref or unsupported type
	const cohort = [...new Set(ORDERS.map((o) => o.patientId))];
	if (patientHint && !cohort.includes(patientHint)) return json({ error: 'not_found' }, 404);
	const order = patientHint ? [patientHint] : [...cohort].sort((a, b) => Number(b.slice(0, UUID_HEAD) === id.slice(0, UUID_HEAD)) - Number(a.slice(0, UUID_HEAD) === id.slice(0, UUID_HEAD)));
	for (const pid of order) {
		const doc = await getDocument(env.FHIR, pid, ref);
		if (!doc) continue;
		// The latest of repeated records (a medication reordered, a procedure in sessions) also
		// carries how many there are and the first one's date and ref.
		if (type === 'Condition' || type === 'Procedure' || type === 'MedicationRequest') {
			const group = (await getFhirResources(env.FHIR, pid, type, { limit: 500 })).find((r) => r.ref === ref);
			if (group?.count) Object.assign(doc.record, { count: group.count, first: group.first, firstRef: group.firstRef });
		}
		return json({ patientId: pid, ...doc });
	}
	return json({ error: 'not_found' }, 404);
}

// ------------------------------------------------------------------ the run stream

/** No-overwrite rule (app.js complete()): fill an empty field; otherwise keep the radiologist's text. */
async function offerDraft(env: Env, acc: string, text: string): Promise<void> {
	const d = await getDraft(env.DB, acc);
	if (!d || d.text.trim() === '') {
		await putDraft(env.DB, acc, text, 'hxsnap');
		await addAudit(env.DB, acc, { actor: 'agent', action: 'Filled the Clinical History field', detail: { text } });
	} else if (!(d.origin === 'hxsnap' && d.text === text)) {
		await addAudit(env.DB, acc, { actor: 'agent', action: 'Left the radiologist’s Clinical History unchanged and offered the draft' });
	}
}

async function record(env: Env, acc: string, e: AgentEvent): Promise<void> {
	if (e.event === 'step') {
		await addAudit(env.DB, acc, { actor: e.data.frm, to: e.data.to, action: e.data.chip, stage: e.data.stage, detail: e.data.payload });
	} else if (e.event === 'history_draft') {
		await offerDraft(env, acc, e.data.text);
	} else if (e.event === 'waiting_for_approval') {
		await addAudit(env.DB, acc, { actor: 'agent', action: RUN_WAITING, stage: 5 });
	} else if (e.event === 'error') {
		await addAudit(env.DB, acc, { actor: 'agent', action: RUN_FAILED, stage: e.data.stage, detail: e.data });
	}
}

/** POST /api/studies/:acc/run: stream the run's events; persist them to the audit trail as they happen. */
export function runStream(env: Env, ctx: ExecutionContext, acc: string, fresh: boolean, budgetMs?: number): Response {
	const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
	const writer = writable.getWriter();
	const encoder = new TextEncoder();
	let open = true;
	const write = (event: string, data: unknown) => {
		if (!open) return;
		// If the client goes away, keep running so the run is audited and cached.
		writer.write(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)).catch(() => (open = false));
	};
	ctx.waitUntil(
		(async () => {
			const events: AgentEvent[] = [];
			let summary: RunSummary | null = null;
			try {
				await addAudit(env.DB, acc, { actor: 'agent', action: RUN_STARTED, stage: 1, detail: { fresh } });
				summary = await runAgent(
					env,
					acc,
					async (e) => {
						events.push(e);
						write(e.event, e.data);
						try {
							await record(env, acc, e);
						} catch (err) {
							console.error('could not record a run event', err);
						}
					},
					{ fresh, budgetMs },
				);
			} catch (err) {
				const message = err instanceof EhrError ? err.message : 'The run could not start';
				if (!(err instanceof EhrError)) console.error('run failed before it started', err);
				const e: AgentEvent = { event: 'error', data: { stage: 1, message, partial: false } };
				events.push(e);
				write(e.event, e.data);
				await record(env, acc, e).catch(() => {});
			} finally {
				await env.RUNS.put(latestKey(acc), JSON.stringify({ events, summary, finishedAt: Date.now() } satisfies LatestRun)).catch(() => {});
				await writer.close().catch(() => {});
			}
		})(),
	);
	return new Response(readable, {
		headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform' },
	});
}
