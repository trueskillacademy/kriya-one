import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { CHROME, rig, shot, until } from './machinerig.ts';

// HY1 in Settings → System → Disk: nothing is ticked or removed by itself; the question names exactly the chosen lines;
// Cancel has the focus; what stayed says why; Put back and Delete now; the assistant's own token can't do it.

const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const DAY = 86_400_000;
const at = (d: number) => new Date(Date.now() - d * DAY).toISOString().replace(/\.\d+Z/, 'Z');
const row = (n: string, kind: string, path: string, o: object) => ({ id: `${kind}-${n.repeat(16)}`, kind, path, name: '', bytes: 0, files: 3, lastUsed: at(20), why: '', print: n.repeat(32), ...o });

describe('HY1 · Settings → System → Disk', { skip }, () => {
  let k: Awaited<ReturnType<typeof rig>>;
  let mc: Awaited<ReturnType<typeof k.join>>;
  let items: any[] = [];
  let trash: any[] = [];
  const reset = () => {
    trash = [];
    items = [
      row('1', 'folder', '/home/u/kriya-jobs/reports/quarterly', { name: 'quarterly report', bytes: 4_210_000_000, why: 'The worker has ended and its files were copied back to Kriya.' }),
      row('2', 'engine', '/home/u/.kriya-host/harnesses/codex/1.0.0', { name: 'codex 1.0.0', bytes: 212_000_000, lastUsed: at(41), why: 'An older version: a newer one is installed.' }),
      row('3', 'state', '/home/u/.kriya-host/jobs/hwabc123', { name: 'quarterly report', bytes: 48_000, why: 'Kriya’s own notes and logs of a worker that has ended.' }),
    ];
  };
  const kept = [row('4', 'folder', '/home/u/kriya-jobs/site', { name: 'site', bytes: 90_000_000, print: '', why: 'it has git commits that are not pushed' }), row('5', 'folder', '/home/u/kriya-jobs/live', { name: 'live', bytes: 1_000, print: '', why: 'the worker live is running' })];
  before(async () => {
    reset();
    k = await rig();
    mc = await k.join('studio-pc', { answer: (op, a) => {
      if (op !== 'leftovers') return { ok: true };
      const disk = { total: 1_000_000_000_000, avail: 212_000_000_000 };
      if (a.action === 'list') return { items, kept, trash, disk };
      const results = (a.items ?? a.ids.map((id: string) => ({ id }))).map((x: any) => {
        const it = items.find((y) => y.id === x.id);
        if (it?.kind === 'engine') return { id: x.id, ok: false, error: 'a worker is running on this machine' };
        if (it) trash.push({ id: 'a'.repeat(23) + trash.length, kind: it.kind, path: it.path, name: it.name, bytes: it.bytes, at: at(0), until: at(-7) });
        items = items.filter((y) => y !== it);
        if (!it) trash = trash.filter((y) => y.id !== x.id);
        return { id: x.id, ok: true };
      });
      return { results, trash, disk };
    } });
    await k.join('old-pc', { answer: (op) => {
      if (op === 'leftovers') throw new Error('unknown call "leftovers"');
      return { ok: true };
    } });
  });
  after(async () => void (await k?.stop()));
  const sent = (action: string) => mc.calls.filter((c) => c.op === 'leftovers' && c.args.action === action);
  const openDisk = async (page: Page) => {
    await page.addInitScript(() => localStorage.setItem('kriya-settings-mode', 'advanced'));
    await page.goto(`${k.base}/setup#settings/system/leftovers`);
    const box = page.locator(`[data-disk-machine="${mc.id}"]`);
    await box.waitFor();
    return box;
  };
  const look = async (box: ReturnType<Page['locator']>) => {
    await box.locator('button[name=disk-look]').click();
    await box.locator('[data-disk-items], [data-disk-trash]').first().waitFor();
  };

  test('look, choose, approve exactly that, put back, delete for good', { timeout: 120_000 }, async () => {
    const { page } = await k.open();
    const box = await openDisk(page);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(sent('list').length, 0, 'it looked by itself');
    await look(box);
    assert.equal(await box.locator('input[name=disk-item]:checked').count(), 0);
    assert.ok(await box.locator('button[name=disk-trash]').isDisabled());
    assert.match(await box.innerText(), /4\.2 GB · last used 20 days ago/);
    await box.locator('[data-disk-kept] summary').click();
    assert.match(await box.locator('[data-disk-kept]').innerText(), /Kept because it has git commits that are not pushed\./);
    assert.equal(await box.locator('[data-disk-kept] input').count(), 0);
    // By keyboard: two of the three.
    for (const i of [0, 1]) {
      await box.locator('input[name=disk-item]').nth(i).focus();
      await page.keyboard.press('Space');
    }
    assert.match(await box.locator('[data-disk-sum]').innerText(), /2 items chosen, 4\.4 GB/);
    await box.locator('button[name=disk-trash]').focus();
    await page.keyboard.press('Enter');
    const ask = page.locator('dialog.k-dialog[data-tone=danger][open]');
    await ask.waitFor();
    assert.deepEqual(await ask.locator('li code').allInnerTexts(), [items[0].path, items[1].path]);
    await shot(page, 'hy1-confirm-light.png');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Cancel');
    await page.keyboard.press('Enter');
    await ask.waitFor({ state: 'detached' });
    assert.equal(sent('remove').length, 0);
    await box.locator('button[name=disk-trash]').click();
    await ask.getByRole('button', { name: 'Move to trash' }).click();
    const c = await until('the call', () => sent('remove')[0]);
    assert.deepEqual(c.args.items.map((x: any) => x.path), ['/home/u/kriya-jobs/reports/quarterly', '/home/u/.kriya-host/harnesses/codex/1.0.0']);
    assert.match(await box.locator('[data-disk-stayed]').innerText(), /codex\/1\.0\.0 a worker is running on this machine/);
    await until('the message', async () => /1 item moved to the trash/.test(await box.innerText()));
    await shot(page, 'hy1-trash-light.png');
    await box.locator('button[name=disk-restore]').click();
    await until('put back', () => sent('restore')[0]);
    await box.locator('[data-disk-trash]').waitFor({ state: 'detached' });
    // Once more, and deleted for good after a question.
    reset();
    await look(box);
    await box.locator('input[name=disk-all]').check();
    await box.locator('button[name=disk-trash]').click();
    await ask.getByRole('button', { name: 'Move to trash' }).click();
    await box.locator('button[name=disk-purge]').first().click();
    assert.match(await ask.innerText(), /can’t be undone/);
    await ask.getByRole('button', { name: 'Delete for good' }).click();
    const p = await until('the purge', () => sent('purge')[0]);
    assert.equal(p.args.ids.length, 1);
    assert.deepEqual(k.errors, []);
  });

  test('an older Kriya Host says to update; without the page nobody can use it', { timeout: 60_000 }, async () => {
    const { page } = await k.open();
    await openDisk(page);
    const old = page.locator('.disk-machine', { hasText: 'old-pc' });
    await old.locator('button[name=disk-look]').click();
    await until('the words', async () => /older Kriya Host.*update it/.test(await old.innerText()));
    const n = mc.calls.length;
    const r = await fetch(`${k.base}/api/one/machines/${mc.id}/leftovers`, { method: 'POST', headers: { authorization: 'Bearer mrig-master', 'content-type': 'application/json' }, body: '{"action":"list"}' });
    assert.ok([401, 403, 404].includes(r.status), String(r.status));
    assert.equal(mc.calls.length, n);
  });

  test('desktop and phone, light and dark: nothing is cut off', { timeout: 120_000 }, async () => {
    for (const phone of [false, true])
      for (const dark of [false, true]) {
        reset();
        const { ctx, page } = await k.open({ dark, phone });
        const box = await openDisk(page);
        await look(box);
        await box.locator('input[name=disk-item]').first().check();
        await box.locator('[data-disk-kept] summary').click();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `wider than the page (${phone ? 'phone' : 'desktop'})`);
        await box.scrollIntoViewIfNeeded();
        await shot(page, `hy1-disk-${phone ? '390' : 'desktop'}-${dark ? 'dark' : 'light'}.png`);
        await ctx.close();
      }
    assert.deepEqual(k.errors, []);
  });
});
