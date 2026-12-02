import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// Item 97 in the real panel (headless Chromium, agents off, the clock fixed at Tue 17 Nov 2026 13:47 IST): the weekly
// limit pro-rated in the title bar, a small bar with the % used and a tick (its own colour) at the % that should be
// used by now; green under pace, amber over; a tap opens the sheet with the numbers. Compact bar (the default) and
// full bar, desktop 1280×800 and phone 390×844, light and dark (screenshots to $SCREENSHOT_DIR when set).

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';
const HOME = tmpDir('upa-pace-browser-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const STATUS = path.join(HOME, 'state', 'sessions', 'master', 'status.json');
const RESET = Date.parse('2026-11-19T17:00:00Z') / 1000; // Thu 19 Nov 22:30 IST
const NOW = new Date('2026-11-17T08:17:00Z'); // Tue 17 Nov 13:47 IST

let server: ChildProcess;
let browser: Browser;

function writeStatus(week: number | null, resetsAt: number | null = RESET) {
  const seven = week === null ? {} : { seven_day: { used_percentage: week, ...(resetsAt ? { resets_at: resetsAt } : {}) } };
  fs.writeFileSync(STATUS, JSON.stringify({ model: { display_name: 'Opus' }, cost: { total_cost_usd: 1.2 }, context_window: { used_percentage: 34 }, rate_limits: { five_hour: { used_percentage: 12, resets_at: RESET - 3 * 86400 }, ...seven } }));
}

async function open(o: { phone?: boolean; scheme?: 'light' | 'dark'; full?: boolean; width?: number } = {}): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    ...(o.phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: o.width ?? 1280, height: 800 } }),
    colorScheme: o.scheme ?? 'light',
    timezoneId: 'Asia/Kolkata',
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.clock.setFixedTime(NOW);
  if (o.full) await page.addInitScript(() => localStorage.setItem('upa.compactBar', '0'));
  await page.goto(BASE);
  await page.locator('#master .pill').waitFor();
  return { ctx, page };
}
const pace = (p: Page) => p.locator('#master .chip.pace');
async function shot(p: Page, name: string, clip = true) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  const w = p.viewportSize()!.width;
  await p.screenshot({ path: path.join(SHOTS, name), ...(clip ? { clip: { x: 0, y: 0, width: w, height: w < 500 ? 420 : 260 } } : {}) });
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.dirname(STATUS), { recursive: true });
  writeStatus(41);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_')));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-pacebr-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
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
  spawnSync('tmux', ['-L', `upa-pacebr-${PORT}`, 'kill-server']);
});

describe('item 97: the weekly limit, pro-rated, in the title bar', { skip }, () => {
  test('under pace (41 % vs 66.2 %): green bar, the pace tick at 66.2 %, the label, the tooltip; the sheet on a tap', { timeout: 60_000 }, async () => {
    writeStatus(41);
    for (const scheme of ['light', 'dark'] as const) {
      const { ctx, page } = await open({ scheme });
      const c = pace(page);
      await c.waitFor();
      assert.match((await c.getAttribute('class'))!, /\bunder\b/);
      assert.equal(await c.locator('.pace-pro').textContent(), '66%');
      assert.equal(await c.locator('.pace-bar').getAttribute('style'), '--used: 41%; --pro: 66.2%;');
      assert.equal(await c.getAttribute('title'), 'Weekly 41% used · pro-rata 66.2% · 25.2 pts under pace · 59% left · resets Thu 22:30 (56.7 h) · 1.04%/h (25.0%/day) uses it all');
      const [fill, tick] = await c.evaluate((el) => [getComputedStyle(el.querySelector('.pace-bar')!, '::before').backgroundColor, getComputedStyle(el.querySelector('.pace-tick')!).backgroundColor]);
      assert.notEqual(fill, tick, 'the tick has its own colour');
      // ≥ 44 px to tap: a point 8 px above the chip still lands on it.
      const box = (await c.boundingBox())!;
      assert.ok(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.chip.pace'), [box.x + box.width / 2, box.y - 8]));
      await shot(page, `pace-desktop-${scheme}-under.png`);
      await c.click();
      const sheet = page.locator('.pace-sheet');
      await sheet.waitFor();
      assert.deepEqual(await sheet.locator('tr').evaluateAll((rs) => rs.map((r) => [...r.children].map((c) => c.textContent))), [
        ['Used this week', '41%'],
        ['Pro-rata (should have used by now)', '66.2%'],
        ['Under pace by', '25.2 pts'],
        ['Left', '59%'],
        ['Resets', 'Thu 22:30 · in 56.7 h'],
        ['To use it all by then', '1.04%/h · 25.0%/day'],
      ]);
      await shot(page, `pace-desktop-${scheme}-sheet.png`, false);
      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'detached' });
      await ctx.close();
    }
  });

  test('over pace (80 %): amber, "Over pace by 13.8 pts"; the compact bar and the full bar', { timeout: 60_000 }, async () => {
    writeStatus(80);
    for (const scheme of ['light', 'dark'] as const) {
      const compact = await open({ scheme });
      await pace(compact.page).waitFor();
      assert.match((await pace(compact.page).getAttribute('class'))!, /\bover\b/);
      await shot(compact.page, `pace-desktop-${scheme}-over.png`);
      await compact.ctx.close();
      // The full bar (Settings → Display) is wider than 1280 px with every chip (the usage chip is cut there too).
      const { ctx, page } = await open({ scheme, full: true, width: 1680 });
      const c = pace(page);
      await c.waitFor();
      assert.match((await c.getAttribute('class'))!, /\bover\b/);
      assert.ok(await page.locator('#master .chip.usage').isVisible(), 'next to the usage chip');
      await shot(page, `pace-desktop-${scheme}-over-fullbar.png`);
      await c.click();
      assert.equal(await page.locator('.pace-sheet tr').nth(2).textContent(), 'Over pace by13.8 pts');
      await page.mouse.click(600, 600);
      await page.locator('.pace-sheet').waitFor({ state: 'detached' });
      await ctx.close();
    }
  });

  test('phones: the bar and the tick only; a tap opens the sheet, which fits', { timeout: 60_000 }, async () => {
    for (const [week, state] of [[41, 'under'], [80, 'over']] as const) {
      writeStatus(week);
      for (const scheme of ['light', 'dark'] as const) {
        const { ctx, page } = await open({ phone: true, scheme });
        const c = pace(page);
        await c.waitFor();
        assert.equal(await c.locator('.pace-bar').isVisible(), true);
        assert.equal(await c.locator('.pace-pro').isVisible(), false, 'compact: no label');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        await shot(page, `pace-phone-${scheme}-${state}.png`);
        // Measured with the brand's fonts, which come from the internet after the page is drawn (font-display: swap):
        // with the fallback face the row is wider and the chip sits under the fade (one run in eight measured too early).
        // document.fonts.ready alone resolves before the fonts stylesheet has even arrived (or when it failed: no
        // internet, a network change mid-load): wait for a brand face to be loaded, up to 10 s.
        const branded = await page.waitForFunction(() => [...document.fonts].some((f) => /Plex/.test(f.family) && f.status === 'loaded'), null, { timeout: 10_000 }).then(() => true, () => false);
        await page.evaluate(() => document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => r(null)))));
        const b = (await c.boundingBox())!;
        const row = (await page.locator('#master').boundingBox())!;
        if (branded) assert.ok(b.x >= row.x && b.x + b.width <= row.x + row.width - 18, `on screen, not under the row's fade at the edge (${JSON.stringify([b, row])})`);
        else console.log(`the brand's web fonts did not load: the chip's place at the edge is not checked (${scheme}, ${state})`);
        await c.tap();
        const s = (await page.locator('.pace-sheet').boundingBox())!;
        assert.ok(s.x >= 0 && s.x + s.width <= 390, 'the sheet fits');
        if (state === 'under') await shot(page, `pace-phone-${scheme}-sheet.png`, false);
        await ctx.close();
      }
    }
  });

  test('no reset time, or no weekly window: no pace chip', { timeout: 30_000 }, async () => {
    writeStatus(41, null);
    let { ctx, page } = await open();
    await page.waitForTimeout(300);
    assert.equal(await pace(page).count(), 0);
    await ctx.close();
    writeStatus(null);
    ({ ctx, page } = await open());
    await page.waitForTimeout(300);
    assert.equal(await pace(page).count(), 0);
    await ctx.close();
  });
});
