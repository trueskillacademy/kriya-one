// Browser test of the live view's grounding dropdown (server.mjs + app/): the canvas backend on a throwaway state
// folder and its own headless Chromium, two fake vision services from the agent server (UPA_SERVICE_VISION_LIST: a
// Holo-like one with a zoom pass, the default, and a LocateAnything-like one), and a second Chromium viewing the page.
//   node tools/web-browser/test/grounding.browser.mjs [screenshot-dir]      (CHROMIUM_PATH or ~/.cache/ms-playwright)
// The dropdown lists Holo · Holo + zoom · LocateAnything · DOM only with the default chosen; switching posts to the
// backend, persists in state/grounding.json (what the MCP servers read on every call: no restart), survives a reload,
// is per session, turns the pill amber for DOM only and for an unreachable model. Screenshots of the header with the
// list open in light and dark (headless Chromium paints no native popup: the test shows the list as a listbox).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { freePort } from '../../../test/harness.ts';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.resolve(process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), 'wb-grounding-shots-')));
fs.mkdirSync(SHOTS, { recursive: true });
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-grounding-browser-'));
process.env.WEB_BROWSER_STATE = STATE;
const log = (...a) => console.log('·', ...a);

function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  for (const dir of [path.join(os.homedir(), '.cache/ms-playwright'), '/opt/ms-playwright']) {
    if (!fs.existsSync(dir)) continue;
    for (const d of fs.readdirSync(dir).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
      for (const sub of ['chrome-linux-arm64/chrome', 'chrome-linux64/chrome', 'chrome-linux/chrome']) if (fs.existsSync(path.join(dir, d, sub))) return path.join(dir, d, sub);
    }
  }
  return null;
}
const CHROME = findChromium();
if (!CHROME) {
  console.log('skip: no Chromium (set CHROMIUM_PATH)');
  process.exit(0);
}

// ---- two fake vision services ----
const fake = (zoom) => http.createServer((req, res) => {
  req.resume();
  const send = (v) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
  if (req.url === '/health') return send({ status: 'ok' });
  if (req.url === '/v1/tasks') return send({ tasks: [{ id: 'gui' }], ...(zoom ? { options: { zoom: 'bool' } } : {}) });
  res.writeHead(404).end();
});
const holo = fake(true), la = fake(false);
for (const s of [holo, la]) await new Promise((r) => s.listen(0, '127.0.0.1', r));
const dead = http.createServer().listen(0, '127.0.0.1');
await new Promise((r) => dead.once('listening', r));
const DEAD = dead.address().port;
dead.close();
const site = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Example shop</title><body style="font:16px sans-serif;margin:40px"><h1>Example shop</h1><p>Find the blue Sign in button.</p><button style="background:#2563eb;color:#fff;border:0;padding:10px 18px;border-radius:6px">Sign in</button></body>'));
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${site.address().port}/`;
const LIST = [
  { id: 'vision', label: 'Holo (vision grounding)', url: `http://127.0.0.1:${holo.address().port}`, default: true },
  { id: 'locateanything', label: 'LocateAnything', url: `http://127.0.0.1:${la.address().port}` },
  { id: 'gone', label: 'Spare model', url: `http://127.0.0.1:${DEAD}` },
];

// ---- the canvas backend ----
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, PORT: String(PORT), WEB_BROWSER_STATE: STATE, CHROMIUM_PATH: CHROME, UPA_SERVICE_VISION_LIST: JSON.stringify(LIST), UPA_SERVICE_VISION_URL: LIST[0].url };
for (const k of ['LOCATE_URL', 'LOCATE_TOKEN', 'UPA_API', 'UPA_TOKEN']) delete env[k];
const app = spawn(process.execPath, [path.join(DIR, 'server.mjs')], { env, cwd: DIR, stdio: ['ignore', 'pipe', 'pipe'] });
let appLog = '';
app.stdout.on('data', (d) => (appLog += d));
app.stderr.on('data', (d) => (appLog += d));
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(`${BASE}/index.html`)).ok) break; } catch {}
  await new Promise((r) => setTimeout(r, 100));
}

const saved = () => JSON.parse(fs.readFileSync(path.join(STATE, 'grounding.json'), 'utf8'));
let browser, page;
try {
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const errors = [];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/?session=main`);
  const sel = page.locator('#ground');
  const wrap = page.locator('#groundwrap');
  await page.waitForFunction(() => document.querySelectorAll('#ground option').length >= 4);
  const opts = await sel.locator('option').evaluateAll((os) => os.map((o) => [o.value, o.textContent]));
  assert.deepEqual(opts, [['vision', 'Holo'], ['vision+zoom', 'Holo + zoom'], ['locateanything', 'LocateAnything'], ['gone', 'Spare model'], ['dom', 'DOM only']]);
  assert.equal(await sel.inputValue(), 'vision', 'nothing chosen yet: the default service');
  await page.waitForFunction(() => document.getElementById('groundwrap').classList.contains('la'));
  log('the dropdown lists the services, "+ zoom" where offered, DOM only; the default is chosen ✓');

  // Holo + zoom: posted, persisted for the session and as the agent's default, reported by the backend.
  await sel.selectOption('vision+zoom');
  await page.waitForFunction(() => document.getElementById('groundwrap').dataset.choice === 'vision+zoom');
  assert.deepEqual([saved().sessions.main, saved().default], ['vision+zoom', 'vision+zoom']);
  let st = await (await fetch(`${BASE}/api/status?session=main`)).json();
  assert.deepEqual([st.grounding.choice, st.grounding.name, st.grounding.reachable], ['vision+zoom', 'Holo + zoom', true]);
  assert.match(await page.locator('#action').innerText(), /Grounding: Holo \+ zoom/);
  log('switch to Holo + zoom: saved in state/grounding.json, /api/status says so ✓');

  // The screenshots: the header with the list open, light and dark.
  const shoot = async (name) => {
    // The closed pill as it is, and under it a copy of the open list (the native popup isn't in a screenshot).
    await page.evaluate(() => {
      const sel = document.getElementById('ground');
      const r = sel.parentElement.getBoundingClientRect();
      const list = document.createElement('div');
      list.id = 'shot-list';
      Object.assign(list.style, { position: 'fixed', top: `${r.bottom + 4}px`, left: `${r.left}px`, minWidth: `${r.width}px`, zIndex: 9, padding: '4px 0', borderRadius: '8px', background: 'var(--ts-surface)', color: 'var(--ts-text)', boxShadow: 'var(--ts-shadow-3)', border: '1px solid var(--ts-border)', font: '500 13px var(--ts-font-sans)' });
      for (const o of sel.options) {
        const row = document.createElement('div');
        row.textContent = (o.selected ? '✓ ' : '\u2003') + o.textContent;
        Object.assign(row.style, { padding: '5px 14px 5px 10px', whiteSpace: 'nowrap', ...(o.selected ? { background: 'color-mix(in srgb, var(--ts-focus) 22%, transparent)', fontWeight: '600' } : {}) });
        list.append(row);
      }
      document.body.append(list);
    });
    const f = path.join(SHOTS, `grounding-switch-${name}.png`);
    await page.screenshot({ path: f, clip: { x: 0, y: 0, width: 1280, height: 260 } });
    await page.evaluate(() => document.getElementById('shot-list').remove());
    log(`screenshot ${f}`);
  };
  // Something in the live view: a small local page, opened from the URL bar.
  await page.waitForFunction(() => document.getElementById('img').naturalWidth > 0, null, { timeout: 20000 }); // attached
  await fetch(`${BASE}/api/input?session=main`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ t: 'nav', url: SITE }) });
  await page.waitForFunction(() => /Example shop/.test(document.getElementById('url').title), null, { timeout: 20000 });
  await page.waitForTimeout(500);
  await shoot('light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await shoot('dark');
  await page.emulateMedia({ colorScheme: 'light' });

  // A reload keeps it (it is the backend's, not the page's).
  await page.reload();
  await page.waitForFunction(() => document.getElementById('ground').value === 'vision+zoom');
  log('survives a reload ✓');

  // Per session: a worker's view switches on its own; main keeps Holo + zoom.
  const w = await ctx.newPage();
  await w.goto(`${BASE}/?session=w-a`);
  await w.waitForFunction(() => document.getElementById('ground').value === 'vision+zoom'); // a session that never chose: the agent's last choice
  await w.locator('#ground').selectOption('locateanything');
  await w.waitForFunction(() => document.getElementById('groundwrap').dataset.choice === 'locateanything');
  assert.equal(saved().sessions['w-a'], 'locateanything');
  assert.equal(saved().sessions.main, 'vision+zoom');
  st = await (await fetch(`${BASE}/api/grounding?session=main`)).json();
  assert.equal(st.choice, 'vision+zoom');
  await w.close();
  log('per session ✓');

  // DOM only: amber; an unreachable model: amber with a tooltip that says so.
  await sel.selectOption('dom');
  await page.waitForFunction(() => document.getElementById('groundwrap').className === 'gsel dom');
  assert.match(await wrap.getAttribute('title'), /DOM only/);
  await sel.selectOption('gone');
  await page.waitForFunction(() => document.getElementById('groundwrap').dataset.choice === 'gone');
  assert.equal(await wrap.getAttribute('class'), 'gsel dom');
  assert.match(await wrap.getAttribute('title'), /unreachable/);
  log('DOM only and an unreachable model show amber ✓');

  // A choice nobody offers is refused by the backend.
  const bad = await fetch(`${BASE}/api/grounding?session=main`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ choice: 'locateanything+zoom' }) });
  assert.equal(bad.status, 400);
  assert.equal(saved().sessions.main, 'gone');

  // Phone width: the label goes, the dropdown stays.
  await page.setViewportSize({ width: 390, height: 800 });
  assert.ok(await sel.isVisible());
  assert.equal(await page.locator('#groundwrap .glabel').isVisible(), false);
  log('phone width ✓');

  assert.deepEqual(errors, [], `page errors: ${errors.join('; ')}`);
  console.log(`\nok: grounding dropdown browser test passed. Screenshots in ${SHOTS}`);
} catch (e) {
  console.error(appLog.slice(-3000));
  await page?.screenshot({ path: path.join(SHOTS, 'grounding-FAILURE.png') }).catch(() => {});
  throw e;
} finally {
  await browser?.close();
  app.kill();
  // The backend started the tool's own Chromium for the live view: stop it (same state folder).
  const { stopBrowser } = await import('../lib/browser.mjs');
  await stopBrowser().catch(() => {});
  holo.close();
  la.close();
  site.close();
  fs.rmSync(STATE, { recursive: true, force: true });
}
