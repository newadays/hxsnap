/**
 * The reading room's FHIRcast 3.0 hub as a Durable Object, so the deployed API has one: the
 * prototype on hxsnap.pages.dev, its dictation page, the widget and a web PACS stay on the same
 * study wherever they run. Same interface as ehr/fhircast/hub.mjs, which the simulated EHR keeps
 * using (FHIRCAST_URL); this one serves when no FHIRCAST_URL is set.
 *
 *   POST /api/hub              subscribe (form: hub.mode, hub.channel.type=websocket, hub.topic,
 *                              hub.events, hub.lease_seconds, subscriber.name) → 202
 *                              {"hub.channel.endpoint": "wss://…/api/hub/ws/<topic>/<id>"};
 *                              or publish (JSON {timestamp, id, event}) → 202
 *   GET  /api/hub/:topic       the topic's current context
 *   GET  /api/hub/ws/:topic/:id  the subscriber's WebSocket: the confirmation, the current
 *                              context if a study is open, then each event
 *
 * One object per topic, found by name, holds its subscribers' WebSockets (hibernating between
 * events) and its current context. A topic is a reading room: the public prototype gives each
 * browser its own (public/room.js), so visitors do not drive each other's pages. No authorization
 * and no PHI: the prototype's data is synthetic, and an event carries only identifiers.
 */
import { DurableObject } from 'cloudflare:workers';
import { json } from './http';

const OPEN = /-open$/i;
const CLOSE = /-close$/i;
const TOPIC = /^[A-Za-z0-9._~-]{1,80}$/;
const MAX_EVENT_BYTES = 32_000;
const MAX_LEASE_S = 86_400;
const PENDING_MS = 60_000;
const IDLE_MS = 7 * 86_400_000; // a topic nobody has used for a week is forgotten

interface Sub {
	id: string;
	topic: string;
	events: string[];
	name: string;
	lease: number;
	until: number;
}
interface TopicState {
	context: unknown[];
	event: string;
	at: string;
	versionId: number;
}
interface HubEvent {
	'hub.topic': string;
	'hub.event': string;
	context: unknown[];
	'context.versionId'?: string;
}

/** The accession in an event's context, for logs and status. */
export function describe(context: unknown[]): string {
	const study = (context as { key?: string; resource?: { identifier?: { type?: { coding?: { code?: string }[] }; value?: string }[] } }[]).find((c) => c.key === 'study')?.resource;
	return study?.identifier?.find((i) => i.type?.coding?.some((c) => c.code === 'ACSN'))?.value ?? 'no context';
}

/** Routes /api/hub… to the topic's object. Null when the request is not for the hub. */
export async function hubRoute(request: Request, env: Env, url: URL): Promise<Response | null> {
	if (url.pathname !== '/api/hub' && !url.pathname.startsWith('/api/hub/')) return null;
	const stub = (topic: string) => env.HUB.get(env.HUB.idFromName(topic));

	const ws = /^\/api\/hub\/ws\/([^/]+)\/([0-9a-f-]{36})$/.exec(url.pathname);
	if (ws) {
		const topic = decodeURIComponent(ws[1]);
		if (!TOPIC.test(topic) || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'not_found' }, 404);
		return stub(topic).fetch(new Request(`https://hub/connect/${ws[2]}?topic=${encodeURIComponent(topic)}`, request));
	}
	if (url.pathname === '/api/hub' && request.method === 'POST') {
		const raw = await request.text();
		if (raw.length > MAX_EVENT_BYTES) return json({ error: 'An event is limited to 32 kB' }, 413);
		if ((request.headers.get('Content-Type') ?? '').includes('application/json')) {
			let body: { timestamp?: string; id?: string; event?: HubEvent };
			try {
				body = JSON.parse(raw);
			} catch {
				return json({ error: 'Invalid JSON' }, 400);
			}
			const ev = body?.event;
			if (!ev || typeof ev['hub.topic'] !== 'string' || typeof ev['hub.event'] !== 'string' || !Array.isArray(ev.context))
				return json({ error: 'An event needs hub.topic, hub.event and a context array' }, 400);
			if (!TOPIC.test(ev['hub.topic'])) return json({ error: 'hub.topic: letters, digits and . _ ~ - only, up to 80' }, 400);
			await stub(ev['hub.topic']).publish(body.timestamp ?? new Date().toISOString(), String(body.id ?? crypto.randomUUID()), ev);
			return json({}, 202);
		}
		const form = new URLSearchParams(raw);
		const topic = form.get('hub.topic') ?? '';
		const mode = form.get('hub.mode');
		if (mode !== 'subscribe' && mode !== 'unsubscribe') return json({ error: 'hub.mode must be subscribe or unsubscribe' }, 400);
		if (!TOPIC.test(topic)) return json({ error: 'hub.topic is required: letters, digits and . _ ~ - only, up to 80' }, 400);
		if (form.get('hub.channel.type') !== 'websocket') return json({ error: 'Only hub.channel.type=websocket is supported (FHIRcast 3.0)' }, 400);
		if (mode === 'unsubscribe') {
			await stub(topic).unsubscribe((form.get('hub.channel.endpoint') ?? '').split('/').pop() ?? '');
			return json({}, 202);
		}
		const events = (form.get('hub.events') ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
		if (!events.length) return json({ error: 'hub.events is required' }, 400);
		const lease = Math.min(Number(form.get('hub.lease_seconds')) || 3600, MAX_LEASE_S);
		const id = await stub(topic).subscribe(events, lease, (form.get('subscriber.name') ?? 'subscriber').slice(0, 80));
		const proto = url.protocol === 'https:' ? 'wss' : 'ws';
		return json({ 'hub.channel.endpoint': `${proto}://${url.host}/api/hub/ws/${encodeURIComponent(topic)}/${id}` }, 202);
	}
	const get = /^\/api\/hub\/([^/]+)$/.exec(url.pathname);
	if (get && request.method === 'GET') {
		const topic = decodeURIComponent(get[1]);
		if (!TOPIC.test(topic)) return json({ error: 'not_found' }, 404);
		return json(await stub(topic).current());
	}
	return json({ error: 'not_found' }, 404);
}

export class FhircastHub extends DurableObject<Env> {
	/** A new subscription, waiting a minute for its WebSocket. */
	async subscribe(events: string[], lease: number, name: string): Promise<string> {
		const id = crypto.randomUUID();
		await this.ctx.storage.put(`pending:${id}`, { events, lease, name, at: Date.now() });
		await this.ensureAlarm();
		return id;
	}

	async unsubscribe(id: string): Promise<void> {
		for (const ws of this.ctx.getWebSockets(id)) {
			const s = ws.deserializeAttachment() as Sub;
			ws.send(JSON.stringify({ 'hub.mode': 'unsubscribe', 'hub.topic': s.topic }));
			ws.close(1000, 'unsubscribed');
		}
	}

	async current(): Promise<{ 'context.type': string; 'context.versionId': string; context: unknown[] }> {
		const t = await this.ctx.storage.get<TopicState>('topic');
		return { 'context.type': t?.context?.length ? t.event.replace(OPEN, '') : '', 'context.versionId': String(t?.versionId ?? 0), context: t?.context ?? [] };
	}

	async publish(timestamp: string, id: string, ev: HubEvent): Promise<number> {
		const name = ev['hub.event'];
		const t: TopicState = (await this.ctx.storage.get<TopicState>('topic')) ?? { context: [], event: '', at: '', versionId: 0 };
		if (OPEN.test(name)) Object.assign(t, { context: ev.context, event: name, at: timestamp });
		else if (CLOSE.test(name)) Object.assign(t, { context: [], event: name, at: timestamp });
		t.versionId++;
		await this.ctx.storage.put('topic', t);
		await this.ensureAlarm();
		const event = { ...ev, 'context.versionId': String(t.versionId) };
		const msg = JSON.stringify({ timestamp, id, event });
		let n = 0;
		for (const ws of this.ctx.getWebSockets()) {
			const s = ws.deserializeAttachment() as Sub | null;
			if (!s) continue;
			if (Date.now() > s.until) {
				ws.send(JSON.stringify({ 'hub.mode': 'denied', 'hub.topic': s.topic, 'hub.reason': 'lease expired' }));
				ws.close(1000, 'lease expired');
				continue;
			}
			if (!s.events.includes(name.toLowerCase())) continue;
			ws.send(msg);
			n++;
		}
		return n;
	}

	/** The subscriber's WebSocket: confirmed, then given the open study at once if there is one. */
	async fetch(request: Request): Promise<Response> {
		const u = new URL(request.url);
		const id = u.pathname.split('/').pop() ?? '', topic = u.searchParams.get('topic') ?? '';
		const p = await this.ctx.storage.get<{ events: string[]; lease: number; name: string; at: number }>(`pending:${id}`);
		if (!p || Date.now() - p.at > PENDING_MS) return json({ error: 'not_found', message: 'Unknown or expired subscription' }, 404);
		await this.ctx.storage.delete(`pending:${id}`);
		const pair = new WebSocketPair();
		const [client, server] = [pair[0], pair[1]];
		this.ctx.acceptWebSocket(server, [id]);
		const sub: Sub = { id, topic, events: p.events, name: p.name, lease: p.lease, until: Date.now() + p.lease * 1000 };
		server.serializeAttachment(sub);
		server.send(JSON.stringify({ 'hub.mode': 'subscribe', 'hub.topic': topic, 'hub.events': p.events.join(','), 'hub.lease_seconds': p.lease }));
		const t = await this.ctx.storage.get<TopicState>('topic');
		if (t?.context?.length && p.events.includes(t.event.toLowerCase())) {
			server.send(JSON.stringify({ timestamp: t.at, id: crypto.randomUUID(), event: { 'hub.topic': topic, 'hub.event': t.event, context: t.context, 'context.versionId': String(t.versionId) } }));
		}
		return new Response(null, { status: 101, webSocket: client });
	}

	// Subscribers acknowledge events with {id, status}; nothing to do with them.
	async webSocketMessage(): Promise<void> {}

	async webSocketClose(ws: WebSocket, code: number): Promise<void> {
		try {
			ws.close(code === 1005 ? 1000 : code, 'closed');
		} catch {
			/* already closed */
		}
	}

	/** Forgets expired pending subscriptions and, after a week unused, the topic itself. */
	async alarm(): Promise<void> {
		const now = Date.now();
		const pending = await this.ctx.storage.list<{ at: number }>({ prefix: 'pending:' });
		let waiting = 0;
		for (const [k, v] of pending) {
			if (now - v.at > PENDING_MS) await this.ctx.storage.delete(k);
			else waiting++;
		}
		const t = await this.ctx.storage.get<TopicState>('topic');
		const idle = !this.ctx.getWebSockets().length && (!t || now - Date.parse(t.at || '0') > IDLE_MS);
		if (idle && !waiting) await this.ctx.storage.deleteAll();
		else await this.ctx.storage.setAlarm(now + 86_400_000);
	}

	private async ensureAlarm(): Promise<void> {
		if ((await this.ctx.storage.getAlarm()) == null) await this.ctx.storage.setAlarm(Date.now() + 86_400_000);
	}
}
