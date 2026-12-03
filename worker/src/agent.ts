/**
 * The live HxSnap agent: a five-stage orchestrator over the synthetic EHR (a FHIR server, or R2).
 *
 *   1. Retrieve patient records. Code looks up the order, profile and manifest and fetches the
 *      lab panel and safety records. The model states the clinical question and calls
 *      get_fhir_resource and read_notes (at most MAX_TOOL_CALLS calls, every argument
 *      validated): coded records, and the free text of notes and reports.
 *   2. Extract relevant clinical facts. The model answers with JSON (FACTS_SCHEMA). Lab items
 *      come from code.
 *   3. Verify, in code: drop facts and conflicts whose sources the model was not shown, whose
 *      quotes are not in the notes they cite, or whose dates and numbers are not in those
 *      sources (one repair round); add code's safety checks on coded records.
 *   4. Generate the clinical history from the verified facts; the prompt says what belongs in
 *      it. A draft with a number or date not in the facts it cites is rejected in code; then a
 *      second model pass (REVIEW_SYSTEM) checks what it says against the facts and their quotes.
 *      Errors are rewritten; one still there on the last attempt blocks the history only when a
 *      second, independent review finds it too. A draft over MAX_WORDS gets one rewrite.
 *   5. Ready to send to the report. No model call: the interface engine delivers it.
 *
 * Events, sent as server-sent events: step, stage, briefing, history_draft, done, error.
 * Finished runs are cached in KV.
 */
import { addUsage, callClaude, type ClaudeConfig, ClaudeError, type ClaudeResponse, type ContentBlock, type Message, textOf, toolUses, type Usage } from './claude';
import { getOrder, type Order, type Profile, PROFILES, TODAY } from './config';
import { isLocal } from './local';
import { type CompactRecord, documentsOnFile, EhrError, getFhirResources, getPatientManifest, type Manifest, readNotes, scanSource } from './ehr';
import type { SystemPrompts } from './promptstore';
import { AGENT_SYSTEM, ASK_SCHEMA, ASK_SYSTEM, askPrompt, extractPrompt, FACTS_SCHEMA, HISTORY_SCHEMA, HISTORY_SYSTEM, historyPrompt, PROMPT_VERSION, repairPrompt, retrievePrompt, REVIEW_SCHEMA, REVIEW_SYSTEM, reviewPrompt, TOOLS } from './prompts';
import { BudgetError, NO_KEY_MESSAGE, NoKeyError } from './spend';
import { ageOn, ageSex, type Chart, checks, type Checks, type Discrepancy, fmt, type Item, type LabItem, labNames, labSection, SECTION_TITLES, type SectionKey, sinceFor, technique } from './rules';
import { type Evidence, evidenceFrom, evidenceIn, mentionsDate, mergeEvidence, nameUnsupported, sentences, unsupported } from './verify';

export const MAX_TOOL_CALLS = 12;
const RECORDS_PER_RESULT = 150;
const EXTRA_ROUNDS = 2;
const MAX_ITEMS = 8;
const MAX_GAPS = 5;
/** The history's hard limit; the prompt asks for about 30 words. */
export const MAX_WORDS = 40;
/** Drafts of the history before it is withheld (each checked by code, then reviewed). */
const HISTORY_ATTEMPTS = 4;
const REL_TYPES = ['Condition', 'Observation', 'Procedure', 'MedicationRequest', 'Encounter', 'DocumentReference'];
const MODEL_SECTIONS: SectionKey[] = ['history', 'imaging', 'pathology', 'procedures', 'medications', 'safety'];
const CACHE_TTL = 60 * 60 * 24 * 30;

/** build.py's question per profile, used only if the model never states one. */
const DEFAULT_QUESTION: Record<string, string> = {
	onc_chest: 'Evaluate for thoracic metastatic disease.',
	onc_abdomen: 'Evaluate the operative bed and for abdominal or pelvic metastatic disease.',
	onc_brain: 'Evaluate for intracranial metastatic disease.',
	chest: 'Evaluate for an acute cardiopulmonary process.',
	neuro: 'Evaluate for acute infarct.',
	abd_pain: 'Evaluate for an acute abdominal or pelvic process.',
	onc_prostate: 'Evaluate for local recurrence.',
};

export interface AgentEnv {
	FHIR: R2Bucket;
	RUNS: KVNamespace;
	ANTHROPIC_API_KEY: string;
	MODEL: string;
	EFFORT: string;
	/** The scanned-document index (ehr/docindex), on the simulated EHR only. */
	SCANS_URL?: string;
	/** A local model's server, when MODEL is "local:<name>" (src/settings.ts). */
	LOCAL_BASE_URL?: string;
	LOCAL_MODEL_KEY?: string;
}

export type Actor = 'agent' | 'model' | 'ehr' | 'clinician';
export interface Step {
	frm: Actor;
	to: Actor;
	chip: string;
	payload: unknown;
	stage: number;
}

export interface Briefing {
	acc: string;
	question: string;
	profileName: string;
	sections: { key: SectionKey; title: string; items: (Item | LabItem)[] }[];
	missing: string[];
	discrepancies: Discrepancy[];
	leftOut: string[];
	leftOutCount: number;
	screened: number;
	kept: number;
	technique: string;
	metrics: { resourceTypes: number; screened: number; kept: number };
	/** The notes and scanned documents the agent read, by ref, for the citations' labels and the
	    Documents list: cited when a line here relies on it; a scan's page for each quote. */
	docs?: Record<string, BriefingDoc>;
}

export interface BriefingDoc {
	title: string;
	date: string;
	cited: boolean;
	/** Scanned (OCR text): its pages, and the page each quoted passage is on. */
	scan?: { pages: number; quotePage: Record<string, number> };
}

export type AgentEvent =
	| { event: 'step'; data: Step }
	| { event: 'stage'; data: { stage: number; status: 'running' | 'complete' | 'failed'; detail: string } }
	| { event: 'briefing'; data: Briefing }
	| { event: 'history_draft'; data: { text: string; fact_refs: string[] } }
	/** The history is verified and ready to send to the dictation system. */
	| { event: 'done'; data: Record<string, never> }
	| { event: 'error'; data: { stage: number; message: string; partial: boolean; code?: 'no_api_key' } };

export interface RunSummary {
	acc: string;
	ok: boolean;
	cached: boolean;
	model: string;
	promptVersion: string;
	bundleSha256: string;
	/** Milliseconds per stage and in total. */
	ms: Record<string, number>;
	usage: Usage;
	toolCalls: number;
	dropped: { section: string; text: string; reason: string }[];
}

export interface RunOptions {
	/** Skip the cache and run the model again. */
	fresh?: boolean;
	fetcher?: typeof fetch;
	/** Per model call; defaults to 60 s. */
	timeoutMs?: number;
	/** The whole run; past it, the run stops with what is verified so far. Defaults to 90 s. */
	budgetMs?: number;
	/** Steering: the radiologist's focus and standing preferences, one line each. */
	guidance?: string[];
	/** Do not cache the finished run (evaluation runs). */
	noCache?: boolean;
	/** Serve a cached run only: the day's model budget is spent, or (noKey) the signed-in user has
	 * no Claude API key of their own (spend.ts, keys.ts). */
	cacheOnly?: boolean;
	noKey?: boolean;
	/** The system prompts, as an administrator edited them (promptstore.ts); built-in otherwise. */
	prompts?: SystemPrompts;
	/** A rewrite that changes only how the history reads (shorter, the radiologist's style): write
	 * it again from this briefing, the last run's verified facts, with the same checks and review.
	 * The chart is not read again, so it cannot add a fact the briefing does not have. Not cached. */
	fromBriefing?: Briefing;
}

const BUILTIN_PROMPTS: SystemPrompts = { agent: AGENT_SYSTEM, history: HISTORY_SYSTEM, review: REVIEW_SYSTEM, ask: ASK_SYSTEM, tag: '' };

export class AgentError extends Error {
	constructor(
		readonly stage: number,
		message: string,
	) {
		super(message);
		this.name = 'AgentError';
	}
}

export function cacheKey(acc: string, bundleSha256: string, model: string, guidance: string[] = [], promptTag = ''): string {
	const steer = guidance.length ? `:g${hash(guidance.join('\n'))}` : '';
	// Prompts an administrator edited (promptstore.ts) are a different prompt version.
	const edited = promptTag ? `:p${promptTag}` : '';
	return `run:${acc}:${bundleSha256.slice(0, 16)}:${PROMPT_VERSION}${edited}:${model}${steer}`;
}

/** FNV-1a, 32 bits, as hex: a short cache-key part, not a security hash. */
function hash(s: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
	return (h >>> 0).toString(16).padStart(8, '0');
}

interface CachedRun {
	events: AgentEvent[];
	summary: RunSummary;
}

/** Run (or replay from cache) the agent for one accession, sending each event to `emit`. */
export async function runAgent(env: AgentEnv, acc: string, emit: (e: AgentEvent) => unknown, opts: RunOptions = {}): Promise<RunSummary> {
	const order = getOrder(acc);
	if (!order) throw new EhrError('not_found', `unknown accession ${acc}`);
	const manifest = await getPatientManifest(env.FHIR, order.patientId);
	const key = cacheKey(acc, manifest.source.sha256, env.MODEL, opts.guidance, opts.prompts?.tag);
	if (!opts.fresh && !opts.fromBriefing) {
		const hit = await env.RUNS.get<CachedRun>(key, 'json');
		if (hit) {
			for (const e of hit.events) await emit(e);
			return { ...hit.summary, cached: true };
		}
	}
	if (opts.cacheOnly) throw opts.noKey ? new NoKeyError() : new BudgetError();
	const run = new Run(env, order, manifest, emit, opts);
	const summary = await run.execute();
	if (summary.ok && !opts.noCache && !opts.fromBriefing) await env.RUNS.put(key, JSON.stringify({ events: run.events, summary } satisfies CachedRun), { expirationTtl: CACHE_TTL });
	return summary;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Everything the rules read, fetched by code. */
export async function loadChart(bucket: R2Bucket, patientId: string, profile: Profile): Promise<Chart> {
	const get = (type: string, query = {}) => getFhirResources(bucket, patientId, type, { limit: 500, ...query });
	const labsSince = String(Number(TODAY.slice(0, 4)) - 12);
	const names = [...new Set([...labNames(profile), 'eGFR', 'Creatinine', 'PSA', 'Hemoglobin A1c'])];
	const [conditions, procedures, medications, encounters, allergies, devices, ...series] = await Promise.all([
		get('Condition'),
		get('Procedure'),
		get('MedicationRequest'),
		get('Encounter', { limit: 40 }),
		get('AllergyIntolerance'),
		get('Device'),
		...names.map((n) => get('Observation', { match: `^${escapeRegExp(n)}$`, since: labsSince, limit: 100 })),
	]);
	const labs: Record<string, CompactRecord[]> = {};
	names.forEach((n, i) => (labs[n] = series[i]));
	return { conditions, procedures, medications, encounters, labs, allergies, devices };
}

export interface Fact {
	id: string;
	text: string;
	/** The records the fact came from. */
	src: string[];
	evidence: Evidence;
	/** Flagged for the radiologist (for medications: listed for contrast safety). */
	flag?: boolean;
	/** The words of the notes the fact came from, for the review pass. */
	quote?: string;
}

class Run {
	readonly events: AgentEvent[] = [];
	private readonly profile: Profile;
	private readonly claudeCfg: ClaudeConfig;
	private readonly usage: Usage = { input_tokens: 0, output_tokens: 0 };
	private readonly ms: Record<string, number> = {};
	private readonly dropped: RunSummary['dropped'] = [];
	/** Records shown to the model in this run: the only refs its facts may cite. */
	private readonly seen = new Map<string, CompactRecord>();
	/** The whole text of every note or report read_notes showed: a fact citing one must quote it. */
	private readonly notes = new Map<string, string>();
	private toolCalls = 0;
	private question = '';
	private chart?: Chart;
	private labs?: { items: LabItem[]; discrepancies: Discrepancy[] };
	private ruleChecks?: Checks;
	/** Conflicts between records and gaps, from the model, verified. */
	private conflicts: Discrepancy[] = [];
	private gaps: string[] = [];
	private briefing?: Briefing;
	private readonly deadline: number;
	private readonly guidance: string[];
	private readonly sys: SystemPrompts;

	constructor(
		private readonly env: AgentEnv,
		private readonly order: Order,
		private readonly manifest: Manifest,
		private readonly emit: (e: AgentEvent) => unknown,
		opts: RunOptions,
	) {
		this.profile = PROFILES[order.profile];
		const effort = ['low', 'medium', 'high'].includes(env.EFFORT) ? (env.EFFORT as ClaudeConfig['effort']) : 'medium';
		// Usage is counted as each call returns, so a call that then fails (refusal, max_tokens)
		// is still in the run's usage and the day's spend.
		const local = isLocal(env.MODEL);
		this.claudeCfg = {
			apiKey: local ? (env.LOCAL_MODEL_KEY ?? '') : env.ANTHROPIC_API_KEY,
			model: env.MODEL,
			baseUrl: env.LOCAL_BASE_URL,
			effort,
			fetcher: opts.fetcher,
			// A local model on modest hardware is slower: each call and the run get longer.
			timeoutMs: opts.timeoutMs ?? (local ? 300_000 : undefined),
			onUsage: (u) => addUsage(this.usage, u),
		};
		this.deadline = Date.now() + (opts.budgetMs ?? (local ? 600_000 : 90_000));
		this.guidance = opts.guidance ?? [];
		this.sys = opts.prompts ?? BUILTIN_PROMPTS;
		this.from = opts.fromBriefing;
	}
	private readonly from?: Briefing;

	/** A style-only rewrite: stages 1 to 3 stand from the last run; stage 4 runs as always. */
	private async rewriteFrom(b: Briefing): Promise<void> {
		this.question = b.question;
		await this.stage(1, 'complete', 'Chart not read again: rewriting from the last run\u2019s verified facts');
		await this.step('clinician', 'agent', 'Rewrite from the verified facts', { guidance: this.guidance }, 1);
		await this.stage(2, 'complete', 'Facts from the last run');
		await this.stage(3, 'complete', 'Verified in the last run');
		await this.sendBriefing(b);
		const t = Date.now();
		await this.writeHistory(this.factList(b));
		this.ms.history = Date.now() - t;
	}

	private async send(e: AgentEvent): Promise<void> {
		this.events.push(e);
		await this.emit(e);
	}

	private step(frm: Actor, to: Actor, chip: string, payload: unknown, stage: number) {
		return this.send({ event: 'step', data: { frm, to, chip, payload, stage } });
	}

	private stage(stage: number, status: 'running' | 'complete' | 'failed', detail: string) {
		return this.send({ event: 'stage', data: { stage, status, detail } });
	}

	private async claude(system: string, messages: Message[], extra: { tools?: boolean; schema?: Record<string, unknown>; maxTokens: number }) {
		const left = this.deadline - Date.now();
		if (left < 1000) throw new ClaudeError('timeout', 'The run ran out of time');
		const res = await callClaude({ ...this.claudeCfg, timeoutMs: Math.min(this.claudeCfg.timeoutMs ?? 60_000, left) }, {
			system,
			messages,
			maxTokens: extra.maxTokens,
			tools: extra.tools ? TOOLS : undefined,
			schema: extra.schema,
		});
		return res;
	}

	async execute(): Promise<RunSummary> {
		const t0 = Date.now();
		let stage = 1;
		let ok = true;
		try {
			if (!this.env.ANTHROPIC_API_KEY && !isLocal(this.env.MODEL)) throw new AgentError(1, NO_KEY_MESSAGE);
			if (this.from) {
				stage = 4;
				await this.rewriteFrom(this.from);
				stage = 5;
				await this.stage(5, 'complete', 'Ready to send to the report');
				await this.send({ event: 'done', data: {} });
				return this.summary(t0, ok);
			}
			let t = Date.now();
			const messages = await this.retrieve();
			this.ms.retrieve = Date.now() - t;
			stage = 2;
			t = Date.now();
			const facts = await this.extract(messages);
			this.ms.extract = Date.now() - t;
			stage = 3;
			t = Date.now();
			const verified = await this.verify(facts, messages);
			this.ms.verify = Date.now() - t;
			stage = 4;
			t = Date.now();
			await this.writeHistory(verified);
			this.ms.history = Date.now() - t;
			stage = 5;
			await this.stage(5, 'complete', 'Ready to send to the report');
			await this.send({ event: 'done', data: {} });
		} catch (err) {
			ok = false;
			if (err instanceof AgentError) stage = err.stage;
			const message = err instanceof AgentError || err instanceof ClaudeError || err instanceof EhrError ? err.message : 'Unexpected error';
			if (!(err instanceof AgentError || err instanceof ClaudeError || err instanceof EhrError)) console.error('agent run failed', err);
			await this.stage(stage, 'failed', message);
			if (!this.briefing && this.chart) await this.sendBriefing(this.buildBriefing(emptySections()));
			await this.send({ event: 'error', data: { stage, message, partial: this.briefing !== undefined } });
		}
		return this.summary(t0, ok);
	}

	private summary(t0: number, ok: boolean): RunSummary {
		this.ms.total = Date.now() - t0;
		return {
			acc: this.order.acc,
			ok,
			cached: false,
			model: this.env.MODEL,
			promptVersion: PROMPT_VERSION,
			bundleSha256: this.manifest.source.sha256,
			ms: this.ms,
			usage: this.usage,
			toolCalls: this.toolCalls,
			dropped: this.dropped,
		};
	}

	// ---------------------------------------------------------------- stage 1

	private async retrieve(): Promise<Message[]> {
		const { order, profile, manifest } = this;
		await this.stage(1, 'running', 'Searching the record for this exam');
		await this.step('clinician', 'agent', `Accession opened: ${order.acc}`, {
			event: 'accession_opened',
			accession: order.acc,
			exam: order.exam,
			indication_on_order: order.indication,
			priority: order.priority,
		}, 1);
		await this.step('agent', 'agent', `Study identified: ${profile.name}`, {
			modality: order.modality,
			anatomy: order.anatomy,
			profile: order.profile,
			contrast: profile.contrast ?? 'none',
		}, 1);
		await this.step('agent', 'ehr', 'Tool call: get_patient_manifest', { name: 'get_patient_manifest', args: { patient_id: order.patientId } }, 1);
		await this.step('ehr', 'agent', `Manifest received: ${manifest.total.toLocaleString('en-US')} resources`, Object.fromEntries(Object.entries(manifest.counts).slice(0, 12)), 1);

		const chart = await loadChart(this.env.FHIR, order.patientId, profile);
		this.chart = chart;
		this.labs = labSection(profile, chart);
		this.ruleChecks = checks(order, profile, chart, this.labs.items);
		const labCount = Object.values(chart.labs).reduce((n, l) => n + l.length, 0);
		await this.step('agent', 'ehr', 'Tool call: get_fhir_resource (lab panel and safety records, by code)', {
			name: 'get_fhir_resource',
			labs: labNames(profile),
			also: ['AllergyIntolerance', 'Device'],
		}, 1);
		await this.step('ehr', 'agent', `Lab panel: ${labCount} results across ${this.labs.items.length} tests`, this.labs.items.map((l) => ({ lab: l.lab, last: l.last, unit: l.unit, date: l.date })), 1);

		const male = this.manifest.patient.gender === 'male';
		const age = ageOn(this.manifest.patient.birthDate);
		const counts = Object.entries(manifest.counts)
			.filter(([t]) => !['Claim', 'ExplanationOfBenefit', 'Provenance', 'Patient'].includes(t))
			.map(([t, n]) => `${t}: ${n}`)
			.join(' · ');
		// What reports and scans exist, so an old one is not lost behind newer notes (a listing, no text).
		const onFile = await documentsOnFile(this.env.FHIR, this.order.patientId, scanSource(this.env)).catch(() => '');
		const prompt = retrievePrompt({
			acc: order.acc,
			exam: order.exam,
			indication: order.indication,
			priority: order.priority,
			orderedBy: order.orderedBy,
			studyDate: TODAY,
			patient: ageSex(this.manifest.patient.birthDate, this.manifest.patient.gender),
			profileName: profile.name,
			cond: profile.cond,
			proc: profile.proc,
			meds: profile.meds,
			since: sinceFor(profile),
			lookback: profile.lookback,
			contrast: profile.contrast ?? 'none',
			labPanel: labNames(profile),
			labs: this.labs.items.map((l) => `${l.lab}: ${l.trend.length} shown, last ${l.last} ${l.unit} on ${l.date}${l.note ? `; ${l.note}` : ''}`).join('\n'),
			safety: [...this.ruleChecks.safety.map((x) => x.text), ...this.ruleChecks.missing].join('\n'),
			counts,
			onFile,
			maxCalls: MAX_TOOL_CALLS,
			guidance: this.guidance,
		});
		if (this.guidance.length) await this.step('clinician', 'agent', 'Steering from the radiologist', { guidance: this.guidance }, 1);
		await this.step('agent', 'model', 'Work out the clinical question and choose the records to fetch', {
			task: 'plan_retrieval',
			exam: order.exam,
			indication: order.indication,
			profile: order.profile,
			available: Object.fromEntries(REL_TYPES.map((t) => [t, manifest.counts[t] ?? 0])),
		}, 1);

		const messages: Message[] = [{ role: 'user', content: prompt }];
		let res = await this.claude(this.sys.agent, messages, { tools: true, maxTokens: 2000 });
		messages.push({ role: 'assistant', content: res.content });
		if (!toolUses(res).some((u) => u.name.toLowerCase() === 'get_fhir_resource')) {
			// Answer any call it did make (such as the question) before nudging it.
			const answered = await this.runTools(res, 1);
			messages.push({ role: 'user', content: [...answered, { type: 'text', text: 'Call get_fhir_resource now for the records this exam needs, all in one reply.' }] });
			res = await this.claude(this.sys.agent, messages, { tools: true, maxTokens: 2000 });
			messages.push({ role: 'assistant', content: res.content });
			if (!toolUses(res).length) throw new AgentError(1, 'The model did not request any records');
		}
		const results = await this.runTools(res, 1);
		messages.push({ role: 'user', content: [...results, { type: 'text', text: extractPrompt(MAX_TOOL_CALLS - this.toolCalls) }] });

		const screened = REL_TYPES.reduce((n, t) => n + (manifest.counts[t] ?? 0), 0);
		const types = REL_TYPES.filter((t) => manifest.counts[t]).length;
		await this.stage(1, 'complete', `${screened.toLocaleString('en-US')} records screened across ${types} resource types`);
		return messages;
	}

	/** Run the model's tool calls (in parallel), emit their steps in order, return tool results. */
	private async runTools(res: ClaudeResponse, stage: number): Promise<ContentBlock[]> {
		const uses = toolUses(res);
		const outcomes = await Promise.all(
			uses.map(async (use) => {
				const name = use.name.toLowerCase();
				if (name === 'state_clinical_question') {
					const q = typeof use.input.question === 'string' ? use.input.question.trim() : '';
					if (!q || q.length > 300) return { use, error: 'question must be one short sentence' };
					this.question = q;
					return { use, question: q };
				}
				if (name !== 'get_fhir_resource' && name !== 'read_notes') return { use, error: `Unknown tool ${use.name}. The tools are get_fhir_resource, read_notes and state_clinical_question.` };
				if (this.toolCalls >= MAX_TOOL_CALLS) return { use, error: `The limit of ${MAX_TOOL_CALLS} calls is reached. Work with the records you have.` };
				this.toolCalls++;
				try {
					return { use, ...(name === 'read_notes' ? await this.notesForModel(use.input) : await this.fetchForModel(use.input)) };
				} catch (err) {
					if (err instanceof EhrError) return { use, error: err.message };
					throw err;
				}
			}),
		);
		const blocks: ContentBlock[] = [];
		for (const o of outcomes) {
			const type = String(o.use.input.resource_type ?? '');
			if ('question' in o && o.question) {
				await this.step('model', 'agent', `Clinical question: ${o.question}`, { clinical_question: o.question }, stage);
				blocks.push({ type: 'tool_result', tool_use_id: o.use.id, content: 'Recorded.' });
				continue;
			}
			if (o.use.name.toLowerCase() === 'get_fhir_resource') {
				await this.step('agent', 'ehr', `Tool call: get_fhir_resource (${type || 'invalid'})`, { name: 'get_fhir_resource', args: o.use.input }, stage);
			}
			if (o.use.name.toLowerCase() === 'read_notes') {
				const what = typeof o.use.input.ref === 'string' ? 'one note' : typeof o.use.input.match === 'string' ? `"${String(o.use.input.match).slice(0, 60)}"` : 'newest';
				await this.step('agent', 'ehr', `Tool call: read_notes (${what})`, { name: 'read_notes', args: o.use.input }, stage);
				if ('notes' in o && o.notes) {
					await this.step('ehr', 'agent', `Notes and reports: ${o.matched} matched, ${o.notes.length} returned`, o.notes.slice(0, 4).map(({ ref, date, title }) => ({ ref, date, title })), stage);
					blocks.push({ type: 'tool_result', tool_use_id: o.use.id, content: JSON.stringify({ matched: o.matched, returned: o.notes.length, notes: o.notes }) });
					continue;
				}
			}
			if ('error' in o && o.error) {
				await this.step('ehr', 'agent', `${type || 'Tool call'}: request rejected`, { error: o.error }, stage);
				blocks.push({ type: 'tool_result', tool_use_id: o.use.id, content: o.error, is_error: true });
				continue;
			}
			if ('records' in o && o.records) {
				const inRecord = this.manifest.counts[type] ?? 0;
				await this.step('ehr', 'agent', `${type}: ${inRecord.toLocaleString('en-US')} screened, ${o.records.length} returned`, sample(o.records), stage);
				blocks.push({
					type: 'tool_result',
					tool_use_id: o.use.id,
					content: JSON.stringify({ resource_type: type, matched: o.matched, returned: o.records.length, records: o.records }),
				});
			}
		}
		return blocks;
	}

	private async notesForModel(input: Record<string, unknown>) {
		const allowed = new Set(['match', 'since', 'ref', 'about', 'limit']);
		const unknown = Object.keys(input).filter((k) => !allowed.has(k));
		if (unknown.length) throw new EhrError('invalid_argument', `unknown argument: ${unknown.join(', ')}`);
		const { hits, matched, full } = await readNotes(this.env.FHIR, this.order.patientId, input as Parameters<typeof readNotes>[2], scanSource(this.env));
		for (const [ref, d] of full) {
			this.seen.set(ref, d.rec);
			this.notes.set(ref, d.text);
		}
		return { notes: hits, matched };
	}

	private async fetchForModel(input: Record<string, unknown>): Promise<{ records: CompactRecord[]; matched: number }> {
		const allowed = new Set(['resource_type', 'since', 'codes', 'match', 'status', 'limit']);
		const unknown = Object.keys(input).filter((k) => !allowed.has(k));
		if (unknown.length) throw new EhrError('invalid_argument', `unknown argument: ${unknown.join(', ')}`);
		const want = input.limit === undefined ? 100 : input.limit;
		if (!Number.isInteger(want) || (want as number) < 1 || (want as number) > RECORDS_PER_RESULT) {
			throw new EhrError('invalid_argument', `limit must be a whole number from 1 to ${RECORDS_PER_RESULT}`);
		}
		const all = await getFhirResources(this.env.FHIR, this.order.patientId, String(input.resource_type), {
			since: input.since as string | undefined,
			codes: input.codes as string[] | undefined,
			match: input.match as string | undefined,
			status: input.status as string | undefined,
			limit: 500,
		});
		const records = all.slice(0, want as number);
		for (const r of records) this.seen.set(r.ref, r);
		return { records: records.map(forModel), matched: all.length };
	}

	// ---------------------------------------------------------------- stage 2

	private async extract(messages: Message[]): Promise<FactsAnswer> {
		await this.stage(2, 'running', 'Extracting the facts that matter for this exam');
		await this.step('agent', 'model', 'Extract concise facts for each resource', {
			sections: MODEL_SECTIONS,
			rules: ['cite a source for every fact', 'quote the note for every fact from a note', 'never infer a missing date', 'report disagreements as conflicts, do not resolve them'],
		}, 2);
		let retried = false;
		for (let round = 0; round <= EXTRA_ROUNDS + 1; round++) {
			const res = await this.claude(this.sys.agent, messages, { tools: true, schema: FACTS_SCHEMA, maxTokens: 6000 });
			messages.push({ role: 'assistant', content: res.content });
			if (toolUses(res).length) {
				if (round >= EXTRA_ROUNDS) throw new AgentError(2, 'The model kept requesting records instead of answering');
				const more = await this.runTools(res, 2);
				messages.push({ role: 'user', content: [...more, { type: 'text', text: extractPrompt(MAX_TOOL_CALLS - this.toolCalls) }] });
				continue;
			}
			const parsed = parseFacts(textOf(res));
			if (typeof parsed === 'string') {
				if (retried) throw new AgentError(2, `The facts did not match the schema: ${parsed}`);
				retried = true;
				messages.push({ role: 'user', content: `That answer did not match the schema (${parsed}). Answer again with the facts only.` });
				continue;
			}
			if (parsed.clinical_question.trim()) this.question = parsed.clinical_question.trim();
			const n = parsed.sections.reduce((k, s) => k + s.items.length, 0);
			await this.step('model', 'agent', `${plural(n, 'fact')} extracted`, parsed.sections.map((s) => ({ section: s.key, facts: s.items.length })), 2);
			await this.stage(2, 'complete', `${plural(n, 'fact')} extracted, each citing the records it came from`);
			return parsed;
		}
		throw new AgentError(2, 'The model did not return the facts');
	}

	// ---------------------------------------------------------------- stage 3

	private async verify(facts: FactsAnswer, messages: Message[]): Promise<Fact[]> {
		await this.stage(3, 'running', 'Checking every fact against its sources');
		const kept = emptySections();
		const texts = new Set<string>();
		let checked = 0;
		// checked counts the facts the model gave once: a repaired fact is the same fact again.
		const check = (answer: Pick<FactsAnswer, 'sections' | 'conflicts'>, count: boolean) => {
			const rejected: { section: string; text: string; reason: string }[] = [];
			const all = [...answer.sections, { key: 'conflicts', items: answer.conflicts ?? [] }];
			for (const section of all) {
				for (const item of section.items) {
					if (count) checked++;
					const reason = this.keep(section.key, item, kept, texts);
					if (reason) rejected.push({ section: section.key, text: item.text.replace(/\s+/g, ' ').trim().slice(0, 240), reason });
				}
			}
			return rejected;
		};
		const record = (rejected: { section: string; text: string; reason: string }[]) => {
			for (const r of rejected) if (!this.dropped.some((d) => d.text === r.text.slice(0, 200) && d.reason === r.reason)) this.dropped.push({ ...r, text: r.text.slice(0, 200) });
		};
		const first = check(facts, true);
		this.gaps = this.checkGaps(facts.gaps ?? []);
		// The model gets one chance to repair what the checks rejected: quote the words that give a
		// date, say when something was noted, or drop a detail. The repaired facts face the same checks.
		// Dropped: what could not be repaired, and what is still rejected after the repair (a fact
		// the model withdrew shows in the repair step's sent_back list).
		const fixable = first.filter((r) => REPAIRABLE.test(r.reason));
		record(first.filter((r) => !fixable.includes(r)));
		let repairedRun = false;
		if (fixable.length && this.deadline - Date.now() > 20_000) {
			const repaired = await this.repair(messages, fixable);
			if (repaired) {
				repairedRun = true;
				// Repaired: the facts this round added, not every fact the model gave again.
				const size = () => MODEL_SECTIONS.reduce((n, k) => n + kept[k].length, 0) + this.conflicts.length;
				const before = size();
				const again = check(repaired, false);
				record(again);
				await this.step('model', 'agent', `${plural(fixable.length, 'rejected fact')} sent back: ${size() - before} repaired`, { sent_back: fixable, still_rejected: again }, 3);
			}
		}
		if (!repairedRun) record(fixable);
		const briefing = this.buildBriefing(kept);
		const { missing, discrepancies } = briefing;
		const keptCount = MODEL_SECTIONS.reduce((n, k) => n + kept[k].length, 0);
		await this.step('agent', 'agent', 'Verify every fact against its source', {
			facts_checked: checked,
			kept: keptCount,
			dropped: this.dropped,
			missing_information: missing.length,
			discrepancies: discrepancies.length,
		}, 3);
		await this.sendBriefing(briefing);
		await this.stage(
			3,
			'complete',
			`${plural(checked, 'fact')} checked: ${keptCount} kept, ${this.dropped.length} dropped · ${plural(discrepancies.length, 'conflict')} · ${plural(missing.length, 'gap')}`,
		);
		return this.factList(briefing);
	}

	/** Sends the rejected facts back with the reasons; returns the model's corrected facts. */
	private async repair(messages: Message[], rejected: { section: string; text: string; reason: string }[]): Promise<FactsAnswer | null> {
		messages.push({ role: 'user', content: repairPrompt(rejected) });
		const res = await this.claude(this.sys.agent, messages, { tools: true, schema: FACTS_SCHEMA, maxTokens: 4000 });
		messages.push({ role: 'assistant', content: res.content });
		if (toolUses(res).length) return null; // no more record requests at this point
		const parsed = parseFacts(textOf(res));
		return typeof parsed === 'string' ? null : parsed;
	}

	/** Checks one fact and adds it to `kept`; returns why it was rejected, or null. */
	private keep(key: string, item: FactItem, kept: Record<SectionKey, Item[]>, texts: Set<string>): string | null {
		const text = item.text.replace(/\s+/g, ' ').trim();
		// A fact already kept, given again (the repair round often repeats what was kept), is not
		// checked again: a full section would otherwise reject it as one item too many.
		if (texts.has(text.toLowerCase())) return null;
		const src = [...new Set(item.sources.map((s) => s.trim()))];
		const quotes = (item.quotes ?? []).map((q) => q.replace(/\s+/g, ' ').trim()).filter(Boolean);
		const reason = this.rejection(key, text, src, kept, quotes);
		if (reason) return reason;
		texts.add(text.toLowerCase());
		// A fact that names the first of repeated records also cites that record.
		for (const r of [...src]) {
			const rec = this.seen.get(r)!;
			if (rec.firstRef && rec.first && rec.first !== rec.date && mentionsDate(text, rec.first) && !src.includes(rec.firstRef)) src.push(rec.firstRef);
		}
		const flag = key === 'medications' && this.profile.contrast === 'iodinated' && src.some((r) => /metformin/i.test(this.seen.get(r)?.display ?? '')); // firstRef may not be among the records seen
		const quote = src.some((r) => this.notes.has(r)) ? quotes.join(' … ') : undefined;
		if (key === 'conflicts') this.conflicts.push(quote ? { text, src, quote } : { text, src });
		else kept[key as SectionKey].push(quote ? { text, src, flag, quote } : { text, src, flag });
		return null;
	}

	/** Gaps have no source to cite: keep short ones whose dates and numbers some record shown
	 * to the model supports, and none that repeat code's own safety absences. */
	private checkGaps(gaps: string[]): string[] {
		const labRecords = Object.values(this.chart?.labs ?? {}).flat();
		const all = mergeEvidence([...this.seen.values(), ...labRecords].map(evidenceFrom));
		const out: string[] = [];
		for (const g of gaps) {
			const text = g.replace(/\s+/g, ' ').trim();
			const reason = !text ? 'empty' : text.length > 200 ? 'longer than one line' : out.length >= MAX_GAPS ? `more than ${MAX_GAPS} gaps` : unsupported(text, all);
			if (reason) {
				if (text) this.dropped.push({ section: 'gaps', text: text.slice(0, 200), reason });
				continue;
			}
			if (!out.includes(text)) out.push(text);
		}
		return out;
	}

	private rejection(key: string, text: string, src: string[], kept: Record<SectionKey, Item[]>, quotes: string[] = []): string | null {
		if (key !== 'conflicts' && !MODEL_SECTIONS.includes(key as SectionKey)) return 'labs come from code, not the model';
		if (!text) return 'empty';
		if (text.length > 300) return 'longer than one line';
		if (!src.length) return 'no source';
		if (key === 'conflicts' && src.length < 2) return 'a conflict cites only one source; cite each record that disagrees';
		const unseen = src.find((r) => !this.seen.has(r));
		if (unseen) return `cites ${unseen}, which the model was not shown in this run`;
		// A fact from a note or report stands on the words it quotes: each quote must be in a
		// note it cites, and its dates, numbers and name must be in those quotes or in coded records.
		const notes = src.filter((r) => this.notes.has(r));
		if (notes.length && !quotes.length) return 'cites a note without quoting the words that state the fact';
		if (notes.length) {
			const missing = quotes.find((q) => !notes.some((r) => quoteIn(q, this.notes.get(r)!)));
			if (missing) return `quotes "${missing.slice(0, 80)}", which the cited note does not say`;
		}
		const coded = src.filter((r) => !this.notes.has(r)).map((r) => evidenceFrom(this.seen.get(r)!));
		// A cited note's own date counts: an ED visit's reaction or a clinic's finding happened on
		// it. Giving an earlier event the note's date ("~5 yrs ago" written as the note's year) is
		// a matter of meaning, which the review pass checks against the quote.
		const fromNotes = notes.length ? [evidenceIn(quotes.join(' \n ')), ...notes.map((r) => evidenceFrom(this.seen.get(r)!))] : [];
		// A fact may name a cited note or report by its title ("CT angiography chest"): the record's
		// own name, like a coded record's display.
		const named = [...src.map((r) => this.seen.get(r)!), ...(notes.length ? [{ ref: '', date: '', display: quotes.join(' '), code: '', system: '' }] : [])];
		const why = unsupported(text, mergeEvidence([...coded, ...fromNotes])) ?? nameUnsupported(text, named);
		if (why) return why;
		if (key === 'safety' && src.every((r) => this.ruleChecks!.safety.some((i) => i.src.includes(r)))) return 'already in the briefing from code';
		if ((key === 'conflicts' ? this.conflicts : kept[key as SectionKey]).length >= MAX_ITEMS) return `more than ${MAX_ITEMS} items in the section`;
		return null;
	}

	private buildBriefing(kept: Record<SectionKey, Item[]>): Briefing {
		const labs = this.labs!;
		const rules = this.ruleChecks!;
		const sections = (Object.keys(SECTION_TITLES) as SectionKey[]).map((key) => ({
			key,
			title: SECTION_TITLES[key],
			items: key === 'labs' ? labs.items : key === 'safety' ? [...rules.safety, ...kept.safety] : kept[key],
		}));
		const cited = new Set([...kept.history, ...kept.pathology].flatMap((i) => i.src));
		const leftOut = this.chart!.conditions.filter((c) => !cited.has(c.ref)).map((c) => `${c.display} (${c.date ? c.date.slice(0, 4) : 'date not documented'})`);
		const screened = REL_TYPES.reduce((n, t) => n + (this.manifest.counts[t] ?? 0), 0);
		const keptCount = sections.reduce((n, s) => n + s.items.length, 0);
		return {
			acc: this.order.acc,
			question: this.finalQuestion(),
			profileName: this.profile.name,
			sections,
			missing: [...rules.missing, ...this.gaps],
			discrepancies: [...labs.discrepancies, ...this.conflicts],
			leftOut: leftOut.slice(0, 12),
			leftOutCount: leftOut.length,
			screened,
			kept: keptCount,
			technique: technique(this.order),
			metrics: { resourceTypes: REL_TYPES.filter((t) => this.manifest.counts[t]).length, screened, kept: keptCount },
			docs: this.docs([...sections.flatMap((s): { src: string[]; quote?: string }[] => s.items), ...this.conflicts]),
		};
	}

	/** Every note read, with its title and date, whether a line cites it, and for a scan the page
	    each quote is on (scanText labels pages "[page N of M · OCR …]"). */
	private docs(items: { src: string[]; quote?: string }[]): Record<string, BriefingDoc> {
		const out: Record<string, BriefingDoc> = {};
		for (const [ref, text] of this.notes) {
			const rec = this.seen.get(ref);
			const doc: BriefingDoc = { title: rec?.display ?? 'Note', date: rec?.date ?? '', cited: false };
			const pages = text.split(/^\[page (\d+) of \d+[^\]]*\]\n?/m);
			if (pages.length > 1) doc.scan = { pages: (pages.length - 1) / 2, quotePage: {} };
			for (const it of items) {
				if (!it.src.includes(ref)) continue;
				doc.cited = true;
				if (!doc.scan || !it.quote) continue;
				for (const q of it.quote.split(' … ')) {
					for (let i = 1; i < pages.length; i += 2) if (quoteIn(q, pages[i + 1])) { doc.scan.quotePage[q] = Number(pages[i]); break; }
				}
			}
			out[ref] = doc;
		}
		return out;
	}

	private async sendBriefing(b: Briefing) {
		this.briefing = b;
		await this.send({ event: 'briefing', data: b });
	}

	private finalQuestion(): string {
		const q = /^evaluate\b/i.test(this.question) ? this.question : DEFAULT_QUESTION[this.order.profile];
		return /[.?!]$/.test(q) ? q : `${q}.`;
	}

	/** Verified facts with ids, for the history writer. */
	private factList(b: Briefing): Fact[] {
		return briefingFacts(b, this.manifest.patient);
	}

	// ---------------------------------------------------------------- stage 4

	private async writeHistory(facts: Fact[]): Promise<void> {
		await this.stage(4, 'running', 'Drafting the Clinical History from verified facts');
		await this.step('agent', 'model', 'Write the clinical history', {
			style: `history and question in at most ${MAX_WORDS} words, report-ready`,
			facts: facts.length,
		}, 4);
		const list = factLines(facts, false);
		const messages: Message[] = [{ role: 'user', content: historyPrompt(this.order.exam, this.order.indication, this.finalQuestion(), list, this.guidance) }];
		let draft: { text: string; fact_refs: string[] } | null = null;
		let lastReason = '';
		// Provenance (code) and misstatements the review proves (it quotes the wrong words) always
		// reject a draft. A draft over MAX_WORDS, or one the review says leaves out a key fact, gets
		// a rewrite and is accepted on the last attempt rather than block the history. Four
		// attempts: the first is often rejected for length alone, before any review.
		for (let attempt = 0; attempt < HISTORY_ATTEMPTS && !draft; attempt++) {
			const last = attempt === HISTORY_ATTEMPTS - 1;
			const res = await this.claude(this.sys.history, messages, { schema: HISTORY_SCHEMA, maxTokens: 1500 });
			messages.push({ role: 'assistant', content: res.content });
			const candidate = parseHistory(textOf(res));
			let reason = typeof candidate === 'string' ? candidate : historyProblem(candidate, facts, { sentences: false });
			let style: string | null = null;
			if (!reason && typeof candidate !== 'string') {
				const words = candidate.text.split(/\s+/).filter(Boolean).length;
				const n = sentences(candidate.text).length;
				if (words > MAX_WORDS) style = `it has ${words} words; keep it under ${MAX_WORDS} by dropping what does not bear on the clinical question.`;
				// Like length, a fourth sentence is asked about again, never a reason to withhold the history.
				else if (n > 3) style = `it has ${n} sentences; write 1 to 3.`;
				// A draft that will be rewritten for length anyway is not reviewed yet.
				if (!style || last) {
					const first = await this.review('history', candidate.text, facts);
					let { errors } = first;
					const { omissions, ignored } = first;
					await this.step('model', 'agent', errors.length ? 'Review: the draft misstates the facts' : omissions.length ? 'Review: a rewrite is suggested' : 'Review: the draft matches the facts', { errors, omissions, ignored }, 4);
					// Before a history is withheld, a second, independent review must find the same
					// error. A real misstatement is found twice; one reviewer's misreading rarely is.
					// A review that cannot be read is never approval: the first one's errors stand.
					if (errors.length && last && !first.unreadable) {
						const second = await this.review('history', candidate.text, facts);
						const confirmed = second.unreadable ? errors : first.found.filter((a) => second.found.some((b) => sameWords(a.words, b.words))).map((a) => a.error);
						await this.step('model', 'agent', confirmed.length ? 'Second review: the error is confirmed' : 'Second review: no error confirmed; draft accepted', { first: errors, second: second.errors, confirmed }, 4);
						errors = confirmed;
					}
					if (errors.length) reason = errors.join(' ');
					else if (omissions.length) style = omissions.join(' ');
				}
			}
			lastReason = reason ?? (last ? '' : (style ?? ''));
			if (!lastReason && typeof candidate !== 'string') {
				draft = candidate;
				if (style) await this.step('agent', 'agent', 'Draft accepted with a style note', { note: style }, 4);
				break;
			}
			await this.step('agent', 'agent', 'Draft rejected; asking for a corrected one', { reason: lastReason }, 4);
			// A misstatement or a provenance problem: fix those words and keep the rest, since a free
			// rewrite brings new errors in. Length and omissions: rewrite as asked.
			const fix = reason ? ' Change only what this names (rewording or removing those words) and keep the rest of the draft as it was.' : '';
			messages.push({ role: 'user', content: `That draft was rejected: ${lastReason} Write it again following the rules.${fix}` });
		}
		if (!draft) throw new AgentError(4, `The drafted history did not pass verification: ${lastReason}`);
		await this.step('model', 'agent', 'Clinical history drafted', { clinical_history: draft.text, fact_refs: draft.fact_refs }, 4);
		await this.send({ event: 'history_draft', data: draft });
		await this.step('agent', 'clinician', 'Briefing shown and Clinical History filled', {
			report_field: 'CLINICAL HISTORY',
			status: 'ready to send to the report',
		}, 4);
		await this.stage(4, 'complete', 'Briefing ready and Clinical History drafted');
	}

	/** The second model pass: what the text says, checked against the facts and their quotes. */
	private async review(kind: 'history' | 'answer', text: string, facts: Fact[]): Promise<Review> {
		const res = await this.claude(this.sys.review, [{ role: 'user', content: reviewPrompt(kind, { exam: this.order.exam, indication: this.order.indication, question: this.finalQuestion(), facts: factLines(facts, true), text, guidance: this.guidance }) }], { schema: REVIEW_SCHEMA, maxTokens: 1500 });
		return parseReview(textOf(res), text, facts);
	}
}

/** Why a history fails the code checks (shape and provenance), or null. With sentences: false
 * the sentence count is left to the caller, which treats it as style (asks again, then accepts). */
function historyProblem(draft: { text: string; fact_refs: string[] }, facts: Fact[], opts: { sentences?: boolean } = {}): string | null {
	const text = draft.text.trim();
	if (!text) return 'the history is empty.';
	if (text.length > 700) return 'the history is longer than three sentences should be.';
	const n = sentences(text).length;
	if (n > 3 && opts.sentences !== false) return `it has ${n} sentences; write 1 to 3.`;
	const byId = new Map(facts.map((f) => [f.id, f]));
	const cited = draft.fact_refs.map((r) => byId.get(r.trim())).filter((f): f is Fact => f !== undefined);
	if (!cited.length) return 'fact_refs lists no known fact ids.';
	const why = unsupported(text, mergeEvidence(cited.map((f) => f.evidence)));
	return why ? `${why}.` : null;
}

/** Facts as numbered lines for the model; with quotes, for the review pass. */
function factLines(facts: Fact[], quotes: boolean): string {
	return facts
		.map((f) => `${f.id}: ${f.text}${f.id.startsWith('M') && f.flag ? ' [listed for contrast safety]' : ''}${quotes && f.quote ? ` [note says: "${f.quote}"]` : ''}`)
		.join('\n');
}

export interface Review {
	/** Misstatements whose quoted words are in the text: these block it. */
	errors: string[];
	/** The same misstatements with the words they quote, to compare two reviews. */
	found: { words: string; error: string }[];
	/** Key facts left out, or what the history rules keep beside it: a rewrite is asked for, never required. */
	omissions: string[];
	/** The review could not be read: it counts as no review, never as approval. */
	unreadable: boolean;
	/** Misstatements whose words the text does not contain, or that name an unknown fact. */
	ignored: string[];
}

/**
 * The review's problems, held to evidence: a misstatement counts only when the words it
 * quotes are in the text, and either the words of the fact it contradicts are in that fact (or
 * its note quote), or it names no fact at all ("no fact says this").
 * A review that cannot be read counts as no review, never as approval: the text is rewritten.
 */
export function parseReview(raw: string, text: string, facts: Fact[]): Review {
	const out: Review = { errors: [], found: [], omissions: [], unreadable: false, ignored: [] };
	let problems: unknown;
	try {
		problems = (JSON.parse(raw) as { problems?: unknown }).problems;
	} catch {
		problems = undefined;
	}
	if (!Array.isArray(problems)) return { ...out, unreadable: true, errors: ['The review could not be read; write the text again following the rules.'] };
	const byId = new Map(facts.map((f) => [f.id, f]));
	for (const p of problems as { kind?: unknown; words?: unknown; fact?: unknown; fact_says?: unknown; fix?: unknown }[]) {
		if (!p || typeof p.fix !== 'string' || !p.fix.trim()) continue;
		const fix = p.fix.trim();
		if (p.kind === 'omission' || p.kind === 'out_of_scope') {
			// Both ask for a rewrite and never block: a key fact left out, or kidney function, a gap
			// or the current visit put in when the guidance did not ask for it.
			out.omissions.push(fix);
			continue;
		}
		const words = typeof p.words === 'string' ? p.words.trim() : '';
		const fact = typeof p.fact === 'string' ? p.fact.trim() : '';
		const factSays = typeof p.fact_says === 'string' ? p.fact_says.trim() : '';
		const said = words.length >= 3 && quoteIn(words, text);
		// A contradiction must quote the fact it contradicts, and code finds the quote in that
		// fact or its note: a reviewer that agrees with the fact (and would only word it
		// differently) has nothing to quote. "No fact says this" names no fact and quotes nothing.
		const f = byId.get(fact);
		const grounded = fact ? !!f && factSays.length >= 3 && quoteIn(factSays, `${f.text} ${f.quote ?? ''}`) : !factSays;
		if (p.kind === 'misstatement' && said && grounded) {
			out.errors.push(`"${words}": ${fix}`);
			out.found.push({ words, error: `"${words}": ${fix}` });
		}
		else out.ignored.push(`${words ? `"${words}": ` : ''}${fix}`);
	}
	return out;
}

/** Whether two reviews point at the same words: one quote inside the other, or a shared word of five letters or more. */
export function sameWords(a: string, b: string): boolean {
	const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
	const x = norm(a), y = norm(b);
	if (!x || !y) return false;
	if (x.includes(y) || y.includes(x)) return true;
	const long = new Set(x.split(' ').filter((w) => w.length >= 5));
	return y.split(' ').some((w) => w.length >= 5 && long.has(w));
}

// ------------------------------------------------------------------ facts from a briefing

/** The briefing's verified facts with ids (P, Q, H1, L1, ...), for the history and for questions. */
export function briefingFacts(b: Briefing, patient: { birthDate: string; gender: string }): Fact[] {
	const male = patient.gender === 'male';
	const facts: Fact[] = [
		{ id: 'P', text: ageSex(patient.birthDate, patient.gender), src: [], evidence: evidenceIn(ageSex(patient.birthDate, patient.gender)) },
		{ id: 'Q', text: b.question, src: [], evidence: { dates: [], numbers: [] } },
	];
	const prefix: Record<SectionKey, string> = { history: 'H', imaging: 'I', labs: 'L', pathology: 'C', procedures: 'R', medications: 'M', safety: 'S' };
	for (const s of b.sections) {
		s.items.forEach((item, i) => {
			const text =
				'lab' in item
					? `${item.lab} ${item.last} ${item.unit} on ${fmt(item.date)}${item.trend.length > 1 ? `; trend ${item.trend.map((t) => t[1]).join(' → ')}` : ''}${item.flagCode ? ` (${item.flagCode === 'H' ? 'high' : 'low'})` : ''}${item.note ? `; ${item.note}` : ''}`
					: item.text;
			const quote = 'quote' in item ? item.quote : undefined;
			facts.push({ id: `${prefix[s.key]}${i + 1}`, text, src: item.src, evidence: { dates: [], numbers: [] }, flag: item.flag, quote });
		});
	}
	b.discrepancies.forEach((d, i) => facts.push({ id: `D${i + 1}`, text: d.text, src: d.src, evidence: { dates: [], numbers: [] }, quote: d.quote }));
	b.missing.forEach((m, i) => facts.push({ id: `G${i + 1}`, text: m, src: [], evidence: { dates: [], numbers: [] } }));
	for (const f of facts) f.evidence = evidenceIn(f.text);
	return facts;
}

// ------------------------------------------------------------------ asking the chart

export interface Answer {
	question: string;
	answer: string;
	found: boolean;
	fact_refs: string[];
	/** The cited facts, with their source records. */
	facts: { id: string; text: string; src: string[] }[];
}

/**
 * Answers a radiologist's question from a finished run's verified facts. The answer is checked
 * like the history: every date and number must be in a cited fact (code), then the review pass
 * checks what it says against the facts.
 * Records outside those facts are not searched; steering a new run does that.
 */
export async function askChart(
	env: AgentEnv,
	acc: string,
	question: string,
	briefing: Briefing,
	opts: { fetcher?: typeof fetch; timeoutMs?: number; onUsage?: ClaudeConfig['onUsage']; prompts?: SystemPrompts } = {},
): Promise<Answer> {
	const sys = opts.prompts ?? BUILTIN_PROMPTS;
	const order = getOrder(acc);
	if (!order) throw new EhrError('not_found', `unknown accession ${acc}`);
	const local = isLocal(env.MODEL);
	if (!env.ANTHROPIC_API_KEY && !local) throw new NoKeyError();
	const manifest = await getPatientManifest(env.FHIR, order.patientId);
	const facts = briefingFacts(briefing, manifest.patient);
	const byId = new Map(facts.map((f) => [f.id, f]));
	const effort = ['low', 'medium', 'high'].includes(env.EFFORT) ? (env.EFFORT as ClaudeConfig['effort']) : 'medium';
	const cfg: ClaudeConfig = {
		apiKey: local ? (env.LOCAL_MODEL_KEY ?? '') : env.ANTHROPIC_API_KEY,
		model: env.MODEL,
		baseUrl: env.LOCAL_BASE_URL,
		effort,
		fetcher: opts.fetcher,
		timeoutMs: opts.timeoutMs ?? (local ? 300_000 : 30_000),
		onUsage: opts.onUsage,
	};
	const messages: Message[] = [{ role: 'user', content: askPrompt(order.exam, question, facts.map((f) => `${f.id}: ${f.text}`).join('\n')) }];
	let reason = '';
	const rejected: string[] = [];
	for (let attempt = 0; attempt < 2; attempt++) {
		const res = await callClaude(cfg, { system: sys.ask, messages, maxTokens: 800, schema: ASK_SCHEMA });
		messages.push({ role: 'assistant', content: res.content });
		let j: { answer?: unknown; fact_refs?: unknown; found?: unknown };
		try {
			j = JSON.parse(textOf(res));
		} catch {
			j = {};
		}
		if (typeof j.answer !== 'string' || !Array.isArray(j.fact_refs) || typeof j.found !== 'boolean') {
			reason = 'the answer did not match the schema';
		} else {
			const cited = (j.fact_refs as unknown[]).map((r) => byId.get(String(r).trim())).filter((f): f is Fact => f !== undefined);
			reason = unsupported(j.answer, mergeEvidence(cited.map((f) => f.evidence))) ?? '';
			if (!reason) {
				const review = await callClaude(cfg, {
					system: sys.review,
					messages: [{ role: 'user', content: reviewPrompt('answer', { exam: order.exam, indication: order.indication, question: briefing.question, facts: factLines(facts, true), text: j.answer, asked: question }) }],
					maxTokens: 1500,
					schema: REVIEW_SCHEMA,
				});
				reason = parseReview(textOf(review), j.answer, facts).errors.join(' ');
			}
			if (!reason) {
				return { question, answer: j.answer.trim(), found: j.found, fact_refs: cited.map((f) => f.id), facts: cited.map((f) => ({ id: f.id, text: f.text, src: f.src })) };
			}
		}
		if (typeof j.answer === 'string') rejected.push(j.answer);
		messages.push({ role: 'user', content: `That answer was rejected: ${reason}. Answer again following the rules.` });
	}
	throw Object.assign(new AgentError(4, `The answer did not pass verification: ${reason}`), { rejected });
}

/**
 * "Try on a study" in the prompt editor: one history written from a finished run's verified
 * facts with a draft History prompt and guidance. Code checks it as in a run (every number and
 * date in a cited fact); the review pass and rewrites do not run, and nothing is recorded.
 */
export async function tryHistory(
	env: AgentEnv,
	acc: string,
	briefing: Briefing,
	prompts: SystemPrompts,
	guidance: string[],
	opts: { fetcher?: typeof fetch; onUsage?: ClaudeConfig['onUsage'] } = {},
): Promise<{ text: string; words: number; problem: string | null }> {
	const order = getOrder(acc);
	if (!order) throw new EhrError('not_found', `unknown accession ${acc}`);
	const local = isLocal(env.MODEL);
	if (!env.ANTHROPIC_API_KEY && !local) throw new NoKeyError();
	const manifest = await getPatientManifest(env.FHIR, order.patientId);
	const facts = briefingFacts(briefing, manifest.patient);
	const q0 = /^evaluate\b/i.test(briefing.question ?? '') ? briefing.question : DEFAULT_QUESTION[order.profile];
	const question = /[.?!]$/.test(q0) ? q0 : `${q0}.`;
	const effort = ['low', 'medium', 'high'].includes(env.EFFORT) ? (env.EFFORT as ClaudeConfig['effort']) : 'medium';
	const cfg: ClaudeConfig = {
		apiKey: local ? (env.LOCAL_MODEL_KEY ?? '') : env.ANTHROPIC_API_KEY,
		model: env.MODEL,
		baseUrl: env.LOCAL_BASE_URL,
		effort,
		fetcher: opts.fetcher,
		timeoutMs: local ? 300_000 : 60_000,
		onUsage: opts.onUsage,
	};
	const res = await callClaude(cfg, {
		system: prompts.history,
		messages: [{ role: 'user', content: historyPrompt(order.exam, order.indication, question, factLines(facts, false), guidance) }],
		maxTokens: 1500,
		schema: HISTORY_SCHEMA,
	});
	const draft = parseHistory(textOf(res));
	if (typeof draft === 'string') return { text: '', words: 0, problem: `The model's answer could not be read (${draft}).` };
	return { text: draft.text, words: draft.text.split(/\s+/).filter(Boolean).length, problem: historyProblem(draft, facts) };
}

// ------------------------------------------------------------------ helpers

interface FactItem {
	text: string;
	sources: string[];
	quotes?: string[];
}

interface FactsAnswer {
	clinical_question: string;
	sections: { key: string; items: FactItem[] }[];
	/** Records that disagree, each citing every side. */
	conflicts?: FactItem[];
	/** What the exam needs that the record does not show. */
	gaps?: string[];
}

/** Rejections the model can repair with better quotes or wording; the others are final. */
const REPAIRABLE = /not in its sources|does not say|without quoting|do not mention|longer than one line/;

/** Text compared for quoting: lower case, letters and digits only, single spaces. */
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Whether a note says the quoted words (ignoring case, punctuation and line breaks). */
export function quoteIn(quote: string, note: string): boolean {
	const q = plain(quote);
	return q.length >= 3 && plain(note).includes(q);
}

function badItem(i: FactItem): string | null {
	if (!i || typeof i.text !== 'string' || !Array.isArray(i.sources) || i.sources.some((x) => typeof x !== 'string')) return 'an item is missing text or sources';
	if (i.quotes !== undefined && (!Array.isArray(i.quotes) || i.quotes.some((x) => typeof x !== 'string'))) return 'an item has quotes that are not strings';
	return null;
}

function parseFacts(text: string): FactsAnswer | string {
	let j: unknown;
	try {
		j = JSON.parse(text);
	} catch {
		return 'not valid JSON';
	}
	const a = j as FactsAnswer;
	if (!a || typeof a.clinical_question !== 'string' || !Array.isArray(a.sections)) return 'missing clinical_question or sections';
	for (const s of a.sections) {
		if (!s || typeof s.key !== 'string' || !Array.isArray(s.items)) return 'a section is missing key or items';
		const bad = s.items.map(badItem).find(Boolean);
		if (bad) return bad;
	}
	if (a.conflicts !== undefined && (!Array.isArray(a.conflicts) || a.conflicts.some(badItem))) return 'conflicts must be items with text, sources and quotes';
	if (a.gaps !== undefined && (!Array.isArray(a.gaps) || a.gaps.some((g) => typeof g !== 'string'))) return 'gaps must be strings';
	return a;
}

function parseHistory(text: string): { text: string; fact_refs: string[] } | string {
	try {
		const j = JSON.parse(text) as { text?: unknown; fact_refs?: unknown };
		if (typeof j.text !== 'string' || !Array.isArray(j.fact_refs) || j.fact_refs.some((x) => typeof x !== 'string')) return 'missing text or fact_refs';
		return { text: j.text, fact_refs: j.fact_refs as string[] };
	} catch {
		return 'not valid JSON';
	}
}

function emptySections(): Record<SectionKey, Item[]> {
	return { history: [], imaging: [], labs: [], pathology: [], procedures: [], medications: [], safety: [] };
}

/** What the model sees of a record: the compact fields without the code system. */
function forModel(r: CompactRecord): CompactRecord {
	const { system: _system, ...rest } = r;
	return rest as CompactRecord;
}

function sample(records: CompactRecord[], n = 4) {
	return records.length ? records.slice(0, n).map(({ ref, date, display, value, unit, status }) => ({ ref, date, display, value, unit, status })) : [{ note: 'No matching records' }];
}

function plural(n: number, word: string): string {
	return `${n} ${word}${n === 1 ? '' : 's'}`;
}
