import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { tmpDir } from './harness.ts';
import { MIC } from './oshandsfree-cases.ts';
import { fakeNewApp } from './osnewapp-fake.ts';

// Speaking into "What should it do?" (web/universe/newapp/speak.js), with a stand-in microphone and a stand-in speech service.
// osnewapp-voice-os-browser.test.ts: the same inside the whole OS view, with hands-free. NEWAPP_SHOTS=<folder> keeps pictures.

const SHOTS = process.env.NEWAPP_SHOTS;
const WIDE = { width: 1280, height: 860 };
const PHONE = { width: 390, height: 844 };
const PARTS = ['A list for each order.', 'It shows what goes in the box.', 'With a tick when it is packed.', 'And the last words.'];

describe('Add New App: speaking', { skip: needsChromium }, () => {
  let f: Awaited<ReturnType<typeof fakeNewApp>>;
  let b: Browser;
  const errors: string[] = [];
  before(async () => {
    f = await fakeNewApp({ home: tmpDir('newapp-voice') });
    b = await launchChromium({ mic: true });
  });
  after(async () => {
    await b?.close();
    f?.close();
  });
  /** hear(n): what the speech service answers to the n-th whole recording, or a number: an error with that status. */
  const open = async ({ viewport = WIDE, theme = 'light', status = { engine: 'native', asr: true, tts: true } as object, hear = (n: number): string | number => PARTS[n] ?? '', mic = '', slow = 0 } = {}) => {
    const c = await b.newContext({ viewport, reducedMotion: 'reduce', permissions: ['microphone'] });
    c.setDefaultTimeout(6000);
    await c.addInitScript(MIC);
    if (mic) await c.addInitScript((name) => void (navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('no', name); }), mic);
    const p = await c.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    let n = 0;
    await c.route('**/api/voice/status**', (r) => r.fulfill({ json: status }));
    await c.route('**/api/voice/transcribe**', async (r) => {
      const whole = await p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state !== 'rec').catch(() => true);
      const a = whole ? hear(n++) : (PARTS[n] ?? '').split(' ').slice(0, 2).join(' ');
      if (whole && slow) await new Promise((x) => setTimeout(x, slow));
      await (typeof a === 'number' ? r.fulfill({ status: a, json: { error: 'no' } }) : r.fulfill({ json: { text: a } })).catch(() => {});
    });
    await p.goto(`${f.url}/?theme=${theme}`);
    await p.waitForFunction('window.deskReady');
    await form(p);
    return p;
  };
  const form = async (p: Page) => {
    await p.evaluate(async () => (await import('/ui/universe/newapp/newapp.js' as any)).openNewApp((window as any).desk));
    await p.click('[data-kind=desk]');
    await p.locator('.na-speak').waitFor();
  };
  const box = (p: Page) => p.getByLabel('What should it do?');
  const speak = (p: Page) => p.getByRole('button', { name: 'Speak instead of typing' });
  const stop = (p: Page) => p.getByRole('button', { name: 'Stop listening' });
  const line = (p: Page, t: string | RegExp) => p.locator('.na-said', { hasText: t }).waitFor();
  const hears = async (p: Page) => {
    await line(p, 'Listening. Pauses are fine.');
    for (let i = 0; i < 100 && !(await p.evaluate(async () => (await import('/ui/voice.js' as any)).handsFreeState().phase === 'listening')); i++) await p.waitForTimeout(50);
  };
  const say = (p: Page) => p.evaluate(() => (window as any).__say());
  const has = async (p: Page, t: string) => {
    for (let i = 0; i < 160 && (await box(p).inputValue()) !== t; i++) await p.waitForTimeout(50);
    assert.equal(await box(p).inputValue(), t);
  };
  /** Every track that was ever opened is over. */
  const free = async (p: Page) => {
    for (let i = 0; i < 60 && !(await p.evaluate(() => ((window as any).__mics ?? []).every((t: MediaStreamTrack) => t.readyState === 'ended'))); i++) await p.waitForTimeout(50);
    assert.ok(await p.evaluate(() => ((window as any).__mics ?? []).every((t: MediaStreamTrack) => t.readyState === 'ended')), 'the microphone is off');
  };
  const shot = async (p: Page, name: string) => void (SHOTS && (await p.waitForTimeout(150), await p.screenshot({ path: `${SHOTS}/${name}.png` })));

  test('long, with pauses: it goes on until Stop, adds to what was typed, and the last words come too', async () => {
    const p = await open();
    await box(p).fill('Typed first.');
    await shot(p, 'speak-light');
    await speak(p).click();
    await hears(p);
    let t = 'Typed first.';
    for (let i = 0; i < 3; i++) {
      await say(p);
      await has(p, (t += ` ${PARTS[i]}`));
      await p.waitForTimeout(1200); // a pause to think, longer than the one that ends a part
      assert.ok(await stop(p).isVisible(), 'still listening');
    }
    await shot(p, 'listening-light');
    void say(p).catch(() => {});
    await p.waitForTimeout(1500);
    await stop(p).click();
    await has(p, `${t} ${PARTS[3]}`);
    await free(p);
    assert.equal(await p.locator('.na-said').isVisible(), false);
    assert.ok(await speak(p).isVisible());
    // It can be edited, and that is what is built.
    await box(p).press('End');
    await box(p).pressSequentially(' Thanks.');
    await p.getByLabel('Name', { exact: true }).fill('Spoken');
    await p.getByRole('button', { name: 'Build it' }).click();
    await p.locator('.ico', { hasText: 'Spoken' }).waitFor();
    for (let i = 0; i < 100 && !f.jobs.length; i++) await p.waitForTimeout(30);
    assert.ok(JSON.stringify(f.job.last().a).includes('And the last words. Thanks.'));
    await p.context().close();
  });

  test('words appear while it is being said; Build it ends it, waits for the last ones, and builds with them', async () => {
    const p = await open({ slow: 500, theme: 'dark' });
    await p.getByLabel('Name', { exact: true }).fill('Straight away');
    await speak(p).click();
    await hears(p);
    const n = f.jobs.length;
    void p.evaluate(() => (window as any).__say([[0, 0.4], [3.5, 0]])).catch(() => {});
    await has(p, 'A list');
    await shot(p, 'listening-dark');
    await p.getByRole('button', { name: 'Build it' }).click();
    await p.locator('.ico', { hasText: 'Straight away' }).waitFor();
    for (let i = 0; i < 100 && f.jobs.length === n; i++) await p.waitForTimeout(30);
    assert.ok(JSON.stringify(f.job.last().a).includes(PARTS[0]!));
    await free(p);
    await p.context().close();
  });

  test('Esc only stops it; ×, Back and Esc close the form and let go of the microphone; what was said is still there', async () => {
    const p = await open();
    let t = '';
    for (const [i, way] of ['x', 'back', 'esc'].entries()) {
      await speak(p).click();
      await hears(p);
      if (way === 'esc') {
        await p.keyboard.press('Escape');
        await speak(p).waitFor();
        assert.equal(await p.locator('dialog[open]').count(), 1, 'the form stays');
        await free(p);
        await p.keyboard.press('Escape');
        await p.waitForFunction(() => !document.querySelector('dialog')); // every one: a replaced step may still be there
        break;
      }
      await say(p);
      await has(p, (t = `${t} ${PARTS[i]}`.trim()));
      await (way === 'x' ? p.getByRole('button', { name: 'Close' }) : p.getByRole('button', { name: 'Back' })).click();
      await free(p);
      await form(p);
      assert.equal(await box(p).inputValue(), t, 'kept while Kriya is open');
    }
    await p.context().close();
  });

  test('the page is hidden: it stops, says so, and does not go on by itself', async () => {
    const p = await open();
    await speak(p).click();
    await hears(p);
    await p.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await line(p, 'It stopped when you left this page.');
    await free(p);
    await p.context().close();
  });

  test('refused, no microphone, no speech service: said with what to do, and typing works', async () => {
    for (const [o, says, name] of [
      [{ mic: 'NotAllowedError' }, /may not use the microphone. Allow it in the microphone settings.*You can type instead/, 'refused-light'],
      [{ mic: 'NotAllowedError', theme: 'dark', viewport: PHONE }, /may not use the microphone/, 'refused-phone-dark'],
      [{ mic: 'NotFoundError' }, /No microphone was found/, ''],
      [{ status: { engine: 'servers', asr: false, tts: false } }, /Speech is not set up, or it does not answer now.*You can type instead/, 'no-service-light'],
    ] as const) {
      const p = await open(o as object);
      await speak(p).click();
      await line(p, says);
      if (name) await shot(p, name);
      await free(p);
      await box(p).fill('Typed.');
      assert.ok(await speak(p).isEnabled());
      await p.context().close();
    }
  });

  test('a part that could not be written down is said, and Try again brings it to its place', async () => {
    const p = await open({ hear: (n) => (n === 0 ? 503 : n === 1 ? 'Second part.' : 'First part.') });
    await speak(p).click();
    await hears(p);
    await say(p);
    await p.waitForTimeout(1500);
    await say(p);
    for (let i = 0; i < 100 && !(await box(p).inputValue()).includes('Second part.'); i++) await p.waitForTimeout(50);
    await stop(p).click();
    await line(p, 'Some of what you said could not be written down.');
    await shot(p, 'not-written-light');
    await p.getByRole('button', { name: 'Try again' }).click();
    await has(p, 'First part. Second part.');
    await p.context().close();
  });

  test('very long: nothing is cut off, too long is said, and the server says the same', async () => {
    const p = await open();
    const long = 'word '.repeat(4100).trim();
    await box(p).fill(long);
    await p.getByText(/This is too long: 20,499 of 20,000 characters/).waitFor();
    assert.equal((await box(p).inputValue()).length, long.length);
    await p.getByLabel('Name', { exact: true }).fill('Long');
    await p.getByRole('button', { name: 'Build it' }).click();
    assert.equal(await p.locator('dialog[open]').count(), 1);
    const good = long.slice(0, 19_000);
    await box(p).fill(good);
    await p.getByRole('button', { name: 'Build it' }).click();
    await p.locator('.ico', { hasText: 'Long' }).waitFor();
    for (let i = 0; i < 100 && !JSON.stringify(f.jobs.at(-1)?.a ?? '').includes(good.trim()); i++) await p.waitForTimeout(30);
    assert.ok(JSON.stringify(f.job.last().a).includes(good.trim()), 'all of it reaches the worker');
    const r = await f.call('create', { kind: 'desk', name: 'Long', want: 'x'.repeat(20_001) });
    assert.deepEqual([r.status, r.code], [400, 'want']);
    await p.context().close();
  });

  test('phone: the button is large enough, everything fits, listening is plain to see', async () => {
    const p = await open({ viewport: PHONE });
    assert.ok((await speak(p).boundingBox())!.height >= 44);
    await speak(p).click();
    await hears(p);
    await say(p);
    await has(p, PARTS[0]!);
    await shot(p, 'listening-phone-light');
    assert.ok(await p.evaluate(() => document.querySelector('dialog')!.scrollWidth <= document.querySelector('dialog')!.clientWidth));
    await p.context().close();
    assert.deepEqual(errors, []);
  });
});
