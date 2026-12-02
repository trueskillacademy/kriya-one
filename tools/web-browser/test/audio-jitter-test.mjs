// The live view's sound under a bad network (item 51): a page plays a 440 Hz tone in session "tone"; the live view
// is opened through a TCP proxy that delays everything the server sends (random 0–150 ms per chunk, order kept, as
// TCP would) and, once, stalls for 300 ms. A recorder put into the viewer page listens to what reaches the speaker
// (after the volume) and counts gaps (5 ms windows of silence once the tone has started) and clicks (sample-to-
// sample jumps a 440 Hz tone can't make). Expected: no gap and no click under the jitter; at most one gap, faded
// (no click), on the stall. Prints one JSON line ("audio-jitter: {...}") with the numbers.
// Needs PulseAudio, ffmpeg and Chromium (the agent image has them; skipped elsewhere).
//   node tools/web-browser/test/audio-jitter-test.mjs [out-dir]       AUDIO_JITTER_REPORT=1: print, don't assert
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { freePort } from '../../../test/harness.ts';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(DIR, '..', '..');
const OUT = path.resolve(process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), 'wb-jitter-')));
fs.mkdirSync(OUT, { recursive: true });
const REPORT = process.env.AUDIO_JITTER_REPORT === '1';
const JITTER_SECONDS = Number(process.env.AUDIO_JITTER_SECONDS) || 15;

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
const NM = [process.env.UPA_NODE_MODULES, path.join(REPO, 'node_modules'), '/opt/upa/node_modules'].find((d) => d && fs.existsSync(path.join(d, 'playwright-core')));
const SKIP = !CHROME ? 'no Chromium: set CHROMIUM_PATH' : !NM ? 'no node_modules with playwright-core'
  : !(has('pulseaudio') && has('pactl') && has('ffmpeg')) ? 'no PulseAudio/ffmpeg here (the agent image has them)' : false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- the network: a TCP proxy that delays what the server sends
// Each chunk from the server is held for a random 0..jitter ms, never overtaking the one before it (one TCP stream);
// stall(ms) holds everything sent from now until then. Upstream (the viewer's requests) passes at once.
function badNetwork(target) {
  const net_ = { jitter: 0, stallUntil: 0, chunks: 0 };
  const srv = net.createServer((client) => {
    const up = net.connect(target, '127.0.0.1');
    let release = 0, timer = null;
    const q = []; // [at, chunk], in order: one timer at a time, so nothing overtakes
    const pump = () => {
      timer = null;
      while (q.length && q[0][0] <= Date.now()) { const [, d] = q.shift(); if (!client.destroyed) client.write(d); }
      if (q.length) timer = setTimeout(pump, Math.max(1, q[0][0] - Date.now()));
    };
    client.on('data', (d) => up.write(d));
    up.on('data', (d) => {
      net_.chunks++;
      release = Math.max(release, Date.now() + Math.random() * net_.jitter, net_.stallUntil);
      q.push([release, d]);
      if (!timer) timer = setTimeout(pump, Math.max(0, release - Date.now()));
    });
    const end = () => { client.destroy(); up.destroy(); };
    client.on('close', end); up.on('close', end); client.on('error', end); up.on('error', end);
  });
  net_.listen = () => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
  net_.stall = (ms) => (net_.stallUntil = Date.now() + ms);
  net_.close = () => srv.close();
  return net_;
}

// ---------------------------------------------------------------- what reaches the speaker
// Put into the live view before its scripts: every GainNode the page makes (the volume) also feeds a recorder (an
// AudioWorklet, on the audio thread, so a busy page can't fool it), which measures 5 ms windows: silent ones after
// the tone started are gaps; a jump > 0.12 between two samples is a click. srcClicks: the same check on the decoded
// sound handed to the new player's worklet (MessagePort), i.e. glitches already in what was captured, before any
// buffering. ahead: how far ahead AudioBufferSourceNodes are started (the old player's latency).
const RECORDER = `(() => {
  const R = window.__rec = { started: false, windows: 0, gapWindows: 0, gaps: 0, clicks: 0, srcClicks: 0, ahead: [], log: [] };
  R.reset = () => { Object.assign(R, { windows: 0, gapWindows: 0, gaps: 0, clicks: 0, srcClicks: 0, ahead: [], log: [] }); R.port?.postMessage('reset'); };
  const code = \`registerProcessor('rec', class extends AudioWorkletProcessor {
    constructor() { super(); this.z(); this.started = false; this.prev = 0; this.acc = 0; this.n = 0; this.inGap = false; this.port.onmessage = () => this.z(); this.t = 0; }
    z() { this.s = { windows: 0, gapWindows: 0, gaps: 0, clicks: 0, log: [] }; }
    process(ins) {
      const x = ins[0] && ins[0][0];
      if (!x) return true;
      const s = this.s;
      for (let i = 0; i < x.length; i++) {
        if (Math.abs(x[i] - this.prev) > 0.12 && this.started) { s.clicks++; if (s.log.length < 10) s.log.push(['click', Math.round(currentTime * 1000)]); }
        this.prev = x[i];
        this.acc += x[i] * x[i];
        if (++this.n === 240) {
          const rms = Math.sqrt(this.acc / 240); this.acc = 0; this.n = 0;
          if (!this.started) { this.started = rms > 0.05; continue; }
          s.windows++;
          if (rms < 0.02) { s.gapWindows++; if (!this.inGap) { s.gaps++; this.inGap = true; if (s.log.length < 10) s.log.push(['gap', Math.round(currentTime * 1000)]); } } else this.inGap = false;
        }
      }
      if (currentTime - this.t > 0.1) { this.t = currentTime; this.port.postMessage({ ...s, started: this.started }); }
      return true;
    }
  });\`;
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  const mk = AudioContext.prototype.createGain;
  AudioContext.prototype.createGain = function () {
    const g = mk.call(this);
    this.audioWorklet.addModule(url).then(() => {
      const n = new AudioWorkletNode(this, 'rec', { numberOfOutputs: 0 });
      R.port = n.port;
      n.port.onmessage = (e) => { const { started, ...s } = e.data; R.started = started; Object.assign(R, s); };
      g.connect(n);
    });
    return g;
  };
  let last = null;
  const pm = MessagePort.prototype.postMessage;
  MessagePort.prototype.postMessage = function (m, ...a) {
    if (m && m.l instanceof Float32Array) {
      const x = m.l;
      if (last !== null && Math.abs(x[0] - last) > 0.12) R.srcClicks++;
      for (let i = 1; i < x.length; i++) if (Math.abs(x[i] - x[i - 1]) > 0.12) R.srcClicks++;
      last = x[x.length - 1];
    }
    return pm.call(this, m, ...a);
  };
  const st = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (when, ...a) { if (when) { R.ahead.push((when - this.context.currentTime) * 1000); if (R.ahead.length > 4000) R.ahead.shift(); } return st.call(this, when, ...a); };
})();`;

// ---------------------------------------------------------------- the tone
const site = http.createServer((q, r) => {
  r.writeHead(200, { 'content-type': 'text/html' });
  r.end(`<!doctype html><title>Tone</title><button id="b" style="position:fixed;inset:0;width:100%;height:100%">play</button><script>
    document.getElementById('b').onclick = () => { const a = new AudioContext(); const o = a.createOscillator(); o.frequency.value = 440; const g = a.createGain(); g.gain.value = 0.5; o.connect(g).connect(a.destination); o.start(); document.title = 'playing'; };</script>`);
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${site.address().port}/tone`;

function child(state, code) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', `const B = await import(${JSON.stringify(path.join(DIR, 'lib', 'browser.mjs'))});\n${code}`], {
      env: { ...process.env, CHROMIUM_PATH: CHROME, WEB_BROWSER_STATE: state, DOWNLOAD_DIR: path.join(state, 'downloads'), KRIYA_BROWSER_AUDIO: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('exit', (c) => (c === 0 ? resolve(out.trim()) : reject(new Error(`child exit ${c}: ${err.slice(-1500)}`))));
  });
}
const state = path.join(OUT, 'state');
after(() => {
  try { execFileSync('pkill', ['-f', '--', `--user-data-dir=${path.join(state, 'profile')}`]); } catch {}
  try { execFileSync('pkill', ['-f', `pulseaudio.*${state}`]); } catch {}
  site.close();
});

const sum = (R) => ({ gaps: R.gaps, gapMs: R.gapWindows * 5, clicks: R.clicks, srcClicks: R.srcClicks, seconds: +(R.windows * 0.005).toFixed(1), log: R.log.slice(0, 10) });
const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);

test('the live view plays a tone without gaps through 0–150 ms of jitter, and fades once on a 300 ms stall', { skip: SKIP }, async () => {
  fs.rmSync(state, { recursive: true, force: true });
  fs.mkdirSync(state, { recursive: true });
  const port = await freePort();
  const srv = spawn(process.execPath, [path.join(DIR, 'server.mjs')], {
    env: { ...process.env, CHROMIUM_PATH: CHROME, WEB_BROWSER_STATE: state, DOWNLOAD_DIR: path.join(state, 'downloads'), KRIYA_BROWSER_AUDIO: '1', PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((r) => srv.stdout.once('data', r));
  const bad = badNetwork(port);
  const via = await bad.listen();
  const { chromium } = await import(`${NM}/playwright-core/index.mjs`);
  const viewer = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  const out = {};
  try {
    await child(state, `
      await B.ensureBrowser();
      const t = new B.Tab('tone'); await t.attach({ create: true }); await t.cmd('Page.navigate', { url: ${JSON.stringify(SITE)} });
      await B.sleep(1500);
      await t.mouse(400, 300); await B.sleep(500);
      console.log(await t.js('document.title'));
      process.exit(0);`);
    const page = await viewer.newPage();
    await page.addInitScript(RECORDER);
    await page.goto(`http://127.0.0.1:${via}/?session=tone&audiodebug=1`);
    await page.waitForSelector('#audio:not([hidden])', { timeout: 10000 });
    await page.click('#spk');
    await page.waitForFunction(() => window.__audioStats().frames > 50 && window.__rec.started, null, { timeout: 20000 });
    await sleep(2000); // settled
    const stats = () => page.evaluate(() => window.__audioStats());
    // Wait ms while sampling the new player's buffer (ms queued), for its average latency.
    const buf = [];
    const watch = async (ms) => { buf.length = 0; for (const end = Date.now() + ms; Date.now() < end;) { const b = (await stats()).bufferMs; if (b != null) buf.push(b); await sleep(250); } };
    const rec = () => page.evaluate(() => { const { port, reset, ...r } = window.__rec; return r; });

    // 1. clean network: the baseline
    await page.evaluate(() => window.__rec.reset()); await sleep(150);
    await watch(4000);
    out.clean = { ...sum(await rec()), aheadMs: avg((await rec()).ahead), bufferMs: avg(buf), stats: await stats() };

    // 2. jitter 0–150 ms on every chunk
    bad.jitter = 150;
    await page.evaluate(() => window.__rec.reset()); await sleep(150);
    await watch(JITTER_SECONDS * 1000);
    out.jitter = { ...sum(await rec()), aheadMs: avg((await rec()).ahead), bufferMs: avg(buf), stats: await stats() };

    // 3. one 300 ms stall, jitter still on
    await page.evaluate(() => window.__rec.reset()); await sleep(150);
    bad.stall(300);
    await watch(5000);
    out.stall = { ...sum(await rec()), aheadMs: avg((await rec()).ahead), bufferMs: avg(buf), stats: await stats() };
    out.chunks = bad.chunks;
    out.server = (await (await fetch(`http://127.0.0.1:${port}/api/status?session=tone`)).json()).audio;
    await page.screenshot({ path: path.join(OUT, 'audio-jitter.png') });
    assert.match(await page.textContent('.audiodebug'), /buffer \d+\/\d+ ms · underruns \d/, 'the ?audiodebug=1 overlay');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.screenshot({ path: path.join(OUT, 'audio-jitter-dark.png') });
    await page.setViewportSize({ width: 390, height: 760 });
    await page.screenshot({ path: path.join(OUT, 'audio-jitter-phone.png') });
  } finally {
    console.log(`audio-jitter: ${JSON.stringify(out)}`);
    fs.writeFileSync(path.join(OUT, 'audio-jitter.json'), JSON.stringify(out, null, 2));
    bad.close();
    srv.kill();
    await viewer.close();
    await child(state, `await B.stopBrowser();`).catch(() => {});
  }
  if (REPORT) return;
  assert.ok(out.clean.gaps === 0 && out.clean.clicks === 0, `clean network: no gap, no click (${JSON.stringify(out.clean)})`);
  assert.equal(out.jitter.gaps, 0, `0–150 ms jitter: no gap (${JSON.stringify(out.jitter)})`);
  assert.equal(out.jitter.stats.underruns, 0, `0–150 ms jitter: no underrun (${JSON.stringify(out.jitter.stats)})`);
  assert.equal(out.jitter.clicks, 0, `0–150 ms jitter: no click (${JSON.stringify(out.jitter)})`);
  assert.ok(out.stall.gaps <= 1, `300 ms stall: at most one gap (${JSON.stringify(out.stall)})`);
  assert.equal(out.stall.clicks, 0, `300 ms stall: faded, no click (${JSON.stringify(out.stall)})`);
  assert.ok(out.stall.stats.underruns <= 1 && out.stall.stats.lost === 0, `300 ms stall: at most one underrun, nothing lost (${JSON.stringify(out.stall.stats)})`);
  assert.deepEqual(out.server.screencast, { quality: 60, everyNthFrame: 2 }, 'the screencast is eased while the sound plays');
  assert.equal(out.server.skipped, 0, 'the server skipped no batch');
  assert.ok(out.jitter.stats.bufferMs <= 520, `the buffer stays bounded: ${out.jitter.stats.bufferMs} ms`);
});
