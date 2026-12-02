// The browser engine against a real Chromium (each part on its own throwaway state, never the tool's real one):
// 1. the identity a page and a server see: user agent, navigator.platform, userAgentData, Sec-CH-UA* all name this
//    machine's architecture, "Google Chrome" in the brands, navigator.webdriver false;
// 2. the GPU fallback: GPU asked for but unusable (no Vulkan driver) → relaunched in software, the reason recorded;
//    and, where this machine's GPU is usable, the GPU itself (WEBGL renderer not software);
// 3. private sessions over the MCP server: two private sessions signed in as different users on a local site at the
//    same time, neither sees the other's or the profile's cookies, browser_close discards one, a profile keeps one,
//    a private session's download lands in its own folder;
// 4. audio (needs PulseAudio + ffmpeg, as in the agent image): a page playing a 440 Hz tone in session "tone" is heard
//    in that session's live view (WebCodecs decodes it: level and pitch), not in session "quiet"'s; nothing is
//    encoded once the live view closes;
// 5. the virtual display (needs Xvfb): a non-headless Chromium, no "Headless" anywhere, webdriver false, frames.
// Parts 4 and 5 are skipped (with a line saying so) where their programs are missing.
//   node tools/web-browser/test/engine-browser-test.mjs [out-dir]     (CHROMIUM_PATH, else Playwright's Chromium)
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
const OUT = path.resolve(process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), 'wb-engine-')));
fs.mkdirSync(OUT, { recursive: true });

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
const CHROME = findChromium();
const NM = [process.env.UPA_NODE_MODULES, path.join(REPO, 'node_modules'), '/opt/upa/node_modules'].find((d) => d && fs.existsSync(path.join(d, '@modelcontextprotocol')));
if (!CHROME || !NM) {
  console.log(`engine-browser-test: skipped (${!CHROME ? 'no Chromium: set CHROMIUM_PATH' : 'no node_modules with the MCP SDK'})`);
  process.exit(0);
}
const has = (bin) => { try { execFileSync('sh', ['-c', `command -v ${bin}`], { stdio: 'ignore' }); return true; } catch { return false; } };
const HAVE_PULSE = has('pulseaudio') && has('pactl') && has('ffmpeg');
const HAVE_XVFB = has('Xvfb');

// Run a snippet against lib/browser.mjs in a child process with its own state (the modules read env at import).
function child(state, code, env = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', `const B = await import(${JSON.stringify(path.join(DIR, 'lib', 'browser.mjs'))});\n${code}`], {
      env: { ...process.env, CHROMIUM_PATH: CHROME, WEB_BROWSER_STATE: state, DOWNLOAD_DIR: path.join(state, 'downloads'), ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('exit', (c) => (c === 0 ? resolve(out.trim().split('\n').at(-1)) : reject(new Error(`child exit ${c}: ${err.slice(-1500)}`))));
  });
}
const states = [];
const newState = (name) => { const s = path.join(OUT, name); fs.rmSync(s, { recursive: true, force: true }); fs.mkdirSync(s, { recursive: true }); states.push(s); return s; };
const STOP = `await B.stopBrowser(); for (const f of ['guard.pid']) { try { process.kill(Number((await import('node:fs')).readFileSync(B.STATE + '/' + f, 'utf8'))); } catch {} }`;
after(async () => {
  for (const s of states) {
    for (const f of ['display.json']) try { process.kill(JSON.parse(fs.readFileSync(path.join(s, f), 'utf8')).pid); } catch {}
    try { execFileSync('pkill', ['-f', '--', `--user-data-dir=${path.join(s, 'profile')}`]); } catch {}
    try { execFileSync('pkill', ['-f', `pulseaudio.*${s}`]); } catch {}
  }
  site.close();
});

// ---------------------------------------------------------------- a local site: sign in, whoami, a download, a tone
let lastHeaders = null;
const site = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x');
  const cookie = Object.fromEntries((q.headers.cookie ?? '').split(';').map((c) => c.trim().split('=')).filter((x) => x[0]));
  const page = (body, head = {}) => (r.writeHead(200, { 'content-type': 'text/html', ...head }), r.end(`<!doctype html><title>Test site</title>${body}`));
  if (u.pathname === '/login') return page(`<p id="who">signed in as ${u.searchParams.get('user')}</p>`, { 'set-cookie': `user=${u.searchParams.get('user')}; Path=/; HttpOnly` });
  if (u.pathname === '/whoami') return page(`<p id="who">${cookie.user ? `signed in as ${cookie.user}` : 'not signed in'}</p>`);
  if (u.pathname === '/file') return (r.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': `attachment; filename="${u.searchParams.get('n')}.txt"` }), r.end(`file of ${cookie.user}`));
  if (u.pathname === '/tone') return page(`<button id="b" style="position:fixed;inset:0;width:100%;height:100%">play</button><script>
    document.getElementById('b').onclick = () => { const a = new AudioContext(); const o = a.createOscillator(); o.frequency.value = 440; const g = a.createGain(); g.gain.value = 0.5; o.connect(g).connect(a.destination); o.start(); document.title = 'playing'; };</script>`);
  lastHeaders = q.headers;
  page('<p>hello</p>', { 'accept-ch': 'Sec-CH-UA-Arch, Sec-CH-UA-Bitness, Sec-CH-UA-Full-Version-List, Sec-CH-UA-Platform-Version' });
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${site.address().port}`;
const ARCH = process.arch === 'arm64' ? { token: 'Linux aarch64', ch: 'arm' } : { token: 'Linux x86_64', ch: 'x86' };
const results = {};

test('1. identity: the user agent, navigator.platform and the client hints agree on this machine\'s architecture', async () => {
  const state = newState('identity');
  const v = JSON.parse(await child(state, `
    await B.ensureBrowser();
    const t = new B.Tab('main'); await t.attach();
    // The second load sends the hints asked for. On a busy machine the guard attaches to a fresh browser's first tab
    // late (its override then comes with the next load): load again until it has, for up to 10 s.
    let v;
    for (let i = 0; i < 15; i++) {
      await t.cmd('Page.navigate', { url: ${JSON.stringify(SITE + '/')} }); await B.sleep(700);
      if (i >= 1 && (await t.js('navigator.platform')) === ${JSON.stringify(ARCH.token)}) break;
    }
    v = await t.js(\`(async () => ({ ua: navigator.userAgent, platform: navigator.platform, webdriver: navigator.webdriver, brands: navigator.userAgentData.brands.map((b) => b.brand), hi: await navigator.userAgentData.getHighEntropyValues(['architecture', 'bitness', 'platform', 'fullVersionList']) }))()\`);
    v.engine = B.engineState();
    ${STOP}
    console.log(JSON.stringify(v));`));
  results.identity = { ...v, headers: { ua: lastHeaders['user-agent'], chUa: lastHeaders['sec-ch-ua'], platform: lastHeaders['sec-ch-ua-platform'], arch: lastHeaders['sec-ch-ua-arch'] } };
  assert.ok(v.ua.includes(`(X11; ${ARCH.token})`) && !/Headless/.test(v.ua), v.ua);
  assert.equal(v.platform, ARCH.token);
  assert.equal(v.webdriver, false);
  assert.ok(v.brands.includes('Google Chrome') && v.brands.includes('Chromium'), v.brands.join());
  assert.equal(v.hi.architecture, ARCH.ch);
  assert.equal(v.hi.bitness, '64');
  assert.equal(v.hi.platform, 'Linux');
  assert.equal(lastHeaders['user-agent'], v.ua);
  assert.match(lastHeaders['sec-ch-ua'], /"Google Chrome";v="\d+"/);
  assert.equal(lastHeaders['sec-ch-ua-platform'], '"Linux"');
  assert.equal(lastHeaders['sec-ch-ua-arch'], `"${ARCH.ch}"`);
  assert.equal(v.engine.display, 'headless');
});

test('2. GPU fallback: the GPU asked for but unusable → software, and the reason is recorded', async () => {
  const state = newState('gpu-fallback');
  // No Vulkan driver at all: ANGLE's Vulkan fails (or lands on SwiftShader), and the browser is relaunched in software.
  const v = JSON.parse(await child(state, `
    await B.ensureBrowser();
    const t = new B.Tab('main'); await t.attach();
    const r = await t.js("(() => { const g = document.createElement('canvas').getContext('webgl'); const d = g && g.getExtension('WEBGL_debug_renderer_info'); return d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : null; })()");
    const e = B.engineState();
    ${STOP}
    console.log(JSON.stringify({ e, r }));`, { WEB_BROWSER_GPU: 'on', VK_ICD_FILENAMES: '/nonexistent/icd.json', VK_DRIVER_FILES: '/nonexistent/icd.json' }));
  results.gpuFallback = v;
  if (!v.e.reason?.startsWith('the GPU did not start')) {
    // Only where the GPU check itself passes with no device (WEB_BROWSER_GPU=on forces the attempt; without a GPU
    // device or libEGL the engine never tries, which is the other half of the fallback).
    assert.match(v.e.reason, /no GPU device|no libEGL/, JSON.stringify(v.e));
  } else assert.equal(v.e.gpu, false);
  assert.ok(v.r && /SwiftShader|llvmpipe/i.test(v.r), `WebGL still works, in software: ${v.r}`);
});

test('2b. GPU: where this machine\'s GPU is usable, WebGL renders on it', async (t) => {
  const state = newState('gpu');
  const v = JSON.parse(await child(state, `
    await B.ensureBrowser();
    const e = B.engineState();
    ${STOP}
    console.log(JSON.stringify(e));`, { WEB_BROWSER_GPU: 'on' }));
  results.gpu = v;
  if (!v.gpu) return t.skip(`no usable GPU here: ${v.reason}`);
  assert.ok(v.renderer && !/SwiftShader|llvmpipe/i.test(v.renderer), v.renderer);
});

// ---------------------------------------------------------------- private sessions, over the MCP server
test('3. private sessions: two users at once, isolated, discarded on close, a profile kept, downloads per session', async () => {
  const state = newState('private');
  const { Client } = await import(`${NM}/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
  const { StdioClientTransport } = await import(`${NM}/@modelcontextprotocol/sdk/dist/esm/client/stdio.js`);
  const env = { ...process.env, UPA_API: '', UPA_TOKEN: '', UPA_NODE_MODULES: NM, CHROMIUM_PATH: CHROME, WEB_BROWSER_STATE: state, DOWNLOAD_DIR: path.join(state, 'downloads') };
  const client = new Client({ name: 'engine-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(DIR, 'mcp.mjs')], env, stderr: 'inherit' }));
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const s = r.content.map((c) => c.text).join('\n');
    console.log(`> ${name} ${JSON.stringify(args)}\n${s}`);
    return s;
  };
  const who = async (session) => (await call('browser_read', { session, max_chars: 200 })).match(/(signed in as \w+|not signed in)/)?.[0];
  try {
    await call('browser_open', { url: `${SITE}/login?user=mainuser` }); // the profile's own login
    // Both private sessions at once (the MCP server runs sessions in parallel).
    const [a, b] = await Promise.all([
      call('browser_open', { url: `${SITE}/login?user=alice`, session: 'job-a', private: true }),
      call('browser_open', { url: `${SITE}/login?user=bob`, session: 'job-b', private: true, profile: 'bob' }),
    ]);
    assert.match(a, /^opened \(private\)/);
    assert.match(b, /^opened \(private\)/);
    await Promise.all([call('browser_open', { url: `${SITE}/whoami`, session: 'job-a' }), call('browser_open', { url: `${SITE}/whoami`, session: 'job-b' }), call('browser_open', { url: `${SITE}/whoami` })]);
    const seen = { a: await who('job-a'), b: await who('job-b'), main: await who('main') };
    results.private = seen;
    assert.deepEqual(seen, { a: 'signed in as alice', b: 'signed in as bob', main: 'signed in as mainuser' });
    // The live view labels a private session.
    const list = await call('browser_tabs', { session: 'job-a' });
    assert.match(list, /\[job-a\]/);
    // A download from a private session goes to that session's folder.
    const dl = await call('browser_open', { url: `${SITE}/file?n=report-a`, session: 'job-a' });
    assert.match(dl, /downloaded report-a\.txt .*job-a/);
    const file = path.join(state, 'downloads', 'job-a', 'report-a.txt');
    assert.equal(fs.readFileSync(file, 'utf8'), 'file of alice');
    // Closing discards: a new private session of the same name is signed in to nothing.
    assert.match(await call('browser_close', { session: 'job-a' }), /closed private session "job-a" \(nothing kept\)/);
    await call('browser_open', { url: `${SITE}/whoami`, session: 'job-a', private: true });
    assert.equal(await who('job-a'), 'not signed in');
    // A profile keeps its cookies: bob's comes back.
    assert.match(await call('browser_close', { session: 'job-b' }), /cookies kept in profile "bob"/);
    const prof = path.join(state, 'profiles', 'bob.json');
    assert.equal(fs.statSync(prof).mode & 0o777, 0o600);
    await call('browser_open', { url: `${SITE}/whoami`, session: 'job-c', private: true, profile: 'bob' });
    assert.equal(await who('job-c'), 'signed in as bob');
    // "main" can't be private; a normal session can't turn private while open.
    assert.match(await call('browser_open', { url: `${SITE}/`, private: true }), /can't be private/);
    await call('browser_open', { url: `${SITE}/`, session: 'plain' });
    assert.match(await call('browser_open', { url: `${SITE}/`, session: 'plain', private: true }), /already open as a normal session/);
    assert.equal(await who('main'), 'signed in as mainuser', 'the profile is untouched');
  } finally {
    await client.close();
    await child(state, STOP).catch(() => {});
  }
});

// ---------------------------------------------------------------- audio
test('4. audio: a tone in one session is heard in its live view only, and nothing is encoded once it closes', { skip: HAVE_PULSE ? false : 'no PulseAudio/ffmpeg here (the agent image has them)' }, async () => {
  const state = newState('audio');
  const port = await freePort();
  const env = { ...process.env, CHROMIUM_PATH: CHROME, WEB_BROWSER_STATE: state, DOWNLOAD_DIR: path.join(state, 'downloads'), KRIYA_BROWSER_AUDIO: '1', PORT: String(port) };
  const srv = spawn(process.execPath, [path.join(DIR, 'server.mjs')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => srv.stdout.once('data', r));
  const { chromium } = await import(`${NM}/playwright-core/index.mjs`);
  const viewer = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  try {
    // Two sessions: "tone" plays 440 Hz (clicked, a user gesture), "quiet" plays nothing.
    await child(state, `
      await B.ensureBrowser();
      for (const s of ['tone', 'quiet']) { const t = new B.Tab(s); await t.attach({ create: true }); await t.cmd('Page.navigate', { url: ${JSON.stringify(SITE)} + (s === 'tone' ? '/tone' : '/') }); }
      await B.sleep(1500); // the guard routes the new sessions' audio to their sinks
      const t = new B.Tab('tone'); await t.attach(); await t.mouse(400, 300); await B.sleep(500);
      console.log(await t.js('document.title'));
      process.exit(0); // the browser keeps running for the live views`, { KRIYA_BROWSER_AUDIO: '1' });
    const open = async (session) => {
      const page = await viewer.newPage();
      await page.goto(`http://127.0.0.1:${port}/?session=${session}`);
      await page.waitForSelector('#audio:not([hidden])', { timeout: 10000 });
      await page.click('#spk');
      return page;
    };
    const tone = await open('tone');
    const quiet = await open('quiet');
    await tone.waitForFunction(() => window.__audioStats().frames > 50, null, { timeout: 15000 });
    await tone.waitForTimeout(1000);
    const heard = await tone.evaluate(() => window.__audioStats());
    const silent = await quiet.evaluate(() => window.__audioStats());
    await tone.screenshot({ path: path.join(OUT, 'audio-live-view.png') });
    results.audio = { tone: heard, quiet: silent };
    assert.ok(heard.rms > 0.05, `the tone is heard: rms ${heard.rms}`);
    assert.ok(Math.abs(heard.freq - 440) < 40, `at 440 Hz: ${heard.freq}`);
    assert.ok(silent.rms < 0.01, `session "quiet" hears nothing: rms ${silent.rms}`);
    let st = await (await fetch(`http://127.0.0.1:${port}/api/status?session=tone`)).json();
    assert.equal(st.audio.encoding, true);
    await tone.close();
    await quiet.close();
    await new Promise((r) => setTimeout(r, 800));
    st = await (await fetch(`http://127.0.0.1:${port}/api/status?session=tone`)).json();
    assert.deepEqual({ listeners: st.audio.listeners, encoding: st.audio.encoding }, { listeners: 0, encoding: false }, 'closed: no encoder');
    // Off in Settings: the stream is refused.
    srv.kill();
    const off = spawn(process.execPath, [path.join(DIR, 'server.mjs')], { env: { ...env, KRIYA_BROWSER_AUDIO: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise((r) => off.stdout.once('data', r));
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/audio?session=tone`)).status, 403);
    off.kill();
  } finally {
    srv.kill();
    await viewer.close();
    await child(state, STOP).catch(() => {});
  }
});

// ---------------------------------------------------------------- virtual display
test('5. virtual display: a normal Chromium on Xvfb, still no automation signs', { skip: HAVE_XVFB ? false : 'no Xvfb here (the agent image has it)' }, async () => {
  const state = newState('display');
  const v = JSON.parse(await child(state, `
    await B.ensureBrowser();
    const t = new B.Tab('main'); await t.attach();
    await t.cmd('Page.navigate', { url: ${JSON.stringify(SITE + '/')} }); await B.sleep(800);
    const v = await t.js('({ ua: navigator.userAgent, webdriver: navigator.webdriver, platform: navigator.platform, outer: [outerWidth, outerHeight], inner: [innerWidth, innerHeight] })');
    const shot = await t.screenshot('png');
    v.shot = shot.data.length;
    v.engine = B.engineState();
    v.versionProduct = (await B.http('/json/version')).Browser;
    ${STOP}
    console.log(JSON.stringify(v));`, { WEB_BROWSER_DISPLAY: 'virtual' }));
  results.display = v;
  assert.equal(v.engine.display, 'virtual');
  assert.ok(!/Headless/.test(v.ua) && !/Headless/.test(v.versionProduct), `${v.ua} / ${v.versionProduct}`);
  assert.equal(v.webdriver, false);
  assert.equal(v.platform, ARCH.token);
  assert.deepEqual(v.inner, [1280, 800]);
  assert.ok(v.outer[1] > v.inner[1], 'a real window: browser UI above the page');
  assert.ok(v.shot > 2000);
});

test('results', () => {
  fs.writeFileSync(path.join(OUT, 'engine-results.json'), JSON.stringify(results, null, 2));
  console.log(`results: ${path.join(OUT, 'engine-results.json')}`);
});
