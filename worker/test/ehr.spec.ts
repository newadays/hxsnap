/**
 * EHR tools against a fixture patient: Johnathon Cronin, the smallest bundle, split by
 * data-pipeline/split_bundles.py into test/fixtures/fhir (billing types left out).
 * Expected values come from the replay in public/data.js, so the tools must return the same
 * records the prototype shows for ACC-260418.
 */
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import replayJs from '../../public/data.js?raw';
import { PROFILES, SOCIAL, getOrder } from '../src/config';
import {
	CLINICAL_TYPES,
	type CompactRecord,
	EhrError,
	type FhirResource,
	countSocialHistory,
	getDocument,
	getFhirResources,
	getPatientManifest,
	pyRound,
	redactSocial,
} from '../src/ehr';

const fixtures = import.meta.glob('./fixtures/fhir/*/*', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

const PID = '99b810dd-554d-266d-a019-0c26ed17afd8';
const ORDER = getOrder('ACC-260418')!;
const PROFILE = PROFILES[ORDER.profile];
const SINCE = String(2026 - PROFILE.lookback); // build.py: TODAY.year - lookback

interface ReplayItem {
	text?: string;
	src: string[];
	lab?: string;
	unit?: string;
	trend?: [string, number][];
}
const replay = JSON.parse(replayJs.slice(replayJs.indexOf('{'), replayJs.lastIndexOf('}') + 1));
const exam = replay.exams.find((e: { acc: string }) => e.acc === 'ACC-260418');
const items = (key: string): ReplayItem[] => exam.sections.find((s: { key: string }) => s.key === key).items;

const raw = (type: string): FhirResource[] =>
	(fixtures[`./fixtures/fhir/${PID}/${type}.ndjson`] ?? '')
		.split('\n')
		.filter(Boolean)
		.map((l) => JSON.parse(l));
const rawDisplay = (r: FhirResource): string =>
	(r.code ?? r.medicationCodeableConcept ?? r.type?.[0] ?? r.type)?.coding?.[0]?.display ?? '';
const refs = (records: CompactRecord[]) => records.map((r) => r.ref);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fhir = (type: string, query = {}) => getFhirResources(env.FHIR, PID, type, query);

beforeAll(async () => {
	// fixtures/fhir/<pid>/<file> → fhir/<pid>/<file>, the same keys as the real bucket
	for (const [path, body] of Object.entries(fixtures)) await env.FHIR.put(path.replace('./fixtures/', ''), body);
});

describe('getPatientManifest', () => {
	it('returns resource counts, demographics and the bundle checksum', async () => {
		const m = await getPatientManifest(env.FHIR, PID);
		expect(m.total).toBe(960);
		expect(m.counts).toMatchObject({ Condition: 42, Observation: 213, Procedure: 138, MedicationRequest: 71 });
		expect(m.patient).toMatchObject({ name: 'Johnathon Cronin', gender: 'male', birthDate: '1961-02-13', mrn: 'SYN-8584191' });
		expect(m.source.sha256).toBe('74a9cf04ec293a21539a72be4598af737f470514b966d155cf6d10b7e8e6b43a');
	});

	it('reports an unknown patient as not found and rejects a malformed id', async () => {
		await expect(getPatientManifest(env.FHIR, '00000000-0000-0000-0000-000000000000')).rejects.toMatchObject({ code: 'not_found' });
		await expect(getPatientManifest(env.FHIR, '../secrets')).rejects.toMatchObject({ code: 'invalid_argument' });
	});
});

describe('getFhirResources returns what the replay shows for ACC-260418', () => {
	it('conditions that match the neuro profile', async () => {
		const got = await fhir('Condition', { match: PROFILE.cond });
		expect(refs(got)).toEqual(items('history').flatMap((i) => i.src.filter((s) => s.startsWith('Condition/'))));
		expect(got[0]).toMatchObject({ display: 'Cerebrovascular accident', date: '2022-05-24', status: 'resolved', abated: '2022-05-24' });
	});

	it('every listed condition is either in the history or on the left-out list', async () => {
		const got = await fhir('Condition');
		const history = items('history').filter((i) => i.src[0]?.startsWith('Condition/'));
		const leftOut = exam.leftOut.map((s: string) => s.replace(/ \(\d{4}\)$/, ''));
		expect(got.map((r) => r.display).sort()).toEqual([...history.map((i) => i.text!.split(' · ')[0]), ...leftOut].sort());
	});

	it('lab series: same values, dates and sources as the replay trends', async () => {
		const got = await fhir('Observation', { match: PROFILE.labs.map(escape).join('|'), since: SINCE, limit: 500 });
		const labs = items('labs');
		expect(new Set(got.map((r) => r.display))).toEqual(new Set(labs.map((l) => l.lab)));
		for (const lab of labs) {
			// build.py keeps the first result of each day, then shows the last four days
			const perDay = new Map<string, CompactRecord>();
			for (const r of got.filter((x) => x.display === lab.lab)) if (!perDay.has(r.date)) perDay.set(r.date, r);
			const series = [...perDay.values()].reverse().slice(-4);
			expect(series.map((r) => [r.date, r.value])).toEqual(lab.trend);
			expect(refs(series)).toEqual(lab.src);
			expect(series[0].unit).toBe(lab.unit);
		}
	});

	it('procedures that match the profile, one per name with the latest source', async () => {
		const got = await fhir('Procedure', { match: PROFILE.proc, since: SINCE });
		expect(refs(got)).toEqual(items('procedures').flatMap((i) => i.src));
		expect(got.map((r) => r.display)).toEqual(['Echocardiography', expect.stringMatching(/^Percutaneous mechanical thrombectomy/)]);
	});

	it('active medications that match the profile, newest first', async () => {
		const got = await fhir('MedicationRequest', { match: PROFILE.meds, status: 'active' });
		expect(refs(got)).toEqual(items('medications').flatMap((i) => i.src));
		expect(got.every((r) => r.status === 'active')).toBe(true);
	});

	it('filters by code, date and limit', async () => {
		const egfr = await fhir('Observation', { codes: ['33914-3'], limit: 2 });
		expect(egfr).toHaveLength(2);
		expect(egfr[0]).toMatchObject({ display: 'eGFR', date: '2025-12-29', value: 157, unit: 'mL/min/1.73 m²', category: 'laboratory' });
		expect(egfr[0].date >= egfr[1].date).toBe(true);
		const recent = await fhir('Encounter', { since: '2025' });
		expect(recent.length).toBeGreaterThan(0);
		expect(recent.every((r) => r.date >= '2025')).toBe(true);
	});

	it('returns an empty list for a type the patient has none of', async () => {
		expect(await fhir('AllergyIntolerance')).toEqual([]);
		await expect(getFhirResources(env.FHIR, '00000000-0000-0000-0000-000000000000', 'Condition')).rejects.toMatchObject({
			code: 'not_found',
		});
	});
});

describe('social history is never returned, only counted', () => {
	const socialConditions = raw('Condition').filter((r) => SOCIAL.test(rawDisplay(r)));

	it('counts the same social-history conditions as the replay', async () => {
		expect(socialConditions.length).toBeGreaterThan(0);
		expect(await countSocialHistory(env.FHIR, PID)).toBe(exam.sensitiveHidden);
	});

	it('no tool lists a social-history record of any type', async () => {
		for (const type of CLINICAL_TYPES) {
			for (const r of await fhir(type, { limit: 500 })) {
				expect(SOCIAL.test([r.display, r.valueText, r.reason].join(' ')), `${type} ${r.display}`).toBe(false);
			}
		}
	});

	it('getDocument will not open a social-history condition', async () => {
		for (const r of socialConditions) expect(await getDocument(env.FHIR, PID, `Condition/${r.id}`)).toBeNull();
	});

	it('withholds survey questionnaires such as PRAPARE and HARK', async () => {
		expect(raw('Observation').some((r) => r.category?.[0]?.coding?.[0]?.code === 'survey')).toBe(true);
		const got = await fhir('Observation', { limit: 500 });
		expect(got.some((r) => r.category === 'survey')).toBe(false);
		expect(got.some((r) => r.display === 'Tobacco smoking status')).toBe(true); // smoking still matters for chest CT
	});

	it('removes social-history items from note text and keeps the clinical ones', async () => {
		for (const type of ['DocumentReference', 'DiagnosticReport']) {
			for (const r of raw(type)) {
				const doc = await getDocument(env.FHIR, PID, `${type}/${r.id}`);
				if (doc?.text === undefined) continue;
				expect(SOCIAL.test(doc.text), `${type}/${r.id}`).toBe(false);
			}
		}
		const latest = raw('DocumentReference').at(-1)!;
		const doc = (await getDocument(env.FHIR, PID, `DocumentReference/${latest.id}`))!;
		expect(doc.withheld).toBeGreaterThan(0);
		expect(doc.text).toContain('cerebrovascular accident (disorder)');
		expect(doc.text).toContain('# Chief Complaint');
	});
});

describe('build.py display filters', () => {
	it('drops dental and administrative procedures', async () => {
		expect(raw('Procedure').some((r) => /dental|assessment|screening for/i.test(rawDisplay(r)))).toBe(true);
		const got = await fhir('Procedure', { limit: 500 });
		expect(got.some((r) => /dental|assessment|screening for/i.test(r.display))).toBe(false);
	});

	it('drops dental X-rays from imaging studies', async () => {
		expect(raw('ImagingStudy').length).toBeGreaterThan(0); // Johnathon's are all dental bitewings
		expect(await fhir('ImagingStudy')).toEqual([]);
	});

	it('drops findings and minor conditions, and collapses repeats to the latest', async () => {
		const got = await fhir('Condition', { limit: 500 });
		expect(got.some((r) => /gingiv|sinusitis|bronchitis|laceration/i.test(r.display))).toBe(false);
		expect(new Set(got.map((r) => r.display)).size).toBe(got.length);
	});
});

describe('getDocument', () => {
	const cited = [...new Set(exam.sections.flatMap((s: { items: ReplayItem[] }) => s.items.flatMap((i) => i.src)))] as string[];

	it('opens every record the replay cites, with the same name and date', async () => {
		expect(cited.length).toBeGreaterThan(10);
		for (const ref of cited) {
			const doc = await getDocument(env.FHIR, PID, ref);
			const src = replay.sources[ref];
			expect(doc, ref).not.toBeNull();
			expect(doc!.record.date).toBe(src.date);
			expect(doc!.record.code).toBe(src.code);
			if (!ref.startsWith('Observation/')) expect(doc!.record.display).toBe(src.display);
			expect(doc!.resource.id).toBe(ref.split('/')[1]);
		}
	});

	it('decodes note text and leaves no base64 in the resource', async () => {
		const note = raw('DocumentReference')[0];
		const doc = (await getDocument(env.FHIR, PID, `DocumentReference/${note.id}`))!;
		expect(doc.text!.length).toBeGreaterThan(100);
		expect(doc.resource.content[0].attachment.data).toBeUndefined();
		expect(note.content[0].attachment.data).toBeTypeOf('string'); // the stored record is untouched
	});

	it('returns null for a record that does not exist and rejects malformed refs', async () => {
		expect(await getDocument(env.FHIR, PID, 'Condition/00000000-0000-0000-0000-000000000000')).toBeNull();
		await expect(getDocument(env.FHIR, PID, 'Condition/../../x')).rejects.toBeInstanceOf(EhrError);
		await expect(getDocument(env.FHIR, PID, `Claim/${raw('Condition')[0].id}`)).rejects.toMatchObject({ code: 'invalid_argument' });
	});
});

describe('argument validation', () => {
	it.each([
		['an unsupported type', 'Claim', {}],
		['a malformed date', 'Condition', { since: 'last year' }],
		['an empty code list', 'Observation', { codes: [] }],
		['a malformed code', 'Observation', { codes: ['33914-3; drop'] }],
		['an invalid pattern', 'Condition', { match: '(' }],
		['a nested repeat', 'Condition', { match: '(a+)+$' }],
		['a limit over 500', 'Condition', { limit: 501 }],
		['a fractional limit', 'Condition', { limit: 1.5 }],
	])('rejects %s', async (_label, type, query) => {
		await expect(getFhirResources(env.FHIR, PID, type, query)).rejects.toMatchObject({ code: 'invalid_argument' });
	});
});

describe('helpers', () => {
	it('pyRound rounds halves to even, like Python', () => {
		expect([pyRound(0.5), pyRound(1.5), pyRound(2.5), pyRound(78.4), pyRound(0.125, 2), pyRound(104.6)]).toEqual([0, 2, 2, 78, 0.12, 105]);
	});

	it('pyRound rounds the stored value, like Python, even when scaling it would land on a half', () => {
		// 14.95 is stored as 14.9499…, 2.85 as 2.8500…01; Python gives 14.9 and 2.9.
		expect([pyRound(14.95, 1), pyRound(2.85, 1), pyRound(13.25, 1), pyRound(1.005, 2), pyRound(2.675, 2), pyRound(0.375, 2), pyRound(-14.95, 1)]).toEqual([
			14.9, 2.9, 13.2, 1, 2.67, 0.38, -14.9,
		]);
	});

	it('redactSocial drops social items from a condition list and whole social sentences', () => {
		const { text, withheld } = redactSocial(
			'Patient has a history of stroke (disorder), stress (finding), hypertension (disorder).\nPatient is a victim of abuse.\nNo complaints.',
		);
		expect(text).toBe('Patient has a history of stroke (disorder), hypertension (disorder).\nNo complaints.');
		expect(withheld).toBe(2);
	});
});
