import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

// NAT-AGY3 in a real Chromium against the real server (KRIYA_MODE=one): Sign out of an engine is in the engine's own
// row of Settings → AI engines & models (next to its "signed in" chip, the engine closed) and on its Sign-ins tile,
// not only at the foot of the opened engine under the usage panel. Sign out asks first, ends "not signed in" with no
// "last action failed", and Sign in is offered at once; a sign-out that leaves a sign-in behind offers Force sign out
// (confirmed), which signs out. The fake agy keeps its sign-in in agy's file store as the real one does with
// AGY_CLI_FORCE_FILE_TOKEN_STORAGE (NAT-AGY2). KRIYA_AGY_SHOTS=<folder>: light and dark screenshots.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-agy-signout-');
const HOME = path.join(ROOT, 'agent');
const AGY_HOME = path.join(ROOT, 'agy-home');
const TOKEN = path.join(AGY_HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
const CONTROL = path.join(ROOT, 'agy-control.json');
const KEYCHAIN = path.join(ROOT, 'keychain-item'); // the OS keyring (macOS login Keychain): by user, not by HOME
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-agy-signout-${PORT}`;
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
if (a[0] === '--version') { console.log('1.5.30'); process.exit(0); }
if (a[0] === '--help') { console.log('Available subcommands:\\n  logout          Sign out and clear saved credentials\\n  models          List available models'); process.exit(0); }
if (a[0] === 'models') { console.log('Fetching available models...'); if (!on()) { console.error('Error: Please sign in to view available models.'); process.exit(1); } console.log('gemini-4-neon-high\\tGemini 4 Neon (High)'); process.exit(0); }
if (a[0] === 'logout') { if (process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === 'true' && !ctl.stubborn) fs.rmSync(file, { force: true }); console.log('Signed out.'); process.exit(0); }
if (a[0] === '-p' && a[1] === '/usage') { if (!on()) process.exit(1); process.stdout.write(fs.readFileSync(${JSON.stringify(path.join(REPO, 'test', 'fixtures', 'agy', 'usage-1.5.16.json'))}, 'utf8')); process.exit(0); }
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

test('NAT-AGY3: Sign out is in the engine’s own row; it asks, signs out with no error, and Sign in is offered at once (light + dark)', { skip, timeout: 120_000 }, async () => {
  for (const dark of [false, true]) {
    signInAgy();
    fs.rmSync(CONTROL, { force: true });
    await refresh();
    const p = await signedIn(dark);
    await enginesPage(p);
    await p.waitForFunction(() => document.querySelector('#engines [data-engine-row=agy] .eng-chips')?.textContent?.includes('signed in') && !document.querySelector('#engines [data-engine-row=agy] .eng-chips')?.textContent?.includes('not signed in'), null, { timeout: 30_000 });
    // Collapsed, the row has its Sign out next to "signed in" (Claude Code's too); not-signed-in Codex has Sign in.
    assert.equal(await row(p, 'agy').locator('.eng-body').count(), 0);
    const out = row(p, 'agy').locator('.eng-chips button[data-act=eng-signout]');
    await out.waitFor();
    assert.equal(await out.textContent(), 'Sign out');
    assert.equal(await out.getAttribute('aria-label'), 'Sign out of Antigravity');
    assert.equal(await row(p, 'claude').locator('.eng-chips button[data-act=eng-signout]').count(), 1);
    assert.equal(await row(p, 'codex').locator('.eng-chips button[data-act=eng-signin]').count(), 1);
    assert.equal(await row(p, 'local').locator('.eng-chips button').count(), 0, 'a local model has no sign-in');
    if (SHOTS) await p.locator('#engines').screenshot({ path: path.join(SHOTS, `engines-signout-row-${dark ? 'dark' : 'light'}.png`) });
    // Opened: the sign-in (with Sign out) is the first thing under the description, above the models and usage.
    await row(p, 'agy').locator('button.eng-toggle').click();
    await row(p, 'agy').locator('.eng-body [data-sign=agy]').waitFor();
    const order = await row(p, 'agy').locator('.eng-body > *').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.sign ?? (e.classList.contains('agy-models') || e.querySelector?.('[data-usage]') ? 'usage' : e.tagName.toLowerCase())));
    assert.equal(order[1], 'agy', `the sign-in right under the description: ${order.join(',')}`);
    assert.equal(await row(p, 'agy').locator('[data-sign=agy]').getAttribute('open'), '');
    if (SHOTS) await row(p, 'agy').screenshot({ path: path.join(SHOTS, `engines-agy-opened-${dark ? 'dark' : 'light'}.png`) });
    // Sign out (the row's): asked first, then signed out; the chip and the row's button follow.
    await out.click();
    await confirmDialog(p, 'Sign out');
    await row(p, 'agy').locator('.signin .msg:has-text("Signed out of Antigravity")').waitFor({ timeout: 30_000 });
    await p.waitForFunction(() => /not signed in/.test(document.querySelector('#engines [data-engine-row=agy] .eng-chips')?.textContent ?? ''), null, { timeout: 30_000 });
    assert.equal(await row(p, 'agy').locator('.eng-chips button[data-act=eng-signin]').textContent(), 'Sign in');
    assert.equal(await row(p, 'agy').locator('button[data-act=signin-start]:has-text("Sign in with Google")').count(), 1, 'sign in again at once');
    assert.equal(await p.locator('#engines .msg.err').count(), 0, 'no "last action failed"');
    assert.match((await row(p, 'agy').locator('[data-quota=agy]').textContent())!, /Usage: sign in to see it/, 'no old quota once signed out');
    assert.ok(!fs.existsSync(TOKEN));
    if (SHOTS) await row(p, 'agy').screenshot({ path: path.join(SHOTS, `engines-agy-signed-out-${dark ? 'dark' : 'light'}.png`) });
    await p.close();
  }
  assert.deepEqual(errors, []);
});

test('NAT-AGY3: a sign-out that leaves a sign-in offers Force sign out (confirmed), which signs out', { skip, timeout: 90_000 }, async () => {
  signInAgy();
  fs.writeFileSync(CONTROL, JSON.stringify({ stubborn: true }));
  await refresh();
  const p = await signedIn();
  await enginesPage(p);
  await row(p, 'agy').locator('.eng-chips button[data-act=eng-signout]').waitFor({ timeout: 30_000 });
  await row(p, 'agy').locator('.eng-chips button[data-act=eng-signout]').click();
  await confirmDialog(p, 'Sign out');
  const force = row(p, 'agy').locator('button[data-act=signin-force-logout]');
  await force.waitFor({ timeout: 30_000 });
  assert.match((await row(p, 'agy').locator('.signin .msg').textContent())!, /still has a saved sign-in[\s\S]*Force sign out removes it/);
  assert.doesNotMatch((await row(p, 'agy').textContent())!, /\/logout/);
  if (SHOTS) {
    // The message also shows as a toast over the box: hidden for this picture only.
    const t = await p.addStyleTag({ content: '.k-toast, .k-toasts { display: none !important; }' });
    await row(p, 'agy').locator('[data-sign=agy]').screenshot({ path: path.join(SHOTS, 'engines-agy-force-signout-light.png') });
    await t.evaluate((n) => (n as Element).remove());
  }
  await force.click();
  await confirmDialog(p, 'Force sign out');
  await row(p, 'agy').locator('.signin .msg:has-text("Signed out of Antigravity")').waitFor({ timeout: 30_000 });
  assert.ok(!fs.existsSync(TOKEN));
  await p.waitForFunction(() => /not signed in/.test(document.querySelector('#engines [data-engine-row=agy] .eng-chips')?.textContent ?? ''), null, { timeout: 30_000 });
  fs.rmSync(CONTROL, { force: true });
  assert.deepEqual(errors, []);
});

test('NAT-AGY3: Settings → Sign-ins & accounts: a signed-in AI has Sign out on its tile (light + dark)', { skip, timeout: 90_000 }, async () => {
  for (const dark of [false, true]) {
    signInAgy();
    await refresh();
    const p = await signedIn(dark);
    await p.goto(`${BASE}/setup#settings/signins/accounts`);
    const tile = p.locator('.signins-card [data-signin=agy]');
    await tile.waitFor();
    await p.waitForFunction(() => !!document.querySelector('.signins-card [data-signin=agy] [data-act=signin-signout-agy]'), null, { timeout: 30_000 });
    assert.equal(await tile.locator('[data-act=signin-signout-agy]').textContent(), 'Sign out');
    assert.equal(await p.locator('.signins-card [data-signin=claude] [data-act=signin-signout-claude]').count(), 1);
    assert.equal(await p.locator('.signins-card [data-signin=codex] [data-act=signin-signout-codex]').count(), 0, 'not signed in: no Sign out');
    if (SHOTS) await p.locator('.signins-card').screenshot({ path: path.join(SHOTS, `signins-signout-${dark ? 'dark' : 'light'}.png`) });
    if (!dark) {
      await tile.locator('[data-act=signin-signout-agy]').click();
      await confirmDialog(p, 'Sign out');
      await p.locator('[data-signin-open=agy] .msg:has-text("Signed out of Google Gemini")').waitFor({ timeout: 30_000 });
      assert.ok(!fs.existsSync(TOKEN));
    }
    await p.close();
  }
  assert.deepEqual(errors, []);
});

test('NAT-AGY2: a sign-in only in the system keychain reads "not signed in" with why, and Sign in with Google (light + dark)', { skip, timeout: 90_000 }, async () => {
  fs.rmSync(TOKEN, { force: true });
  fs.writeFileSync(KEYCHAIN, 'item');
  await refresh();
  for (const dark of [false, true]) {
    const p = await signedIn(dark);
    await p.goto(`${BASE}/setup#settings/assistant/engines`);
    await p.waitForFunction(() => /not signed in/.test(document.querySelector('#engines [data-engine-row=agy] .eng-chips')?.textContent ?? ''), null, { timeout: 30_000 });
    await row(p, 'agy').locator('.eng-chips button[data-act=eng-signin]').click();
    const note = row(p, 'agy').locator('[data-signin-note=agy]');
    await note.waitFor({ timeout: 30_000 });
    assert.match((await note.textContent())!, /own sign-in is in [\s\S]*which Kriya’s sandbox can’t read: sign in once from Kriya/);
    assert.equal(await row(p, 'agy').locator('button[data-act=signin-start]:has-text("Sign in with Google")').count(), 1);
    if (SHOTS) await row(p, 'agy').locator('[data-sign=agy]').screenshot({ path: path.join(SHOTS, `engines-agy-keychain-only-${dark ? 'dark' : 'light'}.png`) });
    await p.close();
  }
  fs.rmSync(KEYCHAIN, { force: true });
  assert.deepEqual(errors, []);
});

test('NAT-WIN5: a sign-in in Windows Credential Manager offers "Use the Antigravity sign-in on this PC", which ends "Signed in · checked with a test reply" (light + dark)', { skip, timeout: 90_000 }, async () => {
  // The server here isn't Windows: its two answers are stood in for (enginelogin.ts makes them on win32; see
  // test/nat-win5-agy-signin.test.ts). The page's part: the offer, the click, the checked line, the test button.
  fs.rmSync(TOKEN, { force: true });
  fs.writeFileSync(KEYCHAIN, 'item');
  await refresh();
  const note = 'Antigravity is signed in on this PC, in Windows Credential Manager, which Kriya’s sandbox can’t read. Use the Antigravity sign-in on this PC copies it into Antigravity’s own sign-in file, which the assistant and its workers can use (Kriya checks it first), or sign in with Google here.';
  const notYet = { engine: 'agy', status: 'idle', url: null, code: null, signedIn: false, screen: '', note, importable: true };
  const done = { engine: 'agy', status: 'signed-in', url: null, code: null, signedIn: true, screen: '', checked: { ok: true, at: Date.now(), model: 'gemini-4-hydrogen-low', ms: 4200 } };
  for (const dark of [false, true]) {
    const p = await signedIn(dark);
    let imported = false;
    const asked: string[] = [];
    await p.route('**/api/one/engine/agy', (r) => r.fulfill({ json: imported ? done : notYet }));
    await p.route('**/api/one/engine/agy/import', (r) => (asked.push(r.request().method()), (imported = true), r.fulfill({ json: done })));
    await p.route('**/api/one/engine/agy/test', (r) => (asked.push('test'), r.fulfill({ json: { ...done, checked: { ok: false, at: Date.now(), model: 'gemini-4-hydrogen-low', ms: 3100, said: 'quota exhausted' } } })));
    await p.goto(`${BASE}/setup#settings/assistant/engines`);
    await p.waitForFunction(() => /not signed in/.test(document.querySelector('#engines [data-engine-row=agy] .eng-chips')?.textContent ?? ''), null, { timeout: 30_000 });
    await row(p, 'agy').locator('.eng-chips button[data-act=eng-signin]').click();
    const use = row(p, 'agy').locator('button[data-act=signin-import]');
    await use.waitFor({ timeout: 30_000 });
    assert.equal(await use.textContent(), 'Use the Antigravity sign-in on this PC');
    assert.match((await use.getAttribute('class')) ?? '', /primary/);
    assert.equal(await row(p, 'agy').locator('button[data-act=signin-start]:has-text("Sign in with Google")').count(), 1, 'Sign in with Google stays');
    assert.match((await row(p, 'agy').locator('[data-signin-note=agy]').textContent())!, /Windows Credential Manager/);
    if (SHOTS) await row(p, 'agy').locator('[data-sign=agy]').screenshot({ path: path.join(SHOTS, `engines-agy-win5-offer-${dark ? 'dark' : 'light'}.png`) });
    await use.click();
    const checked = row(p, 'agy').locator('[data-signin-checked=ok]');
    await checked.waitFor({ timeout: 30_000 });
    assert.match((await row(p, 'agy').locator('.signin').textContent())!, /Signed in · checked with a test reply/);
    assert.match((await checked.textContent())!, /answered a short test message on gemini-4-hydrogen-low in 4\.2 s/);
    assert.match((await row(p, 'agy').locator('.signin .msg').last().textContent())!, /Signed in to Antigravity with the sign-in on this PC, and it answered a test message/);
    if (SHOTS) await row(p, 'agy').locator('[data-sign=agy]').screenshot({ path: path.join(SHOTS, `engines-agy-win5-checked-${dark ? 'dark' : 'light'}.png`) });
    // Check with a test reply again: a failed one says so (with what agy said), still signed in.
    await row(p, 'agy').locator('button[data-act=signin-test]').click();
    await row(p, 'agy').locator('[data-signin-checked=failed]').waitFor({ timeout: 30_000 });
    assert.match((await row(p, 'agy').locator('[data-signin-checked=failed]').textContent())!, /quota exhausted/);
    assert.deepEqual(asked, ['POST', 'test']);
    await p.close();
  }
  fs.rmSync(KEYCHAIN, { force: true });
  assert.deepEqual(errors, []);
});

test('0.5.2 engines: the Mac offer (AGY-MAC1), the Claude plan note (PLAN1) and an update rolled back (AGY-VER1) in the sign-in boxes (light + dark)', { skip, timeout: 120_000 }, async () => {
  // The server here is Linux: the answers a Mac / an Enterprise seat / a failed update give are stood in for (the
  // server side: test/nat-agy-mac1-signin.test.ts, nat-plan1-claude-plan.test.ts, nat-agy-ver1-latest.test.ts).
  const macNote = 'Antigravity is signed in on this Mac, in the macOS Keychain, which Kriya’s sandbox can’t read. Use the Antigravity sign-in on this Mac copies it into Antigravity’s own sign-in file, which the assistant and its workers can use (Kriya checks it first; macOS may ask you to allow it), or sign in with Google here.';
  const agyMac = { engine: 'agy', status: 'idle', url: null, code: null, signedIn: false, screen: '', note: macNote, importable: true, importWhere: 'Mac' };
  const planNote = 'Your Claude plan doesn’t include Claude Code or this model: pick another model, or switch the assistant to another engine (Codex, Antigravity or a local model) in Settings → AI engines. (Claude Code said: There’s an issue with the selected model (claude-opus-5-5). It may not exist or you may not have access to it.)';
  const cliRolled = { id: 'claude', label: 'Claude Code', state: 'installed', version: '2.1.346', want: '2.1.350', floor: '2.1.322', latest: '2.1.350', note: 'Kriya tried Claude Code 2.1.350 and it didn’t work (`--version` did not answer), so it went back to 2.1.346: kept 2.1.346.', licence: 'proprietary', bin: '/x/claude', progress: null, startedAt: null, error: null, attempts: 1 };
  const claudePlan = { engine: 'claude', status: 'signed-in', url: null, code: null, signedIn: true, screen: '', note: planNote, cli: cliRolled };
  for (const dark of [false, true]) {
    const p = await signedIn(dark);
    await p.route('**/api/one/engine/agy', (r) => r.fulfill({ json: agyMac }));
    await p.route('**/api/one/engine/claude', (r) => r.fulfill({ json: claudePlan }));
    // The engines list carries the plan note too (engineregistry.ts), so the signed-in box asks for it.
    await p.route((u) => u.pathname === '/api/one/engines', async (r) => {
      const j = await (await r.fetch()).json();
      const mark = (o: unknown): void => {
        if (Array.isArray(o)) return o.forEach(mark);
        if (o && typeof o === 'object') {
          if ((o as { id?: string }).id === 'claude' && 'signedIn' in (o as object)) (o as { note?: string }).note = planNote;
          Object.values(o).forEach(mark);
        }
      };
      mark(j);
      await r.fulfill({ json: j });
    });
    await p.goto(`${BASE}/setup#settings/assistant/engines`);
    await p.waitForFunction(() => /not signed in/.test(document.querySelector('#engines [data-engine-row=agy] .eng-chips')?.textContent ?? ''), null, { timeout: 30_000 });
    await row(p, 'agy').locator('.eng-chips button[data-act=eng-signin]').click();
    const use = row(p, 'agy').locator('button[data-act=signin-import]');
    await use.waitFor({ timeout: 30_000 });
    assert.equal(await use.textContent(), 'Use the Antigravity sign-in on this Mac');
    assert.match((await row(p, 'agy').locator('[data-signin-note=agy]').textContent())!, /macOS Keychain/);
    if (SHOTS) await row(p, 'agy').locator('[data-sign=agy]').screenshot({ path: path.join(SHOTS, `052-agy-mac1-offer-${dark ? 'dark' : 'light'}.png`) });
    await row(p, 'claude').locator('button[data-act=engine-open], button.eng-toggle').first().click();
    const plan = row(p, 'claude').locator('[data-signin-note=claude]');
    await plan.waitFor({ timeout: 30_000 });
    assert.match((await plan.textContent())!, /Claude plan doesn’t include Claude Code or this model/);
    assert.match((await row(p, 'claude').locator('[data-cli-note=claude]').textContent())!, /went back to 2\.1\.346/);
    if (SHOTS) await row(p, 'claude').locator('[data-sign=claude]').screenshot({ path: path.join(SHOTS, `052-claude-plan1-ver1-${dark ? 'dark' : 'light'}.png`) });
    await p.close();
  }
  assert.deepEqual(errors, []);
});
