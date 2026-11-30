#!/usr/bin/env node
/**
 * A small FHIRcast 3.0 hub for the simulated reading room (Node, no packages).
 *
 * FHIRcast keeps reading-room apps on the same patient and study: a driving app (PACS, worklist
 * or reporting system) publishes events such as DiagnosticReport-open to a hub, and subscribed
 * apps (HxSnap) follow. Spec: https://fhircast.hl7.org (3.0.0); radiology use: IHE IRA.
 *
 *   POST /api/hub                 subscribe (form-encoded: hub.mode=subscribe, hub.channel.type=
 *                                 websocket, hub.topic, hub.events, hub.lease_seconds,
 *                                 subscriber.name) → 202 {"hub.channel.endpoint": ".../ws/<id>"}
 *                                 or publish an event (JSON: {timestamp, id, event: {hub.topic,
 *                                 hub.event, context}}) → 202, sent to every subscriber
 *   GET  /api/hub/:topic          the topic's current context (FHIRcast "get current context")
 *   GET  /api/hub/ws/:id          the subscriber's WebSocket: it first gets the subscription's
 *                                 confirmation, then each event; it answers {id, status}
 *   GET  /api/hub/status          topics, current context and subscribers, for the demo
 *
 * Only what the demo needs: no authorization (it listens on 127.0.0.1, behind HxSnap's API and
 * the reverse proxy's login), no content sharing (DiagnosticReport-update), no webhooks
 * (FHIRcast 3.0 dropped them). Events for a topic are kept in order with a context version.
 *
 *   node ehr/fhircast/hub.mjs            FHIRCAST_PORT (default 8792)
 */
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

const PORT = Number(process.env.FHIRCAST_PORT || 8792);
const OPEN = /-open$/i, CLOSE = /-close$/i;
const log = (...a) => console.log(new Date().toISOString(), ...a);

const pending = new Map(); // channel id → subscription waiting for its WebSocket
const subs = new Map(); // channel id → {topic, events, name, socket, until}
const topics = new Map(); // topic → {context, event, versionId, at}

// ------------------------------------------------------------------ minimal WebSocket (RFC 6455)

function accept(req, socket) {
	const key = req.headers['sec-websocket-key'];
	const hash = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
	socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${hash}\r\n\r\n`);
	const ws = { socket, open: true, onmessage: () => {}, onclose: () => {} };
	ws.send = (text) => {
		if (!ws.open) return;
		const data = Buffer.from(text);
		const head = data.length < 126 ? Buffer.from([0x81, data.length])
			: data.length < 65536 ? Buffer.from([0x81, 126, data.length >> 8, data.length & 255])
			: Buffer.concat([Buffer.from([0x81, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(data.length)); return b; })()]);
		socket.write(Buffer.concat([head, data]));
	};
	const close = () => { if (ws.open) { ws.open = false; ws.onclose(); socket.destroy(); } };
	let buf = Buffer.alloc(0);
	socket.on('data', (chunk) => {
		buf = Buffer.concat([buf, chunk]);
		for (;;) {
			if (buf.length < 2) return;
			const op = buf[0] & 15, masked = buf[1] & 128;
			let len = buf[1] & 127, at = 2;
			if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
			else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); at = 10; }
			const need = at + (masked ? 4 : 0) + len;
			if (buf.length < need) return;
			let payload = buf.subarray(at + (masked ? 4 : 0), need);
			if (masked) { const m = buf.subarray(at, at + 4); payload = Buffer.from(payload.map((b, i) => b ^ m[i % 4])); }
			buf = buf.subarray(need);
			if (op === 8) return close();
			if (op === 9) socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload])); // pong
			if (op === 1) ws.onmessage(payload.toString());
		}
	});
	socket.on('close', close);
	socket.on('error', close);
	return ws;
}

// ------------------------------------------------------------------ hub

function deliver(topic, message) {
	let n = 0;
	for (const s of subs.values()) {
		if (s.topic !== topic || !s.socket?.open) continue;
		if (message.event && !s.events.includes(message.event['hub.event'].toLowerCase())) continue;
		s.socket.send(JSON.stringify(message));
		n++;
	}
	return n;
}

function publish(body) {
	const ev = body?.event;
	const topic = ev?.['hub.topic'], name = ev?.['hub.event'];
	if (!topic || !name || !Array.isArray(ev.context)) return { status: 400, error: 'An event needs hub.topic, hub.event and a context array' };
	const t = topics.get(topic) || { versionId: 0 };
	if (OPEN.test(name)) Object.assign(t, { context: ev.context, event: name, at: body.timestamp || new Date().toISOString() });
	else if (CLOSE.test(name)) Object.assign(t, { context: [], event: name, at: body.timestamp || new Date().toISOString() });
	t.versionId++;
	ev['context.versionId'] = String(t.versionId);
	topics.set(topic, t);
	const msg = { timestamp: body.timestamp || new Date().toISOString(), id: body.id || randomUUID(), event: ev };
	const n = deliver(topic, msg);
	log(`${topic}: ${name} (${describe(ev.context)}) → ${n} subscriber${n === 1 ? '' : 's'}`);
	return { status: 202 };
}

function describe(context) {
	const study = context.find((c) => c.key === 'study')?.resource;
	const acc = study?.identifier?.find((i) => i.type?.coding?.some((c) => c.code === 'ACSN'))?.value;
	return acc || context.map((c) => c.key).join(', ') || 'no context';
}

function subscribe(form, origin) {
	const mode = form.get('hub.mode'), topic = form.get('hub.topic');
	if (mode !== 'subscribe' && mode !== 'unsubscribe') return { status: 400, error: 'hub.mode must be subscribe or unsubscribe' };
	if (!topic) return { status: 400, error: 'hub.topic is required' };
	if (form.get('hub.channel.type') !== 'websocket') return { status: 400, error: 'Only hub.channel.type=websocket is supported (FHIRcast 3.0)' };
	if (mode === 'unsubscribe') {
		const id = (form.get('hub.channel.endpoint') || '').split('/').pop();
		const s = subs.get(id);
		if (s) { s.socket?.send(JSON.stringify({ 'hub.mode': 'unsubscribe', 'hub.topic': topic })); subs.delete(id); }
		return { status: 202, body: {} };
	}
	const events = (form.get('hub.events') || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
	if (!events.length) return { status: 400, error: 'hub.events is required' };
	const lease = Math.min(Number(form.get('hub.lease_seconds')) || 3600, 86400);
	const id = randomUUID();
	pending.set(id, { topic, events, lease, name: form.get('subscriber.name') || 'subscriber' });
	setTimeout(() => pending.delete(id), 60_000);
	return { status: 202, body: { 'hub.channel.endpoint': `${origin}/api/hub/ws/${id}` } };
}

const server = createServer(async (req, res) => {
	const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
	const url = new URL(req.url, 'http://x');
	if (url.pathname === '/api/hub' && req.method === 'POST') {
		let raw = '';
		for await (const c of req) raw += c;
		if ((req.headers['content-type'] || '').includes('application/json')) {
			let body;
			try { body = JSON.parse(raw); } catch { return send(400, { error: 'Invalid JSON' }); }
			const r = publish(body);
			return r.error ? send(r.status, { error: r.error }) : send(202, {});
		}
		// The origin the subscriber reached us on (HxSnap's API forwards it), for the WebSocket URL.
		const proto = req.headers['x-forwarded-proto'] === 'https' ? 'wss' : 'ws';
		const origin = `${proto}://${req.headers['x-forwarded-host'] || req.headers.host}`;
		const r = subscribe(new URLSearchParams(raw), origin);
		return r.error ? send(r.status, { error: r.error }) : send(r.status, r.body);
	}
	if (url.pathname === '/api/hub/status' && req.method === 'GET') {
		return send(200, {
			topics: Object.fromEntries([...topics].map(([k, t]) => [k, { event: t.event, at: t.at, versionId: t.versionId, current: describe(t.context || []) }])),
			subscribers: [...subs.values()].map((s) => ({ name: s.name, topic: s.topic, events: s.events, connected: !!s.socket?.open })),
		});
	}
	const m = /^\/api\/hub\/([^/]+)$/.exec(url.pathname);
	if (m && req.method === 'GET') {
		const t = topics.get(decodeURIComponent(m[1]));
		return send(200, { 'context.type': t?.context?.length ? t.event.replace(/-open$/i, '') : '', 'context.versionId': String(t?.versionId ?? 0), context: t?.context ?? [] });
	}
	send(404, { error: 'Not found' });
});

server.on('upgrade', (req, socket) => {
	const id = /^\/api\/hub\/ws\/([0-9a-f-]{36})$/.exec(new URL(req.url, 'http://x').pathname)?.[1];
	const p = id && (pending.get(id) || subs.get(id));
	if (!p || (req.headers.upgrade || '').toLowerCase() !== 'websocket') { socket.end('HTTP/1.1 404 Not Found\r\n\r\n'); return; }
	pending.delete(id);
	const ws = accept(req, socket);
	const s = { ...p, socket: ws, until: Date.now() + p.lease * 1000 };
	subs.set(id, s);
	ws.onclose = () => { if (subs.get(id) === s) subs.delete(id); log(`${s.name} left ${s.topic}`); };
	ws.onmessage = () => {}; // subscribers acknowledge events with {id, status}; nothing to do with them here
	ws.send(JSON.stringify({ 'hub.mode': 'subscribe', 'hub.topic': s.topic, 'hub.events': s.events.join(','), 'hub.lease_seconds': p.lease }));
	log(`${s.name} subscribed to ${s.topic} (${s.events.join(', ')})`);
	// A subscriber that joins mid-session gets the current context at once, as if it had just opened.
	const t = topics.get(s.topic);
	if (t?.context?.length && s.events.includes(t.event.toLowerCase())) {
		ws.send(JSON.stringify({ timestamp: t.at, id: randomUUID(), event: { 'hub.topic': s.topic, 'hub.event': t.event, context: t.context, 'context.versionId': String(t.versionId) } }));
	}
});

setInterval(() => { for (const [id, s] of subs) if (Date.now() > s.until) { s.socket?.send(JSON.stringify({ 'hub.mode': 'denied', 'hub.topic': s.topic, 'hub.reason': 'lease expired' })); subs.delete(id); } }, 30_000);
server.listen(PORT, '127.0.0.1', () => log(`FHIRcast hub on http://127.0.0.1:${PORT}/api/hub`));
