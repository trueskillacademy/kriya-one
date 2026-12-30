import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { tmpDir } from './harness.ts';
import { fakeNewApp } from './osnewapp-fake.ts';

// "How it is made" in the form of a native app, on a stub desk with the real page and server. NEWAPP_SHOTS=<folder>
// keeps pictures.

const SHOTS = process.env.NEWAPP_SHOTS;
const WIDE = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };

describe('a native app in Swift: the page', { skip: needsChromium }, () => {
  let f: Awaited<ReturnType<typeof fakeNewApp>>;
  let b: Browser;
  const errors: string[] = [];
  before(async () => {
    f = await fakeNewApp({ home: tmpDir('swift-page'), swift: 'played' });
    b = await launchChromium();
  });
  after(async () => {
    await b?.close();
    f?.close();
  });
  /** `list` changes what the server says. */
  const desk = async (o: { size?: typeof WIDE; theme?: string; list?: (j: any) => object } = {}) => {
    const p = await b.newPage({ viewport: o.size ?? WIDE, reducedMotion: 'reduce' });
    p.setDefaultTimeout(8000);
    p.on('pageerror', (e) => errors.push(e.message));
    if (o.list) await p.route('**/api/os/newapp/list', async (r) => {
      const a = await r.fetch();
      const j = await a.json();
      await r.fulfill({ response: a, json: { ...j, ...o.list!(j) } });
    });
    await p.goto(`${f.url}/?theme=${o.theme ?? 'light'}`);
    await p.waitForFunction('window.deskReady');
    const v = p.viewportSize()!;
    await p.mouse.click(v.width - 60, v.height - 120, { button: 'right' });
    await p.getByRole('button', { name: 'Add New App' }).click();
    await p.getByRole('heading', { name: 'What kind of app?' }).waitFor();
    return p;
  };
  const form = async (p: Page) => (await p.getByRole('button', { name: /Native OS app/ }).click(), await p.getByRole('heading', { name: 'Tell Kriya about it' }).waitFor());
  const shot = async (p: Page, name: string) => void (SHOTS && (await p.screenshot({ path: path.join(SHOTS, `${name}.png`) })));
  const fits = async (p: Page) => assert.ok(await p.evaluate(() => [...document.querySelectorAll('dialog, .na')].every((e) => e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().right <= innerWidth + 1)), 'nothing sticks out sideways');
  const swift = (p: Page) => p.getByRole('radio', { name: /Swift/ });
  const web = (p: Page) => p.getByRole('radio', { name: /Web pages/ });
  const without = (state: string) => (j: any) => ({ parts: j.parts.map((x: any) => (x.id === 'base' ? { ...x, state, size: null } : x)) });

  test('no download first; the words choose Swift, the person’s own choice stays; built, and it opens', async () => {
    const p = await desk();
    assert.equal(await p.locator('.na-kinds .dn').count(), 0);
    await form(p);
    assert.ok(await web(p).isChecked(), 'the usual one');
    await p.getByLabel('What should it do?').fill('Native os app for tic tac toe in swift');
    await p.getByLabel('Name', { exact: true }).fill('Tic Tac Toe');
    assert.ok(await swift(p).isChecked());
    await shot(p, 'choice-light');
    await p.getByLabel('What should it do?').fill('A quiz about Taylor Swift');
    assert.ok(await web(p).isChecked());
    await p.getByLabel('What should it do?').fill('Tic tac toe with SwiftUI');
    assert.ok(await swift(p).isChecked());
    await web(p).check();
    await p.getByLabel('What should it do?').fill('Tic tac toe with AppKit');
    assert.ok(await web(p).isChecked(), 'chosen by hand: words change nothing any more');
    await web(p).focus();
    await p.keyboard.press('ArrowUp');
    assert.ok(await swift(p).isChecked(), 'by keyboard');
    // Closed and opened again: the choice is still there.
    await p.getByRole('button', { name: 'Back' }).click();
    await form(p);
    assert.ok(await swift(p).isChecked());
    await p.getByRole('button', { name: 'Build it' }).click();
    await p.locator('.ico[data-state="building"]', { hasText: 'Tic Tac Toe' }).waitFor();
    assert.match(f.job.last().a.task, /real Mac app in Swift/);
    assert.equal(f.down.asked, 0);
    f.job.good();
    f.job.end('done');
    await p.waitForFunction(() => (window as any).calls.some((c: any) => c[1] === 'Tic Tac Toe opens.'));
    await p.close();
  });
  test('web pages chosen: the download is asked for then, and what was written is kept', async () => {
    const p = await desk();
    await form(p);
    await p.getByLabel('What should it do?').fill('A timer');
    await p.getByLabel('Name', { exact: true }).fill('Timer');
    assert.match((await p.locator('#na-web').textContent())!, /Needs a one-time download/);
    await p.getByRole('button', { name: 'Build it' }).click();
    await p.getByRole('heading', { name: 'Get ready to make Mac apps' }).waitFor();
    await p.getByRole('button', { name: 'Download', exact: true }).click();
    await p.getByRole('heading', { name: 'Tell Kriya about it' }).waitFor();
    assert.deepEqual([await p.getByLabel('Name', { exact: true }).inputValue(), await web(p).isChecked()], ['Timer', true]);
    await p.getByRole('button', { name: 'Build it' }).click();
    await p.locator('.ico[data-state="building"]', { hasText: 'Timer' }).waitFor();
    assert.match(f.job.last().a.task, /web files/);
    await p.close();
  });
  test('Apple’s tools missing: shown, not selectable, and what to get; light, dark and phone', async () => {
    const { GET_TOOLS } = await import('../server/osswift.ts');
    for (const [name, o] of [['light', {}], ['dark', { theme: 'dark' }], ['phone-light', { size: PHONE }], ['phone-dark', { size: PHONE, theme: 'dark' }]] as const) {
      const p = await desk({ ...o, list: () => ({ swift: { ready: false, note: GET_TOOLS } }) });
      await form(p); // the parts are there since the test before
      await p.getByLabel('What should it do?').fill('Tic tac toe in Swift');
      assert.deepEqual([await swift(p).isDisabled(), await web(p).isChecked()], [true, true]);
      assert.equal(await p.locator('#na-swift').textContent(), GET_TOOLS);
      await fits(p);
      await p.locator('.na-lang').scrollIntoViewIfNeeded();
      await shot(p, `tools-missing-${name}`);
      await p.close();
    }
    const p = await desk({ list: (j) => ({ ...without('none')(j), swift: { ready: false, note: GET_TOOLS } }) });
    await p.getByRole('button', { name: /Native OS app/ }).click();
    await p.getByText('To make it in Swift instead: Needs Apple’s tools').waitFor();
    await p.close();
  });
  test('the ready-made program can’t be had (an Intel Mac): Swift is there all the same', async () => {
    const p = await desk({ list: without('unavailable') });
    await form(p);
    assert.deepEqual([await swift(p).isChecked(), await web(p).isDisabled()], [true, true]);
    await p.close();
  });
  test('Linux and Windows: no word of it', async () => {
    const p = await desk({ list: () => ({ swift: null }) });
    await form(p);
    assert.equal(await p.getByText(/Swift|How it is made/).count(), 0);
    await p.close();
  });
  test('dark, phone; what an app in Swift can’t do is asked; no page error', async () => {
    for (const [name, o] of [['dark', { theme: 'dark' }], ['phone-light', { size: PHONE }], ['phone-dark', { size: PHONE, theme: 'dark' }]] as const) {
      const p = await desk(o);
      await form(p);
      await p.getByLabel('What should it do?').fill('Native os app for tic tac toe in swift');
      await p.getByLabel('Name', { exact: true }).fill('Tic Tac Toe');
      await fits(p);
      if (name !== 'dark') for (const x of await p.locator('.na-how').all()) assert.ok((await x.boundingBox())!.height >= 44, 'large enough for a finger');
      await p.locator('.na-lang').scrollIntoViewIfNeeded();
      await shot(p, `choice-${name}`);
      await p.close();
    }
    const r = await f.call('create', { kind: 'native', lang: 'swift', name: 'Pins', want: 'Blink a lamp on GPIO 4', icon: { glyph: 'box', colour: 'sea', png: await png() } });
    assert.equal(r.status, 200, JSON.stringify(r));
    const p = await desk();
    await p.getByRole('button', { name: 'Close' }).click();
    await p.locator('.ico', { hasText: 'Pins' }).click();
    await p.getByText('What it needs: GPIO.').waitFor();
    await shot(p, 'needs-more-swift');
    await p.close();
    assert.deepEqual(errors, []);
  });
  const png = async () => `data:image/png;base64,${(await import('../server/osnewappicon.ts')).writePng({ size: 256, data: Buffer.alloc(256 * 256 * 4, 200) }).toString('base64')}`;
});
