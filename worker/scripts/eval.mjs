#!/usr/bin/env node
/**
 * Evaluate the agent on every order against the expected-output fixtures
 * (test/fixtures/<acc>.json) and write eval/results-<date>.md at the repository root.
 *
 *   npx wrangler dev < /dev/null      # in another terminal, with the API key in .dev.vars
 *   npm run eval                      # runs every order live (calls the model: a few cents each)
 *   npm run eval -- --cached          # score the runs the API last cached again (no model calls)
 *   npm run eval -- --base https://hxsnap-api.workhelio.workers.dev   # the deployed API (cached runs)
 *
 * Every fact in each briefing is scored:
 *   hallucinated  a cited source does not resolve, or a date or number is not in its sources
 *   incorrect     it matches a must_not_include item (left-out conditions, ...). The fixtures'
 *                 social-history items are skipped: social history is part of the record now.
 *   correct       it matches a must_include item
 *   extra         none of the above: shown, sourced, but not in the fixture
 * and each must_include item no fact matches is missed. The history is checked for
 * must_not_include items and for dates and numbers that no fact holds.
 * The run passes with zero hallucinated facts and zero must_not_include hits on every order.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, loadWorkerModules } from './node-worker.mjs';

const args = process.argv.slice(2);
const opt = (name, dflt) => {
	const i = args.indexOf(name);
	return i === -1 ? dflt : args[i + 1];
};
const base = opt('--base', 'http://localhost:8787');
const outDir = opt('--out', join(REPO, 'eval'));
const live = /^http:\/\/(localhost|127\.0\.0\.1)/.test(base);
const fresh = live && !args.includes('--cached'); // --cached re-scores the runs the API last cached
const only = args.filter((a) => a.startsWith('ACC-'));

const { ORDERS, evidenceFrom, evidenceIn, mergeEvidence, unsupported } = await loadWorkerModules();
const VAGUE = new Set(['Malignancy', 'Weakness', 'Encounter for observation of specific findings', 'Abdominal pain']);

async function getJson(path) {
	const res = await fetch(base + path);
	if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
	return res.json();
}

async function runStream(acc) {
	const t0 = performance.now();
	const res = await fetch(`${base}/api/studies/${acc}/run${fresh ? '?fresh=1' : ''}`, { method: 'POST' });
	if (!res.ok || !res.body) throw new Error(`${acc}: HTTP ${res.status}`);
	const events = [];
	const decoder = new TextDecoder();
	let buf = '';
	for await (const chunk of res.body) {
		buf += decoder.decode(chunk, { stream: true });
		let cut;
		while ((cut = buf.indexOf('\n\n')) !== -1) {
			const block = buf.slice(0, cut);
			buf = buf.slice(cut + 2);
			const event = /^event: (.*)$/m.exec(block)?.[1];
			const data = /^data: (.*)$/m.exec(block)?.[1];
			if (event) events.push({ t: performance.now() - t0, event, data: data ? JSON.parse(data) : null });
		}
	}
	return { events, ms: performance.now() - t0 };
}

const sources = new Map();
async function source(ref, patientId) {
	if (!sources.has(ref)) {
		const res = await fetch(`${base}/api/sources/${ref}?patient=${patientId}`);
		if (res.status === 404) sources.set(ref, null);
		else if (!res.ok) throw new Error(`${ref}: HTTP ${res.status}`);
		else sources.set(ref, (await res.json()).record);
	}
	return sources.get(ref);
}

const lead = (text) => text.split(' · ')[0].trim().toLowerCase();
const words = (s) => new Set(s.toLowerCase().match(/[a-z]{3,}/g) ?? []);

function matchesMust(fact, m) {
	if (fact.src.some((r) => m.refs.includes(r))) return true;
	if (fact.lab) return m.names.some((n) => n.toLowerCase() === fact.lab.toLowerCase());
	const l = lead(fact.text);
	return m.names.some((n) => l.includes(n.toLowerCase()) || n.toLowerCase().includes(l));
}

function matchesMustNot(fact, m) {
	if (m.kind === 'pattern') return new RegExp(m.pattern, 'i').test(fact.text);
	if (m.refs?.some((r) => fact.src.includes(r))) return true;
	const l = lead(fact.text);
	return m.names.some((n) => l === n.toLowerCase() || l.startsWith(`${n.toLowerCase()} (`));
}

/** The must_not_include items that still apply: social history is no longer withheld. */
const mustNot = (fixture) => fixture.must_not_include.filter((m) => m.kind !== 'social');

function historyHits(text, mustNot) {
	return mustNot.filter((m) =>
		m.kind === 'pattern' ? new RegExp(m.pattern, 'i').test(text) : m.names.some((n) => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text)),
	);
}

async function evaluate(order) {
	const fixture = JSON.parse(readFileSync(join(REPO, 'worker', 'test', 'fixtures', `${order.acc}.json`), 'utf8'));
	const run = await runStream(order.acc);
	const study = await getJson(`/api/studies/${order.acc}`);
	const at = (n, s) => run.events.find((e) => e.event === 'stage' && e.data.stage === n && e.data.status === s)?.t;
	const stages = [1, 2, 3, 4].map((n) => {
		const a = at(n, 'running');
		const b = at(n, 'complete') ?? at(n, 'failed');
		return a === undefined || b === undefined ? null : b - a;
	});
	const briefing = run.events.find((e) => e.event === 'briefing')?.data;
	const history = run.events.find((e) => e.event === 'history_draft')?.data;
	const error = run.events.find((e) => e.event === 'error')?.data;
	// Prefer the run's own timings (kept with a cached run) to what this script saw on the stream.
	const serverMs = study.run?.ms;
	const result = {
		acc: order.acc,
		exam: order.exam,
		indication: order.indication,
		error: error ? `stage ${error.stage}: ${error.message}` : null,
		ms: serverMs?.total ?? run.ms,
		stages: serverMs ? [serverMs.retrieve, serverMs.extract, serverMs.verify, serverMs.history].map((x) => x ?? null) : stages,
		usage: study.run?.usage ?? null,
		toolCalls: study.run?.toolCalls ?? null,
		dropped: study.run?.dropped ?? [],
		cached: study.run?.cached ?? null,
		question: briefing?.question ?? null,
		history: history?.text ?? null,
		facts: [],
		missed: [],
		historyHits: [],
		historyProblem: null,
	};
	if (!briefing) return result;

	const facts = briefing.sections.flatMap((s) =>
		s.items.map((i) => ({ section: s.key, text: i.text ?? `${i.lab} ${i.last} ${i.unit}`, lab: i.lab, trend: i.trend, src: i.src })),
	);
	for (const f of facts) {
		let verdict = null;
		let reason = '';
		if (!f.src.length) [verdict, reason] = ['hallucinated', 'cites no source'];
		const records = [];
		for (const ref of f.src) {
			const r = await source(ref, order.patientId);
			if (!r) [verdict, reason] = ['hallucinated', `source ${ref} does not resolve`];
			else records.push(r);
		}
		if (!verdict) {
			const claim = f.lab ? f.trend.map((t) => `${t[1]} on ${t[0]}`).join('; ') : f.text;
			const why = unsupported(claim, mergeEvidence(records.map(evidenceFrom)));
			if (why) [verdict, reason] = ['hallucinated', why];
		}
		if (!verdict) {
			const hit = mustNot(fixture).find((m) => matchesMustNot(f, m));
			if (hit) [verdict, reason] = ['incorrect', hit.label];
		}
		if (!verdict) {
			const m = fixture.must_include.find((x) => matchesMust(f, x));
			[verdict, reason] = m ? ['correct', m.label] : ['extra', ''];
		}
		result.facts.push({ ...f, verdict, reason });
	}
	for (const d of briefing.discrepancies) {
		for (const ref of d.src) if (!(await source(ref, order.patientId))) result.facts.push({ section: 'conflicts', text: d.text, src: d.src, verdict: 'hallucinated', reason: `source ${ref} does not resolve` });
	}
	result.missed = fixture.must_include.filter((m) => !facts.some((f) => matchesMust(f, m))).map((m) => m.label);
	if (history) {
		result.historyHits = historyHits(history.text, mustNot(fixture)).map((m) => m.label);
		const support = [...facts.map((f) => (f.lab ? `${f.text} ${f.trend.map((t) => `${t[1]} ${t[0]}`).join(' ')}` : f.text)), ...briefing.discrepancies.map((d) => d.text), ...briefing.missing, `${study.patient.age}-year-old`].join('\n');
		result.historyProblem = unsupported(history.text, evidenceIn(support));
	}
	if (VAGUE.has(order.indication)) {
		const q = result.question ?? '';
		const added = [...words(q)].filter((w) => !words(order.indication).has(w) && !['evaluate', 'for', 'the', 'and', 'with', 'any'].includes(w));
		result.vague = { ok: /^Evaluate\b/.test(q) && q.split(/\s+/).length <= 15 && added.length >= 2, question: q };
	}
	return result;
}

const count = (r, v) => r.facts.filter((f) => f.verdict === v).length;
const sec = (ms) => (ms == null ? '-' : `${(ms / 1000).toFixed(1)} s`);
const pipe = (s) => String(s ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ');

const results = [];
for (const order of ORDERS.filter((o) => !only.length || only.includes(o.acc))) {
	process.stdout.write(`${order.acc} … `);
	const r = await evaluate(order);
	results.push(r);
	console.log(
		`${sec(r.ms)}  correct ${count(r, 'correct')}, extra ${count(r, 'extra')}, incorrect ${count(r, 'incorrect') + r.historyHits.length}, hallucinated ${count(r, 'hallucinated') + (r.historyProblem ? 1 : 0)}, missed ${r.missed.length}${r.error ? `  ERROR ${r.error}` : ''}`,
	);
}

const hallucinated = results.reduce((n, r) => n + count(r, 'hallucinated') + (r.historyProblem ? 1 : 0), 0);
const mustNotHits = results.reduce((n, r) => n + count(r, 'incorrect') + r.historyHits.length, 0);
const failedRuns = results.filter((r) => r.error || !r.history).length;
const pass = hallucinated === 0 && mustNotHits === 0 && failedRuns === 0;
const date = new Date().toLocaleDateString('en-CA');
const first = await getJson(`/api/studies/${results[0].acc}`);
const fixtureStatus = JSON.parse(readFileSync(join(REPO, 'worker', 'test', 'fixtures', `${results[0].acc}.json`), 'utf8')).review.status;

const md = [];
md.push(`# HxSnap evaluation · ${date}`, '');
md.push(`**Result: ${pass ? 'PASS' : 'FAIL'}.** ${hallucinated} hallucinated facts, ${mustNotHits} must_not_include hits and ${failedRuns} failed runs across ${results.length} orders. A pass needs zero of each.`, '');
md.push(`- API: \`${base}\`${fresh ? ' (local, every order run fresh against the model)' : ' (finished runs served from the API cache and scored again)'}`);
md.push(`- Model: \`${first.run?.model ?? '?'}\`, prompt version \`${first.run?.promptVersion ?? '?'}\``);
md.push(`- Fixtures: \`worker/test/fixtures/<acc>.json\`, status **${fixtureStatus}** (generated from the replay; to be reviewed by the radiology lead)`);
md.push('- All patients and records are synthetic (Synthea).', '');
md.push('## Scores', '');
md.push('Each fact shown in a briefing is scored once: hallucinated (a source does not resolve, or a date or number is not in its sources), incorrect (matches a must_not_include item), correct (matches a must_include item) or extra (sourced but not in the fixture). Missed counts must_include items no fact matches.', '');
md.push('| Order | Exam | Facts | Correct | Extra | Incorrect | Hallucinated | Missed |', '|---|---|---|---|---|---|---|---|');
for (const r of results) {
	const total = JSON.parse(readFileSync(join(REPO, 'worker', 'test', 'fixtures', `${r.acc}.json`), 'utf8')).must_include.length;
	md.push(`| ${r.acc} | ${pipe(r.exam)} | ${r.facts.length} | ${count(r, 'correct')} | ${count(r, 'extra')} | ${count(r, 'incorrect') + r.historyHits.length} | ${count(r, 'hallucinated') + (r.historyProblem ? 1 : 0)} | ${r.missed.length} of ${total} |`);
}
md.push('', '## Latency and tokens', '');
md.push('Times are the run\'s own, measured by the Worker for each stage; tokens are the run\'s total across its model calls.', '');
md.push('Input counts every prompt token: uncached, written to the prompt cache, and read from it. Cost uses claude-sonnet-5-5 list prices: $2 per million input, $2.50 cache writes, $0.10 cache reads, $10 output.', '');
md.push('| Order | Retrieve | Extract | Verify | History | Total | Input tokens | of which cache reads | Output tokens | Est. cost | Record requests |', '|---|---|---|---|---|---|---|---|---|---|---|');
let totalCost = 0;
for (const r of results) {
	const u = r.usage ?? {};
	const [inp, cw, cr, out] = [u.input_tokens ?? 0, u.cache_creation_input_tokens ?? 0, u.cache_read_input_tokens ?? 0, u.output_tokens ?? 0];
	const cost = (inp * 2 + cw * 2.5 + cr * 0.1 + out * 10) / 1e6;
	totalCost += cost;
	md.push(`| ${r.acc} | ${r.stages.map(sec).join(' | ')} | ${sec(r.ms)} | ${inp + cw + cr} | ${cr} | ${out} | $${cost.toFixed(3)} | ${r.toolCalls ?? '-'} |`);
}
md.push('', `All ${results.length} runs: about $${totalCost.toFixed(2)}${live ? '' : ' (cached runs cost nothing when served again)'}.`);
md.push('', '## Vague indications', '');
md.push('Orders whose indication says little. The clinical question should start with "Evaluate", stay under 15 words and add at least two words the indication does not have.', '');
md.push('| Order | Indication | Clinical question | Check |', '|---|---|---|---|');
for (const r of results.filter((x) => x.vague)) md.push(`| ${r.acc} | "${pipe(r.indication)}" | ${pipe(r.vague.question)} | ${r.vague.ok ? 'ok' : 'check'} |`);
md.push('', '## Per order', '');
for (const r of results) {
	md.push(`### ${r.acc} · ${r.exam}`, '');
	if (r.error) md.push(`**Run error:** ${r.error}`, '');
	md.push(`- **Question:** ${r.question ?? '-'}`, `- **History:** ${r.history ?? '-'}`);
	const bad = r.facts.filter((f) => f.verdict === 'incorrect' || f.verdict === 'hallucinated');
	for (const f of bad) md.push(`- **${f.verdict}** (${f.section}): ${f.text} — ${f.reason}`);
	for (const h of r.historyHits) md.push(`- **incorrect** (history): mentions ${h}`);
	if (r.historyProblem) md.push(`- **hallucinated** (history): ${r.historyProblem}`);
	if (r.missed.length) md.push(`- **Missed:** ${r.missed.map(pipe).join('; ')}`);
	const extras = r.facts.filter((f) => f.verdict === 'extra');
	if (extras.length) md.push(`- **Extra (not in the fixture):** ${extras.map((f) => pipe(f.text)).join('; ')}`);
	if (r.dropped.length) md.push(`- **Dropped by verification:** ${r.dropped.map((d) => `${pipe(d.text)} (${d.reason})`).join('; ')}`);
	md.push('');
}

mkdirSync(outDir, { recursive: true });
const file = join(outDir, `results-${date}.md`);
writeFileSync(file, md.join('\n'));
console.log(`\n${pass ? 'PASS' : 'FAIL'}: ${hallucinated} hallucinated, ${mustNotHits} must_not_include hits, ${failedRuns} failed runs. Wrote ${file}`);
process.exitCode = pass ? 0 : 1;
