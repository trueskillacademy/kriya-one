import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { clockShift, currentShift, shiftClock } from './fixtures/fixed-clock.mjs';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// The compact top bar and the usage timers (item 71), in headless Chromium against the real server (agents off, no
// launchpad: the agent keeps the screen-time ledger itself, state/activity.json). Compact (the default): the robot and
// one number, no harness chip, the model's name alone, three coloured percentages; off: the old chips and the clock.
// The timers: "Today … · Now …", green / amber / red, the nudge, a break, and the panel's throttled heartbeats.
// TOPBAR_SHOTS=<dir> saves screenshots of the bar (1440 and 390 px, light and dark, compact on/off, green/amber/red).
// Skips when there is no Chromium.
// A fixed clock: this file, the server and the page start at NOW (midday in Asia/Kolkata, whose day is "today") and
// run on from there. On the wall clock the seeded sessions (up to 31 minutes back) crossed midnight in the half hour
// after it and "Today" came out short (0.4.15 TEST1).

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const SHOTS = process.env.TOPBAR_SHOTS ?? '';
const HOME = tmpDir('upa-topbar-browser-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const STATUS = path.join(HOME, 'state', 'sessions', 'master', 'status.json');
const LEDGER = path.join(HOME, 'state', 'activity.json');
const MIN = 60_000;
const TOKEN = 'topbar-master-token';
const NOW = '2026-06-15T12:00:00+05:30';
shiftClock(clockShift(NOW));
const CLOCK = path.join(REPO, 'test', 'fixtures', 'fixed-clock.mjs');

let server: ChildProcess;
let browser: Browser;
let page: Page;

/** shiftClock for the page (an init script: it runs before the panel's code). */
function shiftInPage(ms: number) {
  const Real = Date;
  class Shifted extends Real {
    constructor(...args: any[]) {
      if (args.length === 0) super(Real.now() + ms);
      else super(...(args as [any]));
    }
    static now() {
      return Real.now() + ms;
    }
  }
  (globalThis as any).Date = Shifted;
}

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

function writeStatus(ctx: number, five: number, week: number) {
  const reset = Math.floor(Date.now() / 1000) + 3 * 3600;
  fs.writeFileSync(STATUS, JSON.stringify({
    model: { display_name: 'Opus 5.5' }, cost: { total_cost_usd: 1.25 }, context_window: { used_percentage: ctx },
    rate_limits: { five_hour: { used_percentage: five, resets_at: reset }, seven_day: { used_percentage: week, resets_at: reset + 86400 } },
  }));
}
/** The owner's ledger: a session of `sessionMin` active minutes, last active `idleS` seconds ago, plus `earlierMin` today. */
function writeLedger(sessionMin: number | null, idleS = 5, earlierMin = 0) {
  const now = Date.now();
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(now));
  const owner = { days: earlierMin ? { [day]: earlierMin * MIN } : {}, session: sessionMin === null ? null : { start: now - idleS * 1000 - sessionMin * MIN, last: now - idleS * 1000 } };
  // Atomically, as the server writes it (a beat in flight must not read half a file).
  fs.writeFileSync(`${LEDGER}.tmp`, JSON.stringify({ schema: 1, users: { owner } }));
  fs.renameSync(`${LEDGER}.tmp`, LEDGER);
}
const readLedger = () => JSON.parse(fs.readFileSync(LEDGER, 'utf8')).users.owner;

async function load() {
  await page.reload();
  await page.locator('#master .pill').waitFor();
  await page.locator('#timers:not([hidden])').waitFor();
}
const master = () => page.locator('#master');
const timers = () => page.locator('#timers');
const timersText = () => timers().evaluate((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim());
async function shot(name: string, height = 120) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), clip: { x: 0, y: 0, width: page.viewportSize()!.width, height } });
}
async function themes(name: string, height?: number) {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await sleep(50);
    await shot(`${name}-${scheme}`, height);
  }
  await page.emulateMedia({ colorScheme: 'light' });
}
/** Nothing in the bar sticks out of it or the page. */
async function noOverflow() {
  const r = await page.evaluate(() => {
    const top = document.querySelector('.top')!.getBoundingClientRect();
    const acts = document.querySelector('.top-actions')!.getBoundingClientRect();
    const t = document.getElementById('timers')!.getBoundingClientRect();
    return { docW: document.documentElement.scrollWidth, vw: innerWidth, top, acts, t };
  });
  assert.ok(r.docW <= r.vw, `the page does not scroll sideways (${r.docW} > ${r.vw})`);
  assert.ok(r.t.right <= r.vw && r.t.left >= 0, `the timers fit (${r.t.left}–${r.t.right} of ${r.vw})`);
  assert.ok(r.t.bottom <= r.top.bottom && r.t.top >= r.top.top, 'the timers are inside the bar');
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.dirname(STATUS), { recursive: true });
  writeStatus(62, 8, 52);
  writeLedger(12, 5, 90);
  // The master's verb token (the usage_today verb).
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_')));
  server = spawn('node', ['--import', CLOCK, path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, KRIYA_TEST_CLOCK_SHIFT_MS: String(currentShift()), TZ: 'Asia/Kolkata', UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-topbar-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Kolkata' });
  // The page's Date on the same clock (its own timers run as usual).
  await ctx.addInitScript(`(${shiftInPage})(${currentShift()})`);
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(BASE);
  await page.locator('#master .pill').waitFor();
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-topbar-${PORT}`, 'kill-server']);
});

describe('the compact top bar', { skip }, () => {
  test('on by default: robot + one number, no harness chip, the model alone, three coloured percentages', async () => {
    await load();
    assert.ok(await page.evaluate(() => document.body.classList.contains('compact-bar')));
    const workers = master().locator('.chip.workers-n');
    assert.equal((await workers.innerText()).trim(), '0');
    assert.match(await workers.getAttribute('title') ?? '', /^Workers running: 0 in this agent/);
    assert.equal(await workers.locator('.icon').count(), 1);
    const text = (await master().innerText()).replace(/\s+/g, ' ');
    assert.doesNotMatch(text, /worker|on host|\bon\b|Claude|model|ctx|5h|wk/i, text);
    assert.equal(await master().locator('.chip.harness').count(), 0);
    assert.equal((await master().locator('.chip.model').innerText()).trim(), 'Opus 5.5');
    const pcts = master().locator('.chip.pcts .pct');
    assert.deepEqual(await pcts.allInnerTexts(), ['62%', '8%', '52%']);
    assert.deepEqual(await pcts.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label'))), ['Context 62%', '5-hour limit 8%', 'Weekly limit 52%']);
    assert.equal(await master().locator('.meter').count(), 0, 'no progress bars');
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const colours = await pcts.evaluateAll((els) => els.map((e) => getComputedStyle(e).color));
      assert.equal(new Set(colours).size, 3, `three distinct colours in ${scheme}: ${colours}`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
    // No clock: the timers are at the far right.
    assert.ok(await page.locator('#clock').isHidden());
    assert.equal(await page.evaluate(() => document.querySelector('.top-actions')!.lastElementChild!.id), 'timers');
    await noOverflow();
    await themes('compact-1440-green');
  });

  test('high values keep the warning colours (amber from 80 %, red from 95 %)', async () => {
    writeStatus(85, 96, 52);
    await load();
    const pcts = master().locator('.chip.pcts .pct');
    assert.deepEqual(await pcts.evaluateAll((els) => els.map((e) => e.className)), ['pct p-ctx warn', 'pct p-5h bad', 'pct p-wk']);
    const [amber, red, normal] = await pcts.evaluateAll((els) => els.map((e) => getComputedStyle(e).color));
    assert.notEqual(amber, red);
    assert.notEqual(amber, normal);
    await themes('compact-1440-hot-usage');
    writeStatus(62, 8, 52);
  });

  test('off in Settings: the old bar comes back (worker words, harness, "model", meters, the clock), timers next to the clock', async () => {
    await load();
    await timers().click();
    const dlg = page.locator('dialog.settings');
    await dlg.waitFor();
    await dlg.locator('[data-sec="breaks"]').waitFor();
    await themes('settings-breaks', 900);
    await dlg.locator('[data-set="compact"] [role="radio"]', { hasText: 'Off' }).click();
    await page.keyboard.press('Escape');
    await until('the old bar', () => master().locator('.chip.ctx .meter').count());
    assert.ok(!(await page.evaluate(() => document.body.classList.contains('compact-bar'))));
    const text = (await master().innerText()).replace(/\s+/g, ' ');
    assert.match(text, /0 workers/);
    assert.match(text, /model Opus 5\.5/);
    assert.match(text, /ctx/);
    assert.match(text, /5h 8% · wk 52%/);
    assert.ok(await page.locator('#clock').isVisible());
    assert.ok(await timers().isVisible());
    assert.equal(await page.evaluate(() => (document.getElementById('clock')!.nextElementSibling as HTMLElement).id), 'timers');
    await noOverflow();
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await themes('full-1440-green');
    // And back on: survives a reload (this browser's setting).
    await page.reload();
    await page.locator('#master .pill').waitFor();
    assert.ok(!(await page.evaluate(() => document.body.classList.contains('compact-bar'))));
    await page.evaluate(() => localStorage.setItem('upa.compactBar', '1'));
  });
});

describe('the usage timers', { skip }, () => {
  test('"Today 1h 42m · Now 13m": the session green under 15 minutes', async () => {
    writeLedger(18 - 5, 5, 84 + 5); // a 13-minute session
    await load();
    assert.equal(await timersText(), 'Today 1h 42m · Now 13m');
    assert.equal(await timers().locator('.now').getAttribute('class'), 'tm now');
    assert.match(await timers().getAttribute('title') ?? '', /Active in Kriya today 1h 42m \(limit 3h\) · This session 13m, since \d\d:\d\d/);
    const green = await timers().locator('.now b').evaluate((e) => getComputedStyle(e).color);
    assert.equal(green, 'rgb(30, 163, 107)');
  });

  test('amber from 15 minutes, red from 20 with a one-time nudge; today red over 3 hours', async () => {
    writeLedger(16, 5, 30);
    await load();
    assert.equal(await timersText(), 'Today 46m · Now 16m');
    assert.equal(await timers().locator('.now').getAttribute('class'), 'tm now warn');
    await themes('compact-1440-amber');
    writeLedger(21, 5, 190);
    await load();
    assert.equal(await timersText(), 'Today 3h 31m · Now 21m');
    assert.equal(await timers().locator('.now').getAttribute('class'), 'tm now bad');
    assert.equal(await timers().locator('.today').getAttribute('class'), 'tm today bad');
    await until('the nudge', async () => (await page.locator('#toast').isVisible()) && (await page.locator('#toast').innerText()) === '20 minutes — time to rest your neck');
    await themes('compact-1440-red-nudge', 200);
    // Not again for the same session (a reload, the next poll).
    await page.evaluate(() => (document.getElementById('toast')!.hidden = true));
    await load();
    await sleep(500);
    assert.ok(await page.locator('#toast').isHidden(), 'nudged once per session');
  });

  test('a 5-minute break ends the session: "Now 0m"; the next activity starts a new, green session', async () => {
    writeLedger(25, 6 * 60, 0);
    await load();
    assert.equal(await timersText(), 'Today 25m · Now 0m', 'the idle time after the last activity is not counted');
    assert.match(await timers().locator('.now').getAttribute('class') ?? '', /break/);
    // A click in the panel is a heartbeat: the ledger closes the old session and opens a new one.
    const beats: string[] = [];
    page.on('request', (r) => r.url().endsWith('/api/activity') && r.method() === 'POST' && beats.push(r.method()));
    await page.locator('#messages').click();
    await until('the new session', async () => readLedger().session && Date.now() - readLedger().session.start < 30_000);
    const l = readLedger();
    assert.equal(Object.values(l.days as Record<string, number>).reduce((a, b) => a + b, 0), 25 * MIN);
    await until('the timers', async () => (await timersText()) === 'Today 25m · Now 0m' && !(await timers().locator('.now').getAttribute('class'))!.includes('break'));
    assert.equal(await timers().locator('.now').getAttribute('class'), 'tm now');
    // More input within 15 s: no more beats yet (one trailing one comes later).
    for (let i = 0; i < 5; i++) await page.keyboard.press('Shift');
    await page.mouse.wheel(0, 40);
    await sleep(400);
    assert.equal(beats.length, 1, 'at most one heartbeat per 15 s');
  });

  test('a message typed counts on the server too (the agent\'s own events)', async () => {
    writeLedger(null);
    const r = await page.evaluate(async () => (await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hello' }) })).status);
    assert.equal(r, 200);
    await until('the server-side note', () => readLedger().session);
  });

  test('the agent can read it: usage_today', async () => {
    writeLedger(22, 5, 60);
    const r = await fetch(`${BASE}/api/agent/usage_today`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: '{}' });
    const j = (await r.json()) as any;
    assert.equal(r.status, 200, JSON.stringify(j));
    assert.equal(j.today_min, 82);
    assert.equal(j.session_min, 22);
    assert.equal(j.session_level, 'bad');
    assert.match(j.summary, /^Today 1h 22m active · current session 22m \(since \d\d:\d\d\) · the session is past 20 min: suggest a break$/);
  });

  test('phones (390 px): compact numbers and the timers fit the bar, light and dark, green / amber / red', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    try {
      for (const [name, min] of [['green', 12], ['amber', 17], ['red', 22]] as const) {
        writeLedger(min, 5, 60);
        await load();
        await noOverflow();
        assert.equal(await timersText(), `1h ${String(min).padStart(2, '0')}m · ${min}m`.replace(/^1h (\d\d)m/, (_, m) => `1h ${m}m`));
        assert.ok(await master().locator('.chip.pcts').isVisible(), 'the percentages show on a phone');
        await themes(`compact-390-${name}`, 130);
      }
      await page.evaluate(() => localStorage.setItem('upa.compactBar', '0'));
      await load();
      await noOverflow();
      await themes('full-390-red', 130);
      await page.evaluate(() => localStorage.setItem('upa.compactBar', '1'));
    } finally {
      await page.setViewportSize({ width: 1440, height: 900 });
    }
  });

  test('TV distance (2560×1440 at 125 %: 2048 px, TV layout): no overflow', async () => {
    await page.setViewportSize({ width: 2048, height: 1152 });
    try {
      writeLedger(22, 5, 100);
      await page.evaluate(() => localStorage.setItem('upa.tv', '1'));
      await load();
      await noOverflow();
      await themes('compact-tv-2048-red', 140);
      await page.evaluate(() => localStorage.setItem('upa.tv', '0'));
    } finally {
      await page.setViewportSize({ width: 1440, height: 900 });
    }
  });
});
