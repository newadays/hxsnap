/**
 * HxSnap API Worker.
 *
 * Routes so far:
 *   GET  /health                   liveness check
 *   POST /api/studies/:acc/run     runs the agent for one accession and streams its events as
 *                                  server-sent events; a finished run is served from cache.
 *                                  `?fresh=1` skips the cache, on localhost only.
 *
 * The other API routes (worklist, patients, drafts, approvals, audit) come with Step 4 of
 * AGENT_INSTRUCTIONS.md.
 *
 * Local dev: `npm run dev` (http://localhost:8787). Tests: `npm test`.
 */
import { runAgent } from './agent';
import { getOrder } from './config';
import { json, preflight, withCors } from './http';

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const origin = request.headers.get('Origin');
		if (request.method === 'OPTIONS') return preflight(origin);
		return withCors(await route(request, env, ctx), origin);
	},
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	const url = new URL(request.url);
	const { pathname } = url;

	if (pathname === '/health') {
		if (request.method !== 'GET') {
			return json({ error: 'method_not_allowed' }, 405, { Allow: 'GET' });
		}
		return json({ ok: true, service: 'hxsnap-api' });
	}

	const run = /^\/api\/studies\/([A-Z]{3}-\d{6})\/run$/.exec(pathname);
	if (run) {
		if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { Allow: 'POST' });
		if (!getOrder(run[1])) return json({ error: 'not_found' }, 404);
		const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
		return streamRun(env, ctx, run[1], local && url.searchParams.get('fresh') === '1');
	}

	return json({ error: 'not_found' }, 404);
}

/** Server-sent events: one `event:`/`data:` pair per agent event, in order. */
function streamRun(env: Env, ctx: ExecutionContext, acc: string, fresh: boolean): Response {
	const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
	const writer = writable.getWriter();
	const encoder = new TextEncoder();
	let open = true;
	const write = (event: string, data: unknown) => {
		if (!open) return;
		// If the client goes away, keep running so the finished run is cached.
		writer.write(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)).catch(() => (open = false));
	};
	ctx.waitUntil(
		(async () => {
			try {
				await runAgent(env, acc, (e) => write(e.event, e.data), { fresh });
			} catch (err) {
				console.error('run failed before it started', err);
				write('error', { stage: 1, message: 'The run could not start', partial: false });
			} finally {
				await writer.close().catch(() => {});
			}
		})(),
	);
	return new Response(readable, {
		headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform' },
	});
}
