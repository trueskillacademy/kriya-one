import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// The agent panel's "Update / reload app" (web/appupdate.js), in its Settings menu: the agent's version beside it;
// pressed, every cache on the panel's origin is emptied and the panel reloads, then says "Updated to <version>".
// Light and dark, desktop and phone; screenshots to KRIYA_SHOTS when set. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-panel-update-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.KRIYA_SHOTS ?? '';

let server: ChildProcess;
let browser: Browser;

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: 'panel-update-token', configHash: null, turn: null } } }));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-puptest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none', UPA_VERSION: '9.9.9+abc1234' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-puptest-${PORT}`, 'kill-server']);
});

describe('panel: Update / reload app', { skip, concurrency: false }, () => {
  for (const scheme of ['light', 'dark'] as const) {
    for (const phone of [true, false]) {
      const tag = `${phone ? 'phone' : 'desktop'}-${scheme}`;
      test(`${tag}: the version in the Settings menu; caches emptied, reloaded, "Updated to"`, { timeout: 60_000 }, async () => {
        const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 }, colorScheme: scheme, ...(phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
        const page: Page = await ctx.newPage();
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(BASE);
        await page.waitForSelector('#composer, #input', { state: 'attached' });
        // Something the browser kept for the panel's origin.
        await page.evaluate(async () => (await caches.open('kriya-panel-old')).put('/stale', new Response('old')));
        await page.evaluate(() => ((window as any).__beforeUpdate = true));
        await page.locator('#btn-voice-opts').click();
        const item = page.locator('.vo-menu button[name="update-app"]');
        await item.waitFor();
        await page.locator('.vo-menu [data-panel-version]', { hasText: 'this panel: 9.9.9+abc1234' }).waitFor();
        assert.match(await item.innerText(), /Update \/ reload app/);
        await item.scrollIntoViewIfNeeded();
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `48-panel-menu-${tag}.png`) });
        const nav = page.waitForNavigation({ waitUntil: 'load' });
        await (phone ? item.tap() : item.click());
        await nav;
        assert.equal(await page.evaluate(() => (window as any).__beforeUpdate ?? false), false, 'a new page');
        await page.locator('#toast, .toast', { hasText: 'Updated to 9.9.9+abc1234' }).first().waitFor();
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `48-panel-updated-${tag}.png`) });
        assert.deepEqual(await page.evaluate(() => caches.keys()), [], 'the caches are empty');
        assert.deepEqual(errors, []);
        await ctx.close();
      });
    }
  }
});
