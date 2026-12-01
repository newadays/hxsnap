/**
 * Orders, exam profiles and record rules, exported from data-pipeline/build.py by
 * data-pipeline/export_config.py. Edit build.py and re-run the export rather than editing the
 * JSON by hand, so the replay and the Worker keep using the same values.
 */
import ordersJson from './data/orders.json';
import profilesJson from './data/profiles.json';
import rulesJson from './data/rules.json';

export interface Order {
	acc: string;
	patientId: string;
	exam: string;
	modality: 'CT' | 'MR';
	anatomy: string;
	indication: string;
	profile: string;
	priority: string;
	orderedBy: string;
	time: string;
}

/** What one exam type looks for. Patterns are case-insensitive regular expressions. */
export interface Profile {
	name: string;
	/** Condition names that matter for this exam. */
	cond: string;
	/** Lab display-name prefixes, in the order the briefing lists them. */
	labs: string[];
	/** Procedure names that matter. */
	proc: string;
	/** Medication names that matter. */
	meds: string;
	contrast: 'iodinated' | 'gadolinium' | null;
	/** Years of history to search. */
	lookback: number;
}

/** The demo's 30 orders, as exported from build.py. */
export const DEMO_ORDERS: readonly Order[] = ordersJson as Order[];
/** The orders HxSnap serves: the demo's, or, when reading a FHIR server, that day's orders from
 * it (fhirserver.ts syncOrders replaces the contents). */
export const ORDERS: Order[] = [...DEMO_ORDERS];
export const PROFILES = profilesJson as Record<string, Profile>;

/** Social history (Synthea's social-determinant findings): listed with the conditions; the
 * model decides when it bears on an exam. */
export const SOCIAL = new RegExp(rulesJson.social, 'i');
/** Lab display-name prefix → short name. The first matching prefix wins. */
export const SHORT_LAB = rulesJson.shortLab as [string, string][];
/** Reference range per short lab name: [low, high], either may be null. */
export const REF_RANGES = rulesJson.refRanges as unknown as Record<string, [number | null, number | null]>;
/** The demo's study date: every order is read "today", and ages and lookbacks count from it. */
export const TODAY = rulesJson.today;

export function getOrder(acc: string): Order | undefined {
	return ORDERS.find((o) => o.acc === acc);
}
