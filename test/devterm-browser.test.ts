// 0.4.17 DEVTERM in a real Chromium against the real server (KRIYA_MODE=one): the ⋯ menu has "Agent console" (the
// read-only mirror, called Terminal before) and a new "Terminal" (server/devterm.ts, web/app/devterm.js); the first
// open shows the one-screen warning (Cancel goes back, Open terminal opens it), then a real shell in xterm.js; light
// and dark. Screenshots: DEVTERM_SHOTS (a folder), else none.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';

const CHROME = process.env.CHROMIUM_PATH ?? '';
// The screen is the xterm.js of the image's VS Code (code-server); outside the image, KRIYA_XTERM_DIR names a copy.
const XTERM = [process.env.KRIYA_XTERM_DIR, '/opt/code-server/lib/vscode/node_modules/@xterm/xterm'].find((d) => d && fs.existsSync(path.join(d, 'lib', 'xterm.mjs')));
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : !XTERM ? 'no xterm.js (KRIYA_XTERM_DIR)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-devterm-browser-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://localhost:${PORT}`;
const SOCKET = `upa-test-devterm-b-${PORT}`;
const PASSWORD = 'developer terminal browser password';
const SHOTS = process.env.DEVTERM_SHOTS || '';
const NAV = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };
const WARNING = 'This shell is not limited: anything you run can change or break this Kriya One; your vault and sign-ins are still yours to protect.';

let server: ChildProcess | null = null;
let out = '';
let browser: Browser;
let cookie = '';
const errors: string[] = [];

function get(p: string, headers: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(BASE + p, { headers }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
}
const tokenOf = (html: string) => html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
const post = async (p: string, body: unknown) => {
  const token = tokenOf(await get('/', { ...NAV, cookie }));
  return fetch(BASE + p, { method: 'POST', headers: { cookie, 'x-upa-panel': token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
};
const shot = async (p: Page, name: string, el?: string) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await (el ? p.locator(el).first().screenshot({ path: path.join(SHOTS, name) }) : p.screenshot({ path: path.join(SHOTS, name) }));
};

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'home'), { recursive: true });
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, { KRIYA_MODE: 'one', HOME: path.join(ROOT, 'home'), UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_SHARED_DIR: path.join(ROOT, 'shared'), KRIYA_XTERM_DIR: XTERM });
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  const r = await fetch(`${BASE}/api/one/setup/password`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-upa-panel': tokenOf(await get('/setup', NAV)) }, body: JSON.stringify({ code, password: PASSWORD }) });
  assert.equal(r.status, 200);
  cookie = r.headers.get('set-cookie')!.split(';')[0]!;
  const fin = await fetch(`${BASE}/api/one/setup/finish`, { method: 'POST', headers: { cookie, 'x-upa-panel': tokenOf(await get('/setup', { ...NAV, cookie })), 'content-type': 'application/json' }, body: '{}' });
  assert.equal(fin.status, 200);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

async function panel(scheme: 'light' | 'dark'): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: scheme });
  await ctx.route(/huggingface\.co|\/voice-models\//, () => {});
  const [name, value] = cookie.split('=');
  await ctx.addCookies([{ name: name!, value: value!, url: BASE }]);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${scheme}: ${e.message}`));
  await p.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await p.locator('#btn-more').waitFor();
  return p;
}

const viewIds = (p: Page) => p.locator('.lp-menu [role=menuitemradio]').evaluateAll((els) => els.map((e) => [e.getAttribute('data-view'), e.textContent?.trim()]));

for (const scheme of ['light', 'dark'] as const) {
  test(`${scheme}: ⋯ has Agent console and Terminal; the warning first (Cancel, Open terminal); a real shell`, { skip, timeout: 90_000 }, async () => {
    // Each pass starts from "warning not seen".
    assert.equal((await post('/api/devterm', { acknowledged: false })).status, 200);
    const p = await panel(scheme);
    await p.click('#btn-more');
    await p.locator('.lp-menu [data-view="devterm"]').waitFor();
    const ids = await viewIds(p);
    assert.deepEqual(ids.map((x) => x[0]), ['workers', 'tools', 'memory', 'console', 'devterm', 'trash', 'one-settings']);
    assert.match(String(ids.find((x) => x[0] === 'console')![1]), /^Agent console$/);
    assert.match(String(ids.find((x) => x[0] === 'devterm')![1]), /^Terminal$/);
    await shot(p, `devterm-menu-${scheme}.png`);

    // The Agent console is the mirror it was.
    await p.locator('.lp-menu [data-view="console"]').click();
    await p.locator('.term-wrap pre.term').waitFor();
    await p.locator('#view-chip', { hasText: 'Agent console' }).waitFor();

    // Terminal: the warning, word for word; Cancel goes back to the canvas.
    await p.click('#btn-more');
    await p.locator('.lp-menu [data-view="devterm"]').click();
    await p.locator('.devterm-warn').waitFor();
    assert.equal((await p.locator('.devterm-warn-main').textContent())?.trim(), WARNING);
    assert.equal(await p.locator('.devterm-warn button').allTextContents().then((t) => t.map((s) => s.trim()).join(' | ')), 'Cancel | Open terminal');
    await shot(p, `devterm-warning-${scheme}.png`);
    await p.locator('[data-devterm="cancel"]').click();
    await p.locator('.devterm-warn').waitFor({ state: 'detached' });
    assert.equal(await p.locator('#view-chip').isHidden(), true, 'back to the canvas');

    // Open terminal: a shell in xterm.js; what is typed runs.
    await p.click('#btn-more');
    await p.locator('.lp-menu [data-view="devterm"]').click();
    await p.locator('[data-devterm="open"]').click();
    await p.locator('.devterm-screen .xterm').waitFor();
    await p.locator('.devterm-status', { hasText: 'Connected' }).waitFor();
    await p.locator('.devterm-screen .xterm-rows', { hasText: 'kriya-terminal' }).waitFor({ timeout: 15_000 });
    await p.keyboard.type(`echo "hello from the ${scheme} terminal: $((40+2))"; whoami | wc -l`);
    await p.keyboard.press('Enter');
    await p.locator('.devterm-screen .xterm-rows', { hasText: `hello from the ${scheme} terminal: 42` }).waitFor();
    await shot(p, `devterm-terminal-${scheme}.png`);
    assert.equal((await (await fetch(`${BASE}/api/devterm`, { headers: { cookie } })).json()).acknowledged, true, 'Open terminal recorded the warning as seen');

    // Leaving the view keeps the session; End closes it.
    await p.locator('#view-chip .x').click();
    await p.click('#btn-more');
    await p.locator('.lp-menu [data-view="devterm"]').click();
    await p.locator('.devterm-screen .xterm-rows', { hasText: `hello from the ${scheme} terminal: 42` }).waitFor();
    await p.locator('[data-devterm="end"]').click();
    await p.locator('.devterm-status', { hasText: 'Session ended' }).waitFor();
    await p.locator('[data-devterm="new"]').waitFor();
    assert.deepEqual(errors, []);
    await p.context().close();
  });
}

test('Settings → Code & files: the Developer terminal switch takes Terminal out of the ⋯ menu', { skip, timeout: 60_000 }, async () => {
  const p = await panel('light');
  await p.goto(`${BASE}/setup#settings/code`, { waitUntil: 'domcontentloaded' });
  const card = p.locator('#devterm');
  await card.locator('input[name=devterm-enabled]').waitFor();
  assert.equal(await card.locator('input[name=devterm-enabled]').isChecked(), true, 'on by default');
  await card.locator('text=Show it again').waitFor();
  assert.doesNotMatch((await card.textContent())!, /null|undefined/);
  await shot(p, 'devterm-settings-light.png', '#devterm');
  await card.locator('input[name=devterm-enabled]').uncheck();
  await card.locator('.msg', { hasText: 'Off' }).waitFor();
  await p.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await p.click('#btn-more');
  await p.locator('.lp-menu [data-view="console"]').waitFor();
  assert.equal(await p.locator('.lp-menu [data-view="devterm"]').count(), 0, 'no Terminal when it is off');
  assert.equal((await post('/api/devterm', { enabled: true })).status, 200);
  await p.context().close();
});
