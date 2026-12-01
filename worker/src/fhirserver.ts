/**
 * HxSnap reading a FHIR R4 server (the simulated EHR: HAPI FHIR, ehr/) instead of R2.
 * Used when FHIR_BASE_URL is set; the deployed Worker leaves it unset and reads R2.
 *
 * FhirServerBucket answers the two R2 keys the record tools read, from FHIR searches, so the
 * record shaping in ehr.ts and patients.ts is unchanged (Epic and Oracle Health support no
 * regular-expression search, so filtering stays in code either way):
 *   fhir/<pid>/manifest.json         Patient/<pid>, plus `<Type>?patient=<pid>&_summary=count`
 *   fhir/<pid>/<Type>.ndjson         `<Type>?patient=<pid>`, every page, one resource per line
 * Results are kept for a few minutes, so one agent run reads each type once.
 *
 * syncOrders() fills ORDERS with the day's imaging orders: ServiceRequests authored on TODAY
 * with an accession (written by ehr/scripts/orders.py). exams.json maps each orderable code to
 * an exam profile.
 */
import { ORDERS, type Order, PROFILES, TODAY } from './config';
import examsJson from './data/exams.json';
import { CLINICAL_TYPES, type FhirResource, type Manifest } from './ehr';
import { ageOn, SECTION_TITLES } from './rules';

declare global {
	interface Env {
		/** Base URL of a FHIR R4 server to read instead of R2, e.g. http://127.0.0.1:8080/fhir. */
		FHIR_BASE_URL?: string;
		/** The interface engine's simulated ends (ehr/interface/engine.mjs), e.g. http://127.0.0.1:8790. */
		INTERFACE_URL?: string;
		/** The FHIRcast hub of the simulated reading room (ehr/fhircast/hub.mjs). */
		FHIRCAST_URL?: string;
		/** The scanned-document index (ehr/docindex): OCR text, hybrid search, page images. */
		SCANS_URL?: string;
	}
}

const ACC_SYSTEM = 'urn:hxsnap:accession';
const DEPT_URL = 'urn:hxsnap:ordering-department';
const TTL_MS = 5 * 60_000;
const CACHE_LIMIT = 64;
const KEY = /^fhir\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(?:(manifest)\.json|([A-Za-z]+)\.ndjson)$/;

type Fetcher = typeof fetch;
interface Cached {
	at: number;
	etag: string;
	text: string | null;
}

export class FhirServerBucket {
	private readonly cache = new Map<string, Cached>();

	constructor(
		readonly base: string,
		private readonly fetcher: Fetcher = (input, init) => fetch(input, init),
	) {
		this.base = base.replace(/\/+$/, '');
	}

	/** The subset of R2Bucket.get the record tools use, including `onlyIf.etagDoesNotMatch`. */
	async get(key: string, options?: { onlyIf?: { etagDoesNotMatch?: string } }): Promise<unknown> {
		const hit = await this.load(key);
		if (hit.text === null) return null;
		if (options?.onlyIf?.etagDoesNotMatch === hit.etag) return { etag: hit.etag }; // unchanged: no body
		const text = hit.text;
		return { etag: hit.etag, body: true, text: async () => text };
	}

	/** This adapter, typed as the R2 bucket the record tools expect. */
	asBucket(): R2Bucket {
		return this as unknown as R2Bucket;
	}

	private async load(key: string): Promise<Cached> {
		const now = Date.now();
		const hit = this.cache.get(key);
		if (hit && now - hit.at < TTL_MS) return hit;
		const m = KEY.exec(key);
		const text = !m ? null : m[2] ? await this.manifest(m[1]) : await this.ndjson(m[1], m[3]);
		const entry = { at: now, etag: text === null ? '' : await digest(text), text };
		this.cache.delete(key);
		this.cache.set(key, entry);
		if (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value!);
		return entry;
	}

	async read(path: string): Promise<FhirResource | null> {
		const res = await this.fetcher(`${this.base}/${path}`, { headers: { Accept: 'application/fhir+json' } });
		if (res.status === 404 || res.status === 410) return null;
		if (!res.ok) throw new Error(`FHIR server: GET ${path} answered HTTP ${res.status}`);
		return (await res.json()) as FhirResource;
	}

	/** Every resource a search matches, following the server's paging links. `Cache-Control:
	 * no-cache` stops HAPI reusing a cached result for up to 60 s, which hid a new order from the
	 * worklist (HxSnap caches records itself, above). */
	async search(query: string): Promise<FhirResource[]> {
		const out: FhirResource[] = [];
		let next: string | null = `${this.base}/${query}`;
		for (let page = 0; next && page < 200; page++) {
			const res = await this.fetcher(next, { headers: { Accept: 'application/fhir+json', 'Cache-Control': 'no-cache' } });
			if (!res.ok) throw new Error(`FHIR server: search ${query.split('?')[0]} answered HTTP ${res.status}`);
			const bundle = (await res.json()) as FhirResource;
			for (const e of bundle.entry ?? []) if (e.resource && e.search?.mode !== 'include') out.push(e.resource);
			const link = (bundle.link ?? []).find((l: { relation: string }) => l.relation === 'next')?.url as string | undefined;
			// Paging links carry the server's public address; keep using the one we were given.
			next = link ? `${this.base}${new URL(link).search}` : null;
		}
		return out;
	}

	private async count(query: string): Promise<number> {
		const res = await this.fetcher(`${this.base}/${query}&_summary=count`, { headers: { Accept: 'application/fhir+json' } });
		if (!res.ok) throw new Error(`FHIR server: count ${query.split('?')[0]} answered HTTP ${res.status}`);
		return ((await res.json()) as { total?: number }).total ?? 0;
	}

	private async ndjson(patientId: string, type: string): Promise<string | null> {
		if (!(CLINICAL_TYPES as readonly string[]).includes(type)) return null;
		const resources = await this.search(`${type}?patient=${patientId}&_count=1000`);
		return resources.length ? resources.map((r) => JSON.stringify(r)).join('\n') + '\n' : null;
	}

	private async manifest(patientId: string): Promise<string | null> {
		const pt = await this.read(`Patient/${patientId}`);
		if (!pt) return null;
		const counts: Record<string, number> = { Patient: 1 };
		const found = await Promise.all(CLINICAL_TYPES.map((t) => this.count(`${t}?patient=${patientId}`)));
		CLINICAL_TYPES.forEach((t, i) => {
			if (found[i]) counts[t] = found[i];
		});
		const total = Object.values(counts).reduce((a, b) => a + b, 0);
		const version = `${pt.meta?.versionId ?? ''}|${pt.meta?.lastUpdated ?? ''}|${JSON.stringify(counts)}`;
		const manifest: Manifest = {
			patientId,
			patient: await demographics(pt),
			counts,
			total,
			stored: {},
			source: { file: `FHIR server ${new URL(this.base).host}`, sha256: await digest(version, 'SHA-256') },
		};
		return JSON.stringify(manifest);
	}
}

// ------------------------------------------------------------------ demographics, as split_bundles.py

const nodigits = (s: string) => s.replace(/\d+$/, '');

/** split_bundles.py demographics(): Synthea's numbered names without the numbers, and the MRN. */
export async function demographics(pt: FhirResource): Promise<Manifest['patient']> {
	const name = pt.name?.[0] ?? {};
	const given = nodigits(name.given?.[0] ?? '');
	const family = nodigits(name.family ?? '');
	const addr = pt.address?.[0] ?? {};
	const race = (pt.extension ?? []).find((e: { url: string }) => e.url.includes('us-core-race'))?.extension?.[0]?.valueCoding?.display ?? '';
	const out: Manifest['patient'] = {
		name: `${given} ${family}`,
		given,
		family,
		gender: pt.gender ?? '',
		birthDate: pt.birthDate ?? '',
		city: addr.city ?? '',
		state: addr.state ?? '',
		race,
		mrn: await mrnFor(pt.id),
	};
	if (pt.deceasedDateTime) out.deceasedDateTime = pt.deceasedDateTime;
	return out;
}

/** build.py and split_bundles.py: "SYN-" + the first 7 digits of the id's MD5 as a decimal number. */
export async function mrnFor(id: string): Promise<string> {
	const hex = await digest(id, 'MD5');
	return 'SYN-' + BigInt('0x' + hex).toString().slice(0, 7);
}

async function digest(text: string, algorithm: 'SHA-1' | 'SHA-256' | 'MD5' = 'SHA-1'): Promise<string> {
	const buf = await crypto.subtle.digest(algorithm, new TextEncoder().encode(text));
	return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ------------------------------------------------------------------ the day's orders

interface Exam {
	code: string;
	exam: string;
	modality: Order['modality'];
	anatomy: string;
	profile: string;
	/** A chest exam whose indication matches this pattern is oncologic (onc_chest). */
	oncologyIf?: string;
}
const EXAMS = new Map((examsJson.exams as Exam[]).map((e) => [e.code, e]));
const PRIORITY: Record<string, string> = { routine: 'Routine', urgent: 'Urgent', stat: 'STAT', asap: 'Urgent' };

/** One ServiceRequest as an Order, or null when it is not an imaging order HxSnap knows. */
export function toOrder(sr: FhirResource): Order | null {
	const acc = (sr.identifier ?? []).find((i: { system?: string }) => i.system === ACC_SYSTEM)?.value;
	const code = (sr.code?.coding ?? []).find((c: { system?: string }) => c.system === examsJson.system)?.code;
	const exam = code ? EXAMS.get(code) : undefined;
	const patientId = /^Patient\/(.+)$/.exec(sr.subject?.reference ?? '')?.[1];
	if (!acc || !exam || !patientId) return null;
	const indication = sr.reasonCode?.[0]?.text ?? clean(sr.reasonCode?.[0]?.coding?.[0]?.display) ?? '';
	return {
		acc,
		patientId,
		exam: exam.exam,
		modality: exam.modality,
		anatomy: exam.anatomy,
		indication,
		profile: profileFor(exam, indication),
		priority: PRIORITY[sr.priority ?? 'routine'] ?? 'Routine',
		orderedBy: (sr.extension ?? []).find((e: { url: string }) => e.url === DEPT_URL)?.valueString ?? sr.requester?.display ?? '',
		time: typeof sr.authoredOn === 'string' ? sr.authoredOn.slice(11, 16) : '',
	};
}
/** The exam's profile, or onc_chest when the indication is oncologic (a nodule, a known cancer). */
export function profileFor(exam: Pick<Exam, 'profile' | 'oncologyIf'>, indication: string): string {
	if (exam.oncologyIf && new RegExp(exam.oncologyIf, 'i').test(indication)) return 'onc_chest';
	// An abdomen and pelvis CT for a PSA or prostate question needs the PSA panel and its timing
	// against treatment, which only the prostate profile has.
	if (/^(abd_pain|onc_abdomen)$/.test(exam.profile) && /\bpsa\b|prostat/i.test(indication)) return 'onc_prostate';
	return exam.profile;
}
const clean = (s: string | undefined) => s?.trim() || undefined;

let synced = { base: '', at: 0 };
const ORDERS_TTL_MS = 10_000;

/** Replace ORDERS with the day's active imaging orders from the FHIR server (cached 10 s). */
export async function syncOrders(server: FhirServerBucket): Promise<void> {
	if (synced.base === server.base && Date.now() - synced.at < ORDERS_TTL_MS) return;
	const srs = await server.search(`ServiceRequest?authored=${TODAY}&identifier=${encodeURIComponent(ACC_SYSTEM + '|')}&status=active&_count=500`);
	const orders = srs.map(toOrder).filter((o): o is Order => o !== null);
	orders.sort((a, b) => (a.acc < b.acc ? -1 : 1));
	ORDERS.splice(0, ORDERS.length, ...orders);
	synced = { base: server.base, at: Date.now() };
}

/** For tests: forget the last sync so the next request reads the orders again. */
export function resetOrderSync(): void {
	synced = { base: '', at: 0 };
}

const servers = new Map<string, FhirServerBucket>();
/** One adapter per base URL, so its cache lasts across requests. */
export function fhirServer(base: string, fetcher?: Fetcher): FhirServerBucket {
	if (fetcher) return new FhirServerBucket(base, fetcher);
	let s = servers.get(base);
	if (!s) servers.set(base, (s = new FhirServerBucket(base)));
	return s;
}

// ------------------------------------------------------------------ data.js for the page

/**
 * The page's data file (public/data.js's shape) for a FHIR server: the day's orders and their
 * patients, with no recorded results (the page runs Live only), and `ehr` set so the page calls
 * the API on its own origin. Served at /data.js in place of the demo's file.
 */
export async function pageData(server: FhirServerBucket): Promise<string> {
	const ids = [...new Set(ORDERS.map((o) => o.patientId))];
	const pts: FhirResource[] = [];
	for (let i = 0; i < ids.length; i += 100) pts.push(...(await server.search(`Patient?_id=${ids.slice(i, i + 100).join(',')}&_count=100`)));
	const patients = await Promise.all(
		pts.map(async (pt) => {
			const d = await demographics(pt);
			return { id: pt.id, fhirId: pt.id, ...d, sex: d.gender, age: ageOn(d.birthDate) };
		}),
	);
	const known = new Set(patients.map((p) => p.id));
	const exams = ORDERS.filter((o) => known.has(o.patientId)).map(({ patientId, ...o }) => ({
		...o,
		patient: patientId,
		profileName: PROFILES[o.profile]?.name ?? o.profile,
		sections: Object.entries(SECTION_TITLES).map(([key, title]) => ({ key, title, items: [] })),
		missing: [],
		discrepancies: [],
		leftOut: [],
		leftOutCount: 0,
		macro: '',
		technique: '',
		steps: [],
		kept: 0,
	}));
	const data = { generatedOn: TODAY, ehr: { host: new URL(server.base).host }, patients, exams, sources: {} };
	return `/* Generated by the HxSnap API from the simulated EHR's FHIR server. Synthetic data only. */\nwindow.HX_DATA = ${JSON.stringify(data)};\n`;
}
