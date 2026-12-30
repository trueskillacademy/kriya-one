import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { CHROME, rig, shot, until } from './machinerig.ts';

// KH2 in Settings → Devices → Machines: a development build is named as one on its row and in its dialog, the latest
// published version is offered, and a downgrade is confirmed first (Cancel has the focus).

const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
// The version of this checkout: the server is that, and the portal has it.
const V = fs.readFileSync(path.join(import.meta.dirname, '..', 'VERSION'), 'utf8').trim();
const rx = (text: string, end = '') => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + end);
const portal = http.createServer((req, res) => {
  if (req.url === '/host/latest.json') return void res.end(`{"version":"${V}"}`);
  if (req.url === `/host/${V}/SHA256SUMS`) return void res.end(`${'b'.repeat(64)}  kriya-host-linux-arm64\n`);
  res.writeHead(404).end();
});

describe('KH2 · a development build in Settings → Machines', { skip }, () => {
  let k: Awaited<ReturnType<typeof rig>>;
  let mc: Awaited<ReturnType<typeof k.join>>;
  let older: Awaited<ReturnType<typeof k.join>>;
  before(async () => {
    await new Promise<void>((r) => portal.listen(0, '127.0.0.1', () => r()));
    k = await rig({ env: { KRIYA_PORTAL_URL: `http://127.0.0.1:${(portal.address() as any).port}` } });
    mc = await k.join('studio-pc', { version: `v${V}-7-gabc1234`, answer: (op) => (op === 'jobstate' ? { exists: true, running: true } : { ok: true }) });
    older = await k.join('garage-pc', { version: '0.5.10-2-gabc1234' });
  });
  after(async () => {
    await k?.stop();
    portal.close();
  });
  const actions = async (page: Page, id: string) => {
    await page.goto(`${k.base}/setup#settings/devices/machines`);
    await page.locator(`#machines li.mc-row[data-machine="${id}"] button.mc-row-trigger`).click();
    const dlg = page.locator('dialog.mc-dialog[open]');
    await dlg.waitFor();
    await dlg.getByRole('tab', { name: 'Actions' }).click();
    return dlg.locator(`[data-host-update="${id}"]`);
  };

  test('the row and the dialog say it; the downgrade asks first; Cancel starts nothing; confirmed, it starts', { timeout: 90_000 }, async () => {
    await until('the offer', async () => (await k.api('/api/one/machines')).body.machines.every((m: any) => m.update.offer));
    const { page } = await k.open();
    const card = await actions(page, mc.id);
    const row = page.locator(`#machines li.mc-row[data-machine="${mc.id}"]`);
    assert.match(await row.innerText(), /Kriya Host, development build/);
    assert.equal(await row.locator('[data-update-badge=dev]').innerText(), 'Development build');
    assert.match(await page.locator('[data-mc-status]').innerText(), rx(`Kriya Host v${V}-7-gabc1234`, '$'));
    assert.match(await card.innerText(), rx(`This machine: v${V}-7-gabc1234 · Latest published: v${V}`));
    assert.match(await card.locator('[data-update-downgrade]').innerText(), /^This is a downgrade: /);
    const btn = card.locator('button[name=machine-update-host]');
    assert.equal(await btn.innerText(), `Downgrade to v${V}`);
    await btn.focus();
    await page.keyboard.press('Enter');
    const ask = page.locator('dialog.k-dialog[data-tone=danger][open]');
    await ask.waitFor();
    assert.match(await ask.innerText(), /Downgrade Kriya Host on studio-pc\?.*This is a downgrade/s);
    await shot(page, 'kh2-confirm-light.png');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Cancel');
    await page.keyboard.press('Enter');
    await ask.waitFor({ state: 'detached' });
    assert.equal(mc.calls.filter((c) => c.op === 'task').length, 0);
    await btn.click();
    await ask.getByRole('button', { name: `Downgrade to v${V}` }).click();
    const c = await until('the update there', () => mc.calls.find((x) => x.op === 'task'));
    assert.match(c.args.script, rx(`--version ${V} --sha256 ${'b'.repeat(64)}`));
    await until('updating', async () => (await card.getAttribute('data-update-state')) === 'updating');
    mc.hello(`v${V}-7-gabc1234`);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await k.api('/api/one/machines')).body.machines.find((m: any) => m.id === mc.id).update.state, 'updating');
    mc.hello(V);
    await until('done', async () => (await k.api('/api/one/machines')).body.machines.find((m: any) => m.id === mc.id).update.state === 'up-to-date');
    mc.hello(`v${V}-7-gabc1234`);
  });

  test('the server refuses a downgrade that was not confirmed', async () => {
    const r = await k.api(`/api/one/machines/${mc.id}/update-host`, { version: V });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /downgrade/);
  });

  test('a newer published version: no warning, no question', { timeout: 60_000 }, async () => {
    const { page } = await k.open();
    const card = await actions(page, older.id);
    assert.match(await card.innerText(), rx(`The latest published version, ${V}, is newer.`));
    assert.equal(await card.locator('[data-update-downgrade]').count(), 0);
    await card.getByRole('button', { name: /Update Kriya Host/ }).click();
    await until('the update there', () => older.calls.find((x) => x.op === 'task'));
    older.hello('0.5.10-2-gabc1234');
  });

  test('light, dark, desktop and a phone: nothing wider than the screen; no page errors', { timeout: 90_000 }, async () => {
    for (const phone of [false, true]) for (const dark of [false, true]) {
      const { ctx, page } = await k.open({ phone, dark });
      const card = await actions(page, mc.id);
      await card.scrollIntoViewIfNeeded();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `phone=${phone}`);
      const over = await card.evaluate((c) => [...c.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length);
      assert.equal(over, 0);
      await shot(page, `kh2-dialog-${phone ? '390' : 'desktop'}-${dark ? 'dark' : 'light'}.png`);
      await page.keyboard.press('Escape');
      await page.locator('dialog.mc-dialog').waitFor({ state: 'detached' });
      await page.locator(`#machines li.mc-row[data-machine="${mc.id}"]`).scrollIntoViewIfNeeded();
      await shot(page, `kh2-list-${phone ? '390' : 'desktop'}-${dark ? 'dark' : 'light'}.png`);
      await ctx.close();
    }
    assert.deepEqual(k.errors, []);
  });
});
