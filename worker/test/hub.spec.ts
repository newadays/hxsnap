/**
 * The API's own FHIRcast hub (src/hub.ts): a subscriber is confirmed on its WebSocket, gets the
 * study already open, then each event it asked for, and nothing from another reading room.
 */
import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

const BASE = 'https://hxsnap-api.test';
const api = (path: string, init?: RequestInit) => exports.default.fetch(`${BASE}${path}`, init);

const studyCtx = (acc: string) => [{ key: 'study', resource: { resourceType: 'ImagingStudy', id: 's', identifier: [{ type: { coding: [{ code: 'ACSN' }] }, value: acc }] } }];
const publish = (topic: string, event: string, acc: string) =>
	api('/api/hub', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ timestamp: new Date().toISOString(), id: `e-${acc}`, event: { 'hub.topic': topic, 'hub.event': event, context: studyCtx(acc) } }) });

async function subscribe(topic: string, events = 'ImagingStudy-open,ImagingStudy-close') {
	const form = new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.channel.type': 'websocket', 'hub.topic': topic, 'hub.events': events, 'hub.lease_seconds': '600', 'subscriber.name': 'test' });
	const r = await api('/api/hub', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString() });
	expect(r.status).toBe(202);
	const endpoint = ((await r.json()) as Record<string, string>)['hub.channel.endpoint'];
	const res = await api(new URL(endpoint).pathname, { headers: { Upgrade: 'websocket' } });
	expect(res.status).toBe(101);
	const ws = res.webSocket!;
	const got: Record<string, unknown>[] = [];
	ws.addEventListener('message', (m) => got.push(JSON.parse(m.data as string)));
	ws.accept();
	return { endpoint, ws, got };
}

const settle = async (got: unknown[], n: number) => {
	for (let i = 0; i < 50 && got.length < n; i++) await new Promise((r) => setTimeout(r, 10));
};
const accOf = (m: Record<string, unknown>) => ((m.event as { context: { resource: { identifier: { value: string }[] } }[] }).context[0]?.resource.identifier[0].value);

describe('the FHIRcast hub', () => {
	it('confirms a subscription with a wss endpoint for the topic, then delivers events in order', async () => {
		const { endpoint, ws, got } = await subscribe('room-a');
		expect(endpoint).toMatch(/^wss:\/\/hxsnap-api\.test\/api\/hub\/ws\/room-a\/[0-9a-f-]{36}$/);
		await settle(got, 1);
		expect(got[0]).toMatchObject({ 'hub.mode': 'subscribe', 'hub.topic': 'room-a' });
		expect((await publish('room-a', 'ImagingStudy-open', 'ACC-833101')).status).toBe(202);
		expect((await publish('room-a', 'ImagingStudy-close', 'ACC-833101')).status).toBe(202);
		await settle(got, 3);
		expect(got.slice(1).map((m) => (m.event as Record<string, string>)['hub.event'])).toEqual(['ImagingStudy-open', 'ImagingStudy-close']);
		expect(got.slice(1).map((m) => (m.event as Record<string, string>)['context.versionId'])).toEqual(['1', '2']);
		ws.close();
	});

	it('gives a subscriber that joins mid-session the study already open, and the current context', async () => {
		await publish('room-b', 'ImagingStudy-open', 'ACC-833141');
		const { ws, got } = await subscribe('room-b');
		await settle(got, 2);
		expect(accOf(got[1])).toBe('ACC-833141');
		const cur = (await (await api('/api/hub/room-b')).json()) as { 'context.type': string; context: unknown[] };
		expect(cur['context.type']).toBe('ImagingStudy');
		expect(cur.context).toHaveLength(1);
		ws.close();
	});

	it('keeps reading rooms apart and sends only the events asked for', async () => {
		const a = await subscribe('room-c', 'DiagnosticReport-open');
		await publish('room-d', 'DiagnosticReport-open', 'ACC-833102');
		await publish('room-c', 'ImagingStudy-open', 'ACC-833103');
		await publish('room-c', 'DiagnosticReport-open', 'ACC-833104');
		await settle(a.got, 2);
		await new Promise((r) => setTimeout(r, 50));
		expect(a.got.slice(1).map(accOf)).toEqual(['ACC-833104']);
		a.ws.close();
	});

	it('refuses bad requests and an unknown channel', async () => {
		const bad = (body: string, type = 'application/x-www-form-urlencoded') => api('/api/hub', { method: 'POST', headers: { 'Content-Type': type }, body }).then((r) => r.status);
		expect(await bad('hub.mode=subscribe&hub.channel.type=websocket&hub.events=x')).toBe(400); // no topic
		expect(await bad('hub.mode=subscribe&hub.channel.type=webhook&hub.topic=t&hub.events=x')).toBe(400);
		expect(await bad(JSON.stringify({ event: { 'hub.topic': 'bad topic!', 'hub.event': 'x', context: [] } }), 'application/json')).toBe(400);
		expect(await bad('{', 'application/json')).toBe(400);
		const r = await api('/api/hub/ws/room-a/00000000-0000-4000-8000-000000000000', { headers: { Upgrade: 'websocket' } });
		expect(r.status).toBe(404);
	});

	it('answers the public page across origins', async () => {
		const r = await api('/api/hub/room-e', { headers: { Origin: 'https://hxsnap.pages.dev' } });
		expect(r.headers.get('Access-Control-Allow-Origin')).toBe('https://hxsnap.pages.dev');
	});
});
