import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// The question at the end of setup (/welcome): Classic or OS view, asked once of a new installation, on whole throwaway
// Kriyas. SHOTS=<folder>: pictures of it at every size, light and dark.

const SIZES = [[1280, 720], [1440, 900], [1920, 1080], [390, 844], [360, 740]] as const;
type K = Awaited<ReturnType<typeof kriyaOne>>;
const at = (p: Page) => new URL(p.url()).pathname;

describe('Classic or OS view, at the end of setup', () => {
  const all: K[] = [];
  let a: K;
  let b: K;
  before(async () => {
    [a, b] = await Promise.all([kriyaOne({ on: false }), kriyaOne({ on: false })]);
    all.push(a, b);
  });
  after(async () => {
    await Promise.all(all.map((k) => k.close()));
  });

  test('both answers can be read and pressed at every size; nothing comes from outside', async () => {
    const p = await a.ctx.newPage();
    const outside: string[] = [];
    const bad: string[] = [];
    // The brand's own web fonts are on every page of Kriya (server/brand.ts fontsLink); nothing else may come from outside.
    p.on('request', (r) => /^(https?|wss?):/.test(r.url()) && ![new URL(a.base).host, 'fonts.googleapis.com', 'fonts.gstatic.com'].includes(new URL(r.url()).host) && outside.push(r.url()));
    p.on('console', (m) => ['error', 'warning'].includes(m.type()) && bad.push(m.text()));
    p.on('pageerror', (e) => bad.push(String(e)));
    for (const scheme of ['light', 'dark'] as const) {
      await p.emulateMedia({ colorScheme: scheme });
      for (const [width, height] of SIZES) {
        await p.setViewportSize({ width, height });
        await p.goto(`${a.base}/welcome`);
        await p.waitForSelector('#o-dock img');
        const seen = await p.evaluate(() => ({
          wide: document.documentElement.scrollWidth - innerWidth,
          buttons: [...document.querySelectorAll('[data-pick]')].map((x) => x.getBoundingClientRect()).map((r) => ({ in: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth, h: r.height })),
          cards: [...document.querySelectorAll('.card')].map((x) => x.getBoundingClientRect()).map((r) => [Math.round(r.left), Math.round(r.top)]),
        }));
        const what = `${width}x${height} ${scheme}`;
        assert.ok(seen.wide <= 0, `${what}: wider than the screen by ${seen.wide}`);
        assert.ok(seen.buttons.every((x) => x.in && x.h >= 44), `${what}: ${JSON.stringify(seen.buttons)}`);
        const [classic, os] = seen.cards;
        assert.ok(width > 760 ? classic![0]! < os![0]! && classic![1] === os![1] : classic![1]! < os![1]!, `${what}: Classic comes first`);
        if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, `welcome-${width}x${height}-${scheme}.png`) });
      }
    }
    assert.match((await p.textContent('[data-view="os"] h2'))!, /Experimental/);
    assert.deepEqual([outside, bad], [[], []]);
    await p.close();
  });

  test('Classic: the chat opens, the OS view is there to switch to, and the question never comes again', async () => {
    const p = await a.page('/welcome');
    await p.click('[data-pick="classic"]');
    await p.waitForURL(`${a.base}/`);
    await p.waitForSelector('#btn-universe:not([hidden])');
    await p.goto(`${a.base}/welcome`);
    assert.equal(at(p), '/');
    assert.equal(JSON.parse(fs.readFileSync(path.join(a.home, '.one', 'osdesk.json'), 'utf8')).view, 'classic');
  });

  test('OS view, by keyboard: it opens at once, without a visit to Settings', async () => {
    const p = await b.page('/welcome');
    await p.focus('[data-pick="os"]');
    await p.keyboard.press('Enter');
    await p.waitForURL(`${b.base}/universe`);
    await p.waitForSelector('#dock [data-id="sheet"]');
    assert.equal(JSON.parse(fs.readFileSync(path.join(b.home, '.one', 'osdesk.json'), 'utf8')).view, 'os');
    assert.deepEqual([a.errors, b.errors], [[], []]);
  });
});
