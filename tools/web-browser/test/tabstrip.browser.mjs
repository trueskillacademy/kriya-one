// BR2, headless end to end: pop-ups and new tabs no longer get lost. The canvas live view (server.mjs, watched by a
// second headless Chromium) follows a page the session's tab opens, whoever caused it (the user clicking in the
// live view, a page timer, the assistant's click), shows a tab strip (the page + its pop-ups, the newest in front),
// goes back to the opener when a pop-up closes, and the assistant's next verb acts on the page the view shows.
// Screenshots of the strip, light and dark, go to $SHOTS (default <tmp>/shots).
// Usage: node test/tabstrip.browser.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const DIR = path.resolve(import.meta.dirname, '..');
const SDK = process.env.UPA_NODE_MODULES || path.join(DIR, '../../node_modules');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-tabstrip-')));
const SHOTS = process.env.SHOTS || path.join(TMP, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
process.env.WEB_BROWSER_STATE = path.join(TMP, 'state');
const B = await import('../lib/browser.mjs');
const CHROME = process.env.CHROMIUM_PATH || B.chromePath();
if (!B.chromePath()) { console.log('skip: no Chromium'); process.exit(0); }

let failed = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${ok || !detail ? '' : `\n     ${String(detail).slice(0, 500)}`}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PAGE = (title, body) => `<!doctype html><title>${title}</title><body style="font:20px sans-serif;padding:30px">${body}</body>`;
const site = http.createServer((req, res) => {
  const send = (h) => res.writeHead(200, { 'content-type': 'text/html' }).end(h);
  if (req.url === '/parent') return send(PAGE('Checkout', `<h1>Checkout</h1>
    <p><button id="signin" onclick="window.open('/signin', 'signin', 'width=520,height=620')">Sign in with Example</button></p>
    <p><a href="/terms" target="_blank">Read the terms</a></p>
    <p><button id="later" onclick="document.title = 'Checkout (paying)'; setTimeout(() => { const w = window.open('/pay', '_blank'); if (!w) document.title = 'Checkout (blocked)'; }, 1200)">Pay in a moment</button></p>`));
  if (req.url === '/signin') return send(PAGE('Sign in with Example', '<h1>Example account</h1><p>Allow Checkout to see your name?</p><button onclick="window.close()">Allow</button>'));
  if (req.url === '/terms') return send(PAGE('Terms of sale', '<h1>Terms of sale</h1><p>All sales final.</p>'));
  if (req.url === '/pay') return send(PAGE('Pay securely', '<h1>Payment</h1><p>Card number</p>'));
  res.writeHead(404).end();
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${site.address().port}`;
const fakeAgent = http.createServer((req, res) => { req.resume(); res.writeHead(200, { 'content-type': 'application/json' }).end(req.url.endsWith('playbook_hint') ? '{"line":""}' : '{}'); });
await new Promise((r) => fakeAgent.listen(0, '127.0.0.1', r));

const { Client } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
const { StdioClientTransport } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/stdio.js`);
const { chromium } = await import(`${SDK}/playwright-core/index.mjs`);
const env = { ...process.env, UPA_NODE_MODULES: SDK, UPA_SHARED_DIR: path.join(TMP, 'shared'), DOWNLOAD_DIR: path.join(TMP, 'downloads'), UPA_API: `http://127.0.0.1:${fakeAgent.address().port}`, UPA_TOKEN: 't' };
for (const k of ['LOCATE_URL', 'UPA_SERVICE_VISION_URL', 'UPA_SERVICE_VISION_LIST', 'UPA_HOME']) delete env[k];
const client = new Client({ name: 'tabstrip-test', version: '1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(DIR, 'mcp.mjs')], env, stderr: 'inherit' }));
const call = async (name, args = {}) => (await client.callTool({ name, arguments: args })).content.map((x) => x.text).join('\n');

const { freePort } = await import('../../../test/harness.ts');
const PORT = await freePort();
const srv = spawn(process.execPath, [path.join(DIR, 'server.mjs')], { env: { ...env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => srv.stdout.once('data', r));
const app = `http://127.0.0.1:${PORT}`;
const status = async () => (await fetch(`${app}/api/status?session=main`)).json();
const post = (p, b) => fetch(`${app}/api/${p}?session=main`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
/** The user clicks in the live view at page px (x, y): control on, press + release. */
async function userClick(x, y) {
  await post('control', { on: true });
  const at = { x: x / 1280, y: y / 800 };
  const res = await post('input', { events: [{ t: 'mouse', type: 'mouseMoved', ...at }, { t: 'mouse', type: 'mousePressed', ...at, button: 'left', clicks: 1 }, { t: 'mouse', type: 'mouseReleased', ...at, button: 'left', clicks: 1 }] });
  if (!res.ok) console.log('input failed', JSON.stringify(res), JSON.stringify(await status().then((x) => [x.url, x.frame_age_ms, x.browser])));
  await post('control', { on: false });
}
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { if ((v = await fn())) return v; await sleep(150); } return v; };

const viewer = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const views = {};
try {
  let r = await call('browser_open', { url: `${base}/parent` });
  check(/Checkout/.test(r), 'opened the checkout page', r);
  for (const scheme of ['light', 'dark']) {
    const ctx = await viewer.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: scheme });
    views[scheme] = await ctx.newPage();
    await views[scheme].goto(`${app}/?session=main`);
    await views[scheme].waitForFunction(() => document.getElementById('img').src.startsWith('data:image/jpeg'), null, { timeout: 15000 });
  }
  const v = views.light;
  const strip = () => v.evaluate(() => { const n = document.getElementById('tabs'); return { shown: !n.hidden, tabs: [...n.querySelectorAll('.tab')].map((t) => ({ title: t.querySelector('.t').textContent, popup: t.classList.contains('popup'), active: !!t.querySelector('[aria-current="page"]') })) }; });
  check(!(await strip()).shown, 'one page: no tab strip');

  // 1. The user clicks "Sign in with Example" in the live view: the view follows the OAuth window by itself.
  const els = await call('browser_read', { elements: true });
  const at = /\[(\d+)\] button "Sign in with Example" @(\d+),(\d+)/.exec(els);
  check(!!at, 'the element list has the sign-in button', els);
  await userClick(Number(at[2]), Number(at[3]));
  let s = await until(async () => { const x = await strip(); return x.shown && x.tabs.length === 2 && x.tabs[1].active ? x : null; });
  check(!!s, 'the user opened a pop-up: the live view follows it, a strip with the page and the pop-up (in front)', JSON.stringify(await strip()));
  check(s && s.tabs[0].title === 'Checkout' && !s.tabs[0].popup && /Sign in with Example/.test(s.tabs[1].title) && s.tabs[1].popup, 'strip: "page Checkout", "pop-up Sign in with Example"', JSON.stringify(s));
  check(!!(await until(async () => /\/signin$/.test((await status()).url))), 'the view streams the pop-up');
  await sleep(800);
  for (const scheme of ['light', 'dark']) await views[scheme].screenshot({ path: path.join(SHOTS, `tabstrip-${scheme}.png`) });
  for (const scheme of ['light', 'dark']) await views[scheme].locator('#tabs').screenshot({ path: path.join(SHOTS, `tabstrip-${scheme}-strip.png`) });

  // 2. The assistant's next verb acts on the pop-up, and says so.
  r = await call('browser_read', {});
  check(/on pop-up "Sign in with Example"/.test(r) && /Allow Checkout to see your name/.test(r), 'the assistant\'s next verb reads the pop-up ("→ on pop-up …")', r);
  r = await call('browser_act', { instruction: 'click Allow', grounding: 'dom' });
  check(/pop-up closed, back on "Checkout"/.test(r), 'the pop-up closes itself: back on the checkout page', r);
  s = await until(async () => { const x = await strip(); return !x.shown ? x : null; });
  check(!!s && /\/parent$/.test((await status()).url), 'the view is back on the page, the strip gone', JSON.stringify(await strip()));

  // 3. target=_blank, the assistant's click: followed; the strip shows it.
  r = await call('browser_act', { instruction: 'click Read the terms', grounding: 'dom' });
  check(/(opened|on) pop-up "Terms of sale"/.test(r), 'target=_blank: the assistant\'s click follows the new tab (the view may get there first)', r);
  s = await until(async () => { const x = await strip(); return x.tabs.length === 2 && x.tabs[1].active && /Terms/.test(x.tabs[1].title) ? x : null; });
  check(!!s, 'the view follows the new tab too', JSON.stringify(await strip()));

  // 4. The user picks the page in the strip: the view and the assistant are back on it; × closes the pop-up.
  await v.locator('#tabs .tab:not(.popup) .go').click();
  s = await until(async () => /\/parent$/.test((await status()).url));
  check(!!s, 'a click on the page in the strip shows it');
  r = await call('browser_read', {});
  check(/Checkout/.test(r) && !/All sales final/.test(r), 'the assistant reads what the view shows', r);
  await v.locator('#tabs .tab.popup .x').click();
  s = await until(async () => { const x = await strip(); return !x.shown ? x : null; });
  check(!!s, '× closes the pop-up; one page left, no strip', JSON.stringify(await strip()));

  // 5. A pop-up a page timer opens a moment after the user's click: followed with no verb running.
  const later = /\[(\d+)\] button "Pay in a moment" @(\d+),(\d+)/.exec(await call('browser_read', { elements: true }));
  await userClick(Number(later[2]), Number(later[3]));
  s = await until(async () => { const x = await strip(); return x.tabs.length === 2 && x.tabs[1].active && /Pay securely/.test(x.tabs[1].title) ? x : null; }, 10000);
  check(!!s, 'a delayed window.open (page timer): the view follows it by itself', `${JSON.stringify(await strip())}\n${JSON.stringify(B.getSession('main'))}\n${JSON.stringify((await (await B.browserCdp()).send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page').map((t) => [t.targetId.slice(0, 6), t.openerId?.slice(0, 6), t.url]))}`);
  r = await call('browser_read', {});
  check(/on pop-up "Pay securely"/.test(r) && /Card number/.test(r), 'and the assistant acts there', r);
} catch (e) {
  check(false, 'no exception', e.stack);
} finally {
  await viewer.close().catch(() => {});
  srv.kill();
  await client.close().catch(() => {});
  await B.stopBrowser().catch(() => {});
  site.close();
  fakeAgent.close();
}
console.log(`\nscreenshots: ${SHOTS}`);
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
