/**
 * Writes the free-text clinical notes of the hand-built test patients (ehr/scenarios.py), once,
 * from each note's brief. Synthetic data only: every patient, clinician and hospital is invented.
 *
 *   node scripts/make-notes.mjs [--only key,key] [--force] [--model claude-opus-5-5]
 *
 * Reads the briefs from `python3 ehr/scenarios.py briefs`, asks Claude for each note that has
 * no file yet, and writes it to ehr/notes/<key>/<nn>-<kind>.txt. Review the notes and commit
 * them: loading the scenarios reads these files, so the notes stay the same from load to load.
 * Costs about a cent or two per note.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { REPO, loadWorkerModules } from './node-worker.mjs';

const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const ONLY = new Set((opt('--only', '') || '').split(',').filter(Boolean));
const FORCE = args.includes('--force');
const MODEL = opt('--model', 'claude-opus-5-5');

const devVars = join(REPO, 'worker', '.dev.vars');
const API_KEY =
	process.env.ANTHROPIC_API_KEY ??
	(existsSync(devVars) ? /^ANTHROPIC_API_KEY\s*=\s*"?([^"\n]+)"?/m.exec(readFileSync(devVars, 'utf8'))?.[1] : undefined);
if (!API_KEY) throw new Error('Needs ANTHROPIC_API_KEY (environment or worker/.dev.vars)');

const { callClaude, textOf } = await loadWorkerModules();

const SYSTEM = `You write synthetic clinical notes for testing software that reads electronic health records. Every patient, clinician and hospital is invented; never use a real person's or real institution's name.

Write the note the way real notes look in a hospital EHR, not the way a textbook would write them:
- abbreviations (s/p, h/o, PMH, PSH, HPI, ROS, c/o, w/, r/o, prn, BID, f/u), shorthand and an occasional typo;
- template scaffolding: headings, ROS and exam blocks, vitals, medication lists, "reviewed and agree" lines, signature blocks;
- text that a clinician copied forward from older notes, where the brief says so, left as it was even when it is out of date;
- irrelevant detail beside the relevant detail, so the reader has to search for what matters.

The brief says what the note must contain. Put every fact in the brief in the note, worded as a clinician would, and keep every date, number, side and qualifier exactly as the brief gives it. Do not add any other cancer, operation, implanted device, clot, transplant, anticoagulant or serious diagnosis: any other history you add must be minor and common (seasonal allergies, GERD, hyperlipidemia, osteoarthritis) and must not contradict the brief or the patient's other notes. Do not date anything the brief leaves undated.

Answer with the note text only: plain text, no Markdown, no preamble.`;

const briefs = JSON.parse(execFileSync('python3', [join(REPO, 'ehr', 'scenarios.py'), 'briefs'], { encoding: 'utf8' }));
let spent = 0;
for (const b of briefs) {
	if (ONLY.size && !ONLY.has(b.key)) continue;
	const out = join(REPO, 'ehr', b.file);
	if (existsSync(out) && !FORCE) continue;
	const prompt = `Patient: ${b.patient}
Note: ${b.title}, dated ${b.date}
Length: about ${b.words} words

<brief>
${b.brief}
</brief>
${b.others.length ? `\nThe patient's other notes, for consistency (do not repeat them unless the brief says this note copies them forward):\n${b.others.map((o) => `- ${o}`).join('\n')}\n` : ''}
Write the note.`;
	const res = await callClaude({ apiKey: API_KEY, model: MODEL, effort: 'medium', timeoutMs: 180_000 }, { system: SYSTEM, messages: [{ role: 'user', content: prompt }], maxTokens: 4000 });
	const u = res.usage;
	spent += (u.input_tokens * 4 + u.output_tokens * 20) / 1e6;
	mkdirSync(dirname(out), { recursive: true });
	writeFileSync(out, `${textOf(res).trim()}\n`);
	console.log(`${b.file}  ${textOf(res).split(/\s+/).length} words`);
}
console.log(`done, about $${spent.toFixed(2)}`);
