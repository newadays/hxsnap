#!/usr/bin/env node
/**
 * The HxSnap interface engine for the simulated EHR. Synthetic data only.
 *
 * It does what a hospital's interface engine would do for HxSnap, with no one clicking:
 *   1. Watches the day's imaging orders (HxSnap's worklist, read from HAPI).
 *   2. Runs HxSnap on each new order as soon as it appears, so the history is ready before a
 *      radiologist opens the study.
 *   3. Delivers each verified history (the study's current version, automatic or steered by a
 *      radiologist in HxSnap) to:
 *        - PowerScribe One: an HL7 ORM^O01 over MLLP whose OBX (CE, code H) fills the {History}
 *          merge field of the report template;
 *        - Dragon Copilot (radiologists): a partnerInitiated pre-draft with one
 *          clinical_history section, POSTed to draft-report-ai-results.
 *      It sends again when the text changes (a radiologist steered a new version), never sends a
 *      history that failed HxSnap's verification (the template then shows Reason For Study
 *      only), and reports each delivery to HxSnap, which shows it on the study.
 *   The radiologist reviews the history in their report, where they sign it.
 *
 * With SIMULATE=1 (the default) it also plays the far ends: a PowerScribe-style HL7 listener
 * (MLLP, answers ACK) and a Dragon Copilot endpoint, on localhost. HxSnap's
 * /api/interface/inbox shows what they received to the simulated dictation page.
 *
 * The message formats come from public/export.js, the same code the page uses.
 *
 * Settings (environment, or ehr/.env):
 *   HXSNAP_API        http://127.0.0.1:8787     HxSnap's API
 *   POLL_SECONDS      5
 *   PS_MLLP           127.0.0.1:2575             PowerScribe's HL7 listener (host:port)
 *   DRAGON_URL        http://127.0.0.1:8790/dragon   Dragon Copilot base URL; "off" disables
 *   DRAGON_TENANT / DRAGON_ENVIRONMENT / DRAGON_TOKEN   for a real tenant (token: Entra bearer)
 *   SIMULATE          1 | 0                      run the simulated PowerScribe and Dragon ends
 *   INTERFACE_PORT    8790                       the simulated ends' HTTP port (localhost only)
 *
 *   node ehr/interface/engine.mjs            run (systemd: hxsnap-interface)
 *   node ehr/interface/engine.mjs --once     one pass, then exit (for testing)
 *   node ehr/interface/engine.mjs --resend   send every current history again on the first pass
 *                                            (stop the service first; for refilling a simulator)
 */
import { createServer as tcpServer, connect } from 'node:net';
import { createServer as httpServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, appendFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { execFile } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const STATE_DIR = join(ROOT, 'ehr', '.cache', 'interface');

// ------------------------------------------------------------------ settings

function dotenv(file) {
	const out = {};
	if (!existsSync(file)) return out;
	for (const line of readFileSync(file, 'utf8').split('\n')) {
		const m = /^\s*([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line);
		if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
	}
	return out;
}
const fileEnv = dotenv(join(ROOT, 'ehr', '.env'));
const setting = (k, d) => process.env[k] ?? fileEnv[k] ?? d;
const CFG = {
	api: setting('HXSNAP_API', `http://127.0.0.1:${setting('HXSNAP_PORT', '8787')}`).replace(/\/$/, ''),
	poll: Number(setting('POLL_SECONDS', '5')) * 1000,
	psMllp: setting('PS_MLLP', '127.0.0.1:2575'),
	dragonUrl: setting('DRAGON_URL', `http://127.0.0.1:${setting('INTERFACE_PORT', '8790')}/dragon`).replace(/\/$/, ''),
	dragonTenant: setting('DRAGON_TENANT', 'demo-tenant'),
	dragonEnvironment: setting('DRAGON_ENVIRONMENT', 'demo-environment'),
	dragonToken: setting('DRAGON_TOKEN', ''),
	simulate: setting('SIMULATE', '1') === '1',
	fhir: `http://127.0.0.1:${setting('HAPI_PORT', '8080')}/fhir`,
	port: Number(setting('INTERFACE_PORT', '8790')),
};

// The page's message builders, loaded as the browser loads them.
vm.runInThisContext(readFileSync(join(ROOT, 'public', 'export.js'), 'utf8'), { filename: 'export.js' });
const X = globalThis.HxExport;

const log = (...a) => console.log(new Date().toISOString(), ...a);

// ------------------------------------------------------------------ MLLP (HL7 over TCP)

const VT = '\x0b', FS = '\x1c', CR = '\r';

/** Sends one HL7 message and resolves with the ACK's MSA code (AA, AE, AR). */
export function sendMllp(hostPort, message, timeoutMs = 10000) {
	const [host, port] = hostPort.split(':');
	return new Promise((resolve, reject) => {
		const sock = connect(Number(port), host);
		let buf = '';
		const timer = setTimeout(() => { sock.destroy(); reject(new Error(`no ACK from ${hostPort} in ${timeoutMs / 1000} s`)); }, timeoutMs);
		sock.on('connect', () => sock.write(VT + message + FS + CR));
		sock.on('data', (d) => {
			buf += d.toString('utf8');
			const end = buf.indexOf(FS);
			if (end < 0) return;
			clearTimeout(timer);
			sock.end();
			const ack = buf.slice(buf.indexOf(VT) + 1, end);
			const msa = ack.split(/\r|\n/).find((s) => s.startsWith('MSA|'));
			resolve({ code: msa ? msa.split('|')[1] : 'none', ack });
		});
		sock.on('error', (e) => { clearTimeout(timer); reject(e); });
	});
}

function ackFor(message, code, text = '') {
	const msh = message.split(/\r|\n/)[0].split('|');
	const now = X.ts(new Date());
	return [
		['MSH', '^~\\&', msh[4] || 'PSONE', msh[5] || '', msh[2] || '', msh[3] || '', now, '', 'ACK^O01', 'ACK' + now, 'P', '2.3'].join('|'),
		['MSA', code, msh[9] || '', text].join('|'),
	].join(CR);
}

// ------------------------------------------------------------------ the simulated far ends

const inbox = { hl7: [], dragon: [] }; // newest last, one per accession

function keepLatest(list, item, max = 300) {
	const i = list.findIndex((m) => m.acc === item.acc);
	if (i >= 0) list.splice(i, 1);
	list.push(item);
	if (list.length > max) list.shift();
}

/** What the simulated ends received before this start, from their logs: a restart keeps them. */
function reloadInbox() {
	const read = (file, take) => {
		if (!existsSync(join(STATE_DIR, file))) return;
		for (const line of readFileSync(join(STATE_DIR, file), 'utf8').split('\n')) {
			if (!line.trim()) continue;
			try { take(JSON.parse(line)); } catch { /* skip a damaged line */ }
		}
	};
	read('powerscribe-inbox.log', (e) => {
		const parsed = X.parseOrm(e.msg);
		keepLatest(inbox.hl7, { acc: parsed.acc, at: Date.parse(e.at), msg: e.msg, history: parsed.history });
	});
	read('dragon-inbox.log', (e) => keepLatest(inbox.dragon, { acc: e.acc, at: Date.parse(e.at), identifier: e.body.draftReport.identifier, body: e.body }));
	log(`simulated ends: ${inbox.hl7.length} HL7 orders and ${inbox.dragon.length} Dragon Copilot drafts from earlier runs`);
}

function startSimulators() {
	mkdirSync(STATE_DIR, { recursive: true });
	reloadInbox();
	const [host, port] = CFG.psMllp.split(':');
	// PowerScribe's HL7 listener ("Bridge"): reads the ORM, stores it, answers ACK.
	tcpServer((sock) => {
		let buf = '';
		sock.on('data', (d) => {
			buf += d.toString('utf8');
			let end;
			while ((end = buf.indexOf(FS)) >= 0) {
				const msg = buf.slice(buf.indexOf(VT) + 1, end);
				buf = buf.slice(end + 2);
				try {
					const parsed = X.parseOrm(msg);
					keepLatest(inbox.hl7, { acc: parsed.acc, at: Date.now(), msg, history: parsed.history });
					appendFileSync(join(STATE_DIR, 'powerscribe-inbox.log'), JSON.stringify({ at: new Date().toISOString(), msg }) + '\n');
					sock.write(VT + ackFor(msg, 'AA') + FS + CR);
				} catch (e) {
					sock.write(VT + ackFor(msg, 'AE', X.escapeHl7(e.message)) + FS + CR);
				}
			}
		});
		sock.on('error', () => {});
	}).listen(Number(port), host, () => log(`simulated PowerScribe HL7 listener on ${CFG.psMllp}`));

	// Dragon Copilot's draft-report-ai-results, and what both ends received, over HTTP.
	httpServer(async (req, res) => {
		const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
		const url = new URL(req.url, 'http://x');
		if (req.method === 'GET' && url.pathname === '/inbox') return send(200, { hl7: inbox.hl7, dragon: inbox.dragon });
		// Demo orders: the test patients of ehr/scenarios.py, ordered from the page (via HxSnap's API).
		if (req.method === 'GET' && url.pathname === '/scenarios') {
			try { return send(200, { scenarios: await scenarioList() }); } catch (err) { return send(500, { error: 'ScenariosFailed', message: String(err.message || err) }); }
		}
		if (req.method === 'POST' && url.pathname === '/demo-order') {
			let raw = '';
			for await (const c of req) raw += c;
			let key;
			try { key = JSON.parse(raw).key; } catch { return send(400, { error: 'InvalidJson' }); }
			try {
				const known = await scenarioList();
				const s = known.find((x) => x.key === key);
				if (!s) return send(400, { error: 'UnknownScenario', message: `No test patient ${String(key).slice(0, 60)}` });
				const acc = await placeDemoOrder(s.key);
				log(`demo order ${acc} placed from the page: ${s.key}`);
				return send(201, { acc, key: s.key, about: s.about });
			} catch (err) {
				return send(500, { error: 'OrderFailed', message: String(err.message || err).slice(0, 300) });
			}
		}
		if (req.method === 'POST' && /^\/dragon\/api\/v1\/tenants\/[^/]+\/environments\/[^/]+\/draft-report-ai-results$/.test(url.pathname)) {
			let raw = '';
			for await (const c of req) raw += c;
			let body;
			try { body = JSON.parse(raw); } catch { return send(400, { error: 'InvalidJson' }); }
			const d = body?.draftReport, acc = d?.imagingStudy?.accessionNumber;
			const problems = draftProblems(body);
			if (problems.length) return send(400, { error: 'InvalidDraftReport', details: problems });
			if (inbox.dragon.some((m) => m.identifier === d.identifier)) return send(409, { error: 'ResultAlreadyStored' });
			keepLatest(inbox.dragon, { acc, at: Date.now(), identifier: d.identifier, body });
			appendFileSync(join(STATE_DIR, 'dragon-inbox.log'), JSON.stringify({ at: new Date().toISOString(), acc, body }) + '\n');
			return send(201, { status: 'Stored', identifier: d.identifier });
		}
		send(404, { error: 'NotFound' });
	}).listen(CFG.port, '127.0.0.1', () => log(`simulated Dragon Copilot endpoint and inbox on http://127.0.0.1:${CFG.port}`));
}

const SCENARIOS_PY = join(ROOT, 'ehr', 'scenarios.py');
const py = (args) => new Promise((resolve, reject) =>
	execFile('python3', [SCENARIOS_PY, ...args], { timeout: 30_000 }, (err, out, errOut) => (err ? reject(new Error((errOut || err.message).trim())) : resolve(out))));

/** The test patients: [{acc, key, about}] from `scenarios.py list`. */
let scenarioCache = null;
async function scenarioList() {
	if (!scenarioCache) {
		scenarioCache = (await py(['list'])).split('\n').map((l) => /^(ACC-\d+)\s+(\S+)\s+(.+)$/.exec(l.trim())).filter(Boolean)
			.map(([, acc, key, about]) => ({ acc, key, about }));
	}
	return scenarioCache;
}

/** Orders one test patient's exam now (`scenarios.py demo-order`), one at a time so two clicks
 * never take the same accession number. Returns the new accession, e.g. ACC-833203. */
let orderQueue = Promise.resolve();
function placeDemoOrder(key) {
	const next = orderQueue.then(async () => {
		const out = await py(['demo-order', key, '--base', CFG.fhir]);
		const m = /ordered (ACC-\d+)/.exec(out);
		if (!m) throw new Error(out.trim().slice(0, 200) || 'no accession in the output');
		return m[1];
	});
	orderQueue = next.catch(() => {});
	return next;
}

/** The required fields and patterns of Microsoft's draft-report-ingest-request-schema.json
 * (dragon-copilot-extension-samples, radiologists/partner-initiated), without a JSON Schema
 * library. A sketch of the real endpoint's checks, not a copy of them. */
function draftProblems(b) {
	const out = [], name = /^[a-z][a-zA-Z0-9]*$/, text = (v) => typeof v === 'string' && /\S/.test(v);
	if (!name.test(b?.manifestName ?? '')) out.push('manifestName must be camelCase');
	if (!name.test(b?.toolName ?? '')) out.push('toolName must be camelCase');
	if (b?.version !== undefined && !/^\d+\.\d+\.\d+$/.test(b.version)) out.push('version must be major.minor.patch');
	const d = b?.draftReport;
	if (!text(d?.identifier)) out.push('draftReport.identifier is required');
	if (!text(d?.aiSystemInfo?.version)) out.push('aiSystemInfo.version is required');
	if (!text(d?.imagingStudy?.studyUid) || !text(d?.imagingStudy?.accessionNumber)) out.push('imagingStudy needs studyUid and accessionNumber');
	const rc = d?.reportContent, sr = rc?.structuredReport;
	if (rc?.format !== 'structured_report') out.push('reportContent.format must be structured_report');
	if (!['plain_text', 'markdown'].includes(sr?.format)) out.push('structuredReport.format must be plain_text or markdown');
	if (!Array.isArray(sr?.sections) || !sr.sections.length) out.push('structuredReport.sections is required');
	for (const [i, s] of (sr?.sections ?? []).entries()) {
		if (!/^[a-z][a-z_]*$/.test(s?.name ?? '')) out.push(`sections[${i}].name must be lower snake_case`);
		if (!text(s?.content)) out.push(`sections[${i}].content is required`);
		if (typeof s?.aiGenerated !== 'boolean') out.push(`sections[${i}].aiGenerated is required`);
		if (typeof s?.aiConfidence !== 'number' || s.aiConfidence < 0 || s.aiConfidence > 1) out.push(`sections[${i}].aiConfidence must be 0 to 1`);
		if (!Number.isInteger(s?.sectionOrder) || s.sectionOrder < 1) out.push(`sections[${i}].sectionOrder must be 1 or more`);
	}
	return out;
}

// ------------------------------------------------------------------ the engine

const STATE_FILE = join(STATE_DIR, 'sent.json');
let sent = {};
try { sent = JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { /* first run */ }
const save = () => { mkdirSync(STATE_DIR, { recursive: true }); writeFileSync(STATE_FILE, JSON.stringify(sent, null, 1)); };

async function getJson(path) {
	const r = await fetch(CFG.api + path);
	if (!r.ok) throw new Error(`GET ${path}: HTTP ${r.status}`);
	return r.json();
}

/** Runs HxSnap on an order and waits for the run to finish (the stream to end). */
async function runHxSnap(acc) {
	const r = await fetch(`${CFG.api}/api/studies/${acc}/run`, { method: 'POST' });
	await r.text();
}

/** Tells HxSnap what was sent, so the study shows it (and its activity log records it). */
async function report(acc, body) {
	try {
		const r = await fetch(`${CFG.api}/api/studies/${acc}/delivery`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
		if (!r.ok) log(`${acc} delivery not recorded in HxSnap: HTTP ${r.status}`);
	} catch (e) { log(`${acc} delivery not recorded in HxSnap: ${e.message}`); }
}

function exportInput(study, patientRes, text) {
	const [given, ...rest] = String(study.patient.name || '').split(' ');
	const p = patientRes ?? {};
	return {
		order: { acc: study.acc, exam: study.order.exam, indication: study.order.indication },
		patient: { mrn: study.patient.mrn, given: p.given ?? given, family: p.family ?? rest.join(' '), birthDate: p.birthDate ?? '', sex: study.patient.sex },
		history: text,
	};
}

async function deliver(acc, study, text, why) {
	const input = exportInput(study, study.patientResource, text);
	const result = { text, at: new Date().toISOString(), why };
	try {
		// MSH-10 must be unique per message (at most 20 characters in HL7 2.3).
		const controlId = `HX${Date.now()}${String(++sequence % 100).padStart(2, '0')}`;
		const { code } = await sendMllp(CFG.psMllp, X.toOrm({ ...input, controlId }));
		result.powerscribe = code;
	} catch (e) { result.powerscribe = `error: ${e.message}`; }
	if (CFG.dragonUrl !== 'off') {
		try {
			const body = X.toDragonDraft({ ...input, identifier: `${acc}-${Date.now()}` });
			const url = `${CFG.dragonUrl}/api/v1/tenants/${CFG.dragonTenant}/environments/${CFG.dragonEnvironment}/draft-report-ai-results`;
			const headers = { 'Content-Type': 'application/json', ...(CFG.dragonToken ? { Authorization: `Bearer ${CFG.dragonToken}` } : {}) };
			const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
			result.dragon = r.status;
		} catch (e) { result.dragon = `error: ${e.message}`; }
	}
	const ok = result.powerscribe === 'AA';
	if (ok) sent[acc] = result;
	save();
	log(`${acc} ${why}: PowerScribe ${result.powerscribe}, Dragon Copilot ${result.dragon ?? 'off'}`);
	await report(acc, { text, powerscribe: String(result.powerscribe), ...(result.dragon !== undefined ? { dragon: String(result.dragon) } : {}) });
	return ok;
}

let busy = false;
let sequence = 0;
let resendAll = process.argv.includes('--resend');
async function pass() {
	if (busy) return;
	busy = true;
	try {
		const { orders } = await getJson('/api/worklist');
		for (const o of orders) {
			// Sent: nothing to do. Running: wait. Not opened: run it, unless a run already
			// failed (verification stopped it; nothing is sent and it is not retried).
			if ((o.status === 'Sent' && !resendAll) || o.status === 'Agent running') continue;
			let study = await getJson(`/api/studies/${o.acc}`);
			if (!study.run && !study.history && !study.error) {
				log(`${o.acc} new order: running HxSnap`);
				await runHxSnap(o.acc);
				study = await getJson(`/api/studies/${o.acc}`);
			}
			// The current version exists only when a history passed verification.
			const text = study.draft?.text;
			if (!text || !text.trim()) continue;
			if (sent[o.acc]?.text === text && !resendAll) {
				// Sent before HxSnap kept delivery records: record it without sending again.
				if (study.delivery?.text !== text) await report(o.acc, { text, powerscribe: String(sent[o.acc].powerscribe), ...(sent[o.acc].dragon !== undefined ? { dragon: String(sent[o.acc].dragon) } : {}) });
				continue;
			}
			study.patientResource = await fetch(`${CFG.api}/api/patients/${study.patient.id}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
			const version = (study.versions ?? []).find((v) => v.text === text);
			await deliver(o.acc, study, text, version ? `version ${version.n}${version.origin === 'steered' ? ' (steered)' : ''}` : 'history');
		}
	} catch (e) {
		log(`pass failed: ${e.message}`);
	} finally {
		busy = false;
		resendAll = false;
	}
}

if (CFG.simulate) startSimulators();
log(`interface engine: ${CFG.api}, PowerScribe ${CFG.psMllp}, Dragon Copilot ${CFG.dragonUrl}`);
await new Promise((r) => setTimeout(r, 500));
await pass();
if (process.argv.includes('--once')) process.exit(0);
setInterval(pass, CFG.poll);
