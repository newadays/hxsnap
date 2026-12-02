/**
 * Writes the free-text clinical notes of the hand-built test patients (ehr/scenarios.py), once,
 * from each note's brief; also the scanned documents (faxes) and reports that carry a brief. Synthetic data only: every patient, clinician and hospital is invented.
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

// Reports and faxes look as they do when filed: a radiology report's sections, a fax's header.
const FORMAT = {
	radiology: `Format: a radiology report as the RIS files it, plain text: EXAM and DATE, CLINICAL HISTORY, TECHNIQUE, COMPARISON, FINDINGS (by organ or region), IMPRESSION (numbered), then the radiologist's electronic signature. An invented radiologist.`,
	pathology: `Format: a surgical pathology report, plain text: SPECIMEN, CLINICAL HISTORY, GROSS DESCRIPTION, MICROSCOPIC DESCRIPTION, DIAGNOSIS (with the synoptic items the brief gives), then the pathologist's electronic signature. An invented pathologist.`,
	scan: `Format: the text of a faxed document, to be printed as an image. Start with exactly these header lines, then a blank line, then the document:
style: fax
fax_header: FROM: <SENDING OFFICE IN CAPITALS>  FAX 555-01<two digits>   <filed date as MM/DD/YYYY> <HH:MM>
pages: <number of pages>
The document: the sender's letterhead with "(fictional)" after the name, the patient's name and date of birth on every page, and a signature. Put a line holding only ---page--- between pages. Lines of at most 64 characters, about 34 lines a page.`,
};

/** A fax's text, wrapped to the 66 characters and 38 lines a printed page holds. */
function paginate(text) {
	const [head, ...rest] = text.split('\n\n');
	const wrap = (line) => {
		const out = [];
		let l = line;
		while (l.length > 66) {
			const cut = l.lastIndexOf(' ', 66) > 20 ? l.lastIndexOf(' ', 66) : 66;
			out.push(l.slice(0, cut));
			l = '  ' + l.slice(cut).trimStart();
		}
		return [...out, l];
	};
	const pages = [];
	for (const page of rest.join('\n\n').split(/^---page---$/m)) {
		const lines = page.replace(/^\n+|\n+$/g, '').split('\n').flatMap(wrap);
		for (let i = 0; i < lines.length; i += 38) pages.push(lines.slice(i, i + 38).join('\n'));
	}
	const meta = head.split('\n').filter((l) => !/^pages:/.test(l));
	return `${meta.join('\n')}\npages: ${pages.length}\n\n${pages.join('\n---page---\n')}`;
}

const briefs = JSON.parse(execFileSync('python3', [join(REPO, 'ehr', 'scenarios.py'), 'briefs'], { encoding: 'utf8' }));
let spent = 0;
for (const b of briefs) {
	if (ONLY.size && !ONLY.has(b.key)) continue;
	const out = join(REPO, 'ehr', b.file);
	if (existsSync(out) && !FORCE) continue;
	const kind = b.kind || 'note';
	const prompt = `Patient: ${b.patient}
${kind === 'note' ? 'Note' : kind === 'scan' ? 'Scanned document' : kind === 'pathology' ? 'Pathology report' : 'Radiology report'}: ${b.title}, dated ${b.date}${b.filed ? `, faxed and filed ${b.filed}` : ''}
Length: about ${b.words} words
${FORMAT[kind] || ''}
<brief>
${b.brief}
</brief>
${b.others.length ? `\nThe patient's other notes, for consistency (do not repeat them unless the brief says this note copies them forward):\n${b.others.map((o) => `- ${o}`).join('\n')}\n` : ''}
Write the ${kind === 'note' ? 'note' : kind === 'scan' ? 'document' : 'report'}.`;
	const res = await callClaude({ apiKey: API_KEY, model: MODEL, effort: 'medium', timeoutMs: 180_000 }, { system: SYSTEM, messages: [{ role: 'user', content: prompt }], maxTokens: 4000 });
	const u = res.usage;
	spent += (u.input_tokens * 4 + u.output_tokens * 20) / 1e6;
	mkdirSync(dirname(out), { recursive: true });
	writeFileSync(out, `${kind === 'scan' ? paginate(textOf(res).trim()) : textOf(res).trim()}\n`);
	console.log(`${b.file}  ${textOf(res).split(/\s+/).length} words`);
}
console.log(`done, about $${spent.toFixed(2)}`);
