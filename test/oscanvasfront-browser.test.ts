import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { shell } from './osshell-one.ts';

// A page that Kriya shows brings the OS view's Whiteboard to the front (web/universe/canvasfront.js): not while the person types
// or talks, and only as a notice for background work.

type Shell = Awaited<ReturnType<typeof shell>>;

describe('A page on the canvas comes to the front in the OS view', () => {
  let x: Shell;
  let k: Shell['k'];
  let bad: Shell['bad'];
  let until: Shell['until'];
  let shot: Shell['shot'];
  let desk: Shell['desk'];
  let phone: Shell['phone'];
  let front: Shell['front'];
  let show: Shell['show'];
  let onBoard: Shell['onBoard'];
  let narrow: Shell['narrow'];
  before(async () => {
    x = await shell();
    ({ k, bad, until, shot, desk, phone, front, show, onBoard, narrow } = x);
  });
  after(async () => void (await x?.close()));

  test('a page Kriya shows comes to the front with the Whiteboard; the last one wins; nothing after a reload', async () => {
    const p = await desk();
    await p.click('.dock [data-id="files"]');
    await until(async () => (await front(p)) === 'files', 'Files');
    const plan = await show('Plan');
    await until(() => onBoard(p, 'Plan'), 'the Whiteboard with Plan');
    await shot(p, 'desktop-canvas-front');
    await p.click('.dock [data-id="files"]');
    await Promise.all([show('One'), show('Two')]);
    const last = await show('Three');
    await until(() => onBoard(p, 'Three'), 'the last one');
    await p.click('#win-whiteboard [data-win="min"]');
    await show('Plan', { item_id: plan });
    await until(() => onBoard(p, 'Plan'), 'an update, from minimised');
    await p.click('#win-whiteboard [data-win="close"]');
    await p.reload();
    await p.waitForSelector('#kriya textarea');
    await p.waitForTimeout(1200);
    assert.notEqual(await front(p), 'whiteboard', 'not for an old page');
    assert.ok(last);
    await p.close();
  });

  test('it waits while the person types, in Kriya’s line, on a page of the Whiteboard, and while they talk', async () => {
    const p = await desk();
    await p.click('.dock [data-id="files"]');
    await until(async () => (await front(p)) === 'files', 'Files');
    await p.waitForTimeout(1000); // it may take the keyboard once, when it has loaded
    await p.locator('#kriya textarea').pressSequentially('half a sen');
    await show('Later one');
    await show('Later two');
    await p.waitForTimeout(900);
    assert.equal(await front(p), 'files', 'still typing');
    assert.equal(await p.inputValue('#kriya textarea'), 'half a sen');
    await shot(p, 'desktop-canvas-waits-typing');
    await p.keyboard.press('Enter');
    await until(() => onBoard(p, 'Later two'), 'it was sent');
    assert.ok(await p.evaluate(() => document.activeElement!.matches('#kriya textarea')), 'the keyboard stays where it was');
    // On a page of the Whiteboard itself: that page stays.
    const line = p.locator('.canvas-body > iframe.frame:not([hidden])').contentFrame().locator('#typed');
    await line.click();
    await line.pressSequentially('my words');
    await show('Other page');
    await p.waitForTimeout(900);
    assert.ok(await onBoard(p, 'Later two'));
    assert.equal(await line.inputValue(), 'my words');
    await p.locator('#win-whiteboard .win-name').click(); // elsewhere
    await until(() => onBoard(p, 'Other page'), 'they have finished');
    // Talking.
    await p.click('.dock [data-id="files"]');
    const orb = (await p.locator('#kriya .k-ask .k-orb').boundingBox())!;
    await p.mouse.move(orb.x + 9, orb.y + 9);
    await p.mouse.down();
    await until(async () => (await p.getAttribute('#kriya', 'data-voice')) === 'recording', 'recording');
    await show('While talking');
    await p.waitForTimeout(900);
    assert.equal(await front(p), 'files', 'still recording');
    await shot(p, 'desktop-canvas-waits-recording');
    await p.mouse.up();
    await until(() => onBoard(p, 'While talking'), 'it was said', 20_000);
    await p.close();
  });

  test('background work gives only a notice; a tap on it opens that page', async () => {
    const p = await desk();
    await p.click('.dock [data-id="files"]');
    await until(async () => (await front(p)) === 'files', 'Files');
    await show('Nightly report', { focus: false });
    const note = p.locator('.os-toast', { hasText: '“Nightly report” is on the Whiteboard.' });
    await note.waitFor();
    await p.waitForTimeout(500);
    assert.equal(await front(p), 'files');
    await shot(p, 'desktop-canvas-notice');
    await note.locator('button').click();
    await until(() => onBoard(p, 'Nightly report'), 'the page of the notice');
    await p.close();
  });

  test('on a phone too: over the chat, not while typing; and the notice', async () => {
    const p = await phone();
    await p.tap('[data-tab-to="kriya"]');
    await p.locator('#conv textarea').tap();
    await p.locator('#conv textarea').pressSequentially('wait for m');
    await show('For the phone');
    await p.waitForTimeout(900);
    assert.equal(await p.getAttribute('body', 'data-tab'), 'kriya');
    await shot(p, 'phone-canvas-waits-typing');
    await p.tap('#conv .k-send');
    await until(() => onBoard(p, 'For the phone'), 'the Whiteboard on the phone');
    assert.equal(await p.getAttribute('body', 'data-tab'), 'desk');
    await narrow(p);
    await shot(p, 'phone-canvas-front');
    await p.tap('[data-tab-to="kriya"]');
    await show('Morning news', { focus: false });
    const note = p.locator('.os-toast', { hasText: 'Morning news' });
    await note.waitFor();
    assert.equal(await p.getAttribute('body', 'data-tab'), 'kriya');
    await narrow(p);
    await shot(p, 'phone-canvas-notice');
    await note.locator('button').tap();
    await until(() => onBoard(p, 'Morning news'), 'the page of the notice');
    await p.close();
  });

  test('only the window that has the OS view: another one that let go of it stays as it is', async () => {
    const a = await desk();
    const b = await desk();
    await a.locator('#gone').waitFor();
    await show('For one window');
    await until(() => onBoard(b, 'For one window'), 'the window in use');
    await a.waitForTimeout(500);
    assert.equal(await front(a), null);
    await a.close();
    await b.close();
  });

  test('no errors in the page', () => assert.deepEqual([k.errors, bad], [[], []]));
});
