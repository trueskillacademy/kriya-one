import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { MIC } from './oshandsfree-cases.ts';
import { fakeDesk } from './universe-fake.ts';

// Kriya's chat over the whole window in the OS view (web/universe/kriya/window.js setFull): there and back it is the same chat.
// The real page and the real server part, with a scripted main Kriya. NEWAPP_SHOTS=<folder> keeps pictures.

const SHOTS = process.env.NEWAPP_SHOTS;

describe('Kriya’s chat in full screen', { skip: needsChromium }, () => {
  let b: Browser;
  let d: Awaited<ReturnType<typeof fakeDesk>>;
  let ctx: BrowserContext;
  let p: Page;
  const errors: string[] = [];
  before(async () => {
    [d, b] = await Promise.all([fakeDesk(async () => 'Done.'), launchChromium({ mic: true })]);
  });
  after(async () => {
    await b?.close().catch(() => {});
    await d?.close();
  });
  const open = async (o: object = {}) => {
    await ctx?.close();
    ctx = await b.newContext({ permissions: ['microphone'], viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', ...o });
    ctx.setDefaultTimeout(6000);
    await ctx.addInitScript(MIC);
    await ctx.route('**/api/voice/status**', (r) => r.fulfill({ json: { engine: 'native', asr: true, tts: true } }));
    await ctx.route('**/api/voice/transcribe**', (r) => r.fulfill({ json: { text: 'open my notes' } }));
    await ctx.route('**/api/voice/tts**', (r) => r.fulfill({ status: 500, body: '' }));
    await load();
  };
  const load = async () => {
    await p?.close();
    p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(`${d.base}/universe`);
    await p.locator('#kriya[data-form], #conv textarea').first().waitFor({ state: 'attached' });
    await p.waitForTimeout(400);
  };
  beforeEach(async () => {
    d.kriya.reset();
    d.play(async () => 'Done.');
    d.store.update((s) => ((s.approvals = []), (s.workers = [])));
    d.store.resetChat([]);
    await open();
    if ((await form()) !== 'float') await p.click('#kriya [data-form="float"]'), await p.waitForTimeout(300); // Kriya keeps the form of the test before
  });
  const full = () => p.getByRole('button', { name: 'Chat in full screen' });
  const back = () => p.getByRole('button', { name: 'Leave full screen' });
  const form = () => p.locator('#kriya').getAttribute('data-form');
  const box = () => p.locator('#kriya').boundingBox();
  const input = () => p.locator('#kriya textarea');
  const until = async (f: () => unknown, what: string, ms = 6000) => {
    for (const end = Date.now() + ms; Date.now() < end; await p.waitForTimeout(30)) if (await Promise.resolve(f()).catch(() => false)) return;
    assert.fail(`never: ${what}\n${await p.locator('#kriya').innerText()}`);
  };
  const shot = async (name: string) => {
    if (!SHOTS) return;
    for (const theme of ['dark', 'light']) {
      await p.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      await p.waitForTimeout(200);
      await p.screenshot({ path: `${SHOTS}/${name}-${theme}.png` });
    }
  };
  const talkTo = (n: number) => {
    for (let i = 0; i < n; i++) d.store.postChat(i % 2 ? 'assistant' : 'user', `${i % 2 ? 'Answer' : 'Question'} ${i}. ${'A few more words to fill a line. '.repeat(5)}`);
  };

  test('there and back: the same box, the size and place it had, the typed text and the focus', async () => {
    talkTo(6);
    await until(() => p.locator('#kriya').getByText('Answer 5.').count(), 'the conversation');
    await shot('chat-small');
    const was = await box();
    await input().fill('half a sentence');
    await input().evaluate((x) => ((window as any).__in = x, (x as HTMLTextAreaElement).setSelectionRange(4, 4)));
    await full().click();
    assert.equal(await form(), 'full');
    const now = (await box())!;
    assert.deepEqual([now.x, now.width, Math.round(now.y + now.height)], [0, 1280, 800]);
    assert.ok(await p.locator('#kriya').getByText('Question 0.').isVisible(), 'the whole conversation');
    const col = (await p.locator('#kriya .k-ask').boundingBox())!;
    assert.ok(col.width <= 760 && col.y + col.height > 760, 'as wide as one reads well, at the bottom');
    assert.equal(await p.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Leave full screen', 'the keyboard stays on the button');
    await shot('chat-full');
    assert.ok(await input().evaluate((x) => x === (window as any).__in), 'the same box');
    assert.equal(await input().inputValue(), 'half a sentence');
    assert.equal(await p.locator('#area').evaluate((x) => (x as HTMLElement).inert), true, 'what is covered takes no key');
    await back().click();
    assert.equal(await form(), 'float');
    assert.deepEqual(await box(), was);
    assert.equal(await input().inputValue(), 'half a sentence');
    assert.equal(await p.locator('#area').evaluate((x) => (x as HTMLElement).inert), false);
    // By the keyboard, with the cursor in the text.
    await full().focus();
    await p.keyboard.press('Enter');
    await input().focus();
    await p.keyboard.press('Escape');
    assert.equal(await form(), 'float');
    assert.equal(await p.evaluate(() => document.activeElement?.tagName), 'TEXTAREA');
  });

  test('from the side too; an open app is as it was underneath', async () => {
    await p.click('#kriya [data-form="left"]');
    await p.evaluate(() => (document.querySelector('.dock button') as HTMLElement).click());
    await p.locator('.win:not(.off)').first().waitFor();
    await p.waitForTimeout(400);
    const win = () => p.locator('.win:not(.off)').first().boundingBox();
    const was = [await win(), await box()];
    await full().click();
    assert.deepEqual(await win(), was[0]);
    await p.keyboard.press('Escape');
    assert.equal(await form(), 'left');
    assert.deepEqual([await win(), await box()], was);
  });

  test('a running reply and its Stop go on both ways', async () => {
    let end = (_: string) => {};
    d.play(() => new Promise<string>((r) => (end = r)));
    await input().fill('Think about it');
    await input().press('Enter');
    const stop = p.locator('#kriya .k-ask .stop');
    await stop.waitFor();
    await full().click();
    assert.ok(await stop.isVisible());
    await p.keyboard.press('Escape');
    assert.ok(await stop.isVisible(), 'Esc left the full screen and stopped nothing');
    await full().click();
    end('Here is the answer.');
    await p.locator('#kriya').getByText('Here is the answer.').waitFor();
    assert.equal(d.kriya.turns.length, 1);
  });

  test('where one reads stays: up in the conversation, back to the small window, and full again', async () => {
    talkTo(40);
    await full().click();
    await until(() => p.locator('#kriya').getByText('Question 0.').count(), 'all of it');
    const log = p.locator('#kriya .k-log');
    await log.evaluate((x) => (x.scrollTop = 700));
    await p.waitForTimeout(100);
    const first = () => log.evaluate((x) => { const t = x.getBoundingClientRect().top; const c = [...x.children].find((y) => y.getBoundingClientRect().bottom > t)!; return [c.textContent!.slice(0, 12), Math.round(c.getBoundingClientRect().top - t)]; });
    const was = await first();
    await p.keyboard.press('Escape');
    await full().click();
    assert.deepEqual(await first(), was);
    await p.keyboard.press('Escape');
    await p.click('#kriya [data-form="right"]');
    await log.evaluate((x) => (x.scrollTop = 900));
    await p.waitForTimeout(100);
    const side = (await first())[0];
    await full().click();
    assert.equal((await first())[0], side, 'from the side: the same message');
  });

  test('listening goes on; Esc first throws the recording away, then leaves', async () => {
    await p.click('#kriya .k-gear');
    await p.click('.kw-pop [data-way="hands"]');
    await p.keyboard.press('Escape');
    const mic = () => p.evaluate(async () => { const v = await import('/ui/voice.js' as any); return `${v.handsFreeState().phase} ${v.voice.state}`; });
    await until(async () => (await mic()) === 'listening idle', 'hands-free listens');
    await full().click();
    assert.equal(await mic(), 'listening idle');
    assert.equal(await p.evaluate(() => (window as any).__mics.length), 1, 'the same microphone');
    void p.evaluate(() => (window as any).__say([[0, 0.4], [4, 0]])).catch(() => {});
    await until(async () => (await mic()).endsWith(' rec'), 'it records');
    await p.keyboard.press('Escape');
    assert.equal(await form(), 'full', 'that press was for the recording');
    await until(async () => (await mic()).endsWith(' idle'), 'thrown away');
    await p.keyboard.press('Escape');
    assert.equal(await form(), 'float');
    assert.match(await mic(), /^listening/);
  });

  test('Esc: a menu, the gear and a question close first', async () => {
    await full().click();
    await p.click('#kriya .k-gear');
    await p.locator('.kw-pop').waitFor();
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('.kw-pop').count(), 0);
    assert.equal(await form(), 'full');
    await p.click('#kriya .k-engine');
    await p.locator('.model-menu').waitFor();
    assert.ok(await p.locator('.model-menu').evaluate((m) => { const r = m.getBoundingClientRect(); return m.contains(document.elementFromPoint(r.x + r.width / 2, r.y + 12)); }), 'the menu is above the chat');
    await p.keyboard.press('Escape');
    assert.equal(await form(), 'full');
    await p.click('#kriya [data-tool="clear"]');
    await p.locator('dialog[open]').waitFor();
    await p.keyboard.press('Escape');
    await p.locator('dialog[open]').waitFor({ state: 'detached' });
    assert.equal(await form(), 'full');
    await p.keyboard.press('Escape');
    assert.equal(await form(), 'float');
  });

  test('Kriya opens an app: the chat makes room, so it is seen', async () => {
    d.play(async (_t, verb) => {
      await verb('app_open', { app: 'test' });
      return 'It is open.';
    });
    await full().click();
    await input().fill('Open the table');
    await input().press('Enter');
    await until(async () => (await form()) === 'float', 'it made room');
    await p.locator('.win:not(.off)').first().waitFor();
    await full().click();
    assert.equal(await form(), 'full', 'and it can be full again over it');
    await p.keyboard.press('Control+Alt+KeyH');
    assert.equal(await form(), 'float', 'the desktop is asked for: it is shown');
  });

  test('it is remembered; the size and place before too', async () => {
    const was = await box();
    await full().click();
    await load();
    assert.equal(await form(), 'full');
    await p.keyboard.press('Escape');
    assert.deepEqual(await box(), was);
    await load();
    assert.equal(await form(), 'float');
  });

  test('phone: the chat fills the screen already, no button; a window made narrow and wide again', async () => {
    await full().click();
    await p.setViewportSize({ width: 390, height: 844 });
    await until(async () => (await p.locator('#conv textarea').count()) && !(await p.locator('#area').evaluate((x) => (x as HTMLElement).inert)), 'the phone’s view can be used');
    assert.equal(await p.locator('.k-full-btn:visible').count(), 0);
    await p.setViewportSize({ width: 1280, height: 800 });
    await until(async () => (await form()) === 'full', 'full again');
    assert.deepEqual(errors, []);
  });
});
