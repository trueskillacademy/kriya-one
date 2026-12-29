import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

// UI5: the "Thinking" strip in the panel (headless Chromium, the real server without agents) after the server went away
// in the middle of a turn, and after it came back. STRIP_SHOTS=<dir> saves screenshots.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const SHOTS = process.env.STRIP_SHOTS ?? '';
const HOME = tmpDir('kriya-thinkingstrip-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
let server: ChildProcess | null = null;
let browser: Browser;
let page: Page;

async function up() {
  server = spawn(process.execPath, ['server/main.ts'], { cwd: REPO, stdio: 'ignore', env: { ...process.env, UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_APP_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_WATCHDOG_MIN: '0' } });
  for (let i = 0; i < 200; i++, await new Promise((r) => setTimeout(r, 100))) if (await fetch(`${BASE}/api/state`).then((r) => r.ok, () => false)) return;
  assert.fail('the server did not start');
}
const down = () => new Promise((r) => (server!.once('exit', r), server!.kill('SIGKILL')));
const shown = () => page.locator('#thinking').isVisible();
async function shot(name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const [size, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]] as const) {
    await page.setViewportSize(viewport);
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(SHOTS, `${name}-${size}-${colorScheme}.png`) });
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

before(async () => {
  if (skip) return;
  await up();
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
});
after(async () => {
  await browser?.close();
  if (server?.exitCode === null) await down();
});

/** The panel, told that the assistant is in a turn; from then on its state can't be fetched again (as when that fails). */
async function inTurn() {
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  // The page hears of the turn once its stream is up, as it would live.
  await page.addInitScript(() => {
    const Real = window.EventSource;
    window.EventSource = class extends Real {
      constructor(u: string | URL, o?: EventSourceInit) {
        super(u, o);
        (window as any).stream = this;
      }
    } as typeof EventSource;
  });
  await page.goto(BASE);
  await page.waitForFunction(() => (window as any).stream?.readyState === 1 && document.querySelector('#master .pill'));
  await page.waitForTimeout(500);
  await page.evaluate(() => (window as any).stream.onmessage({ data: JSON.stringify({ type: 'master', status: { status: 'working', activity: 'Reading the plan', inbox: 0, contextPct: null } }) }));
  await page.waitForFunction(() => !(document.getElementById('thinking') as HTMLElement).hidden);
  // A draft in the message box: the page isn't loaded again by itself after a restart (boot.js renewIfStale).
  await page.locator('#input').fill('a draft');
  await page.route('**/api/state', (r) => r.abort());
}

test('the server restarts and the turn is over: no "Thinking", though the page could not load its state again', { skip, timeout: 60_000 }, async () => {
  await inTurn();
  await shot('1-thinking');
  await down();
  await up();
  await page.waitForFunction(() => (document.getElementById('thinking') as HTMLElement).hidden, null, { timeout: 15_000 });
  await page.locator('#master .pill').waitFor();
  await shot('2-back');
  await page.close();
});

test('the server is away: "Thinking" ends after some seconds, not at once', { skip, timeout: 60_000 }, async () => {
  await inTurn();
  await down();
  await page.waitForTimeout(3000);
  assert.equal(await shown(), true, 'a short gap changes nothing');
  await page.waitForFunction(() => (document.getElementById('thinking') as HTMLElement).hidden, null, { timeout: 15_000 });
  assert.match((await page.locator('#status-blob').getAttribute('aria-label')) ?? '', /^Connecting/);
  await shot('3-away');
  await up();
  await page.waitForFunction(() => !/^Connecting/.test(document.getElementById('status-blob')!.getAttribute('aria-label')!), null, { timeout: 20_000 });
  assert.equal(await shown(), false);
  await page.close();
});
