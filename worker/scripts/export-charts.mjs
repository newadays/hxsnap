#!/usr/bin/env node
/**
 * Export the chart the clinical rules read (agent.ts loadChart) for each of the seven orders,
 * as test fixtures: test/fixtures/charts/<acc>.json. They let the rule tests run on the real
 * cohort cases without the FHIR bundles, which stay out of git.
 *
 *   python3 data-pipeline/split_bundles.py cohort fhir   # once, from the repository root
 *   node scripts/export-charts.mjs                       # from worker/
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, fsBucket, loadWorkerModules } from './node-worker.mjs';

const { loadChart, ORDERS, PROFILES } = await loadWorkerModules();
const bucket = fsBucket(join(REPO, 'fhir'));
const out = join(REPO, 'worker', 'test', 'fixtures', 'charts');
mkdirSync(out, { recursive: true });
for (const order of ORDERS) {
	const chart = await loadChart(bucket, order.patientId, PROFILES[order.profile]);
	const body = JSON.stringify(chart, null, 1) + '\n';
	writeFileSync(join(out, `${order.acc}.json`), body);
	console.log(`${order.acc}  ${(body.length / 1024).toFixed(0)} KB`);
}
