// NAT-BRAUDIO1: browser live view audio capture works without PulseAudio/ffmpeg (native Linux/macOS/Windows) and
// captures:
//   1. MediaSource (MSE) <video> playback inside an open Shadow DOM (like YouTube Music) that is ALREADY playing
//      before browser_audio({on:true}) or the live view's speaker button is clicked;
//   2. A late-created <audio> element added AFTER page load AND AFTER audio streaming has already started;
//   3. Sound stays off by default, and the admin "no sound" setting (KRIYA_BROWSER_AGENT_AUDIO=0) is respected.
// Needs only Chromium + playwright-core + MCP SDK (no PulseAudio, no ffmpeg, no internet).
//   node --test tools/web-browser/test/sound-mse.browser.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { freePort, killPidFile } from '../../../test/harness.ts';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(DIR, '..', '..');
const WEBM = fs.readFileSync(path.join(DIR, 'test', 'fixtures', 'tone440.webm'));

// 440 Hz WAV for the late-created <audio> test.
const WAV = (() => {
  const rate = 48000, n = rate * 10, data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 14000), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
})();

const state = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-sound-mse-'));
process.env.WEB_BROWSER_STATE = state;
const B = await import('../lib/browser.mjs');
const CHROME = B.chromePath();
const NM = [process.env.UPA_NODE_MODULES, path.join(REPO, 'node_modules'), '/opt/upa/node_modules']
  .find((d) => d && fs.existsSync(path.join(d, 'playwright-core')) && fs.existsSync(path.join(d, '@modelcontextprotocol')));
const SKIP = !CHROME ? 'no Chromium' : !NM ? 'no node_modules with playwright-core and MCP SDK' : false;

const site = http.createServer((q, r) => {
  if (q.url === '/tone.webm') return r.writeHead(200, { 'content-type': 'audio/webm' }).end(WEBM);
  if (q.url === '/tone.wav') return r.writeHead(200, { 'content-type': 'audio/wav' }).end(WAV);
  r.writeHead(200, { 'content-type': 'text/html' });
  if (q.url === '/mse') {
    return r.end(`<!doctype html><title>MSE</title>
<div id="host"></div>
<button id="play" style="position:fixed;inset:0;width:100%;height:100%;font:32px sans-serif">play mse</button>
<script>
const root = document.getElementById('host').attachShadow({ mode: 'open' });
const v = document.createElement('video');
v.loop = true;
v.playsInline = true;
root.append(v);
document.getElementById('play').onclick = async () => {
  const ms = new MediaSource();
  v.src = URL.createObjectURL(ms);
  await new Promise((res) => ms.addEventListener('sourceopen', res, { once: true }));
  const sb = ms.addSourceBuffer('audio/webm; codecs="opus"');
  const buf = await (await fetch('/tone.webm')).arrayBuffer();
  sb.appendBuffer(buf);
  await new Promise((res) => sb.addEventListener('updateend', res, { once: true }));
  ms.endOfStream();
  await v.play();
  document.title = 'mse-playing';
};
</script>`);
  }
  if (q.url === '/late') {
    return r.end(`<!doctype html><title>Late</title>
<button id="create" style="position:fixed;inset:0;width:100%;height:100%;font:32px sans-serif">create audio</button>
<script>
document.getElementById('create').onclick = async () => {
  const a = document.createElement('audio');
  a.loop = true;
  a.src = '/tone.wav';
  document.body.append(a);
  await a.play();
  document.title = 'late-playing';
};
</script>`);
  }
  r.end('<!doctype html><title>Blank</title>');
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${site.address().port}`;

const servers = [];
after(async () => {
  for (const s of servers) s.kill();
  await B.stopBrowser().catch(() => {});
  for (const f of ['engine.json', 'guard.pid']) killPidFile(path.join(state, f));
  try { execFileSync('pkill', ['-f', '--', `--user-data-dir=${path.join(state, 'profile')}`]); } catch {}
  try { execFileSync('pkill', ['-f', `pulseaudio.*${state}`]); } catch {}
  site.close();
  fs.rmSync(state, { recursive: true, force: true });
});

async function startServer(extraEnv = {}) {
  const port = await freePort();
  const env = {
    ...process.env, UPA_API: '', UPA_TOKEN: '', UPA_NODE_MODULES: NM, CHROMIUM_PATH: CHROME,
    WEB_BROWSER_STATE: state, DOWNLOAD_DIR: path.join(state, 'downloads'),
    KRIYA_BROWSER_AUDIO: '0', PORT: String(port), ...extraEnv,
  };
  const srv = spawn(process.execPath, [path.join(DIR, 'server.mjs')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  servers.push(srv);
  await new Promise((r) => srv.stdout.once('data', r));
  return { port, srv, env };
}

async function startMcp(env) {
  const { Client } = await import(`${NM}/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
  const { StdioClientTransport } = await import(`${NM}/@modelcontextprotocol/sdk/dist/esm/client/stdio.js`);
  const client = new Client({ name: 'sound-mse-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(DIR, 'mcp.mjs')], env, stderr: 'inherit' }));
  client.call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const s = r.content.map((c) => c.text).join('\n');
    console.log(`> ${name} ${JSON.stringify(args)}\n${s}`);
    return s;
  };
  return client;
}

const clickMain = async () => {
  const t = new B.Tab('main');
  await t.attach();
  await t.mouse(200, 200);
  await B.sleep(600);
  return t.js('document.title');
};

test('NAT-BRAUDIO1: MSE <video> (Shadow DOM) streams via browser_audio and live-view speaker button; late <audio> streams; admin off respected', { skip: SKIP }, async () => {
  const { port, srv, env } = await startServer({ KRIYA_BROWSER_AUDIO: '0' });
  const client = await startMcp(env);
  const { chromium } = await import(`${NM}/playwright-core/index.mjs`);
  const viewer = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  try {
    // 1. Open MSE page and start playback BEFORE turning audio on (as on YouTube Music).
    assert.match(await client.call('browser_open', { url: `${SITE}/mse` }), /^opened → /);
    assert.equal(await clickMain(), 'mse-playing', 'MSE <video> is playing in the tab');

    // Sound is off by default.
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/audio?session=main`)).status, 403, 'sound is off by default');

    const ctx = await viewer.newContext({ viewport: { width: 900, height: 700 } });
    const page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${port}/?session=main`);
    await page.waitForFunction(() => document.getElementById('sess').textContent === 'main', null, { timeout: 10000 });
    await page.waitForTimeout(500);
    assert.equal(await page.isVisible('#audio'), false, 'speaker hidden while sound is off');

    // 2. browser_audio({on:true}) captures the already-playing MSE <video> inside Shadow DOM.
    assert.equal(await client.call('browser_audio', { on: true, volume: 70 }), 'playing (volume 70)');
    await page.waitForFunction(() => {
      const s = window.__audioStats();
      return s.frames > 40 && s.rms > 0.03 && Math.abs(s.freq - 440) < 60 && !s.problem;
    }, null, { timeout: 15000 });
    const mseStats = await page.evaluate(() => window.__audioStats());
    console.log('MSE via browser_audio stats:', JSON.stringify(mseStats));
    assert.equal(mseStats.problem, null, 'no "No audio from this page" error');
    assert.ok(mseStats.rms > 0.02, `MSE audio heard (rms=${mseStats.rms})`);
    assert.ok(Math.abs(mseStats.freq - 440) < 60, `MSE tone near 440 Hz (freq=${mseStats.freq})`);

    // Turn off: stops encoding and returns to 403.
    assert.equal(await client.call('browser_audio', { on: false }), 'sound off');
    await page.waitForFunction(() => window.__audioStats().on === false, null, { timeout: 5000 });
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/audio?session=main`)).status, 403);

    // 3. Late-created <audio> element: turn audio on FIRST (no media element exists yet), THEN create & play <audio>.
    assert.match(await client.call('browser_open', { url: `${SITE}/late` }), /^opened → /);
    assert.equal(await client.call('browser_audio', { on: true }), 'playing');
    await page.waitForFunction(() => window.__audioStats().frames > 15 && !window.__audioStats().problem, null, { timeout: 15000 });
    // Now click to create and play the <audio> element dynamically.
    assert.equal(await clickMain(), 'late-playing', 'late <audio> element created and playing');
    await page.waitForFunction(() => {
      const s = window.__audioStats();
      return s.rms > 0.03 && Math.abs(s.freq - 440) < 60 && !s.problem;
    }, null, { timeout: 15000 });
    const lateStats = await page.evaluate(() => window.__audioStats());
    console.log('Late <audio> stats:', JSON.stringify(lateStats));
    assert.equal(lateStats.problem, null);
    assert.ok(lateStats.rms > 0.02, `late <audio> heard (rms=${lateStats.rms})`);
    assert.ok(Math.abs(lateStats.freq - 440) < 60, `late <audio> near 440 Hz (freq=${lateStats.freq})`);
    assert.equal(await client.call('browser_audio', { on: false }), 'sound off');
    await page.waitForFunction(() => window.__audioStats().on === false, null, { timeout: 5000 });
    await ctx.close();

    // 4. Live view's "Stream audio" speaker button (#spk) with KRIYA_BROWSER_AUDIO=1 on the MSE page.
    assert.match(await client.call('browser_open', { url: `${SITE}/mse` }), /^opened → /);
    assert.equal(await clickMain(), 'mse-playing');
    const srvOn = await startServer({ KRIYA_BROWSER_AUDIO: '1' });
    const ctx2 = await viewer.newContext({ viewport: { width: 900, height: 700 } });
    const page2 = await ctx2.newPage();
    await page2.goto(`http://127.0.0.1:${srvOn.port}/?session=main`);
    await page2.waitForSelector('#spk', { state: 'visible', timeout: 10000 });
    await page2.click('#spk');
    await page2.waitForFunction(() => {
      const s = window.__audioStats();
      return s.frames > 40 && s.rms > 0.03 && Math.abs(s.freq - 440) < 60 && !s.problem;
    }, null, { timeout: 15000 });
    const spkStats = await page2.evaluate(() => window.__audioStats());
    console.log('MSE via #spk button stats:', JSON.stringify(spkStats));
    assert.equal(spkStats.problem, null);
    assert.ok(spkStats.rms > 0.02, `MSE via #spk heard (rms=${spkStats.rms})`);
    assert.ok(Math.abs(spkStats.freq - 440) < 60, `MSE via #spk near 440 Hz (freq=${spkStats.freq})`);
    await page2.click('#spk');
    await ctx2.close();
    srvOn.srv.kill();

    // 5. Admin "no sound" setting (KRIYA_BROWSER_AGENT_AUDIO=0): browser_audio({on:true}) is refused.
    const adminOffEnv = { ...env, KRIYA_BROWSER_AUDIO: '0', KRIYA_BROWSER_AGENT_AUDIO: '0' };
    const clientOff = await startMcp(adminOffEnv);
    try {
      assert.equal(await clientOff.call('browser_audio', { on: true }), 'sound is turned off by your admin');
    } finally {
      await clientOff.close().catch(() => {});
    }
  } finally {
    await client.close().catch(() => {});
    srv.kill();
    await viewer.close();
  }
});
