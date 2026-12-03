/**
 * Getting started (public/onboarding.js): what a user has done of the welcome tour and the home
 * page's checklist, kept with their own settings (user_settings, under "onboarding") so it
 * follows them across devices. Each step is a timestamp, set once.
 *
 *   GET /api/me/onboarding   {onboarding: {shown?, video?, opened?, steered?, done?, dismissed?, hidden?}}
 *   PUT /api/me/onboarding   {video?: true, opened?: true, ...} marks those steps (merged, never cleared)
 *
 * The write is one statement (json_set), so it cannot undo a settings save made at the same time,
 * and PUT /api/me/settings keeps this field (src/specialties.ts).
 */
import { HttpError, readJson } from './api';
import type { User } from './auth';
import { json } from './http';

/** shown: the tour opened by itself (it does so once); video: watched the video; opened, steered:
 *  a study; done, dismissed: the tour; hidden: the checklist. */
export const STEPS = ['shown', 'video', 'opened', 'steered', 'done', 'dismissed', 'hidden'] as const;
export type Onboarding = Partial<Record<(typeof STEPS)[number], number>>;

function own(u: User | null): User {
	if (!u || u.via === 'local') throw new HttpError(400, 'invalid_argument', 'Sign in to keep your own progress');
	return u;
}

export async function getOnboarding(env: Env, user: string): Promise<Onboarding> {
	const row = await env.DB.prepare("SELECT json_extract(value, '$.onboarding') AS o FROM user_settings WHERE user = ?").bind(user).first<{ o: string | null }>();
	try {
		const o = row?.o ? (JSON.parse(row.o) as Record<string, unknown>) : {};
		return Object.fromEntries(STEPS.filter((s) => typeof o[s] === 'number').map((s) => [s, o[s] as number]));
	} catch {
		return {};
	}
}

/** GET /api/me/onboarding. */
export async function onboardingRoute(env: Env, user: User | null): Promise<Response> {
	return json({ onboarding: await getOnboarding(env, own(user).user) });
}

/** PUT /api/me/onboarding {step: true, ...}: marks steps done; a step already marked keeps its time. */
export async function saveOnboardingRoute(env: Env, request: Request, user: User | null): Promise<Response> {
	const u = own(user);
	const body = await readJson(request);
	const marked = STEPS.filter((s) => body[s] === true);
	if (!marked.length) throw new HttpError(400, 'invalid_argument', `Mark one of: ${STEPS.join(', ')}`);
	const t = Date.now();
	for (const step of marked) {
		const path = `$.onboarding.${step}`; // from STEPS only
		await env.DB.prepare(
			`INSERT INTO user_settings (user, value, updated_at) VALUES (?, json_object('onboarding', json_object(?, ?)), datetime('now'))
			 ON CONFLICT (user) DO UPDATE SET value = CASE
				WHEN json_extract(user_settings.value, '$.onboarding') IS NULL THEN json_set(user_settings.value, '$.onboarding', json_object(?, ?))
				ELSE json_set(user_settings.value, '${path}', COALESCE(json_extract(user_settings.value, '${path}'), ?)) END`,
		)
			.bind(u.user, step, t, step, t, t)
			.run();
	}
	return onboardingRoute(env, u);
}
