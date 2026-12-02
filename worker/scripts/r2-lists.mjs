#!/usr/bin/env node
/**
 * Key/file lists for `wrangler r2 bulk put`, one per content type, from an unpacked demo export
 * (scripts/export-demo.mjs). demo/orders.json gets a list of its own, to upload last: the API
 * switches to the new orders only once every record they need is in place.
 *
 *   node scripts/r2-lists.mjs <export dir> <out dir>    # writes r2-png.json, r2-json.json, r2-ndjson.json, r2-orders.json
 */
import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const [dir, out] = process.argv.slice(2).map((p) => resolve(p));
if (!dir || !out) throw new Error('usage: node scripts/r2-lists.mjs <export dir> <out dir>');
const lists = { png: [], json: [], ndjson: [], orders: [] };
const walk = (d) => {
	for (const f of readdirSync(d)) {
		const path = join(d, f);
		if (statSync(path).isDirectory()) walk(path);
		else {
			const key = relative(dir, path).split('\\').join('/');
			if (!/^(fhir\/[0-9a-f-]{36}\/[A-Za-z]+\.(ndjson|json)|scans\/[0-9a-f-]{36}\/\d+\.png|demo\/orders\.json)$/.test(key)) throw new Error(`Unexpected file in the export: ${key}`);
			const kind = key === 'demo/orders.json' ? 'orders' : key.split('.').pop();
			lists[kind].push({ key, file: path });
		}
	}
};
walk(dir);
if (lists.orders.length !== 1) throw new Error('The export has no demo/orders.json');
for (const [kind, list] of Object.entries(lists)) writeFileSync(join(out, `r2-${kind}.json`), JSON.stringify(list));
console.log(Object.entries(lists).map(([k, v]) => `${v.length} ${k}`).join(', '));
