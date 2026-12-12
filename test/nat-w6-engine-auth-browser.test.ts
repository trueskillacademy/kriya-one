import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

// Wave 6 · Workstream B in a real Chromium against the real server (KRIYA_MODE=one). The fake agy is the real
// field builds: it reports 1.5.28 though Kriya pins 1.5.16 (the founder's Mac), has no `agy logout` (agy 1.5.26 for
// Windows, oldwindows), and keeps a terminal's sign-in in the OS user's credential store (outside every HOME), its file
// store only with AGY_CLI_FORCE_FILE_TOKEN_STORAGE.
//   NAT-AGY7: the engine row shows the version that ran, the pin second, and the opened engine says why they differ.
//   NAT-AGY6 (C3): a sign-in only in the OS store: the row and the Sign-ins tile say so without opening anything.
//   NAT-AGY5 (C1): Sign out leaves that store's sign-in: the box says so and offers Force sign out, whose confirm names
//   the store. KRIYA_AGY_SHOTS=<folder>: light and dark screenshots.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-w6-auth-');
const HOME = path.join(ROOT, 'agent');
const AGY_HOME = path.join(ROOT, 'agy-home');
const TOKEN = path.join(AGY_HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
const CONTROL = path.join(ROOT, 'agy-control.json');
const KEYCHAIN = path.join(ROOT, 'os-store-item'); // the OS credential store: by OS user, not by HOME
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-w6-auth-${PORT}`;
const PASSWORD = 'agy sign out';
const SHOTS = process.env.KRIYA_AGY_SHOTS ?? '';

const FAKE_CLAUDE = path.join(ROOT, 'fake-claude.mjs');
fs.writeFileSync(FAKE_CLAUDE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
const CLAUDE_DIR = path.join(ROOT, 'claude');
fs.mkdirSync(CLAUDE_DIR, { recursive: true });
fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{"fake":true}');
// agy: signed in = its file store has the token (forced, as Kriya runs it); `logout` empties it unless "stubborn".
const FAKE_AGY = path.join(ROOT, 'bin', 'agy');
fs.mkdirSync(path.dirname(FAKE_AGY), { recursive: true });
fs.writeFileSync(
  FAKE_AGY,
  `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const a = process.argv.slice(2);
const ctl = fs.existsSync(${JSON.stringify(CONTROL)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(CONTROL)}, 'utf8')) : {};
const file = path.join(process.env.HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
const forced = process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === 'true';
const on = () => fs.existsSync(file) || (!forced && fs.existsSync(${JSON.stringify(KEYCHAIN)}));
if (a[0] === '--version') { console.log('1.5.28'); process.exit(0); }
if (a[0] === '--help') { console.log('Available subcommands:\\n  models          List available models'); process.exit(0); }
if (a[0] === 'models') { console.log('Fetching available models...'); if (!on()) { console.error('Error: Please sign in to view available models.'); process.exit(1); } console.log('gemini-4-neon-high\\tGemini 4 Neon (High)'); process.exit(0); }
if (a[0] === '-p' && a[1] === '/usage') { if (!on()) process.exit(1); process.stdout.write(fs.readFileSync(${JSON.stringify(path.join(REPO, 'test', 'fixtures', 'agy', 'usage-1.5.16.json'))}, 'utf8')); process.exit(0); }
console.error("error: unexpected argument '" + a[0] + "' found");
process.exit(2);
`,
  { mode: 0o755 },
);
const signInAgy = () => (fs.mkdirSync(path.dirname(TOKEN), { recursive: true }), fs.writeFileSync(TOKEN, 'token'));
signInAgy();

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;
const contexts: BrowserContext[] = [];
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
async function post(p: string, body: unknown) {
  const token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  assert.ok(r.status < 300, `${p}: ${r.status} ${await r.text()}`);
}

/** The server asks agy again now (Settings' refresh): its last answer is otherwise kept a minute. */
async function refresh() {
  const token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(`${BASE}/api/one/engines?refresh=1`, { headers: { cookie, 'x-upa-panel': token } });
  assert.equal(r.status, 200);
}

before(async () => {
  if (skip) return;
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE_CLAUDE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET, KRIYA_ONE_HEALTH_MS: '0', UPA_CODEX_AUTH_DIR: path.join(ROOT, 'codex-auth'), UPA_AGY_HOME: AGY_HOME, UPA_AGY_BIN: FAKE_AGY };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_MODEL_URL', 'KRIYA_ONE_MODEL', 'KRIYA_ONE_CONTAINER', 'AGY_ADC_AUTH', 'GOOGLE_APPLICATION_CREDENTIALS']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  assert.ok(code, 'the setup code in the log');
  await post('/api/one/setup/password', { code, password: PASSWORD });
  await post('/api/one/brand', { name: 'Asha', org: 'Acme Bakes' });
  await post('/api/one/setup/finish', {});
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  if (process.env.DEBUG_AGY) console.log(out.slice(-4000));
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function signedIn(dark = false): Promise<Page> {
  const tag = dark ? 'dark' : 'light';
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, colorScheme: dark ? 'dark' : 'light', reducedMotion: 'reduce' });
  contexts.push(ctx);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${tag}: ${e.message}`));
  if (process.env.DEBUG_AGY) p.on('requestfinished', (r) => { const t = r.timing(); if (t.responseEnd > 1500) console.log('SLOW', Math.round(t.responseEnd), r.method(), r.url().replace(BASE, '')); });
  p.on('console', (m) => /Content Security Policy/i.test(m.text()) && errors.push(`${tag} CSP: ${m.text().slice(0, 160)}`));
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  return p;
}
const row = (p: Page, id: string) => p.locator(`#engines [data-engine-row=${id}]`);
const agyChip = (p: Page) => row(p, 'agy').locator('.eng-chips .k-chip').first();
async function enginesPage(p: Page) {
  await p.goto(`${BASE}/setup#settings/assistant/engines`);
  await p.waitForFunction(() => /(^|[^t] )signed in/.test(document.querySelector('#engines [data-engine-row=agy] .eng-chips')?.textContent ?? ''), null, { timeout: 30_000 });
}
const confirmDialog = async (p: Page, ok: string) => {
  const d = p.locator('dialog[open]');
  await d.waitFor();
  await d.locator(`button:has-text("${ok}")`).last().click();
};

const shot = (dark: boolean, name: string) => (SHOTS ? path.join(SHOTS, `${name}-${dark ? 'dark' : 'light'}.png`) : '');

test('NAT-AGY7: the row shows the version that ran (1.5.28) with the pin second; the opened engine says why (light + dark)', { skip, timeout: 90_000 }, async () => {
  await refresh();
  for (const dark of [false, true]) {
    const p = await signedIn(dark);
    await enginesPage(p);
    const sum = row(p, 'agy').locator('[data-engine-sum=agy]');
    await p.waitForFunction(() => /version 1\.5\.28/.test(document.querySelector('[data-engine-sum=agy]')?.textContent ?? ''), null, { timeout: 30_000 });
    assert.match((await sum.textContent())!, /version 1\.5\.28 \(Kriya tested 1\.5\.16\)/);
    await row(p, 'agy').locator('button[data-act=engine-open]').click();
    const v = row(p, 'agy').locator('[data-engine-version=agy]');
    await v.waitFor();
    assert.match((await v.textContent())!, /Installed: Antigravity 1\.5\.28\. Kriya One is tested with 1\.5\.16\. Antigravity updates itself when you use it outside Kriya; Kriya’s own runs never update it\./);
    if (SHOTS) await row(p, 'agy').screenshot({ path: shot(dark, 'engines-agy-version') });
    await p.close();
  }
  assert.deepEqual(errors, []);
});

test('NAT-AGY5 + AGY6: Sign out leaves the OS-store sign-in: the box says so and offers Force (its confirm names the store); the row and tile carry the note (light + dark)', { skip, timeout: 120_000 }, async () => {
  for (const dark of [false, true]) {
    signInAgy();
    fs.writeFileSync(KEYCHAIN, 'item'); // also signed in from a terminal: the OS store
    await refresh();
    const p = await signedIn(dark);
    await enginesPage(p);
    await row(p, 'agy').locator('.eng-chips button[data-act=eng-signout]').click();
    await confirmDialog(p, 'Sign out');
    const note = row(p, 'agy').locator('[data-signin-note=agy]');
    await note.waitFor({ timeout: 30_000 });
    assert.match((await note.textContent())!, /Signed out of Antigravity in Kriya\. Antigravity in a terminal is still signed in: its sign-in is in .+\. Force sign out removes that too \(only Antigravity’s own entry, /);
    const force = row(p, 'agy').locator('button[data-act=signin-force-logout]');
    assert.equal(await force.count(), 1, 'Force sign out offered while signed out for Kriya');
    assert.notEqual(await force.getAttribute('data-store'), 'file');
    assert.ok(fs.existsSync(KEYCHAIN), 'nothing removed from the OS store before the confirm');
    if (SHOTS) await row(p, 'agy').locator('[data-sign=agy]').screenshot({ path: shot(dark, 'engines-agy-os-store-left') });
    await force.click();
    const d = p.locator('dialog[open]');
    await d.waitFor();
    assert.match((await d.textContent())!, /its own entry in .+, the sign-in it keeps for use in a terminal\. Antigravity in a terminal on this computer is signed out too/);
    if (SHOTS) await d.screenshot({ path: shot(dark, 'engines-agy-force-os-store-confirm') });
    await d.locator('button:has-text("Cancel")').last().click();
    // Collapsed row and the Sign-ins tile: the C3 note, without opening anything.
    await refresh();
    await p.reload();
    await p.waitForSelector('#engines [data-engine-row=agy]');
    if ((await row(p, 'agy').getAttribute('data-open')) === 'true') await row(p, 'agy').locator('button[data-act=engine-open]').click();
    const rnote = row(p, 'agy').locator('[data-engine-note=agy]');
    await rnote.waitFor({ timeout: 30_000 }).catch(async (e) => { throw new Error(`${e.message}\nrow: ${await row(p, 'agy').textContent()}\nregistry: ${JSON.stringify((await (await fetch(`${BASE}/api/one/engines`, { headers: { cookie } })).json()).engines?.find((x: { id: string }) => x.id === 'agy'))}`); });
    assert.match((await rnote.textContent())!, /^Antigravity’s own sign-in is in .+, which Kriya’s sandbox can’t read: sign in once from Kriya\./);
    if (SHOTS) await row(p, 'agy').screenshot({ path: shot(dark, 'engines-agy-row-note') });
    await p.goto(`${BASE}/setup#settings/signins/accounts`);
    const tnote = p.locator('[data-signin-tile-note=agy]');
    await tnote.waitFor({ timeout: 30_000 });
    assert.match((await tnote.textContent())!, /sign in once from Kriya/);
    if (SHOTS) await p.locator('.signins-card').screenshot({ path: shot(dark, 'signins-agy-note') });
    await p.close();
    fs.rmSync(KEYCHAIN, { force: true });
  }
  assert.deepEqual(errors, []);
});
