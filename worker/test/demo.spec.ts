/**
 * The public demo's cohort in R2 (src/demo.ts): exported orders replace the built-in ones, the
 * page's data.js comes from them, and scanned documents and their pages are read from R2.
 */
import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_ORDERS, getOrder, ORDERS } from '../src/config';
import { resetDemoOrders } from '../src/demo';
import { type ScannedDoc, searchScanPages } from '../src/ehr';
import { seedFhir } from './helpers';

const PID = getOrder('ACC-260418')!.patientId;
const DOC = '0f0e0d0c-0b0a-4909-8807-060504030201';
const order = { acc: 'ACC-900001', patientId: PID, exam: 'MRI brain without contrast', modality: 'MR', anatomy: 'Head', indication: 'headaches', profile: 'neuro', priority: 'Routine', orderedBy: 'Neurology clinic', time: '08:15' };
const scan: ScannedDoc = {
	ref: `DocumentReference/${DOC}`,
	title: 'MRI safety screening questionnaire (scanned)',
	date: '2026-11-20',
	filed: '2026-11-21',
	mean_conf: 81,
	pages: [{ n: 1, text: 'Prior surgery: aneurysm clip, right side, 2014. Pacemaker: no.', conf: 81, engine: 'tesseract' }],
};
const api = (path: string) => exports.default.fetch(`https://hxsnap-api.test${path}`);

beforeAll(seedFhir);
afterEach(async () => {
	await env.FHIR.delete(['demo/orders.json', `fhir/${PID}/scans.json`, `scans/${DOC}/1.png`]);
	resetDemoOrders();
});

describe('the demo cohort in R2', () => {
	it('keeps the built-in orders when R2 has none', async () => {
		const w = (await (await api('/api/worklist')).json()) as { orders: { acc: string }[] };
		expect(w.orders.map((o) => o.acc)).toEqual(DEMO_ORDERS.map((o) => o.acc));
		expect((await api('/data.js')).status).toBe(404);
	});

	it('serves the exported orders, their page data and scanned documents', async () => {
		await env.FHIR.put('demo/orders.json', JSON.stringify([order]));
		await env.FHIR.put(`fhir/${PID}/scans.json`, JSON.stringify({ docs: [scan] }));
		await env.FHIR.put(`scans/${DOC}/1.png`, new Uint8Array([137, 80, 78, 71]));
		resetDemoOrders();

		const w = (await (await api('/api/worklist')).json()) as { orders: { acc: string; patient: { name: string } }[] };
		expect(w.orders).toHaveLength(1);
		expect(w.orders[0]).toMatchObject({ acc: 'ACC-900001', patient: { name: 'Johnathon Cronin' } });
		expect(ORDERS.map((o) => o.acc)).toEqual(['ACC-900001']);

		const js = await (await api('/data.js')).text();
		const data = JSON.parse(js.slice(js.indexOf('{'), js.lastIndexOf('}') + 1));
		expect(data.liveOnly).toBe(true);
		expect(data.exams.map((e: { acc: string }) => e.acc)).toEqual(['ACC-900001']);
		expect(data.patients[0]).toMatchObject({ id: PID, name: 'Johnathon Cronin' });

		const rec = (await (await api(`/api/patients/${PID}`)).json()) as { notes: { ref: string; scanned?: boolean }[] };
		expect(rec.notes.find((n) => n.ref === scan.ref)).toMatchObject({ scanned: true });

		const img = await api(`/api/scans/${DOC}/1.png`);
		expect(img.status).toBe(200);
		expect(img.headers.get('Content-Type')).toBe('image/png');
		expect((await api(`/api/scans/${DOC}/2.png`)).status).toBe(404);
	});

	it('keeps the orders in use when demo/orders.json is broken', async () => {
		await env.FHIR.put('demo/orders.json', '{ not json');
		resetDemoOrders();
		const r = await api('/api/worklist');
		expect(r.status).toBe(200);
		expect(((await r.json()) as { orders: { acc: string }[] }).orders.map((o) => o.acc)).toEqual(DEMO_ORDERS.map((o) => o.acc));
	});

	it('finds scanned pages by the words they share with a question', () => {
		expect(searchScanPages([scan], 'Any aneurysm clips or implanted devices?')).toEqual([{ ref: scan.ref, page: 1, text: scan.pages[0].text }]);
		expect(searchScanPages([scan], 'renal transplant')).toEqual([]);
	});
});
