import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { tmpDir } from './harness.ts';
import { fakeNewApp } from './osnewapp-fake.ts';

// The AI line on the form of "Add New App" (web/universe/newapp/ai.js): what it says, the pickers behind it, by mouse and by
// keyboard, and that what it shows is what the worker gets. NEWAPP_SHOTS=<folder> keeps pictures.

const SHOTS = process.env.NEWAPP_SHOTS;
const WIDE = { width: 1280, height: 860 };
const PHONE = { width: 390, height: 844 };

describe('Add New App: which AI, on the form', { skip: needsChromium }, () => {
  let f: Awaited<ReturnType<typeof fakeNewApp>>;
  let b: Browser;
  const errors: string[] = [];
  before(async () => {
    f = await fakeNewApp({ home: tmpDir('newapp-ai-page') });
    b = await launchChromium();
  });
  after(async () => {
    await b?.close();
    f?.close();
  });
  const form = async (viewport = WIDE, theme = 'light', kind = 'desk') => {
    const p = await b.newPage({ viewport, reducedMotion: 'reduce' });
    p.setDefaultTimeout(8000);
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(`${f.url}/?theme=${theme}`);
    await p.waitForFunction('window.deskReady');
    await p.evaluate(async () => (await import('/ui/universe/newapp/newapp.js' as any)).openNewApp((window as any).desk));
    await p.click(`[data-kind=${kind}]`);
    await p.locator('.na-ai .now', { hasText: '·' }).waitFor();
    return p;
  };
  const line = (p: Page) => p.locator('.na-ai .now').innerText();
  const shot = async (p: Page, name: string) => void (SHOTS && (await p.screenshot({ path: path.join(SHOTS, `${name}.png`) })));
  const fill = async (p: Page, name: string) => {
    await p.getByLabel('What should it do?').fill('A list of names.');
    await p.getByLabel('Name', { exact: true }).fill(name);
  };
  const build = async (p: Page, name: string) => {
    const n = f.jobs.length;
    await p.getByRole('button', { name: 'Build it' }).click();
    await p.locator('.ico', { hasText: name }).waitFor();
    for (const t = Date.now(); Date.now() - t < 5000 && f.jobs.length === n; ) await p.waitForTimeout(20);
    const { harness, model, effort } = f.job.last().a;
    return [harness, model, effort];
  };

  test('one closed line says the usual AI; opened, another engine, model and effort; the worker gets them, and the next form begins with them', async () => {
    const p = await form();
    assert.equal(await line(p), 'Claude Code · Sonnet 5.6 · Medium effort');
    assert.equal(await p.locator('.na-ai kriya-start').isVisible(), false, 'closed at first');
    await shot(p, 'ai-closed-light');
    await p.locator('.na-ai summary').click();
    const k = p.locator('.na-ai kriya-start');
    assert.equal(await k.getByRole('button').count(), 0, 'no Start and no countdown of its own');
    assert.equal(await k.getByRole('checkbox').count(), 0);
    await k.locator('#b-engine').click();
    await shot(p, 'ai-open-light');
    const off = k.getByRole('option', { name: /OpenAI Codex/ });
    assert.equal(await off.getAttribute('aria-disabled'), 'true');
    assert.match(await off.innerText(), /not signed in/);
    await off.click({ force: true });
    assert.match(await line(p), /^Claude Code/, 'one that is not ready can’t be taken');
    await k.getByRole('option', { name: /Antigravity/ }).click();
    await k.locator('#b-model').click();
    await k.getByRole('option', { name: 'Gemini 3.8 Pro' }).click();
    await k.locator('#b-effort').click();
    await k.getByRole('option', { name: 'High' }).click();
    assert.equal(await line(p), 'Google Antigravity · Gemini 3.8 Pro · High effort');
    await fill(p, 'By Gemini');
    assert.deepEqual(await build(p, 'By Gemini'), ['agy', 'gemini-3.8-pro', 'high']);
    await p.locator('.ico', { hasText: 'By Gemini' }).click();
    await p.getByText('Built by Google Antigravity · Gemini 3.8 Pro · high effort').waitFor();
    await p.getByRole('button', { name: 'Stop' }).click();
    await p.close();
    const q = await form();
    assert.equal(await line(q), 'Google Antigravity · Gemini 3.8 Pro · High effort');
    await q.close();
  });

  test('by the keyboard alone; Esc closes the list and not the form', async () => {
    const p = await form(WIDE, 'dark');
    await p.locator('.na-ai summary').focus();
    await p.keyboard.press('Enter');
    await p.keyboard.press('Tab');
    await p.keyboard.press('ArrowDown');
    await shot(p, 'ai-open-dark');
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('dialog[open]').count(), 1);
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('Home');
    await p.keyboard.press('Enter');
    assert.match(await line(p), /^Claude Code · Opus 5\.6 \(default\) · High effort/);
    await fill(p, 'By keys');
    assert.deepEqual(await build(p, 'By keys'), ['claude', 'opus', 'high']);
    await p.close();
  });

  test('not ready any more: the failed app says so, opens the choice, and another one builds it', async () => {
    const p = await form();
    await p.locator('.na-ai summary').click();
    await p.locator('#b-engine').click();
    await p.getByRole('option', { name: /Antigravity/ }).click();
    await fill(p, 'Left alone');
    await build(p, 'Left alone');
    f.engines.find((e) => e.id === 'agy')!.signedIn = false;
    f.job.end('failed', 'It stopped in the middle.');
    const icon = p.locator('.ico', { hasText: 'Left alone' });
    await p.locator('.ico[data-state=failed]', { hasText: 'Left alone' }).waitFor();
    await icon.click();
    await p.locator('.na-ai-why', { hasText: 'Google Antigravity is not signed in' }).waitFor();
    assert.match(await line(p), /^Claude Code/);
    assert.ok(await p.locator('.na-ai kriya-start').isVisible(), 'it is open: the person sees that it is another one');
    await shot(p, 'ai-gone-light');
    const n = f.jobs.length;
    await p.getByRole('button', { name: 'Try again' }).click();
    for (const t = Date.now(); Date.now() - t < 5000 && f.jobs.length === n; ) await p.waitForTimeout(20);
    assert.equal(f.job.last().a.harness, 'claude');
    f.engines.find((e) => e.id === 'agy')!.signedIn = true;
    await p.close();
  });

  test('no AI is ready: said on the form, nothing is sent', async () => {
    const was = f.engines.map((e) => e.signedIn);
    f.engines.forEach((e) => (e.signedIn = false));
    try {
      const p = await b.newPage({ viewport: WIDE });
      await p.goto(f.url);
      await p.waitForFunction('window.deskReady');
      await p.evaluate(async () => (await import('/ui/universe/newapp/newapp.js' as any)).openNewApp((window as any).desk));
      await p.click('[data-kind=desk]');
      await p.getByText('None is ready').waitFor();
      await p.getByText(/Claude Code: Claude Code is not signed in/).waitFor();
      await fill(p, 'Nobody');
      const n = (await f.call('list')).apps.length;
      await p.getByRole('button', { name: 'Build it' }).click();
      await p.getByText(/No AI is ready to build it/).waitFor();
      assert.equal((await f.call('list')).apps.length, n);
      await p.close();
    } finally {
      f.engines.forEach((e, i) => (e.signedIn = was[i]));
    }
  });

  test('phone: it fits, and its fields are large enough for a finger', async () => {
    const p = await form(PHONE, 'light');
    await p.locator('.na-ai summary').click();
    for (const s of ['.na-ai summary', '#b-engine', '#b-model', '#b-effort']) assert.ok((await p.locator(s).boundingBox())!.height >= 44, s);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('dialog')!.scrollWidth <= document.querySelector('dialog')!.clientWidth));
    await p.locator('.na-ai').scrollIntoViewIfNeeded();
    await shot(p, 'ai-open-phone');
    await p.close();
    assert.deepEqual(errors, []);
  });
});
