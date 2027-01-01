import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// R9: the settings page opened in the assistant's web browser (a Chromium in the container, at
// http://host.docker.internal:<port>/setup, signed in). Chromium sends Sec-Fetch-* only to a potentially trustworthy
// origin (https, localhost, 127.0.0.1), so a plain-http page under another name never gets the panel token
// (panelauth.mayIssue) and can't change a setting: that stays so (a token there would also let that browser decide
// approvals). What changes: the page says at once that it is read-only here and why, and a Save says "Settings can
// only be changed by you, in your own browser" (code panel-none), not "only the Kriya One settings page itself can
// change this", and the page does not reload itself for a token it will never get. The same page on 127.0.0.1 has
// its token and saves. host.docker.internal is mapped to 127.0.0.1 in this Chromium (--host-resolver-rules).

const skip = needsChromium;
const SHOTS = process.env.SCREENSHOT_DIR ?? '';
const ROOT = tmpDir('kriya-settingsro-');
const HOME = path.join(ROOT, 'agent');
const PASSWORD = 'read only settings password';
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const AGENT_BASE = `http://host.docker.internal:${PORT}`;
const SOCKET = `upa-test-settingsro-${PORT}`;
const FAKE = path.join(ROOT, 'fake-claude.mjs');
const CLAUDE_DIR = path.join(ROOT, 'claude');
let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;

const navigate = (p: string, headers: Record<string, string> = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' }): Promise<string> =>
  new Promise((resolve, reject) =>
    http.get(BASE + p, { headers: { ...headers, ...(cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
async function post(p: string, body: unknown, token?: string) {
  const t = token ?? (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), ...(t ? { 'x-upa-panel': t } : {}), 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
}

before(async () => {
  if (skip) return;
  fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
  fs.mkdirSync(CLAUDE_DIR, { recursive: true });
  fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{"fake":true}');
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
  server = spawn('node', [path.join(import.meta.dirname, '..', 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  assert.ok(code, 'the setup code in the log');
  for (const [p, b] of [['/api/one/setup/password', { code, password: PASSWORD }], ['/api/one/brand', { name: 'Asha', org: 'Acme Bakes' }], ['/api/one/setup/finish', {}]] as const) assert.ok((await post(p, b)).status < 300, p);
  browser = await launchChromium({ args: [`--host-resolver-rules=MAP host.docker.internal 127.0.0.1`] });
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('a change without any panel token: 403 panel-none, "only by you, in your own browser" (a stale token: panel-token, as before)', { skip }, async () => {
  // The navigation a non-secure origin makes: no Sec-Fetch-* at all → no token in the page.
  assert.doesNotMatch(await navigate('/setup', {}), /name="upa-panel"/);
  const none = await post('/api/one/brand', { name: 'Evil' }, '');
  assert.equal(none.status, 403);
  assert.equal(none.body.code, 'panel-none');
  assert.match(none.body.error, /^Settings can only be changed by you, in your own browser/);
  assert.match(none.body.error, /settings_change/, 'the assistant reading it learns the way that asks the owner');
  const stale = await post('/api/one/brand', { name: 'Evil' }, 'x'.repeat(32));
  assert.deepEqual([stale.status, stale.body.code], [403, 'panel-token']);
});

async function signedIn(base: string, scheme: 'light' | 'dark'): Promise<{ p: Page; errors: string[] }> {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, colorScheme: scheme });
  const p = await ctx.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`${base}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  return { p, errors };
}

test('the assistant’s browser (http://host.docker.internal): read-only, said at once and at Save; nothing saved, no reload loop', { skip, timeout: 90_000 }, async () => {
  for (const scheme of ['light', 'dark'] as const) {
    const { p, errors } = await signedIn(AGENT_BASE, scheme);
    let loads = 0;
    p.on('load', () => loads++);
    await p.goto(`${AGENT_BASE}/setup#settings/voice/vocab`);
    await p.waitForSelector('#vocab h2');
    const note = p.locator('[data-readonly]');
    await note.waitFor();
    assert.match((await note.textContent())!, /Settings can only be changed by you, in your own browser/);
    await p.fill('#vocab input[aria-label=Word]', 'Planted');
    await p.click('#vocab button[type=submit]');
    await p.waitForFunction(() => /only be changed by you, in your own browser/.test(document.querySelector('#vocab .msg')?.textContent ?? ''));
    await p.waitForTimeout(500);
    assert.equal(loads, 1, 'no reload for a token');
    if (SHOTS) {
      await p.screenshot({ path: path.join(SHOTS, `R9-readonly-save-${scheme}.png`) });
      await p.evaluate(() => scrollTo(0, 0));
      await p.screenshot({ path: path.join(SHOTS, `R9-readonly-top-${scheme}.png`) });
    }
    assert.deepEqual(errors, []);
    await p.context().close();
  }
  const v = (await (await fetch(`${BASE}/api/one/vocab`, { headers: { cookie } })).json()) as any;
  assert.deepEqual(v.terms, [], 'nothing saved');
});

test('the owner’s own browser (127.0.0.1): no read-only note, and Save works', { skip, timeout: 60_000 }, async () => {
  const { p, errors } = await signedIn(BASE, 'light');
  await p.goto(`${BASE}/setup#settings/voice/vocab`);
  await p.waitForSelector('#vocab h2');
  assert.equal(await p.locator('[data-readonly]').count(), 0);
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, 'R9-owner-light.png') });
  await p.fill('#vocab input[aria-label=Word]', 'Kriya');
  await p.click('#vocab button[type=submit]');
  await p.waitForFunction(() => /Saved “Kriya”/.test(document.body.textContent ?? ''));
  assert.deepEqual(((await (await fetch(`${BASE}/api/one/vocab`, { headers: { cookie } })).json()) as any).terms.map((t: any) => t.term), ['Kriya']);
  assert.deepEqual(errors, []);
  await p.context().close();
});
