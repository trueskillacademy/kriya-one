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

// F8 (talk to the assistant, clicker-map.js's one global key) from anywhere in Kriya One's chat (item U6): with the
// focus in the composer, on a button, in a canvas page (its bridge hands F8 over), in a text box inside that canvas
// page, and with nothing focused. Kriya One mode, voice in this browser (the default), headless Chromium with a fake
// mic. Skips without Chromium.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const REPO = path.resolve(import.meta.dirname, '..');
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const ROOT = tmpDir('kriya-talkkey-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-talkkey-${PORT}`;
const PASSWORD = 'talk key password';
const TOKEN = 'talkkey-test-token';

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;
let page: Page;
const errors: string[] = [];

function navigate(p: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
}
async function call(method: string, p: string, body?: unknown) {
  const token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method, headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
}
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v as NonNullable<T>;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const voiceState = () => page.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state as string);
const takes = () => page.evaluate(() => (window as any).__takes as number);
const cancel = async () => {
  await page.evaluate(async () => (await import('/ui/voice.js' as any)).stopListening(false));
  await until('idle', async () => (await voiceState()) === 'idle');
};
/** F8 starts a take, and a second F8 (from the same place) sends it. */
async function f8Talks(where: string) {
  const t0 = await takes();
  await page.keyboard.press('F8');
  await until(`a take from F8 (${where})`, async () => (await takes()) === t0 + 1 && (await voiceState()) === 'rec');
  await cancel();
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Canvas</title>
<script>window.__seen = []; addEventListener('keydown', (e) => window.__seen.push(e.key));
addEventListener('message', (e) => { if (e.data && e.data.upa === 'clicker-keys') window.__keys = e.data.keys; });</script>
<script src="/_upa/bridge.js"></script></head>
<body style="margin:0;font:16px system-ui"><h1 id="t" style="margin:0;padding:8px">A canvas page</h1>
<input id="in" style="margin:8px;width:200px"><textarea id="ta" style="margin:8px"></textarea></body></html>`;

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', CLAUDE_CONFIG_DIR: path.join(ROOT, 'claude-never'), UPA_TMUX_SOCKET: SOCKET, KRIYA_ONE_HEALTH_MS: '0' };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  assert.ok(code, 'the setup code in the log');
  for (const [p, b] of [['/api/one/setup/password', { code, password: PASSWORD }], ['/api/one/brand', { name: 'Asha', org: '' }], ['/api/one/setup/finish', {}]] as const) assert.ok((await call('POST', p, b)).status < 300, p);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/login`);
  await page.fill('input[type=password]', PASSWORD);
  await page.press('input[type=password]', 'Enter');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  await page.goto(BASE);
  await page.waitForSelector('#input', { state: 'attached' });
  await page.evaluate(async () => {
    const w = window as any;
    w.__takes = 0;
    (await import('/ui/voice.js' as any)).onTake((what: string) => what === 'start' && w.__takes++);
  });
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.exitCode !== null ? r() : (server!.once('exit', () => r()), server!.kill())));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

describe('F8 talks from anywhere in Kriya One', { skip }, () => {
  test('nothing focused, and the focus in the composer (empty, and with text in it)', { timeout: 60_000 }, async () => {
    await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
    await f8Talks('the page');
    await page.focus('#input');
    await f8Talks('the empty composer');
    await page.fill('#input', 'half a thought');
    await page.focus('#input');
    await f8Talks('the composer with text');
    assert.equal(await page.inputValue('#input'), 'half a thought', 'the composer keeps its text');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'input', 'and the focus');
    await page.fill('#input', '');
  });

  test('the focus on a button of the top bar', { timeout: 60_000 }, async () => {
    await page.focus('#btn-speak');
    await f8Talks('a button');
  });

  test('the focus in a canvas page, and in a text box inside it', { timeout: 90_000 }, async () => {
    await agent('canvas_show', { title: 'Canvas', html: PAGE });
    const frame: Frame = await until('the canvas page with the panel\'s keys', async () => {
      const src = await page.locator('iframe.frame').getAttribute('src');
      if (!src || (await page.locator('iframe.frame.loading').count())) return null;
      const f = page.frames().find((x) => !x.isDetached() && x.url() === new URL(src, BASE).href);
      return f && (await f.evaluate(() => Array.isArray((window as any).__keys) && (window as any).__keys.length > 0)) ? f : null;
    }, 30_000);
    const keys = await frame.evaluate(() => (window as any).__keys as string[]);
    assert.ok(keys.includes('F8'), `the panel hands F8 to canvas pages: ${keys.join()}`);
    const h1 = (await (await frame.$('#t'))!.boundingBox())!;
    await page.mouse.click(h1.x + 40, h1.y + h1.height / 2);
    await until('the focus in the canvas frame', () => page.evaluate(() => document.activeElement?.tagName === 'IFRAME'));
    await f8Talks('the canvas page');
    for (const sel of ['#in', '#ta']) {
      await frame.focus(sel);
      await frame.fill(sel, 'typing');
      await f8Talks(`a ${sel} in the canvas page`);
      assert.equal(await frame.inputValue(sel), 'typing');
    }
  });

  // A Kriya Host clicker on the desk (it holds the presenter, so canvas pages stop handing the presenter's keys over):
  // F8 on the keyboard is no presenter key, and must still reach the panel from a canvas page (the founder's desk).
  test('with a Kriya Host clicker connected, F8 still talks from inside a canvas page', { timeout: 60_000 }, async () => {
    await page.evaluate(async () => (await import('/ui/clicker.js' as any)).clickerFromHost({ type: 'hello', devices: [{ name: 'Norwii presenter' }], configured: true, seize: true, enabled: true }, { machine: 'desk', label: 'Desk', mine: true }));
    const src = await page.locator('iframe.frame').getAttribute('src');
    const frame = page.frames().find((x) => !x.isDetached() && x.url() === new URL(src!, BASE).href)!;
    await until('the panel\'s new keys in the page', () => frame.evaluate(() => { const k = (window as any).__keys as string[]; return k.includes('F8') && !k.includes('PageDown'); }));
    const h1 = (await (await frame.$('#t'))!.boundingBox())!;
    await page.mouse.click(h1.x + 40, h1.y + h1.height / 2);
    await until('the focus in the canvas frame', () => page.evaluate(() => document.activeElement?.tagName === 'IFRAME'));
    await f8Talks('a canvas page, Kriya Host clicker connected');
    await frame.focus('#ta');
    await f8Talks('a text box in a canvas page, Kriya Host clicker connected');
    // The presenter's own keys still come only from Kriya Host: a PageDown in the page is the page's.
    const before = await page.locator('iframe.frame').getAttribute('src');
    await page.keyboard.press('PageDown');
    await sleep(400);
    assert.equal(await page.locator('iframe.frame').getAttribute('src'), before);
  });

  test('no page errors', () => assert.deepEqual(errors, []));
});
