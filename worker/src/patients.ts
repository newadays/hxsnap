/**
 * The compact patient record behind the Patient section: the same shape as a `patients[]`
 * entry in public/data.js, built from the R2 records by a port of build.py's build_patient().
 *
 * Differences from data.js: `id` is the FHIR Patient id (data.js numbers them p1 to p5), the
 * cohort-screen fields `method` and `seedCondition` are left out, and encounter reasons that
 * are social history are blanked, as everywhere else in the Worker.
 */
import { ORDERS, REF_RANGES, SOCIAL, TODAY } from './config';
import {
	ADMIN_PROCEDURE,
	clean,
	type FhirResource,
	getPatientManifest,
	KEPT_FINDING,
	LAB_DECIMALS,
	loadResources,
	mainCoding,
	MINOR_CONDITION,
	prettyUnit,
	pyRound,
	resourceDate,
	shortLabName,
} from './ehr';
import { ageOn } from './rules';

export interface PatientRecord {
	id: string;
	fhirId: string;
	file: string;
	mrn: string;
	given: string;
	family: string;
	name: string;
	sex: string;
	birthDate: string;
	age: number;
	city: string;
	state: string;
	race: string;
	counts: Record<string, number>;
	total: number;
	problems: { name: string; onset: string; status: string; abated: string; ref: string; kind: 'major' | 'minor'; count: number }[];
	procedures: { name: string; first: string; last: string; count: number; refs: string[] }[];
	labs: Record<string, { name: string; unit: string; points: [string, number, string][]; ref: [number | null, number | null] }>;
	vitals: Record<string, { value: string; date: string; ref: string }>;
	medications: { name: string; status: string; date: string; ref: string }[];
	encounters: { date: string; type: string; class: string; reason: string; ref: string }[];
	notes: { date: string; type: string; ref: string }[];
	exams: string[];
}

const ref = (r: FhirResource) => `${r.resourceType}/${r.id}`;
const disp = (r: FhirResource) => mainCoding(r).display ?? '';
/** Stable sort by record date, oldest first (Python's sorted(..., key=resdate)). */
const byDate = (rs: FhirResource[]) => [...rs].sort((a, b) => (resourceDate(a) < resourceDate(b) ? -1 : resourceDate(a) > resourceDate(b) ? 1 : 0));
/** Python's f'{float}': a whole number keeps one decimal place ("27.0"). */
const pyFloat = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : String(x));

const cache = new Map<string, { sha: string; record: PatientRecord }>();

/** The patient record, or null for a patient that is not in the cohort. */
export async function getPatientRecord(bucket: R2Bucket, patientId: string): Promise<PatientRecord | null> {
	if (!ORDERS.some((o) => o.patientId === patientId)) return null;
	const manifest = await getPatientManifest(bucket, patientId);
	const hit = cache.get(patientId);
	if (hit && hit.sha === manifest.source.sha256) return hit.record;

	const [conds, procs, obs, meds, encs, docs] = await Promise.all(
		['Condition', 'Procedure', 'Observation', 'MedicationRequest', 'Encounter', 'DocumentReference'].map((t) => loadResources(bucket, patientId, t)),
	);
	const p = manifest.patient;
	const record: PatientRecord = {
		id: patientId,
		fhirId: patientId,
		file: manifest.source.file,
		mrn: p.mrn,
		given: p.given,
		family: p.family,
		name: p.name,
		sex: p.gender,
		birthDate: p.birthDate,
		age: ageOn(p.birthDate),
		city: p.city,
		state: p.state,
		race: p.race,
		counts: manifest.counts,
		total: manifest.total,
		problems: problems(conds),
		procedures: procedures(procs),
		labs: labs(obs),
		vitals: vitals(obs),
		medications: medications(meds),
		encounters: byDate(encs)
			.slice(-40)
			.reverse()
			.map((r) => {
				const reason = clean(r.reasonCode?.[0]?.coding?.[0]?.display ?? '');
				return { date: resourceDate(r), type: clean(r.type[0].coding[0].display), class: r.class.code, reason: SOCIAL.test(reason) ? '' : reason, ref: ref(r) };
			}),
		notes: byDate(docs)
			.slice(-10)
			.reverse()
			.map((r) => ({ date: resourceDate(r), type: clean(r.type.coding[0].display), ref: ref(r) })),
		exams: ORDERS.filter((o) => o.patientId === patientId).map((o) => o.acc),
	};
	cache.set(patientId, { sha: manifest.source.sha256, record });
	return record;
}

/** Clinical disorders only, one per name with its latest onset, newest first. */
function problems(conds: FhirResource[]): PatientRecord['problems'] {
	const byName = new Map<string, PatientRecord['problems'][number]>();
	for (const r of conds) {
		const d = disp(r);
		if (d.includes('(finding)') && !KEPT_FINDING.test(d)) continue;
		if (SOCIAL.test(d)) continue;
		const name = clean(d);
		const prev = byName.get(name);
		if (!prev || resourceDate(r) > prev.onset) {
			byName.set(name, {
				name,
				onset: resourceDate(r),
				status: r.clinicalStatus.coding[0].code,
				abated: (r.abatementDateTime ?? '').slice(0, 10),
				ref: ref(r),
				kind: MINOR_CONDITION.test(d) ? 'minor' : 'major',
				count: prev ? prev.count + 1 : 1,
			});
		} else {
			prev.count += 1;
		}
	}
	return [...byName.values()].sort((a, b) => (a.onset < b.onset ? 1 : a.onset > b.onset ? -1 : 0));
}

/** Procedures grouped by name (dental and administrative ones dropped), newest first. */
function procedures(procs: FhirResource[]): PatientRecord['procedures'] {
	const groups = new Map<string, { name: string; first: string; last: string; count: number; rs: FhirResource[] }>();
	for (const r of byDate(procs)) {
		const name = clean(disp(r));
		if (ADMIN_PROCEDURE.test(name)) continue;
		const g = groups.get(name) ?? { name, first: resourceDate(r), last: resourceDate(r), count: 0, rs: [] };
		groups.set(name, g);
		g.last = resourceDate(r);
		g.count += 1;
		g.rs = [...g.rs, r].slice(-3);
	}
	return [...groups.values()]
		.map(({ rs, ...g }) => ({ ...g, refs: rs.map(ref) }))
		.sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : 0));
}

/** Lab series per short name from the last 12 years, at most 24 points each. */
function labs(obs: FhirResource[]): PatientRecord['labs'] {
	const since = String(Number(TODAY.slice(0, 4)) - 12);
	const out: PatientRecord['labs'] = {};
	for (const r of byDate(obs)) {
		if (!r.valueQuantity || r.category?.[0]?.coding?.[0]?.code !== 'laboratory') continue;
		const short = shortLabName(disp(r));
		if (!short) continue;
		const dt = resourceDate(r);
		if (dt < since) continue;
		const s = (out[short] ??= { name: short, unit: prettyUnit(r.valueQuantity.unit), points: [], ref: [null, null] });
		s.points.push([dt, pyRound(r.valueQuantity.value, LAB_DECIMALS[short] ?? 1), ref(r)]);
	}
	for (const s of Object.values(out)) {
		s.points = s.points.slice(-24);
		s.ref = REF_RANGES[s.name] ?? [null, null];
	}
	return out;
}

/** Latest smoking status, BMI and blood pressure. */
function vitals(obs: FhirResource[]): PatientRecord['vitals'] {
	const latest = (pattern: RegExp) => {
		let best: FhirResource | undefined;
		for (const r of obs) if (pattern.test(disp(r)) && (!best || resourceDate(r) > resourceDate(best))) best = r;
		return best;
	};
	const out: PatientRecord['vitals'] = {};
	const smoke = latest(/Tobacco smoking status/);
	if (smoke) out.Smoking = { value: clean(smoke.valueCodeableConcept.coding[0].display), date: resourceDate(smoke), ref: ref(smoke) };
	const bmi = latest(/Body mass index/);
	if (bmi) {
		const v = bmi.valueQuantity.value;
		out.BMI = { value: Math.abs(v) >= 100 ? String(pyRound(v)) : pyFloat(pyRound(v, 1)), date: resourceDate(bmi), ref: ref(bmi) };
	}
	const bp = latest(/Blood pressure panel/);
	if (bp?.component) {
		const part = (k: string) => bp.component.find((c: FhirResource) => (c.code.coding[0].display as string).includes(k))?.valueQuantity.value;
		out['Blood pressure'] = { value: `${pyRound(part('Systolic'))}/${pyRound(part('Diastolic'))} mmHg`, date: resourceDate(bp), ref: ref(bp) };
	}
	return out;
}

/** One entry per medication name with its latest request; active first, then newest. */
function medications(meds: FhirResource[]): PatientRecord['medications'] {
	const byName = new Map<string, { name: string; status: string; date: string; ref: string }>();
	for (const r of byDate(meds)) {
		const name = disp(r);
		if (!name) continue;
		byName.set(name, { name, status: r.status, date: resourceDate(r), ref: ref(r) });
	}
	const rank = (m: { status: string; date: string }) => [m.status === 'active' ? 0 : 1, -Number(m.date.replaceAll('-', '') || 0)];
	return [...byName.values()].sort((a, b) => {
		const [x, y] = [rank(a), rank(b)];
		return x[0] - y[0] || x[1] - y[1];
	});
}
