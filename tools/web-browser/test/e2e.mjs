// End-to-end test: drives mcp.mjs over stdio like the master does, checks every result is short, then opens the
// canvas app (server.mjs) in a second headless Chromium and screenshots the live view; then two sessions acting in
// parallel, a download (a local server sending Content-Disposition: attachment) and closing a session.
// It runs its own Chromium on a fresh state dir (<out>/state), so the live browser is never touched
// (E2E_REAL_STATE=1 to run against the tool's real state instead).
// Usage: node test/e2e.mjs [out-dir]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SDK = process.env.UPA_NODE_MODULES || '/opt/upa/node_modules';
const { Client } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
const { StdioClientTransport } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/stdio.js`);
const { chromium } = await import(`${SDK}/playwright-core/index.mjs`);
const out = process.argv[2] || '/tmp/web-browser-e2e';
fs.mkdirSync(out, { recursive: true });
const env = { ...process.env, UPA_API: '', UPA_TOKEN: '' };
if (!process.env.E2E_REAL_STATE) {
  fs.rmSync(path.join(out, 'state'), { recursive: true, force: true });
  fs.rmSync(path.join(out, 'downloads'), { recursive: true, force: true });
  Object.assign(env, { WEB_BROWSER_STATE: path.join(out, 'state'), DOWNLOAD_DIR: path.join(out, 'downloads') });
  Object.assign(process.env, { WEB_BROWSER_STATE: env.WEB_BROWSER_STATE, DOWNLOAD_DIR: env.DOWNLOAD_DIR });
}
const B = await import('../lib/browser.mjs');
const { DOWNLOAD_DIR } = await import('../lib/downloads.mjs');
console.log(`state: ${B.STATE}\ndownloads: ${DOWNLOAD_DIR}`);

// A small local site: a page with a link to a file served as an attachment.
const REPORT = 'id,name\n1,alpha\n2,beta\n';
const site = http.createServer((q, r) => {
  if (q.url.startsWith('/report')) {
    r.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="Quarterly report.csv"' });
    return r.end(REPORT);
  }
  r.writeHead(200, { 'content-type': 'text/html' });
  r.end('<!doctype html><title>Local test site</title><h1>Local test site</h1><p><a href="/report.csv">Download the report</a></p><p>Some text to read.</p>');
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${site.address().port}/`;

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); if (!ok) failed++; };
const client = new Client({ name: 'e2e', version: '1' });
await client.connect(new StdioClientTransport({ command: 'node', args: [path.join(DIR, 'mcp.mjs')], env, stderr: 'inherit' }));
const tools = (await client.listTools()).tools.map((t) => t.name);
console.log('tools:', tools.join(', '));

async function call(name, args = {}, max = 600) {
  const t0 = Date.now();
  const r = await client.callTool({ name, arguments: args });
  const s = r.content.map((c) => c.text ?? `[${c.type}]`).join('\n');
  console.log(`\n> ${name} ${JSON.stringify(args)}  (${Date.now() - t0} ms, ${s.length} chars${r.isError ? ', ERROR' : ''})\n${s}`);
  check(s.length <= max && r.content.every((c) => c.type === 'text'), `${name}: text only, ${s.length} <= ${max} chars`);
  return { s, err: !!r.isError };
}

// Start the canvas backend now, so the stream records the run.
const PORT = 8300 + Math.floor(Math.random() * 400);
const srv = spawn('node', [path.join(DIR, 'server.mjs')], { env: { ...env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => srv.stdout.once('data', r));

let r = await call('browser_open', { url: 'https://example.com' });
check(/example\.com/.test(r.s) && /Example Domain/.test(r.s), 'open example.com');
r = await call('browser_find', { description: 'the More information link' });
check(/on screen/.test(r.s), 'find: More information link on screen');
r = await call('browser_act', { instruction: 'click the More information link' });
check(!r.err && /clicked/.test(r.s) && /iana\.org/.test(r.s), 'act: click navigates to iana.org');
r = await call('browser_read', {}, 1500 + 400);
check(/iana/i.test(r.s) && r.s.length > 100, 'read: page text');
r = await call('browser_screenshot');
check(/\.png$/.test(r.s.trim()) && fs.existsSync(r.s.trim()) && fs.statSync(r.s.trim()).size > 5000, 'screenshot: a PNG file path');
const shot = r.s.trim();
r = await call('browser_back');
check(/example\.com/.test(r.s), 'back to example.com');

// Search on DuckDuckGo (with the DOM fallback when LocateAnything is unreachable).
await call('browser_open', { url: 'https://duckduckgo.com' });
r = await call('browser_act', { instruction: "type 'dgx spark' into the search box and press Enter" });
check(!r.err && /typed "dgx spark"/.test(r.s) && /pressed Enter/.test(r.s) && /q=dgx(\+|%20)spark/.test(r.s), 'act: search on duckduckgo');
r = await call('browser_read', { max_chars: 600 }, 1000);
check(/dgx/i.test(r.s), 'read: results mention DGX');
r = await call('browser_act', { instruction: 'scroll down' });
check(/scrolled down/.test(r.s), 'act: scroll down');
r = await call('browser_tabs');
check(/^\*/m.test(r.s), 'tabs: lists the active tab');

// The canvas app in another headless Chromium: frames arrive and render.
const exe = process.env.CHROMIUM_PATH || '/usr/local/bin/chromium';
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && !/fonts\.g/.test(m.text()) && errors.push(m.text()));
await page.goto(`http://127.0.0.1:${PORT}/`);
await page.waitForFunction(() => document.getElementById('img').src.startsWith('data:image/jpeg'), null, { timeout: 15000 });
await call('browser_act', { instruction: 'scroll to the top' });
r = await call('browser_act', { instruction: 'click the search box' }); // leaves a marker on the live view
check(/clicked (textarea|input)/.test(r.s), 'act: "the search box" is the text field, not the Search button');
await page.waitForTimeout(700);
const ui = await page.evaluate(() => ({ url: document.getElementById('url').value, action: document.getElementById('action').textContent, ground: document.getElementById('ground').value, w: document.getElementById('img').naturalWidth, marks: document.querySelectorAll('.mk').length }));
await page.screenshot({ path: path.join(out, 'canvas-app.png') });
console.log('\ncanvas app:', JSON.stringify(ui));
check(ui.w >= 1000 && /duckduckgo/.test(ui.url), 'canvas app shows the live page and its URL');
check(ui.marks > 0, 'canvas app draws the click marker');
check(!errors.length, `canvas app: no page errors ${errors.join(' | ')}`);

// Take control: a click from the viewer reaches Chromium.
await page.click('#ctl');
const box = await page.locator('#img').boundingBox();
await page.mouse.click(box.x + box.width / 2, box.y + 20);
await page.waitForTimeout(400);
const st = await (await fetch(`http://127.0.0.1:${PORT}/api/status`)).json();
check(st.control === true && st.browser === true, `take control: status ${JSON.stringify(st)}`);
await page.click('#ctl');

// ---------------------------------------------------------------- sessions in parallel
console.log('\n--- two sessions in parallel');
const mainUrl = async () => (await call('browser_tabs')).s.match(/^\*\d+ .*\((.*)\)$/m)?.[1] ?? '';
const before = await mainUrl();
const [ra, rb] = await Promise.all([
  call('browser_open', { url: 'https://example.com', session: 'w-a' }),
  call('browser_open', { url: SITE, session: 'w-b' }),
]);
check(/example\.com/.test(ra.s) && /Local test site/.test(rb.s), 'parallel open: each session on its own site');
const t0 = Date.now();
const [fa, fb] = await Promise.all([
  call('browser_find', { description: 'the More information link', session: 'w-a' }),
  call('browser_find', { description: 'the Download the report link', session: 'w-b' }),
]);
console.log(`(parallel finds took ${Date.now() - t0} ms)`);
check(/on screen/.test(fa.s) && /on screen/.test(fb.s), 'parallel find in both sessions');
const [aa, ab] = await Promise.all([
  call('browser_act', { instruction: 'click the More information link', session: 'w-a' }),
  call('browser_act', { instruction: 'click the Download the report link', session: 'w-b' }),
]);
check(/iana\.org/.test(aa.s) && !/download/i.test(aa.s), 'session w-a: click navigated to iana.org, no download reported there');
check(/downloaded Quarterly report\.csv \(\d+ B\) → .*w-b\/Quarterly report\.csv/.test(ab.s) && /127\.0\.0\.1/.test(ab.s), 'session w-b: the click downloaded the file, saved with its name, reported in the result');
const saved = path.join(DOWNLOAD_DIR, 'w-b', 'Quarterly report.csv');
check(fs.existsSync(saved) && fs.readFileSync(saved, 'utf8') === REPORT, `download saved intact: ${saved}`);
const [xa, xb] = await Promise.all([call('browser_read', { max_chars: 300, session: 'w-a' }, 700), call('browser_read', { max_chars: 300, session: 'w-b' }, 700)]);
check(/iana/i.test(xa.s) && !/Local test site/.test(xa.s) && /Local test site/.test(xb.s) && !/iana/i.test(xb.s), 'reads do not cross sessions');
check((await mainUrl()) === before && /duckduckgo/.test(before), `main session untouched (${before})`);

// the same file again: deduped name; browser_downloads lists both
r = await call('browser_act', { instruction: 'click the Download the report link', session: 'w-b' });
check(/Quarterly report \(2\)\.csv/.test(r.s) && fs.existsSync(path.join(DOWNLOAD_DIR, 'w-b', 'Quarterly report (2).csv')), 'second download saved as "Quarterly report (2).csv"');
r = await call('browser_downloads', { session: 'w-b' });
check(/Quarterly report \(2\)\.csv/.test(r.s) && /Quarterly report\.csv/.test(r.s), 'browser_downloads lists the files');
r = await call('browser_downloads', { session: 'w-a' });
check(/no downloads/.test(r.s), 'no downloads in w-a');
// opening the file URL directly also downloads
r = await call('browser_open', { url: `${SITE}report.csv`, session: 'w-a' });
check(/downloaded Quarterly report\.csv .*w-a\/Quarterly report\.csv/.test(r.s), 'browser_open of an attachment URL downloads it into w-a');

// the canvas view of w-b: its own stream and the downloads chip
const p2 = await browser.newPage({ viewport: { width: 1100, height: 760 } });
p2.on('pageerror', (e) => errors.push(String(e)));
await p2.goto(`http://127.0.0.1:${PORT}/?session=w-b`);
await p2.waitForFunction(() => document.getElementById('img').src.startsWith('data:image/jpeg'), null, { timeout: 15000 });
await p2.waitForTimeout(500);
const ui2 = await p2.evaluate(() => ({ url: document.getElementById('url').value, sess: document.getElementById('sess').textContent, dl: document.getElementById('dl').textContent, dlHidden: document.getElementById('dl').hidden }));
await p2.screenshot({ path: path.join(out, 'canvas-session.png') });
console.log('canvas app (w-b):', JSON.stringify(ui2));
check(ui2.sess === 'w-b' && /127\.0\.0\.1/.test(ui2.url) && !ui2.dlHidden && /2 · Quarterly report \(2\)\.csv/.test(ui2.dl), 'canvas ?session=w-b: its own page and the downloads chip');
// take control per session: control in w-b does not flag main
await p2.click('#ctl');
await p2.waitForTimeout(300);
const stB = await (await fetch(`http://127.0.0.1:${PORT}/api/status?session=w-b`)).json();
const stM = await (await fetch(`http://127.0.0.1:${PORT}/api/status?session=main`)).json();
check(stB.control === true && stM.control === false, 'take control is per session');
r = await call('browser_read', { max_chars: 100, session: 'w-b' }, 500);
r = await call('browser_act', { instruction: 'wait 0.1', session: 'w-b' });
check(/user has taken control/.test(r.s), 'w-b results carry the take-control note');
r = await call('browser_act', { instruction: 'wait 0.1' });
check(!/user has taken control/.test(r.s), 'main results do not');
await p2.click('#ctl');

// ---------------------------------------------------------------- tabs, close
r = await call('browser_tabs', { session: 'w-a' });
check(/\[w-a\]/.test(r.s) && /\[w-b\]/.test(r.s) && /\[main\]/.test(r.s) && /^\*\d+ \[w-a\]/m.test(r.s), 'browser_tabs lists the sessions and their URLs');
r = await call('browser_close', { session: 'main' });
check(r.err && /can't be closed/.test(r.s), 'main can\'t be closed');
r = await call('browser_close', { session: 'w-b' });
check(/closed session "w-b"/.test(r.s), 'close w-b');
await p2.waitForTimeout(1500);
check(await p2.evaluate(() => /closed/.test(document.getElementById('over').textContent)), 'the w-b canvas view shows the session closed');
r = await call('browser_tabs');
check(!/\[w-b\]/.test(r.s) && /\[w-a\]/.test(r.s), 'w-b gone from the tabs');
r = await call('browser_read', { session: 'w-b' });
check(r.err && /no session "w-b"/.test(r.s), 'verbs on a closed session say how to reopen it');
r = await call('browser_open', { url: 'x', session: 'Bad Name!' });
check(r.err && /bad session name/.test(r.s), 'bad session names are refused');
await call('browser_close', { session: 'w-a' });
check(!errors.length, `canvas app: no page errors ${errors.join(' | ')}`);

await browser.close();
srv.kill();
site.close();
await client.close();
if (!process.env.E2E_REAL_STATE) await B.stopBrowser(); // the test's own Chromium
console.log(`\nscreenshot from browser_screenshot: ${shot}\ncanvas app screenshots: ${path.join(out, 'canvas-app.png')}, ${path.join(out, 'canvas-session.png')}`);
console.log(failed ? `\n${failed} FAILED` : '\nALL PASSED');
process.exit(failed ? 1 : 0);
