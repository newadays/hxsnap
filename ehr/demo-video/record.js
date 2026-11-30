// Records the HxSnap demo: drives the live apps inside stage.html, captures 1920x1080 frames with
// the CDP screencast, and writes frames/ + timeline.json for build.js. Waits are recorded in real
// time and marked with a speed, so build.js can fast-forward them (the badge shows it on screen).
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', '.cache', 'demo-video', 'frames');
const APP = 'http://localhost:8787';
const STAGE = 'http://127.0.0.1:8791/stage.html';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
	fs.mkdirSync(path.dirname(OUT), { recursive: true });
	fs.rmSync(OUT, { recursive: true, force: true });
	fs.mkdirSync(OUT);
	const browser = await chromium.launch();
	const ctx = await browser.newContext({ viewport: { width: 1440, height: 810 }, deviceScaleFactor: 4 / 3 });
	const page = await ctx.newPage();
	page.on('pageerror', (e) => console.log('page error:', e.message));
	await page.goto(STAGE);
	await page.evaluate(([a, b]) => stage.load(a, b), [APP + '/#reading', APP + '/powerscribe.html']);
	const hxF = page.frameLocator('#hx'), psF = page.frameLocator('#ps');
	await hxF.locator('.acc').first().waitFor({ timeout: 30000 });
	await psF.locator('#list button').first().waitFor({ timeout: 60000 });
	await page.evaluate(() => document.fonts.ready);

	// ---- capture
	const frames = [], marks = [];
	const cdp = await ctx.newCDPSession(page);
	let n = 0;
	cdp.on('Page.screencastFrame', async (f) => {
		const t = Date.now() / 1000, file = `f${String(n++).padStart(5, '0')}.jpg`;
		fs.writeFileSync(path.join(OUT, file), Buffer.from(f.data, 'base64'));
		frames.push({ file, t });
		try { await cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }); } catch {}
	});
	const S = (fn, ...a) => page.evaluate(([fn, a]) => stage[fn](...a), [fn, a]);
	const speed = async (x) => { marks.push({ t: Date.now() / 1000, speed: x }); await S('ff', x > 1 ? `▶▶ ×${x}` : ''); };
	const center = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
	const point = async (loc, opts = {}) => {
		await loc.scrollIntoViewIfNeeded();
		const c = center(await loc.boundingBox());
		await S('cursor', c.x + (opts.dx || 0), c.y + (opts.dy || 0), true);
		await sleep(850);
		return c;
	};
	const click = async (loc) => { const c = await point(loc); await S('ripple', c.x, c.y); await loc.click(); await sleep(250); };
	const spot = async (loc) => { await loc.scrollIntoViewIfNeeded(); await S('spot', await loc.boundingBox()); };
	const waitFor = async (cond, ms) => { const t0 = Date.now(); while (!(await cond())) { if (Date.now() - t0 > ms) throw new Error('timed out'); await sleep(400); } };

	await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
	marks.push({ t: Date.now() / 1000, speed: 1 });

	// ---- 1. title
	await S('card', `<div class="logo"><i>H</i>HxSnap</div>
		<div class="h1" style="margin-top:34px">The clinical history is in the report<br><span>before the radiologist opens it.</span></div>
		<div class="sub">HxSnap reads the chart when the scan is ordered, checks every fact against its source, and sends a 1–3 sentence history to the dictation system.</div>`);
	await sleep(5200);
	await S('card', `<div class="eyebrow">Today</div>
		<div class="h1">The order says <span>“eval for recurrence.”</span><br>The radiologist hunts through the chart for the rest.</div>
		<div class="sub">Which cancer? Which operation, and when? Was there a PSA since, and does it still mean anything?</div>`);
	await sleep(5000);

	// ---- 2. a new order arrives; HxSnap reads the chart
	await S('show', 'hx', 'HxSnap · <b>worklist</b>');
	await S('card', '');
	await sleep(700);
	await S('caption', 'An MRI of the prostate is ordered for a 70-year-old man: <em>“eval for recurrence.”</em>', 'A new order');
	const ordered = execFileSync('python3', ['/root/hxsnap/ehr/scenarios.py', 'demo-order', 'prostate-preop-psa']).toString();
	const acc = /ordered (ACC-\d{6})/.exec(ordered)[1];
	const t0 = Date.now();
	console.log('demo order', acc);
	const row = hxF.locator(`.acc[data-acc="${acc}"]`);
	await sleep(1800);
	await speed(4);
	await waitFor(async () => (await row.count()) > 0, 60000);
	await speed(1);
	await spot(row);
	await S('caption', 'HxSnap picks it up from the EHR and reads the chart: records over FHIR, what matters for <em>this</em> exam, and a check of every date and number against the record it came from.', 'Seconds after the order');
	await sleep(2500);
	await speed(6);
	await waitFor(async () => /Sent/.test(await row.locator('.ast').textContent()), 120000);
	const orderToReport = Math.round((Date.now() - t0) / 1000);
	await speed(1);
	await S('caption', `History written, verified and sent to the dictation system: <em>${orderToReport} seconds</em> after the order.`, 'Done before anyone opens it');
	await sleep(3600);
	await S('spot', null);

	// ---- 3. the radiologist opens the report
	await S('caption', '');
	await S('show', 'ps', 'Dictation system · <b>simulated PowerScribe One</b>');
	const psRow = psF.locator(`#list [data-acc="${acc}"]`);
	await speed(4);
	await waitFor(async () => (await psRow.count()) > 0, 30000);
	await speed(1);
	await sleep(600);
	await S('caption', 'The radiologist opens the study.', 'In the dictation system');
	await click(psRow);
	await sleep(600);
	const merged = psF.locator('.doc[aria-label="Report"] .mf[title="Merge field {History}"]');
	await spot(merged);
	await S('caption', 'CLINICAL HISTORY is already filled in, by the template’s <em>{History}</em> merge field from an HL7 order message. Nobody pasted anything.', 'Already in the report');
	await sleep(6000);
	await spot(psF.locator('[aria-label="Dragon Copilot pre-draft"]'));
	await S('caption', 'The same history arrives as a <em>Dragon Copilot</em> pre-draft, matched to the order by accession number.', 'And in Dragon Copilot');
	await sleep(5200);
	await S('spot', null);

	// ---- 4. sources
	await S('caption', '');
	await S('show', 'hx', 'HxSnap · <b>clinical context</b>');
	await sleep(500);
	await click(row);
	await hxF.locator('#hxText').waitFor();
	await sleep(900);
	await spot(hxF.locator('#hxBody'));
	await S('caption', 'In HxSnap the radiologist sees the history that was sent, and where every part of it came from.', 'In HxSnap');
	await sleep(4200);
	const lab = hxF.locator('button.src', { hasText: 'Lab' }).first();
	await spot(lab.locator('xpath=ancestor::*[contains(@class,"it") or contains(@class,"fact") or contains(@class,"row")][1]'));
	await S('caption', 'The PSA is flagged as <em>outdated</em>: every result is from before the prostatectomy. Code checks the timing, not the model.', 'Checked by code');
	await sleep(4200);
	await S('spot', null);
	await click(lab);
	await sleep(4200);
	await S('caption', 'One click opens the source record from the EHR.', 'Cited');
	await sleep(2600);
	await click(hxF.locator('.drawer-bg'));
	await sleep(500);

	// ---- 5. steer
	await S('caption', 'Want a different emphasis? Steer it with a chip, a typed focus, or by voice.', 'Steer');
	await sleep(1800);
	const before = await hxF.locator('#hxText').textContent();
	const steerBox = hxF.locator('#steerField');
	await click(steerBox);
	await steerBox.pressSequentially('One sentence: just what I need to read this MRI.', { delay: 40 });
	await sleep(500);
	await click(hxF.locator('#steerForm button[type="submit"]'));
	await speed(6);
	await waitFor(async () => { try { return (await hxF.locator('#hxText').textContent()) !== before; } catch { return false; } }, 120000);
	await waitFor(async () => { const st = await (await fetch(`${APP}/api/studies/${acc}`)).json(); return st.versions.length >= 2 && st.delivery && st.delivery.current; }, 90000);
	await waitFor(async () => { try { return /^Sent/.test(await hxF.locator('#hxDeliv').textContent()); } catch { return false; } }, 30000);
	await speed(1);
	await spot(hxF.locator('#hxBody'));
	await S('caption', 'The rewrite passes the same checks, becomes version 2, and is sent to the report again, automatically.', 'Rewritten and resent');
	await sleep(5200);
	await S('spot', null);

	// ---- 6. the open report is not changed
	await S('caption', '');
	await S('show', 'ps', 'Dictation system · <b>simulated PowerScribe One</b>');
	await speed(4);
	await waitFor(async () => /newer Clinical History arrived/.test(await psF.locator('#main').textContent()), 30000);
	await speed(1);
	const notice = psF.locator('#main .doc[role="status"]');
	await spot(notice);
	await S('caption', 'The open report is never changed under the radiologist. The new version waits as a notice.', 'Their text stays theirs');
	await sleep(5000);
	await S('spot', null);
	await click(psF.locator('[data-ps="reload"]'));
	await sleep(600);
	await spot(merged);
	await S('caption', 'They choose to reload the template, and the steered history is in.', '');
	await sleep(3800);
	await S('spot', null);

	// ---- 7. ask the chart
	await S('caption', '');
	await S('show', 'hx', 'HxSnap · <b>ask the chart</b>');
	await sleep(500);
	const field = hxF.locator('#steerField');
	await click(field);
	await field.pressSequentially('When was the last PSA, and has there been imaging since surgery?', { delay: 38 });
	await sleep(400);
	await click(hxF.locator('[data-act="ask"]'));
	await S('caption', 'Questions are answered from the same verified facts.', 'Ask the chart');
	await speed(4);
	await hxF.locator('#askOut .answer').waitFor({ timeout: 60000 });
	await speed(1);
	const ans = hxF.locator('#askOut .answer');
	await ans.evaluate((el) => el.scrollIntoView({ block: 'center' }));
	await sleep(700);
	await S('spot', await ans.boundingBox());
	await S('caption', 'Each answer shows its sources, or says plainly what the chart doesn’t contain. One click adds it to the history.', 'Ask the chart');
	await sleep(6500);
	await S('spot', null);

	// ---- 8. what went out
	await click(hxF.locator('[data-act="export"]'));
	await S('show', 'hx', '');
	await S('caption', 'What actually went out: an HL7 ORM^O01 message for PowerScribe and a Dragon Copilot pre-draft.', 'Under the hood');
	await sleep(5200);

	// ---- 9. numbers and close
	await S('caption', '');
	await S('card', `<div class="eyebrow">Under the hood</div>
		<div class="h1">The model picks what matters.<br><span>Code checks every fact before it leaves.</span></div>
		<div class="stats">
		<div class="stat"><b>16 / 16</b><span>hard clinical scenarios pass: outdated labs, two primaries, resolved DVT, transplant…</span></div>
		<div class="stat"><b>77 / 77</b><span>Dragon Copilot pre-drafts valid against Microsoft’s published schema</span></div>
		<div class="stat"><b>${orderToReport} s</b><span>from the order to the history in the report, in this recording</span></div>
		<div class="stat"><b>0</b><span>clicks to put the history in the report</span></div></div>`);
	await sleep(8000);
	await S('show', null, '');
	await S('card', `<div class="logo"><i>H</i>HxSnap</div>
		<div class="sub" style="margin-top:22px;font-size:27px;color:#ECEDEE">Less clicking. Less chart hunting.</div>
		<div class="flow"><div>Imaging order</div><s>→</s><div>HxSnap reads the chart<br>and verifies every fact</div><s>→</s><div>PowerScribe <b>{History}</b><br>Dragon Copilot pre-draft</div></div>
		<div class="fine">Research prototype. Synthetic patients (Synthea); no real patient data.<br>PowerScribe One and Dragon Copilot are simulated here; not affiliated with or endorsed by Microsoft or Nuance.</div>`);
	await sleep(6500);
	marks.push({ t: Date.now() / 1000, speed: 1, end: true });
	await cdp.send('Page.stopScreencast');
	await sleep(300);
	fs.writeFileSync(path.join(OUT, '..', 'timeline.json'), JSON.stringify({ frames, marks, acc, orderToReport }, null, 0));
	console.log(`frames: ${frames.length}, recorded ${(marks[marks.length - 1].t - marks[0].t).toFixed(1)} s, order to report ${orderToReport} s`);
	await browser.close();
})().catch((e) => { console.error('RECORD FAILED:', e); process.exit(1); });
