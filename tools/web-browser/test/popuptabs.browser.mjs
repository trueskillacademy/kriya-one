// BR3, headless end to end: "Each pop-up in its own canvas tab" (the live view's ⚙ menu), off by default.
//   Off: a pop-up opens no canvas tab (BR2's tab strip, as in 0.4.13).
//   On (the switch in the live view): the assistant's click that opens a pop-up asks the agent for a canvas tab of
//   its own (canvas_open_tool, state {session, tab, popup}); that view (?tab=) shows the pop-up only, with no strip;
//   when the pop-up closes, its canvas tab is closed (canvas_close) and a view still open on it says so.
// A fake agent records the canvas calls. Screenshots, light and dark, go to $SHOTS (default <tmp>/shots).
// Usage: node test/popuptabs.browser.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const DIR = path.resolve(import.meta.dirname, '..');
const SDK = process.env.UPA_NODE_MODULES || path.join(DIR, '../../node_modules');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-popuptabs-')));
const SHOTS = process.env.SHOTS || path.join(TMP, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
process.env.WEB_BROWSER_STATE = path.join(TMP, 'state');
delete process.env.KRIYA_BROWSER_POPUP_TABS;
const B = await import('../lib/browser.mjs');
const CHROME = process.env.CHROMIUM_PATH || B.chromePath();
if (!B.chromePath()) { console.log('skip: no Chromium'); process.exit(0); }

let failed = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${ok || !detail ? '' : `\n     ${String(detail).slice(0, 600)}`}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PAGE = (title, body) => `<!doctype html><title>${title}</title><body style="font:20px sans-serif;padding:30px">${body}</body>`;
const site = http.createServer((req, res) => {
  const send = (h) => res.writeHead(200, { 'content-type': 'text/html' }).end(h);
  if (req.url === '/parent') return send(PAGE('Checkout', `<h1>Checkout</h1>
    <p><button id="signin" onclick="window.open('/signin', 'signin', 'width=520,height=620')">Sign in with Example</button></p>
    <p><a href="/terms" target="_blank">Read the terms</a></p>`));
  if (req.url === '/signin') return send(PAGE('Sign in with Example', '<h1>Example account</h1><p>Allow Checkout to see your name?</p><button onclick="window.close()">Allow</button>'));
  if (req.url === '/terms') return send(PAGE('Terms of sale', '<h1>Terms of sale</h1><p>All sales final.</p>'));
  res.writeHead(404).end();
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${site.address().port}`;

// The fake agent: canvas_open_tool answers an item id; every call is recorded.
const calls = [];
let items = 0;
const fakeAgent = http.createServer((req, res) => {
  const c = [];
  req.on('data', (d) => c.push(d));
  req.on('end', () => {
    const verb = req.url.split('/').pop();
    let args = {};
    try { args = JSON.parse(Buffer.concat(c).toString() || '{}'); } catch {}
    calls.push([verb, args]);
    const out = verb === 'playbook_hint' ? { line: '' } : verb === 'canvas_open_tool' ? { item_id: `item-${++items}` } : {};
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  });
});
await new Promise((r) => fakeAgent.listen(0, '127.0.0.1', r));
const canvas = (verb) => calls.filter(([v]) => v === verb).map(([, a]) => a);

const { Client } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
const { StdioClientTransport } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/stdio.js`);
const { chromium } = await import(`${SDK}/playwright-core/index.mjs`);
const env = { ...process.env, UPA_NODE_MODULES: SDK, UPA_SHARED_DIR: path.join(TMP, 'shared'), DOWNLOAD_DIR: path.join(TMP, 'downloads'), UPA_API: `http://127.0.0.1:${fakeAgent.address().port}`, UPA_TOKEN: 't' };
for (const k of ['LOCATE_URL', 'UPA_SERVICE_VISION_URL', 'UPA_SERVICE_VISION_LIST', 'UPA_HOME', 'KRIYA_BROWSER_POPUP_TABS']) delete env[k];
const client = new Client({ name: 'popuptabs-test', version: '1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(DIR, 'mcp.mjs')], env, stderr: 'inherit' }));
const call = async (name, args = {}) => (await client.callTool({ name, arguments: args })).content.map((x) => x.text).join('\n');

const { freePort } = await import('../../../test/harness.ts');
const PORT = await freePort();
const srv = spawn(process.execPath, [path.join(DIR, 'server.mjs')], { env: { ...env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => srv.stdout.once('data', r));
const app = `http://127.0.0.1:${PORT}`;
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { if ((v = await fn())) return v; await sleep(150); } return v; };

const viewer = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const views = {};
try {
  let r = await call('browser_open', { url: `${base}/parent` });
  check(/Checkout/.test(r), 'opened the checkout page', r);
  r = await call('browser_show', {});
  check(/shown on the canvas \(item item-1/.test(r), 'the live view is on the canvas', r);
  for (const scheme of ['light', 'dark']) {
    const ctx = await viewer.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: scheme });
    views[scheme] = await ctx.newPage();
    await views[scheme].goto(`${app}/?session=main`);
    await views[scheme].waitForFunction(() => document.getElementById('img').src.startsWith('data:image/jpeg'), null, { timeout: 15000 });
  }
  const v = views.light;

  // 1. Off by default (a fresh install and an upgrade from 0.4.13 alike): the switch shows off; a pop-up opens no canvas tab.
  check((await (await fetch(`${app}/api/popuptabs?session=main`)).json()).on === false, 'off by default (GET api/popuptabs)');
  await v.locator('#opts').click();
  check(await v.locator('#optsmenu').isVisible(), '⚙ opens the browser settings');
  check((await v.locator('#popuptabs').isChecked()) === false, 'the switch shows off');
  for (const scheme of ['light', 'dark']) {
    if (scheme === 'dark') await views.dark.locator('#opts').click();
    await views[scheme].screenshot({ path: path.join(SHOTS, `br3-setting-off-${scheme}.png`) });
  }
  r = await call('browser_act', { instruction: 'click Read the terms', grounding: 'dom' });
  check(/(opened|on) pop-up "Terms of sale"/.test(r), 'off: the new tab is followed as in BR2', r);
  await sleep(400);
  check(canvas('canvas_open_tool').length === 1, 'off: no canvas tab for it (only the live view\'s own)', JSON.stringify(calls));
  // Back to the page (the strip's pick), the new tab closed.
  await fetch(`${app}/api/tab?session=main`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: B.getSession('main').openers?.[0] ?? '' }) });
  const terms = (await B.pages()).find((t) => /\/terms$/.test(t.url));
  if (terms) await (await B.browserCdp()).send('Target.closeTarget', { targetId: terms.id });
  await until(async () => /Checkout/.test(await call('browser_read', {})));

  // 2. The user turns it on in the live view.
  await v.locator('#popuptabs').click();
  check(!!(await until(async () => (await (await fetch(`${app}/api/popuptabs?session=main`)).json()).on === true)), 'the switch turns it on (state/popuptabs.json)');
  check(!!(await until(() => views.dark.locator('#popuptabs').isChecked())), 'the other open view shows it on too');
  await sleep(1500); // a watch tick or two later: still on (no stale update flips it back)
  check((await v.locator('#popuptabs').isChecked()) && (await views.dark.locator('#popuptabs').isChecked()), 'and stays on');
  for (const scheme of ['light', 'dark']) await views[scheme].screenshot({ path: path.join(SHOTS, `br3-setting-on-${scheme}.png`) });
  await v.keyboard.press('Escape');
  check(await v.locator('#optsmenu').isHidden(), 'Esc closes the menu');
  await views.dark.keyboard.press('Escape');

  // 3. On: the assistant opens a pop-up; it gets its own canvas tab, pinned to it.
  r = await call('browser_act', { instruction: 'click Sign in with Example', grounding: 'dom' });
  check(/(opened|on) pop-up "Sign in with Example"/.test(r), 'the assistant\'s click opens the sign-in pop-up', r);
  const opened = await until(async () => canvas('canvas_open_tool').find((a) => a.state?.popup));
  check(!!opened && opened.tool === 'web-browser' && opened.title === 'Pop-up · Sign in with Example' && opened.state.session === 'main' && opened.focus === true, 'canvas_open_tool: "Pop-up · Sign in with Example", {session, tab, popup}, in front', JSON.stringify(opened));
  const popupId = opened?.state?.tab;
  check(!!popupId && B.getSession('main').popupItems?.[popupId] === 'item-2', 'the session remembers the pop-up\'s canvas tab', JSON.stringify(B.getSession('main')));
  const pinned = {};
  for (const scheme of ['light', 'dark']) {
    const ctx = await viewer.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: scheme });
    pinned[scheme] = await ctx.newPage();
    await pinned[scheme].goto(`${app}/?session=main&tab=${popupId}`);
    await pinned[scheme].waitForFunction(() => document.getElementById('img').src.startsWith('data:image/jpeg'), null, { timeout: 15000 });
  }
  const p = pinned.light;
  check(await p.locator('#pinbar').isVisible(), 'the pop-up\'s view says it is a pop-up of session main');
  check((await p.locator('#tabs').count()) === 0, 'and has no tab strip');
  check(!!(await until(async () => /\/signin$/.test(await p.locator('#url').inputValue()))), 'it streams the pop-up', await p.locator('#url').inputValue());
  check(!!(await until(async () => /Sign in with Example · Pop-up · main/.test(await p.title()))), 'its title says pop-up', await p.title());
  await sleep(600);
  for (const scheme of ['light', 'dark']) await pinned[scheme].screenshot({ path: path.join(SHOTS, `br3-popup-tab-${scheme}.png`) });
  // Once per pop-up: another verb on it opens no second tab.
  await call('browser_read', {});
  check(canvas('canvas_open_tool').filter((a) => a.state?.popup).length === 1, 'one canvas tab per pop-up');

  // 4. The pop-up closes itself: its canvas tab is closed, a view still open on it says so.
  r = await call('browser_act', { instruction: 'click Allow', grounding: 'dom' });
  check(/pop-up closed, back on "Checkout"/.test(r), 'the pop-up closes: back on the checkout page', r);
  check(!!(await until(async () => canvas('canvas_close').some((a) => a.item_id === 'item-2'))), 'its canvas tab is closed (canvas_close item-2)', JSON.stringify(canvas('canvas_close')));
  check(!B.getSession('main').popupItems?.[popupId], 'and forgotten');
  check(!!(await until(async () => /This pop-up closed/.test(await p.locator('#over').textContent()))), 'a view still open on it says the pop-up closed');

  // 5. Off again: no more canvas tabs.
  await fetch(`${app}/api/popuptabs?session=main`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on: false }) });
  const before = canvas('canvas_open_tool').length;
  r = await call('browser_act', { instruction: 'click Sign in with Example', grounding: 'dom' });
  await sleep(500);
  check(canvas('canvas_open_tool').length === before, 'switched off: a pop-up opens no canvas tab', JSON.stringify(calls.slice(-4)));
  check(!!(await until(() => v.locator('#tabs').isVisible())), 'it shows in the view\'s tab strip (BR2)');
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
