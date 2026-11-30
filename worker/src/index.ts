/**
 * HxSnap API Worker. All routes answer JSON (the run route streams server-sent events) and
 * send CORS headers for the Pages site and localhost.
 *
 *   GET  /health                        liveness check
 *   GET  /api/worklist                  orders with a patient summary and status
 *   GET  /api/patients/:id              the Patient-section record (data.js patients[] shape)
 *   POST /api/studies/:acc/run          run the agent and stream its events; `?fresh=1` skips
 *                                       the cache, on localhost only
 *   GET  /api/studies/:acc              latest briefing, drafted history, draft, approval, stages
 *   PUT  /api/studies/:acc/draft        {text, reason?} save the Clinical History field
 *   PUT  /api/studies/:acc/report       {findings?, impression?, reason?} save the dictated fields
 *   POST /api/studies/:acc/approve      {by, text} approve it
 *   GET  /api/studies/:acc/audit        the audit trail, newest first
 *   POST /api/studies/:acc/events       {action, detail?, stage?} a clinician event from the UI
 *   GET  /api/sources/:type/:id         one source record for the drawer (`?patient=` optional)
 *   GET  /api/interface/inbox           what the simulated PowerScribe and Dragon Copilot ends
 *                                       received from the interface engine (INTERFACE_URL only)
 *
 * With FHIR_BASE_URL set (the simulated EHR, ehr/README.md), records and the day's orders come
 * from that FHIR server instead of R2 and the exported demo orders, and GET /data.js serves the
 * page's data for those orders (the page itself is served alongside, as static assets).
 *
 * Local dev: `npx wrangler dev < /dev/null` (http://localhost:8787). Tests: `npm test`.
 */
import { approve, audit, clinicianEvent, HttpError, patient, runStream, saveDraft, saveReport, source, study, worklist } from './api';
import { getOrder } from './config';
import { EhrError } from './ehr';
import { fhirServer, pageData, syncOrders } from './fhirserver';
import { json, preflight, withCors } from './http';

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const origin = request.headers.get('Origin');
		if (request.method === 'OPTIONS') return preflight(origin);
		let res: Response;
		try {
			res = await route(request, env, ctx);
		} catch (err) {
			if (err instanceof HttpError) res = json({ error: err.code, message: err.message }, err.status);
			else if (err instanceof EhrError) res = json({ error: err.code, message: err.message }, err.code === 'not_found' ? 404 : 400);
			else {
				console.error('unhandled error', err);
				res = json({ error: 'internal_error' }, 500);
			}
		}
		return withCors(res, origin);
	},
} satisfies ExportedHandler<Env>;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ACC = '[A-Z]{3}-\\d{6}';

type Handler = (request: Request, env: Env, ctx: ExecutionContext, params: string[], url: URL) => Promise<Response> | Response;
const ROUTES: [RegExp, Record<string, Handler>][] = [
	[/^\/health$/, { GET: () => json({ ok: true, service: 'hxsnap-api' }) }],
	[/^\/api\/worklist$/, { GET: (_r, env) => worklist(env) }],
	[new RegExp(`^/api/patients/(${UUID})$`), { GET: (_r, env, _c, [id]) => patient(env, id) }],
	[
		new RegExp(`^/api/studies/(${ACC})/run$`),
		{
			POST: (_r, env, ctx, [acc], url) => {
				const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
				return runStream(env, ctx, acc, local && url.searchParams.get('fresh') === '1');
			},
		},
	],
	[new RegExp(`^/api/studies/(${ACC})$`), { GET: (_r, env, _c, [acc]) => study(env, acc) }],
	[new RegExp(`^/api/studies/(${ACC})/draft$`), { PUT: (r, env, _c, [acc]) => saveDraft(env, acc, r) }],
	[new RegExp(`^/api/studies/(${ACC})/report$`), { PUT: (r, env, _c, [acc]) => saveReport(env, acc, r) }],
	[new RegExp(`^/api/studies/(${ACC})/approve$`), { POST: (r, env, _c, [acc]) => approve(env, acc, r) }],
	[new RegExp(`^/api/studies/(${ACC})/audit$`), { GET: (_r, env, _c, [acc]) => audit(env, acc) }],
	[new RegExp(`^/api/studies/(${ACC})/events$`), { POST: (r, env, _c, [acc]) => clinicianEvent(env, acc, r) }],
	[/^\/api\/sources\/([A-Za-z]+)\/([0-9a-f-]{36})$/, { GET: (_r, env, _c, [type, id], url) => source(env, type, id, url.searchParams.get('patient')) }],
];

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	const url = new URL(request.url);
	if (env.FHIR_BASE_URL) {
		const server = fhirServer(env.FHIR_BASE_URL);
		env = { ...env, FHIR: server.asBucket() };
		await syncOrders(server);
		if (url.pathname === '/api/interface/inbox' && request.method === 'GET') return interfaceInbox(env);
		if (url.pathname === '/data.js' && request.method === 'GET') {
			return new Response(await pageData(server), { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' } });
		}
	}
	for (const [pattern, methods] of ROUTES) {
		const m = pattern.exec(url.pathname);
		if (!m) continue;
		const params = m.slice(1);
		if (url.pathname.startsWith('/api/studies/') && !getOrder(params[0])) return json({ error: 'not_found' }, 404);
		const handler = methods[request.method];
		if (!handler) return json({ error: 'method_not_allowed' }, 405, { Allow: Object.keys(methods).join(', ') });
		return handler(request, env, ctx, params, url);
	}
	return json({ error: 'not_found' }, 404);
}

/** The simulated far ends of ehr/interface/engine.mjs, for the simulated dictation page. */
async function interfaceInbox(env: Env): Promise<Response> {
	if (!env.INTERFACE_URL) return json({ error: { code: 'not_found', message: 'No interface engine is configured' } }, 404);
	try {
		const r = await fetch(`${env.INTERFACE_URL.replace(/\/$/, '')}/inbox`);
		return json(await r.json(), r.ok ? 200 : 502);
	} catch {
		return json({ error: { code: 'unavailable', message: 'The interface engine is not running' } }, 503);
	}
}
