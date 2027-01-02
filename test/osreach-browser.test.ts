import assert from 'node:assert/strict';
import { after, afterEach, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// The OS view while Kriya does not answer. On a Windows PC (2 January 2027) the server stood still and the page was an
// empty wallpaper that said nothing: its one message was gone after seconds. It stays now until Kriya answers again.

describe('the OS view says that Kriya does not answer, for as long as that is so', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let p: Page;
  before(async () => void (k = await kriyaOne()));
  afterEach(async () => {
    k.freeze(false);
    await p?.close();
  });
  after(async () => void (await k?.close()));
  const note = () => p.locator('.os-away');
  const open = async (wait = true) => {
    p = await k.ctx.newPage();
    if (wait) await p.goto(`${k.base}/universe`), await p.waitForSelector('#kriya textarea');
  };

  test('it stands still while the desktop is open: a message with Reload, until it answers', { timeout: 90_000 }, async () => {
    await open();
    assert.equal(await note().count(), 0, 'nothing is said while all is well');
    k.freeze(true);
    await note().waitFor({ timeout: 40_000 });
    assert.match(await note().innerText(), /Kriya isn’t answering/);
    assert.equal(await note().getByRole('button', { name: 'Reload' }).count(), 1);
    await p.waitForTimeout(7000); // longer than any other note stays
    assert.equal(await note().count(), 1, 'it stays');
    k.freeze(false);
    await note().waitFor({ state: 'detached', timeout: 15_000 });
    assert.ok(await p.locator('#kriya textarea').isVisible(), 'the desktop is as it was');
  });

  test('it stands still while the page opens: the message comes, and then the desktop by itself', { timeout: 60_000 }, async () => {
    await open(false);
    await p.route('**/api/os/desk/state', async (r) => (k.freeze(true), await r.continue()), { times: 1 });
    await p.goto(`${k.base}/universe`, { waitUntil: 'commit' });
    await note().waitFor({ timeout: 25_000 });
    k.freeze(false);
    await p.waitForSelector('#kriya textarea', { timeout: 15_000 });
    await note().waitFor({ state: 'detached', timeout: 15_000 });
  });

  test('the desktop’s own calls fail: it is said and stays; the page does not load itself again', { timeout: 60_000 }, async () => {
    await open(false);
    let loads = 0;
    let refuse = true;
    p.on('load', () => loads++);
    await p.route('**/api/universe/options', (r) => (refuse ? r.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"no"}' }) : r.continue()));
    await p.goto(`${k.base}/universe`);
    await note().waitFor({ timeout: 10_000 });
    assert.match(await note().innerText(), /can’t load/);
    await p.waitForTimeout(7000);
    assert.equal(await note().count(), 1);
    assert.equal(loads, 1);
    refuse = false;
    await p.waitForSelector('#kriya textarea', { timeout: 10_000 });
    assert.equal(await note().count(), 0);
  });

  test('Reload loads the page again', { timeout: 60_000 }, async () => {
    await open(false);
    await p.route('**/api/universe/options', (r) => r.fulfill({ status: 500, body: '{}' }), { times: 1 });
    await p.goto(`${k.base}/universe`);
    await Promise.all([p.waitForEvent('load'), note().getByRole('button', { name: 'Reload' }).click()]);
    await p.waitForSelector('#kriya textarea');
    assert.equal(await note().count(), 0);
  });
});
