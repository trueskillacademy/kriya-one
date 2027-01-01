import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// NAT-LINUXUPD1: "Update now" in Settings → Updates on Linux, in a real browser: what the page shows while the update
// runs, while Kriya restarts, and how it ended (done, went back, not finished), or why there is no button. The server's
// answers about the update are made here; the update itself is tested in nat-linuxupd1-runner.test.ts.


function resolveChromium(): string {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  const cacheDir = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    for (const d of fs.readdirSync(cacheDir).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()) {
      for (const rel of ['chrome-linux64/chrome', 'chrome-linux-arm64/chrome', 'chrome-linux/chrome']) {
        const p = path.join(cacheDir, d, rel);
        if (fs.existsSync(p)) return p;
      }
    }
  } catch {}
  return '';
}
const CHROME = resolveChromium();
const skip = !CHROME ? 'no Chromium found' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-linuxupd1-ui-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://localhost:${PORT}`;
const SOCKET = `upa-test-lupd1-${PORT}`;
const PASSWORD = 'nat linuxupd1 ui password';
const SHOTS = process.env.NAT_LINUXUPD1_SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
let server: ChildProcess | null = null;
let out = '';
let browser: Browser;
let cookie: { name: string; value: string; domain: string; path: string }[] = [];
const errors: string[] = [];
const context = async (_dark: boolean) => { const ctx = await browser.newContext(); return { ctx, page: await ctx.newPage() }; };

before(async () => {
  if (skip) return;
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET };
  for (const k of ['UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_ACCENT', 'KRIYA_ONE_NAME', 'KRIYA_ONE_DISPLAY_NAME']) delete env[k];
  server = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1] ?? '';
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  const { ctx, page } = await context(false);
  const nav = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };
  const tok = async () => (await page.request.get(`${BASE}/setup`, { headers: nav }).then((x) => x.text())).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const pw = await page.request.post(`${BASE}/api/one/setup/password`, { headers: { 'x-upa-panel': await tok(), 'content-type': 'application/json' }, data: { code, password: PASSWORD } });
  assert.equal(pw.status(), 200, await pw.text());
  const f = await page.request.post(`${BASE}/api/one/setup/finish`, { headers: { 'x-upa-panel': await tok(), 'content-type': 'application/json' }, data: {} });
  assert.ok(f.ok(), `finish: ${f.status()}`);
  cookie = (await ctx.cookies()).map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path }));
  await ctx.close();
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});



type Job = Record<string, unknown> | null;
const NOW = () => new Date().toISOString();
const job = (o: Record<string, unknown>) => ({ id: 'a'.repeat(16), from: '0.5.9', to: '0.6.0', how: 'systemd', state: 'running', phase: 'start', text: 'Starting', done: 0, total: 0, attempt: 1, startedAt: NOW(), endedAt: null, reason: null, log: '/home/me/Kriya/kriya-one/logs/update.log', ...o });
async function open(o: { dark?: boolean; width?: number; job?: Job; oneClick?: object }) {
  const ctx = await browser.newContext({ viewport: { width: o.width ?? 1180, height: 844 }, colorScheme: o.dark ? 'dark' : 'light' });
  await ctx.addCookies(cookie);
  await ctx.route(/huggingface\.co|\/voice-models\//, () => {});
  const w = { version: '0.5.9', job: o.job ?? null, down: false, applied: 0 };
  const last = () => ({ newer: w.version === '0.5.9', latest: '0.6.0', at: NOW(), changes: ['Something new'], error: null });
  await ctx.route(/\/api\/one\/version$/, async (route) => {
    const r = await route.fetch();
    route.fulfill({ response: r, json: { ...(await r.json()), version: w.version, runtime: 'native', platform: 'linux', selfUpdateSupported: false, portal: 'https://getkriya.in', last: last() } });
  });
  await ctx.route(/\/api\/one\/update\/status$/, (route) => (w.down ? route.abort() : route.fulfill({ json: { supported: false, installer: 'install.sh', instance: 'kriya-one', current: w.version, previous: null, pending: null, lastCheck: null, inFlight: false, oneClick: o.oneClick ?? { ok: true, how: 'systemd' }, job: w.job } })));
  await ctx.route(/\/api\/one\/update\/apply$/, (route) => { w.applied++; w.job = job({ phase: 'download', done: 9_000_000, total: 30_000_000 }); route.fulfill({ status: 202, json: { started: true } }); });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/setup#settings/system/version`, { waitUntil: 'domcontentloaded' });
  const card = page.locator('[data-system]');
  await card.locator('[data-version]').waitFor({ timeout: 15_000 });
  const shot = async (n: string) => { if (SHOTS) { await page.waitForTimeout(300); await card.screenshot({ path: path.join(SHOTS, `linuxupd1-${n}-${o.dark ? 'dark' : 'light'}-${o.width ?? 1180}.png`) }); } };
  return { ctx, page, card, w, shot };
}

for (const o of [{ dark: false, width: 1180 }, { dark: true, width: 390 }]) {
  test(`Update now with the keyboard: asks, shows the steps, waits while Kriya restarts, then says it is done (${o.dark ? 'dark, phone' : 'light, desktop'})`, { skip, timeout: 90_000 }, async () => {
    const { ctx, page, card, w, shot } = await open(o);
    const btn = card.locator('[name="apply-update"]');
    await btn.waitFor();
    assert.match(await card.innerText(), /Kriya updates itself on this computer/);
    await shot('available');
    await btn.focus();
    await page.keyboard.press('Enter');
    const dlg = page.locator('dialog.k-dialog[open]');
    await dlg.waitFor();
    assert.match(await dlg.innerText(), /Update to Kriya One 0\.6\.0\?[\s\S]*comes back by itself/);
    assert.equal(w.applied, 0);
    await dlg.getByRole('button', { name: 'Update', exact: true }).press('Enter');
    const run = card.locator('[data-update-job="running"]');
    await run.waitFor();
    assert.match(await run.innerText(), /Updating to Kriya One 0\.6\.0 · Downloading · 9\.0 of 30\.0 MB/);
    assert.equal(await btn.count(), 0, 'no second click');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling');
    await shot('running');
    w.down = true;
    await card.locator('[data-phase="restart"]').waitFor({ timeout: 10_000 });
    w.version = '0.6.0';
    w.job = job({ state: 'done', phase: 'health', endedAt: NOW() });
    w.down = false;
    const done = card.locator('[data-update-job="done"]');
    await done.waitFor({ timeout: 15_000 });
    assert.match(await done.innerText(), /Updated to Kriya One 0\.6\.0 from 0\.5\.9/);
    await shot('done');
    assert.equal(w.applied, 1);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test(`how it ended: went back, not finished; and why there is no button (${o.dark ? 'dark, phone' : 'light, desktop'})`, { skip, timeout: 90_000 }, async () => {
    const back = await open({ ...o, job: job({ state: 'rolled_back', phase: 'rollback', endedAt: NOW(), reason: 'Kriya One 0.6.0 did not answer within 180 s' }) });
    assert.match(await back.card.locator('[data-update-job="rolled_back"]').innerText(), /0\.6\.0 didn’t start, so 0\.5\.9 is back[\s\S]*as it was before the update/);
    await back.shot('went-back');
    const bad = await open({ ...o, job: job({ state: 'failed', phase: 'verify', endedAt: NOW(), reason: 'the download is damaged: nothing was changed' }) });
    assert.match(await bad.card.locator('[data-update-job="failed"]').innerText(), /didn’t finish[\s\S]*nothing was changed/);
    await bad.shot('failed');
    const no = await open({ ...o, oneClick: { ok: false, code: 'read_only', reason: 'Kriya can’t write to its own folder.' } });
    const how = no.card.locator('[data-update-how="install-sh"]');
    await how.waitFor();
    assert.match(await how.innerText(), /No “Update now” here: Kriya can’t write to its own folder\.[\s\S]*curl -fsSL https:\/\/getkriya\.in\/install\.sh/);
    assert.equal(await no.card.locator('[name="apply-update"]').count(), 0);
    await no.shot('no-button');
    assert.deepEqual(errors, []);
    for (const x of [back, bad, no]) await x.ctx.close();
  });
}
