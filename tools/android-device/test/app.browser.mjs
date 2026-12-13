// Headless Chromium test of the canvas app the way Kriya serves it (item 56): the panel page frames the app in a
// sandboxed iframe on the canvas origin (another port, opaque origin, under /_c/<token>/, the real
// server/canvasorigin.ts: token, scope, CORS preflight, the sandbox CSP), which proxies to server.mjs, whose phone is
// the fake adbd replaying a real H.264 recording from the Cuttlefish (test/fixtures/settings-480.h264pk).
// Checks: WebCodecs decodes the stream inside the sandboxed frame; no console errors; "Take control" then a tap and a
// drag reach the phone as scrcpy touch messages at the right place, the Android buttons as key events, typing as
// text; the assistant's marker shows; a stopped phone shows "Start the phone", which calls the host helper; no
// sideways scroll on a phone; light and dark screenshots.
// Usage: node test/app.browser.mjs [out-dir]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fakeAdbd } from './fake-adbd.mjs';

const DIR = path.resolve(import.meta.dirname, '..');
const REPO = path.resolve(DIR, '../..');
const { chromium } = await import(`${REPO}/node_modules/playwright-core/index.mjs`);
const canvasOrigin = await import(`${REPO}/server/canvasorigin.ts`);
const OUT = process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), 'android-app-'));
fs.mkdirSync(OUT, { recursive: true });

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); if (!ok) failed++; };
const { freePort } = await import('../../../test/harness.ts'); // reserved for this process (parallel-safe)
const until = async (fn, ms = 10000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };

// ---------------------------------------------------------------- the recorded stream as the fake phone's video
const rec = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'settings-480.h264pk'));
const packets = [];
for (let o = 0; o < rec.length;) { const flags = rec[o], n = rec.readUInt32BE(o + 1); packets.push({ config: !!(flags & 1), key: !!(flags & 2), pts: packets.length * 50000, data: rec.subarray(o + 5, o + 5 + n) }); o += 5 + n; }
const phone = await fakeAdbd({ auth: false, video: { w: 270, h: 480, packets, intervalMs: 40, loop: true }, onCommand: (cmd) => (cmd === 'wm size' ? 'Physical size: 270x480\n' : '') });

let helperState = 'running';
const helperCalls = [];
const helper = http.createServer((req, res) => {
  helperCalls.push(req.url);
  if (req.url === '/start') helperState = 'running';
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ state: helperState, booted: true, android: '17' }));
});
const helperPort = await new Promise((r) => helper.listen(0, '127.0.0.1', () => r(helper.address().port)));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'android-app-state-'));
const appPort = await freePort();
const app = spawn('node', [path.join(DIR, 'server.mjs')], {
  env: { ...process.env, PORT: String(appPort), ANDROID_ADB: `127.0.0.1:${phone.port}`, ANDROID_HELPER_URL: `http://127.0.0.1:${helperPort}`, ANDROID_HELPER_TOKEN: 'x', ANDROID_DEVICE_STATE: tmp, ANDROID_MIRROR_IDLE_MS: '1000', UPA_SERVICE_VISION_LIST: '' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
let appLog = '';
app.stdout.on('data', (d) => (appLog += d));
await until(() => /android-device app on/.test(appLog));

// ---------------------------------------------------------------- the panel and the canvas origin (item 56)
const token = canvasOrigin.mint({ kind: 'tool', slug: 'android-device', item: 'it-1' }, { uid: 'u1' });
const canvasPort = await freePort();
const canvasSrv = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const entered = await canvasOrigin.enter(req, res, url, 'canvas');
  if (entered === 'done') return;
  if (url.pathname === '/_upa/bridge.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end('window.UPA = { setState: async () => {} };'); }
  // The self-hosted fonts (server/http.ts /_upa/fonts/), as the server serves them under a token too.
  const font = /^(?:\/_c\/[\w-]+)?\/_upa\/fonts\/([\w.-]+)$/.exec(url.pathname);
  if (font) { res.writeHead(200, { 'content-type': font[1].endsWith('.css') ? 'text/css' : 'font/woff2', 'access-control-allow-origin': '*' }); return res.end(fs.readFileSync(path.join(REPO, 'web', 'fonts', font[1]))); }
  if (!entered || 'error' in entered) { res.writeHead(entered?.error ?? 404); return res.end(entered?.message ?? 'not found'); }
  const m = /^\/tools\/android-device\/app(\/.*)$/.exec(entered.rest);
  if (!m) { res.writeHead(404); return res.end(); }
  // as server/apps.ts proxy(): stream the backend's answer through, with the sandbox CSP on documents
  const up = http.request({ host: '127.0.0.1', port: appPort, method: req.method, path: m[1], headers: { ...req.headers, host: `127.0.0.1:${appPort}` } }, (r) => {
    const h = { ...r.headers };
    if (/^text\/html/.test(h['content-type'] ?? '')) h['content-security-policy'] = canvasOrigin.SANDBOX_CSP;
    res.writeHead(r.statusCode, h);
    r.pipe(res);
  });
  up.on('error', () => { res.writeHead(502); res.end(); });
  req.pipe(up);
});
await new Promise((r) => canvasSrv.listen(canvasPort, '127.0.0.1', r));
const panelPort = await freePort();
const frameUrl = `http://127.0.0.1:${canvasPort}/_c/${token}/tools/android-device/app/?item=it-1`;
const panel = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style><iframe id="f" sandbox="${canvasOrigin.SANDBOX}" allow="autoplay" src="${frameUrl}"></iframe>`);
});
await new Promise((r) => panel.listen(panelPort, '127.0.0.1', r));

// ---------------------------------------------------------------- the browser
const exe = (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH) && process.env.CHROMIUM_PATH) || fs.readdirSync(path.join(os.homedir(), '.cache/ms-playwright')).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => a.split('-')[1] - b.split('-')[1])
  .flatMap((d) => ['chrome-linux-arm64/chrome', 'chrome-linux64/chrome', 'chrome-linux/chrome'].map((sub) => path.join(os.homedir(), '.cache/ms-playwright', d, sub))).filter((f) => fs.existsSync(f)).at(-1);
const browser = await chromium.launch({ executablePath: exe });

async function open(scheme, viewport = { width: 1100, height: 860 }) {
  const ctx = await browser.newContext({ viewport, colorScheme: scheme, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  const noise = (t) => /fonts\.(googleapis|gstatic)|ERR_NETWORK_CHANGED/.test(t);
  page.on('console', (m) => m.type() === 'error' && !noise(m.text()) && !noise(m.location()?.url ?? '') && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('requestfailed', (q) => !noise(q.url()) && !/api\/(video|audio)/.test(q.url()) && errors.push(`requestfailed ${q.url()} ${q.failure()?.errorText}`));
  await page.goto(`http://127.0.0.1:${panelPort}/`);
  const frame = page.frameLocator('#f');
  const f = await (await page.$('#f')).contentFrame();
  return { ctx, page, frame, f, errors };
}

const { ctx, page, frame, f, errors } = await open('light');
check(await f.evaluate(() => origin === 'null' && isSecureContext && 'VideoDecoder' in window), 'the app runs in an opaque origin (the canvas origin\'s sandbox) and still has WebCodecs');
check(await until(() => f.evaluate(() => window.__stats().decoded >= 10), 15000), `the recorded Cuttlefish H.264 decodes in the frame (${JSON.stringify(await f.evaluate(() => window.__stats()))})`);
const st = await f.evaluate(() => window.__stats());
check(st.mode === 'video' && st.w === 270 && st.h === 480 && st.codec?.startsWith('avc1.') && st.errors === 0, `video mode ${st.w}x${st.h} ${st.codec}, no decoder errors`);

// Input: nothing reaches the phone until "Take control".
phone.controls.length = 0;
const box = await frame.locator('#screen').boundingBox();
await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
await new Promise((r) => setTimeout(r, 300));
check(phone.controls.length === 0, 'a click without control does nothing on the phone');
await frame.locator('#ctl').click();
check(await frame.locator('#ctl').textContent() === 'Hand back', '"Take control" → "Hand back"');
check(JSON.parse(fs.readFileSync(path.join(tmp, 'control.json'), 'utf8')).on === true, 'the control state reaches the backend (the MCP results say the user has control)');
await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.75);
await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.8);
await page.mouse.down();
await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.3, { steps: 6 });
await page.mouse.up();
await frame.locator('#kback').click();
await frame.locator('#stage').press('h');
await until(() => Buffer.concat(phone.controls).includes(Buffer.from([1, 0, 0, 0, 1, 0x68])), 3000); // the typed 'h' arrived last
const msgs = [];
const all = Buffer.concat(phone.controls);
for (let o = 0; o < all.length;) {
  const t = all[o];
  const n = t === 2 ? 32 : t === 0 ? 14 : t === 1 ? 5 + all.readUInt32BE(o + 1) : t === 3 ? 21 : 1;
  msgs.push(all.subarray(o, o + n));
  o += n;
}
const touches = msgs.filter((m) => m[0] === 2).map((m) => ({ a: m[1], x: m.readInt32BE(10), y: m.readInt32BE(14), w: m.readUInt16BE(18), h: m.readUInt16BE(20) }));
check(touches[0]?.a === 0 && Math.abs(touches[0].x - 67) <= 3 && Math.abs(touches[0].y - 360) <= 3 && touches[0].w === 270 && touches[0].h === 480, `a tap → touch DOWN at the right place in device pixels (${JSON.stringify(touches[0])})`);
check(touches[1]?.a === 1, 'then touch UP');
const drag = touches.slice(2);
check(drag[0]?.a === 0 && drag.filter((t) => t.a === 2).length >= 3 && drag.at(-1)?.a === 1 && drag.at(-1).y < drag[0].y - 150, `a drag → DOWN, MOVEs, UP upwards (${drag.length} touch messages)`);
const keys = msgs.filter((m) => m[0] === 0).map((m) => [m[1], m.readUInt32BE(2)]);
check(JSON.stringify(keys.slice(0, 2)) === '[[0,4],[1,4]]', `the Back button → KEYCODE_BACK down/up (${JSON.stringify(keys)})`);
check(msgs.some((m) => m[0] === 1 && m.subarray(5).toString() === 'h'), 'typing → INJECT_TEXT');

// The assistant's marker (the MCP server writes state/event.json).
fs.writeFileSync(path.join(tmp, 'event.json'), JSON.stringify({ kind: 'click', text: 'Network & internet', x: 0.4, y: 0.36, box: [0.05, 0.33, 0.8, 0.39], via: 'LocateAnything', at: Date.now() }));
check(await until(() => frame.locator('.mk.dot').count().then((n) => n > 0), 4000), 'the assistant\'s tap shows as a marker on the live view');
check(/Tapping.*Network & internet.*LocateAnything/.test(await frame.locator('#action').innerText()), 'and in the status line, with the grounding');
await page.screenshot({ path: path.join(OUT, 'android-device-light.png') });
check(errors.length === 0, `no console errors (${errors.join(' | ')})`);

// The phone goes away: the view says so and offers to start it; Start calls the host helper.
helperState = 'stopped';
phone.drop();
const savedPort = phone.port;
await phone.close();
check(await until(() => frame.locator('#power').isVisible(), 12000), `a stopped phone: "${await frame.locator('#overtext').textContent()}" with a Start button`);
await page.screenshot({ path: path.join(OUT, 'android-device-stopped.png') });
await frame.locator('#power').click();
check(await until(() => helperCalls.includes('/start'), 3000), 'Start → the host helper\'s /start');
await ctx.close();

// Dark, and a phone.
const phone2 = await fakeAdbd({ auth: false, video: { w: 270, h: 480, packets, intervalMs: 40, loop: true } });
void savedPort;
// The backend dials ANDROID_ADB; the second fake listens elsewhere, so start a second backend for the remaining views.
// The first backend gives its port back before the second takes it (EADDRINUSE on a busy machine, NAT-CI1).
if (app.exitCode === null && app.signalCode === null) await new Promise((r) => (app.once('exit', r), app.kill()));
const app2 = spawn('node', [path.join(DIR, 'server.mjs')], { env: { ...process.env, PORT: String(appPort), ANDROID_ADB: `127.0.0.1:${phone2.port}`, ANDROID_HELPER_URL: `http://127.0.0.1:${helperPort}`, ANDROID_HELPER_TOKEN: 'x', ANDROID_DEVICE_STATE: tmp, UPA_SERVICE_VISION_LIST: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
let log2 = '';
app2.stdout.on('data', (d) => (log2 += d));
await until(() => /android-device app on/.test(log2));
fs.writeFileSync(path.join(tmp, 'control.json'), JSON.stringify({ on: false, at: Date.now() }));
const dark = await open('dark');
check(await until(() => dark.f.evaluate(() => window.__stats().decoded >= 5), 15000), 'dark: the stream decodes');
await dark.page.waitForTimeout(500);
await dark.page.screenshot({ path: path.join(OUT, 'android-device-dark.png') });
check(dark.errors.length === 0, `dark: no console errors (${dark.errors.join(' | ')})`);
await dark.ctx.close();
const mob = await open('light', { width: 390, height: 844 });
check(await until(() => mob.f.evaluate(() => window.__stats().decoded >= 5), 15000), 'phone width: the stream decodes');
await mob.page.waitForTimeout(500);
const sw = await mob.f.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
check(sw[0] <= sw[1], `phone width: no sideways scroll (${sw})`);
await mob.page.screenshot({ path: path.join(OUT, 'android-device-phone.png') });
await mob.ctx.close();

await browser.close();
app2.kill();
for (const s of [helper, canvasSrv, panel]) s.close();
await phone2.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`screenshots in ${OUT}`);
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
