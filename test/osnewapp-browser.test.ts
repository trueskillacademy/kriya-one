import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { tmpDir } from './harness.ts';
import { fakeNewApp } from './osnewapp-fake.ts';

// "Add New App" as a person uses it: from the right click on the desktop to the finished icon, on a stub desk with the
// real page and server. NEWAPP_SHOTS=<folder> keeps pictures.

const SHOTS = process.env.NEWAPP_SHOTS;
const WIDE = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

describe('Add New App: the page', { skip: needsChromium }, () => {
  let f: Awaited<ReturnType<typeof fakeNewApp>>;
  let b: Browser;
  const errors: string[] = [];
  before(async () => {
    f = await fakeNewApp({ home: tmpDir('newapp-page') });
    b = await launchChromium();
  });
  after(async () => {
    await b?.close();
    f?.close();
  });
  const desk = async (viewport = WIDE, theme = 'light') => {
    const p = await b.newPage({ viewport, reducedMotion: 'reduce' });
    p.setDefaultTimeout(8000);
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('console', (m) => m.type() === 'error' && !/status of (4|5)\d\d/.test(m.text()) && errors.push(m.text()));
    await p.goto(`${f.url}/?theme=${theme}`);
    await p.waitForFunction('window.deskReady');
    return p;
  };
  const shot = async (p: Page, name: string) => void (SHOTS && (await p.screenshot({ path: path.join(SHOTS, `${name}.png`) })));
  const cards = async (p: Page) => {
    const v = p.viewportSize()!;
    await p.mouse.click(v.width - 60, v.height - 120, { button: 'right' });
    await p.getByRole('button', { name: 'Add New App' }).click();
    await p.getByRole('heading', { name: 'What kind of app?' }).waitFor();
  };
  const tell = async (p: Page, name: string, want: string) => {
    await p.getByLabel('What should it do?').fill(want);
    await p.getByLabel('Name', { exact: true }).fill(name);
    await p.getByRole('button', { name: 'Build it' }).click();
  };
  const icon = (p: Page, name: string) => p.locator('.ico', { hasText: name });
  const state = (p: Page, name: string, s: string) => p.locator(`.ico[data-state="${s}"]`, { hasText: name }).waitFor();
  const calls = (p: Page) => p.evaluate(() => (window as any).calls as any[]);
  const fits = async (p: Page) => assert.ok(await p.evaluate(() => [...document.querySelectorAll('dialog, .na')].every((e) => e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().right <= innerWidth + 1)), 'nothing sticks out sideways');

  test('desktop app: right click, card, words, icon at once, fills up, opens by itself', async () => {
    const p = await desk();
    await cards(p);
    await fits(p);
    await shot(p, 'cards-light');
    await p.getByRole('button', { name: /Kriya desktop app/ }).click();
    await p.getByRole('button', { name: 'Build it' }).click();
    assert.equal(await p.locator('.na-err').textContent(), 'Say in a few words what it should do.');
    await p.getByRole('button', { name: 'Star' }).click();
    await p.getByRole('button', { name: 'Pink' }).click();
    await p.getByLabel('What should it do?').fill('A list for each order, with a tick when it is packed.');
    await p.getByLabel('Name', { exact: true }).fill('Packing list');
    assert.equal(await p.locator('.na-look span').textContent(), 'Packing list');
    await shot(p, 'form-light');
    await p.getByRole('button', { name: 'Build it' }).click();
    await state(p, 'Packing list', 'building');
    await p.waitForFunction(() => !document.querySelector('dialog')); // every one: a replaced step may still be there
    const bar = icon(p, 'Packing list').locator('progress');
    const at = await bar.evaluate((e: any) => e.value);
    f.job.say('2/4 The first screen works');
    await icon(p, 'Packing list').getByText('The first screen works').waitFor();
    assert.ok((await bar.evaluate((e: any) => e.value)) > at);
    await shot(p, 'building-light');
    await icon(p, 'Packing list').click();
    await p.getByRole('button', { name: 'See the work' }).waitFor();
    await shot(p, 'progress-light');
    await p.getByRole('button', { name: 'Close' }).click();
    f.job.good();
    f.job.end('done');
    await state(p, 'Packing list', 'ready');
    assert.equal(await bar.count(), 0);
    await p.waitForFunction(() => (window as any).calls.some((c: any) => c[0] === 'openApp'));
    assert.deepEqual((await calls(p)).find((c) => c[0] === 'openApp'), ['openApp', 'tool', { tab: 'packing-list' }]);
    await p.close();
  });

  test('ready while another app is in front: said, not opened over it', async () => {
    const p = await desk();
    await cards(p);
    await p.getByRole('button', { name: /Kriya desktop app/ }).click();
    await tell(p, 'Quiet one', 'A list of names.');
    await state(p, 'Quiet one', 'building');
    await p.evaluate(() => (window as any).setFront({ id: 'files' }));
    f.job.good();
    f.job.end('done');
    await p.getByText('Quiet one is ready.').waitFor();
    assert.equal((await calls(p)).filter((c) => c[0] === 'openApp').length, 0);
    await p.locator('#toast button').click();
    assert.equal((await calls(p)).filter((c) => c[0] === 'openApp').length, 1);
    await p.close();
  });

  test('web app: the wizard’s page is opened for what is left open; ready, it leads to its tab', async () => {
    const p = await desk();
    await cards(p);
    await p.getByRole('button', { name: /Publishable web app/ }).click();
    await tell(p, 'Workshop', 'Pick a date and leave a name.');
    await state(p, 'Workshop', 'asking');
    await icon(p, 'Workshop').click();
    await p.waitForFunction(() => (window as any).calls.some((c: any) => c[0] === 'openApp'));
    const [, app, o] = (await calls(p)).find((c) => c[0] === 'openApp')!;
    assert.equal(app, 'whiteboard');
    f.canvas.setState(o.tab, { kind: 'app-wizard', phase: 'accepted', appId: 'workshop', title: 'Workshop', answers: { audience: 'anyone', data: 'browser', signIn: 'no', offlineKriya: true, device: 'phone' }, chosenStack: 'static-hosting' }, 'ui');
    await state(p, 'Workshop', 'building');
    f.job.good();
    f.job.end('done');
    await state(p, 'Workshop', 'ready');
    await p.close();
  });

  test('native app: size and Not now, download, describe meanwhile, ready, starts; the second one goes straight on', async () => {
    const p = await desk();
    await cards(p);
    await p.getByText('Needs a one-time download').waitFor();
    await p.getByRole('button', { name: /Native OS app/ }).click();
    await p.getByRole('heading', { name: 'Get ready to make Mac apps' }).waitFor();
    assert.match((await p.locator('.size').textContent())!, /^3 MB$/);
    await shot(p, 'download-light');
    await p.getByRole('button', { name: 'Not now' }).click();
    await p.getByRole('heading', { name: 'What kind of app?' }).waitFor();
    assert.equal(f.down.asked, 0, 'nothing is fetched without a yes');
    let go = () => {};
    f.down.gate = new Promise((ok) => (go = ok));
    await p.getByRole('button', { name: /Native OS app/ }).click();
    await p.getByRole('button', { name: 'Download' }).click();
    await p.getByText(/Downloading, \d+% of 3 MB/).waitFor();
    await shot(p, 'form-downloading-light');
    await tell(p, 'Glue timer', 'A large timer for glue and paint.');
    await state(p, 'Glue timer', 'waiting');
    go();
    f.down.gate = null;
    await state(p, 'Glue timer', 'building');
    f.job.good();
    f.job.end('done');
    await state(p, 'Glue timer', 'ready');
    await p.waitForFunction(() => (window as any).calls.some((c: any) => c[1] === 'Glue timer opens.'));
    assert.equal(f.started.length, 1);
    const asked = f.down.asked;
    await cards(p);
    assert.equal(await p.locator('.na-kinds .dn').count(), 0);
    await p.getByRole('button', { name: /Native OS app/ }).click();
    await p.getByRole('heading', { name: 'Tell Kriya about it' }).waitFor();
    await tell(p, 'Label printer', 'Print to my USB label printer.');
    await state(p, 'Label printer', 'question');
    await icon(p, 'Label printer').click();
    await p.getByRole('heading', { name: 'Label printer needs more' }).waitFor();
    await shot(p, 'needs-more-light');
    await p.getByRole('button', { name: 'Make it without' }).click();
    await state(p, 'Label printer', 'building');
    assert.equal(f.down.asked, asked);
    await icon(p, 'Label printer').click();
    await p.getByRole('button', { name: 'Stop' }).click();
    await state(p, 'Label printer', 'stopped');
    await p.close();
  });

  test('a build that fails says why, and is tried again; dark', async () => {
    const p = await desk(WIDE, 'dark');
    await cards(p);
    await shot(p, 'cards-dark');
    await p.getByRole('button', { name: /Kriya desktop app/ }).click();
    await shot(p, 'form-dark');
    await tell(p, 'Hard one', 'Something hard.');
    await state(p, 'Hard one', 'building');
    f.job.end('failed', 'The list could not be saved <b>twice</b>.');
    await state(p, 'Hard one', 'failed');
    await icon(p, 'Hard one').click();
    await p.getByText('The list could not be saved <b>twice</b>.').waitFor();
    await shot(p, 'failed-dark');
    await p.getByRole('button', { name: 'Try again' }).click();
    await state(p, 'Hard one', 'building');
    f.job.good();
    f.job.end('done');
    await state(p, 'Hard one', 'ready');
    await p.close();
  });

  test('the native app is not offered while its parts are not published', async () => {
    for (const size of [WIDE, PHONE]) {
      const p = await desk(size);
      // What the server says on a system without published parts (osshellparts.ts: no pin; osnewapp-parts.test.ts).
      await p.route('**/api/os/newapp/list', async (r) => {
        const a = await r.fetch();
        const j = await a.json();
        await r.fulfill({ response: a, json: { ...j, parts: j.parts.map((x: object) => ({ ...x, state: 'unavailable', size: null })) } });
      });
      await cards(p);
      assert.deepEqual(await p.locator('.na-kinds h3').allTextContents(), ['Kriya desktop app', 'Publishable web app']);
      assert.equal(await p.getByText(/Native|Not available yet/).count(), 0);
      await fits(p);
      await shot(p, `cards-two-${size.width}`);
      await p.close();
    }
  });

  test('the download is not there yet: said calmly, as a note and not as an error; dark', async () => {
    await f.call('parts/remove', { id: 'base' });
    f.down.status = 404;
    const p = await desk(WIDE, 'dark');
    await cards(p);
    await p.getByRole('button', { name: /Native OS app/ }).click();
    assert.equal(await p.locator('.na-note').count(), 0);
    await p.getByRole('button', { name: 'Download', exact: true }).click();
    // It failed at once: said on the same page. A little later: in the form, and on this page when it is opened again.
    const said = 'The parts are not available yet. Nothing was downloaded.';
    await p.locator('.na-ld, .na-note', { hasText: said }).waitFor();
    if (await p.getByRole('button', { name: 'Back' }).isVisible()) await p.getByRole('button', { name: 'Back' }).click(), await p.getByRole('button', { name: /Native OS app/ }).click();
    await p.waitForFunction(() => document.querySelectorAll('dialog').length === 1); // the one before is gone
    assert.equal(await p.locator('.na-ready .na-note').textContent({ timeout: 2000 }), said);
    assert.equal(await p.locator('.na-err').textContent(), '');
    await fits(p);
    f.down.status = 200;
    await p.close();
  });

  test('phone: all three cards, the download goes to the computer, a build to its end', async () => {
    await f.call('parts/remove', { id: 'base' });
    const p = await desk(PHONE);
    await cards(p);
    await fits(p);
    await shot(p, 'cards-phone');
    await p.getByRole('button', { name: /Native OS app/ }).click();
    await p.getByText(/Not onto this phone/).waitFor();
    await fits(p);
    await shot(p, 'download-phone');
    await p.getByRole('button', { name: 'Not now' }).click();
    await p.getByRole('button', { name: /Kriya desktop app/ }).click();
    await fits(p);
    await shot(p, 'form-phone');
    for (const s of ['.na-btn:visible', '.na-pick button']) for (const x of await p.locator(s).all()) assert.ok((await x.boundingBox())!.height >= 44, `${s} is large enough for a finger`);
    await tell(p, 'Pocket list', 'A short list.');
    await state(p, 'Pocket list', 'building');
    f.job.good();
    f.job.end('done');
    await state(p, 'Pocket list', 'ready');
    await shot(p, 'icons-phone');
    await p.close();
  });

  test('a reload shows the same icons, and no page error happened', async () => {
    const p = await desk();
    assert.ok((await p.locator('.ico').count()) >= 6);
    assert.deepEqual(errors, []);
    await p.close();
  });
});
