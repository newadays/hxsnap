#!/usr/bin/env node
/**
 * End-to-end check of the reading room's FHIRcast path, as HxSnap and PowerScribe use it:
 * subscribe through HxSnap's /api/hub (form POST, WebSocket channel), publish
 * DiagnosticReport-open twice and a close (JSON POST, as public/powerscribe.js does), and check
 * that every event reaches the WebSocket in order. Uses a private topic, so a reading session
 * in progress is not disturbed. No dependencies (Node 22+, built-in fetch and WebSocket).
 *
 *   node ehr/fhircast/check.mjs [http://127.0.0.1:8787]
 *
 * The page's side (HxSnap following opens, returning to the worklist on a close) needs a
 * browser; ehr/README.md says how it was checked.
 */
const base = (process.argv[2] || 'http://127.0.0.1:8787').replace(/\/$/, '');
const topic = `check-${Date.now()}`;
const fail = (msg) => {
	console.error(`FAIL: ${msg}`);
	process.exit(1);
};

const form = new URLSearchParams({
	'hub.mode': 'subscribe',
	'hub.channel.type': 'websocket',
	'hub.topic': topic,
	'hub.events': 'DiagnosticReport-open,DiagnosticReport-close,ImagingStudy-open,ImagingStudy-close',
	'hub.lease_seconds': '300',
	'subscriber.name': 'fhircast-check',
});
const sub = await fetch(`${base}/api/hub`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form }).catch((e) => fail(`hub unreachable: ${e.message}`));
if (sub.status !== 202) fail(`subscribe returned ${sub.status}, expected 202`);
const endpoint = (await sub.json())['hub.channel.endpoint'];
if (!endpoint) fail('no hub.channel.endpoint in the subscription response');

const ws = new WebSocket(base.replace(/^http/, 'ws') + new URL(endpoint).pathname);
const got = [];
ws.onmessage = (m) => {
	const d = JSON.parse(m.data);
	if (d.event) {
		const acc = d.event.context?.flatMap((c) => c.resource?.identifier ?? []).find((i) => i.type?.coding?.some((x) => x.code === 'ACSN'))?.value;
		got.push(`${d.event['hub.event']} ${acc}`);
		ws.send(JSON.stringify({ id: d.id, status: '200' }));
	} else got.push(d['hub.mode']);
};
await new Promise((ok) => {
	ws.onopen = ok;
	ws.onerror = () => fail('the WebSocket did not open');
});
ws.onerror = null; // a proxy may report the close below as an error
await new Promise((r) => setTimeout(r, 500));

const context = (acc) => [
	{ key: 'report', resource: { resourceType: 'DiagnosticReport', id: `r-${acc}` } },
	{ key: 'study', resource: { resourceType: 'ImagingStudy', id: `s-${acc}`, identifier: [{ type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0203', code: 'ACSN' }] }, value: acc }] } },
];
const publish = async (event, acc) => {
	const r = await fetch(`${base}/api/hub`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ timestamp: new Date().toISOString(), id: `check-${Math.random()}`, event: { 'hub.topic': topic, 'hub.event': event, context: context(acc) } }),
	});
	if (r.status !== 202) fail(`publishing ${event} returned ${r.status}, expected 202`);
};
await publish('DiagnosticReport-open', 'ACC-CHECK-1');
await publish('DiagnosticReport-open', 'ACC-CHECK-2');
await publish('DiagnosticReport-close', 'ACC-CHECK-2');
await new Promise((r) => setTimeout(r, 1000));
ws.close();

const want = ['subscribe', 'DiagnosticReport-open ACC-CHECK-1', 'DiagnosticReport-open ACC-CHECK-2', 'DiagnosticReport-close ACC-CHECK-2'];
if (JSON.stringify(got) !== JSON.stringify(want)) fail(`received ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
console.log(`ok: subscribe, two opens and a close reached the WebSocket through ${base}/api/hub`);
process.exit(0);
