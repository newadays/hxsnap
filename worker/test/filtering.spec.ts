/**
 * Filtering on ACC-260418. Social history used to be withheld; it is part of the record now,
 * and a social-history fact is checked like any other: it stands when it cites the record that
 * states it, and is dropped when it cites nothing or a record about something else. Whether it
 * bears on the exam is the model's call (prompts), scored on live runs.
 */
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { type AgentEvent, type Briefing, runAgent } from '../src/agent';
import { getOrder } from '../src/config';
import { getFhirResources } from '../src/ehr';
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

	it('the tools return social history', async () => {
		const listed = (await getFhirResources(env.FHIR, PID, 'Condition', { limit: 500 })).map((r) => r.display.toLowerCase());
		for (const name of ['Stress', 'Victim of intimate partner abuse', 'Full-time employment']) expect(listed, name).toContain(name.toLowerCase());
	});

	it('keeps a social-history fact that cites its record, and drops one without a source or citing another record', async () => {
		const conditions = await getFhirResources(env.FHIR, PID, 'Condition', { limit: 500 });
		const abuse = conditions.find((r) => r.display === 'Victim of intimate partner abuse')!;
		const stroke = conditions.find((r) => /cerebrovascular/i.test(r.display))!;
		const fake = fakeClaude({
			retrieve: () => ({
				stop_reason: 'tool_use',
				content: [toolUse('q', 'state_clinical_question', { question: 'Evaluate for acute infarct.' }), toolUse('c', 'get_fhir_resource', { resource_type: 'Condition' })],
			}),
			facts: () =>
				text({
					clinical_question: 'Evaluate for acute infarct.',
					sections: [
						{
							key: 'history',
							items: [
								{ text: `${abuse.display} · ${abuse.date.slice(0, 4)}`, sources: [abuse.ref], quotes: [] },
								{ text: 'Full-time employment', sources: [], quotes: [] },
								{ text: 'Stress · since 2020', sources: [stroke.ref], quotes: [] },
							],
						},
					],
					conflicts: [],
					gaps: [],
				}),
			history: () => text({ text: '65-year-old man. Evaluate for acute infarct.', fact_refs: ['P', 'Q'] }),
		});
		const events: AgentEvent[] = [];
		const summary = await runAgent({ ...env, ANTHROPIC_API_KEY: 'test-key' }, ACC, (e) => events.push(e), { fetcher: fake.fetcher, fresh: true });
		const briefing = events.find((e) => e.event === 'briefing')!.data as Briefing;
		const history = briefing.sections.find((s) => s.key === 'history')!.items.map((i) => ('text' in i ? i.text : ''));
		expect(history).toEqual([`${abuse.display} · ${abuse.date.slice(0, 4)}`]);
		expect(summary.dropped.map((d) => d.reason)).toEqual(['no source', expect.stringMatching(/^(date 2020|names "Stress")/)]);
	});
});
