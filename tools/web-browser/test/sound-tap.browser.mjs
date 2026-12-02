// browser_audio (item 55) end to end: the install's "Stream audio to the live view" is OFF; the master's page plays
// a 440 Hz tone; a live view is open on an Android phone (a browser that only starts sound after a tap: PHONE_RULE).
//   1. browser_audio({on: true, volume: 60}) → "sound on; waiting for a tap on Android phone", and the live view shows
//      the big "Tap to hear" button (screenshots: phone, light and dark);
//   2. a tap → the AudioContext runs, the tone is decoded (audio stats move: frames, level, 440 Hz), the button goes,
//      the speaker shows on at volume 60; browser_audio again → "playing";
//   3. browser_audio({on: false}) → "sound off": the live view stops, nothing is encoded, the stream is refused again;
//   4. a viewer that may play without a gesture (as the Kriya Android app's WebView with
//      setMediaPlaybackRequiresUserGesture(false)): browser_audio → "playing" at once, no button.
// Needs PulseAudio and ffmpeg (the agent image has them; skipped elsewhere) and Chromium.
//   node tools/web-browser/test/sound-tap.browser.mjs [screenshot-dir]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { freePort } from '../../../test/harness.ts';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(DIR, '..', '..');
const SHOTS = path.resolve(process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), 'wb-sound-shots-')));
fs.mkdirSync(SHOTS, { recursive: true });

function findChromium() {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  for (const root of [path.join(os.homedir(), '.cache', 'ms-playwright'), '/opt/ms-playwright']) {
    if (!fs.existsSync(root)) continue;
    for (const d of fs.readdirSync(root).filter((x) => /^chromium-\d{1,5}$/.test(x)).sort((a, b) => b.split('-')[1] - a.split('-')[1])) {
      for (const sub of ['chrome-linux-arm64/chrome', 'chrome-linux64/chrome', 'chrome-linux/chrome']) if (fs.existsSync(path.join(root, d, sub))) return path.join(root, d, sub);
    }
  }
  return null;
}
const has = (bin) => { try { execFileSync('sh', ['-c', `command -v ${bin}`], { stdio: 'ignore' }); return true; } catch { return false; } };
const CHROME = findChromium();
const NM = [process.env.UPA_NODE_MODULES, path.join(REPO, 'node_modules'), '/opt/upa/node_modules'].find((d) => d && fs.existsSync(path.join(d, 'playwright-core')) && fs.existsSync(path.join(d, '@modelcontextprotocol')));
const SKIP = !CHROME ? 'no Chromium: set CHROMIUM_PATH' : !NM ? 'no node_modules with playwright-core and the MCP SDK'
  : !(has('pulseaudio') && has('pactl') && has('ffmpeg')) ? 'no PulseAudio/ffmpeg here (the agent image has them)' : false;

const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const ANDROID_APP = 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36';
// A phone's rule for sound: no AudioContext runs before the user taps the page. Playwright's Chromium grants user
// activation to its pages whatever --autoplay-policy says (navigator.userActivation.hasBeenActive is true from the
// start; a plain headless Chromium keeps such a context suspended), so the phone's page gets the rule from this
// script: contexts made before a real (trusted) tap stay suspended, and userActivation says whether one happened.
const PHONE_RULE = `(() => {
  let tapped = false;
  for (const t of ['pointerdown', 'touchend', 'click', 'keydown']) addEventListener(t, (e) => { if (e.isTrusted) tapped = true; }, true);
  Object.defineProperty(navigator, 'userActivation', { configurable: true, get: () => ({ hasBeenActive: tapped, isActive: tapped }) });
  const AC = window.AudioContext;
  const stateOf = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'state').get;
  window.AudioContext = class extends AC {
    constructor(...a) { super(...a); this.locked = !tapped; if (this.locked) super.suspend(); }
    get state() { return this.locked && !tapped ? 'suspended' : stateOf.call(this); }
    resume() { if (!tapped) return Promise.resolve(); this.locked = false; return super.resume(); }
  };
})();`;
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-sound-tap-'));
const site = http.createServer((q, r) => {
  r.writeHead(200, { 'content-type': 'text/html' });
  r.end(`<!doctype html><title>Tone</title><button id="b" style="position:fixed;inset:0;width:100%;height:100%;font:32px sans-serif">play</button><script>
    document.getElementById('b').onclick = () => { const a = new AudioContext(); const o = a.createOscillator(); o.frequency.value = 440; const g = a.createGain(); g.gain.value = 0.5; o.connect(g).connect(a.destination); o.start(); document.title = 'playing'; };</script>`);
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${site.address().port}/`;

// A snippet against lib/browser.mjs in its own process, on this test's state.
function child(code) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', `const B = await import(${JSON.stringify(path.join(DIR, 'lib', 'browser.mjs'))});\n${code}`], {
      env: { ...process.env, CHROMIUM_PATH: CHROME, WEB_BROWSER_STATE: state, DOWNLOAD_DIR: path.join(state, 'downloads'), KRIYA_BROWSER_AUDIO: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('exit', (c) => (c === 0 ? resolve(out.trim()) : reject(new Error(`child exit ${c}: ${err.slice(-1500)}`))));
  });
}
after(async () => {
  await child('await B.stopBrowser(); try { process.kill(Number((await import("node:fs")).readFileSync(B.STATE + "/guard.pid", "utf8"))); } catch {}').catch(() => {});
  try { execFileSync('pkill', ['-f', '--', `--user-data-dir=${path.join(state, 'profile')}`]); } catch {}
  try { execFileSync('pkill', ['-f', `pulseaudio.*${state}`]); } catch {}
  site.close();
});

test('browser_audio: the overlay, one tap starts the sound, on:false stops it; a gesture-free viewer plays at once', { skip: SKIP }, async () => {
  const port = await freePort();
  // The install's setting is off: KRIYA_BROWSER_AUDIO=0 (no launchpad here).
  const env = { ...process.env, UPA_API: '', UPA_TOKEN: '', UPA_NODE_MODULES: NM, CHROMIUM_PATH: CHROME, WEB_BROWSER_STATE: state, DOWNLOAD_DIR: path.join(state, 'downloads'), KRIYA_BROWSER_AUDIO: '0', PORT: String(port) };
  const srv = spawn(process.execPath, [path.join(DIR, 'server.mjs')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => srv.stdout.once('data', r));
  const { Client } = await import(`${NM}/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
  const { StdioClientTransport } = await import(`${NM}/@modelcontextprotocol/sdk/dist/esm/client/stdio.js`);
  const client = new Client({ name: 'sound-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(DIR, 'mcp.mjs')], env, stderr: 'inherit' }));
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const s = r.content.map((c) => c.text).join('\n');
    console.log(`> ${name} ${JSON.stringify(args)}\n${s}`);
    return s;
  };
  const status = async () => (await (await fetch(`http://127.0.0.1:${port}/api/status?session=main`)).json()).audio;
  const { chromium } = await import(`${NM}/playwright-core/index.mjs`);
  // The phone: sound only after a gesture, as in any mobile browser.
  const phone = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  // The Kriya app's WebView with setMediaPlaybackRequiresUserGesture(false).
  const app = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  let page;
  try {
    // The master's page plays a tone (clicked: the agent's own browser).
    assert.match(await call('browser_open', { url: SITE }), /^opened → /);
    assert.equal(await child('const t = new B.Tab("main"); await t.attach(); await t.mouse(200, 200); await B.sleep(500); console.log(await t.js("document.title")); process.exit(0);'), 'playing');

    const ctx = await phone.newContext({ viewport: { width: 390, height: 760 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: ANDROID, colorScheme: 'light' });
    await ctx.addInitScript(PHONE_RULE);
    page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${port}/?session=main`);
    await page.waitForFunction(() => document.getElementById('sess').textContent === 'main');
    await page.waitForTimeout(800);
    assert.equal(await page.isVisible('#audio'), false, 'sound off in the settings: no speaker');
    assert.equal(await page.isVisible('#taptohear'), false);

    // 1. on: the live view asks for a tap.
    assert.equal(await call('browser_audio', { on: true, volume: 60 }), 'sound on; waiting for a tap on Android phone');
    await page.waitForSelector('#taptohear', { state: 'visible', timeout: 5000 });
    assert.match(await page.textContent('#taptohear'), /Tap to hear/);
    assert.equal((await page.evaluate(() => window.__audioStats())).on, false, 'nothing plays before the tap');
    const box = await page.locator('#taptohear').boundingBox();
    assert.ok(box.width >= 200 && box.height >= 56, `a big target: ${box.width}×${box.height}`);
    await page.screenshot({ path: path.join(SHOTS, 'sound-tap-phone-light.png') });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.screenshot({ path: path.join(SHOTS, 'sound-tap-phone-dark.png') });
    await page.emulateMedia({ colorScheme: 'light' });

    // 2. one tap: the AudioContext starts and the tone arrives.
    await page.tap('#taptohear');
    await page.waitForFunction(() => { const s = window.__audioStats(); return s.state === 'running' && s.frames > 50; }, null, { timeout: 20000 });
    await page.waitForTimeout(1000);
    const heard = await page.evaluate(() => window.__audioStats());
    console.log(`stats after the tap: ${JSON.stringify(heard)}`);
    assert.ok(heard.rms > 0.05, `the tone is heard: rms ${heard.rms}`);
    assert.ok(Math.abs(heard.freq - 440) < 40, `at 440 Hz: ${heard.freq}`);
    assert.equal(await page.isVisible('#taptohear'), false, 'the button went away');
    assert.equal(await page.getAttribute('#spk', 'aria-pressed'), 'true');
    assert.equal(await page.inputValue('#vol'), '60');
    assert.equal((await status()).encoding, true);
    assert.equal(await call('browser_audio', { on: true }), 'playing');
    assert.equal(await page.inputValue('#vol'), '60', 'no volume given: kept');
    const later = await page.evaluate(() => window.__audioStats().frames);
    assert.ok(later > heard.frames, 'the stats keep moving');
    await page.screenshot({ path: path.join(SHOTS, 'sound-playing-phone-light.png') });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.screenshot({ path: path.join(SHOTS, 'sound-playing-phone-dark.png') });

    // 3. off: muted and stopped; the install's setting (off) applies again.
    assert.equal(await call('browser_audio', { on: false }), 'sound off');
    await page.waitForFunction(() => window.__audioStats().on === false, null, { timeout: 5000 });
    await page.waitForTimeout(800);
    assert.deepEqual({ listeners: (await status()).listeners, encoding: (await status()).encoding }, { listeners: 0, encoding: false }, 'nothing is encoded');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/audio?session=main`)).status, 403);
    assert.equal(await page.isVisible('#taptohear'), false);
    assert.equal(await page.isVisible('#audio'), false);
    await ctx.close();

    // 4. a viewer that may play without a gesture: no button, "playing".
    const actx = await app.newContext({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true, userAgent: ANDROID_APP });
    const apage = await actx.newPage();
    await apage.goto(`http://127.0.0.1:${port}/?session=main`);
    await apage.waitForFunction(() => document.getElementById('sess').textContent === 'main');
    await apage.waitForTimeout(800);
    assert.equal(await call('browser_audio', { on: true }), 'playing');
    await apage.waitForFunction(() => window.__audioStats().frames > 20, null, { timeout: 20000 });
    assert.equal(await apage.isVisible('#taptohear'), false);
    assert.equal(await call('browser_audio', { on: false }), 'sound off');
    await apage.waitForFunction(() => window.__audioStats().on === false, null, { timeout: 5000 });
    await actx.close();
  } catch (e) {
    await page?.screenshot({ path: path.join(SHOTS, 'sound-FAILURE.png') }).catch(() => {});
    throw e;
  } finally {
    await client.close().catch(() => {});
    srv.kill();
    await phone.close();
    await app.close();
  }
  console.log(`screenshots: ${SHOTS}`);
});
