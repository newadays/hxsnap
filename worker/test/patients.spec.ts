/**
 * The Patient-section record, ported from build.py, must match Johnathon Cronin's entry in
 * the replay's data.js, apart from the documented differences (id, method, seedCondition).
 */
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import replayJs from '../../public/data.js?raw';
import { getPatientRecord } from '../src/patients';

const fixtures = import.meta.glob('./fixtures/fhir/*/*', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const PID = '99b810dd-554d-266d-a019-0c26ed17afd8';
const replay = JSON.parse(replayJs.slice(replayJs.indexOf('{'), replayJs.lastIndexOf('}') + 1));

beforeAll(async () => {
	for (const [path, body] of Object.entries(fixtures)) await env.FHIR.put(path.replace('./fixtures/', ''), body);
});

describe('getPatientRecord', () => {
	it("matches the replay's record for Johnathon Cronin", async () => {
		const got = await getPatientRecord(env.FHIR, PID);
		const { id: _id, method: _m, seedCondition: _s, ...want } = replay.patients.find((p: { fhirId: string }) => p.fhirId === PID);
		const { id, ...rest } = got!;
		expect(id).toBe(PID);
		expect(rest).toEqual(want);
	});

	it('returns null for a patient outside the cohort', async () => {
		expect(await getPatientRecord(env.FHIR, '00000000-0000-0000-0000-000000000000')).toBeNull();
	});
});
