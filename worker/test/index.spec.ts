import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { isAllowedOrigin } from '../src/http';

const api = (path: string, init?: RequestInit) => exports.default.fetch(`https://hxsnap-api.test${path}`, init);

describe('GET /health', () => {
	it('returns ok as JSON', async () => {
		const res = await api('/health');
		expect(res.status).toBe(200);
		expect(res.headers.get('Content-Type')).toMatch(/^application\/json/);
		expect(await res.json()).toEqual({ ok: true, service: 'hxsnap-api' });
	});

	it('rejects other methods with 405', async () => {
		const res = await api('/health', { method: 'POST' });
		expect(res.status).toBe(405);
		expect(res.headers.get('Allow')).toBe('GET');
		expect(await res.json()).toEqual({ error: 'method_not_allowed' });
	});
});

describe('unknown routes', () => {
	it('return a JSON 404', async () => {
		const res = await api('/nope');
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ error: 'not_found' });
	});
});

describe('CORS', () => {
	it('echoes the Pages origin', async () => {
		const res = await api('/health', { headers: { Origin: 'https://hxsnap.pages.dev' } });
		expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://hxsnap.pages.dev');
		expect(res.headers.get('Vary')).toContain('Origin');
	});

	it('sends no CORS header to other origins', async () => {
		const res = await api('/health', { headers: { Origin: 'https://evil.example' } });
		expect(res.status).toBe(200);
		expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
	});

	it('answers a preflight from an allowed origin', async () => {
		const res = await api('/summarize', {
			method: 'OPTIONS',
			headers: { Origin: 'http://localhost:8788', 'Access-Control-Request-Method': 'POST' },
		});
		expect(res.status).toBe(204);
		expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:8788');
		expect(res.headers.get('Access-Control-Allow-Methods')).toContain('POST');
		expect(res.headers.get('Access-Control-Allow-Headers')).toContain('Content-Type');
	});

	it('gives a preflight from another origin no CORS headers', async () => {
		const res = await api('/summarize', {
			method: 'OPTIONS',
			headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
		});
		expect(res.status).toBe(204);
		expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
		expect(res.headers.get('Access-Control-Allow-Methods')).toBeNull();
	});
});

describe('isAllowedOrigin', () => {
	it.each([
		'https://hxsnap.pages.dev',
		'https://84e49ed.hxsnap.pages.dev',
		'https://feature-x.hxsnap.pages.dev',
		'http://localhost:8788',
		'http://127.0.0.1:5173',
	])('allows %s', (origin) => {
		expect(isAllowedOrigin(origin)).toBe(true);
	});

	it.each([
		null,
		'',
		'null',
		'not a url',
		'http://hxsnap.pages.dev',
		'https://hxsnap.pages.dev.evil.example',
		'https://evilhxsnap.pages.dev',
		'https://localhost',
		'https://other.pages.dev',
	])('rejects %s', (origin) => {
		expect(isAllowedOrigin(origin)).toBe(false);
	});
});
