import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// The panel's toolbar chip for the Claude plan usage limits (headless Chromium, the real server, agents off): the
// master's status.json carries rate_limits → "5h 10% · wk 1%" with a meter per window and the reset times in the
// tooltip; amber from 80 %, red from 95 %, per value; phones show just the numbers; without rate_limits the "$" cost
// chip, as before. USAGE_SHOTS=<dir> also saves screenshots of the toolbar (desktop and phone, light and dark).
// Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const SHOTS = process.env.USAGE_SHOTS ?? '';
const HOME = tmpDir('upa-usage-browser-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const STATUS = path.join(HOME, 'state', 'sessions', 'master', 'status.json');

let server: ChildProcess;
let browser: Browser;
let page: Page;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 10_000): Promise<NonNullable<T>> {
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
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}`);
}

/** Today at hh:mm and next Monday 09:00, local time, as epoch seconds. */
function resets() {
  const t = new Date();
  t.setHours(23, 30, 0, 0);
  const mon = new Date();
  mon.setDate(mon.getDate() + (((8 - mon.getDay()) % 7) || 7));
  mon.setHours(9, 0, 0, 0);
  return { today: t.getTime() / 1000, monday: mon.getTime() / 1000 };
}
const R = resets();
function writeStatus(five: number | null, week: number | null, cost = 2.5) {
  const rl = five === null && week === null ? undefined : {
    ...(five === null ? {} : { five_hour: { used_percentage: five, resets_at: R.today } }),
    ...(week === null ? {} : { seven_day: { used_percentage: week, resets_at: R.monday } }),
  };
  fs.writeFileSync(STATUS, JSON.stringify({ model: { display_name: 'Opus' }, cost: { total_cost_usd: cost }, context_window: { used_percentage: 34 }, ...(rl ? { rate_limits: rl } : {}) }));
}
// Agents are off, so the server publishes no master updates: the panel reads the new status on a reload.
async function showStatus(five: number | null, week: number | null, cost?: number) {
  writeStatus(five, week, cost);
  await page.reload();
  await page.locator('#master .pill').waitFor();
}
const chip = () => page.locator('#master .chip.usage');
const chipText = () => chip().evaluate((e) => e.textContent);
async function shot(name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  // The bar is navy in both themes; the strip of workspace under it shows the theme.
  await page.screenshot({ path: path.join(SHOTS, `usage-${name}.png`), clip: { x: 0, y: 0, width: page.viewportSize()!.width, height: 200 } });
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.dirname(STATUS), { recursive: true });
  writeStatus(10, 1);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_')));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-usagebr-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  // The full bar's chip (the compact bar, on by default, is test/topbar-browser.test.ts).
  await page.addInitScript(() => localStorage.setItem('upa.compactBar', '0'));
  await page.goto(BASE);
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-usagebr-${PORT}`, 'kill-server']);
});

describe('the plan usage chip in the toolbar', { skip }, () => {
  test('"5h 10% · wk 1%" with a meter per window, the reset times and the cost in the tooltip, no "$" chip', async () => {
    await chip().waitFor();
    assert.equal(await chipText(), '5h 10% · wk 1%');
    assert.equal(await chip().locator('.meter').count(), 2);
    assert.equal(await chip().locator('.uw.warn, .uw.bad').count(), 0);
    const title = await chip().getAttribute('title');
    assert.equal(title, '5-hour limit 10% used, resets 23:30 · weekly 1% used, resets Mon 09:00 · session cost $2.50');
    assert.equal(await chip().getAttribute('aria-label'), title);
    assert.equal(await page.locator('#master .chip.cost').count(), 0);
    assert.ok(await page.locator('#master .chip.ctx').isVisible(), 'the ctx chip stays');
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await shot(`toolbar-desktop-${scheme}`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
  });

  test('amber from 80 %, red from 95 %, each value on its own', async () => {
    await showStatus(96, 82);
    assert.equal(await chipText(), '5h 96% · wk 82%');
    assert.deepEqual(await chip().locator('.uw').evaluateAll((els) => els.map((e) => [e.getAttribute('data-key'), e.className])), [['5h', 'uw bad'], ['wk', 'uw warn']]);
    const [red, amber, none] = await chip().locator('b').evaluateAll((els) => els.map((e) => getComputedStyle(e).color));
    assert.notEqual(red, amber, 'red and amber differ');
    await showStatus(10, 1);
    assert.equal(await chipText(), '5h 10% · wk 1%');
    const normal = await chip().locator('b').first().evaluate((e) => getComputedStyle(e).color);
    assert.notEqual(normal, red);
    assert.notEqual(normal, amber);
    assert.equal(none, undefined, 'two values');
    await showStatus(85, 97);
    assert.equal(await chipText(), '5h 85% · wk 97%');
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await shot(`toolbar-hot-${scheme}`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
    await showStatus(10, 1);
  });

  test('phones: just the numbers, no labels or meters', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    try {
      await until('the phone layout', async () => (await chip().locator('.k').first().isHidden()) && (await chip().locator('.meter').first().isHidden()));
      assert.ok(await chip().isVisible());
      assert.equal((await chip().innerText()).replace(/\s+/g, ' ').trim(), '10% · 1%');
      // The status chips scroll sideways on a phone; show the end of the strip.
      await page.locator('#master').evaluate((e) => (e.scrollLeft = e.scrollWidth));
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await shot(`toolbar-phone-${scheme}`);
      }
      await page.emulateMedia({ colorScheme: 'light' });
    } finally {
      await page.setViewportSize({ width: 1280, height: 800 });
    }
  });

  test('without rate_limits (an API-key login): the "$" cost chip, as before', async () => {
    await showStatus(null, null, 0.75);
    assert.equal(await page.locator('#master .chip.cost').count(), 1);
    assert.equal(await chip().count(), 0);
    assert.equal((await page.locator('#master .chip.cost').evaluate((e) => e.textContent)), '$0.75');
    // Wider than 1280 px: the cost chip hides below that, as it always did.
    await page.setViewportSize({ width: 1440, height: 800 });
    try {
      assert.ok(await page.locator('#master .chip.cost').isVisible());
      await shot('toolbar-cost-fallback');
    } finally {
      await page.setViewportSize({ width: 1280, height: 800 });
    }
  });
});
