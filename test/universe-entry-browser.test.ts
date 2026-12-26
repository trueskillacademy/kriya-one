import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { kriyaOne } from './universe-one.ts';

// Kriya Universe's switch in Settings and the ways in (Kriya's top bar, the ⋯ menu) and back, in a whole Kriya One.

describe('Kriya Universe: the way in and back', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  before(async () => void (k = await kriyaOne({ on: false })));
  after(async () => void (await k?.close()));
  test('off: no way in, and the page is not there; on: the top bar and the ⋯ menu, at once; Back comes back', async () => {
    const p = await k.page('/');
    await p.waitForSelector('#btn-universe', { state: 'attached' });
    assert.ok(await p.isHidden('#btn-universe'));
    assert.equal((await k.ctx.request.get(`${k.base}/universe`)).status(), 404);
    const settings = await k.page('/setup#settings/devices/machines');
    const box = settings.locator('input[name="universe-beta"]');
    await box.waitFor({ timeout: 25_000 });
    assert.equal(await box.isChecked(), false);
    await box.click();
    await settings.waitForSelector('[data-universe-beta="on"]');
    await settings.close();
    await p.waitForSelector('#btn-universe:not([hidden])');
    assert.match((await p.textContent('#btn-universe'))!, /Kriya Universe/);
    await p.locator('#btn-more, [aria-label="More"], .more-btn').first().click();
    await p.getByRole('menuitem', { name: /Kriya Universe/ }).or(p.locator('[data-id="universe"], [data-act="universe"]')).first().waitFor();
    await p.keyboard.press('Escape');
    await p.click('#btn-universe');
    await p.waitForURL(`${k.base}/universe`);
    await p.waitForSelector('.dock [data-id="workers"]');
    await p.click('#back');
    await p.waitForURL(`${k.base}/`);
    await p.close();
  });

  test('the view is remembered: Kriya opens in the one used last; a link into Classic still goes there', async () => {
    const at = async (path: string) => {
      const p = await k.page(path);
      await p.waitForSelector('#btn-universe:not([hidden]), .dock [data-id="workers"]');
      const got = new URL(p.url());
      await p.close();
      return got.pathname + got.hash;
    };
    assert.equal(await at('/'), '/', 'Classic was used last');
    const p = await k.page('/');
    assert.match((await p.locator('#btn-universe:not([hidden])').textContent())!, /^\s*Switch to /);
    await p.click('#btn-universe');
    await p.waitForSelector('.dock [data-id="workers"]');
    await p.close();
    assert.equal(await at('/'), '/universe');
    assert.equal(await at('/#workers'), '/#workers');
    const q = await k.page('/universe');
    assert.match((await q.textContent('#back'))!, /Switch to Classic/);
    await q.click('#back');
    await q.waitForSelector('#btn-universe:not([hidden])');
    await q.waitForTimeout(500); // it doesn't come straight back
    assert.equal(new URL(q.url()).pathname, '/');
    await q.close();
    assert.equal(await at('/'), '/');
    assert.deepEqual(k.errors, []);
  });
});
