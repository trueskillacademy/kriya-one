import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, afterEach, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { needsChromium } from './fixtures.ts';
import { kriyaOne } from './universe-one.ts';

// SENDNOW1 in the browser, against a whole throwaway Kriya with a scripted Claude Code: what is sent while it works goes into
// that turn, in Classic and in the OS view, and the message says where it is. SENDNOW_SHOTS=<folder>: pictures of each state,
// light and dark, at computer and phone width.

const SHOTS = process.env.SENDNOW_SHOTS;

describe('a message sent while Kriya works', { skip: needsChromium }, () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  before(async () => void (k = await kriyaOne({ testApps: false, engine: true, pace: 2 })));
  after(async () => void (await k?.close()));
  const state = async () => (await (await k.ctx.request.get(`${k.base}/api/state`)).json()) as any;
  const until = async (f: (s: any) => unknown, what: string, ms = 25_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 80))) if (f(await state())) return;
    assert.fail(`never: ${what} ${JSON.stringify((await state()).chat.slice(-5))}`);
  };
  afterEach(() => until((s) => s.master.status === 'idle' && !s.master.inbox && !s.master.op, 'idle'));

  for (const view of ['classic', 'os'] as const)
    for (const phone of [false, true]) {
      const where = `${view}, ${phone ? 'phone' : 'computer'} width`;
      const box = view === 'classic' ? '#input' : phone ? '#conv textarea' : '#kriya textarea';
      const list = view === 'classic' ? '#messages' : phone ? '#conv .k-log' : '#kriya .k-log';
      async function open(): Promise<Page> {
        const p = await k.ctx.newPage();
        p.on('pageerror', (e) => k.errors.push(e.message));
        await p.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
        await p.goto(k.base + (view === 'classic' ? '/' : '/universe'));
        if (view === 'os' && phone) await p.click('[data-tab-to="kriya"]');
        await p.locator(box).waitFor();
        if (view === 'os' && !phone) await p.click('button[data-form="right"]');
        return p;
      }
      const say = async (p: Page, t: string) => (await p.fill(box, t), await p.press(box, 'Enter'));
      const mark = (p: Page, s: string) => p.locator(`${list} .sent-mark[data-sent="${s}"]`).last();
      async function shot(p: Page, name: string) {
        if (!SHOTS) return;
        fs.mkdirSync(SHOTS, { recursive: true });
        for (const theme of ['light', 'dark']) {
          await p.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
          await p.waitForTimeout(60);
          await p.screenshot({ path: `${SHOTS}/${view}-${phone ? 'phone' : 'computer'}-${name}-${theme}.png` });
        }
      }

      test(`${where}: it goes in, says so, and one reply ends it`, async () => {
        const p = await open();
        const replies = (s: any) => s.chat.filter((m: any) => m.role === 'assistant').length;
        const before = replies(await state());
        await say(p, 'Do the steps for the garden');
        await until((s) => s.chat.at(-1).role === 'activity', 'its first step');
        await say(p, 'Also note:\n- roses\n- herbs');
        await mark(p, 'soon').waitFor();
        assert.equal(await mark(p, 'soon').innerText(), 'Goes in at the next step');
        await shot(p, '1-soon');
        await mark(p, 'in').waitFor();
        assert.equal(await mark(p, 'in').innerText(), 'Taken in');
        await shot(p, '2-taken-in');
        await until((s) => s.master.status === 'idle', 'the end');
        await p.waitForFunction((l) => !document.querySelector(`${l} .sent-mark:not([data-sent="stopped"])`), list);
        const s = await state();
        assert.equal(replies(s) - before, 1, 'one reply');
        assert.equal(s.chat.findLast((m: any) => m.role === 'user').text, 'Also note:\n- roses\n- herbs');
        await p.close();
      });

      test(`${where}: while the conversation is compacted it waits, and says so; Stop says what was not read`, async () => {
        const p = await open();
        await say(p, 'think 0');
        await until((s) => s.chat.at(-1).role === 'assistant', 'something to compact');
        for (const t of ['think 0 a', 'think 0 b', 'think 0 c']) {
          await say(p, t);
          await until((s) => s.chat.at(-1).role === 'assistant' && s.master.status === 'idle' && !s.master.inbox, t);
        }
        await p.evaluate(async () => (await import('/ui/panelauth.js' as any)).panelFetch('/api/master/compact', { method: 'POST' }));
        await until((s) => s.master.op === 'compacting', 'it compacts');
        await say(p, 'What comes next?');
        await mark(p, 'waits').waitFor();
        assert.equal(await mark(p, 'waits').innerText(), 'Waits until this is done');
        await shot(p, '3-waits');
        await until((s) => !s.master.op && !s.master.inbox && s.master.status === 'idle' && s.chat.at(-1).role === 'assistant', 'its turn');
        await p.waitForFunction((l) => !document.querySelector(`${l} .sent-mark:not([data-sent="stopped"])`), list);
        await say(p, 'think 9 about the roses');
        await until((s) => s.master.status === 'working', 'the next one');
        await p.waitForTimeout(2500);
        await say(p, 'and the herbs');
        await mark(p, 'soon').waitFor();
        await p.evaluate(async (os) => (await import('/ui/panelauth.js' as any)).panelFetch(os ? '/api/universe/stop' : '/api/master/interrupt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }), view === 'os');
        await mark(p, 'stopped').waitFor();
        assert.equal(await mark(p, 'stopped').innerText(), 'Not read: you pressed Stop');
        await shot(p, '4-stopped');
        await p.close();
      });
    }
  test('os: a message that comes while the page still loads the chat stays in it', async () => {
    const p = await k.ctx.newPage();
    await p.setViewportSize({ width: 1440, height: 900 });
    let held = 0;
    await p.route('**/api/state', async (route) => {
      const r = await route.fetch(); // the chat as it is now, but the page gets it later
      held++;
      await new Promise((ok) => setTimeout(ok, 2500));
      await route.fulfill({ response: r });
    });
    await p.goto(`${k.base}/universe`);
    for (let i = 0; i < 100 && !held; i++) await p.waitForTimeout(50);
    await p.waitForTimeout(600);
    await p.evaluate(async () => (await import('/ui/panelauth.js' as any)).panelFetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'think 0 while it loads' }) }));
    await p.waitForTimeout(3500);
    await p.click('button[data-form="right"]');
    assert.match(await p.locator('#kriya .k-log').innerText(), /think 0 while it loads/);
    await p.close();
  });
  test('over HTTP: the same spoken take goes in once; without the panel’s token a message waits', async () => {
    const p = await k.ctx.newPage();
    await p.goto(`${k.base}/`);
    await p.locator('#input').waitFor();
    await p.fill('#input', 'think 9 about the garden');
    await p.press('#input', 'Enter');
    await until((s) => s.master.status === 'working', 'its turn');
    await p.waitForTimeout(3000);
    const r = await p.evaluate(async () => {
      const { panelFetch } = (await import('/ui/panelauth.js' as any)) as any;
      const post = async (b: object, f = panelFetch) => {
        const x = await f('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
        return { status: x.status, ...(await x.json()) };
      };
      const take = crypto.randomUUID();
      return [await post({ text: 'only once, please', voice: true, take }), await post({ text: 'only once, please', voice: true, take }), await post({ text: 'from a page' }, fetch)];
    });
    assert.deepEqual([r[0]!.status, r[0]!.joined, r[1]!.status, r[2]!.joined], [200, true, 409, false], JSON.stringify(r));
    const s = await state();
    assert.equal(s.chat.filter((m: any) => m.text === 'only once, please').length, 1);
    assert.equal(s.chat.find((m: any) => m.text === 'from a page').meta.sent, 'waits');
    await until((x) => x.master.status === 'idle' && !x.master.inbox, 'all of it is answered', 30_000);
    assert.equal((await state()).chat.at(-1).role, 'assistant');
    await p.close();
  });
  test('no script errors', () => assert.deepEqual(k.errors, []));
});
