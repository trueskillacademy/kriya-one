import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { needsChromium } from './fixtures.ts';
import { tmpDir } from './harness.ts';
import { kriyaOne } from './universe-one.ts';

// Two parts of the OS view at once: the phone's "Kriya is using it / Take over" (PHONEFRAME1), and a message added to the request
// that runs, with Stop (SENDNOW1). In a whole throwaway Kriya with a stand-in phone and a scripted Claude Code. SHOTS=<folder>: pictures.

const { standIn } = await import('../tools/android-device/test/standin.mjs' as any);
const W = '#win-tool-android-device';
const LOG = '#kriya .k-log';
const SHOTS = process.env.SHOTS;

describe('the phone while Kriya works', { skip: needsChromium }, () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let phone: any;
  const dir = tmpDir('phonestop-state');
  const was = { ...process.env };
  before(async () => {
    phone = await standIn({ state: dir });
    Object.assign(process.env, phone.env);
    k = await kriyaOne({ tools: 'android-device', engine: true, pace: 2, prepare: phone.prepare });
  });
  after(async () => {
    await k?.close();
    await phone?.close();
    for (const x of Object.keys(phone?.env ?? {})) if (was[x] === undefined) delete process.env[x];
  });
  const state = async () => (await (await k.ctx.request.get(`${k.base}/api/state`)).json()) as any;
  const until = async (f: () => unknown, what: string, ms = 25_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 80))) if (await f()) return;
    assert.fail(`never: ${what} ${JSON.stringify((await state()).chat.slice(-4))}`);
  };
  const idle = async () => ((s) => s.master.status === 'idle' && !s.master.inbox)(await state());
  afterEach(async () => {
    await Promise.all(k.ctx.pages().map((p) => p.close()));
    fs.rmSync(path.join(dir, 'control.json'), { force: true });
    await until(idle, 'idle');
  });
  const open = async () => {
    const p = await k.ctx.newPage();
    p.on('pageerror', (e) => k.errors.push(e.message));
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.goto(`${k.base}/universe`);
    await p.waitForSelector('.wg');
    await p.locator('#kriya textarea').waitFor();
    await p.click('button[data-form="right"]');
    await p.locator('.d-ico[data-id="tool:android-device"], #dock [data-id="tool:android-device"]').first().click();
    await until(async () => (await stats(p).catch(() => null))?.decoded > 3, 'a picture');
    return p;
  };
  const stats = (p: Page) => p.frameLocator(`${W} iframe`).locator('body').evaluate(() => (window as any).__stats());
  const say = async (p: Page, t: string) => (await p.fill('#kriya textarea', t), await p.press('#kriya textarea', 'Enter'));
  const begun = () => until(async () => (await state()).chat.at(-1).role === 'activity', 'its first step');
  const mark = (p: Page, s: string) => p.locator(`${LOG} .sent-mark[data-sent="${s}"]`).last();
  const uses = () => phone.mark({ kind: 'click', text: 'Network', x: 0.4, y: 0.4 });
  const sign = (p: Page) => p.locator(`${W}[data-who="kriya"]`).count();
  const who = (p: Page) => p.locator(`${W} .thin-who button`);
  /** The strip with “Hand back” comes when the pointer is near. */
  const handBack = async (p: Page) => {
    const b = (await p.locator(W).boundingBox())!;
    await p.mouse.move(b.x + b.width / 2, b.y + 20);
    await p.mouse.move(b.x + b.width / 2, b.y + 8);
    await who(p).click();
    await until(async () => (await stats(p)).ctl === false, 'handed back');
  };
  const shot = async (p: Page, name: string) => {
    if (SHOTS) for (const theme of ['light', 'dark']) {
      await p.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      await p.waitForTimeout(80);
      await p.screenshot({ path: path.join(SHOTS, `phone-and-message-${name}-${theme}.png`) });
    }
  };

  test('a message added while Kriya uses the phone goes in; taking the phone over stops neither the request nor the message', async () => {
    const p = await open();
    const replies = async () => (await state()).chat.filter((m: any) => m.role === 'assistant').length;
    const before = await replies();
    await say(p, 'Do the steps for the garden');
    await begun();
    uses();
    await until(() => sign(p), 'Kriya is using it');
    await say(p, 'And look at the roses too');
    await mark(p, 'soon').waitFor();
    assert.equal(await sign(p), 1, 'the sign stays while a message is sent');
    await shot(p, 'soon');
    await who(p).click();
    await until(async () => (await stats(p)).ctl === true, 'taken over');
    assert.equal(await sign(p), 0);
    assert.equal((await state()).master.status, 'working', 'the request goes on');
    await mark(p, 'in').waitFor();
    await until(idle, 'the end');
    assert.equal((await replies()) - before, 1, 'one reply for both');
    assert.equal((await stats(p)).ctl, true, 'the person still has the phone');
    await handBack(p);
  });

  test('Stop ends the request and what was added, and leaves the phone with the person; the next request runs', async () => {
    const p = await open();
    await say(p, 'Do the steps for the kitchen');
    await begun();
    uses();
    await until(() => sign(p), 'Kriya is using it');
    await who(p).click();
    await until(async () => (await stats(p)).ctl === true, 'taken over');
    await say(p, 'And the table');
    await p.locator(`${LOG} .k-you`).last().getByText('And the table').waitFor();
    assert.equal((await stats(p)).ctl, true, 'writing to Kriya does not hand the phone back');
    await p.locator('#kriya .k-ask .stop').click();
    await until(idle, 'stopped');
    assert.ok((await state()).chat.some((m: any) => m.role === 'event' && m.text === 'Interrupted.'));
    assert.equal((await stats(p)).ctl, true, 'the person still has the phone');
    await shot(p, 'stopped');
    await p.waitForTimeout(1500);
    assert.ok(await idle(), 'nothing of it runs after Stop');
    await handBack(p);
    const n = (await state()).chat.filter((m: any) => m.role === 'assistant').length;
    await say(p, 'Hello again');
    await until(async () => (await state()).chat.filter((m: any) => m.role === 'assistant').length === n + 1, 'the next one is answered');
  });

  test('no script errors', () => assert.deepEqual(k.errors, []));
});
