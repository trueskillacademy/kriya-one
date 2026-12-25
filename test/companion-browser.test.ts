import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { Browser, Page } from 'playwright-core';
import { launchChromium } from './fixtures.ts';

// COMPANION1: Companion's page (web/companion/) in Chromium with a made-up microphone, against the dev-only fake of its
// server (test/companion-fake.mjs; COMPANION_FAKE names another copy). The countdown and what stops it, the microphone
// really off until Start and at Mute, approvals only by a click that is the user's, Stop, and closing with work running.

const FAKE = process.env.COMPANION_FAKE || path.join(import.meta.dirname, 'companion-fake.mjs');

describe('COMPANION1 Companion’s page', { skip: fs.existsSync(FAKE) ? false : 'no test/companion-fake.mjs here' }, () => {
  let browser: Browser;
  let server: any;
  let base = '';
  const calls: [string, any][] = [];
  const errors: string[] = [];
  before(async () => {
    process.env.COMPANION_WEB ||= path.resolve(import.meta.dirname, '..', 'web');
    server = (await import(pathToFileURL(FAKE).href)).fake({ stepMs: 60_000 });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${server.address().port}`;
    browser = await launchChromium({ mic: true });
  });
  after(async () => {
    await browser?.close().catch(() => {});
    server?.closeAllConnections?.();
    server?.close();
  });
  const go = (state: string) => fetch(`${base}/fake/${state}`);
  async function open(state: string): Promise<Page> {
    await go(state);
    calls.length = 0;
    const ctx = await browser.newContext({ permissions: ['microphone'], viewport: { width: 382, height: 600 } });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(String(e)));
    p.on('request', (r) => r.method() === 'POST' && r.url().includes('/api/companion/') && calls.push([r.url().split('/').at(-1)!, r.postDataJSON()]));
    await p.goto(`${base}/companion`);
    return p;
  }
  const mic = (p: Page) => p.evaluate(async () => (await import('/ui/voice.js' as any)).micTrack()?.readyState ?? 'off');
  const say = (p: Page, id: string, re: RegExp) => p.waitForFunction(([i, s]) => new RegExp(s!).test(document.getElementById(i!)!.textContent!), [id, re.source] as const, { timeout: 8000 });

  // Asked from here: waitForFunction takes a promise as a yes, so an async check in the page would not wait at all.
  const until = async (f: () => Promise<boolean>, what: string, ms = 20_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (await f()) return;
    assert.fail(`never: ${what}`);
  };
  const live = (p: Page) => until(async () => (await mic(p)) === 'live', 'the microphone is open');

  test('it starts by itself after the countdown, with the microphone off until then; Mute stops it at the source', async () => {
    const p = await open('notready');
    await say(p, 's-line', /Starting in 3/);
    assert.equal(await mic(p), 'off');
    assert.deepEqual(calls, []);
    await say(p, 'ear-title', /Calibrating|Listening/);
    assert.equal(calls[0]![0], 'start');
    await live(p);
    await go('working');
    await p.click('#b-mute');
    assert.equal(await mic(p), 'off');
    assert.equal(await p.textContent('#ear-title'), 'Muted');
    assert.ok(await p.isVisible('#b-stop'), 'the work goes on');
    assert.deepEqual(calls.map((c) => c[0]), ['start']);
    await p.click('#b-mute');
    await live(p);
    await p.context().close();
  });

  test('touching the choice or “Don’t start yet” ends the countdown; a gone model and a first time wait', async () => {
    const p = await open('notready');
    await say(p, 's-line', /Starting/);
    await p.click('#b-model');
    await p.keyboard.press('Escape');
    await p.waitForTimeout(3600);
    assert.deepEqual(calls, []);
    assert.equal(await mic(p), 'off');
    await p.context().close();
    for (const s of ['model-gone', 'first-time']) {
      const q = await open(s);
      await q.waitForSelector('[data-do="start"]');
      assert.doesNotMatch((await q.textContent('#s-line'))!, /Starting/);
      await q.context().close();
    }
  });

  test('one listener in a browser: a second Companion waits for the first, and Kriya’s panel is quiet meanwhile', async () => {
    await go('idle');
    // Started before, so that it starts by itself (the test above ends without a last choice).
    const started = await fetch(`${base}/api/companion/start`, { method: 'POST', body: JSON.stringify({ model: 'claude/sonnet', effort: 'medium' }) });
    assert.equal(started.status, 200, await started.text());
    const p = await open('notready');
    await live(p);
    // The panel's part of it (web/app/companion.js) in a tab of the same browser, opened after Companion.
    const panel = await p.context().newPage();
    await panel.goto(`${base}/ui/companion/companion.css`);
    const shown = (want: boolean) => until(async () => (await panel.evaluate(async () => (await import('/ui/onscreen.js' as any)).panelShown())) === want, `the panel is ${want ? 'back' : 'quiet'}`);
    await panel.evaluate(() => import('/ui/app/companion.js' as any));
    await shown(false);
    const q = await p.context().newPage();
    await q.goto(`${base}/companion`);
    await until(async () => /another window/.test((await q.textContent('#heard'))!), 'the second one says why it waits');
    await q.waitForTimeout(500);
    assert.equal(await mic(q), 'off');
    await p.close();
    await live(q);
    await shown(false);
    await q.close();
    await shown(true);
    await panel.context().close();
  });

  test('an approval: a script’s click decides nothing, the user’s does; closing with work running asks first', async () => {
    const p = await open('idle');
    await p.waitForSelector('[data-do="start"]');
    await p.waitForTimeout(450); // a button that has just appeared takes no click yet
    await p.click('[data-do="start"]');
    await say(p, 'ear-title', /Calibrating|Listening/);
    await go('asking-delete');
    const yes = p.locator('[data-do="yes"]');
    await yes.waitFor();
    await p.waitForTimeout(450);
    await yes.evaluate((b: HTMLElement) => b.click());
    assert.ok(!calls.some((c) => c[0] === 'answer'));
    await yes.click();
    await say(p, 'cmp', /Stop work/);
    const a = calls.find((c) => c[0] === 'answer')![1];
    assert.deepEqual([a.yes, a.via], [true, 'click']);
    await go('working');
    await p.waitForSelector('#b-stop');
    await p.click('#b-close');
    assert.equal(await mic(p), 'off');
    await say(p, 'acts', /Finish, then close/);
    assert.ok(!calls.some((c) => c[0] === 'close'));
    await p.context().close();
    assert.deepEqual(errors, []);
  });

  test('the set-up for the apps: by the user’s click only, with its progress; it fails in words; the Mac’s permission; ready', async () => {
    const p = await open('setup-fails');
    const posts: string[] = [];
    p.on('request', (r) => r.method() === 'POST' && r.url().includes('/api/one/') && posts.push(new URL(r.url()).pathname));
    await fetch(`${base}/api/companion/start`, { method: 'POST', body: JSON.stringify({ model: 'claude/sonnet', effort: 'medium' }) });
    await p.reload();
    await say(p, 'work-title', /set that up once/);
    assert.match((await p.textContent('#work-sub'))!, /work on files/);
    assert.deepEqual(posts, [], 'nothing is downloaded before the click');
    const click = async (d: string) => (await p.locator(`[data-do="${d}"]`).waitFor(), await p.waitForTimeout(450), p.click(`[data-do="${d}"]`));
    await click('desktop-setup');
    await say(p, 'work-title', /Getting the program/);
    await say(p, 'work-title', /didn’t work/);
    assert.match((await p.textContent('#work-sub'))!, /reach the internet/);
    await click('desktop-setup');
    await say(p, 'work-title', /allow “node”/);
    await click('desktop-check');
    await say(p, 'heard', /I can use your apps now/);
    assert.equal(await p.isVisible('#work'), false);
    assert.deepEqual(posts, ['/api/one/desktop-beta', '/api/one/desktop-beta', '/api/one/desktop-beta/check']);
    await p.context().close();
    assert.deepEqual(errors, []);
  });
});
