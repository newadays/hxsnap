/**
 * HxSnap API Worker. All routes answer JSON (the run route streams server-sent events) and
 * send CORS headers for the Pages site and localhost.
 *
 *   GET  /health                        liveness check
 *   GET  /api/worklist                  orders with a patient summary and status
 *   GET  /api/patients/:id              the Patient-section record (data.js patients[] shape)
 *   POST /api/studies/:acc/run          run the agent and stream its events; `?fresh=1` skips
 *                                       the cache, on localhost only; `?dry=1` (evaluation, also
 *                                       localhost only) records nothing, `&focus=` steers it
 *   GET  /api/studies/:acc              latest briefing, history, versions, delivery, stages
 *   POST /api/studies/:acc/steer        {focus} run again steered by the radiologist; streams like run
 *   POST /api/studies/:acc/rewrite      {focus?} the history again from the last run's verified facts
 *                                       (shorter, my style): no chart reading; streams like run
 *   POST /api/studies/:acc/restore      {n} make version n current again (no model call)
 *   POST /api/studies/:acc/ask          {question} an answer from the run's verified facts
 *   POST /api/studies/:acc/delivery     {text, powerscribe?, dragon?} from the interface engine (localhost)
 *   POST /api/studies/:acc/feedback     {kind: wrong|missing|good, note, by?} about the current history
 *   GET  /api/feedback                  all feedback, newest first
 *   GET  /api/preferences               standing preferences; POST {scope, text, by?}; DELETE /:id
 *   GET  /api/studies/:acc/audit        the audit trail, newest first
 *   POST /api/studies/:acc/events       {action, detail?, stage?} a clinician event from the UI
 *   GET  /api/sources/:type/:id         one source record for the drawer (`?patient=` optional)
 *   GET  /api/settings                  which model runs (Claude or local), suggested local models; PUT to choose
 *   POST /api/settings/test             {baseUrl, model?} a local server's models and measured speed
 *   GET  /api/scans/:id/:n.png          a scanned document's page image (the index, or R2)
 *   GET  /api/budget                    today's model spend and the daily cap (DAILY_BUDGET_USD)
 *   GET  /api/demo/scenarios            the test patients a demo order can be placed for
 *   POST /api/demo/order                {key} order one now (simulated EHR or localhost; budget)
 *   GET  /api/interface/inbox           what the simulated PowerScribe and Dragon Copilot ends
 *                                       received from the interface engine (INTERFACE_URL only)
 *   *    /api/hub...                    the FHIRcast hub, WebSockets included: the simulated EHR's
 *                                       (FHIRCAST_URL) or the API's own (src/hub.ts)
 *   GET  /launch?accession=            URL launch from a PACS: opens that study in HxSnap
 *
 * Sign-in (src/auth.ts): every /api route but /api/auth/* needs a session (Bearer token) except
 * from localhost (the interface engine). /api/auth/login, /logout, /me, /config; single sign-on
 * /api/auth/sso/start, /callback, /redeem; the simulated identity provider /api/auth/idp/*.
 * Administrators only: PUT /api/settings, POST /api/settings/test, preferences and prompt edits.
 *   GET  /api/me/settings               the signed-in radiologist's settings; PUT to save
 *   GET  /api/me/connections            their model connections (Anthropic, OpenAI; keys' last 4
 *                                       only), the one runs use, spend; PUT /:provider {key, use?}
 *                                       checks and saves one, DELETE removes it; GET /:provider/models,
 *                                       PUT /:provider/model {model}; PUT /active {provider}
 *   PUT  /api/me/cap                    {usd} their own daily cap (src/keys.ts)
 *   GET  /api/me/onboarding             what they have done of getting started; PUT {step: true}
 *                                       marks steps (src/onboarding.ts)
 *   GET  /api/specialties               subspecialty guidance and questions; PUT /:key (any radiologist)
 *   GET  /api/prompts                   the system prompts as rule cards; PUT /:key, POST
 *                                       /:key/reset, /:key/revert {id} (admin); GET /:key/versions
 *   POST /api/prompts/try               {acc, key?, segments?} a history from a draft prompt
 *   GET  /api/prompts/preview?acc=      the guidance layers and History prompt for a study
 *
 * With FHIR_BASE_URL set (the simulated EHR, ehr/README.md), records and the day's orders come
 * from that FHIR server instead of R2 and the exported demo orders, and GET /data.js serves the
 * page's data for those orders (the page itself is served alongside, as static assets).
 * Without it, R2 may hold the public demo's cohort exported from that EHR (src/demo.ts): its
 * orders replace the built-in ones, GET /data.js serves them, and scanned documents and their
 * page images come from R2.
 *
 * Local dev: `npx wrangler dev < /dev/null` (http://localhost:8787). Tests: `npm test`.
 */
import { authenticate, authRoute, requireAdmin, type User } from './auth';
import { hubRoute } from './hub';
import {
	addPreferenceRoute,
	ask,
	audit,
	clinicianEvent,
	deletePreferenceRoute,
	delivery,
	feedback,
	feedbackList,
	HttpError,
	patient,
	preferences,
	readJson,
	runStream,
	scanPage,
	source,
	previewRoute,
	steer,
	rewrite,
	restore,
	str,
	tryPromptRoute,
	study,
	worklist,
} from './api';
import { getOrder, PROFILES } from './config';
import { EhrError } from './ehr';
import { fhirServer, pageData, syncOrders } from './fhirserver';
import { demoCohort, demoPageData, syncDemoOrders } from './demo';
import { json, preflight, withCors } from './http';
import { promptsRoute, resetPromptRoute, revertPromptRoute, savePromptRoute, versionsRoute } from './promptstore';
import { capRoute, connectionsRoute, deleteConnectionRoute, modelsRoute, saveConnectionRoute, setModelRoute, useConnectionRoute } from './keys';
import { onboardingRoute, saveOnboardingRoute } from './onboarding';
import { saveSettingsRoute, settingsRoute, testSettingsRoute } from './settings';
import { getSpecialties, mineRoute, saveMineRoute, saveSpecialty } from './specialties';
import { budget, BudgetError, checkBudget, NoKeyError } from './spend';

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
			else if (err instanceof BudgetError) res = json({ error: 'budget', message: err.message }, 429);
			else if (err instanceof NoKeyError) res = json({ error: err.code, message: err.message }, 403);
			else {
				console.error('unhandled error', err);
				res = json({ error: 'internal_error' }, 500);
			}
		}
		// A WebSocket upgrade passes as it is (CORS does not apply to it).
		return res.status === 101 ? res : withCors(res, origin);
	},
} satisfies ExportedHandler<Env>;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ACC = '[A-Z]{3}-\\d{6}';

type Handler = (request: Request, env: Env, ctx: ExecutionContext, params: string[], url: URL, user: User) => Promise<Response> | Response;
const ROUTES: [RegExp, Record<string, Handler>][] = [
	[/^\/health$/, { GET: () => json({ ok: true, service: 'hxsnap-api' }) }],
	[/^\/api\/worklist$/, { GET: (_r, env, _c, _m, _u, user) => worklist(env, user) }],
	[new RegExp(`^/api/patients/(${UUID})$`), { GET: (_r, env, _c, [id]) => patient(env, id) }],
	[
		new RegExp(`^/api/studies/(${ACC})/run$`),
		{
			POST: (_r, env, ctx, [acc], url, user) => {
				// Local only: ?fresh=1 skips the cache; ?dry=1 (evaluation) also records nothing:
				// no audit, no version, nothing for the interface engine to send. ?focus= steers it.
				const local = isLocal(url);
				const dry = local && url.searchParams.get('dry') === '1';
				const focus = dry ? (url.searchParams.get('focus')?.slice(0, 300) ?? null) : null;
				return runStream(env, ctx, acc, dry || (local && url.searchParams.get('fresh') === '1'), undefined, focus, dry, user);
			},
		},
	],
	[new RegExp(`^/api/studies/(${ACC})$`), { GET: (_r, env, _c, [acc], _u, user) => study(env, acc, user) }],
	[new RegExp(`^/api/studies/(${ACC})/steer$`), { POST: (r, env, ctx, [acc], _u, user) => steer(env, ctx, acc, r, user) }],
	[new RegExp(`^/api/studies/(${ACC})/rewrite$`), { POST: (r, env, ctx, [acc], _u, user) => rewrite(env, ctx, acc, r, user) }],
	[new RegExp(`^/api/studies/(${ACC})/restore$`), { POST: (r, env, _c, [acc], _u, user) => restore(env, acc, r, user) }],
	[new RegExp(`^/api/studies/(${ACC})/ask$`), { POST: (r, env, _c, [acc], _u, user) => ask(env, acc, r, user) }],
	[new RegExp(`^/api/studies/(${ACC})/delivery$`), { POST: (r, env, _c, [acc], url) => (localOnly(url), delivery(env, acc, r)) }],
	[new RegExp(`^/api/studies/(${ACC})/feedback$`), { POST: (r, env, _c, [acc], _u, user) => feedback(env, acc, r, user) }],
	[/^\/api\/feedback$/, { GET: (_r, env) => feedbackList(env) }],
	[/^\/api\/budget$/, { GET: async (_r, env) => json(await budget(env)) }],
	[/^\/api\/demo\/scenarios$/, { GET: (r, env) => demoOrders(env, r, false) }],
	[/^\/api\/demo\/order$/, { POST: (r, env) => demoOrders(env, r, true) }],
	// Standing preferences steer every run for everyone: the institution's, set by an administrator.
	[/^\/api\/preferences$/, { GET: (_r, env) => preferences(env), POST: (r, env, _c, _m, _u, user) => (requireAdmin(user), addPreferenceRoute(env, r, Object.keys(PROFILES))) }],
	[/^\/api\/preferences\/(\d+)$/, { DELETE: (_r, env, _c, [id], _u, user) => (requireAdmin(user), deletePreferenceRoute(env, id)) }],
	[new RegExp(`^/api/studies/(${ACC})/audit$`), { GET: (_r, env, _c, [acc], _u, user) => audit(env, acc, user) }],
	[new RegExp(`^/api/studies/(${ACC})/events$`), { POST: (r, env, _c, [acc], _u, user) => clinicianEvent(env, acc, r, user) }],
	[/^\/api\/sources\/([A-Za-z]+)\/([0-9a-f-]{36})$/, { GET: (_r, env, _c, [type, id], url) => source(env, type, id, url.searchParams.get('patient')) }],
	[/^\/api\/settings$/, { GET: (_r, env) => settingsRoute(env), PUT: (r, env, _c, _m, _u, user) => (requireAdmin(user), saveSettingsRoute(env, r)) }],
	[/^\/api\/settings\/test$/, { POST: (r, env, _c, _m, _u, user) => (requireAdmin(user), testSettingsRoute(env, r)) }],
	[/^\/api\/me\/settings$/, { GET: (_r, env, _c, _m, _u, user) => mineRoute(env, user), PUT: (r, env, _c, _m, _u, user) => saveMineRoute(env, r, user) }],
	// The signed-in user's own Claude API key (src/keys.ts): it pays for their model calls.
	[/^\/api\/me\/connections$/, { GET: (_r, env, _c, _m, _u, user) => connectionsRoute(env, user) }],
	[/^\/api\/me\/connections\/active$/, { PUT: (r, env, _c, _m, _u, user) => useConnectionRoute(env, r, user) }],
	[
		/^\/api\/me\/connections\/(anthropic|openai)$/,
		{ PUT: (r, env, _c, [p], _u, user) => saveConnectionRoute(env, p, r, user), DELETE: (_r, env, _c, [p], _u, user) => deleteConnectionRoute(env, p, user) },
	],
	[/^\/api\/me\/connections\/(anthropic|openai)\/models$/, { GET: (_r, env, _c, [p], _u, user) => modelsRoute(env, p, user) }],
	[/^\/api\/me\/connections\/(anthropic|openai)\/model$/, { PUT: (r, env, _c, [p], _u, user) => setModelRoute(env, p, r, user) }],
	[/^\/api\/me\/cap$/, { PUT: (r, env, _c, _m, _u, user) => capRoute(env, r, user) }],
	// Getting started: the welcome tour and the home page's checklist (src/onboarding.ts).
	[/^\/api\/me\/onboarding$/, { GET: (_r, env, _c, _m, _u, user) => onboardingRoute(env, user), PUT: (r, env, _c, _m, _u, user) => saveOnboardingRoute(env, r, user) }],
	[/^\/api\/specialties$/, { GET: async (_r, env) => json({ specialties: await getSpecialties(env) }) }],
	[/^\/api\/specialties\/([a-z]+)$/, { PUT: (r, env, _c, [key], _u, user) => saveSpecialty(env, key, r, user) }],
	[/^\/api\/prompts$/, { GET: (_r, env) => promptsRoute(env) }],
	[/^\/api\/prompts\/try$/, { POST: (r, env, _c, _m, _u, user) => tryPromptRoute(env, r, user) }],
	[/^\/api\/prompts\/preview$/, { GET: (_r, env, _c, _m, url, user) => previewRoute(env, url.searchParams.get('acc') ?? '', user) }],
	[/^\/api\/prompts\/(agent|history|review|ask)$/, { PUT: (r, env, _c, [key], _u, user) => savePromptRoute(env, key, r, requireAdmin(user)) }],
	[/^\/api\/prompts\/(agent|history|review|ask)\/versions$/, { GET: (_r, env, _c, [key]) => versionsRoute(env, key) }],
	[/^\/api\/prompts\/(agent|history|review|ask)\/reset$/, { POST: (_r, env, _c, [key], _u, user) => resetPromptRoute(env, key, requireAdmin(user)) }],
	[/^\/api\/prompts\/(agent|history|review|ask)\/revert$/, { POST: (r, env, _c, [key], _u, user) => revertPromptRoute(env, key, r, requireAdmin(user)) }],
	[/^\/api\/scans\/([0-9a-f-]{36})\/(\d{1,3})\.png$/, { GET: (_r, env, _c, [id, n]) => scanPage(env, id, n) }],
];

const isLocal = (url: URL) => url.hostname === 'localhost' || url.hostname === '127.0.0.1';

/** Delivery reports come from the interface engine on the same machine. */
function localOnly(url: URL): void {
	if (!isLocal(url)) throw new HttpError(403, 'forbidden', 'Only the interface engine on this machine reports deliveries');
}

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	const url = new URL(request.url);
	const auth = await authRoute(request, env, url);
	if (auth) return auth;
	// Throws 401 for an /api route without a session (src/auth.ts).
	const user = await authenticate(request, env, url);
	if (env.FHIR_BASE_URL) {
		const server = fhirServer(env.FHIR_BASE_URL);
		env = { ...env, FHIR: server.asBucket() };
		await syncOrders(server);
		if (url.pathname === '/api/interface/inbox' && request.method === 'GET') return interfaceInbox(env);
		if (url.pathname === '/api/hub' || url.pathname.startsWith('/api/hub/')) return fhircastHub(request, env, url);
		if (url.pathname === '/data.js' && request.method === 'GET') {
			return new Response(await pageData(server), { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' } });
		}
	} else {
		// The public demo: the cohort exported from the simulated EHR, when R2 has it (src/demo.ts).
		await syncDemoOrders(env.FHIR);
		if (url.pathname === '/data.js' && request.method === 'GET') {
			if (!demoCohort()) return json({ error: 'not_found' }, 404);
			return new Response(await demoPageData(env.FHIR), { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=60' } });
		}
	}
	// Without the simulated EHR's hub, the API's own (a Durable Object per reading room).
	const hub = await hubRoute(request, env, url);
	if (hub) return hub;
	if (url.pathname === '/launch' && request.method === 'GET') return launch(url);
	for (const [pattern, methods] of ROUTES) {
		const m = pattern.exec(url.pathname);
		if (!m) continue;
		const params = m.slice(1);
		if (url.pathname.startsWith('/api/studies/') && !getOrder(params[0])) return json({ error: 'not_found' }, 404);
		const handler = methods[request.method];
		if (!handler) return json({ error: 'method_not_allowed' }, 405, { Allow: Object.keys(methods).join(', ') });
		return handler(request, env, ctx, params, url, user!);
	}
	return json({ error: 'not_found' }, 404);
}

/** Demo orders through the interface engine: the list of test patients, or a new order for one.
 * Placing one starts a run (the engine reads new orders), so it is refused past the day's budget. */
async function demoOrders(env: Env, request: Request, place: boolean): Promise<Response> {
	if (!env.INTERFACE_URL) return json({ error: 'not_found', message: 'Demo orders need the simulated EHR' }, 404);
	if (place) await checkBudget(env);
	try {
		const base = env.INTERFACE_URL.replace(/\/$/, '');
		const r = place
			? await fetch(`${base}/demo-order`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: str(await readJson(request), 'key', { max: 80, required: true }) }) })
			: await fetch(`${base}/scenarios`);
		return json(await r.json(), r.status);
	} catch (err) {
		if (err instanceof HttpError) throw err;
		return json({ error: 'unavailable', message: 'The interface engine is not running' }, 503);
	}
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

/** The simulated reading room's FHIRcast hub (ehr/fhircast/hub.mjs) on this machine. Requests and
 * the subscriber WebSockets pass through, so the browser needs no other port. */
async function fhircastHub(request: Request, env: Env, url: URL): Promise<Response> {
	if (!env.FHIRCAST_URL) return json({ error: 'not_found', message: 'No FHIRcast hub is configured' }, 404);
	const target = env.FHIRCAST_URL.replace(/\/$/, '') + url.pathname + url.search;
	const headers = new Headers(request.headers);
	if (!headers.has('X-Forwarded-Host')) headers.set('X-Forwarded-Host', url.host);
	headers.set('X-Forwarded-Proto', request.headers.get('X-Forwarded-Proto') ?? url.protocol.replace(':', ''));
	try {
		return await fetch(target, { method: request.method, headers, body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body });
	} catch {
		return json({ error: 'unavailable', message: 'The FHIRcast hub is not running' }, 503);
	}
}

/** URL launch, the fallback where a PACS has no FHIRcast: the PACS admin adds a button or menu
 * item that opens /launch?accession={AccessionNumber}. An unknown accession opens the worklist. */
function launch(url: URL): Response {
	const acc = (url.searchParams.get('accession') ?? url.searchParams.get('acc') ?? '').trim().toUpperCase();
	const known = /^[A-Z]{3}-\d{6}$/.test(acc) && getOrder(acc);
	const to = known ? `/#reading-${acc}` : `/${acc ? `?notfound=${encodeURIComponent(acc)}` : ''}#reading`;
	return new Response(null, { status: 302, headers: { Location: to, 'Cache-Control': 'no-store' } });
}

export { FhircastHub } from './hub';
