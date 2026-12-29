import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { needsChromium } from './fixtures.ts';
import { MIC } from './oshandsfree-cases.ts';
import { kriyaOne } from './universe-one.ts';

// Speaking into the form of "Add New App" inside the whole OS view: one listener at a time. Hands-free is quiet meanwhile and
// comes back, the words go into the box and never to Kriya, and whoever else needs the microphone gets it.

describe('Add New App: speaking, beside Kriya’s own listening', { skip: needsChromium }, () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let p: Page;
  const sent: string[] = [];
  let words = 'stop everything';
  before(async () => {
    k = await kriyaOne({ testApps: false });
    await k.ctx.addInitScript(MIC);
    // The desktop app's side of the page: who else uses the microphone.
    await k.ctx.addInitScript(() => {
      const fs: ((m: object) => void)[] = [];
      const calls: string[] = ((window as any).__shell = []);
      (window as any).__tell = (m: object) => fs.forEach((f) => f(m));
      if (new URLSearchParams(location.search).has('shell')) (window as any).kriyaUniverse = { onEvent: (f: never) => fs.push(f), call: async (c: string) => (calls.push(c), c === 'info' ? { shown: true } : null) };
    });
    await k.ctx.route('**/api/voice/status**', (r) => r.fulfill({ json: { engine: 'native', asr: true, tts: true } }));
    await k.ctx.route('**/api/voice/tts**', (r) => r.fulfill({ status: 500, body: '' }));
    await k.ctx.route('**/api/voice/transcribe**', (r) => r.fulfill({ json: { text: words } }));
    await k.ctx.route('**/api/universe/say', (r) => (sent.push(r.request().postDataJSON().text), r.fulfill({ json: { ok: true } })));
    await k.ctx.route('**/api/universe/stop', (r) => (sent.push('STOP'), r.fulfill({ json: { stopped: true } })));
  });
  after(async () => void (await k?.close()));
  const mic = () => p.evaluate(async () => { const v = await import('/ui/voice.js' as any); return { ...v.handsFreeState(), voice: v.voice.state as string, kind: v.voice.target?.kind as string }; });
  const until = async (f: () => unknown, what: string, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end; await p.waitForTimeout(40)) if (await f()) return;
    assert.fail(`never: ${what}. ${JSON.stringify(await mic())} said: ${await p.locator('.na-said').textContent().catch(() => '')}`);
  };
  const open = async (at = '') => {
    p = await k.ctx.newPage();
    p.on('pageerror', (e) => k.errors.push(e.message));
    await p.goto(`${k.base}/universe${at}`);
    await p.locator('#kriya textarea').first().waitFor();
  };
  const form = async () => {
    await p.evaluate(async () => {
      const { talkNow } = await import('/ui/universe/kriya/talknow.js' as any);
      (window as any).__talk = talkNow();
    });
    await p.mouse.click(300, 500, { button: 'right' });
    await p.getByRole('menuitem', { name: 'Add New App' }).click();
    await p.click('[data-kind=desk]');
    await p.locator('.na-speak:not([hidden])').waitFor();
  };
  const talk = <T>(f: string) => p.evaluate(`(${f})(window.__talk)`) as Promise<T>;
  const hands = () => p.evaluate(async () => {
    const { talkNow } = await import('/ui/universe/kriya/talknow.js' as any);
    talkNow().setWay('hands');
  });
  const speak = () => p.locator('.na-speak').click();
  const listens = async () => {
    await p.locator('.na-said', { hasText: 'Listening. Pauses' }).waitFor();
    await until(async () => (await mic()).phase === 'listening', 'the box listens');
  };
  const say = () => p.evaluate(() => (window as any).__say());
  const open1 = () => p.evaluate(() => ((window as any).__mics ?? []).filter((t: MediaStreamTrack) => t.readyState === 'live').length);
  const box = () => p.locator('#na-want').inputValue();

  test('hands-free is quiet meanwhile; “stop everything” is only words; after Stop it listens again', async () => {
    await open();
    await hands();
    await until(async () => (await mic()).phase === 'listening', 'hands-free listens');
    await form();
    await speak();
    await listens();
    assert.equal(await open1(), 1, 'one microphone');
    assert.match(await talk<string>('(t) => t.L.app'), /description of your new app/);
    await say();
    await until(async () => (await box()) === 'stop everything', 'in the box');
    assert.deepEqual(sent, [], 'nothing went to Kriya');
    await speak(); // Stop
    await until(async () => (await mic()).phase === 'listening' && !(await talk('(t) => t.L.app')), 'hands-free is back');
    assert.equal(await open1(), 1);
    words = 'open my notes';
    await say();
    await until(() => sent.length === 1, 'the next sentence is Kriya’s again');
    assert.equal(sent[0], 'open my notes');
    assert.equal(await box(), 'stop everything', 'and not the box’s');
  });
  test('the form is closed while it listens: hands-free comes back; muted before, it stays muted', async () => {
    await speak();
    await listens();
    await p.keyboard.press('Escape');
    await p.keyboard.press('Escape');
    await p.locator('dialog[open]').waitFor({ state: 'detached' });
    await until(async () => (await mic()).phase === 'listening', 'hands-free is back');
    await p.evaluate(() => (window as any).__talk.mute(true));
    await form();
    await speak();
    await listens();
    await speak();
    await until(async () => (await open1()) === 0, 'the microphone is off');
    await p.waitForTimeout(500);
    assert.equal(await open1(), 0);
    await p.close();
  });
  test('a part that could not be written down is not offered in the chat, where Resend would send it to Kriya', async () => {
    await open();
    await form();
    await k.ctx.route('**/api/voice/transcribe**', (r) => r.fulfill({ status: 503, json: {} }));
    const n = sent.length;
    await speak();
    await listens();
    await say();
    await p.waitForTimeout(1500);
    await speak();
    await p.locator('.na-said', { hasText: 'could not be written down' }).waitFor();
    assert.equal(await p.evaluate(async () => (await import('/ui/voicefailed.js' as any)).failedCount()), 0);
    assert.equal(sent.length, n);
    await k.ctx.unroute('**/api/voice/transcribe**');
    await k.ctx.route('**/api/voice/transcribe**', (r) => r.fulfill({ json: { text: words } }));
    await p.close();
  });
  test('the desktop app: a meeting, dictation, a locked screen and Classic end it at once; it does not start under them', async () => {
    await open('?shell');
    await form();
    for (const [on, off, says] of [
      [{ type: 'hold', who: 'meeting' }, { type: 'hold', who: null }, 'Meeting Coach is using the microphone'],
      [{ type: 'hold', who: 'dictation' }, { type: 'hold', who: null }, 'You are dictating somewhere else'],
      [{ type: 'away', why: 'locked' }, { type: 'away', why: null }, 'when the screen was locked'],
      [{ type: 'shown', on: false }, { type: 'shown', on: true }, 'when you left this page'],
    ] as const) {
      await speak();
      await listens();
      await p.evaluate((m) => (window as any).__tell(m), on);
      assert.equal(await open1(), 0, `${says}: off at once`);
      await p.locator('.na-said', { hasText: says }).waitFor();
      await speak();
      await p.waitForTimeout(150);
      assert.equal(await open1(), 0, 'it does not start under it');
      await p.evaluate((m) => (window as any).__tell(m), off);
    }
    assert.ok((await p.evaluate(() => (window as any).__shell)).includes('mic-closed'));
    await p.close();
    assert.deepEqual(k.errors, []);
  });
});
