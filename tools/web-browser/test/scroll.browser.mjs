// Headless Chromium, end to end: scrolling inside the web browser (items 102 + 103), on the fixture pages of
// scroll-site.mjs (a shop with a floating "Scroll to Top" button and a cart drawer, a modal with a list, nested
// overflow, a full-height app).
// Item 103 (browser_act over stdio, as a session calls it, on the tool's own Chromium and state):
//   - no scroll instruction ever clicks: "Scroll to Top" is never clicked, also by the words that used to fall through
//     to a click ("scroll down in the cart drawer" with no drawer open);
//   - "scroll down" wheels the topmost scroll container: the open cart drawer, not the page behind it; at its end
//     "nothing scrolled (end of the cart drawer …)" and the page still does not move;
//   - targets: "inside [n]" from browser_read({elements: true}) (which lists "cart drawer (scrolls)"), "in the cart
//     drawer", "the list near 'Subtotal'", "half a page", "to the bottom of the drawer", "until X is visible" (inside
//     the drawer); the modal's list, nested overflow, a full-height app's <main>.
// Item 102 (the real agent panel, server/main.ts, in review mode with the live view on its canvas: the tool's app
// served as a static tool, its api/ answered by the real backend server.mjs):
//   - with Take control on and the pointer over the open drawer, a double press of ▼ (PageDown twice quickly) scrolls
//     the drawer in the remote page, the page behind stays; ▲ twice scrolls it back up; over the page (drawer closed)
//     the page scrolls; from the clicker bridge (Kriya Desktop, the TV) the same;
//   - item 104, WITHOUT Take control (the setting "Scroll the live browser without Take control", on by default): the
//     double ▼ scrolls the drawer under the pointer, the page behind stays, control stays off and the view says
//     "Scrolled by you"; a click, a key and a mouse wheel on the view do nothing; a scroll while the assistant is
//     mid-step waits for the step to end, and its next result says the user scrolled; the setting off (Settings →
//     Clicker) brings back b26: nothing moves and the panel shows the hint;
//   - a single ▼ outside review mode still switches the canvas item;
//   - light and dark screenshots of the live view.
// Usage: node test/scroll.browser.mjs [out-dir]
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startScrollSite } from './scroll-site.mjs';

const DIR = path.resolve(import.meta.dirname, '..');
const REPO = path.resolve(DIR, '../..');
const SDK = process.env.UPA_NODE_MODULES || path.join(REPO, 'node_modules');
const OUT = path.resolve(process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), 'wb-scroll-shots-')));
fs.mkdirSync(OUT, { recursive: true });
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-scroll-')));
process.env.WEB_BROWSER_STATE = path.join(TMP, 'state');
const { chromePath, stopBrowser, Tab } = await import('../lib/browser.mjs');
if (!chromePath()) { console.log('skip: no Chromium'); process.exit(0); }
const { chromium } = await import(`${SDK}/playwright-core/index.mjs`);
const { agentPorts, freePort, inFrame } = await import(`${REPO}/test/harness.ts`);
const WS = await import('../lib/watchscroll.mjs');
const M = await import(`${REPO}/web/clicker-map.js`);

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { const t = Date.now() + ms; while (Date.now() < t) { try { if (await fn()) return true; } catch {} await sleep(100); } return false; };

const site = startScrollSite();
const base = `http://127.0.0.1:${await site.listen()}`;
// The agent server's verbs the MCP server calls (playbook hints): nothing to say.
const fakeAgent = http.createServer((req, res) => { req.resume(); res.writeHead(200, { 'content-type': 'application/json' }).end(req.url.endsWith('playbook_hint') ? '{"line":""}' : '{}'); });
await new Promise((r) => fakeAgent.listen(0, '127.0.0.1', r));

const procs = [];
let tmuxSock = null;
const cleanup = () => { for (const p of procs) try { p.kill(); } catch {} if (tmuxSock) spawnSync('tmux', ['-L', tmuxSock, 'kill-server']); };
process.on('exit', cleanup);

// ---------------------------------------------------------------- the MCP server, as a session calls it
const { Client } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
const { StdioClientTransport } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/stdio.js`);
const env = { ...process.env, UPA_NODE_MODULES: SDK, UPA_SHARED_DIR: path.join(TMP, 'shared'), DOWNLOAD_DIR: path.join(TMP, 'downloads'), UPA_API: `http://127.0.0.1:${fakeAgent.address().port}`, UPA_TOKEN: 'tool-token' };
for (const k of ['LOCATE_URL', 'UPA_SERVICE_VISION_URL', 'UPA_SERVICE_VISION_LIST', 'UPA_HOME', 'WEB_BROWSER_FILE_ROOTS']) delete env[k];
const client = new Client({ name: 'scroll-browser-test', version: '1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(DIR, 'mcp.mjs')], env, stderr: 'inherit' }));
const call = async (name, args = {}) => (await client.callTool({ name, arguments: args })).content.map((c) => c.text).join('\n');
const open = (p) => call('browser_open', { url: `${base}${p}` });
const act = (instruction) => call('browser_act', { instruction, grounding: 'dom' });

// The same tab, read directly (the session "main").
const tab = new Tab('main');
const js = async (e) => { await tab.attach(); return tab.js(e); };
const state = () => js(`({ page: Math.round(scrollY), drawer: document.getElementById('items')?.scrollTop ?? null, dmax: (() => { const e = document.getElementById('items'); return e ? e.scrollHeight - e.clientHeight : null; })(), top: window.topClicks, checkout: !!window.checkout })`);

// ================================================================ item 103: browser_act's scroll
console.log('— item 103: browser_act scroll');
await open('/shop');
let r = await act('scroll down');
let s = await state();
check(/scrolled down → the page scrolled \d+ px down/.test(r) && s.page > 300, `"scroll down" on the shop: the page moves (${s.page}px): ${r}`);
r = await act('scroll down 3 times');
check(/scrolled down 3 times → the page scrolled \d+ px down/.test(r), `"scroll down 3 times": ${r}`);
r = await act('scroll to the top');
s = await state();
check(s.page === 0 && /scrolled to the top/.test(r), `"scroll to the top": the page is at 0 (${s.page}): ${r}`);
// Words that used to fall through to a click on the best text match ("Scroll to Top"):
for (const t of ['scroll down in the cart drawer', 'scroll sideways', 'scroll down to the comments, please now', 'Scroll to Top', 'scroll the page up']) {
  const before = (await state()).top;
  r = await act(t);
  check((await state()).top === before && !/clicked/.test(r), `"${t}" never clicks Scroll to Top: ${r}`);
}
s = await state();
check(s.top === 0, `the shop page: "Scroll to Top" clicked ${s.top} times`);

// The cart drawer open over the page (the page behind is NOT scroll-locked: the hard case for chaining)
for (const lock of ['', '&lock=1']) {
  console.log(`— the cart drawer${lock ? ' (page scroll-locked)' : ''}`);
  await open(`/shop?openCart=true${lock}`);
  await js('scrollTo(0, 600)');
  const page0 = (await state()).page;
  r = await act('scroll down');
  s = await state();
  check(s.drawer > 200 && s.page === page0, `"scroll down": the cart drawer moved ${s.drawer}px, the page behind stayed (${page0} → ${s.page}): ${r}`);
  check(/cart drawer "Your cart" scrolled \d+ px down/.test(r), `the result says what moved: ${r}`);
  r = await act('scroll up half a page in the cart drawer');
  const s2 = await state();
  check(s2.drawer < s.drawer && s2.page === page0, `"scroll up half a page in the cart drawer": ${s.drawer} → ${s2.drawer}: ${r}`);
  r = await act('scroll to the bottom of the drawer');
  s = await state();
  check(s.drawer >= s.dmax - 1 && s.page === page0, `"scroll to the bottom of the drawer": at ${s.drawer}/${s.dmax}: ${r}`);
  r = await act('scroll down');
  s = await state();
  check(/nothing scrolled \(end of the cart drawer "Your cart"\)/.test(r) && s.page === page0, `at the end: "${r}", the page behind still ${s.page}`);
  r = await act('scroll down 3 times');
  check((await state()).page === page0, `"scroll down 3 times" at the drawer's end: the page behind stays: ${r}`);
  r = await act("scroll the list near 'Subtotal' up");
  s = await state();
  check(s.drawer < s.dmax && s.page === page0, `"scroll the list near 'Subtotal' up": the drawer's list (${s.drawer}): ${r}`);
  await js("document.getElementById('items').scrollTop = 0");
  r = await act("scroll until 'Item 27' is visible");
  s = await state();
  const vis = await js(`(() => { const e = [...document.querySelectorAll('.cart-item')][26].getBoundingClientRect(), c = document.getElementById('items').getBoundingClientRect(); return e.top >= c.top - 1 && e.bottom <= c.bottom + 1; })()`);
  check(vis && s.page === page0, `"scroll until 'Item 27' is visible": inside the drawer (${s.drawer}px), the page behind stays: ${r}`);
  // the element list names the drawer's list; "inside [n]" scrolls exactly that one
  const els = await call('browser_read', { elements: true });
  const m = els.match(/\[(\d+)\] cart drawer \(scrolls\) "Your cart"/);
  check(!!m, `browser_read({elements: true}) lists the drawer: ${els.split('\n').filter((l) => /scrolls/.test(l)).join(' | ')}`);
  await js("document.getElementById('items').scrollTop = 0");
  if (m) {
    r = await act(`scroll down 2 times inside [${m[1]}]`);
    s = await state();
    check(s.drawer > 400 && s.page === page0, `"scroll down 2 times inside [${m[1]}]": the drawer ${s.drawer}px: ${r}`);
  }
  s = await state();
  check(s.top === 0 && !s.checkout, `drawer${lock}: "Scroll to Top" clicked ${s.top} times, nothing else clicked`);
}

console.log('— the modal, nested overflow, a full-height app');
await open('/modal');
const modal = () => js(`({ page: Math.round(scrollY), list: document.getElementById('stores').scrollTop, top: window.topClicks })`);
r = await act('scroll down');
let mo = await modal();
check(mo.list > 100 && mo.page === 0, `the modal: "scroll down" moves its list (${mo.list}), not the page (${mo.page}): ${r}`);
check(/list "Choose a store" scrolled/.test(r), `named by its dialog's title: ${r}`);
r = await act('scroll up in the modal');
mo = await modal();
check(mo.list < 100 && mo.page === 0 && mo.top === 0, `"scroll up in the modal": ${mo.list}: ${r}`);

await open('/nested');
const nested = () => js(`({ page: Math.round(scrollY), outer: document.getElementById('outer').scrollTop, inner: document.getElementById('inner').scrollTop })`);
r = await act('scroll down a bit');
let ne = await nested();
check(ne.page > 0 && ne.inner === 0, `nested: "scroll down a bit" scrolls the page, not a panel inside it (${JSON.stringify(ne)}): ${r}`);
await js('scrollTo(0, 0)');
const els = await call('browser_read', { elements: true });
const inner = els.match(/\[(\d+)\] list \(scrolls\) "Inner list"/), outer = els.match(/\[(\d+)\] panel \(scrolls\) "Outer panel"/);
check(!!inner && !!outer, `the element list has both containers: ${els.split('\n').filter((l) => /scrolls/.test(l)).join(' | ')}`);
if (inner) {
  r = await act(`scroll down inside [${inner[1]}]`);
  ne = await nested();
  check(ne.inner > 0 && ne.outer === 0 && ne.page === 0, `"scroll down inside [${inner[1]}]": only the inner list (${JSON.stringify(ne)}): ${r}`);
  await js("document.getElementById('inner').scrollTop = 1e6");
  await call('browser_read', { elements: true });
  r = await act(`scroll down inside [${inner[1]}]`);
  ne = await nested();
  check(ne.outer > 0 && ne.page === 0, `the inner list at its end: the panel around it scrolls on (the same layer), not the page (${JSON.stringify(ne)}): ${r}`);
}
r = await act('scroll down in the outer panel');
check(/panel "Outer panel" scrolled/.test(r), `"in the outer panel": ${r}`);

await open('/app');
r = await act('scroll down');
const app = await js(`({ doc: Math.round(scrollY), main: document.getElementById('main').scrollTop })`);
check(app.main > 200 && app.doc === 0, `a full-height app: "scroll down" moves its <main> (${JSON.stringify(app)}): ${r}`);
check((await js('window.topClicks')) === 0, 'the app: "Scroll to Top" never clicked');

// ================================================================ item 102: the clicker in the live view
console.log('— item 102: the clicker in the live browser view');
const appPort = await freePort();
const backend = spawn(process.execPath, [path.join(DIR, 'server.mjs')], { env: { ...env, PORT: String(appPort) }, stdio: ['ignore', 'pipe', 'inherit'] });
procs.push(backend);
let blog = '';
backend.stdout.on('data', (d) => (blog += d));
check(await until(() => /web-browser app on/.test(blog)), 'the live view\'s backend is up');

const HOME = fs.mkdtempSync(path.join(TMP, 'home-'));
const TOKEN = 'live-scroll-token';
fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), JSON.stringify({ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'The browser is on the canvas.' }) + '\n');
const tool = path.join(HOME, 'tools', 'web-browser');
fs.cpSync(path.join(DIR, 'app'), path.join(tool, 'app'), { recursive: true });
fs.writeFileSync(path.join(tool, 'manifest.json'), JSON.stringify({ slug: 'web-browser', name: 'Web Browser', description: 'the browser', app: { static: 'app' } }));
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
tmuxSock = `upa-wbscroll-${PORT}`;
const senv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && k !== 'WEB_BROWSER_STATE'));
const server = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], {
  env: { ...senv, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: tmuxSock, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
procs.push(server);
await new Promise((resolve, reject) => {
  server.stdout.on('data', (d) => String(d).includes('upa: http') && resolve());
  server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
});
const agent = async (verb, args) => (await (await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) })).json());
const other = (await agent('canvas_show', { title: 'Notes', html: `<!doctype html><title>Notes</title><body style="margin:0"><h1 id="n">Notes</h1>${Array.from({ length: 40 }, (_, i) => `<p style="height:100px;margin:0">Note ${i + 1}</p>`).join('')}</body>` })).item_id;
const item = (await agent('canvas_open_tool', { tool: 'web-browser', title: 'Browser · main', state: { session: 'main' } })).item_id;
check(!!item && !!other, `the live view is on the canvas (${item})`);

const browser = await chromium.launch({ executablePath: chromePath() });
async function panel(scheme, viewport = { width: 1280, height: 800 }) {
  const ctx = await browser.newContext({ viewport, colorScheme: scheme, deviceScaleFactor: 1 });
  await ctx.route(/\/tools\/web-browser\/app\/api\//, (route) => {
    const u = new URL(route.request().url());
    const rest = u.pathname.slice(u.pathname.indexOf('/app/api/') + '/app'.length);
    return route.continue({ url: `http://127.0.0.1:${appPort}${rest}${u.search}` });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(BASE);
  await page.waitForSelector('iframe.frame', { timeout: 15000 });
  return { ctx, page, errors };
}
const panelFocus = (page) => page.evaluate(() => { document.activeElement?.blur?.(); window.focus(); });
const doublePress = async (page, key) => { await page.keyboard.press(key); await sleep(60); await page.keyboard.press(key); };
const bridgeKey = (page, key) => page.evaluate(async (key) => {
  const { fromBridge } = await import('/ui/clicker.js');
  const ev = (down) => ({ type: 'key', key, code: key === 'PageDown' ? 'KEY_PAGEDOWN' : 'KEY_PAGEUP', down, repeat: false, device: 'presenter', t: Date.now() });
  fromBridge(ev(true)); fromBridge(ev(false));
  await new Promise((r) => setTimeout(r, 60));
  fromBridge(ev(true)); fromBridge(ev(false));
}, key);

await open('/shop?openCart=true');
await js('scrollTo(0, 600); document.getElementById("items").scrollTop = 0');
await agent('canvas_focus', { item_id: item }).catch(() => {});
await agent('review_mode', { on: true, item_id: item });
const { ctx, page, errors } = await panel('light');
await page.waitForSelector('body.review', { timeout: 15000 });
let f = await inFrame(page);
check(await until(() => f.evaluate(() => /^data:image/.test(document.getElementById('img').src))), 'the live view shows the remote page');
await sleep(500);
const imgBox = async () => { const fr = await page.locator('iframe.frame').boundingBox(); const b = await f.evaluate(() => { const r = document.getElementById('img').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }); return { x: fr.x + b.x, y: fr.y + b.y, w: b.w, h: b.h }; };
const toast = () => page.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | '));

// ---- item 104: watching (no Take control), the setting on by default: the clicker's scroll passes, nothing else.
const ctlOn = () => f.evaluate(() => document.getElementById('ctl').classList.contains('on'));
const action = () => f.evaluate(() => document.getElementById('action').textContent);
check(!(await ctlOn()), 'watching: Take control is off');
check(await page.evaluate(async () => (await import('/ui/browserscroll.js')).browserWatchOn()), 'the setting is on by default');
let b = await imgBox();
await page.mouse.move(b.x + b.w * 0.85, b.y + b.h * 0.5); // over the drawer (the right 420 of 1280 px)
await panelFocus(page);
let s0 = await state();
await doublePress(page, 'PageDown');
check(await until(async () => (await state()).drawer > s0.drawer + 100, 5000), `watching: a double ▼ with the pointer over the open drawer scrolls the drawer (${s0.drawer} → ${(await state()).drawer})`);
s = await state();
check(s.page === s0.page, `watching: the page behind the drawer stays (${s0.page} → ${s.page})`);
check(!(await ctlOn()), 'watching: Take control is still off');
check(await until(async () => /Scrolled by you: cart drawer "Your cart" scrolled/.test(await action())), `watching: the view says "${await action()}"`);
check(!/Take control/.test(await toast()), `watching: no "take control" hint (${await toast()})`);
await page.screenshot({ path: path.join(OUT, 'watch-scroll-light.png') });
// ▲ twice: back up, still watching
s0 = await state();
await doublePress(page, 'PageUp');
check(await until(async () => (await state()).drawer < s0.drawer - 100, 5000), `watching: a double ▲ scrolls the drawer back up (${s0.drawer} → ${(await state()).drawer})`);
// the pointer off the view: the topmost container (the open drawer)
await page.mouse.move(5, 5);
s0 = await state();
const last = await action();
await f.evaluate(() => { document.getElementById('action').textContent = ''; });
await panelFocus(page);
await doublePress(page, 'PageDown');
check(await until(async () => (await state()).drawer > s0.drawer + 100, 5000), `watching, the pointer off the view: the open drawer scrolls (${s0.drawer} → ${(await state()).drawer})`);
await until(async () => /Scrolled by you: cart drawer "Your cart" scrolled \d+ px down/.test(await action()) && (await action()) !== last, 5000);
await sleep(800); // the scroll has settled (its answer is in)
// Clicks, keys and the mouse wheel need control: a click on the drawer's Checkout and on "Scroll to Top", a key, a wheel.
await js("document.getElementById('items').scrollTop = 0; scrollTo(0, 600); window.keys = 0; addEventListener('keydown', () => window.keys++)");
await sleep(400);
const at = await js(`(() => { const p = (e) => { const r = e.getBoundingClientRect(); return { x: (r.left + r.width / 2) / innerWidth, y: (r.top + r.height / 2) / innerHeight }; }; return { co: p(document.querySelector('.cart-foot button')), top: p(document.getElementById('totop')) }; })()`);
b = await imgBox();
s0 = await state();
await page.mouse.click(b.x + b.w * at.co.x, b.y + b.h * at.co.y);
await page.mouse.click(b.x + b.w * at.top.x, b.y + b.h * at.top.y);
await f.evaluate(() => document.getElementById('stage').focus());
await page.keyboard.press('x');
await page.keyboard.press('End');
await page.mouse.move(b.x + b.w * 0.85, b.y + b.h * 0.5);
await page.mouse.wheel(0, 400);
await sleep(1000);
s = await state();
check(!s.checkout && !s.top, `watching: a click on Checkout and on "Scroll to Top" does nothing (checkout ${s.checkout}, top ${s.top})`);
check((await js('window.keys')) === 0, 'watching: keys do not reach the page');
check(s.page === s0.page && s.drawer === s0.drawer, `watching: a mouse wheel on the view moves nothing (${JSON.stringify(s0)} → ${JSON.stringify(s)})`);
check(!(await ctlOn()), 'watching: still not in control after the clicks');
// The assistant mid-step (choice (b)): the scroll waits for the step to end, then goes; its next result says so.
WS.markStep('main');
s0 = await state();
await panelFocus(page);
await doublePress(page, 'PageDown');
await sleep(1500);
check((await state()).drawer === s0.drawer, `mid-step: the user's scroll waits (${s0.drawer} → ${(await state()).drawer})`);
WS.clearStep('main');
check(await until(async () => (await state()).drawer > s0.drawer + 100, 5000), `the step ended: the scroll goes (${s0.drawer} → ${(await state()).drawer})`);
r = await call('browser_read', {});
check(/the user scrolled the live view \d+× since your last step/.test(r), `the assistant's next result says the user scrolled: ${r.split('\n').find((l) => /user scrolled/.test(l)) ?? r.slice(-200)}`);
r = await call('browser_read', {});
check(!/the user scrolled the live view/.test(r), 'and only once');
// Settings → Clicker → "Scroll the live browser without Take control" off: b26, nothing moves, the hint.
await page.evaluate(async () => (await import('/ui/settings.js')).openSettings({ tv: () => false, setTv() {}, toast() {} }));
const row = page.locator('[data-set="browser-watch"]');
check(await row.isVisible(), 'Settings → Clicker shows "Scroll the live browser without Take control"');
check((await row.locator('[role=radio][aria-checked=true]').textContent()) === 'On', 'the setting shows On');
await row.locator('[role=radio]', { hasText: 'Off' }).click();
check(!(await page.evaluate(async () => (await import('/ui/browserscroll.js')).browserWatchOn())), 'Off is saved');
await row.scrollIntoViewIfNeeded();
await page.screenshot({ path: path.join(OUT, 'settings-watch-off-light.png') });
await page.locator('dialog.settings button[aria-label=Close]').click();
await page.waitForSelector('dialog.settings', { state: 'hidden', timeout: 5000 }).catch(() => {});
check(await page.evaluate(() => document.body.classList.contains('review')), 'still in review mode');
b = await imgBox();
await page.mouse.move(b.x + b.w * 0.85, b.y + b.h * 0.5);
await panelFocus(page);
s0 = await state();
await doublePress(page, 'PageDown');
await sleep(1200);
s = await state();
check(s.drawer === s0.drawer && s.page === s0.page, `the setting off, not in control: a double ▼ moves nothing (${JSON.stringify(s)})`);
check(/Take control/.test(await toast()), `the setting off: the b26 hint "${await toast()}"`);

// Review mode's controls sit over the view's top right: the view keeps "Take control" clear of them.
const clear = async () => {
  const c = await page.evaluate(() => document.querySelector('.review-ctl')?.getBoundingClientRect().left ?? null);
  const fr = await page.locator('iframe.frame').boundingBox();
  const t = await f.evaluate(() => document.getElementById('ctl').getBoundingClientRect().right);
  return c != null && fr.x + t <= c ? { take: Math.round(fr.x + t), ctl: Math.round(c) } : null;
};
check(await until(clear, 5000), `"Take control" is clear of review mode's controls (${JSON.stringify(await clear())})`);
// Take control, the pointer over the drawer: a double ▼ scrolls the drawer, the page behind stays.
await f.click('#ctl', { timeout: 5000 });
check(await until(() => f.evaluate(() => document.getElementById('ctl').classList.contains('on'))), 'Take control is on');
await js("document.getElementById('items').scrollTop = 0");
b = await imgBox();
await page.mouse.move(b.x + b.w * 0.85, b.y + b.h * 0.5);
await panelFocus(page);
s0 = await state();
await doublePress(page, 'PageDown');
check(await until(async () => (await state()).drawer > s0.drawer + 100, 5000), `a double ▼ with the pointer over the open drawer scrolls the drawer (${s0.drawer} → ${(await state()).drawer})`);
s = await state();
check(s.page === s0.page, `the page behind the drawer stays (${s0.page} → ${s.page})`);
check(Math.abs(s.drawer - s0.drawer - 0.5 * 704) < 60 || s.drawer >= s.dmax - 1, `half the drawer list's height (${s.drawer - s0.drawer}px)`);
check(await page.evaluate(() => document.body.classList.contains('review')), 'still in review mode on the same item');
check(await until(async () => /Clicker: cart drawer "Your cart" scrolled/.test(await f.evaluate(() => document.getElementById('action').textContent))), `the view says what moved: "${await f.evaluate(() => document.getElementById('action').textContent)}"`);
await page.screenshot({ path: path.join(OUT, 'live-view-drawer-light.png') });

// ▲ twice: back up.
s0 = await state();
await doublePress(page, 'PageUp');
check(await until(async () => (await state()).drawer < s0.drawer - 100, 5000), `a double ▲ scrolls the drawer back up (${s0.drawer} → ${(await state()).drawer})`);
check((await state()).page === s0.page, 'the page behind still stays');

// The clicker bridge (Kriya Desktop, the TV's mini PC) does the same.
s0 = await state();
await bridgeKey(page, 'PageDown');
check(await until(async () => (await state()).drawer > s0.drawer + 100, 5000), `from the clicker bridge: a double ▼ scrolls the drawer (${s0.drawer} → ${(await state()).drawer})`);

// The drawer closed, the pointer over the page: the page scrolls.
await js("document.body.classList.remove('open'); scrollTo(0, 0)");
await sleep(300);
s0 = await state();
await panelFocus(page);
await doublePress(page, 'PageDown');
check(await until(async () => (await state()).page > s0.page + 150, 5000), `drawer closed: a double ▼ scrolls the page (${s0.page} → ${(await state()).page})`);
await doublePress(page, 'PageUp');
check(await until(async () => (await state()).page < 50, 5000), `a double ▲ scrolls the page back up (${(await state()).page})`);
// The pointer off the view: its topmost scroll container (the drawer, open again).
await js("document.body.classList.add('open'); document.getElementById('items').scrollTop = 0");
await page.mouse.move(5, 5);
s0 = await state();
await panelFocus(page);
await doublePress(page, 'PageDown');
check(await until(async () => (await state()).drawer > s0.drawer + 100, 5000), `the pointer off the view: the open drawer (the topmost container) scrolls (${s0.drawer} → ${(await state()).drawer})`);
s = await state();
check(s.top === 0 && !s.checkout, `the live view: "Scroll to Top" clicked ${s.top} times, nothing else clicked`);

// Light screenshot of the live view with the drawer; then dark.
await page.screenshot({ path: path.join(OUT, 'live-view-light.png') });
check(errors.length === 0, `no page errors (${errors.join(' | ')})`);

// Outside review mode, a single ▼ still switches the canvas item (the default map: double ▼ has no global binding).
await agent('review_mode', { on: false });
await page.waitForSelector('body:not(.review)');
const src0 = await page.locator('iframe.frame').getAttribute('src');
await panelFocus(page);
s0 = await state();
await page.keyboard.press('PageDown');
check(await until(async () => (await page.locator('iframe.frame').getAttribute('src')) !== src0, 5000), 'outside review mode, a single ▼ switches the item, as before');
check((await state()).drawer === s0.drawer, 'and scrolls nothing in the browser');

// The configured scroll, not a hard-coded gesture: the clicker map (Settings → Clicker, the same map canvas pages use)
// decides. Here: F9 = "scroll half a page down", F10 = "… up", in the global layer, and no double ▼ at all.
const custom = M.DEFAULT_BINDINGS.filter((x) => !(x.layer === 'review' && /^scroll-/.test(x.action)))
  .concat([{ input: { type: 'key', key: 'F9' }, gesture: 'press', action: 'scroll-down' }, { input: { type: 'key', key: 'F10' }, gesture: 'press', action: 'scroll-up' }]);
await page.evaluate(async (list) => (await import('/ui/clicker.js')).setBindings(list), custom);
// a canvas page (the Notes item is on screen now): F9 scrolls it
const notesY = async () => (await inFrame(page)).evaluate(() => Math.round(scrollY));
check(await until(async () => /Notes/.test(await (await inFrame(page)).title())), 'the Notes page is on screen');
await panelFocus(page);
await page.keyboard.press('F9');
check(await until(async () => (await notesY()) > 150, 5000), `custom map: F9 scrolls a canvas page (${await notesY()})`);
// back to the live view: F9 / F10 scroll the drawer under the pointer, the double ▼ no longer does
await page.keyboard.press('PageUp');
check(await until(async () => /\/tools\/web-browser\/app\//.test(await page.locator('iframe.frame').getAttribute('src')), 5000), 'back on the live view');
f = await inFrame(page);
await until(() => f.evaluate(() => /^data:image/.test(document.getElementById('img').src)));
await js("document.body.classList.add('open'); document.getElementById('items').scrollTop = 0");
b = await imgBox();
await page.mouse.move(b.x + b.w * 0.85, b.y + b.h * 0.5);
await panelFocus(page);
s0 = await state();
await page.keyboard.press('F9');
check(await until(async () => (await state()).drawer > s0.drawer + 100, 5000), `custom map: F9 scrolls the drawer in the live view (${s0.drawer} → ${(await state()).drawer})`);
check((await state()).page === s0.page, 'custom map: the page behind stays');
s0 = await state();
await page.keyboard.press('F10');
check(await until(async () => (await state()).drawer < s0.drawer - 100, 5000), `custom map: F10 scrolls it back up (${s0.drawer} → ${(await state()).drawer})`);
await agent('review_mode', { on: true, item_id: item });
await page.waitForSelector('body.review');
await panelFocus(page);
s0 = await state();
await doublePress(page, 'PageDown');
await sleep(1200);
check((await state()).drawer === s0.drawer || (await state()).drawer > s0.drawer + 500, `custom map without a double ▼: a double ▼ is two single presses (a page each in review mode), not the old half page (${s0.drawer} → ${(await state()).drawer})`);
await page.evaluate(async () => (await import('/ui/clicker.js')).setBindings(null));
await agent('review_mode', { on: false });
await ctx.close();

await agent('review_mode', { on: true, item_id: item });
for (const [scheme, viewport, name] of [['dark', { width: 1280, height: 800 }, 'live-view-dark.png'], ['light', { width: 390, height: 844 }, 'live-view-narrow-light.png'], ['dark', { width: 390, height: 844 }, 'live-view-narrow-dark.png']]) {
  const o = await panel(scheme, viewport);
  await o.page.waitForSelector('body.review', { timeout: 15000 });
  const fo = await inFrame(o.page);
  check(await until(() => fo.evaluate(() => /^data:image/.test(document.getElementById('img').src))), `${scheme} ${viewport.width}px: the live view shows the page`);
  const sw = await fo.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  check(sw[0] <= sw[1], `${scheme} ${viewport.width}px: no sideways scroll in the view (${sw})`);
  await o.page.waitForTimeout(600);
  await o.page.screenshot({ path: path.join(OUT, name) });
  const tag = `${viewport.width === 390 ? 'narrow-' : ''}${scheme}`;
  if (viewport.width === 1280) { // item 104 in dark: watching, the double ▼ over the drawer scrolls it
    // hand control back (the b26 checks above took it): only watching now
    await fetch(`http://127.0.0.1:${appPort}/api/control?session=main`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"on":false}' });
    check(await until(() => fo.evaluate(() => !document.getElementById('ctl').classList.contains('on'))), `${scheme}: control handed back, only watching`);
    await js("document.body.classList.add('open'); document.getElementById('items').scrollTop = 0");
    const fr = await o.page.locator('iframe.frame').boundingBox();
    const ib = await fo.evaluate(() => { const r = document.getElementById('img').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    await o.page.mouse.move(fr.x + ib.x + ib.w * 0.85, fr.y + ib.y + ib.h * 0.5);
    await panelFocus(o.page);
    const d0 = (await state()).drawer;
    await doublePress(o.page, 'PageDown');
    check(await until(async () => (await state()).drawer > d0 + 100, 5000), `${scheme}: watching, the double ▼ scrolls the drawer (${d0} → ${(await state()).drawer})`);
    const said = () => fo.evaluate(() => document.getElementById('action').textContent);
    check(await until(async () => /Scrolled by you/.test(await said()), 5000), `${scheme}: the view says "${await said()}"`);
    await o.page.waitForTimeout(600);
    await o.page.screenshot({ path: path.join(OUT, `watch-scroll-${tag}.png`) });
  }
  // the setting's row, on (the default), at this width and scheme
  await o.page.evaluate(async () => (await import('/ui/settings.js')).openSettings({ tv: () => false, setTv() {}, toast() {} }));
  const row = o.page.locator('[data-set="browser-watch"]');
  await row.scrollIntoViewIfNeeded();
  const sw2 = await o.page.evaluate(() => [document.querySelector('dialog.settings').scrollWidth, document.querySelector('dialog.settings').clientWidth]);
  check(sw2[0] <= sw2[1], `${tag}: the Settings dialog has no sideways scroll (${sw2})`);
  const tap = await row.locator('[role=radio]').first().boundingBox();
  check(tap && tap.height >= 44, `${tag}: the setting's On / Off are ≥44 px tall (${tap?.height})`);
  await o.page.waitForTimeout(300);
  await o.page.screenshot({ path: path.join(OUT, `settings-watch-${tag}.png`) });
  await o.ctx.close();
}

await browser.close();
await client.close().catch(() => {});
tab.c?.close();
cleanup();
await stopBrowser().catch(() => {});
site.server.close();
fakeAgent.close();
if (!process.env.KEEP) fs.rmSync(TMP, { recursive: true, force: true });
console.log(`screenshots in ${OUT}`);
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
