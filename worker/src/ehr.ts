/**
 * EHR tools over the synthetic FHIR store in R2 (binding FHIR).
 *
 * Layout, written by data-pipeline/split_bundles.py:
 *   fhir/<patientId>/manifest.json            resource counts and Patient demographics
 *   fhir/<patientId>/<ResourceType>.ndjson    one FHIR R4 resource per line, in bundle order
 *
 * The record shaping is a port of data-pipeline/build.py, so the live agent sees the same
 * records the replay was computed from:
 *   - display names go through clean() (SNOMED semantic tags removed);
 *   - conditions drop only care reminders ("Medication review due"), then collapse to one
 *     record per name (latest onset); build.py also dropped findings and minor conditions;
 *   - procedures drop administrative entries, then collapse per name (latest);
 *     imaging studies (dental X-rays included) are named by procedure, modality and body site;
 *   - medications collapse per name (latest request and its status);
 *   - labs get short names ("eGFR") and the same rounding as the briefing, and exact
 *     same-day duplicates collapse while disagreeing same-day values are kept.
 * One change from build.py: social history is part of the record the tools return. build.py
 * withheld it; tobacco, alcohol and drug use, occupation and exposures, and living situation
 * bear on how many exams are read, and the model decides when they do.
 */
import { SHORT_LAB, SOCIAL } from './config';

/** Resource types the tools serve. Billing (Claim, ExplanationOfBenefit) and Provenance are not. */
export const CLINICAL_TYPES = [
	'AllergyIntolerance',
	'CarePlan',
	'Condition',
	'Device',
	'DiagnosticReport',
	'DocumentReference',
	'Encounter',
	'ImagingStudy',
	'Immunization',
	'MedicationAdministration',
	'MedicationRequest',
	'Observation',
	'Procedure',
] as const;
export type ClinicalType = (typeof CLINICAL_TYPES)[number];

export interface Manifest {
	patientId: string;
	patient: {
		name: string;
		given: string;
		family: string;
		gender: string;
		birthDate: string;
		city: string;
		state: string;
		race: string;
		mrn: string;
		deceasedDateTime?: string;
	};
	/** Every resource type in the bundle, including ones not stored. */
	counts: Record<string, number>;
	total: number;
	/** Types stored as NDJSON, with their size in bytes. */
	stored: Record<string, number>;
	source: { file: string; sha256: string };
}

export interface CompactRecord {
	/** "Type/id", the citation used everywhere else. */
	ref: string;
	/** YYYY-MM-DD, or "" when the record has no date. Never guessed. */
	date: string;
	display: string;
	code: string;
	/** Last segment of the code system URL: "sct", "loinc.org", "rxnorm". */
	system: string;
	value?: number;
	unit?: string;
	/** Coded or text value, or blood pressure components. */
	valueText?: string;
	status?: string;
	/** Observation category, such as "laboratory" or "vital-signs". */
	category?: string;
	/** Condition: date it resolved. */
	abated?: string;
	/** Collapsed records (conditions, procedures, medications): earliest date, how many, and the
	 * ref of the earliest record, which a fact naming that date also cites. */
	first?: string;
	count?: number;
	firstRef?: string;
	/** Encounter class code (AMB, EMER, IMP) and reason. */
	class?: string;
	reason?: string;
}

export interface ResourceQuery {
	/** Keep records dated on or after this: "2016", "2016-05" or "2016-05-24". */
	since?: string;
	/** Keep records with one of these codes (LOINC, SNOMED, RxNorm). */
	codes?: string[];
	/** Case-insensitive regular expression tested against the display name. */
	match?: string;
	/** Keep records with this status, such as "active". */
	status?: string;
	/** Most recent records to return: 1 to 500, default 100. */
	limit?: number;
}

export interface DocumentResult {
	ref: string;
	record: CompactRecord;
	/** The FHIR resource. Base64 attachments are removed; their decoded text is in `text`. */
	resource: FhirResource;
	/** Decoded note text. */
	text?: string;
}

export class EhrError extends Error {
	constructor(
		readonly code: 'invalid_argument' | 'not_found',
		message: string,
	) {
		super(message);
		this.name = 'EhrError';
	}
}

// FHIR JSON is deeply nested and loosely shaped; the helpers below read it defensively.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type FhirResource = { resourceType: string; id: string; [key: string]: any };

// ------------------------------------------------------------------ rules ported from build.py

const SEMANTIC_TAG =
	/\s*\((disorder|procedure|finding|situation|regime\/therapy|physical object|environment|body structure|morphologic abnormality)\)/g;

/** build.py clean(): drop SNOMED semantic tags such as "(disorder)". */
export function clean(s: string | undefined | null): string {
	return (s ?? '').replace(SEMANTIC_TAG, '').trim();
}

/** build.py's minor conditions. Only labels them in the chart view (patients.ts): every
 * condition is listed for the model, because "minor" depends on the exam (a miscarriage before
 * a pelvic MRI, sinusitis before a head CT, a laceration before trauma imaging). */
export const MINOR_CONDITION =
	/gingiv|dental|caries|teeth|tooth|sprain|laceration|pharyngitis|sinusitis|bronchitis|cystitis|sore throat|miscarriage/i;
/** Administrative entries recorded as procedures: questionnaires and screens (their results
 * are recorded elsewhere), reconciliations, referrals, routine and preventive dental visits. Narrower than
 * build.py's list, which also dropped tooth extractions (they matter for jaw and face imaging)
 * and fecal occult blood screening (it matters for the colon). */
export const ADMIN_PROCEDURE =
	/\b(depression|anxiety) screening|screening for (drug|domestic|alcohol)|assessment|certification|notifications|reconciliation|care needs|individualized plan|initial patient|fall scale|referral for|fluoride|caries risk|oral health|oral evaluation|plaque|dental prophylaxis|prophylaxis\s+(adult|child)|dental (care|consultation|examination|impression)|examination of (gingivae|teeth)|denture/i;
/** Care reminders recorded as conditions ("Medication review due"): never history. */
export const CARE_REMINDER = /medication review due/i;

/** build.py: decimal places per lab short name (default 1). */
export const LAB_DECIMALS: Record<string, number> = {
	eGFR: 0,
	Creatinine: 2,
	PSA: 2,
	Hemoglobin: 1,
	WBC: 1,
	Platelets: 0,
	'Hemoglobin A1c': 1,
	'LDL cholesterol': 0,
	Glucose: 0,
	'Alkaline phosphatase': 0,
	ALT: 0,
	'Total bilirubin': 1,
};

/** Python's round(), so values match build.py exactly: it rounds the number's exact binary
 * value, and only a true half goes to the even neighbour. Scaling first (x * 10 ** digits)
 * is not enough: 14.95 is stored as 14.9499…, rounds to 14.9, yet 14.95 * 10 is exactly 149.5. */
export function pyRound(x: number, digits = 0): number {
	if (!Number.isFinite(x) || Math.abs(x) >= 1e15) return x;
	const [whole, frac] = Math.abs(x).toFixed(100).split('.'); // the exact decimal expansion
	const rest = frac.slice(digits);
	let n = BigInt(whole + frac.slice(0, digits));
	const half = rest[0] === '5' && /^0*$/.test(rest.slice(1));
	if (rest[0] > '5' || (rest[0] === '5' && !half) || (half && n % 2n === 1n)) n += 1n;
	const r = Number(n) / 10 ** digits;
	return x < 0 ? -r : r;
}

/** build.py num(v, 2): two decimals, whole numbers from 100 up. */
export function num(v: number): number {
	return Math.abs(v) >= 100 ? pyRound(v) : pyRound(v, 2);
}

export function prettyUnit(u: string | undefined): string {
	return (u ?? '')
		.replace('mL/min/{1.73_m2}', 'mL/min/1.73 m²')
		.replace('{cells}', '')
		.replace('10*3/uL', '×10³/µL')
		.replace('10*9/L', '×10⁹/L');
}

export function shortLabName(display: string): string | undefined {
	return SHORT_LAB.find(([prefix]) => display.startsWith(prefix) || display.includes(prefix))?.[1];
}

function day(s: unknown): string {
	return typeof s === 'string' ? s.slice(0, 10) : '';
}

/** build.py resdate(), extended to every clinical type. */
export function resourceDate(r: FhirResource): string {
	switch (r.resourceType) {
		case 'Condition':
			return day(r.onsetDateTime);
		case 'Procedure':
			return day(r.performedPeriod?.start ?? r.performedDateTime);
		case 'Observation':
		case 'DiagnosticReport':
		case 'MedicationAdministration':
			return day(r.effectiveDateTime ?? r.effectivePeriod?.start);
		case 'MedicationRequest':
			return day(r.authoredOn);
		case 'Encounter':
		case 'CarePlan':
			return day(r.period?.start);
		case 'DocumentReference':
			return day(r.date);
		case 'ImagingStudy':
			return day(r.started);
		case 'Immunization':
			return day(r.occurrenceDateTime);
		case 'AllergyIntolerance':
			return day(r.recordedDate ?? r.onsetDateTime);
		case 'Device':
			return day(r.manufactureDate);
		default:
			return '';
	}
}

interface Coding {
	code?: string;
	display?: string;
	system?: string;
}

/** build.py code(): the resource's main coding. Also reads Device.type, which build.py missed. */
export function mainCoding(r: FhirResource): Coding {
	if (r.resourceType === 'MedicationRequest' || r.resourceType === 'MedicationAdministration') {
		return r.medicationCodeableConcept?.coding?.[0] ?? {};
	}
	if (r.resourceType === 'Immunization') return r.vaccineCode?.coding?.[0] ?? {};
	if (r.resourceType === 'ImagingStudy') return r.procedureCode?.[0]?.coding?.[0] ?? {};
	if (r.resourceType === 'CarePlan') {
		const withDisplay = (r.category ?? []).filter((c: { coding?: Coding[] }) => c.coding?.[0]?.display);
		return withDisplay.at(-1)?.coding?.[0] ?? {};
	}
	if (r.code) return r.code.coding?.[0] ?? {};
	if (Array.isArray(r.type)) return r.type[0]?.coding?.[0] ?? {};
	if (r.type) return r.type.coding?.[0] ?? {};
	return {};
}

const STATUS_TYPES = new Set(['MedicationRequest', 'MedicationAdministration', 'CarePlan', 'Device']);

function compactOf(r: FhirResource): CompactRecord {
	const c = mainCoding(r);
	const rec: CompactRecord = {
		ref: `${r.resourceType}/${r.id}`,
		date: resourceDate(r),
		display: clean(c.display),
		code: c.code ?? '',
		system: (c.system ?? '').split('/').at(-1) ?? '',
	};
	if (r.resourceType === 'Condition' || r.resourceType === 'AllergyIntolerance') {
		const st = r.clinicalStatus?.coding?.[0]?.code;
		if (st) rec.status = st;
		const abated = day(r.abatementDateTime);
		if (abated) rec.abated = abated;
	} else if (STATUS_TYPES.has(r.resourceType) && typeof r.status === 'string') {
		rec.status = r.status;
	}
	if (r.resourceType === 'Observation') shapeObservation(r, rec);
	if (r.resourceType === 'ImagingStudy') {
		const series = r.series?.[0];
		const where = [series?.modality?.display, clean(series?.bodySite?.display)].filter(Boolean).join(' · ');
		if (where) rec.valueText = where;
	}
	if (r.resourceType === 'Encounter') {
		if (r.class?.code) rec.class = r.class.code;
		const reason = clean(r.reasonCode?.[0]?.coding?.[0]?.display);
		if (reason) rec.reason = reason;
	}
	return rec;
}

function shapeObservation(r: FhirResource, rec: CompactRecord): void {
	const category = r.category?.[0]?.coding?.[0]?.code;
	if (category) rec.category = category;
	const q = r.valueQuantity;
	if (q && typeof q.value === 'number') {
		const short = category === 'laboratory' ? shortLabName(c(r)) : undefined;
		if (short) {
			rec.display = short;
			rec.value = pyRound(q.value, LAB_DECIMALS[short] ?? 1);
		} else {
			rec.value = num(q.value);
		}
		rec.unit = prettyUnit(q.unit).trim();
	} else if (r.valueCodeableConcept) {
		rec.valueText = clean(r.valueCodeableConcept.coding?.[0]?.display ?? r.valueCodeableConcept.text);
	} else if (typeof r.valueString === 'string') {
		rec.valueText = r.valueString;
	} else if (Array.isArray(r.component)) {
		const parts = r.component
			.filter((p: FhirResource) => typeof p.valueQuantity?.value === 'number')
			.map((p: FhirResource) => `${clean(p.code?.coding?.[0]?.display)} ${num(p.valueQuantity.value)} ${prettyUnit(p.valueQuantity.unit)}`.trim());
		if (parts.length) rec.valueText = parts.join('; ');
	}
}

/** Raw display of the main coding, before clean(). */
function c(r: FhirResource): string {
	return mainCoding(r).display ?? '';
}

/** Records left off lists (still retrievable with getDocument): care reminders and
 * administrative procedures. */
function isListed(r: FhirResource): boolean {
	const disp = c(r);
	if (r.resourceType === 'Condition') {
		// Every finding and every "minor" condition is listed: build.py dropped findings, which
		// hid "Normal pregnancy", "Body mass index 30+ - obesity" and "Severe anxiety (panic)",
		// and minor conditions such as a miscarriage. Whether one matters depends on the exam.
		if (CARE_REMINDER.test(disp)) return false;
	}
	if ((r.resourceType === 'Procedure' || r.resourceType === 'ImagingStudy') && ADMIN_PROCEDURE.test(clean(disp))) return false;
	return true;
}

// ------------------------------------------------------------------ shaping a whole type

interface Shaped {
	rec: CompactRecord;
	/** Full display, before short lab names, for `match`. */
	full: string;
}

const byDateDesc = (a: Shaped, b: Shaped) => (a.rec.date < b.rec.date ? 1 : a.rec.date > b.rec.date ? -1 : 0);
const byDateAsc = (a: FhirResource, b: FhirResource) => {
	const x = resourceDate(a);
	const y = resourceDate(b);
	return x < y ? -1 : x > y ? 1 : 0;
};

/**
 * One record per display name, as build.py groups them. Conditions keep the latest onset,
 * first one in bundle order on ties. Procedures and medications walk in date order and keep
 * the last. Groups stay in first-seen order, which breaks date ties in the final sort.
 */
function collapseByName(resources: FhirResource[], type: string): Shaped[] {
	const walk = type === 'Condition' ? resources : [...resources].sort(byDateAsc);
	const groups = new Map<string, { latest: FhirResource; earliest: FhirResource; first: string; count: number }>();
	for (const r of walk) {
		const name = clean(c(r));
		const date = resourceDate(r);
		const g = groups.get(name);
		if (!g) {
			groups.set(name, { latest: r, earliest: r, first: date, count: 1 });
			continue;
		}
		g.count += 1;
		if (date && (!g.first || date < g.first)) {
			g.first = date;
			g.earliest = r;
		}
		if (type === 'Condition' ? date > resourceDate(g.latest) : true) g.latest = r;
	}
	return [...groups.values()].map((g) => {
		const rec = compactOf(g.latest);
		if (g.count > 1) {
			rec.first = g.first;
			rec.count = g.count;
			if (g.earliest !== g.latest) rec.firstRef = `${g.earliest.resourceType}/${g.earliest.id}`;
		}
		return { rec, full: c(g.latest) };
	});
}

/** Exact same-day duplicates (same name, day and value) collapse; disagreeing values stay. */
function dropSameDayDuplicates(resources: FhirResource[]): Shaped[] {
	const seen = new Set<string>();
	const out: Shaped[] = [];
	for (const r of resources) {
		const rec = compactOf(r);
		const key = `${rec.display}|${rec.date}|${rec.value ?? rec.valueText ?? ''}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ rec, full: c(r) });
	}
	return out;
}

function shape(resources: FhirResource[], type: string): Shaped[] {
	const listed = resources.filter((r) => isListed(r));
	const shaped =
		type === 'Condition' || type === 'Procedure' || type === 'MedicationRequest'
			? collapseByName(listed, type)
			: type === 'Observation'
				? dropSameDayDuplicates(listed)
				: listed.map((r) => ({ rec: compactOf(r), full: c(r) }));
	return shaped.sort(byDateDesc);
}

// ------------------------------------------------------------------ R2 access and caching

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function checkPatientId(patientId: unknown): asserts patientId is string {
	if (typeof patientId !== 'string' || !UUID.test(patientId)) {
		throw new EhrError('invalid_argument', 'patient_id must be a FHIR Patient id (a UUID)');
	}
}

function checkType(type: unknown): asserts type is ClinicalType {
	if (typeof type !== 'string' || !(CLINICAL_TYPES as readonly string[]).includes(type)) {
		throw new EhrError('invalid_argument', `resource type must be one of: ${CLINICAL_TYPES.join(', ')}`);
	}
}

const key = (patientId: string, file: string) => `fhir/${patientId}/${file}`;

/** Shaped records per R2 object, revalidated by ETag on every call. Small: compact records only. */
const shapedCache = new Map<string, { etag: string; shaped: Shaped[] }>();
const CACHE_LIMIT = 48;

async function getText(bucket: R2Bucket, k: string): Promise<string | null> {
	const obj = await bucket.get(k);
	return obj ? obj.text() : null;
}

export function parseNdjson(text: string): FhirResource[] {
	const out: FhirResource[] = [];
	for (const line of text.split('\n')) if (line.trim()) out.push(JSON.parse(line));
	return out;
}

async function loadShaped(bucket: R2Bucket, patientId: string, type: ClinicalType): Promise<Shaped[] | null> {
	const k = key(patientId, `${type}.ndjson`);
	const hit = shapedCache.get(k);
	const obj = await bucket.get(k, hit ? { onlyIf: { etagDoesNotMatch: hit.etag } } : undefined);
	if (obj === null) {
		shapedCache.delete(k);
		return null;
	}
	if (hit && !('body' in obj)) return hit.shaped; // unchanged since we shaped it
	const shaped = shape(parseNdjson(await (obj as R2ObjectBody).text()), type);
	shapedCache.delete(k);
	shapedCache.set(k, { etag: obj.etag, shaped });
	if (shapedCache.size > CACHE_LIMIT) shapedCache.delete(shapedCache.keys().next().value!);
	return shaped;
}

// ------------------------------------------------------------------ the three tools

/** Resource counts and demographics for one patient. */
export async function getPatientManifest(bucket: R2Bucket, patientId: string): Promise<Manifest> {
	checkPatientId(patientId);
	const text = await getText(bucket, key(patientId, 'manifest.json'));
	if (text === null) throw new EhrError('not_found', `no record for patient ${patientId}`);
	return JSON.parse(text) as Manifest;
}

function checkQuery(q: ResourceQuery): { codes?: Set<string>; match?: RegExp; since?: string; status?: string; limit: number } {
	if (q === null || typeof q !== 'object') throw new EhrError('invalid_argument', 'query must be an object');
	const out: { codes?: Set<string>; match?: RegExp; since?: string; status?: string; limit: number } = { limit: 100 };
	if (q.since !== undefined) {
		if (typeof q.since !== 'string' || !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(q.since)) {
			throw new EhrError('invalid_argument', 'since must look like 2016, 2016-05 or 2016-05-24');
		}
		out.since = q.since;
	}
	if (q.codes !== undefined) {
		if (!Array.isArray(q.codes) || q.codes.length === 0 || q.codes.length > 50) {
			throw new EhrError('invalid_argument', 'codes must be a list of 1 to 50 codes');
		}
		for (const code of q.codes) {
			if (typeof code !== 'string' || !/^[A-Za-z0-9.-]{1,32}$/.test(code)) {
				throw new EhrError('invalid_argument', `not a valid code: ${String(code).slice(0, 40)}`);
			}
		}
		out.codes = new Set(q.codes);
	}
	if (q.match !== undefined) {
		if (typeof q.match !== 'string' || q.match.length === 0 || q.match.length > 400) {
			throw new EhrError('invalid_argument', 'match must be a pattern of 1 to 400 characters');
		}
		// Refuse nested quantifiers such as (a+)+, which can make matching take forever.
		if (/\([^)]*[+*][^)]*\)[+*{]/.test(q.match)) {
			throw new EhrError('invalid_argument', 'match must not repeat a repeated group');
		}
		try {
			out.match = new RegExp(q.match, 'i');
		} catch {
			throw new EhrError('invalid_argument', 'match is not a valid regular expression');
		}
	}
	if (q.status !== undefined) {
		if (typeof q.status !== 'string' || !/^[a-z-]{1,24}$/.test(q.status)) {
			throw new EhrError('invalid_argument', 'status must be a FHIR status code such as active');
		}
		out.status = q.status;
	}
	if (q.limit !== undefined) {
		if (!Number.isInteger(q.limit) || q.limit < 1 || q.limit > 500) {
			throw new EhrError('invalid_argument', 'limit must be a whole number from 1 to 500');
		}
		out.limit = q.limit;
	}
	return out;
}

/**
 * Compact records of one type for one patient, newest first, after the build.py filters.
 * Conditions, procedures and medications come one per name (see CompactRecord.first/count).
 */
export async function getFhirResources(
	bucket: R2Bucket,
	patientId: string,
	type: string,
	query: ResourceQuery = {},
): Promise<CompactRecord[]> {
	checkPatientId(patientId);
	checkType(type);
	const q = checkQuery(query);
	const shaped = await loadShaped(bucket, patientId, type);
	if (shaped === null) {
		await getPatientManifest(bucket, patientId); // throws not_found for an unknown patient
		return []; // the patient has no records of this type
	}
	const out: CompactRecord[] = [];
	for (const { rec, full } of shaped) {
		// Undated records stay: a date filter cannot rule them out.
		if (q.since && rec.date && rec.date < q.since) continue;
		if (q.codes && !q.codes.has(rec.code)) continue;
		if (q.status && rec.status !== q.status) continue;
		if (q.match && !q.match.test(full) && !q.match.test(rec.display)) continue;
		out.push({ ...rec });
		if (out.length === q.limit) break;
	}
	return out;
}

/** Every resource of one type, unshaped, in bundle order ([] when the patient has none). */
export async function loadResources(bucket: R2Bucket, patientId: string, type: string): Promise<FhirResource[]> {
	checkPatientId(patientId);
	const text = await getText(bucket, key(patientId, `${type}.ndjson`));
	return text === null ? [] : parseNdjson(text);
}

export function parseRef(ref: unknown): { type: ClinicalType; id: string } {
	const m = typeof ref === 'string' ? /^([A-Za-z]+)\/([0-9a-f-]{36})$/.exec(ref) : null;
	if (!m || !UUID.test(m[2])) throw new EhrError('invalid_argument', 'ref must look like Condition/<uuid>');
	checkType(m[1]);
	return { type: m[1], id: m[2] };
}

/**
 * One full source record, for the source drawer and for checking a fact. Note text is
 * decoded from base64. Returns null when the record does not exist.
 */
export async function getDocument(bucket: R2Bucket, patientId: string, ref: string): Promise<DocumentResult | null> {
	checkPatientId(patientId);
	const { type, id } = parseRef(ref);
	const text = await getText(bucket, key(patientId, `${type}.ndjson`));
	if (text === null) return null;
	const needle = `"id":"${id}"`;
	let resource: FhirResource | undefined;
	for (let at = text.indexOf(needle); at !== -1 && !resource; at = text.indexOf(needle, at + 1)) {
		const start = text.lastIndexOf('\n', at) + 1;
		const end = text.indexOf('\n', at);
		const candidate = JSON.parse(text.slice(start, end === -1 ? undefined : end)) as FhirResource;
		if (candidate.id === id) resource = candidate;
	}
	if (!resource) return null;

	const result: DocumentResult = { ref, record: compactOf(resource), resource: structuredClone(resource) };
	const attachments = [
		...(result.resource.content ?? []).map((x: { attachment?: FhirResource }) => x.attachment),
		...(result.resource.presentedForm ?? []),
	].filter((a) => a && typeof a.data === 'string');
	const texts = attachments.filter((a) => /^text\//.test(a.contentType ?? 'text/plain'));
	if (texts.length) result.text = texts.map((a) => decodeBase64(a.data)).join('\n\n');
	for (const a of attachments) delete a.data; // a scanned PDF is not shown inline
	return result;
}

function decodeBase64(b64: string): string {
	return new TextDecoder().decode(Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)));
}

/** HL7 v2 text escapes left in report text an interface engine filed from an ORU result. */
function unescapeHl7(text: string): string {
	return text
		.replace(/\\\.br\\/g, '\n')
		.replace(/\\F\\/g, '|')
		.replace(/\\S\\/g, '^')
		.replace(/\\T\\/g, '&')
		.replace(/\\R\\/g, '~')
		.replace(/\\E\\/g, '\\');
}

/** A note's or report's text: decoded, HL7 escapes undone. Null when the resource has no text. */
export function noteText(r: FhirResource): string | null {
	const parts = [...(r.content ?? []).map((x: { attachment?: FhirResource }) => x.attachment), ...(r.presentedForm ?? [])]
		.filter((a) => a && typeof a.data === 'string' && /^text\//.test(a.contentType ?? 'text/plain'))
		.map((a) => decodeBase64(a.data));
	if (!parts.length) return null;
	return unescapeHl7(parts.join('\n\n'));
}

/** One note or report for the model: whole, or the passages that match a search. */
export interface NoteHit {
	ref: string;
	date: string;
	title: string;
	/** Characters in the whole note. */
	length: number;
	/** The note, or the passages matching the search, joined by " … ". */
	text: string;
}

export interface NoteQuery {
	/** Case-insensitive regular expression searched in the text. */
	match?: string;
	since?: string;
	/** One note to return whole. */
	ref?: string;
	/** Plain words, searched by meaning in scanned documents. */
	about?: string;
	limit?: number;
}

const NOTE_TYPES = ['DocumentReference', 'DiagnosticReport'] as const;
const PASSAGE = 300; // characters of context each side of a match
const NOTE_CHARS = 1500; // a note listed without a search: its first characters
const SHORT_NOTE = 1200; // a matching note this short comes whole, not as passages
const WHOLE_CHARS = 12_000; // a note asked for by ref
const CALL_CHARS = 24_000; // all notes in one reply

// ------------------------------------------------------------------ scanned documents

/** Where scanned documents are: the index on the simulated EHR (ehr/docindex), or the public
 * demo's export of it in R2 (fhir/<pid>/scans.json, src/demo.ts). */
export interface ScanSource {
	url?: string;
	fetcher?: typeof fetch;
	bucket?: R2Bucket;
}

/** The index when there is one, else R2. */
export function scanSource(env: { SCANS_URL?: string; FHIR: R2Bucket }): ScanSource {
	return env.SCANS_URL ? { url: env.SCANS_URL } : { bucket: env.FHIR };
}

export interface ScanPage {
	n: number;
	text: string;
	/** Tesseract's mean word confidence, 0 to 100. */
	conf: number;
	/** "tesseract", or the vision model that re-read a page Tesseract read poorly. */
	engine: string;
}

export interface ScannedDoc {
	ref: string;
	title: string;
	/** Date of service (the event), not the scan date. */
	date: string;
	/** When it was scanned or filed. */
	filed: string;
	pages: ScanPage[];
	mean_conf: number;
}

/** The patient's scanned documents with their OCR text; none when no index is configured or it is down. */
export async function scannedDocs(scans: ScanSource | undefined, patientId: string): Promise<ScannedDoc[]> {
	if (!scans?.url && scans?.bucket) return r2ScannedDocs(scans.bucket, patientId);
	if (!scans?.url) return [];
	try {
		const r = await (scans.fetcher ?? fetch)(`${scans.url.replace(/\/$/, '')}/patients/${patientId}/docs`, { signal: AbortSignal.timeout(10_000) });
		return r.ok ? ((await r.json()) as { docs: ScannedDoc[] }).docs : [];
	} catch {
		return [];
	}
}

/** A scanned document's text as the model and the quote check see it: each page labelled with its OCR confidence. */
export function scanText(d: ScannedDoc): string {
	return d.pages.map((p) => `[page ${p.n} of ${d.pages.length} · OCR ${Math.round(p.conf)}%${p.engine === 'tesseract' ? '' : `, re-read by ${p.engine}`}]\n${p.text}`).join('\n\n');
}

function scanRecord(d: ScannedDoc): CompactRecord {
	return { ref: d.ref, date: d.date, display: `${d.title}${/scann/i.test(d.title) ? '' : ' (scanned)'} · OCR, ${d.pages.length} page${d.pages.length === 1 ? '' : 's'}`, code: '', system: '', category: 'scanned' };
}

/** Passages of scanned documents about something, found by meaning as well as words (the index's hybrid search). */
async function searchScans(scans: ScanSource | undefined, patientId: string, about: string): Promise<{ ref: string; page: number; text: string }[]> {
	if (!scans?.url && scans?.bucket) return searchScanPages(await r2ScannedDocs(scans.bucket, patientId), about);
	if (!scans?.url) return [];
	try {
		const r = await (scans.fetcher ?? fetch)(`${scans.url.replace(/\/$/, '')}/search`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ patient: patientId, query: about, k: 6 }),
			signal: AbortSignal.timeout(15_000),
		});
		return r.ok ? ((await r.json()) as { results: { ref: string; page: number; text: string }[] }).results : [];
	} catch {
		return [];
	}
}

async function r2ScannedDocs(bucket: R2Bucket, patientId: string): Promise<ScannedDoc[]> {
	const obj = await bucket.get(`fhir/${patientId}/scans.json`).catch(() => null);
	if (!obj || !('text' in obj)) return [];
	try {
		return ((JSON.parse(await obj.text()) as { docs?: ScannedDoc[] }).docs ?? []).filter((d) => d && d.ref && Array.isArray(d.pages));
	} catch {
		return [];
	}
}

const STOP = new Set('a an and any are as at be by for from has have in is it of on or the to was were what when which with'.split(' '));

/**
 * Pages of scanned documents about something, by the words they share with it. The index on the
 * simulated EHR also searches by meaning (embeddings); here a page needs at least one of the
 * words (or their stem), and the pages with the most come first.
 */
export function searchScanPages(docs: ScannedDoc[], about: string, k = 6): { ref: string; page: number; text: string }[] {
	const words = [...new Set(about.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [])].filter((w) => !STOP.has(w));
	const scored: { ref: string; page: number; text: string; score: number }[] = [];
	for (const d of docs) {
		for (const p of d.pages) {
			const t = p.text.toLowerCase();
			const score = words.reduce((s, w) => s + (t.includes(w.length > 5 ? w.slice(0, w.length - 2) : w) ? 1 : 0), 0);
			if (score) scored.push({ ref: d.ref, page: p.n, text: p.text, score });
		}
	}
	return scored.sort((a, b) => b.score - a.score).slice(0, k).map(({ ref, page, text }) => ({ ref, page, text }));
}

/** Every note and text report the patient has, newest first, with its whole text; scanned documents with their OCR text. */
async function noteDocs(bucket: R2Bucket, patientId: string, scans?: ScanSource): Promise<{ rec: CompactRecord; text: string }[]> {
	const docs: { rec: CompactRecord; text: string }[] = [];
	for (const d of await scannedDocs(scans, patientId)) docs.push({ rec: scanRecord(d), text: scanText(d) });
	for (const type of NOTE_TYPES) {
		for (const r of await loadResources(bucket, patientId, type)) {
			const t = noteText(r);
			if (!t?.trim()) continue;
			const rec = compactOf(r);
			if (!rec.display) rec.display = type === 'DocumentReference' ? 'Clinical note' : 'Report';
			// A report's department (v2-0074: RAD radiology, SP pathology), for the documents on file.
			const dept = type === 'DiagnosticReport' ? r.category?.[0]?.coding?.[0]?.code : undefined;
			if (dept && !rec.category) rec.category = dept;
			docs.push({ rec, text: t.trim() });
		}
	}
	return docs.sort((a, b) => (b.rec.date || '').localeCompare(a.rec.date || ''));
}

/**
 * The radiology reports (category RAD, as an interface engine files them) and scanned documents
 * on file, newest first, one line each, for the agent's first look at the chart: so an old
 * report or an outside fax is known to exist before any search, however many notes are newer.
 */
export async function documentsOnFile(bucket: R2Bucket, patientId: string, scans?: ScanSource, max = 30): Promise<string> {
	checkPatientId(patientId);
	const docs = (await noteDocs(bucket, patientId, scans)).filter((d) => d.rec.category === 'RAD' || d.rec.category === 'scanned');
	const line = (d: { rec: CompactRecord }) => `- ${d.rec.date || 'date not documented'} ${d.rec.category === 'RAD' ? 'Radiology report' : 'Scanned'}: ${d.rec.display} (${d.rec.ref})`;
	return docs.slice(0, max).map(line).join('\n') + (docs.length > max ? `\n- and ${docs.length - max} older` : '');
}

/** A note or text report in the chart's list: what it is, not its text. */
export interface NoteListing {
	ref: string;
	date: string;
	type: string;
	/** Characters in the whole text. */
	length: number;
	/** A scanned document, read by OCR. */
	scanned?: boolean;
}

/** Every note and text report (the ones read_notes searches), newest first, for the chart. */
export async function listNotes(bucket: R2Bucket, patientId: string, scans?: ScanSource): Promise<NoteListing[]> {
	checkPatientId(patientId);
	return (await noteDocs(bucket, patientId, scans)).map((d) => ({ ref: d.rec.ref, date: d.rec.date, type: d.rec.display, length: d.text.length, ...(d.rec.category === 'scanned' ? { scanned: true } : {}) }));
}

/**
 * The patient's notes and text reports (DocumentReference, and DiagnosticReport text), newest
 * first, for the read_notes tool. Every returned note's whole text is in `full`, so a quote
 * the model gives can be checked against the note it cites.
 */
export async function readNotes(
	bucket: R2Bucket,
	patientId: string,
	query: NoteQuery,
	scans?: ScanSource,
): Promise<{ hits: NoteHit[]; matched: number; full: Map<string, { rec: CompactRecord; text: string }> }> {
	checkPatientId(patientId);
	let re: RegExp | undefined;
	if (query.match !== undefined) {
		if (typeof query.match !== 'string' || !query.match.trim() || query.match.length > 300) throw new EhrError('invalid_argument', 'match must be a short regular expression');
		try {
			re = new RegExp(query.match, 'gi');
		} catch {
			throw new EhrError('invalid_argument', 'match is not a valid regular expression');
		}
	}
	if (query.since !== undefined && (typeof query.since !== 'string' || !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(query.since))) throw new EhrError('invalid_argument', 'since must look like 2016, 2016-05 or 2016-05-24');
	if (query.ref !== undefined) parseRef(query.ref);
	if (query.about !== undefined && (typeof query.about !== 'string' || !query.about.trim() || query.about.length > 300)) throw new EhrError('invalid_argument', 'about must be a few plain words');
	const limit = query.limit ?? 10;
	if (!Number.isInteger(limit) || limit < 1 || limit > 40) throw new EhrError('invalid_argument', 'limit must be a whole number from 1 to 40');

	const docs = await noteDocs(bucket, patientId, scans);
	const full = new Map<string, { rec: CompactRecord; text: string }>();
	const hits: NoteHit[] = [];
	let matched = 0;
	let budget = CALL_CHARS;
	// Passages of scanned documents the index finds about the question, by meaning and words.
	const about = new Map<string, string>();
	if (query.about && !query.ref) {
		for (const r of await searchScans(scans, patientId, query.about)) {
			const passage = `[page ${r.page}] ${r.text}`;
			about.set(r.ref, about.has(r.ref) ? `${about.get(r.ref)} … ${passage}` : passage);
		}
	}
	for (const d of docs) {
		if (query.ref && d.rec.ref !== query.ref) continue;
		if (query.since && d.rec.date && d.rec.date < query.since) continue;
		let text: string;
		const found = about.get(d.rec.ref);
		if (query.about && !query.ref && !re) {
			if (!found) continue;
			text = found;
		} else if (found && !(re && new RegExp(re.source, 'i').test(d.text))) {
			text = found;
		} else if (query.ref) {
			text = d.text.length > WHOLE_CHARS ? `${d.text.slice(0, WHOLE_CHARS)} [… ${d.text.length - WHOLE_CHARS} more characters]` : d.text;
		} else if (re && d.text.length <= SHORT_NOTE) {
			// A short note or report (a pathology result, an addendum) comes whole when it matches.
			if (!new RegExp(re.source, 'i').test(d.text)) continue;
			text = d.text;
		} else if (re) {
			const spans: [number, number][] = [];
			for (const m of d.text.matchAll(re)) {
				const a = Math.max(0, m.index! - PASSAGE), b = Math.min(d.text.length, m.index! + m[0].length + PASSAGE);
				const last = spans.at(-1);
				if (last && a <= last[1]) last[1] = Math.max(last[1], b);
				else spans.push([a, b]);
				if (!m[0].length) break;
			}
			if (!spans.length) continue;
			// "[…]" marks where the tool cut the note, so a passage that stops mid-word is never read
			// as a record that does.
			text = spans
				.slice(0, 4)
				.map(([a, b]) => `${a > 0 ? '[…] ' : ''}${d.text.slice(a, b).trim()}${b < d.text.length ? ' […]' : ''}`)
				.join(' ');
		} else {
			text = d.text.length > NOTE_CHARS ? `${d.text.slice(0, NOTE_CHARS)} [… ${d.text.length - NOTE_CHARS} more characters]` : d.text;
		}
		matched++;
		if (hits.length >= limit || budget <= 0) continue;
		if (text.length > budget) text = `${text.slice(0, budget)} [… cut: this reply is full]`;
		budget -= text.length;
		hits.push({ ref: d.rec.ref, date: d.rec.date, title: d.rec.display, length: d.text.length, text });
		full.set(d.rec.ref, d);
	}
	return { hits, matched, full };
}
