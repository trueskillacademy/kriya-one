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
  const say = (p: Page, id: string, re: RegExp) => p.waitForFunction(([i, s]) => new RegExp(s!).test((document.getElementById(i!) ?? document.getElementById('start')!.shadowRoot!.getElementById(i!))!.textContent!), [id, re.source] as const, { timeout: 8000 });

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

  test('touching the choice or “Change” ends the countdown; a gone model and a first time wait', async () => {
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

  // The stand-in server fills no template: for pictures Kriya's colours are put in here.
  const colour = (p: Page) => p.evaluate((c) => {
    document.head.insertAdjacentHTML('beforeend', c);
    for (const n of [...document.body.childNodes]) if (n.nodeType === 3 && /{{/.test(n.nodeValue!)) n.remove();
    (document.querySelector('.mark') as HTMLElement).style.visibility = 'hidden';
  }, `<style>${fs.readFileSync(path.resolve(import.meta.dirname, '..', 'brands/neutral/tokens.css'), 'utf8')}</style>`);

  test('pictures: the start screen, counting and choosing', { skip: process.env.SCREENSHOT_DIR ? false : 'SCREENSHOT_DIR' }, async () => {
    await go('idle');
    await fetch(`${base}/api/companion/start`, { method: 'POST', body: JSON.stringify({ model: 'claude/sonnet', effort: 'medium' }) }); // a last choice: it counts
    for (const scheme of ['light', 'dark'] as const) for (const [name, width] of [['desktop', 382], ['phone', 320]] as const) {
      const p = await open('notready');
      await colour(p);
      await p.setViewportSize({ width, height: 600 });
      await p.emulateMedia({ colorScheme: scheme });
      await say(p, 's-line', /Starting in/);
      await p.screenshot({ path: `${process.env.SCREENSHOT_DIR}/companion-${name}-${scheme}-counting.png` });
      await p.click('#b-engine');
      await p.screenshot({ path: `${process.env.SCREENSHOT_DIR}/companion-${name}-${scheme}-choosing.png` });
      await p.context().close();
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

  test('in the desktop app a the OS view that is only hidden does not keep Companion from listening', async () => {
    await go('idle');
    assert.equal((await fetch(`${base}/api/companion/start`, { method: 'POST', body: JSON.stringify({ model: 'claude/sonnet', effort: 'medium' }) })).status, 200);
    await go('notready');
    const ctx = await browser.newContext({ permissions: ['microphone'], viewport: { width: 382, height: 600 } });
    // The desk's page stays loaded behind the main window; whatever it holds in the browser, the shell says who listens.
    const desk = await ctx.newPage();
    await desk.goto(`${base}/ui/companion/companion.css`);
    await desk.evaluate(() => new Promise<void>((r) => void navigator.locks.request('kriya-companion', () => (r(), new Promise(() => {})))));
    const p = await ctx.newPage();
    await p.addInitScript(() => {
      (window as any).kriyaCompanion = { onEvent() {}, call: async (n: string) => (n === 'info' ? { floating: true, shortcut: true, platform: 'linux', hold: null, away: null } : undefined) };
    });
    await p.goto(`${base}/companion`);
    await live(p);
    await ctx.close();
  });

  test('nothing is spoken, whatever the panel’s “Spoken replies” says: a result is text and stays, and the ear stays open', async () => {
    const p = await open('idle');
    const spoken: string[] = [];
    p.on('request', (r) => r.url().includes('/api/voice/tts') && spoken.push(r.url()));
    await p.evaluate(() => localStorage.setItem('upa.speak', '1'));
    await p.waitForSelector('[data-do="start"]');
    await p.waitForTimeout(450);
    await p.click('[data-do="start"]');
    await say(p, 'ear-title', /Listening/);
    await go('result');
    await say(p, 'work-title', /the total is 2,450/);
    await go('asking-send');
    await say(p, 'work-title', /Send the mail/);
    assert.equal(await p.getAttribute('#work', 'data-asks'), '');
    // AP1: Deny, and not right beside the yes.
    const [yes, no] = [(await p.locator('[data-do="yes"]').boundingBox())!, (await p.locator('[data-do="no"]').boundingBox())!];
    assert.equal(await p.textContent('[data-do="no"]'), 'Deny');
    assert.ok(no.x - yes.x - yes.width >= 20 || no.y >= yes.y + yes.height, JSON.stringify([yes, no]));
    if (process.env.DENY_SHOTS) {
      await colour(p);
      for (const colorScheme of ['light', 'dark'] as const) await p.emulateMedia({ colorScheme }), await p.waitForTimeout(250), await p.screenshot({ path: `${process.env.DENY_SHOTS}/companion-question-${colorScheme}.png` });
    }
    await go('result');
    await p.waitForTimeout(1500);
    assert.match((await p.textContent('#work-title'))!, /the total is 2,450/);
    assert.equal(await p.getAttribute('#work', 'data-asks'), null);
    assert.match((await p.textContent('#ear-title'))!, /Listening/);
    assert.deepEqual(spoken, []);
    await p.context().close();
  });

  // A microphone of our own: a tone, or a quiet room, from the moment it is opened (webaudio, as in the pre-roll test).
  const TONE = (segs: [number, number][]) => {
    navigator.mediaDevices.getUserMedia = async () => {
      const ac = new AudioContext();
      await ac.resume();
      const [osc, gain, dest] = [ac.createOscillator(), ac.createGain(), ac.createMediaStreamDestination()];
      osc.frequency.value = 300;
      osc.connect(gain).connect(dest);
      (window as any).__say = (list: [number, number][]) => {
        let t = ac.currentTime + 0.02;
        for (const [amp, secs] of list) (gain.gain.setValueAtTime(Math.max(amp, 0.001), t), (t += secs));
        gain.gain.setValueAtTime(0.001, t);
      };
      gain.gain.value = 0.001;
      osc.start();
      (window as any).__say(segs);
      return dest.stream;
    };
  };
  /** Companion, started; `segs` is heard as soon as its microphone is open. What it sends to speech-to-text: loud runs. */
  async function hear(segs: [number, number][], answer: (n: number) => string = () => 'open my notes') {
    await go('idle');
    calls.length = 0;
    const ctx = await browser.newContext({ permissions: ['microphone'], viewport: { width: 382, height: 600 } });
    await ctx.addInitScript(TONE, segs);
    const takes: { type: string; secs: number; runs: { at: number; len: number }[] }[] = [];
    await ctx.route('**/api/voice/status', (r) => r.fulfill({ json: { engine: 'native', asr: true, tts: true } }));
    await ctx.route('**/api/voice/transcribe', async (r) => {
      const wav = r.request().postDataBuffer()!;
      const x = new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + wav.length - ((wav.length - 44) % 2)));
      const runs: { at: number; len: number }[] = [];
      for (let i = 0, on = -1; i <= x.length; i += 160) {
        const loud = i + 160 <= x.length && x.subarray(i, i + 160).some((v) => Math.abs(v) > 1500);
        if (loud && on < 0) on = i;
        if (loud || on < 0) continue;
        // Chromium itself puts one 10 ms hole of silence into a sound made in one AudioContext and heard in another (seen
        // without any of Kriya's code). A word stays one word then; a cut one is still too short.
        const last = runs.at(-1);
        if (last && on / 16000 - last.at - last.len < 0.02) last.len = i / 16000 - last.at;
        else runs.push({ at: on / 16000, len: (i - on) / 16000 });
        on = -1;
      }
      const whole = await p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state !== 'rec');
      if (whole) takes.push({ type: r.request().headers()['content-type']!, secs: x.length / 16000, runs });
      await r.fulfill({ json: { text: whole ? answer(takes.length) : '' } });
    });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(String(e)));
    p.on('request', (r) => r.method() === 'POST' && r.url().includes('/api/companion/') && calls.push([r.url().split('/').at(-1)!, r.postDataJSON()]));
    await p.goto(`${base}/companion`);
    await p.waitForSelector('[data-do="start"]');
    await p.waitForTimeout(450);
    await p.click('[data-do="start"]');
    return { p, takes };
  }

  test('a loud steady room behind a microphone that opens with silence: no take; Re-calibrate; then a sentence ends by itself', { timeout: 60_000 }, async () => {
    const { p, takes } = await hear([[0.001, 0.3], [0.02, 60]]);
    const mic = () => p.evaluate(async () => { const v = await import('/ui/voice.js' as any); return { ...v.handsFreeState(), voice: v.voice.state }; });
    await until(async () => (await mic()).phase === 'listening', 'measured');
    assert.ok((await mic()).thresholdDb > -40, JSON.stringify(await mic()));
    for (let i = 0; i < 15; i++, await p.waitForTimeout(100)) assert.equal((await mic()).voice, 'idle');
    await p.evaluate(() => (window as any).__say([[0.08, 60]]));
    await until(async () => (await mic()).voice === 'rec', 'the room got louder than the threshold');
    await p.click('#b-recal');
    await say(p, 'ear-title', /Calibrating/);
    await until(async () => (await mic()).phase === 'listening', 'measured again');
    for (let i = 0; i < 10; i++, await p.waitForTimeout(100)) assert.equal((await mic()).voice, 'idle');
    assert.equal(takes.length, 0, 'the noise went to nobody');
    await p.evaluate(() => (window as any).__say([[0.9, 1.5], [0.08, 30]]));
    await until(async () => takes.length > 0, 'the sentence');
    await p.context().close();
  });

  test('someone who talks right after Start is heard from the first word, and a softer sentence later too', { timeout: 60_000 }, async () => {
    const { p, takes } = await hear([[0.001, 0.15], [0.3, 0.25], [0.001, 0.2], [0.3, 1.8]]);
    await until(async () => takes.length > 0, 'the first sentence');
    const { runs, type } = takes[0]!;
    assert.match(type, /wav/, 'the format the built-in speech-to-text takes, from the first sentence on');
    assert.equal(runs.length, 2, JSON.stringify(runs));
    assert.ok(Math.abs(runs[0]!.len - 0.25) < 0.05, `the first word is whole: ${JSON.stringify(runs)}`);
    assert.ok(runs[1]!.len > 1.7, JSON.stringify(runs));
    await until(async () => (await p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state)) === 'idle', 'idle again');
    await p.waitForTimeout(2200); // the room, measured again by itself
    await p.evaluate(() => (window as any).__say([[0.06, 1.5]]));
    await until(async () => takes.length > 1, 'the softer sentence');
    assert.ok(takes[1]!.runs.at(-1)!.len > 1.4, JSON.stringify(takes[1]));
    await p.context().close();
  });

  test('speech-to-text gives no text: asked again with a closer cut; still none, and the window says so', { timeout: 60_000 }, async () => {
    const { p, takes } = await hear([[0.001, 2.5], [0.3, 0.5]], (n) => (n === 2 ? 'Stop.' : ''));
    await until(async () => calls.some((c) => c[0] === 'stop'), 'the word that came back only the second time');
    const long = (t: (typeof takes)[0]) => t.secs;
    assert.equal(takes.length, 2);
    assert.ok(long(takes[1]!) < long(takes[0]!) - 0.5, JSON.stringify(takes));
    assert.ok(takes[1]!.runs[0]!.len > 0.45, 'the word itself is whole');
    await p.waitForTimeout(800);
    calls.length = 0;
    await p.evaluate(() => (window as any).__say([[0.3, 0.5]]));
    await until(async () => takes.length >= 5, 'two more tries');
    await say(p, 'heard', /couldn’t make out the words. Say it again/);
    assert.deepEqual(calls, [], 'nothing was sent on');
    await p.waitForTimeout(700);
    assert.equal(takes.length, 5, 'and no more than two');
    assert.match((await p.textContent('#ear-title'))!, /Listening/);
    await p.context().close();
  });

  test('a word as short as “Stop.” is sent after the pause, not kept until something else is said', { timeout: 60_000 }, async () => {
    const { p, takes } = await hear([[0.001, 2.5], [0.3, 0.26]], () => 'Stop.');
    await until(async () => calls.some((c) => c[0] === 'stop'), 'the short word', 9000);
    assert.equal(takes.length, 1);
    await p.context().close();
  });

  test('another window of Kriya: deaf only while it really sounds, not while its voice is still being made', async () => {
    const { p, takes } = await hear([[0.001, 0.1]]);
    await say(p, 'ear-title', /Listening/);
    await p.waitForTimeout(600);
    const claim = (o: object) => p.evaluate((m) => new BroadcastChannel('upa-voice').postMessage({ tab: 'other', ...m }), o);
    await claim({ on: true, sound: false });
    await p.waitForTimeout(100);
    await p.evaluate(() => (window as any).__say([[0.3, 1]]));
    await until(async () => takes.length === 1, 'heard while the other window only waits');
    await until(async () => (await p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state)) === 'idle', 'idle again');
    await claim({ on: true, sound: true });
    await p.waitForTimeout(100);
    await p.evaluate(() => (window as any).__say([[0.3, 1]]));
    await p.waitForTimeout(3200);
    assert.equal(takes.length, 1, 'Kriya’s own voice is not a request');
    await claim({ on: false });
    await p.waitForTimeout(500);
    await p.evaluate(() => (window as any).__say([[0.3, 1]]));
    await until(async () => takes.length === 2, 'heard again after it');
    await p.context().close();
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
