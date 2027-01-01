import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// "Gemini usage" and "Codex usage" on the OS view's desktop, beside "Claude usage": offered where there are numbers, put there
// by the person only, with when and where they were read. SHOTS=<folder>: pictures, light and dark, computer and phone.

const SHOTS = process.env.SHOTS;
const H = 3_600_000;
const s = (ms: number) => Math.round((Date.now() + ms) / 1000);
const fresh = () => ({
  agy: { last: { at: Date.now() - 9 * 60_000, limits: [{ minutes: 300, usedPct: 41.2, resetsAt: s(2 * H) }, { minutes: 10_080, usedPct: 17.5, resetsAt: s(70 * H) }] } },
  codex: { last: { at: Date.now() - 20 * 60_000, machine: { id: 'mac', label: 'Studio Mac' }, limits: [{ minutes: 300, usedPct: 63, resetsAt: s(H) }, { minutes: 10_080, usedPct: 28, resetsAt: s(99 * H) }] } },
});

describe('Gemini usage and Codex usage', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  const put = (d: unknown) => fs.writeFileSync(path.join(k.home, '.one', 'engineusage.json'), JSON.stringify(d));
  const text = (p: Page, id: string) => p.locator(`[data-w="${id}"]`).innerText().then((t) => t.replace(/\s+/g, ' '));
  const open = async (phone = false) => {
    const p = await k.page('/universe');
    if (phone) await p.setViewportSize({ width: 390, height: 844 });
    await p.waitForSelector('.wg');
    return p;
  };
  const place = (widgets: unknown) => {
    const file = path.join(k.home, '.one', 'osdesk.json');
    const was = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { chosen: 'os' };
    fs.writeFileSync(file, JSON.stringify({ ...was, layout: { ...was.layout, widgets } }));
  };
  before(async () => {
    k = await kriyaOne({ testApps: false, prepare: (home) => {
      fs.writeFileSync(path.join(home, '.one', 'engineusage.json'), JSON.stringify(fresh()));
      const m = path.join(home, 'state', 'sessions', 'master');
      fs.mkdirSync(m, { recursive: true });
      fs.writeFileSync(path.join(m, 'status.json'), JSON.stringify({ rate_limits: { five_hour: { used_percentage: 34, resets_at: s(2.5 * H) }, seven_day: { used_percentage: 12, resets_at: s(90 * H) } } }));
    } });
  });
  after(async () => void (await k?.close()));

  test('a desktop as it was has neither; both are offered, and added small and wide', async () => {
    const p = await open();
    await p.waitForSelector('[data-w="usage"]');
    assert.equal(await p.locator('[data-w="gemini"], [data-w="codex"]').count(), 0);
    const add = async (name: string) => {
      await p.mouse.click(620, 560, { button: 'right' });
      await p.getByRole('menuitem', { name: 'Add widget' }).click();
      await p.getByRole('button', { name }).click();
    };
    await p.locator('[data-w="workers"]').click({ button: 'right' });
    await p.getByRole('menuitem', { name: 'Remove' }).click();
    await add('Gemini usage: Small');
    await add('Codex usage: Wide');
    assert.match(await text(p, 'gemini'), /^Gemini usage 41% 5 h 18% week/);
    const codex = await text(p, 'codex');
    assert.match(codex, /^Codex usage 5 hours new [\w ]*\d\d:\d\d 63% This week new .+ 28% Read .*\d\d:\d\d on Studio Mac/);
    await p.close();
  });

  test('old numbers say so, small too; one without a source stays and says why, and is not offered', async () => {
    const old = fresh();
    old.agy.last.at -= 26 * H;
    old.agy.last.limits[0]!.resetsAt = s(-22 * H);
    await k.restart(() => (put({ agy: old.agy }), place([{ id: 'gemini', size: 'S' }, { id: 'codex', size: 'M' }])));
    const p = await open();
    await p.waitForSelector('[data-w="gemini"]');
    assert.match(await text(p, 'gemini'), /Read \d+ \w+, \d\d:\d\d/);
    assert.match(await text(p, 'codex'), /^Codex usage (Not signed in|No numbers yet)\./);
    await p.mouse.click(300, 620, { button: 'right' });
    await p.getByRole('menuitem', { name: 'Add widget' }).click();
    assert.equal(await p.getByRole('button', { name: /^Codex usage: (Small|Wide|On the desktop)$/ }).count(), 0);
    await p.keyboard.press('Escape');
    await p.locator('[data-w="gemini"]').click({ button: 'right' });
    await p.getByRole('menuitem', { name: 'Make it wide' }).click();
    assert.match(await text(p, 'gemini'), /new since (\d+ \w+, )?\d\d:\d\d/);
    if (SHOTS) for (const w of ['gemini', 'codex']) await p.locator(`[data-w="${w}"]`).screenshot({ path: path.join(SHOTS, `old-or-none-${w}.png`) });
    await p.close();
    assert.deepEqual(k.errors, []);
  });

  test('small and old, where there is the least room: the phone’s top row and a low screen', async () => {
    const old = fresh();
    for (const e of [old.agy, old.codex]) e.last.at -= 26 * H;
    await k.restart(() => (put(old), place([{ id: 'gemini', size: 'S' }, { id: 'codex', size: 'S' }])));
    for (const [w, h] of [[390, 844], [360, 740], [1280, 680]] as const) {
      const p = await k.page('/universe');
      await p.setViewportSize({ width: w, height: h });
      await p.waitForSelector('[data-w="codex"].s');
      await p.waitForTimeout(300);
      const cut = await p.locator('.wg').evaluateAll((l) => l.filter((e) => e.scrollHeight > e.clientHeight || [...e.children].some((c) => c.scrollHeight > c.clientHeight + 1 || c.scrollWidth > c.clientWidth)).map((e) => e.textContent));
      assert.deepEqual(cut, [], `${w}x${h}`);
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `small-old-${w}x${h}.png`) });
      await p.close();
    }
  });

  test('pictures, and nothing is cut off', async () => {
    const ids = ['usage', 'gemini', 'codex'];
    for (const size of ['S', 'M']) {
      await k.restart(() => (put(fresh()), place([...ids.map((id, i) => ({ id, size, at: size === 'S' ? [4 - i, 2] : [2, i], moved: i + 1 })), { id: 'clock', size: 'S' }])));
      for (const phone of [false, true]) {
        const p = await open(phone);
        await p.waitForSelector(`[data-w="codex"].${size.toLowerCase()}`);
        for (const mode of ['light', 'dark']) {
          await p.evaluate((m) => (window as any).TSKit.setMode(m), mode);
          const cut = await p.locator('.wg').evaluateAll((l) => l.filter((e) => e.scrollHeight > e.clientHeight + 1 || [...e.querySelectorAll('.grow')].some((g) => g.scrollHeight > g.clientHeight + 1)).map((e) => (e as HTMLElement).dataset.w));
          assert.deepEqual(cut, [], `${size} ${phone ? 'phone' : 'computer'}`);
          if (SHOTS) {
            await p.waitForTimeout(500);
            await p.screenshot({ path: path.join(SHOTS, `${phone ? 'phone' : 'computer'}-${size === 'S' ? 'small' : 'wide'}-${mode}.png`) });
          }
        }
        await p.close();
      }
    }
    assert.deepEqual(k.errors, []);
  });
});
