// A session's sound goes to that session's sink (lib/audio.mjs sinkScript, lib/guard.mjs), and keeps doing so after
// a CDP client that set a permission override goes away.
// The bug (30 Nov 2026): every MCP server set the permission overrides (deny all kinds) on its own browser connection.
// When one closed (any agent or worker ending), Chromium reset every permission override of the default context,
// the guard's speaker-selection grant included, and the guard never set it again: pages saw one unlabelled output,
// setSinkId never happened, every session's sound went to the default sink ("main"'s), and the live view played
// silence while browser_audio said "playing".
// The test, with the install's "Stream audio to the live view" on:
//   1. session "one" plays a tone (Web Audio): its sink has it, main's sink is silent;
//   2. the MCP server exits and a new one starts (what used to wipe the grant); also a foreign CDP client sets a
//      permission override and disconnects (wipes everything): session "two" (Web Audio) and "three" (an <audio>
//      that starts by its autoplay attribute, never by play()) still play into their own sinks.
// Needs PulseAudio, ffmpeg and Chromium (the agent image has them; skipped elsewhere).
//   node tools/web-browser/test/sound-route.browser.mjs
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(DIR, '..', '..');
const has = (bin) => { try { execFileSync('sh', ['-c', `command -v ${bin}`], { stdio: 'ignore' }); return true; } catch { return false; } };
const NM = [process.env.UPA_NODE_MODULES, path.join(REPO, 'node_modules'), '/opt/upa/node_modules'].find((d) => d && fs.existsSync(path.join(d, '@modelcontextprotocol')));
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-sound-route-'));
process.env.WEB_BROWSER_STATE = state;
const B = await import('../lib/browser.mjs');
const { pulseEnv, sinkName } = await import('../lib/audio.mjs');
const SKIP = !B.chromePath() ? 'no Chromium' : !NM ? 'no node_modules with the MCP SDK'
  : !(has('pulseaudio') && has('pactl') && has('ffmpeg')) ? 'no PulseAudio/ffmpeg here (the agent image has them)' : false;

// A tone at 440 Hz: Web Audio started by a click (/), or an <audio autoplay> element (/autoplay).
const WAV = (() => {
  const rate = 48000, n = rate * 60, data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 12000), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
})();
const site = http.createServer((q, r) => {
  if (q.url === '/tone.wav') return r.writeHead(200, { 'content-type': 'audio/wav' }).end(WAV);
  r.writeHead(200, { 'content-type': 'text/html' });
  // A click (the user's activation), then an element that starts by its autoplay attribute, never by play().
  if (q.url === '/autoplay') return r.end(`<!doctype html><title>Autoplay</title><button id="b" style="position:fixed;inset:0;width:100%;height:100%">play</button><script>
    document.getElementById('b').onclick = () => { const a = document.createElement('audio'); a.loop = true; a.autoplay = true; a.src = '/tone.wav'; document.body.append(a); a.onplaying = () => (document.title = 'playing'); };</script>`);
  r.end(`<!doctype html><title>Tone</title><button id="b" style="position:fixed;inset:0;width:100%;height:100%">play</button><script>
    document.getElementById('b').onclick = () => { const a = new AudioContext(); const o = a.createOscillator(); o.frequency.value = 440; const g = a.createGain(); g.gain.value = 0.5; o.connect(g).connect(a.destination); o.start(); document.title = 'playing'; };</script>`);
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${site.address().port}`;

// The mean level (dBFS) of a sink over 1.5 s; -91 is digital silence.
const level = (sink) => new Promise((resolve) => {
  execFile('ffmpeg', ['-hide_banner', '-f', 'pulse', '-i', `${sink}.monitor`, '-t', '1.5', '-af', 'volumedetect', '-f', 'null', '-'], { env: { ...process.env, ...pulseEnv(state) }, timeout: 10000 }, (e, out, err) => {
    const m = /mean_volume: (-?[\d.]+) dB/.exec(String(err));
    resolve(m ? Number(m[1]) : -999);
  });
});

const env = { ...process.env, UPA_API: '', UPA_TOKEN: '', UPA_NODE_MODULES: NM, WEB_BROWSER_STATE: state, DOWNLOAD_DIR: path.join(state, 'downloads'), KRIYA_BROWSER_AUDIO: '1' };
async function mcp() {
  const { Client } = await import(`${NM}/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
  const { StdioClientTransport } = await import(`${NM}/@modelcontextprotocol/sdk/dist/esm/client/stdio.js`);
  const client = new Client({ name: 'sound-route-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(DIR, 'mcp.mjs')], env, stderr: 'inherit' }));
  client.call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const s = r.content.map((c) => c.text).join('\n');
    console.log(`> ${name} ${JSON.stringify(args)}\n${s}`);
    return s;
  };
  return client;
}
const click = async (session) => { const t = new B.Tab(session); await t.attach(); await t.mouse(200, 200); await B.sleep(500); return t.js('document.title'); };
const routed = async (session) => {
  const [own, main] = [await level(sinkName(session)), await level(sinkName('main'))];
  console.log(`${session}: its sink ${own} dB, main's ${main} dB`);
  assert.ok(own > -40, `${session}'s tone is in its own sink (${own} dB)`);
  assert.ok(main < -80, `main's sink is silent (${main} dB)`);
};

after(async () => {
  await B.stopBrowser().catch(() => {});
  try { process.kill(Number(fs.readFileSync(path.join(state, 'guard.pid'), 'utf8'))); } catch {}
  try { execFileSync('pkill', ['-f', `pulseaudio.*${state}`]); } catch {}
  site.close();
});

test('each session plays into its own sink, also after a client that set permission overrides went away', { skip: SKIP }, async () => {
  let client = await mcp();
  try {
    // 1. Session "one".
    assert.match(await client.call('browser_open', { url: `${SITE}/`, session: 'one' }), /^opened → /);
    assert.equal(await click('one'), 'playing');
    await routed('one');
    await client.call('browser_close', { session: 'one' });

    // 2. The MCP server exits (it used to take the guard's grant with it), a new one starts ...
    await client.close();
    await B.sleep(500);
    client = await mcp();
    assert.match(await client.call('browser_open', { url: `${SITE}/`, session: 'two' }), /^opened → /);
    assert.equal(await click('two'), 'playing');
    await routed('two');
    await client.call('browser_close', { session: 'two' });

    // ... and a foreign client sets an override and leaves: Chromium resets every override, the guard sets it again.
    const b = await B.CDP.connect((await B.http('/json/version')).webSocketDebuggerUrl);
    await b.send('Browser.setPermission', { permission: { name: 'midi' }, setting: 'denied' });
    b.ws.close();
    await B.sleep(4000); // > the guard's REGRANT
    assert.match(await client.call('browser_open', { url: `${SITE}/autoplay`, session: 'three' }), /^opened → /);
    await click('three');
    const t = new B.Tab('three');
    await t.attach();
    for (let i = 0; i < 30 && (await t.js('document.title')) !== 'playing'; i++) await B.sleep(200);
    assert.equal(await t.js('document.title'), 'playing', 'the autoplay element plays');
    await routed('three');
  } finally {
    await client.close().catch(() => {});
  }
});
