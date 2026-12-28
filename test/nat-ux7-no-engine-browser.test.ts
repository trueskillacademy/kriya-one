// NAT-UX7 in a real browser: with no AI engine signed in, a message to the assistant gets the chat line "No AI engine
// is ready: sign in…" with a link to Settings → Sign-ins → AI accounts (never "Kriya is not running"), the status bar
// a "Sign in to an AI engine" chip with the same link; the link opens that Settings page. Light and dark;
// screenshots to NAT_UX7_SHOTS when set.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-ux7-browser-');
const HOMEDIR = path.join(ROOT, 'home');
const AGENT = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-ux7-${PORT}`;
const PASSWORD = 'ux7 browser password';
const SHOTS = process.env.NAT_UX7_SHOTS || path.join(ROOT, 'screenshots');
const NAV = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;

function navigate(p: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(BASE + p, { headers: { ...NAV, ...(cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
}
async function call(p: string, body?: unknown) {
  const token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  const j = await r.json().catch(() => ({}));
  assert.ok(r.status < 300, `${p}: ${r.status} ${JSON.stringify(j)}`);
  return j;
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(AGENT, { recursive: true });
  fs.mkdirSync(path.join(HOMEDIR, '.claude'), { recursive: true });
  const fakeAgy = path.join(ROOT, 'fake-agy.sh');
  fs.writeFileSync(fakeAgy, '#!/bin/sh\necho "not signed in"\nexit 1\n', { mode: 0o755 });
  // Agents on, and no engine signed in (a fresh home): Claude Code, the assistant's engine, quits at once.
  chooseClassic(AGENT);
  const env: NodeJS.ProcessEnv = {
    ...process.env, HOME: HOMEDIR, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_VOICE_AUTO_SETUP: '0', UPA_HOME: AGENT, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), KRIYA_ONE_PORT: String(PORT),
    UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, KRIYA_ONE_HEALTH_MS: '0', KRIYA_ONE_CLI: '0', CLAUDE_CONFIG_DIR: path.join(HOMEDIR, '.claude'),
    UPA_AGY_BIN: fakeAgy, UPA_AGY_HOME: path.join(ROOT, 'agyhome'), CODEX_HOME: path.join(ROOT, 'codexhome'), PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
  };
  for (const k of ['UPA_NO_AGENTS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_MODEL_URL', 'KRIYA_ONE_MODEL', 'KRIYA_ONE_CONTAINER', 'KRIYA_ONE_BIND', 'UPA_BRAND', 'INVOCATION_ID', 'XPC_SERVICE_NAME']) delete env[k];
  server = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  await call('/api/one/setup/password', { ...(code ? { code } : {}), password: PASSWORD });
  await call('/api/one/brand', { name: 'Asha', org: 'Acme Bakes' });
  await call('/api/one/setup/finish', {});
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  fs.mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('no AI engine ready: the chat line and the status chip, each with the link to Sign-ins → AI accounts; light and dark', { skip, timeout: 180_000 }, async () => {
  let sent = false;
  for (const dark of [false, true]) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: dark ? 'dark' : 'light' });
    const p = await ctx.newPage();
    const errors: string[] = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(`${BASE}/login`);
    await p.fill('input[type=password]', PASSWORD);
    await p.press('input[type=password]', 'Enter');
    await p.waitForURL((u) => !u.pathname.startsWith('/login'));
    await p.goto(`${BASE}/`);
    if (!sent) {
      const box = p.locator('textarea').first();
      await box.waitFor();
      await box.fill('hi');
      await box.press('Enter');
      sent = true;
    }
    const line = p.locator('.msg.event.no-engine');
    await line.first().waitFor({ timeout: 60_000 }).catch(async (e) => {
      await p.screenshot({ path: path.join(SHOTS, 'ux7-FAILED.png') });
      throw new Error(`${e.message}\npage: ${(await p.evaluate(() => document.body.innerText)).slice(0, 1500)}\nserver: ${out.slice(-3000)}`);
    });
    assert.ok((await line.count()) >= 1);
    // With Claude Code there (Kriya installs it in this fresh home) the line says what it needs; without, the plain one.
    assert.match(await line.first().innerText(), /No AI engine is ready: (Not signed in to Claude: )?sign in/);
    assert.equal(await line.first().locator('a').getAttribute('href'), '/setup#settings/signins/accounts');
    const chip = p.locator('a.chip.no-engine');
    await chip.first().waitFor({ timeout: 30_000 });
    assert.equal(await chip.first().getAttribute('href'), '/setup#settings/signins/accounts');
    const text = await p.evaluate(() => document.body.innerText);
    assert.doesNotMatch(text, /Kriya is not running|Not running/i);
    await p.screenshot({ path: path.join(SHOTS, `ux7-no-engine-${dark ? 'dark' : 'light'}.png`) });
    if (!dark) {
      await line.first().locator('a').click();
      await p.waitForFunction(() => location.pathname === '/setup' && /signins\/accounts/.test(location.hash) && !!document.querySelector('#app > [data-setting]'), null, { timeout: 30_000 }).catch(async (e) => {
        await p.screenshot({ path: path.join(SHOTS, 'ux7-FAILED-link.png') });
        throw new Error(`${e.message}\nurl: ${p.url()}\npage: ${(await p.evaluate(() => document.body.innerText)).slice(0, 800)}`);
      });
      await p.waitForTimeout(500);
      await p.screenshot({ path: path.join(SHOTS, 'ux7-no-engine-link-opens-signins-light.png') });
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});
