// REMOTENATIVE1 in a browser: "Where should it run?", the one-time set-up, the build on the Mac and what is in the way. The
// server is the real one with a played Mac; Kriya's own desktop program is played too. NEWAPP_SHOTS=<folder> keeps pictures.
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { tmpDir } from './harness.ts';
import { playedMac } from './osnewapp-away.ts';
import { fakeNewApp } from './osnewapp-fake.ts';

const SHOTS = process.env.NEWAPP_SHOTS;
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const LOOKS = [['light', 1280, 900], ['dark', 1280, 900], ['light', 390, 844], ['dark', 390, 844]] as const;

describe('REMOTENATIVE1 in the page', { skip: needsChromium }, () => {
  const mac = playedMac();
  let f: Awaited<ReturnType<typeof fakeNewApp>>;
  let b: Browser;
  let open: Page[] = [];
  const errors: string[] = [];
  before(async () => {
    f = await fakeNewApp({ home: tmpDir('newapp-where'), system: 'darwin', away: mac.deps });
    b = await launchChromium();
  });
  after(async () => (await b?.close(), f?.close()));
  beforeEach(() => mac.reset());
  afterEach(async () => {
    mac.online = true;
    for (const p of open) await p.close();
    open = [];
    for (const a of (await f.call('list')).apps) await f.call('stop', { id: a.id }), await f.call('remove', { id: a.id });
    assert.deepEqual(errors.splice(0), []);
  });

  /** `program`: what Kriya's own desktop program on this Mac has and answers; none: a plain browser. */
  async function page(o: { look?: readonly [string, number, number]; ua?: string; program?: { setup?: 'ok' | 'no' | 'failed' | 'old' | 'none' } } = {}) {
    const [theme, width, height] = o.look ?? LOOKS[0];
    const c = await b.newContext({ viewport: { width, height }, reducedMotion: 'reduce', colorScheme: theme as 'light', userAgent: o.ua ?? MAC });
    const p = await c.newPage();
    open.push(p);
    p.setDefaultTimeout(8000);
    p.on('pageerror', (e) => errors.push(e.message));
    const told: { here: string[]; setup: string[] } = { here: [], setup: [] };
    await p.exposeFunction('toldHere', (s: string) => (told.here.push(s), { ok: mac.known }));
    await p.exposeFunction('toldSetup', async (s: string) => {
      told.setup.push(s);
      await new Promise((r) => setTimeout(r, 400));
      if (o.program?.setup === 'no') return { ok: false, cancelled: true };
      if (o.program?.setup === 'failed') return { ok: false, error: 'Kriya could not reach the download. Check the internet connection. Nothing was changed on this MacBook.' };
      mac.known = true;
      return { ok: true };
    });
    if (o.program) await p.addInitScript((has) => void ((globalThis as any).kriyaDesktop = { platform: 'darwin', ...(has === 'old' ? {} : { appsHere: (s: string) => (globalThis as any).toldHere(s) }), ...(has === 'old' || has === 'none' ? {} : { appsSetup: (s: string) => (globalThis as any).toldSetup(s) }) }), o.program.setup);
    await p.route('**/api/one/machines/join-code', (r) => r.fulfill({ status: 201, json: { code: 'ABCD-EFGH-JKMN' } }));
    await p.goto(`${f.url}/?theme=${theme}`);
    await p.waitForFunction('window.deskReady');
    await p.mouse.click(width - 60, height - 120, { button: 'right' });
    await p.getByRole('button', { name: 'Add New App' }).click();
    await p.locator('dialog').first().waitFor();
    return { p, told, shot: async (name: string) => {
      assert.ok(await p.evaluate(() => [...document.querySelectorAll('dialog, .na')].every((e) => e.scrollWidth <= e.clientWidth + 1)), `${name}: nothing sticks out`);
      assert.ok(!/kriya host/i.test(await p.locator('dialog').first().innerText()), `${name}: no “Kriya Host”`);
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}-${theme}-${width}.png`) });
    } };
  }
  const fill = async (p: Page, name = 'Tic Tac Toe', want = 'Tic tac toe against the computer. Count who wins.') => {
    await p.getByLabel('What should it do?').fill(want);
    await p.getByLabel('Name', { exact: true }).fill(name);
  };
  const build = (p: Page) => p.getByRole('button', { name: 'Build it' }).click();
  const group = (p: Page) => p.getByRole('group', { name: 'Where should it run?' });
  const title = (p: Page, name: string | RegExp) => p.getByRole('heading', { name }).waitFor();
  const last = async () => (await f.call('list')).apps.at(-1);

  test('the question is not there on the same computer, on a phone and on Windows: the three cards as always', async () => {
    for (const [ua, elsewhere] of [[MAC, false], [IPHONE, true], [WINDOWS, true]] as const) {
      mac.elsewhere = elsewhere;
      const { p } = await page({ ua, program: {} });
      await p.getByRole('button', { name: /Native OS app/ }).waitFor();
      assert.equal(await group(p).count(), 0);
    }
  });

  for (const look of LOOKS)
    test(`the form asks it, ${look[0]}, ${look[1]}`, async () => {
      mac.known = false;
      const { p, shot } = await page({ look, program: {} });
      await group(p).waitFor();
      assert.ok(await p.getByRole('radio', { name: 'On this MacBook' }).isChecked());
      assert.equal(await p.getByText('How it is made').count(), 0);
      await fill(p);
      await p.getByText('The first time, Kriya sets up').waitFor();
      await shot('1-form');
      await group(p).scrollIntoViewIfNeeded();
      await p.getByRole('button', { name: 'Build it' }).scrollIntoViewIfNeeded();
      await shot('1-form-end');
      await p.getByRole('radio', { name: 'In Kriya' }).check();
      assert.equal(await p.getByText('The first time, Kriya sets up').count(), 0);
      await p.getByRole('radio', { name: 'On the web' }).focus();
      await p.keyboard.press('Space');
      await shot('1-form-web');
      // Closed by mistake: what was written and chosen is still there.
      await p.keyboard.press('Escape');
      await p.waitForFunction(() => !document.querySelector('dialog'));
      await p.mouse.click(look[1] - 60, look[2] - 120, { button: 'right' });
      await p.getByRole('button', { name: 'Add New App' }).click();
      assert.ok(await p.getByRole('radio', { name: 'On the web' }).isChecked());
      assert.equal(await p.getByLabel('Name', { exact: true }).inputValue(), 'Tic Tac Toe');
    });

  test('“In Kriya” and “On the web” make what they always made', async () => {
    for (const [name, kind] of [['In Kriya', 'desk'], ['On the web', 'web']] as const) {
      const { p } = await page({ program: {} });
      await fill(p, `App ${kind}`);
      await p.getByRole('radio', { name }).check();
      await build(p);
      await p.waitForFunction(() => !document.querySelector('dialog'));
      const a = await last();
      assert.deepEqual([a.name, a.kind, a.on], [`App ${kind}`, kind, undefined]);
    }
    assert.equal(mac.puts.length, 0);
  });

  for (const look of LOOKS)
    test(`set up once, then it is built and is on the Mac, ${look[0]}, ${look[1]}`, async () => {
      mac.known = false;
      const { p, told, shot } = await page({ look, program: { setup: 'ok' } });
      await fill(p);
      await build(p);
      await title(p, 'Set up this MacBook');
      await shot('2-setup');
      await p.getByRole('button', { name: 'Set up this MacBook' }).click();
      await title(p, 'Setting up this MacBook');
      await shot('2-setting-up');
      await p.getByText('Kriya is making your app.').waitFor();
      assert.deepEqual(told.setup, ['ABCD-EFGH-JKMN'], 'only the code goes to the program');
      assert.ok(told.here.every((s) => /^[\w-]{43}$/.test(s)));
      await shot('3-writes');
      let go = () => {};
      mac.gate = new Promise<void>((r) => (go = r));
      const a = await last();
      await f.until(a.id, 'building');
      f.job.good();
      f.job.end('done');
      await p.locator('.na-who li[data-s="done"]').waitFor();
      assert.equal(await p.getByRole('button', { name: 'Stop' }).count(), 0, 'seconds, and not to be stopped');
      await p.getByRole('button', { name: 'See the work' }).waitFor();
      await shot('3-builds');
      go();
      await p.getByText('Tic Tac Toe is ready. It is in Applications on this MacBook.').waitFor();
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `4-ready-${look[0]}-${look[1]}.png`) });
      assert.deepEqual(mac.puts.map((x) => [x.a.file, x.a.open]), [['Tic Tac Toe.app', true]]);
    });

  test('set up before: no question about it, and the build starts at once', async () => {
    const { p, told } = await page({ program: {} });
    await fill(p);
    assert.equal(await p.getByText('The first time, Kriya sets up').count(), 0);
    await build(p);
    await p.getByText('Kriya is making your app.').waitFor();
    assert.equal(told.setup.length, 0);
  });

  test('a program without the one-button set-up: added by hand in Settings, then it goes on', async () => {
    mac.known = false;
    const { p, shot } = await page({ program: { setup: 'none' } });
    await fill(p);
    await build(p);
    await p.getByText('open Settings, then Devices').waitFor();
    await shot('5-by-hand');
    mac.known = true;
    await p.getByRole('button', { name: 'Try again' }).click();
    await p.getByText('Kriya is making your app.').waitFor();
  });

  test('“no” in the program’s own question: nothing is made, and what was written is kept', async () => {
    mac.known = false;
    const { p } = await page({ program: { setup: 'no' } });
    await fill(p);
    await build(p);
    await p.getByRole('button', { name: 'Set up this MacBook' }).click();
    await title(p, 'Setting up this MacBook');
    await title(p, 'Set up this MacBook');
    assert.equal((await f.call('list')).apps.length, 0);
    await p.getByRole('button', { name: 'Not now' }).click();
    assert.equal(await p.getByLabel('Name', { exact: true }).inputValue(), 'Tic Tac Toe');
  });

  for (const look of LOOKS)
    test(`what is in the way is said, with a way on, ${look[0]}, ${look[1]}`, async () => {
      // the set-up failed
      mac.known = false;
      let x = await page({ look, program: { setup: 'failed' } });
      await fill(x.p);
      await build(x.p);
      await x.p.getByRole('button', { name: 'Set up this MacBook' }).click();
      await title(x.p, 'This MacBook is not set up');
      await x.shot('5-setup-failed');
      await x.p.getByRole('button', { name: 'Make it in Kriya instead' }).click();
      await x.p.waitForFunction(() => !document.querySelector('dialog'));
      assert.equal((await last()).kind, 'desk');
      // a plain browser, and an older program
      for (const [program, name] of [[undefined, '5-browser'], [{ setup: 'old' }, '5-old-program']] as const) {
        x = await page({ look, program });
        await fill(x.p);
        await build(x.p);
        await title(x.p, program ? 'Update Kriya’s Mac program' : 'Open Kriya’s Mac program');
        assert.equal(await x.p.getByRole('button', { name: 'Get Kriya for Mac' }).count(), program ? 0 : 1);
        await x.shot(name);
      }
      // Apple's tools are missing
      mac.known = true;
      x = await page({ look, program: {} });
      await fill(x.p, 'Shelf', 'Reads my barcode scanner and counts what is on the shelf.');
      await build(x.p);
      await title(x.p, 'Shelf needs Apple’s tools');
      await x.shot('5-tools');
      await x.p.getByRole('button', { name: 'Make it without that part' }).click();
      await x.p.getByText('Kriya is making your app.').waitFor();
      const made = await last();
      assert.deepEqual([made.name, made.lang, made.on?.name], ['Shelf', 'web', 'studio']);
      // an Intel Mac
      mac.web = false;
      x = await page({ look, program: {} });
      await fill(x.p, 'Intel');
      await build(x.p);
      await title(x.p, 'Intel needs Apple’s tools');
      assert.equal(await x.p.getByRole('button', { name: 'Make it without that part' }).count(), 0);
      await x.shot('5-intel');
      // the Mac sleeps in the middle
      mac.web = true;
      x = await page({ look, program: {} });
      await fill(x.p, 'Sleepy');
      await build(x.p);
      await x.p.getByText('Kriya is making your app.').waitFor();
      await f.until((await last()).id, 'building');
      mac.online = false;
      f.job.good();
      f.job.end('done');
      await title(x.p, 'Sleepy waits for your MacBook');
      await x.shot('5-asleep');
      mac.online = true;
      await x.p.getByText('Sleepy is ready.').waitFor();
    });
});
