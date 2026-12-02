/**
 * HTTP helpers shared by every route: JSON responses and CORS.
 *
 * The frontend is served by Cloudflare Pages (hxsnap.pages.dev), a different
 * origin from this Worker, so browser calls need CORS headers.
 */

const PAGES_HOST = 'hxsnap.pages.dev';

/**
 * Origins a browser may call the API from: the Pages site, its preview
 * deployments (<hash or branch>.hxsnap.pages.dev), and localhost for dev.
 */
export function isAllowedOrigin(origin: string | null): boolean {
	if (!origin) return false;
	let url: URL;
	try {
		url = new URL(origin);
	} catch {
		return false;
	}
	const host = url.hostname;
	if (url.protocol === 'https:') {
		return host === PAGES_HOST || host.endsWith('.' + PAGES_HOST);
	}
	if (url.protocol === 'http:') {
		return host === 'localhost' || host === '127.0.0.1';
	}
	return false;
}

export function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
	const res = new Response(JSON.stringify(data), { status, headers });
	res.headers.set('Content-Type', 'application/json; charset=utf-8');
	return res;
}

/** Adds CORS headers for an allowed origin. Others get none, so the browser blocks them. */
export function withCors(response: Response, origin: string | null): Response {
	const res = new Response(response.body, response);
	res.headers.append('Vary', 'Origin');
	if (origin && isAllowedOrigin(origin)) {
		res.headers.set('Access-Control-Allow-Origin', origin);
	}
	return res;
}

/** Answers a CORS preflight (OPTIONS) request. */
export function preflight(origin: string | null): Response {
	const res = new Response(null, { status: 204 });
	if (origin && isAllowedOrigin(origin)) {
		res.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
		res.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
		res.headers.set('Access-Control-Max-Age', '86400');
	}
	return withCors(res, origin);
}
