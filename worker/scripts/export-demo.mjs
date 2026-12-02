#!/usr/bin/env node
/**
 * Export the simulated EHR's day of orders for the public demo: the orders, every patient's
 * records and their scanned documents, laid out as the R2 keys the deployed API reads
 * (src/demo.ts). Synthetic data only: Synthea patients and the hand-built test patients.
 *
 *   node scripts/export-demo.mjs [--fhir http://127.0.0.1:8080/fhir] [--scans http://127.0.0.1:8793]
 *                                [--out ../.cache/demo-export] [--tar ../.cache/demo-cohort.tar.gz]
 *
 * It reads the FHIR server through the API's own adapter (src/fhirserver.ts), so each file is
 * exactly what the API reads on the simulated EHR. The archive goes to a GitHub release, and the
 * Load demo data workflow (.github/workflows/load-demo-data.yml) copies it into R2.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { REPO, loadWorkerModules } from './node-worker.mjs';

const arg = (name, fallback) => {
	const i = process.argv.indexOf(`--${name}`);
	return i > 0 ? process.argv[i + 1] : fallback;
};
const FHIR = arg('fhir', 'http://127.0.0.1:8080/fhir');
const SCANS = arg('scans', 'http://127.0.0.1:8793').replace(/\/$/, '');
const OUT = arg('out', join(REPO, '.cache', 'demo-export'));
const TAR = arg('tar', join(REPO, '.cache', 'demo-cohort.tar.gz'));

// Workers' crypto.subtle has MD5 (the MRN, src/fhirserver.ts mrnFor); Node's does not.
const subtleDigest = crypto.subtle.digest.bind(crypto.subtle);
crypto.subtle.digest = async (algorithm, data) =>
	algorithm === 'MD5' ? new Uint8Array(createHash('md5').update(new Uint8Array(data)).digest()).buffer : subtleDigest(algorithm, data);

const { CLINICAL_TYPES, ORDERS, fhirServer, syncOrders } = await loadWorkerModules();
const server = fhirServer(FHIR);
await syncOrders(server);
if (!ORDERS.length) throw new Error(`No imaging orders for the demo day on ${FHIR}`);

rmSync(OUT, { recursive: true, force: true });
const put = (key, data) => {
	const path = join(OUT, key);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, data);
	bytes += typeof data === 'string' ? Buffer.byteLength(data) : data.length;
	files++;
};
let bytes = 0;
let files = 0;

put('demo/orders.json', JSON.stringify(ORDERS, null, 1) + '\n');
const ids = [...new Set(ORDERS.map((o) => o.patientId))];
let scans = 0;
let pages = 0;
for (const [i, pid] of ids.entries()) {
	const manifest = await server.get(`fhir/${pid}/manifest.json`);
	if (!manifest) throw new Error(`Patient/${pid} is not on ${FHIR}`);
	put(`fhir/${pid}/manifest.json`, await manifest.text());
	for (const type of CLINICAL_TYPES) {
		const obj = await server.get(`fhir/${pid}/${type}.ndjson`);
		if (obj) put(`fhir/${pid}/${type}.ndjson`, await obj.text());
	}
	// Scanned documents: the index's OCR text, and each page's image.
	const r = await fetch(`${SCANS}/patients/${pid}/docs`).catch(() => null);
	const docs = r?.ok ? (await r.json()).docs ?? [] : [];
	if (docs.length) {
		put(`fhir/${pid}/scans.json`, JSON.stringify({ docs }));
		for (const d of docs) {
			const id = d.ref.replace(/^DocumentReference\//, '');
			for (const p of d.pages) {
				const img = await fetch(`${SCANS}/pages/${id}/${p.n}.png`);
				if (!img.ok) throw new Error(`No image for page ${p.n} of ${d.ref}`);
				put(`scans/${id}/${p.n}.png`, Buffer.from(await img.arrayBuffer()));
				pages++;
			}
			scans++;
		}
	}
	process.stdout.write(`\r${i + 1}/${ids.length} patients`);
}
process.stdout.write('\n');
mkdirSync(dirname(TAR), { recursive: true });
execFileSync('tar', ['-czf', TAR, '-C', OUT, '.']);
console.log(`${ORDERS.length} orders, ${ids.length} patients, ${scans} scanned documents (${pages} pages): ${files} files, ${(bytes / 1e6).toFixed(1)} MB`);
console.log(`archive: ${TAR}`);
