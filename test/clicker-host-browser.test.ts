import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Frame, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';
import { ownHome } from './ownhome.ts';

// The clicker as a Kriya Host feature (host/clicker.go, server/oneclicker.ts, web/clicker.js clickerFromHost;
// docs/CLICKER.md). A Kriya One server (KRIYA_MODE=one), a signed-in panel with three canvas pages, the focus inside
// the cross-origin canvas page, and one physical press = exactly one action:
//   1. Windows-like (seize:false): a machine joined over the real /host/connect WebSocket sends the bridge's copy of
//      each press, and the same key also reaches the page from the keyboard (before or after the bridge's copy).
//   2. The real thing on Linux: a virtual uinput presenter (a made-up id 3243:0122, named like a Norwii N9S) created in
//      a privileged Docker container on this kernel, the real kriya-host binary (in another container, as this user
//      with the input group) joined with --clicker and learned with --vid/--pid, holding the device with EVIOCGRAB. A
//      key is only sent once the device is verified held (the fixture refuses otherwise), so nothing reaches the
//      desktop session; a plain reader of the node gets none of the keys. Skips without Docker or /dev/uinput.
//   3. The air mouse's click = Talk (0.4.5 N6): a virtual pointer node (3243:0123, made up); the real kriya-host (as
//      root in its container, for /dev/uinput) holds it, turns its click into one Talk and passes the movement and the
//      right button through its own virtual mouse ("Kriya Host clicker pointer"), which the fixture holds, so nothing
//      reaches this machine's desktop.
// Evidence (a transcript and a screenshot) goes to $KRIYA_CLICKER_EVIDENCE when set.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const ROOT = tmpDir('kriya-clickerhost-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-clickerhost-${PORT}`;
const PASSWORD = 'kriya clicker host password';
const MASTER = 'clicker-host-master-token';
const EVIDENCE = process.env.KRIYA_CLICKER_EVIDENCE || '';
const ARCH = process.arch === 'arm64' ? 'arm64' : 'amd64';

const dockerOk = process.platform === 'linux' && fs.existsSync('/dev/uinput') && spawnSync('docker', ['image', 'inspect', 'python:3-slim', 'alpine:3.22'], { stdio: 'ignore' }).status === 0;
const inputGid = (() => {
  try {
    return String(fs.statSync('/dev/input/event0').gid);
  } catch {
    return '';
  }
})();

let server: ChildProcess;
let out = '';
let browser: Browser;
let page: Page;
let cookie = '';
let panelToken = '';
const log: string[] = [];
const note = (s: string) => {
  log.push(`${new Date().toISOString()} ${s}`);
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (e) {
      last = e;
    }
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}\n--- server ---\n${out.slice(-2000)}`);
}
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
};
const api = async (p: string, body?: unknown) => {
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, 'x-upa-panel': panelToken, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, set: r.headers.get('set-cookie'), body: (await r.json().catch(() => null)) as any };
};

const PAGE = (name: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${name}</title>
<script>window.__seen = []; addEventListener('keydown', (e) => window.__seen.push(e.key));</script>
<script src="/_upa/bridge.js"></script></head>
<body style="margin:0;font:16px system-ui"><h1 id="t" style="margin:0;padding:8px">${name}</h1><div style="height:3000px"></div></body></html>`;

const frameSrc = () => page.locator('iframe.frame').getAttribute('src');
const takes = () => page.evaluate(() => (window as any).__takes as number);
const voiceState = () => page.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state as string);
const stopTake = () => page.evaluate(async () => (await import('/ui/voice.js' as any)).stopListening(false));
const ids: Record<string, string> = {};
const onTab = async () => {
  const src = (await frameSrc()) ?? '';
  return Object.keys(ids).find((k) => src.includes(ids[k]!)) ?? '?';
};
async function canvas(name: string): Promise<Frame> {
  await until(`the ${name} page on screen`, async () => (await onTab()) === name && !(await page.locator('iframe.frame.loading').count()));
  return until('its frame', async () => {
    const src = await frameSrc();
    return (src && page.frames().find((x) => !x.isDetached() && x.url() === new URL(src, BASE).href)) || null;
  });
}
async function focusCanvas(name: string) {
  const f = await canvas(name);
  const b = (await (await f.$('#t'))!.boundingBox())!;
  await page.mouse.click(b.x + 200, b.y + b.height / 2);
  await until('the focus in the canvas frame', () => page.evaluate(() => document.activeElement?.tagName === 'IFRAME' && document.activeElement.classList.contains('frame')));
}
async function focusPanel() {
  await page.locator('#messages').click({ position: { x: 20, y: 20 } });
  await until('the focus on the panel', () => page.evaluate(() => document.activeElement?.tagName !== 'IFRAME'));
}
/** After a press: on `name`, and still there a moment later (it didn't act twice). */
async function settlesOn(name: string, why: string) {
  await until(`${why}: on ${name}`, async () => (await onTab()) === name);
  await sleep(900);
  assert.equal(await onTab(), name, `${why}: one step, not two`);
  note(`${why}: on ${name} (once)`);
}

// ---------------------------------------------------------------- a machine's WebSocket (the protocol kriya-host speaks)

async function joinKey(name: string) {
  const c = await api('/api/one/machines/join-code', { label: name, base: BASE });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const r = await fetch(`${BASE}/host/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c.body.code, name, info: { hostname: name, os: 'windows', arch: 'amd64' } }) });
  const j = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(j));
  return { code: c.body.code as string, key: j.key as string };
}
async function fakeMachine(name: string) {
  const { key } = await joinKey(name);
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/host/connect`, { headers: { authorization: `Bearer ${key}` } } as any);
  await new Promise<void>((resolve, reject) => ((ws.onopen = () => resolve()), (ws.onerror = () => reject(new Error('ws refused')))));
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  send({ t: 'hello', info: { hostname: name, os: 'windows', arch: 'amd64' }, caps: { cpus: 1, clicker: { enabled: true, configured: true, seize: false, devices: [] } } });
  let seq = 0;
  const press = (key: string, code: string, down: boolean) => send({ t: 'clicker', ev: { type: 'key', key, code, down, repeat: false, id: `hwin-${++seq}`, at: Date.now(), seize: false } });
  return { ws, send, press, close: () => ws.close() };
}

// ---------------------------------------------------------------- setup

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }));
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), JSON.stringify({ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'Ready.' }) + '\n');
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, { KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_SHARED_DIR: path.join(ROOT, 'shared'), KRIYA_HOST_DIST: path.join(ROOT, 'dist') });
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => {
      out += d;
      if (String(d).includes('upa: http')) resolve();
    });
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  const html = await new Promise<string>((resolve, reject) =>
    http.get(`${BASE}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (res) => {
      let t = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (t += c));
      res.on('end', () => resolve(t));
    }).on('error', reject));
  panelToken = html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await api('/api/one/setup/password', { code, password: PASSWORD });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  const fin = await api('/api/one/setup/finish', {});
  assert.equal(fin.status, 200, JSON.stringify(fin.body));
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  const [name, value] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
  await ctx.addCookies([{ name, value, url: BASE }]);
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(BASE);
  await page.waitForSelector('#messages .msg', { state: 'attached' });
  await page.evaluate(async () => {
    const w = window as any;
    w.__takes = 0;
    (await import('/ui/voice.js' as any)).onTake((what: string) => what === 'start' && w.__takes++);
    localStorage.setItem('upa.clicker.seen', '1');
  });
  for (const n of ['One', 'Two', 'Three']) ids[n] = (await agent('canvas_show', { title: n, html: PAGE(n) })).item_id;
  await agent('canvas_show', { title: 'One', html: PAGE('One'), item_id: ids.One });
  await canvas('One');
});

after(async () => {
  if (EVIDENCE && log.length) {
    fs.mkdirSync(EVIDENCE, { recursive: true });
    fs.writeFileSync(path.join(EVIDENCE, 'transcript.txt'), log.join('\n') + '\n');
  }
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

// ---------------------------------------------------------------- 1. Windows-like: no seize

describe('Kriya Host clicker, no seize (Windows): a press acts once', { skip }, () => {
  test('the bridge copy and the keyboard copy of one press: one tab step, focus on the panel or in the canvas page', { timeout: 120_000 }, async () => {
    const m = await fakeMachine('fakewin');
    m.send({ t: 'clicker', ev: { type: 'hello', source: 'host', enabled: true, configured: true, seize: false, pointer: 'os', devices: [{ name: 'Norwii N9S', vid: '3243', pid: '0122', kind: 'keys', grabbed: false }] } });
    await until('the panel knows the host clicker', () => page.evaluate(async () => (await import('/ui/clicker.js' as any)).hostClickerLive()));
    note('fake Windows machine connected (seize:false)');
    // Focus on the panel; the bridge's copy first, then the keyboard's.
    await focusPanel();
    m.press('PageDown', 'KEY_PAGEDOWN', true);
    await sleep(60);
    await page.keyboard.down('PageDown');
    m.press('PageDown', 'KEY_PAGEDOWN', false);
    await page.keyboard.up('PageDown');
    await settlesOn('Two', 'no seize, panel focused, bridge first');
    // The keyboard's copy first, then the bridge's (it is slower: the network).
    await focusPanel();
    await page.keyboard.down('PageDown');
    await sleep(80);
    m.press('PageDown', 'KEY_PAGEDOWN', true);
    await page.keyboard.up('PageDown');
    m.press('PageDown', 'KEY_PAGEDOWN', false);
    await settlesOn('Three', 'no seize, panel focused, keyboard first');
    // Focus inside the cross-origin canvas page: its bridge.js must not hand the key over too.
    await focusCanvas('Three');
    await page.keyboard.down('PageUp');
    m.press('PageUp', 'KEY_PAGEUP', true);
    await page.keyboard.up('PageUp');
    m.press('PageUp', 'KEY_PAGEUP', false);
    await settlesOn('Two', 'no seize, focus in the canvas page');
    // A resent copy of a press (same id) is dropped by the server.
    m.send({ t: 'clicker', ev: { type: 'key', key: 'PageUp', code: 'KEY_PAGEUP', down: true, id: 'hwin-1', seize: false } });
    await sleep(600);
    assert.equal(await onTab(), 'Two', 'a repeated id does nothing');
    // Disconnected: the keyboard's PageDown is the clicker again.
    m.close();
    await until('the host clicker gone', async () => !(await page.evaluate(async () => (await import('/ui/clicker.js' as any)).hostClickerLive())));
    await focusPanel();
    await page.keyboard.press('PageDown');
    await settlesOn('Three', 'host clicker gone, the keyboard acts');
    await page.keyboard.press('PageUp');
    await page.keyboard.press('PageUp');
    await settlesOn('One', 'back to the first tab');
  });
});

// ---------------------------------------------------------------- 2. Linux: a virtual uinput presenter, the real kriya-host

function buildBinary(): string | null {
  const dir = path.join(ROOT, 'dist');
  const built = path.join(dir, `kriya-host-linux-${ARCH}`);
  if (fs.existsSync(built)) return built; // the other Linux test built it already
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync(path.join(REPO, 'host', 'build.sh'), [dir], { env: { ...process.env, KRIYA_HOST_TARGETS: `linux/${ARCH}` }, encoding: 'utf8', timeout: 400_000 });
  const bin = path.join(dir, `kriya-host-linux-${ARCH}`);
  return r.status === 0 && fs.existsSync(bin) ? bin : null;
}

class Lines {
  buf = '';
  lines: string[] = [];
  feed(d: Buffer | string) {
    this.buf += d;
    const parts = this.buf.split('\n');
    this.buf = parts.pop()!;
    this.lines.push(...parts);
  }
  async wait(re: RegExp, what: string, ms = 20_000): Promise<RegExpMatchArray> {
    return until(what, () => {
      for (let i = 0; i < this.lines.length; i++) {
        const m = this.lines[i]!.match(re);
        if (m) return (this.lines.splice(0, i + 1), m);
      }
      return null;
    }, ms);
  }
}

describe('Kriya Host clicker on Linux: a virtual uinput presenter, held by the real kriya-host', { skip: skip || (!dockerOk ? 'needs Docker (python:3-slim, alpine:3.22) and /dev/uinput' : !inputGid ? 'no /dev/input/event0' : false) }, () => {
  const tag = `kriya-clicker-test-${PORT}`;
  let dev: ChildProcess | null = null;
  let host: ChildProcess | null = null;
  const devOut = new Lines();
  const hostOut = new Lines();
  const kh = (bin: string, khome: string, args: string[], name: string, interactive = false) => [
    'run', '--rm', ...(interactive ? ['-i'] : []), '--name', name, '--privileged', '--network', 'host', '-u', `${process.getuid!()}:${process.getgid!()}`, '--group-add', inputGid,
    '-v', '/dev/input:/dev/input', '-v', `${bin}:/kriya-host:ro`, '-v', `${khome}:/khome`, '-e', 'KRIYA_HOST_HOME=/khome', '-e', 'HOME=/khome', 'alpine:3.22', '/kriya-host', ...args,
  ];

  after(() => {
    // The device first is never alone: kriya-host stopping releases the grab, but no key is sent after that.
    if (dev) {
      dev.stdin!.end('quit\n');
      spawnSync('docker', ['rm', '-f', `${tag}-dev`], { stdio: 'ignore' });
    }
    host?.kill();
    spawnSync('docker', ['rm', '-f', `${tag}-host`], { stdio: 'ignore' });
  });

  test('PageDown / PageUp / Tab / Enter on the presenter, focus in the canvas page: next, prev, talk, answer, each once; nothing leaks', { timeout: 600_000 }, async () => {
    const bin = buildBinary();
    assert.ok(bin, 'host/build.sh built kriya-host');
    const khome = path.join(ROOT, 'khome');
    fs.mkdirSync(khome, { recursive: true, mode: 0o700 });
    const { code } = await (async () => {
      const c = await api('/api/one/machines/join-code', { label: 'uinput box', base: BASE });
      return { code: c.body.code as string };
    })();
    const j = spawnSync('docker', kh(bin!, khome, ['join', BASE, code, '--name', 'uitest', '--root', '/khome/jobs', '--clicker', '--no-start'], `${tag}-join`), { encoding: 'utf8', timeout: 60_000 });
    assert.equal(j.status, 0, j.stderr + j.stdout);
    note(`kriya-host join: ${j.stdout.trim()}`);
    const l = spawnSync('docker', kh(bin!, khome, ['clicker', 'learn', '--vid', '0x3243', '--pid', '0x0122'], `${tag}-learn`), { encoding: 'utf8', timeout: 60_000 });
    assert.equal(l.status, 0, l.stderr + l.stdout);
    note(`kriya-host clicker learn: ${l.stdout.trim()}`);
    // The virtual presenter (made-up id 3243:0122).
    dev = spawn('docker', ['run', '--rm', '-i', '--name', `${tag}-dev`, '--privileged', '-v', '/dev:/dev', '-v', `${path.join(REPO, 'test', 'fixtures')}:/fx:ro`, 'python:3-slim', 'python3', '-u', '/fx/uinput-clicker.py'], { stdio: ['pipe', 'pipe', 'pipe'] });
    dev.stdout!.on('data', (d) => devOut.feed(d));
    dev.stderr!.on('data', (d) => note(`uinput: ${String(d).trim()}`));
    const node = (await devOut.wait(/^ready (event\d+)/, 'the virtual presenter', 60_000))[1]!;
    note(`virtual presenter /dev/input/${node} (3243:0122, made up)`);
    host = spawn('docker', kh(bin!, khome, ['run'], `${tag}-host`), { stdio: ['ignore', 'pipe', 'pipe'] });
    host.stdout!.on('data', (d) => hostOut.feed(d));
    host.stderr!.on('data', (d) => (hostOut.feed(d), note(`kriya-host: ${String(d).trim()}`)));
    await hostOut.wait(new RegExp(`/dev/input/${node} 3243:0122 .* grabbed`), 'kriya-host grabbing the presenter', 60_000);
    dev.stdin!.write('grabbed\n');
    assert.equal((await devOut.wait(/^grabbed (\w+)/, 'the grab check'))[1], 'yes', 'held exclusively before any key is sent');
    await until('the panel knows the host clicker', () => page.evaluate(async () => (await import('/ui/clicker.js' as any)).hostClickerLive()), 20_000);
    const st = await api('/api/one/clicker');
    note(`GET /api/one/clicker: ${JSON.stringify(st.body)}`);
    assert.equal(st.body.machines.find((x: any) => x.machine === 'uitest')?.devices?.[0]?.grabbed, true);

    const key = async (k: string) => {
      dev!.stdin!.write(`key ${k}\n`);
      assert.equal((await devOut.wait(/^(sent|refused)/, `the ${k} press`))[1], 'sent');
      note(`pressed ${k} on the virtual presenter`);
    };
    await focusCanvas('One');
    await key('KEY_PAGEDOWN');
    await settlesOn('Two', 'presenter PageDown, focus in the canvas page');
    await focusCanvas('Two');
    await key('KEY_PAGEUP');
    await settlesOn('One', 'presenter PageUp, focus in the canvas page');
    // Tab: talk to the assistant (a take starts), once.
    await focusCanvas('One');
    const t0 = await takes();
    await key('KEY_TAB');
    await until('a take (talk)', async () => (await takes()) === t0 + 1);
    await sleep(800);
    assert.equal(await takes(), t0 + 1, 'talk started once');
    note(`presenter Tab: talk (voice ${await voiceState()})`);
    await stopTake();
    await until('idle', async () => (await voiceState()) === 'idle');
    // Enter: answer the item on screen.
    await focusCanvas('One');
    await key('KEY_ENTER');
    await until('a take (answer)', async () => (await takes()) === t0 + 2);
    const overlay = (await page.locator('#voice-overlay').textContent()) ?? '';
    assert.match(overlay, /One/, 'answering the item on screen');
    note(`presenter Enter: answer (${overlay.replace(/\s+/g, ' ').trim().slice(0, 80)})`);
    if (EVIDENCE) {
      fs.mkdirSync(EVIDENCE, { recursive: true });
      await page.screenshot({ path: path.join(EVIDENCE, 'panel-answer.png') });
    }
    await sleep(800);
    assert.equal(await takes(), t0 + 2, 'answer started once');
    await stopTake();
    // The canvas page never saw a key; a plain reader of the node got none either.
    const seen = await (await canvas('One')).evaluate(() => (window as any).__seen as string[]);
    assert.deepEqual(seen, [], 'no key reached the canvas page');
    dev.stdin!.write('leaked\n');
    assert.equal((await devOut.wait(/^leaked (\d+)/, 'the leak check'))[1], '0', 'no key reached any other reader');
    note('leak check: 0 key events reached any other reader of the node');
    // Unplug: the device goes, kriya-host says so.
    dev.stdin!.end('quit\n');
    await devOut.wait(/^destroyed/, 'the device destroyed');
    await hostOut.wait(/gone/, 'kriya-host noticing the unplug', 20_000);
    note('virtual presenter destroyed; kriya-host noticed');
    dev = null;
  });
});

// ---------------------------------------------------------------- 3. Linux: the air mouse's click = Talk (0.4.5 N6)

describe('Kriya Host clicker on Linux: the air mouse\'s click is Talk, its movement goes back to the desktop', { skip: skip || (!dockerOk ? 'needs Docker (python:3-slim, alpine:3.22) and /dev/uinput' : false) }, () => {
  const tag = `kriya-airmouse-test-${PORT}`;
  let dev: ChildProcess | null = null;
  let host: ChildProcess | null = null;
  const devOut = new Lines();
  const hostOut = new Lines();
  const khome = path.join(ROOT, 'khome-air');
  // kriya-host as root in its container: it needs /dev/uinput (root-only here) for the virtual mouse.
  const kh = (bin: string, args: string[], name: string, root = false) => [
    'run', '--rm', '--name', name, '--privileged', '--network', 'host', '-u', root ? '0:0' : `${process.getuid!()}:${process.getgid!()}`, ...(inputGid && !root ? ['--group-add', inputGid] : []),
    '-v', '/dev/input:/dev/input', ...(root ? ['-v', '/dev/uinput:/dev/uinput'] : []), '-v', `${bin}:/kriya-host:ro`, '-v', `${khome}:/khome`, '-e', 'KRIYA_HOST_HOME=/khome', '-e', 'HOME=/khome', 'alpine:3.22', '/kriya-host', ...args,
  ];

  after(() => {
    if (dev) {
      dev.stdin!.end('quit\n');
      spawnSync('docker', ['rm', '-f', `${tag}-dev`], { stdio: 'ignore' });
    }
    host?.kill();
    spawnSync('docker', ['rm', '-f', `${tag}-host`], { stdio: 'ignore' });
    // What root wrote there goes back to this user (the temp folder is removed after).
    spawnSync('docker', ['run', '--rm', '-v', `${khome}:/khome`, 'alpine:3.22', 'chown', '-R', `${process.getuid!()}:${process.getgid!()}`, '/khome'], { stdio: 'ignore' });
  });

  test('a click: one take; the movement and the right button come out of the virtual mouse; the left click never does', { timeout: 600_000 }, async () => {
    const bin = buildBinary();
    assert.ok(bin, 'host/build.sh built kriya-host');
    fs.mkdirSync(khome, { recursive: true, mode: 0o700 });
    const c = await api('/api/one/machines/join-code', { label: 'air mouse box', base: BASE });
    const j = spawnSync('docker', kh(bin!, ['join', BASE, c.body.code, '--name', 'airtest', '--root', '/khome/jobs', '--clicker', '--no-start'], `${tag}-join`), { encoding: 'utf8', timeout: 60_000 });
    assert.equal(j.status, 0, j.stderr + j.stdout);
    const l = spawnSync('docker', kh(bin!, ['clicker', 'learn', '--vid', '0x3243', '--pid', '0x0123'], `${tag}-learn`), { encoding: 'utf8', timeout: 60_000 });
    assert.equal(l.status, 0, l.stderr + l.stdout);
    dev = spawn('docker', ['run', '--rm', '-i', '--name', `${tag}-dev`, '--privileged', '-v', '/dev:/dev', '-v', `${path.join(REPO, 'test', 'fixtures')}:/fx:ro`, 'python:3-slim', 'python3', '-u', '/fx/uinput-airmouse.py'], { stdio: ['pipe', 'pipe', 'pipe'] });
    dev.stdout!.on('data', (d) => devOut.feed(d));
    dev.stderr!.on('data', (d) => note(`airmouse: ${String(d).trim()}`));
    const node = (await devOut.wait(/^ready (event\d+)/, 'the virtual air mouse', 60_000))[1]!;
    note(`virtual air mouse /dev/input/${node} (3243:0123, made up)`);
    host = spawn('docker', kh(bin!, ['run'], `${tag}-host`, true), { stdio: ['ignore', 'pipe', 'pipe'] });
    host.stdout!.on('data', (d) => hostOut.feed(d));
    host.stderr!.on('data', (d) => (hostOut.feed(d), note(`kriya-host: ${String(d).trim()}`)));
    await hostOut.wait(new RegExp(`/dev/input/${node} 3243:0123 .*its click is Talk`), 'kriya-host taking the air mouse', 60_000);
    dev.stdin!.write('out\n');
    const outNode = (await devOut.wait(/^out (\S+)/, 'kriya-host\'s virtual mouse'))[1];
    assert.notEqual(outNode, 'none', 'kriya-host made its virtual mouse');
    dev.stdin!.write('grabbed\n');
    assert.equal((await devOut.wait(/^grabbed (\w+)/, 'the grab check'))[1], 'yes', 'the air mouse is held by kriya-host');
    await until('the panel knows the air click', async () => (await api('/api/one/clicker')).body.machines.find((x: any) => x.machine === 'airtest')?.airClick === 'talk', 20_000);
    const act = async (what: string) => {
      dev!.stdin!.write(`${what}\n`);
      assert.equal((await devOut.wait(/^(sent|refused)/, `the ${what}`))[1], 'sent');
    };
    await focusPanel();
    await sleep(1300); // past the last test's double-press window
    const t0 = await takes();
    await act('move');
    await act('click');
    await until('a take from the air click', async () => (await takes()) === t0 + 1);
    await sleep(900);
    assert.equal(await takes(), t0 + 1, 'one click, one take');
    note(`air click: one take (voice ${await voiceState()})`);
    await stopTake();
    await act('rclick');
    dev.stdin!.write('seen\n');
    const seen = (await devOut.wait(/^seen (.*)/, 'what came out'))[1]!;
    note(`out of kriya-host's virtual mouse: ${seen}`);
    assert.match(seen, /dx=3 dy=-2 left=0 right=2/, 'the movement and the right button passed through; the left click did not');
    dev.stdin!.write('leaked\n');
    assert.equal((await devOut.wait(/^leaked (\d+)/, 'the leak check'))[1], '0', 'no event reached another reader of the node');
    dev.stdin!.end('quit\n');
    await devOut.wait(/^destroyed/, 'the device destroyed');
    await hostOut.wait(/gone/, 'kriya-host noticing the unplug', 20_000);
    dev = null;
  });
});
