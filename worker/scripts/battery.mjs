#!/usr/bin/env node
/**
 * The history battery: run HxSnap again and again on every order of the simulated EHR, score
 * each Clinical History, and keep a report. Made to run for hours (overnight) under a budget.
 *
 *   npm run battery -- [--rounds 10] [--budget 40] [--judge claude-opus-5-5|none]
 *                      [--base http://localhost:8787] [--out ../eval/battery-<date>]
 *                      [--only ACC-1,ACC-2] [--concurrency 2]
 *
 * Runs are dry (?dry=1, localhost only): nothing is recorded, no version is written and nothing
 * goes to the dictation system. Each round:
 *   1. every order on the worklist, run fresh, scored by code: blocked (no history), words,
 *      style notes and fact-check rejections, and the noise the history prompt leaves out
 *      (kidney function, absence statements, routine labs, day dates, the current visit);
 *   2. a judge model reads each history beside the run's verified facts and the history rules:
 *      what it would delete, what it would add, what is misstated, and a 1-5 score;
 *   3. scenario patients against their answer keys (ehr/scenarios.py score);
 *   4. steering: a few contrast exams steered with "Include the eGFR", which must bring it back.
 * Across rounds: stability, how much one order's history changes from run to run.
 * Cost comes from each call's token usage; the battery stops when the budget is spent.
 * Writes runs.jsonl (one line per run, with the judge's verdict) and report.md, rewritten
 * after every round, into --out. Synthetic data only.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, loadWorkerModules } from './node-worker.mjs';

const args = process.argv.slice(2);
const opt = (name, dflt) => {
	const i = args.indexOf(name);
	return i === -1 ? dflt : args[i + 1];
};
const BASE = opt('--base', 'http://localhost:8787');
const ROUNDS = Number(opt('--rounds', 10));
const BUDGET = Number(opt('--budget', 40));
const JUDGE = opt('--judge', 'claude-opus-5-5');
const CONCURRENCY = Number(opt('--concurrency', 2));
const ONLY = new Set(opt('--only', '').split(',').filter(Boolean));
const OUT = opt('--out', join(REPO, 'eval', `battery-${new Date().toISOString().slice(0, 10)}`));
const STEER = ['ACC-833104', 'ACC-833109', 'ACC-933120', 'ACC-933142'];
const STEER_FOCUS = 'Include the most recent eGFR.';

/** $ per million tokens: [input, output, cache write (5 min), cache read]. */
const PRICE = {
	'claude-sonnet-5-5': [2, 10, 2.5, 0.1],
	'claude-opus-5-5': [4, 20, 5, 0.2],
};
const cost = (model, u = {}) => {
	const p = PRICE[model] ?? PRICE['claude-opus-5-5'];
	return ((u.input_tokens ?? 0) * p[0] + (u.output_tokens ?? 0) * p[1] + (u.cache_creation_input_tokens ?? 0) * p[2] + (u.cache_read_input_tokens ?? 0) * p[3]) / 1e6;
};

const { MAX_WORDS, callClaude, textOf } = await loadWorkerModules();
const devVars = existsSync(join(REPO, 'worker', '.dev.vars')) ? readFileSync(join(REPO, 'worker', '.dev.vars'), 'utf8') : '';
const API_KEY = process.env.ANTHROPIC_API_KEY ?? /^ANTHROPIC_API_KEY\s*=\s*"?([^"\n]+)"?/m.exec(devVars)?.[1];
if (JUDGE !== 'none' && !API_KEY) throw new Error('The judge needs ANTHROPIC_API_KEY (environment or worker/.dev.vars); or pass --judge none');

// ------------------------------------------------------------------ one run

/** One dry run; once more after 15 s if the API failed or the stream ended early (a restart). */
async function runOnce(acc, focus, retry = true) {
	try {
		const r = await runRaw(acc, focus);
		if (r.ev.summary || !retry) return r;
	} catch (e) {
		if (!retry) throw e;
	}
	await new Promise((ok) => setTimeout(ok, 15_000));
	return runOnce(acc, focus, false);
}

async function runRaw(acc, focus) {
	const q = `dry=1${focus ? `&focus=${encodeURIComponent(focus)}` : ''}`;
	const t0 = Date.now();
	const res = await fetch(`${BASE}/api/studies/${acc}/run?${q}`, { method: 'POST' });
	if (!res.ok) throw new Error(`${acc}: HTTP ${res.status}`);
	const ev = {};
	for (const block of (await res.text()).split('\n\n')) {
		const kind = /^event: (.+)$/m.exec(block)?.[1];
		const data = /^data: (.+)$/m.exec(block)?.[1];
		if (kind && data) (ev[kind] ??= []).push(JSON.parse(data));
	}
	return { ev, ms: Date.now() - t0 };
}

/** What the history prompt leaves out by default, found in a history (each a short label). A
 * measuring heuristic for the report, not a rule the agent runs. */
function noise(text, profile, exam = '') {
	const found = [];
	const add = (label, re) => re.test(text) && found.push(label);
	add('kidney function', /\b(eGFR|creatinine|kidney function|renal function)\b/i);
	add('says what is missing', /\b(no|without) (prior|current|recent|available)\b|\bnot (available|documented|recorded)\b(?<!date not documented)|\bunavailable\b/i);
	add('risk-factor lab', /\b(glucose|A1c|LDL)\b/i);
	add('routine lab (fine if abnormal and current)', /\b(platelets?|WBC|white (blood )?cells?|hemoglobin(?! A1c))\b/i);
	add('day-level date', /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.? \d{1,2}, \d{4}\b/);
	add('current visit', /\b(presenting|presents|admitted|seen) (to|in|at|through|via) the (emergency|ER\b|ED\b)|\bin the emergency (room|department)\b/i);
	if (profile !== 'onc_chest' && !(profile === 'chest' && !/angiograph/i.test(exam))) add('smoking (not a chest CT)', /\bsmok/i);
	if (text.split(/\s+/).length > MAX_WORDS) found.push(`over ${MAX_WORDS} words`);
	return found;
}

/** The run's verified facts as plain lines, for the judge. */
function factLines(briefing) {
	const lines = [];
	for (const s of briefing?.sections ?? []) {
		for (const i of s.items) {
			const t = 'lab' in i ? `${i.lab} ${i.last} ${i.unit} on ${i.date}${i.trend?.length > 1 ? `; trend ${i.trend.map((x) => x[1]).join(' → ')}` : ''}${i.flagCode ? ` (${i.flagCode === 'H' ? 'high' : 'low'})` : ''}${i.note ? `; ${i.note}` : ''}` : i.text;
			lines.push(`[${s.title}] ${t}`);
		}
	}
	for (const d of briefing?.discrepancies ?? []) lines.push(`[Conflict] ${d.text}`);
	for (const m of briefing?.missing ?? []) lines.push(`[Not in the record] ${m}`);
	return lines;
}

function score(acc, order, run, focus) {
	const { ev, ms } = run;
	const history = ev.history_draft?.at(-1)?.text ?? null;
	const steps = ev.step ?? [];
	const summary = ev.summary?.at(-1) ?? null;
	return {
		acc,
		exam: order.exam,
		indication: order.indication,
		profile: order.profile,
		focus: focus ?? null,
		history,
		error: ev.error?.at(-1)?.message ?? null,
		words: history ? history.split(/\s+/).length : 0,
		sentences: history ? history.split(/(?<=[.?!])\s+/).length : 0,
		noise: history ? noise(history, order.profile, order.exam) : [],
		rejections: steps.filter((s) => s.chip?.startsWith('Draft rejected')).map((s) => s.payload?.reason),
		styleNotes: steps.filter((s) => s.chip?.startsWith('Draft accepted with a style note')).map((s) => s.payload?.note),
		dropped: summary?.dropped?.length ?? 0,
		promptVersion: summary?.promptVersion ?? null,
		ms,
		cost: cost(summary?.model ?? 'claude-sonnet-5-5', summary?.usage),
		facts: factLines(ev.briefing?.at(-1)),
		// The prior studies the briefing names, with the records cited (prior-imaging recall).
		imaging: (ev.briefing?.at(-1)?.sections ?? []).find((s) => s.key === 'imaging')?.items.map((i) => ({ text: i.text, src: i.src })) ?? [],
		question: ev.briefing?.at(-1)?.question ?? '',
		events: ev,
	};
}

// ------------------------------------------------------------------ the judge

const JUDGE_SYSTEM = `You are an attending radiologist reviewing the Clinical History an assistant wrote for the top of a radiology report. The records are synthetic.

The ideal history is what you want to read in a few seconds before the images: the patient's age and sex; the diagnoses, operations, treatments, results and social history (smoking for the lungs, injection drug use for an infection, alcohol for the liver) that change how this exam is read, with when they happened (month and year), and any implanted device before an MRI; then the clinical question. Nothing else. It should not carry kidney function or contrast safety (protocoling handles those), what the chart is missing, routine or normal labs, the visit the patient is in now, or conditions that do not bear on the question. Timing must be right: results from before a treatment must read as such, and outdated results must say so. Qualifiers stay: a suspected diagnosis stays suspected. Policy requires that wording: do not ask to delete "outdated", "before the prostatectomy" or a qualifier.

You get the order, the verified facts (all checked against the chart; the history may use only these) and the history. Report:
- delete: each phrase in the history you would delete, quoted exactly.
- add: each fact from the list you would want in the history and that is absent. Only facts that change how you read this exam.
- misstated: anything in the history that misrepresents a fact, its timing or a qualifier.
- score: 5 exactly what you want; 4 one small trim or addition; 3 usable but with clear noise or a missing key fact; 2 misleading or cluttered enough to slow you down; 1 wrong or unsafe.
- note: one sentence on the main issue, or "none".`;

const JUDGE_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	required: ['delete', 'add', 'misstated', 'score', 'note'],
	properties: {
		delete: { type: 'array', items: { type: 'string' } },
		add: { type: 'array', items: { type: 'string' } },
		misstated: { type: 'array', items: { type: 'string' } },
		score: { type: 'integer', enum: [1, 2, 3, 4, 5] },
		note: { type: 'string' },
	},
};

async function judge(r) {
	if (JUDGE === 'none' || !r.history) return { verdict: null, cost: 0 };
	const prompt = `Exam: ${r.exam}\nIndication on the order: "${r.indication}"\nClinical question: ${r.question}\n\n<facts>\n${r.facts.join('\n')}\n</facts>\n\n<history>\n${r.history}\n</history>`;
	const res = await callClaude({ apiKey: API_KEY, model: JUDGE, effort: 'medium', timeoutMs: 120_000 }, { system: JUDGE_SYSTEM, messages: [{ role: 'user', content: prompt }], maxTokens: 4000, schema: JUDGE_SCHEMA });
	return { verdict: JSON.parse(textOf(res)), cost: cost(JUDGE, res.usage) };
}

// ------------------------------------------------------------------ rounds

async function pool(items, n, fn) {
	const out = [];
	let next = 0;
	await Promise.all(Array.from({ length: n }, async () => {
		while (next < items.length) {
			const i = next++;
			out[i] = await fn(items[i]);
		}
	}));
	return out;
}

mkdirSync(OUT, { recursive: true });
const RUNS = join(OUT, 'runs.jsonl');
const prior = existsSync(RUNS) ? readFileSync(RUNS, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const all = [...prior];
let spent = all.reduce((n, r) => n + r.cost + (r.judgeCost ?? 0), 0);
const firstRound = all.reduce((n, r) => Math.max(n, r.round), 0) + 1;

const worklist = (await (await fetch(`${BASE}/api/worklist`)).json()).orders.filter((o) => !/^ACC-8332/.test(o.acc) && (!ONLY.size || ONLY.has(o.acc)));
const orderInfo = Object.fromEntries(await pool(worklist, 4, async (o) => [o.acc, (await (await fetch(`${BASE}/api/studies/${o.acc}`)).json()).order]));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
log(`battery: ${worklist.length} orders, up to ${ROUNDS} rounds, budget $${BUDGET}, judge ${JUDGE}, out ${OUT}`);

for (let round = firstRound; round < firstRound + ROUNDS && spent < BUDGET; round++) {
	const jobs = [...worklist.map((o) => ({ acc: o.acc })), ...STEER.filter((a) => orderInfo[a]).map((acc) => ({ acc, focus: STEER_FOCUS }))];
	const results = await pool(jobs, CONCURRENCY, async ({ acc, focus }) => {
		if (spent >= BUDGET) return null;
		let r;
		try {
			r = score(acc, { ...orderInfo[acc], profile: orderInfo[acc]?.profile }, await runOnce(acc, focus), focus);
		} catch (e) {
			r = { acc, focus: focus ?? null, history: null, error: String(e.message ?? e), noise: [], rejections: [], styleNotes: [], cost: 0, facts: [], events: {} };
		}
		if (!focus) {
			try {
				const j = await judge(r);
				Object.assign(r, { judge: j.verdict, judgeCost: j.cost });
			} catch (e) {
				r.judgeError = String(e.message ?? e);
			}
		}
		spent += r.cost + (r.judgeCost ?? 0);
		log(`r${round} ${acc}${focus ? ' (steered)' : ''}: ${r.history ? `${r.words}w${r.noise.length ? ` [${r.noise.join(', ')}]` : ''}${r.judge ? ` judge ${r.judge.score}` : ''}` : `BLOCKED ${r.error}`} · $${spent.toFixed(2)}`);
		return r;
	});
	const done = results.filter(Boolean);
	// Scenario answer keys, from the same runs.
	const evFile = join(OUT, 'scenario-events.json');
	writeFileSync(evFile, JSON.stringify(Object.fromEntries(done.filter((r) => !r.focus).map((r) => [r.acc, r.events]))));
	let scenarios = [];
	try {
		scenarios = JSON.parse(execFileSync('python3', [join(REPO, 'ehr', 'scenarios.py'), 'score', evFile], { encoding: 'utf8' }));
	} catch (e) {
		log('scenario scoring failed:', e.message);
	}
	const verdicts = Object.fromEntries(scenarios.map((s) => [s.acc, s]));
	for (const r of done) {
		if (!r.focus && verdicts[r.acc]) r.scenario = verdicts[r.acc];
		r.round = round;
		delete r.events;
		appendFileSync(RUNS, JSON.stringify(r) + '\n');
		all.push(r);
	}
	writeFileSync(join(OUT, 'report.md'), report(all));
	log(`round ${round} done: ${done.length} runs, $${spent.toFixed(2)} spent`);
}
if (all.length) writeFileSync(join(OUT, 'report.md'), report(all));
log(`battery finished: $${spent.toFixed(2)} spent; report ${join(OUT, 'report.md')}`);

// ------------------------------------------------------------------ report

function median(xs) {
	const s = [...xs].sort((a, b) => a - b);
	return s.length ? s[Math.floor(s.length / 2)] : 0;
}
function pct(n, d) {
	return d ? `${Math.round((100 * n) / d)}%` : '–';
}
function words(t) {
	return new Set(t.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 3));
}
function jaccard(a, b) {
	const A = words(a), B = words(b);
	const inter = [...A].filter((w) => B.has(w)).length;
	return inter / (A.size + B.size - inter || 1);
}

function report(rows) {
	const plain = rows.filter((r) => !r.focus);
	const steered = rows.filter((r) => r.focus);
	const rounds = [...new Set(rows.map((r) => r.round))].sort((a, b) => a - b);
	const L = [
		`# History battery, ${new Date().toISOString().slice(0, 10)}`,
		'',
		`Every order on the simulated EHR, run fresh in dry mode (nothing recorded or sent), ${rounds.length} round${rounds.length === 1 ? '' : 's'}. Code flags what the history prompt leaves out by default (HISTORY_SYSTEM in worker/src/prompts/index.ts); ${JUDGE === 'none' ? 'no judge' : `${JUDGE} judges it as a radiologist would`}. Synthetic data only.`,
		'',
		`Spent: $${rows.reduce((n, r) => n + r.cost + (r.judgeCost ?? 0), 0).toFixed(2)} (${rows.length} runs).`,
		'',
		'## By round',
		'',
		'| Round | Prompt | Runs | Blocked | Median words | Any noise | Judge mean | Judge ≥4 | Misstated | Scenarios passed | Steering kept eGFR | Cost |',
		'|---|---|---|---|---|---|---|---|---|---|---|---|',
	];
	for (const k of rounds) {
		const p = plain.filter((r) => r.round === k), s = steered.filter((r) => r.round === k);
		const ok = p.filter((r) => r.history), judged = p.filter((r) => r.judge);
		const sc = p.filter((r) => r.scenario);
		const steerOk = s.filter((r) => r.history && /eGFR/i.test(r.history)).length;
		L.push(`| ${k} | ${[...new Set(p.map((r) => r.promptVersion).filter(Boolean))].join(', ') || '–'} | ${p.length} | ${p.length - ok.length} | ${median(ok.map((r) => r.words))} | ${pct(ok.filter((r) => r.noise.length).length, ok.length)} | ${judged.length ? (judged.reduce((n, r) => n + r.judge.score, 0) / judged.length).toFixed(2) : '–'} | ${pct(judged.filter((r) => r.judge.score >= 4).length, judged.length)} | ${judged.filter((r) => r.judge.misstated.length).length} | ${sc.filter((r) => r.scenario.verdict === 'pass').length}/${sc.length} | ${steerOk}/${s.length} | $${rows.filter((r) => r.round === k).reduce((n, r) => n + r.cost + (r.judgeCost ?? 0), 0).toFixed(2)} |`);
	}
	const ok = plain.filter((r) => r.history);
	const counts = {};
	for (const r of ok) for (const n of r.noise) counts[n] = (counts[n] ?? 0) + 1;
	L.push('', '## Noise found by code (all rounds)', '', '| What | Histories |', '|---|---|');
	for (const [k, v] of Object.entries(counts).sort((a, b) => b[1] - a[1])) L.push(`| ${k} | ${v} (${pct(v, ok.length)}) |`);
	if (!Object.keys(counts).length) L.push('| none | 0 |');
	const reasons = {};
	for (const r of plain) for (const x of r.rejections ?? []) { const key = String(x).replace(/\d+/g, 'N').slice(0, 90); reasons[key] = (reasons[key] ?? 0) + 1; }
	L.push('', '## Draft rejections (fact and style checks)', '', '| Reason | Count |', '|---|---|');
	for (const [k, v] of Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 15)) L.push(`| ${k.replace(/\|/g, '/')} | ${v} |`);
	const blocked = plain.filter((r) => !r.history);
	if (blocked.length) {
		L.push('', '## Blocked runs', '');
		for (const r of blocked) L.push(`- r${r.round} ${r.acc}: ${r.error}`);
	}
	const fails = plain.filter((r) => r.scenario && r.scenario.verdict !== 'pass');
	if (fails.length) {
		L.push('', '## Scenario failures', '');
		for (const r of fails) L.push(`- r${r.round} ${r.acc} ${r.scenario.key}: ${r.scenario.verdict}${r.scenario.failed.length ? ` (${r.scenario.failed.join('; ')})` : ''}`, `  > ${r.history ?? r.error}`);
	}
	const mis = plain.filter((r) => r.judge?.misstated.length);
	if (mis.length) {
		L.push('', '## Misstatements the judge found', '');
		for (const r of mis) L.push(`- r${r.round} ${r.acc} (${r.exam}, "${r.indication}"): ${r.judge.misstated.join('; ')}`, `  > ${r.history}`);
	}
	const byAcc = {};
	for (const r of ok) (byAcc[r.acc] ??= []).push(r);
	if (rounds.length > 1) {
		const stab = Object.entries(byAcc).filter(([, v]) => v.length > 1).map(([acc, v]) => {
			const sims = [];
			for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) sims.push(jaccard(v[i].history, v[j].history));
			return [acc, sims.reduce((a, b) => a + b, 0) / sims.length];
		}).sort((a, b) => a[1] - b[1]);
		L.push('', '## Stability across rounds', '', `Mean word overlap between runs of the same order: ${(stab.reduce((n, s) => n + s[1], 0) / (stab.length || 1)).toFixed(2)} (1 = identical). Least stable:`, '');
		for (const [acc, s] of stab.slice(0, 8)) L.push(`- ${acc} ${s.toFixed(2)}: ${byAcc[acc].map((r) => `“${r.history}”`).slice(0, 3).join(' / ')}`);
	}
	const judged = plain.filter((r) => r.judge);
	if (judged.length) {
		L.push('', '## Lowest judge scores', '');
		for (const r of [...judged].sort((a, b) => a.judge.score - b.judge.score).slice(0, 15)) {
			L.push(`- **${r.judge.score}** r${r.round} ${r.acc} (${r.exam}, "${r.indication}"): ${r.judge.note}`, `  > ${r.history}`);
			if (r.judge.delete.length) L.push(`  - delete: ${r.judge.delete.map((x) => `“${x}”`).join(', ')}`);
			if (r.judge.add.length) L.push(`  - add: ${r.judge.add.join('; ')}`);
		}
		const del = {}, add = {};
		for (const r of judged) { for (const x of r.judge.delete) del[x.toLowerCase()] = (del[x.toLowerCase()] ?? 0) + 1; for (const x of r.judge.add) add[x] = (add[x] ?? 0) + 1; }
		L.push('', `## What the judge would change (${judged.length} histories)`, '', `Would delete something: ${pct(judged.filter((r) => r.judge.delete.length).length, judged.length)}; would add something: ${pct(judged.filter((r) => r.judge.add.length).length, judged.length)}.`, '', 'Additions asked for most often:', '');
		for (const [k, v] of Object.entries(add).sort((a, b) => b[1] - a[1]).slice(0, 12)) L.push(`- ${v}× ${k}`);
	}
	const latest = rounds.at(-1);
	L.push('', `## Every history, round ${latest}`, '');
	for (const r of plain.filter((x) => x.round === latest)) L.push(`- ${r.acc} ${r.exam}, "${r.indication}"${r.judge ? ` · judge ${r.judge.score}` : ''}${r.noise?.length ? ` · ${r.noise.join(', ')}` : ''}`, `  > ${r.history ?? `No history: ${r.error}`}`);
	return L.join('\n') + '\n';
}
