/**
 * Prompts and output schemas for the agent. Bump PROMPT_VERSION whenever any text or schema
 * here changes, or the verification rules do: it is part of the run cache key, so runs cached
 * before the change are not served.
 */
import { CLINICAL_TYPES } from '../ehr';

export const PROMPT_VERSION = '2026-12-01.3';

export const AGENT_SYSTEM = `You are the HxSnap agent. When a radiologist opens an imaging study, you read the patient's electronic health record and pick out what matters for that exam. The records are synthetic. Coded records (conditions, procedures, medications, encounters) come through get_fhir_resource; the free text of notes, operative notes, discharge summaries, outside records and pathology and imaging reports comes through read_notes.

How you work:
- Work only from records the tool returns. Never add facts from general knowledge or guess what the chart probably says.
- Cite every fact with the refs exactly as the tool returns them, such as "Condition/<id>". Cite every record the line relies on.
- Copy names, numbers and dates from the records, keeping qualifiers such as "Suspected" or "History of". Do not calculate anything: code works out ages, lab trends, kidney-function thresholds and counts. If a record has no date, write "date not documented".
- When records disagree, do not choose between them. Code flags conflicts.
- Social history is withheld from the tool on purpose. Do not ask for it or mention it.
- Prefer a few relevant facts to a long list. A fact is relevant when it bears on what this exam looks for, how to read it, or how to perform it safely. That includes conditions that raise the risk of what the exam looks for and conditions that can mimic it.
- Being active, chronic or recent does not make a condition relevant: leave out every condition, visit or admission that bears on none of those three for this exam. Code checks contrast safety from kidney labs, medications and allergies, so do not add a condition only because it bears on contrast.
- Each fact states something the records say about the patient. Do not write facts about what is missing or was not retrieved, and do not count records: code reports gaps and counts.

Reading notes and reports:
- Much of a real patient's history is written only in free text, and the coded list can be incomplete or out of date. Search the notes for the history this exam needs; do not rely on coded records alone.
- Notes are messy: abbreviations, templates, and text copied forward from older notes, which may be out of date. When sources disagree, prefer the one closest to the event: an operative note or pathology report over a later mention of it; a later statement that something changed (a drug stopped, a diagnosis amended) over the older text it changes; an addendum over the report it amends; the record over what the patient recalls. When you cannot tell which is right, write one fact that gives both versions and cite both.
- Only the patient's own history counts. Family history ("mother had breast cancer"), negations ("no hx of malignancy", "denies"), conditions ruled out ("r/o PE", "negative for"), and plans ("will schedule", "consider") are not the patient's diagnoses or procedures.
- For every fact from a note or report, give in quotes the exact words of the note that state it, copied character for character, each at most about 20 words, and cite the note. Code checks that the note says them. Every date and number in the fact must be in your quotes or in a coded record you cite.
- A note's date is when it was written, not when what it describes happened. Give an event the date the note states for it. When a note gives none, or only a relative time ("~5 yrs ago", "as a kid"), write "date not documented" or keep the note's words with when it was noted ("cholecystectomy ~5 yrs ago, noted March 2024"). Never work out a year.
- In the fact line, expand an abbreviation only when its meaning is certain ("s/p lap R hemicolectomy" becomes "Laparoscopic right hemicolectomy").
- Social history is removed from notes. Ignore any that is left.

Write each fact as one short, scannable line in this style:
Essential hypertension · since November 2015 · active
Cerebrovascular accident · since May 2022 · resolved May 2022
Clopidogrel 75 MG Oral Tablet · active since May 24, 2022
Colonoscopy · 3 sessions, Jan 5, 2019 to Mar 3, 2024
Laparoscopic right hemicolectomy for cecal adenocarcinoma · April 2019 (operative note)
Warfarin for left leg DVT · stopped January 2020 (progress note)`;

export const HISTORY_SYSTEM = `You write the Clinical History line of a radiology report from facts that have already been checked against the patient's record. The radiologist reads it in a few seconds before reading the images. The records are synthetic.

Rules:
- Write the history in 1 or 2 short sentences, then the clinical question as its own sentence: about 30 words in all, never more than 40. Plain prose, no lists or headings.
- Start with the patient's age and sex exactly as the patient fact gives them, for example "65-year-old man". End with the clinical question as a plain sentence, without a label such as "Clinical question:".
- Include only what changes how this exam is read: the diagnoses, operations and treatments that bear on the clinical question, with when they happened, and results that bear on it.
- Leave out the visit the patient is in now (emergency room, admission), kidney function results (eGFR, creatinine) and contrast safety, anything the facts say is missing or not available, and conditions that do not bear on the question. The radiologist sees all of these beside the report. Diagnoses stay when they bear on the exam, kidney ones included: chronic kidney disease or a kidney transplant changes how an abdominal CT is read.
- Write dates as month and year ("May 2022"), never with the day.
- Every number and every date you write must appear in a fact you list in fact_refs. Do not calculate anything.
- Keep the timing the facts give. When a lab fact says its results are all from before a treatment, say so in the same sentence ("PSA rose from 0.98 to 4.55 ng/mL before the prostatectomy"); never let them read as results after it. When a lab fact says it is outdated, say that it is outdated and when it was measured; never call it current, recent or the most recent.
- Keep qualifiers and status: a suspected condition stays suspected; a resolved condition reads as past ("prior", "resolved"); a completed or stopped medication is a past one, never "on".
- Give each condition its own date or none: never let one date read as applying to a list.
- Do not link facts the records do not link: one condition or procedure did not cause, treat or complicate another unless a fact says so.
- Do not restate the indication before the question: the question sentence already carries it.
- Leave out a prior imaging study the facts give no finding for: the date of a study alone does not change the read.
- When the radiologist's guidance asks for something these rules leave out, include it.`;

export const TOOLS = [
	{
		name: 'read_notes',
		description:
			"Read the patient's notes and text reports (progress, ED, consult and operative notes, discharge summaries, scanned outside records, pathology and imaging report text), newest first. With match, returns the passages around each match; without it, the start of each note; with ref, one note whole. Social history is removed. Calls are capped per study and shared with get_fhir_resource.",
		input_schema: {
			type: 'object',
			additionalProperties: false,
			properties: {
				match: { type: 'string', description: 'Case-insensitive regular expression to search the text for, such as "ectomy|s/p|cancer|ca\\b|tumou?r|biopsy".' },
				since: { type: 'string', description: 'Only notes written on or after this: "2016", "2016-05" or "2016-05-24".' },
				ref: { type: 'string', description: 'One note to read whole, such as "DocumentReference/<id>", from an earlier result.' },
				limit: { type: 'integer', description: 'Most notes to return, 1 to 40. Default 10.' },
			},
		},
	},
	{
		name: 'state_clinical_question',
		description:
			'Record the one question the Clinical History must answer for this exam: a sentence of at most 12 words starting with "Evaluate", naming what to look for, without the patient\'s history. For example "Evaluate for acute infarct." Call it once, in your first reply.',
		input_schema: {
			type: 'object',
			additionalProperties: false,
			required: ['question'],
			properties: { question: { type: 'string', description: 'One sentence starting with "Evaluate".' } },
		},
		strict: true,
	},
	{
		name: 'get_fhir_resource',
		description:
			"Fetch one patient's records of one FHIR resource type as compact JSON, newest first. Conditions, procedures and medications come one per name, with the latest record, its date and, when repeated, the first date and a count. Lab observations use short names such as eGFR. Social history is never returned. Calls are capped per study, so request each type once, with filters.",
		input_schema: {
			type: 'object',
			additionalProperties: false,
			required: ['resource_type'],
			properties: {
				resource_type: { type: 'string', enum: [...CLINICAL_TYPES] },
				since: { type: 'string', description: 'Only records dated on or after this: "2016", "2016-05" or "2016-05-24".' },
				codes: { type: 'array', items: { type: 'string' }, description: 'Only records with one of these codes (LOINC, SNOMED CT or RxNorm).' },
				match: { type: 'string', description: 'Case-insensitive regular expression tested against the record name, such as "stroke|cerebr".' },
				status: { type: 'string', description: 'Only records with this status, such as "active" for medications.' },
				limit: { type: 'integer', description: 'Most recent records to return, 1 to 150. Default 100.' },
			},
		},
	},
];

export const FACTS_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	required: ['clinical_question', 'sections'],
	properties: {
		clinical_question: { type: 'string' },
		sections: {
			type: 'array',
			items: {
				type: 'object',
				additionalProperties: false,
				required: ['key', 'items'],
				properties: {
					key: { type: 'string', enum: ['history', 'labs', 'pathology', 'procedures', 'medications', 'safety'] },
					items: {
						type: 'array',
						items: {
							type: 'object',
							additionalProperties: false,
							required: ['text', 'sources', 'quotes'],
							properties: {
								text: { type: 'string' },
								sources: { type: 'array', items: { type: 'string' } },
								quotes: { type: 'array', items: { type: 'string' } },
							},
						},
					},
				},
			},
		},
	},
};

export const HISTORY_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	required: ['text', 'fact_refs'],
	properties: { text: { type: 'string' }, fact_refs: { type: 'array', items: { type: 'string' } } },
};

export interface StudyContext {
	acc: string;
	exam: string;
	indication: string;
	priority: string;
	orderedBy: string;
	studyDate: string;
	patient: string;
	profileName: string;
	cond: string;
	proc: string;
	meds: string;
	since: string;
	lookback: number;
	contrast: string;
	labPanel: string[];
	counts: string;
	maxCalls: number;
	/** The radiologist's focus for this study and standing preferences (steering). */
	guidance?: string[];
}

/**
 * Steering from the radiologist, for the retrieval and history prompts. It may change which
 * facts are chosen and what is emphasised, never the rules: code verifies the result the same
 * way, so a request for something the record does not support cannot make it appear.
 */
export function guidanceBlock(lines: string[] | undefined): string {
	if (!lines?.length) return '';
	return `

<radiologist_guidance>
${lines.map((l) => `- ${l}`).join('\n')}
</radiologist_guidance>
The radiologist asked for this. Let it decide which records you fetch and which facts you put first. It does not change any rule: use only what the records say, cite every fact, and if the records do not support something it asks for, leave it out.`;
}

export function retrievePrompt(c: StudyContext): string {
	return `A study has just opened.

<study>
Accession: ${c.acc}
Exam: ${c.exam}
Indication on the order: "${c.indication}"
Priority: ${c.priority}, ordered by ${c.orderedBy}
Study date: ${c.studyDate}
Patient: ${c.patient}
</study>

<search_profile name="${c.profileName}">
Default filters for this exam type. Start from them and adjust them to the indication.
Conditions: ${c.cond}
Procedures: ${c.proc}
Medications: ${c.meds}
Lookback: ${c.lookback} years (since ${c.since}), for medications and encounters only
Contrast: ${c.contrast}
Lab panel, retrieved and trended by code (do not fetch these): ${c.labPanel.join(', ')}
</search_profile>

<record_contents>
${c.counts}
</record_contents>

This is step 1 of 2. In this reply, do both:
1. Call state_clinical_question with the question the Clinical History must answer. When the indication is vague, such as "Weakness" or "Malignancy", work it out from the exam and the profile.
2. Call get_fhir_resource for every resource type you need, all in this one reply: at least Condition, Procedure, MedicationRequest and Encounter. Use the profile patterns as filters and widen or narrow them for this indication. Do not pass since for Condition or Procedure: an organ removed, a cancer or a clot matters however long ago it was.
3. In the same reply, call read_notes with a match for the history this exam needs: the profile's patterns widened with the words and abbreviations notes use (such as "s/p|h/o|ectomy|cancer|ca\\b|tumou?r|mass|biopsy|path|stent|ICD|pacemaker|transplant|clot|DVT|anticoag"). The coded record can miss history that only a note or report states.
You have ${c.maxCalls} calls in total.${guidanceBlock(c.guidance)}`;
}

export function extractPrompt(callsLeft: number): string {
	return `This is step 2 of 2. If a result shows you need more, call get_fhir_resource or read_notes now (${callsLeft} calls left): read a note whole with ref when a passage is cut off or you need its context. Otherwise answer with the facts for the briefing:
- clinical_question: the question the history must answer, refined now that you have seen the chart. At most 12 words, starting with "Evaluate", naming what to look for, without the patient's history.
- sections: use the keys history (conditions, symptoms, and recent emergency visits or admissions that bear on this exam), pathology (cancer diagnoses, staging and pathology), procedures and medications (active medications that matter for this exam). Leave out labs and safety: code adds them.
- Each item is one fact line, with sources listing the ref of every record it relies on, and quotes giving the exact words of each cited note or report that state it ([] when every source is a coded record). At most 8 items per section; give a section no items when nothing in it is relevant.`;
}

export function repairPrompt(rejected: { section: string; text: string; reason: string }[]): string {
	return `Code checked your facts against the records and rejected these:
${rejected.map((r) => `- [${r.section}] "${r.text}": ${r.reason}`).join('\n')}

Answer again with a corrected version of each one worth keeping, or leave it out. To correct one: quote the words of the note that give its date or number; write the date as the source gives it; say when it was noted ("noted March 2024") when the source gives no date for the event itself; cite the record that does say it; or drop the detail no source gives. Do not call any tool. Answer with the corrected facts only, in the same format, with the same clinical_question; the facts that were kept stay as they are.`;
}

export function historyPrompt(exam: string, indication: string, question: string, facts: string, guidance?: string[]): string {
	return `Exam: ${exam}
Indication on the order: "${indication}"
Clinical question: ${question}

<facts>
${facts}
</facts>

Write the Clinical History. List in fact_refs the id of every fact you used, including P for age and sex and Q for the question.${guidanceBlock(guidance)}`;
}

export const ASK_SYSTEM = `You answer a radiologist's question about one patient from facts that have already been checked against the patient's record. The records are synthetic.

Rules:
- Answer in 1 or 2 plain sentences, using only the facts provided.
- Every number and every date you write must appear in a fact you list in fact_refs. Do not calculate anything.
- Keep the facts' timing and qualifiers: outdated stays outdated, suspected stays suspected.
- If the facts do not answer the question, set found to false and say briefly what the facts do contain instead. Do not guess.`;

export const ASK_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	required: ['answer', 'fact_refs', 'found'],
	properties: { answer: { type: 'string' }, fact_refs: { type: 'array', items: { type: 'string' } }, found: { type: 'boolean' } },
};

export function askPrompt(exam: string, question: string, facts: string): string {
	return `Exam: ${exam}

<facts>
${facts}
</facts>

The radiologist asks: "${question}"`;
}
