import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { launchChromium } from './fixtures.ts';
import { fakeDesk, SCENE, type Script } from './universe-fake.ts';

// Kriya Universe's page in Chromium with the real server part and a scripted engine (test/universe-fake.ts): the start
// step, a request over two apps with the screen following and one Undo, Stop in the middle, staying where the person is,
// asking before sending, the apps' sandbox, the keys, and the microphone off until it is turned on.

describe('Kriya Universe’s page', () => {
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
    d.play(SCENE(0.4));
    ctx = await browser.newContext({ permissions: ['microphone'], viewport: { width: 1360, height: 820 }, reducedMotion: 'reduce' });
    p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(String(e)));
    await p.goto(`${d.base}/universe`);
  });
  const started = async () => {
    await p.waitForSelector('[data-do="start"]');
    await p.waitForTimeout(450);
    await p.click('[data-do="start"]');
    await p.waitForSelector('#ask:not([hidden])');
  };
  const tell = async (t: string) => (await p.fill('#ask-in', t), await p.press('#ask-in', 'Enter'));
  const says = (id: string, re: RegExp, ms = 8000) => p.waitForFunction(([i, s]) => new RegExp(s!).test(document.getElementById(i!)!.textContent!), [id, re.source] as const, { timeout: ms });
  const inside = (id: string) => p.frameLocator(`#win-${id} iframe`);
  const lines = async (id: string) => inside(id).locator('[name="text"]').evaluateAll((l) => l.map((i: any) => i.value));
  const front = () => p.evaluate(() => document.querySelector('.dock .front')?.getAttribute('data-id'));
  const mic = () => p.evaluate(async () => (await import('/ui/voice.js' as any)).micTrack()?.readyState ?? 'off');
  const act = (id: string) => p.waitForSelector(`[data-do="${id}"]`).then(() => p.waitForTimeout(450)).then(() => p.click(`[data-do="${id}"]`));

  test('a request over two apps: the screen follows, both at once, one Undo for all of it, and back again', async () => {
    await started();
    assert.equal(await p.textContent('#ear-title'), 'Muted');
    assert.equal(await mic(), 'off');
    const rings = p.waitForFunction(() => { const w = window as any; w.__rings ??= new Set(); document.querySelectorAll('.dock .busy').forEach((b: any) => w.__rings.add(b.dataset.id)); return w.__rings.has('test') && w.__rings.has('test2'); });
    await tell('Put in the sales and write a summary');
    await says('many', /Test Table/);
    await says('crew', /2 workers/);
    if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/working.png` });
    assert.ok(await p.isVisible('#b-stop'));
    assert.equal(await p.textContent('#undo-lbl'), 'Stop and undo');
    await says('work-title', /The table is filled in/);
    await rings; // in the bar, around every app Kriya worked in
    assert.equal(await p.locator('.dock .busy').count(), 0, 'and gone when it is done');
    assert.deepEqual([(await lines('test')).length, (await lines('test2')).length], [4, 3]);
    assert.equal(await inside('test').locator('.sum').textContent(), 'Total 1193');
    assert.equal(await p.textContent('#undo-lbl'), 'Undo: sales table and notes');
    await p.click('#undo');
    await says('work-title', /^Undone: sales table and notes/);
    assert.deepEqual([await lines('test'), await lines('test2')], [[], []]);
    await act('redo');
    await says('work-title', /^Put back/);
    assert.deepEqual([(await lines('test')).length, (await lines('test2')).length], [4, 3]);
  });

  test('Stop in the middle: at once, the open step is not there, finished ones stay; Go on, then one Undo', async () => {
    let n = 0;
    const script: Script = async (key, _prompt, verb) => {
      if (key === 'kriya') return await verb('app_work', { name: 'both', parts: [{ app: 'test', task: 'a' }, { app: 'test2', task: 'b' }] }), 'Done.';
      await verb('do', { rev: 999, label: 'First', commands: [{ op: 'add', text: `${key} ${++n}` }] });
      await verb('do', { rev: 999, label: 'Second', commands: [{ op: 'add', text: 'half' }, { op: 'wait', ms: 9000 }] });
      return 'ok';
    };
    d.play(script);
    await started();
    await tell('Do both');
    await p.waitForFunction(() => document.querySelectorAll('#many li').length === 2 && [...document.querySelectorAll('#many li')].every((l) => /Second/.test(l.textContent!)));
    const t0 = Date.now();
    await p.click('#b-stop');
    await says('work-title', /Stopped/);
    assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
    await p.waitForTimeout(300);
    assert.deepEqual([(await lines('test')).length, (await lines('test2')).length], [1, 1]);
    assert.ok(!(await lines('test')).includes('half'));
    d.play(async (key, prompt, verb) => (key === 'kriya' ? (assert.match(prompt, /go on/), await verb('app_work', { name: 'both', parts: [{ app: 'test', task: 'a' }] }), 'All there.') : (await verb('do', { rev: 999, label: 'Rest', commands: [{ op: 'add', text: 'rest' }] }), 'ok')));
    await act('go-on');
    await says('work-title', /All there/);
    await p.click('#undo');
    await says('work-title', /Undone/);
    assert.deepEqual([await lines('test'), await lines('test2')], [[], []]);
  });

  test('the person is not pulled away while typing; what they typed stays after Undo; Show me goes there', async () => {
    await started();
    await p.click('.dock [data-id="test2"]');
    await inside('test2').locator('button').click();
    await inside('test2').locator('[name="text"]').fill('mine');
    assert.equal(await front(), 'test2');
    d.play(async (key, _p, verb) => (key === 'kriya' ? (await verb('app_work', { name: 'one line', parts: [{ app: 'test', task: 'a' }] }), 'Done.') : (await verb('do', { rev: 999, label: 'Adding', commands: [{ op: 'add', text: 'x', value: 1 }] }), 'ok')));
    await p.evaluate(() => fetch('/x').catch(() => {})); // nothing: the keyboard is still in the app
    await p.evaluate(async () => {
      const { panelFetch } = await import('/ui/panelauth.js' as any);
      await panelFetch('/api/universe/say', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Fill the Test Table', id: 'x1', via: 'voice' }) });
    });
    await says('work-title', /Done/);
    assert.equal(await front(), 'test2');
    assert.match((await p.textContent('#away-txt'))!, /last change is in Test Table/);
    await p.click('#away-go');
    assert.equal(await front(), 'test');
    assert.ok(await p.isHidden('#away'));
    await p.click('#undo');
    await says('work-title', /Undone/);
    assert.deepEqual([await lines('test'), await lines('test2')], [[], ['mine']]);
  });

  test('sending asks first in Kriya’s window; a script’s click decides nothing; No sends nothing', async () => {
    d.play(async (key, _p, verb) => (key === 'kriya' ? (await verb('app_work', { name: 'send', parts: [{ app: 'test2', task: 'a' }] }), 'ok') : JSON.stringify(await verb('do', { rev: 999, label: 'Sending', commands: [{ op: 'send', to: 'priya@example.com' }] }))));
    await started();
    await tell('Send the notes and the table');
    await says('work-title', /Send these lines to priya@example.com/);
    const yes = p.locator('[data-do="yes"]');
    await p.waitForTimeout(450);
    await yes.evaluate((b: HTMLElement) => b.click());
    await p.waitForTimeout(200);
    assert.ok(await yes.isVisible());
    assert.deepEqual(await lines('test2'), []);
    await yes.click();
    await says('work-title', /^ok$/);
    assert.deepEqual(await lines('test2'), ['Sent to priya@example.com']);
    await tell('Send it again to both');
    await act('no');
    await p.waitForFunction(() => document.querySelector('#b-stop')!.hasAttribute('hidden'));
    assert.equal((await lines('test2')).length, 1);
  });

  test('small things: open, next app, a sentence of the app itself, close; the keys reach the desk from inside an app', async () => {
    await started();
    await tell('Open the Test Table');
    await p.waitForFunction(() => document.querySelector('.dock .front')?.getAttribute('data-id') === 'test');
    await tell('open test notes');
    await p.waitForFunction(() => document.querySelector('.dock .front')?.getAttribute('data-id') === 'test2');
    await inside('test2').locator('button').click();
    await says('held-txt', /Selected in Test Notes: line 1/);
    await tell('mark this');
    await inside('test2').locator('li.marked').waitFor();
    await inside('test2').locator('[name="text"]').focus();
    await p.keyboard.press('Control+Alt+KeyJ'); // told to the desk by the app's frame
    await p.waitForFunction(() => document.querySelector('.dock .front')?.getAttribute('data-id') === 'test');
    await p.keyboard.press('Control+Alt+KeyK');
    await p.waitForFunction(() => document.activeElement!.id === 'ask-in');
    await p.keyboard.press('Control+Alt+KeyH');
    await p.waitForFunction(() => (document.activeElement as HTMLElement).dataset.id === 'test' && !document.querySelector('.dock .front')); // the desktop
    await p.keyboard.press('Control+Alt+KeyH');
    await p.waitForFunction(() => document.querySelector('.dock .front')?.getAttribute('data-id') === 'test'); // and back
    await tell('close this app');
    await p.waitForFunction(() => document.querySelector('.dock .front')?.getAttribute('data-id') === 'test2');
    await p.waitForFunction(() => !document.getElementById('win-test'));
    assert.equal(d.universe._test.hands().has('test'), false, 'its worker went with it');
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

  test('the microphone opens only when it is unmuted, and shuts at Mute; a second window takes the desk over', async () => {
    await started();
    await p.click('#b-mute');
    await says('ear-title', /Calibrating|Listening/);
    await p.waitForFunction(async () => true);
    for (let i = 0; i < 100 && (await mic()) !== 'live'; i++) await p.waitForTimeout(100);
    assert.equal(await mic(), 'live');
    await p.click('#b-mute');
    assert.equal(await mic(), 'off');
    const q = await ctx.newPage();
    await q.goto(`${d.base}/universe`);
    await p.waitForSelector('#gone:not([hidden])');
    await q.close();
  });

  test('listening is Companion’s (web/companion/listening.js): no text is tried again and then said, also on the small button; a short “Stop.” stops', { timeout: 60_000 }, async () => {
    await ctx.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const ac = new AudioContext();
        await ac.resume();
        const [osc, gain, dest] = [ac.createOscillator(), ac.createGain(), ac.createMediaStreamDestination()];
        osc.frequency.value = 300;
        osc.connect(gain).connect(dest);
        gain.gain.value = 0.001;
        osc.start();
        (window as any).__say = (secs: number) => (gain.gain.setValueAtTime(0.3, ac.currentTime + 0.02), gain.gain.setValueAtTime(0.001, ac.currentTime + 0.02 + secs));
        return dest.stream;
      };
    });
    let words = '';
    let takes = 0;
    const spoken: string[] = [];
    p.on('request', (r) => r.url().includes('/api/voice/tts') && spoken.push(r.url()));
    await ctx.route('**/api/voice/status', (r) => r.fulfill({ json: { engine: 'native', asr: true, tts: true } }));
    await ctx.route('**/api/voice/transcribe', async (r) => {
      const whole = await p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state !== 'rec');
      if (whole) takes++;
      await r.fulfill({ json: { text: whole ? words : '' } });
    });
    await p.reload();
    await started();
    await p.click('#b-mute');
    await says('ear-title', /^Listening/);
    await p.click('#b-small');
    await p.evaluate(() => (window as any).__say(0.5));
    await p.waitForSelector('.mini[data-look="new"]', { timeout: 15_000 });
    assert.match((await p.getAttribute('#b-open', 'aria-label'))!, /couldn’t make out the words\. Say it again/);
    assert.equal(takes, 3, 'tried twice more');
    await p.click('#b-open');
    assert.match((await p.textContent('#heard'))!, /couldn’t make out the words/);
    d.play(SCENE(3));
    await tell('Put in the sales and write a summary');
    await says('many', /Test Table/);
    assert.doesNotMatch((await p.textContent('#heard'))!, /make out/, 'gone with the next request');
    words = 'Stop.';
    await p.evaluate(() => (window as any).__say(0.26));
    await says('work-sub', /What was finished|Nothing was changed/, 15_000);
    assert.deepEqual(spoken, []);
  });

  test('Kriya’s window steps aside for the line the person is in', async () => {
    await p.evaluate(() => localStorage.setItem('kriya-universe-window', JSON.stringify({ small: false, open: { right: 900, top: 60 }, button: { right: 16, top: 14 } })));
    await p.reload();
    await started();
    await p.click('.dock [data-id="test"]');
    await inside('test').locator('button').first().focus();
    await p.keyboard.press('Enter');
    const field = inside('test').locator('[name="text"]').first();
    await field.waitFor();
    const clear = async () => {
      const [a, b] = [(await field.boundingBox())!, (await p.locator('#float').boundingBox())!];
      return a.x + a.width <= b.x || a.x >= b.x + b.width || a.y + a.height <= b.y || a.y >= b.y + b.height;
    };
    const a = (await field.boundingBox())!;
    // Its own place is right on that line.
    await p.evaluate(([x, y]) => localStorage.setItem('kriya-universe-window', JSON.stringify({ small: false, open: { right: Math.round(innerWidth - x! - 314 - 10), top: Math.max(0, Math.round(y! - 34 - 20)) }, button: { right: 16, top: 14 } })), [a.x, a.y] as const);
    await p.reload();
    await p.waitForSelector('#ask:not([hidden])'); // started already
    await p.click('.dock [data-id="test"]');
    await inside('test').locator('button').first().focus();
    await p.keyboard.press('Enter');
    await field.waitFor();
    assert.ok(a.width > 10, 'its own place, 10 px right of where the line begins, is on the line');
    await field.focus();
    for (let i = 0; i < 40 && !(await clear()); i++) await p.waitForTimeout(50);
    assert.ok(await clear(), 'beside the line');
    assert.ok(Math.abs((await p.locator('#float').boundingBox())!.x - (a.x + 10)) > 20, 'and so not in its own place');
  });

  test('phone width: everything can be reached, nothing is wider than the screen', async () => {
    await p.setViewportSize({ width: 390, height: 780 });
    await p.click('#tabs [data-tab-to="kriya"]'); // Kriya and the desktop are two tabs there
    await started();
    const fits = async (s: string) => {
      const b = (await p.locator(s).boundingBox())!;
      assert.ok(b.x >= 0 && b.x + b.width <= 390 && b.y + b.height <= 780, s);
    };
    for (const s of ['#ask-in', '#b-mute', '[data-more="kriya"]', '#talk']) await fits(s);
    await p.click('#tabs [data-tab-to="desk"]');
    await p.click('.dock [data-id="test"]');
    await inside('test').locator('button').waitFor();
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    for (const s of ['#win-test [data-win="home"]', '#win-test [data-win="close"]', '#talk']) await fits(s);
    assert.deepEqual(errors, []);
  });
});
