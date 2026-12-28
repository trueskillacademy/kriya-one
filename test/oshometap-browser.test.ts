import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { shell } from './osshell-one.ts';

// Two quick taps go to the OS view's home screen on a phone (web/universe/phone.js), with a finger's events.

type Shell = Awaited<ReturnType<typeof shell>>;

describe('Two quick taps go home', () => {
  let x: Shell;
  let k: Shell['k'];
  let bad: Shell['bad'];
  let until: Shell['until'];
  let shot: Shell['shot'];
  let phone: Shell['phone'];
  let front: Shell['front'];
  before(async () => {
    x = await shell();
    ({ k, bad, until, shot, phone, front } = x);
  });
  after(async () => void (await x?.close()));

  test('two quick taps on a bar go to the home screen; one tap and an app’s inside work as before', async () => {
    const p = await phone();
    const twice = async (sel: string, pos?: { x: number; y: number }) => {
      const b = (await p.locator(sel).first().boundingBox())!;
      const [x, y] = pos ? [b.x + pos.x, b.y + pos.y] : [b.x + b.width / 2, b.y + b.height / 2];
      await p.touchscreen.tap(x, y);
      await p.touchscreen.tap(x, y);
    };
    const open = async () => {
      await p.locator('.d-ico[data-id="workforce"]').tap();
      await until(async () => (await front(p)) === 'workforce', 'AI Workforce');
    };
    await open();
    await p.locator('#win-workforce .win-name').tap();
    await p.waitForTimeout(500);
    assert.equal(await front(p), 'workforce', 'one tap is not two');
    await p.locator('#win-workforce .win-name').tap();
    await p.waitForTimeout(400);
    assert.equal(await front(p), 'workforce', 'nor are two slow ones');
    await twice('#win-workforce .win-name');
    await until(async () => (await front(p)) === null, 'home from the title bar');
    await p.waitForTimeout(500);
    assert.equal(await front(p), null, 'its click opened nothing there');
    assert.equal(await p.locator('.strip .n-apps').textContent(), '1', 'what is open stays open');
    await shot(p, 'phone-home-after-double-tap');
    // The Desktop tab: one tap goes to the app that was open, two go home.
    await open();
    await p.tap('[data-tab-to="kriya"]');
    await p.tap('[data-tab-to="desk"]');
    await p.waitForTimeout(400);
    assert.equal(await front(p), 'workforce');
    await p.tap('[data-tab-to="kriya"]');
    await p.waitForTimeout(400);
    await twice('[data-tab-to="desk"]');
    await until(async () => (await front(p)) === null && (await p.getAttribute('body', 'data-tab')) === 'desk', 'home from the tab');
    // Inside an app two taps are the app's.
    await open();
    const row = p.locator('#win-workforce .w-row').first();
    await twice('#win-workforce .w-row');
    await p.waitForTimeout(500);
    assert.equal(await front(p), 'workforce');
    assert.ok(await row.count());
    assert.equal(await p.evaluate(() => visualViewport!.scale), 1, 'no zoom');
    // From the chat's own bar.
    await p.tap('[data-tab-to="kriya"]');
    await p.waitForTimeout(400);
    await twice('#conv .k-bar .k-sp');
    await until(async () => (await front(p)) === null && (await p.getAttribute('body', 'data-tab')) === 'desk', 'home from the chat');
    await p.close();
  });

  test('no errors in the page', () => assert.deepEqual([k.errors, bad], [[], []]));
});
