/** Reading a FHIR server (the simulated EHR) gives the same records as reading R2. */
import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_ORDERS, ORDERS } from '../src/config';
import { getDocument, getFhirResources, getPatientManifest } from '../src/ehr';
import { FhirServerBucket, mrnFor, pageData, profileFor, resetOrderSync, syncOrders, toOrder } from '../src/fhirserver';
import { getPatientRecord } from '../src/patients';
import { seedFhir } from './helpers';

const PID = '99b810dd-554d-266d-a019-0c26ed17afd8'; // Johnathon Cronin, the fixture with full records
const BASE = 'http://ehr.test/fhir';
const PUBLIC = 'https://proxy.example/fhir'; // what HAPI writes into paging links
const PAGE = 40;

const fixtures = import.meta.glob('./fixtures/fhir/*/*.ndjson', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
function resources(pid: string, type: string): Record<string, unknown>[] {
	const text = fixtures[`./fixtures/fhir/${pid}/${type}.ndjson`];
	return text ? text.split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
}

const serviceRequest = (acc: string, extra: Record<string, unknown> = {}) => ({
	resourceType: 'ServiceRequest',
	id: acc.toLowerCase(),
	extension: [{ url: 'urn:hxsnap:ordering-department', valueString: 'Emergency department' }],
	identifier: [{ system: 'urn:hxsnap:accession', value: acc }],
	status: 'active',
	intent: 'order',
	priority: 'stat',
	code: { coding: [{ system: 'urn:hxsnap:orderable', code: 'CTAPE', display: 'CT angiography chest (PE protocol)' }], text: 'CT angiography chest (PE protocol)' },
	subject: { reference: `Patient/${PID}` },
	authoredOn: '2026-11-27T09:41:00-05:00',
	reasonCode: [{ coding: [{ system: 'http://hl7.org/fhir/sid/icd-10-cm', code: 'I26.99' }], text: 'r/o PE' }],
	...extra,
});

/** A small HAPI: reads, patient searches with paging, counts, and the day's ServiceRequests. */
function fakeHapi() {
	const calls: string[] = [];
	const pages = new Map<string, Record<string, unknown>[]>();
	const bundle = (all: Record<string, unknown>[], offset: number, key: string) => {
		const link = offset + PAGE < all.length ? [{ relation: 'next', url: `${PUBLIC}?_getpages=${key}&_getpagesoffset=${offset + PAGE}` }] : [];
		return Response.json({ resourceType: 'Bundle', type: 'searchset', total: all.length, link, entry: all.slice(offset, offset + PAGE).map((resource) => ({ resource, search: { mode: 'match' } })) });
	};
	const fetcher = (async (input: RequestInfo | URL) => {
		const url = new URL(String(input));
		calls.push(url.pathname.replace('/fhir', '') + url.search);
		const q = url.searchParams;
		if (q.has('_getpages')) return bundle(pages.get(q.get('_getpages')!)!, Number(q.get('_getpagesoffset')), q.get('_getpages')!);
		const [, , type, id] = url.pathname.split('/');
		if (id) {
			const r = resources(id, type)[0];
			return r ? Response.json(r) : Response.json({ resourceType: 'OperationOutcome' }, { status: 404 });
		}
		let all: Record<string, unknown>[] = [];
		if (type === 'Patient') all = (q.get('_id') ?? '').split(',').flatMap((pid) => resources(pid, 'Patient'));
		else if (type === 'ServiceRequest') all = [serviceRequest('ACC-933101'), serviceRequest('ACC-933102', { code: { coding: [{ system: 'urn:hxsnap:orderable', code: 'NOPE' }] } })];
		else all = resources(q.get('patient')!, type);
		if (q.get('_summary') === 'count') return Response.json({ resourceType: 'Bundle', total: all.length });
		const key = `p${pages.size}`;
		pages.set(key, all);
		return bundle(all, 0, key);
	}) as typeof fetch;
	return { fetcher, calls };
}

beforeAll(seedFhir);
afterEach(() => {
	ORDERS.splice(0, ORDERS.length, ...DEMO_ORDERS);
	resetOrderSync();
});

describe('FhirServerBucket', () => {
	it('gives the same compact records as R2, following paging links on the base it was given', async () => {
		const { fetcher, calls } = fakeHapi();
		const bucket = new FhirServerBucket(BASE, fetcher).asBucket();
		for (const type of ['Condition', 'Observation', 'Procedure', 'MedicationRequest', 'Encounter', 'DocumentReference']) {
			expect(await getFhirResources(bucket, PID, type, { limit: 500 }), type).toEqual(await getFhirResources(env.FHIR, PID, type, { limit: 500 }));
		}
		expect(calls.some((c) => c.includes('_getpages'))).toBe(true); // Observation needed several pages
	});

	it('builds the manifest from the Patient resource and counts', async () => {
		const { fetcher } = fakeHapi();
		const m = await getPatientManifest(new FhirServerBucket(BASE, fetcher).asBucket(), PID);
		const r2 = await getPatientManifest(env.FHIR, PID);
		expect(m.patient).toEqual(r2.patient); // same names without digits, same MRN formula
		expect(m.counts.Condition).toBe(r2.counts.Condition);
		expect(m.counts.Observation).toBe(r2.counts.Observation);
		expect(m.counts.Claim).toBeUndefined(); // billing is not counted
		expect(m.source.sha256).toMatch(/^[0-9a-f]{64}$/);
	});

	it('gives the same patient record and source documents as R2', async () => {
		const { fetcher } = fakeHapi();
		const bucket = new FhirServerBucket(BASE, fetcher).asBucket();
		const viaFhir = await getPatientRecord(bucket, PID);
		const viaR2 = await getPatientRecord(env.FHIR, PID);
		expect({ ...viaFhir, file: '', counts: {}, total: 0 }).toEqual({ ...viaR2, file: '', counts: {}, total: 0 });
		const note = (await getFhirResources(env.FHIR, PID, 'DocumentReference', { limit: 1 }))[0].ref;
		expect(await getDocument(bucket, PID, note)).toEqual(await getDocument(env.FHIR, PID, note));
	});

	it('answers not found for an unknown patient, and caches what it read', async () => {
		const { fetcher, calls } = fakeHapi();
		const bucket = new FhirServerBucket(BASE, fetcher).asBucket();
		await expect(getPatientManifest(bucket, '00000000-0000-0000-0000-000000000000')).rejects.toThrow(/no record/);
		await getFhirResources(bucket, PID, 'Condition');
		const n = calls.length;
		await getFhirResources(bucket, PID, 'Condition');
		expect(calls.length).toBe(n);
	});
});

describe('orders from the FHIR server', () => {
	it('maps a ServiceRequest to an order through the exam catalog', () => {
		expect(toOrder(serviceRequest('ACC-933101'))).toEqual({
			acc: 'ACC-933101',
			patientId: PID,
			exam: 'CT angiography chest (PE protocol)',
			modality: 'CT',
			anatomy: 'Chest',
			indication: 'r/o PE',
			profile: 'chest',
			priority: 'STAT',
			orderedBy: 'Emergency department',
			time: '09:41',
		});
		expect(toOrder(serviceRequest('ACC-933102', { identifier: [] }))).toBeNull();
	});

	it('replaces the orders with the day’s orders it knows, and serves the page’s data', async () => {
		const { fetcher, calls } = fakeHapi();
		const server = new FhirServerBucket(BASE, fetcher);
		await syncOrders(server);
		expect(ORDERS.map((o) => o.acc)).toEqual(['ACC-933101']); // the unknown exam code is left out
		expect(calls.find((c) => c.startsWith('/ServiceRequest'))).toContain('authored=2026-11-27');

		const js = await pageData(server);
		const data = JSON.parse(js.slice(js.indexOf('{'), js.lastIndexOf('}') + 1));
		expect(data.ehr).toEqual({ host: 'ehr.test' });
		expect(data.patients).toEqual([expect.objectContaining({ id: PID, name: 'Johnathon Cronin', mrn: 'SYN-8584191', sex: 'male', age: 65 })]);
		expect(data.exams[0]).toMatchObject({ acc: 'ACC-933101', patient: PID, profileName: 'Chest · PE, infection and dyspnea', macro: '', steps: [] });
		expect(data.exams[0].sections.map((s: { key: string }) => s.key)).toEqual(['history', 'imaging', 'labs', 'pathology', 'procedures', 'medications', 'safety']);
	});

	it('computes the MRN the way the data pipeline does', async () => {
		expect(await mrnFor(PID)).toBe('SYN-8584191');
	});
});

describe('exam profile', () => {
	const exam = { profile: 'chest', oncologyIf: 'nodule|mass|cancer|\\bca\\b|metasta|\\bmets\\b|staging' };
	it('uses the oncology profile only for oncologic chest indications', () => {
		expect(profileFor(exam, 'f/u nodule')).toBe('onc_chest');
		expect(profileFor(exam, 'hx breast CA, eval for mets')).toBe('onc_chest');
		expect(profileFor(exam, 'SOB')).toBe('chest');
		expect(profileFor(exam, 'fever unk source')).toBe('chest');
		expect(profileFor({ profile: 'chest' }, 'r/o PE, known DVT')).toBe('chest');
	});
	it('uses the prostate profile for an abdomen and pelvis CT ordered for PSA', () => {
		expect(profileFor({ profile: 'abd_pain' }, 'elevated PSA')).toBe('onc_prostate');
		expect(profileFor({ profile: 'onc_abdomen' }, 'prostate ca staging')).toBe('onc_prostate');
		expect(profileFor({ profile: 'abd_pain' }, 'RLQ pain')).toBe('abd_pain');
	});
});
