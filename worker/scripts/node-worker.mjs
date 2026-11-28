/**
 * Run the Worker's own TypeScript in Node, for scripts: bundle an entry with esbuild and import
 * it, and read the split FHIR records from disk through an object that answers like the R2
 * binding (only the calls ehr.ts makes).
 */
import { build } from 'esbuild';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The Worker modules scripts use (scripts/node-entry.ts), bundled for Node. */
export async function loadWorkerModules() {
	const out = join(mkdtempSync(join(tmpdir(), 'hxsnap-')), 'worker.mjs');
	await build({ entryPoints: [join(HERE, 'node-entry.ts')], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'error' });
	return import(pathToFileURL(out).href);
}

/** An R2-like bucket over the output of data-pipeline/split_bundles.py (keys fhir/<pid>/<file>). */
export function fsBucket(root) {
	return {
		async get(key) {
			const path = join(root, key.replace(/^fhir\//, ''));
			if (!existsSync(path)) return null;
			const text = readFileSync(path, 'utf8');
			return { body: true, etag: String(text.length), text: async () => text };
		},
	};
}

export const REPO = join(HERE, '..', '..');
