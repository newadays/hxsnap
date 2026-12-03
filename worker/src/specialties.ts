/**
 * Subspecialties and each radiologist's own settings: the two layers of guidance above the
 * institution's prompts (src/promptstore.ts) and standing preferences.
 *
 * - A subspecialty (Body, Neuro, MSK, Chest, Breast, Cardiac, Nuclear, Peds, IR, ER) has guidance
 *   lines its radiologists switch on and edit, and the quick questions they start with.
 *   Its lines steer every run of an exam it covers (exam anatomy, or an order from the emergency
 *   department for ER). The suggested lines ship switched off, so histories do not change until
 *   a radiologist turns one on.
 * - A radiologist picks a subspecialty, a style (length, what to lead with, kidney function,
 *   social history), lines of their own and their own quick questions. Their style and lines
 *   steer the runs they start, rewrites they ask for, but not the automatic run when an order
 *   arrives (nobody is signed in to it).
 *
 * Every line is guidance: it changes what is chosen and put first, never the checks (code
 * verifies every fact the same way, prompts/index.ts guidanceBlock).
 */
import { HttpError, readJson } from './api';
import type { User } from './auth';
import type { Order } from './config';
import { json } from './http';

export interface Specialty {
	key: string;
	name: string;
	/** Which exams it covers, in words, for the settings page. */
	covers: string;
	lines: { text: string; on: boolean }[];
	questions: string[];
}

const S = (key: string, name: string, covers: string, lines: string[], questions: string[]): Specialty => ({ key, name, covers, lines: lines.map((text) => ({ text, on: false })), questions });

export const SPECIALTIES: Specialty[] = [
	S('body', 'Body (abdomen and pelvis)', 'CT and MRI of the abdomen and pelvis', [
		'Lead with prior abdominal and pelvic surgery, with side and date.',
		'Give a known abdominal or pelvic malignancy with its stage and treatment dates.',
		'For a contrast exam, include the latest kidney function with its date.',
	], ['Oncologic history?', 'Surgical history?', 'Prior bowel surgery?']),
	S('neuro', 'Neuroradiology', 'Head, brain, neck and spine', [
		'Lead with prior intracranial surgery, shunts and implanted devices.',
		'Give seizure history and prior stroke with dates when the records give them.',
		'For a head CT, give anticoagulant and antiplatelet therapy.',
	], ['Prior craniotomy or shunt?', 'Seizure history?', 'Anticoagulation?', 'Implanted device?']),
	S('msk', 'Musculoskeletal', 'Bones, joints and extremities', [
		'Give prior orthopedic surgery and hardware of the imaged region, with side and date.',
		'Give inflammatory arthritis, gout and osteoporosis when they bear on the exam.',
	], ['Prior hardware?', 'Trauma history?', 'Inflammatory arthritis?', 'Osteoporosis?']),
	S('chest', 'Chest (thoracic)', 'CT of the chest, including CT angiography for PE', [
		'Give smoking history with pack-years and quit date when the records give them.',
		'For a PE study, give prior PE or DVT and current anticoagulation.',
		'Give a known thoracic malignancy with its treatment dates.',
	], ['Smoking history?', 'Prior PE or DVT?', 'Malignancy?', 'Prior chest surgery?']),
	S('breast', 'Breast imaging', 'Mammography, breast ultrasound and breast MRI', [
		'Give prior breast biopsies and surgery with side, date and pathology.',
		'Give hormone therapy with dates when the records give it.',
	], ['Prior biopsies?', 'Breast surgery?', 'Hormone therapy?', 'Breast cancer history?']),
	S('cardiac', 'Cardiac imaging', 'Cardiac CT and MRI, coronary CT angiography', [
		'Give coronary disease, prior MI, stents, bypass grafts and valve surgery with dates.',
		'Give rhythm (atrial fibrillation) and rate-control medication for a cardiac CT.',
		'Give pacemakers and defibrillators with their MRI-conditional status when known.',
	], ['Prior stents or CABG?', 'Arrhythmia?', 'Pacemaker or ICD?']),
	S('nuclear', 'Nuclear medicine and PET', 'PET/CT, SPECT and other nuclear studies', [
		'For PET, give diabetes and glucose-lowering therapy.',
		'Give recent chemotherapy, radiation and growth-factor treatment with dates: they change uptake.',
		'For a thyroid study, give thyroid disease and its treatment with dates.',
	], ['Diabetes or insulin?', 'Recent chemo or radiation?', 'Thyroid history?', 'Oncologic history?']),
	S('peds', 'Pediatric radiology', 'Children (chosen by the radiologist)', [
		'Give congenital conditions, prematurity and prior surgery when the records give them.',
		'Give prior sedation or anesthesia problems when the records give them.',
	], ['Congenital conditions?', 'Prior surgery?', 'Sedation problems?', 'Recent infection?']),
	S('ir', 'Interventional radiology', 'Image-guided procedures', [
		'Give anticoagulant and antiplatelet therapy, and the latest platelets and INR with dates.',
		'Give contrast allergy and the latest kidney function.',
	], ['Anticoagulation?', 'Platelets and INR?', 'Contrast allergy?', 'Prior procedures here?']),
	S('er', 'Emergency radiology', 'Orders from the emergency department', [
		'Be brief: give only history that changes the emergency read, such as anticoagulation, recent surgery, malignancy and pregnancy.',
	], ['Anticoagulation?', 'Recent surgery?', 'Pregnancy?', 'Malignancy?']),
];
const KEYS = SPECIALTIES.map((s) => s.key);

/** The subspecialties whose lines steer a run of this order. Matches the exam catalog's own
 * fields (worker/src/data/exams.json), not clinical text. */
export function specialtiesFor(order: Pick<Order, 'exam' | 'anatomy' | 'modality' | 'orderedBy'>): string[] {
	const t = `${order.exam} ${order.anatomy}`;
	const out: string[] = [];
	if (/breast|mammo/i.test(t)) out.push('breast');
	else if (/\bPET\b|nuclear|SPECT|scintig/i.test(t) || /^(NM|PT)$/.test(order.modality)) out.push('nuclear');
	else if (/cardiac|coronary|heart/i.test(t)) out.push('cardiac');
	else if (/biopsy|drain|emboli|ablation|guided/i.test(t)) out.push('ir');
	else if (/head|brain|neck|spine|orbit|sinus/i.test(t)) out.push('neuro');
	else if (/chest|lung|thora/i.test(t)) out.push('chest');
	else if (/abdom|pelvi|liver|kidney|renal|prostate|bowel/i.test(t)) out.push('body');
	else if (/knee|shoulder|hip|ankle|wrist|elbow|extremit|hand|foot|bone|joint/i.test(t)) out.push('msk');
	if (/emergency/i.test(order.orderedBy)) out.push('er');
	return out;
}

// ------------------------------------------------------------------ subspecialty settings (any radiologist)

async function getSetting<T>(env: Env, key: string): Promise<T | null> {
	const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>().catch(() => null);
	if (!row) return null;
	try {
		return JSON.parse(row.value) as T;
	} catch {
		return null;
	}
}
async function putSetting(env: Env, key: string, value: unknown, by: string): Promise<void> {
	await env.DB.prepare(
		"INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
	)
		.bind(key, JSON.stringify(value), by)
		.run();
}

/** Every subspecialty with its radiologists' edits applied. */
export async function getSpecialties(env: Env): Promise<(Specialty & { edited: boolean })[]> {
	const saved = await getSetting<Record<string, Pick<Specialty, 'lines' | 'questions'>>>(env, 'specialties');
	return SPECIALTIES.map((s) => (saved?.[s.key] ? { ...s, ...saved[s.key], edited: true } : { ...s, edited: false }));
}

const MAX_LINE = 300;
const MAX_Q = 80;
function cleanLines(v: unknown, max: number): { text: string; on: boolean }[] {
	if (!Array.isArray(v) || v.length > max) throw new HttpError(400, 'invalid_argument', `lines must be a list of at most ${max}`);
	return v.map((l) => {
		const text = typeof l === 'string' ? l : (l as { text?: unknown })?.text;
		if (typeof text !== 'string' || !text.trim() || text.length > MAX_LINE) throw new HttpError(400, 'invalid_argument', `each line is 1 to ${MAX_LINE} characters`);
		return { text: text.trim(), on: typeof l === 'string' ? true : (l as { on?: unknown }).on !== false };
	});
}
function cleanQuestions(v: unknown): string[] {
	if (!Array.isArray(v) || v.length > 8) throw new HttpError(400, 'invalid_argument', 'questions must be a list of at most 8');
	return v.map((q) => {
		if (typeof q !== 'string' || !q.trim() || q.length > MAX_Q) throw new HttpError(400, 'invalid_argument', `each question is 1 to ${MAX_Q} characters`);
		return q.trim();
	});
}

/** PUT /api/specialties/:key {lines, questions} or {reset: true}: a radiologist's edit, shared by everyone in that subspecialty. */
export async function saveSpecialty(env: Env, key: string, request: Request, by: User): Promise<Response> {
	// The standards steer every radiologist's runs, and anyone can make an account: administrators only.
	if (by.role !== 'admin') throw new HttpError(403, 'forbidden', 'Only an administrator can change the subspecialty standards');
	if (!KEYS.includes(key)) throw new HttpError(404, 'not_found', 'Unknown subspecialty');
	const body = await readJson(request);
	const saved = (await getSetting<Record<string, Pick<Specialty, 'lines' | 'questions'>>>(env, 'specialties')) ?? {};
	if (body.reset === true) delete saved[key];
	else saved[key] = { lines: cleanLines(body.lines, 12), questions: cleanQuestions(body.questions) };
	await putSetting(env, 'specialties', saved, by.name);
	return json({ specialties: await getSpecialties(env) });
}

/** The switched-on subspecialty lines for this order, as guidance. */
export async function specialtyGuidance(env: Env, order: Order): Promise<string[]> {
	const keys = specialtiesFor(order);
	if (!keys.length) return [];
	const all = await getSpecialties(env);
	return keys.flatMap((k) => {
		const s = all.find((x) => x.key === k)!;
		return s.lines.filter((l) => l.on).map((l) => `${s.name} standard: ${l.text}`);
	});
}

// ------------------------------------------------------------------ a radiologist's own settings

export interface Style {
	length: 'terse' | 'standard' | 'detailed';
	lead: 'indication' | 'oncologic' | 'surgical';
	kidney: 'default' | 'contrast' | 'always';
	social: 'relevant' | 'always';
}
export interface MySettings {
	specialty: string | null;
	style: Style;
	lines: { text: string; on: boolean }[];
	/** Null: the subspecialty's questions. */
	questions: string[] | null;
}
export const DEFAULT_STYLE: Style = { length: 'standard', lead: 'indication', kidney: 'default', social: 'relevant' };
const DEFAULT_MINE: MySettings = { specialty: null, style: DEFAULT_STYLE, lines: [], questions: null };
const GENERAL_QUESTIONS = ['Oncologic history?', 'Surgical history?', 'Any implanted device?'];

/** A style as guidance lines, so the radiologist sees exactly what their choices ask for. */
export function styleLines(s: Style): string[] {
	const out: string[] = [];
	if (s.length === 'terse') out.push('Keep the history very short: about 15 words, never more than 25.');
	if (s.length === 'detailed') out.push('The history may run up to 40 words when the facts warrant it.');
	if (s.lead === 'oncologic') out.push('Lead with the oncologic history: diagnoses, stage, treatments and their dates.');
	if (s.lead === 'surgical') out.push('Lead with the surgical history: operations and their dates.');
	if (s.kidney === 'contrast') out.push('For an exam with IV contrast, include the latest kidney function (eGFR or creatinine) with its date.');
	if (s.kidney === 'always') out.push('Include the latest kidney function (eGFR or creatinine) with its date.');
	if (s.social === 'always') out.push('Include tobacco, alcohol and drug use whenever the records give them.');
	return out;
}

export function myGuidance(m: MySettings): string[] {
	return [...styleLines(m.style), ...m.lines.filter((l) => l.on).map((l) => l.text)].map((l) => `Radiologist's preference: ${l}`);
}

export async function getMine(env: Env, user: string): Promise<MySettings> {
	const row = await env.DB.prepare('SELECT value FROM user_settings WHERE user = ?').bind(user).first<{ value: string }>().catch(() => null);
	if (!row) return DEFAULT_MINE;
	try {
		const v = JSON.parse(row.value) as Partial<MySettings>;
		return { specialty: v.specialty ?? null, style: { ...DEFAULT_STYLE, ...v.style }, lines: v.lines ?? [], questions: v.questions ?? null };
	} catch {
		return DEFAULT_MINE;
	}
}

/** The quick questions a radiologist sees in the widget. */
export async function myQuestions(env: Env, m: MySettings): Promise<string[]> {
	if (m.questions) return m.questions;
	if (!m.specialty) return GENERAL_QUESTIONS;
	return (await getSpecialties(env)).find((s) => s.key === m.specialty)?.questions ?? GENERAL_QUESTIONS;
}

const pick = <T extends string>(v: unknown, allowed: readonly T[], field: string): T => {
	if (!allowed.includes(v as T)) throw new HttpError(400, 'invalid_argument', `${field} must be one of: ${allowed.join(', ')}`);
	return v as T;
};

/** GET /api/me/settings: the signed-in radiologist's settings, quick questions and guidance. */
export async function mineRoute(env: Env, u: User): Promise<Response> {
	const m = await getMine(env, u.user);
	return json({ user: u, settings: m, questions: await myQuestions(env, m), guidance: myGuidance(m), specialties: await getSpecialties(env) });
}

/** PUT /api/me/settings {specialty, style, lines, questions}. */
export async function saveMineRoute(env: Env, request: Request, u: User): Promise<Response> {
	if (u.via === 'local') throw new HttpError(400, 'invalid_argument', 'Sign in to keep settings of your own');
	const b = await readJson(request);
	const st = (b.style ?? {}) as Record<string, unknown>;
	const m: MySettings = {
		specialty: b.specialty == null || b.specialty === '' ? null : pick(b.specialty as string, KEYS, 'specialty'),
		style: {
			length: pick(st.length ?? 'standard', ['terse', 'standard', 'detailed'] as const, 'style.length'),
			lead: pick(st.lead ?? 'indication', ['indication', 'oncologic', 'surgical'] as const, 'style.lead'),
			kidney: pick(st.kidney ?? 'default', ['default', 'contrast', 'always'] as const, 'style.kidney'),
			social: pick(st.social ?? 'relevant', ['relevant', 'always'] as const, 'style.social'),
		},
		lines: cleanLines(b.lines ?? [], 10),
		questions: b.questions == null ? null : cleanQuestions(b.questions),
	};
	// Keeps the getting-started progress stored beside these settings (src/onboarding.ts).
	await env.DB.prepare(
		`INSERT INTO user_settings (user, value, updated_at) VALUES (?, ?, datetime('now'))
		 ON CONFLICT(user) DO UPDATE SET updated_at = excluded.updated_at, value = CASE
			WHEN json_extract(user_settings.value, '$.onboarding') IS NULL THEN excluded.value
			ELSE json_set(excluded.value, '$.onboarding', json(json_extract(user_settings.value, '$.onboarding'))) END`,
	)
		.bind(u.user, JSON.stringify(m))
		.run();
	return mineRoute(env, u);
}
