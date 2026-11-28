#!/usr/bin/env node
/**
 * Run the agent for one or more accessions through a running Worker and report each run:
 * time per stage, facts kept and dropped, the drafted history and any error.
 *
 *   npm run dev                                   # in another terminal
 *   node scripts/run-live.mjs --fresh             # every order, skipping the cache
 *   node scripts/run-live.mjs ACC-260418 --out runs
 *
 * --fresh calls the model even when a cached run exists (honoured on localhost only).
 * --out <dir> saves every event of each run as <dir>/<acc>.json.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ALL = JSON.parse(readFileSync(new URL('../src/data/orders.json', import.meta.url), 'utf8')).map((o) => o.acc);
const args = process.argv.slice(2);
const opt = (name) => {
	const i = args.indexOf(name);
	return i === -1 ? undefined : args.splice(i, 2)[1];
};
const base = opt('--base') ?? 'http://localhost:8787';
const out = opt('--out');
const fresh = args.includes('--fresh');
const accs = args.filter((a) => a.startsWith('ACC-'));

async function runOne(acc) {
	const t0 = performance.now();
	const res = await fetch(`${base}/api/studies/${acc}/run${fresh ? '?fresh=1' : ''}`, { method: 'POST' });
	if (!res.ok || !res.body) throw new Error(`${acc}: HTTP ${res.status} ${await res.text()}`);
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
			if (event) events.push({ t: Math.round(performance.now() - t0), event, data: data ? JSON.parse(data) : null });
		}
	}
	return { acc, ms: Math.round(performance.now() - t0), events };
}

function report({ acc, ms, events }) {
	const at = (stage, status) => events.find((e) => e.event === 'stage' && e.data.stage === stage && e.data.status === status)?.t;
	const stages = [1, 2, 3, 4].map((s) => {
		const a = at(s, 'running');
		const b = at(s, 'complete') ?? at(s, 'failed');
		return a === undefined || b === undefined ? '-' : `${((b - a) / 1000).toFixed(1)}s`;
	});
	const verify = events.find((e) => e.event === 'step' && e.data.chip === 'Verify every fact against its source')?.data.payload;
	const briefing = events.find((e) => e.event === 'briefing')?.data;
	const history = events.find((e) => e.event === 'history_draft')?.data;
	const error = events.find((e) => e.event === 'error')?.data;
	const calls = events.filter((e) => e.event === 'step' && e.data.frm === 'agent' && e.data.to === 'ehr' && /\((?!lab panel)/.test(e.data.chip)).length;
	console.log(`\n== ${acc}  ${(ms / 1000).toFixed(1)}s  (stages ${stages.join(' / ')})  ${error ? `ERROR stage ${error.stage}: ${error.message}` : 'ok'}`);
	if (briefing) {
		console.log(`   question: ${briefing.question}`);
		console.log(`   model record requests: ${calls} · facts kept ${verify?.kept ?? '?'} of ${verify?.facts_checked ?? '?'} · conflicts ${briefing.discrepancies.length} · gaps ${briefing.missing.length} · left out ${briefing.leftOutCount}`);
		for (const s of briefing.sections) console.log(`   ${s.key.padEnd(11)} ${s.items.map((i) => i.text ?? `${i.lab} ${i.last}`).join(' | ') || '-'}`);
		for (const d of verify?.dropped ?? []) console.log(`   dropped (${d.reason}): ${d.text}`);
	}
	if (history) console.log(`   HISTORY: ${history.text}`);
}

for (const acc of accs.length ? accs : ALL) {
	const result = await runOne(acc);
	report(result);
	if (out) {
		mkdirSync(out, { recursive: true });
		writeFileSync(join(out, `${acc}.json`), JSON.stringify(result, null, 1));
	}
}
