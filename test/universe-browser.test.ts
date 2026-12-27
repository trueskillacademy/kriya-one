import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { launchChromium } from './fixtures.ts';
import { fakeDesk, SCENE, type Script } from './universe-fake.ts';

// The OS view's page in Chromium with the real server part and a scripted engine (test/universe-fake.ts): a
// request over two apps with one Undo, Stop in the middle, staying where the person is,
// asking before sending, the apps' sandbox, the keys, and the microphone off until it is turned on.

describe('The OS view’s page', () => {
  let browser: Browser;
  let d: Awaited<ReturnType<typeof fakeDesk>>;
  let ctx: BrowserContext;
  let p: Page;
  const errors: string[] = [];
  before(async () => {
    d = await fakeDesk(SCENE(0.4));
    browser = await launchChromium({ mic: true });
  });
  after(async () => {
    await browser?.close().catch(() => {});
    await d?.close();
  });
  beforeEach(async () => {
    await ctx?.close();
    await d.universe.stop();
    d.universe._test.crash();
    d.kriya.reset();
    d.play(SCENE(0.4));
    ctx = await browser.newContext({ permissions: ['microphone'], viewport: { width: 1360, height: 820 }, reducedMotion: 'reduce' });
    p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(String(e)));
    await p.goto(`${d.base}/universe`);
  });
  const started = async () => {
    await p.waitForSelector('#kriya .k-ask textarea');
    await p.waitForSelector('.dock [data-id="test2"]');
  };
  const tell = async (t: string) => (await p.fill('#kriya > .k-ask textarea', t), await p.press('#kriya > .k-ask textarea', 'Enter'));
  /** Kriya's window says it: its talk line, what is below the conversation, or its last answer. */
  const says = (re: RegExp, ms = 8000) => p.waitForFunction((x) => new RegExp(x).test(['.k-word', '.k-below', '.k-log'].map((q) => document.querySelector(`#kriya ${q}`)?.textContent ?? '').join('\n')), re.source, { timeout: ms });
  const inside = (id: string) => p.frameLocator(`#win-${id} iframe`);
  const lines = async (id: string) => inside(id).locator('[name="text"]').evaluateAll((l) => l.map((i: any) => i.value));
  const front = () => p.evaluate(() => document.querySelector('.dock .front')?.getAttribute('data-id'));
  const mic = () => p.evaluate(async () => (await import('/ui/voice.js' as any)).micTrack()?.readyState ?? 'off');
const act = (id: string) => p.waitForSelector(`#kriya [data-act="${id}"]`).then(() => p.waitForTimeout(450)).then(() => p.click(`#kriya [data-act="${id}"]`));

  test('a request over two apps: the first one comes to the empty desktop, the other shows a ring; one Undo for all of it, and back again', async () => {
    await started();
    assert.match((await p.textContent('#kriya .k-word'))!, /^Ready/);
    assert.equal(await mic(), 'off');
    const rings = p.waitForFunction(() => { const w = window as any; w.__rings ??= new Set(); document.querySelectorAll('.dock .busy').forEach((b: any) => w.__rings.add(b.dataset.id)); return w.__rings.has('test') && w.__rings.has('test2'); });
    await tell('Put in the sales and write a summary');
    await says(/Adding the regions/);
    if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/working.png` });
    assert.ok(await p.isVisible('#kriya .k-ask .stop'));
    assert.equal(await p.textContent('#undo-lbl'), 'Stop and undo');
    await says(/The table is filled in/);
    await rings; // in the bar, around every app Kriya worked in
    await p.waitForFunction(() => !document.querySelector('.dock .busy')); // and gone when it is done
    assert.equal(await front(), 'test', 'the person was not taken along to the second app');
    assert.deepEqual([(await lines('test')).length, (await lines('test2')).length], [4, 3]);
    assert.equal(await inside('test').locator('.sum').textContent(), 'Total 1193');
    assert.equal(await p.textContent('#undo-lbl'), 'Undo: Put in the sales and write a summary');
    await p.click('#undo');
    await says(/Undone: Put in the sales and write a summary/);
    assert.deepEqual([await lines('test'), await lines('test2')], [[], []]);
    await act('redo');
    await says(/Put back/);
    assert.deepEqual([(await lines('test')).length, (await lines('test2')).length], [4, 3]);
  });

  test('Stop in the middle: at once, the open step is not there, finished ones stay; Go on, then one Undo', async () => {
    d.play(async (_t, verb) => {
      for (const app of ['test', 'test2']) {
        await verb('app_open', { app });
        await verb('app_do', { app, rev: 999, label: 'First', commands: [{ op: 'add', text: app }] });
      }
      await verb('app_do', { app: 'test2', rev: 999, label: 'Second', commands: [{ op: 'add', text: 'half' }, { op: 'wait', ms: 9000 }] });
      return 'ok';
    });
    await started();
    await tell('Do both');
    await says(/Second/);
    const t0 = Date.now();
    await p.click('#kriya .k-ask .stop');
    await says(/Stopped/);
    assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
    await p.waitForTimeout(300);
    assert.deepEqual([(await lines('test')).length, (await lines('test2')).length], [1, 1]);
    assert.ok(!(await lines('test')).includes('half'));
d.play(async (t, verb) => (assert.match(t.prompt, /Go on with this request/), await verb('app_do', { app: 'test', rev: 999, label: 'Rest', commands: [{ op: 'add', text: 'rest' }] }), 'All there.'));
    await act('go-on');
    await says(/All there/);
    await p.click('#undo');
    await says(/Undone/);
    assert.deepEqual([await lines('test'), await lines('test2')], [[], []]);
  });

  test('the person is not pulled away while typing; what they typed stays after Undo; Show me goes there', async () => {
    await started();
    await p.click('.dock [data-id="test2"]');
    await inside('test2').locator('button').click();
    await inside('test2').locator('[name="text"]').fill('mine');
    assert.equal(await front(), 'test2');
    d.play(async (_t, verb) => (await verb('app_open', { app: 'test' }), await verb('app_do', { app: 'test', rev: 999, label: 'Adding', commands: [{ op: 'add', text: 'x', value: 1 }] }), 'Done.'));
    await p.evaluate(() => fetch('/x').catch(() => {})); // nothing: the keyboard is still in the app
    await p.evaluate(async () => {
      const { panelFetch } = await import('/ui/panelauth.js' as any);
      await panelFetch('/api/universe/say', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Fill the Test Table', id: 'x1', via: 'voice' }) });
    });
    await says(/Done/);
    assert.equal(await front(), 'test2');
    await act('show');
    assert.equal(await front(), 'test');
    await p.waitForSelector('#kriya [data-act="show"]', { state: 'detached' });
    await p.click('#undo');
    await says(/Undone/);
    assert.deepEqual([await lines('test'), await lines('test2')], [[], ['mine']]);
  });

  test('sending asks first in Kriya’s window; a script’s click decides nothing; No sends nothing', async () => {
    d.play(async (t, verb) => (/The person said yes/.test(t.prompt) ? 'It is sent.' : (await verb('app_open', { app: 'test2' }), await verb('app_do', { app: 'test2', rev: 999, label: 'Sending', commands: [{ op: 'send', to: 'priya@example.com' }] }), 'I have asked you.')));
    await started();
    await tell('Send the notes and the table');
    await says(/Send these lines to priya@example.com/);
    const yes = p.locator('#kriya [data-act="yes"]');
    await p.waitForTimeout(450);
    await yes.evaluate((b: HTMLElement) => b.click());
    await p.waitForTimeout(200);
    assert.ok(await yes.isVisible());
    assert.deepEqual(await lines('test2'), []);
    await yes.click();
    await says(/It is sent/);
    assert.deepEqual(await lines('test2'), ['Sent to priya@example.com']);
    await tell('Send it again to both');
    await act('no');
    await p.waitForFunction(() => (document.querySelector('#kriya .k-ask .stop') as HTMLElement).hidden);
    assert.equal((await lines('test2')).length, 1);
  });

  test('small things: open, next app, a sentence of the app itself, close; the keys reach the desk from inside an app', async () => {
    await started();
    await tell('Open the Test Table');
    await p.waitForFunction(() => document.querySelector('.dock .front')?.getAttribute('data-id') === 'test');
    // A new app's frame does not take a press in its first moment (Chromium gives it to the page around it): as slow as a person.
    await p.waitForTimeout(250);
    await tell('open test notes');
    await p.waitForFunction(() => document.querySelector('.dock .front')?.getAttribute('data-id') === 'test2');
    await inside('test2').locator('button').waitFor();
    await p.waitForTimeout(250);
    await inside('test2').locator('button').click();
    await p.locator('#kriya .k-pt', { hasText: 'line 1' }).waitFor();
    await tell('mark this');
    await inside('test2').locator('li.marked').waitFor();
    await inside('test2').locator('[name="text"]').focus();
    await p.keyboard.press('Control+Alt+KeyJ'); // told to the desk by the app's frame
    await p.waitForFunction(() => document.querySelector('.dock .front')?.getAttribute('data-id') === 'test');
    await p.keyboard.press('Control+Alt+KeyH');
    await p.waitForFunction(() => (document.activeElement as HTMLElement).dataset.id === 'test' && !document.querySelector('.dock .front')); // the desktop
    await p.keyboard.press('Control+Alt+KeyH');
    await p.waitForFunction(() => document.querySelector('.dock .front')?.getAttribute('data-id') === 'test'); // and back
    await tell('close this app');
    await p.waitForFunction(() => document.querySelector('.dock .front')?.getAttribute('data-id') === 'test2');
    await p.waitForFunction(() => !document.getElementById('win-test'));
  });

  test('an app is cut off: no cookie, no page around it, no call of Kriya’s, nothing outside', async () => {
    await started();
    await p.click('.dock [data-id="test"]');
    await inside('test').locator('button').waitFor();
    const f = p.frames().find((x) => x.url().includes('/ui/universe/frame.html'))!;
    const got = await f.evaluate(async () => {
      const tried = async (f: () => any) => { try { return String(await f()); } catch (e) { return `refused ${(e as Error).name}`; } };
      const token = location.pathname.split('/')[2];
      return {
        origin: self.origin,
        parent: await tried(() => parent.document.title),
        storage: await tried(() => localStorage.length),
        say: await tried(async () => (await fetch('/api/universe/say', { method: 'POST', body: '{}' })).status),
        options: await tried(async () => (await fetch(`/_c/${token}/api/universe/options`)).status),
        files: await tried(async () => (await fetch(`/_c/${token}/files?path=/etc/passwd`)).status),
        outside: await tried(async () => (await fetch('https://example.com/')).status),
      };
    });
    assert.equal(got.origin, 'null');
    for (const k of ['parent', 'storage', 'outside'] as const) assert.match(got[k], /^refused/, k);
    assert.match(got.say, /refused|401|403/);
    assert.equal(got.options, '403');
    assert.equal(got.files, '403');
  });

  test('no microphone until the person talks, also from inside an app; a second window takes the desk over', async () => {
    await started();
    assert.equal(await mic(), 'off');
    await p.click('.dock [data-id="test2"]');
    await inside('test2').locator('button').click();
    await inside('test2').locator('[name="text"]').focus();
    await p.keyboard.down('Control');
    await p.keyboard.down('Alt');
    await p.keyboard.down('KeyK'); // hold to talk, told to the window by the app's frame
    await p.waitForSelector('#kriya[data-voice="recording"]');
    await p.keyboard.up('KeyK');
    await p.keyboard.up('Alt');
    await p.keyboard.up('Control');
    await p.waitForSelector('#kriya:not([data-voice="recording"])');
    for (let i = 0; i < 60 && (await mic()) === 'live'; i++) await p.waitForTimeout(50);
    assert.notEqual(await mic(), 'live');
    const q = await ctx.newPage();
    await q.goto(`${d.base}/universe`);
    await p.waitForSelector('#gone:not([hidden])');
    await q.close();
  });

  test('Kriya’s window is in px of the whole page: it steps aside for the line the person is in, and comes back', async () => {
    await started();
    await p.click('.dock [data-id="test"]');
    await inside('test').locator('button').first().focus();
    await p.keyboard.press('Enter');
    const field = inside('test').locator('[name="text"]').first();
    await field.waitFor();
    const win = async () => (await p.locator('#kriya').boundingBox())!;
    await p.click('#win-test [data-win="fill"]'); // an app that fills stays where it is: her window has to step aside
    await p.waitForFunction(() => document.querySelector('#win-test [data-fills="true"]'));
    await p.waitForTimeout(100);
    const a = (await field.boundingBox())!;
    const clear = (b: { x: number; y: number; width: number; height: number }) => a.x + a.width <= b.x || a.x >= b.x + b.width || a.y + a.height <= b.y || a.y >= b.y + b.height;
    // Its own place, by hand, is right on that line.
    await p.click('.dock [data-id="test2"]');
    const w = await win();
    await p.mouse.move(w.x + 60, w.y + 14);
    await p.mouse.down();
    for (let i = 1; i <= 12; i++) await p.mouse.move(w.x + 60 + ((a.x + 70 - w.x - 60) * i) / 12, w.y + 14 + ((a.y + 4 - w.y - 14) * i) / 12), await p.waitForTimeout(16); // over the app's frame
    await p.mouse.up();
    await p.waitForTimeout(150);
    const put = await win();
    assert.ok(!clear(put), `on the line: ${JSON.stringify([a, w, put])}`);
    await p.click('.dock [data-id="test"]');
    await field.focus();
    for (let i = 0; i < 60 && !clear(await win()); i++) await p.waitForTimeout(50);
    assert.ok(clear(await win()), `beside the line: ${JSON.stringify([a, await win()])}`);
    await p.click('.dock [data-id="test2"]');
    for (let i = 0; i < 60 && Math.abs((await win()).x - put.x) > 1; i++) await p.waitForTimeout(50);
    assert.ok(Math.abs((await win()).x - put.x) <= 1, 'back in its own place');
    // At its own size the app stands beside her window, and the line in it is free as well.
    await p.click('.dock [data-id="test"]');
    await p.click('#win-test [data-win="fill"]');
    await field.focus();
    const apart = async () => { const [l, b] = [(await field.boundingBox())!, await win()]; return l.x + l.width <= b.x || l.x >= b.x + b.width || l.y + l.height <= b.y || l.y >= b.y + b.height; };
    for (let i = 0; i < 60 && !(await apart()); i++) await p.waitForTimeout(50);
    assert.ok(await apart(), `beside the line, at its own size: ${JSON.stringify([await field.boundingBox(), await win()])}`);
  });

  test('phone width: everything can be reached, nothing is wider than the screen', async () => {
    await p.setViewportSize({ width: 390, height: 780 });
    await p.click('#tabs [data-tab-to="kriya"]'); // Kriya and the desktop are two tabs there
    await p.waitForSelector('#conv .k-ask textarea');
    const fits = async (s: string) => {
      const b = (await p.locator(s).boundingBox())!;
      assert.ok(b.x >= 0 && b.x + b.width <= 390 && b.y + b.height <= 780, s);
    };
    for (const s of ['#conv .k-ask textarea', '#talk']) await fits(s);
    await p.click('#tabs [data-tab-to="desk"]');
    await p.click('.d-ico[data-id="test"]');
    await inside('test').locator('button').waitFor();
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    for (const s of ['#win-test [data-win="home"]', '#win-test [data-win="close"]', '#talk']) await fits(s);
    assert.deepEqual(errors, []);
  });
});
