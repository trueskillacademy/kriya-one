import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { tmpDir } from './harness.ts';
import { fakeNewApp } from './osnewapp-fake.ts';

// "Let Kriya make one" as a person uses it: in the form, while it is built, when it is there, and later. A stub desk with
// the real page and server; the worker is played. NEWAPP_SHOTS=<folder> keeps pictures.

const SHOTS = process.env.NEWAPP_SHOTS;
const drawing = (tile: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${tile}"/><path d="M13 27h38l-4 23H17z" fill="#ffffff"/><path d="M22 27a10 11 0 0 1 20 0" fill="none" stroke="#ffffff" stroke-width="5"/></svg>`;

describe('An icon that Kriya makes: the page', { skip: needsChromium }, () => {
  let f: Awaited<ReturnType<typeof fakeNewApp>>;
  let b: Browser;
  const errors: string[] = [];
  before(async () => {
    f = await fakeNewApp({ home: tmpDir('newapp-icon-page') });
    b = await launchChromium();
  });
  after(async () => {
    await b?.close();
    f?.close();
  });
  const desk = async (viewport = { width: 1280, height: 800 }, theme = 'light') => {
    const p = await b.newPage({ viewport, reducedMotion: 'reduce' });
    p.setDefaultTimeout(8000);
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('console', (m) => m.type() === 'error' && !/status of (4|5)\d\d/.test(m.text()) && errors.push(m.text()));
    await p.goto(`${f.url}/?theme=${theme}`);
    await p.waitForFunction('window.deskReady');
    return p;
  };
  const shot = async (p: Page, name: string) => void (SHOTS && (await p.screenshot({ path: path.join(SHOTS, `${name}.png`) })));
  const form = async (p: Page) => {
    const v = p.viewportSize()!;
    await p.mouse.click(v.width - 60, v.height - 120, { button: 'right' });
    await p.getByRole('button', { name: 'Add New App' }).click();
    await p.getByRole('button', { name: /Kriya desktop app/ }).click();
    await p.getByLabel('What should it do?').fill('A list for each order.');
  };
  const make = (p: Page) => p.getByRole('button', { name: 'Let Kriya make one' });
  const src = (p: Page, name: string) => p.locator('.ico', { hasText: name }).locator('img').getAttribute('src');
  const named = (p: Page, name: string) => p.evaluate(async (n) => (await import('/ui/universe/icons.js' as any)).iconSrc(n), name);
  const state = (p: Page, name: string, s: string) => p.locator(`.ico[data-state="${s}"]`, { hasText: name }).waitFor();
  const isPng = (p: Page, name: string, not = '') => p.waitForFunction(([n, was]) => {
    const s = [...document.querySelectorAll('.ico')].find((e) => e.textContent!.includes(n!))?.querySelector('img')?.getAttribute('src') ?? '';
    return s.startsWith('data:image/png') && s !== was;
  }, [name, not]);
  const change = (p: Page, id: string) => p.evaluate(async (i) => (await import('/ui/universe/newapp/newapp.js' as any)).changeIcon((window as any).desk, `newapp:${i}`), id);
  const idOf = async (name: string) => (await f.call('list')).apps.find((a: any) => a.name === name).id as string;
  const draw = (svg: string) => fs.writeFileSync(path.join(f.job.last().a.folder, 'icon.svg'), svg);

  test('a ready-made one is chosen first; Kriya’s own with one press, also from the keyboard; the choice is kept with the draft', async () => {
    const p = await desk();
    await form(p);
    assert.equal(await make(p).getAttribute('aria-pressed'), 'false');
    assert.equal(await p.locator('[data-glyph][aria-pressed="true"]').count(), 1);
    await shot(p, 'icon-form-light');
    await make(p).focus();
    await p.keyboard.press('Space');
    assert.equal(await make(p).getAttribute('aria-pressed'), 'true');
    assert.equal(await p.locator('.na-pick [aria-pressed="true"]').count(), 0, 'one choice, not two');
    assert.equal(await p.locator('.na-look img').getAttribute('src'), await named(p, 'making'));
    await shot(p, 'icon-form-make-light');
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => !document.querySelector('dialog')); // every one: a replaced step may still be there
    await form(p);
    assert.equal(await make(p).getAttribute('aria-pressed'), 'true', 'the form was closed: still chosen');
    await p.getByRole('button', { name: 'Star' }).click();
    assert.equal(await make(p).getAttribute('aria-pressed'), 'false');
    assert.equal(await p.locator('.na-look img').getAttribute('src'), await p.getByRole('button', { name: 'Star' }).locator('img').getAttribute('src'));
    await p.close();
  });
  test('while it is built a neutral picture that fills up; then the drawing, as a plain picture; also after a reload', async () => {
    const p = await desk();
    await form(p);
    await make(p).click();
    await p.getByLabel('Name', { exact: true }).fill('Order basket');
    await p.getByRole('button', { name: 'Build it' }).click();
    await state(p, 'Order basket', 'building');
    assert.equal(await src(p, 'Order basket'), await named(p, 'making'));
    f.job.say('2/4 The first screen works');
    await p.waitForFunction(() => [...document.querySelectorAll('.ico progress')].some((e) => (e as HTMLProgressElement).value > 0.4));
    await shot(p, 'icon-building-light');
    f.job.good();
    draw(drawing('#C2371B'));
    f.job.end('done');
    await state(p, 'Order basket', 'ready');
    await isPng(p, 'Order basket');
    assert.equal(await p.locator('.ico', { hasText: 'Order basket' }).locator('svg, iframe, object, embed').count(), 0, 'never the drawing’s own markup');
    await p.reload();
    await p.waitForFunction('window.deskReady');
    await isPng(p, 'Order basket');
    await p.close();
  });
  test('later: another one with a wish; meanwhile the old one stays; then back to a ready-made one, from the keyboard', async () => {
    const p = await desk({ width: 1280, height: 800 }, 'dark');
    const id = await idOf('Order basket');
    await isPng(p, 'Order basket');
    const old = (await src(p, 'Order basket'))!;
    await change(p, id);
    await p.getByRole('heading', { name: 'Icon of Order basket' }).waitFor();
    assert.equal(await p.locator('.na-look img').getAttribute('src'), old, 'the one it has');
    await p.getByLabel('What should it show?').fill('A blue basket');
    await shot(p, 'icon-change-dark');
    await p.keyboard.press('Enter');
    await p.locator('.ico', { hasText: 'Gets a new icon' }).waitFor();
    assert.equal(await src(p, 'Order basket'), old);
    assert.match(f.job.last().a.task, /A blue basket/);
    await change(p, id);
    await p.getByText('Kriya is drawing a new icon.').waitFor();
    draw(drawing('#2030C0'));
    f.job.end('done');
    await p.waitForFunction(() => !document.querySelector('dialog')); // every one: a replaced step may still be there
    await isPng(p, 'Order basket', old);
    assert.match((await p.locator('#toast').textContent())!, /has its new icon/);
    await change(p, id);
    await p.getByRole('button', { name: 'Leaf' }).focus();
    await p.keyboard.press('Enter');
    assert.equal(await p.getByLabel('What should it show?').isVisible(), false);
    await p.getByRole('button', { name: 'Use this icon' }).click();
    await p.waitForFunction(() => !document.querySelector('dialog')); // every one: a replaced step may still be there
    assert.match((await src(p, 'Order basket'))!, /^data:image\/svg\+xml/);
    await p.close();
  });
  test('a harmful drawing: the app opens all the same, with a ready-made icon, and it is said', async () => {
    const p = await desk();
    await form(p);
    await make(p).click();
    await p.getByLabel('Name', { exact: true }).fill('Harmful');
    await p.getByRole('button', { name: 'Build it' }).click();
    await state(p, 'Harmful', 'building');
    f.job.good();
    draw(drawing('#C2371B').replace('<path', '<image href="https://example.com/x.png"/><path'));
    f.job.end('done');
    await state(p, 'Harmful', 'ready');
    assert.equal(await src(p, 'Harmful'), await named(p, 'new:check:leaf'));
    assert.match((await p.locator('#toast').textContent())!, /Harmful.*may not have\. It has a ready-made icon\./);
    await change(p, await idOf('Harmful'));
    await p.locator('.na-note', { hasText: 'may not have' }).waitFor();
    await p.close();
  });
  test('on a phone: it fits, in the dark too, and the choice is large enough for a finger', async () => {
    const p = await desk({ width: 390, height: 844 }, 'dark');
    await form(p);
    await make(p).click();
    assert.ok((await make(p).boundingBox())!.height >= 44);
    assert.ok(await p.evaluate(() => [...document.querySelectorAll('dialog, .na')].every((e) => e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().right <= innerWidth + 1)));
    await make(p).scrollIntoViewIfNeeded();
    await shot(p, 'icon-form-phone-dark');
    await p.close();
  });
  test('no page error happened', () => assert.deepEqual(errors, []));
});
