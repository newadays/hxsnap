/**
 * Filtering: the must_not_include items in the fixture for ACC-260418 never reach a briefing.
 * Social history never leaves the tools, and a fact naming it cannot be verified, so it is
 * dropped. (Left-out conditions are a relevance call the model makes; the evaluation scores
 * those, on live runs.)
 */
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { type AgentEvent, type Briefing, runAgent } from '../src/agent';
import { PROFILES, getOrder } from '../src/config';
import { CLINICAL_TYPES, getDocument, getFhirResources, loadResources } from '../src/ehr';
import fixture from './fixtures/ACC-260418.json';
import { fakeClaude, seedFhir, text, toolUse } from './helpers';

const ACC = 'ACC-260418';
const PID = getOrder(ACC)!.patientId;
const social = fixture.must_not_include.filter((m) => m.kind === 'social').flatMap((m) => m.names!);

beforeAll(seedFhir);

describe('must_not_include for ACC-260418', () => {
	it('has social history to test with', () => {
		expect(social).toEqual(expect.arrayContaining(['Stress', 'Victim of intimate partner abuse', 'Full-time employment']));
	});

	it('no tool returns a social-history item under any type', async () => {
		for (const type of CLINICAL_TYPES) {
			for (const r of await getFhirResources(env.FHIR, PID, type, { limit: 500 })) {
				expect(social.map((s) => s.toLowerCase()), `${type}: ${r.display}`).not.toContain(r.display.toLowerCase());
			}
		}
	});

	it('no note text lists a social-history item', async () => {
		for (const type of ['DocumentReference', 'DiagnosticReport']) {
			for (const r of await loadResources(env.FHIR, PID, type)) {
				const doc = await getDocument(env.FHIR, PID, `${type}/${r.id}`);
				for (const name of social) expect(doc?.text?.toLowerCase() ?? '', `${type}/${r.id}`).not.toContain(`${name.toLowerCase()} (`);
			}
		}
	});

	it('drops facts that name social history, with or without a source or a date', async () => {
		const shown = await getFhirResources(env.FHIR, PID, 'Condition', { match: PROFILES.neuro.cond });
		const fake = fakeClaude({
			retrieve: () => ({
				stop_reason: 'tool_use',
				content: [
					toolUse('q', 'state_clinical_question', { question: 'Evaluate for acute infarct.' }),
					toolUse('c', 'get_fhir_resource', { resource_type: 'Condition', match: PROFILES.neuro.cond }),
				],
			}),
			facts: () =>
				text({
					clinical_question: 'Evaluate for acute infarct.',
					sections: [
						{
							key: 'history',
							items: [
								{ text: shown[0].display, sources: [shown[0].ref] },
								...social.map((name, i) => ({ text: i % 3 === 0 ? name : `${name} · since 2020`, sources: i % 2 ? [] : [shown[0].ref] })),
							],
						},
					],
				}),
			history: () => text({ text: '65-year-old man with a prior cerebrovascular accident. Evaluate for acute infarct.', fact_refs: ['P', 'H1', 'Q'] }),
		});
		const events: AgentEvent[] = [];
		await runAgent({ ...env, ANTHROPIC_API_KEY: 'test-key' }, ACC, (e) => events.push(e), { fetcher: fake.fetcher, fresh: true });
		const briefing = events.find((e) => e.event === 'briefing')!.data as Briefing;
		const lines = briefing.sections.flatMap((s) => s.items.map((i) => ('text' in i ? i.text : i.lab).toLowerCase()));
		for (const name of social) expect(lines.some((l) => l.includes(name.toLowerCase())), name).toBe(false);
		expect(lines).toContain(shown[0].display.toLowerCase());
	});
});
