/**
 * Route handlers for the HxSnap API (AGENT_INSTRUCTIONS.md, Step 4). index.ts does the
 * routing and CORS; these do the work. Everything is JSON except the run stream, which is
 * server-sent events.
 */
import { AgentError, type AgentEvent, askChart, type Briefing, runAgent, type RunSummary, tryHistory } from './agent';
import type { User } from './auth';
import { apiKeyFor, ClaudeError } from './claude';
import { getOrder, ORDERS, type Order, PROFILES, TODAY } from './config';
import { EhrError, getDocument, getFhirResources, getPatientManifest, parseRef, scannedDocs, scanSource, scanText } from './ehr';
import { r2ScanPage } from './demo';
import { json } from './http';
import { getPatientRecord } from './patients';
import { getPrompts, checkSegments, keyOf, withDraft } from './promptstore';
import { modelEnv, withUserModel } from './keys';
import { usesLocal, withModel } from './settings';
import { getMine, myGuidance, specialtyGuidance } from './specialties';
import { ageOn } from './rules';
import { addSpend, BudgetError, checkBudget, type KeyedEnv, NoKeyError } from './spend';
import {
	addAudit,
	addDelivery,
	addFeedback,
	addPreference,
	addVersion,
	allDrafts,
	allMarks,
	BASE,
	forkedStudies,
	forkStudy,
	isForked,
	hasMarks,
	marksOf,
	putMarks,
	deletePreference,
	deleteWorkspace,
	deliveredTexts,
	getDraft,
	latestDelivery,
	latestRunEvent,
	latestRunEvents,
	listAudit,
	listFeedback,
	listPreferences,
	listVersions,
	putDraft,
	RUN_DONE,
	RUN_FAILED,
	RUN_STARTED,
	statusOf,
	type Version,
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
	/** The radiologist's focus for this run and the standing preferences it used. */
	steering?: { focus: string | null; preferences: string[] };
}
/** The latest run's KV key: the shared base's, or a user's own once they changed the study. */
const latestKey = (ws: string, acc: string) => (ws === BASE ? `latest:${acc}` : `latest:${ws}:${acc}`);

declare global {
	interface Env {
		/** "1": one workspace shared by everyone, as on the simulated EHR (one hospital, one worklist,
		 * whose interface engine sends the shared histories). Unset: each signed-in user has their own. */
		SHARED_WORKSPACE?: string;
	}
}

/**
 * The caller's own workspace (store.ts): the shared base for the machine itself, and for everyone
 * where SHARED_WORKSPACE=1; otherwise a signed-in user's own, named by their user name.
 */
export function wsOf(env: Env, user: User | null): string {
	if (!user || user.via === 'local' || env.SHARED_WORKSPACE === '1') return BASE;
	return user.user;
}

/** Where a study is read from: the user's workspace once they changed it, the shared base until then. */
async function readWs(env: Env, user: User | null, acc: string): Promise<string> {
	const ws = wsOf(env, user);
	return (await isForked(env.DB, ws, acc)) ? ws : BASE;
}

/** Where a change to a study is written: the user's workspace, copied from the base the first time. */
async function writeWs(env: Env, user: User | null, acc: string): Promise<string> {
	const ws = wsOf(env, user);
	if (await forkStudy(env.DB, ws, acc)) {
		const base = await env.RUNS.get(latestKey(BASE, acc));
		if (base) await env.RUNS.put(latestKey(ws, acc), base);
	}
	return ws;
}

/** Deletes a user's own workspace (their account is going): rows and runs. */
export async function deleteUserWorkspace(env: Env, user: string): Promise<void> {
	if (!user) return;
	await deleteWorkspace(env.DB, user);
	let cursor: string | undefined;
	do {
		const page = await env.RUNS.list({ prefix: `latest:${user}:`, cursor });
		await Promise.all(page.keys.map((k) => env.RUNS.delete(k.name)));
		cursor = page.list_complete ? undefined : page.cursor;
	} while (cursor);
}

const MAX_TEXT = 4000;

export async function readJson(request: Request): Promise<Record<string, unknown>> {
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

export function str(body: Record<string, unknown>, field: string, opts: { max: number; required?: boolean; allowEmpty?: boolean }): string | undefined {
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
	return { id: patientId, name: p.name, age: ageOn(p.birthDate), birthDate: p.birthDate, sex: p.gender, mrn: p.mrn, city: p.city, state: p.state };
};

/** A workspace's run events, histories, deliveries and marks per study, for the worklist. */
async function workspaceState(env: Env, ws: string) {
	const [runs, drafts, delivered, marks, forked] = await Promise.all([
		latestRunEvents(env.DB, ws),
		allDrafts(env.DB, ws),
		deliveredTexts(env.DB, ws),
		allMarks(env.DB, ws),
		forkedStudies(env.DB, ws),
	]);
	return { runs, drafts, delivered, marks, forked };
}

/** GET /api/worklist: the shared base, with the studies the user changed read from their own workspace. */
export async function worklist(env: Env, user: User | null = null): Promise<Response> {
	const ws = wsOf(env, user);
	const ids = [...new Set(ORDERS.map((o) => o.patientId))];
	const [patients, base, mine] = await Promise.all([
		Promise.all(ids.map((id) => patientSummary(env.FHIR, id))),
		workspaceState(env, BASE),
		ws === BASE ? null : workspaceState(env, ws),
	]);
	const byId = new Map(patients.map((p) => [p.id, p]));
	return json({
		date: TODAY,
		orders: ORDERS.map((o) => {
			const s = mine?.forked.has(o.acc) ? mine : base;
			const run = s.runs.get(o.acc);
			return {
				...orderFields(o),
				patient: byId.get(o.patientId),
				status: statusOf(run, s.drafts.get(o.acc), s.delivered.get(o.acc)),
				// The last run stopped (its history, if any, is an earlier one), and the worklist's marks.
				stopped: run?.action === RUN_FAILED,
				marks: s.marks.get(o.acc) ?? null,
			};
		}),
	});
}

function orderFields(o: Order) {
	const { patientId: _p, ...rest } = o;
	return rest;
}

export async function patient(env: Env, id: string): Promise<Response> {
	const record = await getPatientRecord(env.FHIR, id, scanSource(env));
	return record ? json(record) : json({ error: 'not_found' }, 404);
}

// ------------------------------------------------------------------ one study

export async function study(env: Env, acc: string, user: User | null = null): Promise<Response> {
	const order = getOrder(acc)!;
	const ws = await readWs(env, user, acc);
	// Only this study's rows: the reading room fetches every study, so whole-table reads here
	// spent D1's daily row-read allowance on 2026-12-02.
	const [latest, draft, delivery, runEvent, patientInfo, versions, marked] = await Promise.all([
		env.RUNS.get<LatestRun>(latestKey(ws, acc), 'json'),
		getDraft(env.DB, ws, acc),
		latestDelivery(env.DB, ws, acc),
		latestRunEvent(env.DB, ws, acc),
		patientSummary(env.FHIR, order.patientId),
		listVersions(env.DB, ws, acc),
		hasMarks(env.DB, ws, acc),
	]);
	const events = latest?.events ?? [];
	const last = <K extends AgentEvent['event']>(kind: K) => [...events].reverse().find((e) => e.event === kind) as Extract<AgentEvent, { event: K }> | undefined;
	const briefing = last('briefing')?.data as Briefing | undefined;
	// A run from before the worklist's marks: mark it now that it is opened.
	if (briefing && !marked) await putMarks(env.DB, ws, acc, marksOf(briefing));
	const stages = [1, 2, 3, 4, 5].map((n) => {
		const e = [...events].reverse().find((x) => x.event === 'stage' && x.data.stage === n) as Extract<AgentEvent, { event: 'stage' }> | undefined;
		return { stage: n, status: e?.data.status ?? 'pending', detail: e?.data.detail ?? '' };
	});
	const status = statusOf(runEvent ?? undefined, draft, delivery?.text);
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
		versions,
		delivery: delivery ? { ...delivery, current: delivery.text === draft?.text } : null,
		steering: latest?.steering ?? null,
	});
}

/** GET /api/studies/:acc/audit: the shared base's events and the user's own. */
export async function audit(env: Env, acc: string, user: User | null = null): Promise<Response> {
	return json({ acc, events: await listAudit(env.DB, wsOf(env, user), acc) });
}

/** POST /api/studies/:acc/events {action, detail?, stage?}: a clinician event from the UI, in the
 * user's own activity log (it changes nothing about the study, so nothing is copied). */
export async function clinicianEvent(env: Env, acc: string, request: Request, user: User | null = null): Promise<Response> {
	const body = await readJson(request);
	const action = str(body, 'action', { max: 300, required: true })!;
	const stage = body.stage;
	if (stage !== undefined && !(Number.isInteger(stage) && (stage as number) >= 1 && (stage as number) <= 5)) {
		throw new HttpError(400, 'invalid_argument', 'stage must be a whole number from 1 to 5');
	}
	await addAudit(env.DB, wsOf(env, user), acc, { actor: 'clinician', action, stage: (stage as number | undefined) ?? null, detail: body.detail ?? null });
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
		// A scanned document has no text in the EHR: its OCR text and pages come from the index.
		if (type === 'DocumentReference' && !doc.text) {
			const scan = (await scannedDocs(scanSource(env), pid)).find((d) => d.ref === ref);
			if (scan) {
				return json({ patientId: pid, ...doc, text: scanText(scan), scan: { filed: scan.filed, pages: scan.pages.map((p) => ({ n: p.n, conf: p.conf, engine: p.engine })) } });
			}
		}
		return json({ patientId: pid, ...doc });
	}
	return json({ error: 'not_found' }, 404);
}

/** GET /api/scans/:id/:n.png: one page image of a scanned document, from the index or R2. */
export async function scanPage(env: Env, id: string, n: string): Promise<Response> {
	if (!env.SCANS_URL) {
		const obj = await r2ScanPage(env.FHIR, id, n);
		if (!obj) return json({ error: 'not_found' }, 404);
		return new Response(obj.body, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=3600' } });
	}
	const r = await fetch(`${env.SCANS_URL.replace(/\/$/, '')}/pages/${id}/${n}.png`).catch(() => null);
	if (!r?.ok) return json({ error: 'not_found' }, 404);
	return new Response(r.body, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=3600' } });
}

// ------------------------------------------------------------------ the run stream

/** A finished history becomes the study's current one, and a version if its text is new. */
async function useHistory(env: Env, ws: string, acc: string, text: string, focus: string | null): Promise<void> {
	const prev = await getDraft(env.DB, ws, acc);
	const origin: Version['origin'] = focus ? 'steered' : 'hxsnap';
	const v = await addVersion(env.DB, ws, acc, text, origin, focus);
	if (prev?.text === text) return;
	await putDraft(env.DB, ws, acc, text, origin);
	await addAudit(env.DB, ws, acc, { actor: 'agent', action: focus ? `Wrote version ${v.n} of the Clinical History, steered: “${focus}”` : `Wrote version ${v.n} of the Clinical History`, stage: 4, detail: { text } });
}

async function record(env: Env, ws: string, acc: string, e: AgentEvent, focus: string | null): Promise<void> {
	if (e.event === 'step') {
		await addAudit(env.DB, ws, acc, { actor: e.data.frm, to: e.data.to, action: e.data.chip, stage: e.data.stage, detail: e.data.payload });
	} else if (e.event === 'briefing') {
		await putMarks(env.DB, ws, acc, marksOf(e.data));
	} else if (e.event === 'history_draft') {
		await useHistory(env, ws, acc, e.data.text, focus);
	} else if (e.event === 'done') {
		await addAudit(env.DB, ws, acc, { actor: 'agent', action: RUN_DONE, stage: 5 });
	} else if (e.event === 'error') {
		await addAudit(env.DB, ws, acc, { actor: 'agent', action: RUN_FAILED, stage: e.data.stage, detail: e.data });
	}
}

/** Standing preferences that apply to this order, as guidance lines. */
async function preferencesFor(env: Env, acc: string): Promise<string[]> {
	const profile = getOrder(acc)?.profile;
	return (await listPreferences(env.DB)).filter((p) => p.scope === 'all' || p.scope === profile).map((p) => p.text);
}

/**
 * Every layer of guidance for a run, in order: this study's focus, the radiologist's own style
 * and lines (when a signed-in radiologist started it), the subspecialty standards switched on for
 * this exam, and the institution's standing preferences.
 */
export async function guidanceFor(env: Env, acc: string, focus: string | null, user: User | null): Promise<{ guidance: string[]; preferences: string[] }> {
	const order = getOrder(acc);
	const [preferences, specialty, mine] = await Promise.all([
		preferencesFor(env, acc).catch(() => [] as string[]),
		order ? specialtyGuidance(env, order).catch(() => [] as string[]) : Promise.resolve([] as string[]),
		user && user.via !== 'local' ? getMine(env, user.user).then(myGuidance).catch(() => [] as string[]) : Promise.resolve([] as string[]),
	]);
	const guidance = [...(focus ? [`For this study: ${focus}`] : []), ...mine, ...specialty, ...preferences.map((p) => `Standing preference: ${p}`)];
	return { guidance, preferences };
}

/** POST /api/studies/:acc/run: stream the run's events; persist them to the audit trail as they happen.
 * `focus` (from POST /steer) steers this run; standing preferences steer every run. */
export function runStream(
	baseEnv: Env,
	ctx: ExecutionContext,
	acc: string,
	fresh: boolean,
	budgetMs?: number,
	focus: string | null = null,
	dry = false,
	user: User | null = null,
	rewrite: { from: Briefing; label: string } | null = null,
): Response {
	let env: KeyedEnv = baseEnv;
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
			// The model chosen in Settings (Claude, or the hospital's own server), and whose key pays:
			// the signed-in user's own, or the platform's for the machine itself.
			env = await withModel(await withUserModel(baseEnv, user));
			const { guidance, preferences } = await guidanceFor(env, acc, focus, user);
			const prompts = await getPrompts(env).catch(() => undefined);
			// With no key of the user's, or past the day's cap, a run can still be served from the
			// cache (it costs nothing), but calls no model.
			const noKey = !dry && !usesLocal(env) && !apiKeyFor(env);
			const cacheOnly = !dry && !usesLocal(env) && (noKey || (await checkBudget(env).then(() => false, (e) => e instanceof BudgetError)));
			// A run refused for want of a key records nothing: the study stays as it was for everyone.
			let refused = false;
			// What the run records goes to the user's own workspace, copied from the shared base
			// before its first write (store.ts); the machine's runs, and a shared workspace's, to the base.
			let ws: string | null = null;
			const place = async () => (ws ??= await writeWs(baseEnv, user, acc));
			try {
				if (!dry && !noKey) await addAudit(env.DB, await place(), acc, { actor: 'agent', action: RUN_STARTED, stage: 1, detail: { fresh, focus, preferences, rewrite: rewrite?.label } });
				summary = await runAgent(
					env,
					acc,
					async (e) => {
						events.push(e);
						write(e.event, e.data);
						if (dry) return;
						try {
							await record(env, await place(), acc, e, focus ?? rewrite?.label ?? null);
						} catch (err) {
							console.error('could not record a run event', err);
						}
					},
					{ fresh, budgetMs, guidance, noCache: dry, cacheOnly, noKey, prompts, fromBriefing: rewrite?.from },
				);
				if (!summary.cached) await addSpend(env, summary.usage, summary.model).catch((err) => console.error('could not record spend', err));
				// Evaluation runs get the run's summary (timings, token usage) as a last event.
				if (dry) write('summary', summary);
			} catch (err) {
				refused = err instanceof NoKeyError;
				const known = err instanceof EhrError || err instanceof BudgetError || err instanceof NoKeyError;
				const message = known ? err.message : 'The run could not start';
				if (!known) console.error('run failed before it started', err);
				const e: AgentEvent = { event: 'error', data: { stage: 1, message, partial: false, ...(refused ? { code: 'no_api_key' } : {}) } };
				events.push(e);
				write(e.event, e.data);
				if (!dry && !refused) await place().then((w) => record(env, w, acc, e, focus)).catch(() => {});
			} finally {
				if (!dry && !refused) {
					await place()
						.then((w) => env.RUNS.put(latestKey(w, acc), JSON.stringify({ events, summary, finishedAt: Date.now(), steering: { focus, preferences } } satisfies LatestRun)))
						.catch(() => {});
				}
				await writer.close().catch(() => {});
			}
		})(),
	);
	return new Response(readable, {
		headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform' },
	});
}

// ------------------------------------------------------------------ steering

const FOCUS_MAX = 300;

/** POST /api/studies/:acc/steer {focus}: run again with the radiologist's focus; streams like /run. */
export async function steer(env: Env, ctx: ExecutionContext, acc: string, request: Request, user: User | null = null): Promise<Response> {
	const body = await readJson(request);
	const focus = str(body, 'focus', { max: FOCUS_MAX, required: true })!.trim();
	await modelEnv(env, user); // the user's key, within their cap, before anything is recorded
	await addAudit(env.DB, await writeWs(env, user, acc), acc, { actor: 'clinician', action: `Steered the Clinical History: “${focus}”`, stage: 4, detail: { focus, by: user?.name } });
	return runStream(env, ctx, acc, false, undefined, focus, false, user);
}

/** POST /api/studies/:acc/rewrite {focus?}: the history written again from the latest run's verified
 * facts, without reading the chart again: a few seconds instead of a full run. For changes to how
 * it reads (shorter, the radiologist's own style, which applies to every run they start); a focus
 * that needs facts the briefing lacks is a steer. Checked and reviewed as a run's history is. */
export async function rewrite(env: Env, ctx: ExecutionContext, acc: string, request: Request, user: User | null = null): Promise<Response> {
	const body = await readJson(request);
	const focus = str(body, 'focus', { max: FOCUS_MAX })?.trim() || null;
	const latest = await env.RUNS.get<LatestRun>(latestKey(await readWs(env, user, acc), acc), 'json');
	const from = latest?.events.findLast((e) => e.event === 'briefing')?.data as Briefing | undefined;
	if (!from || !latest?.events.some((e) => e.event === 'history_draft')) throw new HttpError(409, 'not_ready', 'HxSnap has not read this chart yet');
	await modelEnv(env, user);
	const label = focus ?? 'in my style';
	await addAudit(env.DB, await writeWs(env, user, acc), acc, { actor: 'clinician', action: focus ? `Rewrote the Clinical History: “${focus}”` : 'Rewrote the Clinical History in my style', stage: 4, detail: { focus, by: user?.name } });
	return runStream(env, ctx, acc, true, undefined, focus, false, user, { from, label });
}

/** POST /api/studies/:acc/restore {n}: make an earlier version current again, after a rewrite the
 * radiologist did not want. No model call: the text was verified when it was written. It becomes
 * the newest version, so the interface engine sends it to the report as it sends any new one. */
export async function restore(env: Env, acc: string, request: Request, user: User | null = null): Promise<Response> {
	const body = await readJson(request);
	const n = Number(body.n);
	if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'bad_request', 'n must be a version number');
	const rws = await readWs(env, user, acc);
	const [versions, draft] = await Promise.all([listVersions(env.DB, rws, acc), getDraft(env.DB, rws, acc)]);
	const v = versions.find((x) => x.n === n);
	if (!v) throw new HttpError(404, 'not_found', `No version ${n}`);
	if (draft?.text === v.text) throw new HttpError(409, 'current', `Version ${n} is already the current history`);
	const ws = await writeWs(env, user, acc);
	const made = await addVersion(env.DB, ws, acc, v.text, 'restored', `v${n}`);
	await putDraft(env.DB, ws, acc, v.text, 'restored');
	await addAudit(env.DB, ws, acc, { actor: 'clinician', action: `Restored version ${n} of the Clinical History (now version ${made.n})`, stage: 4, detail: { text: v.text, by: user?.name } });
	return json({ draft: { text: v.text, origin: 'restored' }, version: made });
}

/** POST /api/studies/:acc/ask {question}: an answer from the latest run's verified facts. */
export async function ask(env: Env, acc: string, request: Request, user: User | null = null, fetcher?: typeof fetch): Promise<Response> {
	const body = await readJson(request);
	const question = str(body, 'question', { max: FOCUS_MAX, required: true })!.trim();
	const latest = await env.RUNS.get<LatestRun>(latestKey(await readWs(env, user, acc), acc), 'json');
	const briefing = latest?.events.findLast((e) => e.event === 'briefing')?.data as Briefing | undefined;
	if (!briefing) throw new HttpError(409, 'not_ready', 'HxSnap has not read this chart yet');
	const menv = await modelEnv(env, user);
	// A question changes nothing about the study: it goes in the user's own activity log only.
	const ws = wsOf(env, user);
	try {
		const prompts = await getPrompts(env).catch(() => undefined);
		const answer = await askChart(menv, acc, question, briefing, { fetcher, prompts, onUsage: (u) => addSpend(menv, u, menv.MODEL).catch(() => {}) });
		await addAudit(env.DB, ws, acc, { actor: 'clinician', action: `Asked the chart: “${question}”`, stage: 4, detail: answer });
		return json(answer);
	} catch (err) {
		if (err instanceof AgentError || err instanceof ClaudeError) {
			const rejected = (err as { rejected?: string[] }).rejected ?? [];
			await addAudit(env.DB, ws, acc, { actor: 'clinician', action: `Asked the chart: “${question}” (no verified answer)`, stage: 4, detail: { message: err.message, rejected } });
			throw new HttpError(502, 'no_answer', err.message);
		}
		throw err;
	}
}

// ------------------------------------------------------------------ prompt editor

/** POST /api/prompts/try {acc, key?, segments?}: the history this study's verified facts give
 * with a draft prompt (or the current one), the signed-in user's guidance included, beside the
 * current history. One model call; nothing is recorded but the spend. */
export async function tryPromptRoute(env: Env, request: Request, user: User, fetcher?: typeof fetch): Promise<Response> {
	const body = await readJson(request);
	const acc = str(body, 'acc', { max: 20, required: true })!;
	if (!getOrder(acc)) throw new HttpError(404, 'not_found', 'Unknown accession');
	if (body.segments !== undefined && user.role !== 'admin') throw new HttpError(403, 'forbidden', 'Only an administrator can try a draft prompt');
	const latest = await env.RUNS.get<LatestRun>(latestKey(await readWs(env, user, acc), acc), 'json');
	const briefing = latest?.events.findLast((e) => e.event === 'briefing')?.data as Briefing | undefined;
	if (!briefing) throw new HttpError(409, 'not_ready', 'HxSnap has not read this chart yet: open it in HxSnap first');
	const current = (latest?.events.findLast((e) => e.event === 'history_draft')?.data as { text?: string } | undefined)?.text ?? null;
	let prompts = await getPrompts(env);
	if (body.segments !== undefined) {
		const key = keyOf(str(body, 'key', { max: 20, required: true })!);
		prompts = withDraft(prompts, key, checkSegments(key, body.segments));
	}
	const { guidance } = await guidanceFor(env, acc, null, user);
	const menv = await modelEnv(env, user);
	try {
		const out = await tryHistory(menv, acc, briefing, prompts, guidance, { fetcher, onUsage: (u) => addSpend(menv, u, menv.MODEL).catch(() => {}) });
		return json({ acc, current, draft: out, guidance });
	} catch (err) {
		if (err instanceof AgentError || err instanceof ClaudeError) throw new HttpError(502, 'no_answer', err.message);
		throw err;
	}
}

/** GET /api/prompts/preview?acc=: what the model would be given for this study: the guidance
 * layers for the signed-in user, and the system prompts. */
export async function previewRoute(env: Env, acc: string, user: User): Promise<Response> {
	if (!getOrder(acc)) throw new HttpError(404, 'not_found', 'Unknown accession');
	const order = getOrder(acc)!;
	const [{ guidance }, prompts] = await Promise.all([guidanceFor(env, acc, null, user), getPrompts(env)]);
	return json({ acc, exam: order.exam, guidance, history: prompts.history, edited: !!prompts.tag });
}

// ------------------------------------------------------------------ delivery

/** POST /api/studies/:acc/delivery {text, powerscribe?, dragon?}: the interface engine reports a delivery. */
export async function delivery(env: Env, acc: string, request: Request): Promise<Response> {
	const body = await readJson(request);
	const text = str(body, 'text', { max: MAX_TEXT, required: true })!;
	const powerscribe = str(body, 'powerscribe', { max: 200 }) ?? null;
	const dragon = str(body, 'dragon', { max: 200 }) ?? null;
	// Only the interface engine on this machine reports deliveries: of the shared base's histories.
	await addDelivery(env.DB, BASE, acc, { text, powerscribe, dragon });
	await addAudit(env.DB, BASE, acc, {
		actor: 'agent',
		action: `Sent the Clinical History to the dictation system (PowerScribe: ${powerscribe ?? 'not sent'}; Dragon Copilot: ${dragon ?? 'not sent'})`,
		stage: 5,
		detail: { text },
	});
	return json({ delivery: await latestDelivery(env.DB, BASE, acc) }, 201);
}

// ------------------------------------------------------------------ preferences and feedback

export async function preferences(env: Env): Promise<Response> {
	return json({ preferences: await listPreferences(env.DB), profiles: Object.fromEntries(Object.entries(PROFILES).map(([k, p]) => [k, p.name])) });
}

/** POST /api/preferences {scope, text, by?}: scope is "all" or an exam profile key. */
export async function addPreferenceRoute(env: Env, request: Request, profiles: string[]): Promise<Response> {
	const body = await readJson(request);
	const scope = str(body, 'scope', { max: 40, required: true })!;
	if (scope !== 'all' && !profiles.includes(scope)) throw new HttpError(400, 'invalid_argument', `scope must be all or one of: ${profiles.join(', ')}`);
	const text = str(body, 'text', { max: FOCUS_MAX, required: true })!.trim();
	const by = str(body, 'by', { max: 100 })?.trim() || null;
	const id = await addPreference(env.DB, scope, text, by);
	return json({ id, preferences: await listPreferences(env.DB) }, 201);
}

export async function deletePreferenceRoute(env: Env, id: string): Promise<Response> {
	if (!(await deletePreference(env.DB, Number(id)))) return json({ error: 'not_found' }, 404);
	return json({ preferences: await listPreferences(env.DB), profiles: Object.fromEntries(Object.entries(PROFILES).map(([k, p]) => [k, p.name])) });
}

const FEEDBACK_KINDS = ['wrong', 'missing', 'good'];

/** POST /api/studies/:acc/feedback {kind, note, by?}: about the current history. */
export async function feedback(env: Env, acc: string, request: Request, user: User | null = null): Promise<Response> {
	const body = await readJson(request);
	const kind = str(body, 'kind', { max: 20, required: true })!;
	if (!FEEDBACK_KINDS.includes(kind)) throw new HttpError(400, 'invalid_argument', `kind must be one of: ${FEEDBACK_KINDS.join(', ')}`);
	const note = str(body, 'note', { max: 1000, allowEmpty: true }) ?? '';
	if (kind !== 'good' && !note.trim()) throw new HttpError(400, 'invalid_argument', 'say what was wrong or missing in note');
	const by = str(body, 'by', { max: 100 })?.trim() || null;
	const text = (await getDraft(env.DB, await readWs(env, user, acc), acc))?.text ?? '';
	const id = await addFeedback(env.DB, { acc, kind, note: note.trim(), text, by });
	await addAudit(env.DB, wsOf(env, user), acc, { actor: 'clinician', action: `Feedback on the Clinical History: ${kind}`, detail: { note, text } });
	return json({ id }, 201);
}

export async function feedbackList(env: Env): Promise<Response> {
	return json({ feedback: await listFeedback(env.DB) });
}
