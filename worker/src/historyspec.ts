/**
 * What belongs in the Clinical History, as code.
 *
 * The history is the line the radiologist reads at the top of the report: the history that
 * bears on the clinical question, then the question. The briefing beside it keeps everything
 * else. By default the history leaves out:
 *   - kidney function and other contrast-safety lines (they belong to protocoling: Safety box),
 *   - gaps in the record ("no prior imaging", "no eGFR available"),
 *   - conflicts in the record (two eGFRs the same day, hospice beside ongoing visits),
 *   - risk-factor labs (A1c, glucose, LDL: the condition is the history), and blood counts
 *     unless abnormal and current,
 *   - smoking status, except for chest CT (a mass is in the differential), not for PE angiography,
 *   - day-level dates (month and year read faster).
 * The radiologist's steering or standing preferences can ask for any of them back.
 *
 * historyFacts() decides which verified facts the history writer sees; styleProblem() checks
 * the written history against the same rules. Fact checks (verify.ts) are separate and always
 * apply: this module only decides what is worth saying.
 */
import type { Fact } from './agent';

/** At most this many words; the prompt asks for about 30. */
export const MAX_WORDS = 40;

const KIDNEY_LAB = /^(eGFR|Creatinine)$/;
/** Labs that rarely change how an image is read unless they are abnormal and current. */
const ROUTINE_LAB = /^(Hemoglobin|WBC|Platelets|Glucose|Hemoglobin A1c|LDL cholesterol|Fecal occult blood)$/;
/** Risk-factor labs: the condition (diabetes, hyperlipidaemia) is the history, the value never is. */
const RISK_LAB = /^(Glucose|Hemoglobin A1c|LDL cholesterol)$/;
const KIDNEY_TEXT = /\b(eGFR|creatinine|kidney function|renal function)\b/i;
const SMOKING = /^Smoking status:/;

/** What steering has to say to bring back what is left out by default. */
const ASKS = {
	kidney: /\b(e?gfr|kidney|renal|creatinine|contrast)\b/i,
	safety: /\b(safety|allerg\w*|devices?|pacemaker|implants?|contrast)\b/i,
	gaps: /\b(missing|gaps?|not available|unavailable|comparison|prior imaging)\b/i,
	labs: /\b(labs?|wbc|hemoglobin|platelets?|counts?|glucose)\b/i,
	smoking: /\b(smok\w*|tobacco|pack[- ]years?)\b/i,
	dates: /\b(exact|full|day)[- ]?(dates?|level)\b/i,
	conflicts: /\b(conflicts?|discrepan\w*|disagree\w*|goals of care|hospice)\b/i,
};
type Ask = keyof typeof ASKS;

export interface HistoryScope {
	/** The exam profile key, such as "onc_chest". */
	profile: string;
	/** The exam name, such as "CT angiography chest (PE protocol)". */
	exam?: string;
	/** The radiologist's steering and standing preferences, if any. */
	guidance?: string[];
}

function asked(scope: HistoryScope, what: Ask): boolean {
	return (scope.guidance ?? []).some((g) => ASKS[what].test(g));
}

/** Smoking bears on a chest CT (a nodule, a mass behind a cough or a pneumonia), not on a PE study. */
function smokingMatters(scope: HistoryScope): boolean {
	return scope.profile === 'onc_chest' || (scope.profile === 'chest' && !/angiograph|PE protocol/i.test(scope.exam ?? ''));
}

/** Why a verified fact stays out of the history (null: the writer may use it). */
export function leftOut(f: Fact, scope: HistoryScope): string | null {
	const kind = f.id[0];
	const lab = f.timing?.lab ?? '';
	switch (kind) {
		case 'S':
			return asked(scope, 'safety') || asked(scope, 'kidney') ? null : 'safety: shown in the briefing';
		case 'G':
			return asked(scope, 'gaps') ? null : 'gap in the record: shown in the briefing';
		case 'D':
			// Conflicts are for the radiologist to resolve in the chart (a hospice entry beside
			// ongoing clinic visits), not facts about the patient to read the images by.
			if (KIDNEY_TEXT.test(f.text)) return asked(scope, 'kidney') ? null : 'kidney-function conflict: shown in the briefing';
			return asked(scope, 'conflicts') ? null : 'conflict in the record: shown in the briefing';
		case 'M':
			return f.flag && !asked(scope, 'kidney') ? 'listed for contrast safety only' : null;
		case 'H':
			return SMOKING.test(f.text) && !smokingMatters(scope) && !asked(scope, 'smoking') ? 'smoking status: chest CT only, not PE angiography' : null;
		case 'L':
			if (KIDNEY_LAB.test(lab)) return asked(scope, 'kidney') ? null : 'kidney function: shown in the briefing';
			if (RISK_LAB.test(lab) && !asked(scope, 'labs')) return 'risk-factor lab: the condition is the history';
			if (ROUTINE_LAB.test(lab) && (!f.abnormal || f.timing?.outdated) && !asked(scope, 'labs')) return 'routine lab, normal or outdated';
			return null;
		default:
			return null;
	}
}

/** The facts the history writer sees. Ids are kept, so fact_refs still match the briefing. */
export function historyFacts(facts: Fact[], scope: HistoryScope): Fact[] {
	return facts.filter((f) => leftOut(f, scope) === null);
}

const ABSENCE = /\b(no|without) (prior|current|recent|available)\b|\bnot (available|documented|recorded)\b|\bunavailable\b|\bis not on record\b/gi;
const DAY_DATE = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.? \d{1,2}, \d{4}\b/;
const PRESENT_VISIT = /\b(presenting|presents|admitted|seen) (to|in|at|through|via) the (emergency|ER\b|ED\b)|\bin the emergency (room|department)\b/i;

/**
 * A style rule the history breaks, as an instruction for the rewrite (null: none). Unlike the
 * fact checks these never block a history: after one rewrite the draft is accepted as it is.
 */
export function styleProblem(text: string, scope: HistoryScope): string | null {
	const words = text.split(/\s+/).filter(Boolean).length;
	if (words > MAX_WORDS) return `it has ${words} words; keep it under ${MAX_WORDS} by dropping what does not bear on the clinical question`;
	if (!asked(scope, 'kidney') && KIDNEY_TEXT.test(text)) return 'it mentions kidney function, which the briefing shows beside the report; leave it out';
	const absence = [...text.matchAll(ABSENCE)].find((m) => !/date not documented/i.test(text.slice(Math.max(0, m.index - 5), m.index + m[0].length)));
	if (absence && !asked(scope, 'gaps')) return `it says what is missing ("${absence[0]}"); state only what the record shows`;
	if (DAY_DATE.test(text) && !asked(scope, 'dates')) return 'it gives a full date; write month and year';
	if (/\b(clinical )?question:/i.test(text)) return 'it labels the question; end with the question as a plain sentence';
	if (PRESENT_VISIT.test(text)) return 'it describes the current visit, which the order already says; leave it out';
	return null;
}
