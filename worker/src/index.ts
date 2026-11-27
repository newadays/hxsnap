/**
 * HxSnap API Worker.
 *
 * Routes so far:
 *   GET /health  liveness check
 *
 * The summarize, source and feedback routes are added by later cards on the
 * HxSnap development board (column 4, "API on a Cloudflare Worker").
 *
 * Local dev: `npm run dev` (http://localhost:8787). Tests: `npm test`.
 */
import { json, preflight, withCors } from './http';

export default {
	async fetch(request): Promise<Response> {
		const origin = request.headers.get('Origin');
		if (request.method === 'OPTIONS') return preflight(origin);
		return withCors(await route(request), origin);
	},
} satisfies ExportedHandler<Env>;

async function route(request: Request): Promise<Response> {
	const { pathname } = new URL(request.url);

	if (pathname === '/health') {
		if (request.method !== 'GET') {
			return json({ error: 'method_not_allowed' }, 405, { Allow: 'GET' });
		}
		return json({ ok: true, service: 'hxsnap-api' });
	}

	return json({ error: 'not_found' }, 404);
}
