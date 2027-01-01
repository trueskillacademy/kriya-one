import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { webManifest } from '../server/brand.ts';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';
import { ownHome } from './ownhome.ts';

// Kriya One's line (0.4.11, the README's since b9fb015): the headline "Your AI team, run from one desk." and, where a
// longer line fits, the sub-line, in the app: the installable app's description (manifest), the first-run page, Help
// (Getting started and the guide) and Settings → About. Light, dark and phone screenshots to $SCREENSHOT_DIR when set.

const HEADLINE = 'Your AI team, run from one desk.';
const SUBLINE = "Tell it what you need, the way you'd tell a colleague, or let it run on a schedule while you're away. Kriya One hands the work to a team of AI helpers, keeps an eye on them, and brings it back for your OK.";

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const ROOT = tmpDir('kriya-tagline-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-tagline-${PORT}`;
const SHOTS = process.env.SCREENSHOT_DIR ?? '';

let server: ChildProcess;
let out = '';
let browser: Browser;
let cookie = '';

test('the manifest\'s description is the headline and the sub-line', () => {
  assert.equal(webManifest().description, `${HEADLINE} ${SUBLINE}`);
});

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, { KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', CLAUDE_CONFIG_DIR: path.join(ROOT, 'claude-never'), KRIYA_ONE_HEALTH_MS: '0' });
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

const VIEWS = [['light', 1280, 800], ['dark', 1280, 800], ['light', 390, 844]] as const;
const shot = async (p: Page, name: string) => SHOTS && (await p.screenshot({ path: path.join(SHOTS, name) }));

describe('the headline in the app', { skip, concurrency: false }, () => {
  test('GET /manifest.webmanifest says it', async () => {
    const m = (await (await fetch(`${BASE}/manifest.webmanifest`)).json()) as any;
    assert.ok(m.description.startsWith(HEADLINE), m.description);
  });

  test('the first-run page: the headline and the sub-line', { timeout: 60_000 }, async () => {
    for (const [scheme, w, h] of VIEWS) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme });
      const page = await ctx.newPage();
      await page.goto(`${BASE}/setup`);
      const lead = page.locator('.one-tagline');
      await lead.waitFor();
      assert.equal(await lead.locator('b').innerText(), HEADLINE);
      assert.match(await lead.innerText(), /Tell it what you need, the way you'd tell a colleague/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'no sideways scroll');
      await shot(page, `tagline-setup-${scheme}-${w}.png`);
      await ctx.close();
    }
    // Set up, for the panel's Help and About below.
    const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
    const html = await new Promise<string>((resolve, reject) =>
      http.get(`${BASE}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (res) => {
        let t = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (t += c));
        res.on('end', () => resolve(t));
      }).on('error', reject));
    const token = html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
    const r = await fetch(`${BASE}/api/one/setup/password`, { method: 'POST', headers: { 'x-upa-panel': token, 'content-type': 'application/json' }, body: JSON.stringify({ code, password: 'kriya tagline password' }) });
    assert.equal(r.status, 200);
    cookie = r.headers.get('set-cookie')!.split(';')[0]!;
    assert.equal((await fetch(`${BASE}/api/one/setup/finish`, { method: 'POST', headers: { cookie, 'x-upa-panel': token, 'content-type': 'application/json' }, body: '{}' })).status, 200);
  });

  test('Help: Getting started opens with it; the guide too', { timeout: 60_000 }, async () => {
    for (const [scheme, w, h] of VIEWS) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme });
      const [k, v] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
      await ctx.addCookies([{ name: k, value: v, url: BASE }]);
      const page = await ctx.newPage();
      await page.goto(`${BASE}/help`);
      const lead = page.locator('.help-tagline');
      await lead.waitFor();
      assert.equal(await lead.locator('b').innerText(), HEADLINE);
      assert.match(await lead.innerText(), /hands the work to a team of AI helpers/);
      await shot(page, `tagline-help-${scheme}-${w}.png`);
      await ctx.close();
    }
    const guide = fs.readFileSync(path.join(REPO, 'web', 'help', 'guide.md'), 'utf8');
    assert.ok(guide.startsWith(`**${HEADLINE}** Tell it what you need`), guide.slice(0, 200));
  });

  test('Settings → About: Kriya, with the headline', { timeout: 60_000 }, async () => {
    for (const [scheme, w, h] of VIEWS) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme });
      const [k, v] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
      await ctx.addCookies([{ name: k, value: v, url: BASE }]);
      const page = await ctx.newPage();
      await page.goto(BASE);
      await page.waitForSelector('#btn-more');
      await page.evaluate(async () => (await import('/ui/app/settings-menu.js' as any)).settings('about'));
      const row = page.locator('dialog.settings [data-about="kriya"]');
      await row.waitFor();
      assert.match(await row.innerText(), /Your AI team, run from one desk\./);
      await page.locator('dialog.settings section[data-sec="about"]').scrollIntoViewIfNeeded();
      await shot(page, `tagline-about-${scheme}-${w}.png`);
      await ctx.close();
    }
  });
});
