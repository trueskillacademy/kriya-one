import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { sleep, voiceKriya, type VoiceKriya } from './osvoice-one.ts';

// The rest of Classic's voice in the OS view: the beeps with their switches, how recordings are sent, voice-only mode, the UPA
// Desk's pause, and repeating what another device said. The choices are the ones Classic stores.

describe('beeps, voice-only mode, pause and repeat in the OS view', () => {
  let k: VoiceKriya;
  let p: Page;
  before(async () => {
    k = await voiceKriya();
    await k.ctx.addInitScript(() => {
      if (top !== window || !localStorage.getItem('test.desk')) return;
      const w = window as any;
      w.__ran = [];
      w.UPADesk = { run: async (a: string) => (w.__ran.push(a), { ok: true }), windowState: async () => null };
    });
  });
  after(async () => void (await k?.close()));
  const fresh = async (store: Record<string, string> = {}) => {
    for (const x of k.ctx.pages()) await x.close();
    const b = await k.ctx.newPage();
    await b.goto(`${k.base}/ui/icons.js`);
    await b.evaluate((s) => (localStorage.clear(), Object.entries(s).forEach(([n, v]) => localStorage.setItem(n, v))), store);
    await b.close();
    p = await k.os();
    k.said.length = 0;
  };
  beforeEach(() => fresh());
  const cues = (x = p) => x.evaluate(() => (window as any).__cues.slice() as string[]);
  const gear = async () => (await p.click('#kriya .k-gear'), p.locator('.kw-pop'));
  const stored = (n: string) => p.evaluate((x) => localStorage.getItem(x), n);
  const thinks = (n: number) => k.until(async () => (await cues()).filter((c) => c === 'thinking').length === n, `${n} × thinking`);

  test('a sentence: the listening beep, then “thinking” once when Kriya starts on it; nothing for typed ones until that is chosen', async () => {
    await k.talk(p, 'hello there');
    await k.until(() => k.said.length === 1, 'the answer');
    await sleep(600);
    await k.busy(p, true), await thinks(1), await k.busy(p, false), await k.busy(p, true);
    await sleep(300);
    assert.deepEqual(await cues(), ['listening', 'thinking']);
    await k.busy(p, false), await k.type(p, 'typed words'), await k.busy(p, true), await k.busy(p, false);
    await sleep(300);
    assert.equal((await cues()).length, 2, 'typed: quiet');
    const pop = await gear();
    await pop.locator('[data-fold="beeps"] summary').click();
    await pop.locator('[data-cue="typed"]').click();
    await p.keyboard.press('Escape');
    await k.type(p, 'typed once more'), await k.busy(p, true), await k.busy(p, false);
    await thinks(2);
    // Done at once by the page itself: nothing starts, so nothing says that it does, and nothing goes on ticking.
    await p.fill('#kriya textarea', 'open files'), await p.press('#kriya textarea', 'Enter');
    await p.locator('#win-files.front').waitFor();
    assert.equal(await p.evaluate(async () => (await import('/ui/turncues.js' as any)).sendPending()), false);
  });

  test('not taken by the server: the “not landed” tone, once', async () => {
    await p.route('**/api/universe/say', (r) => r.fulfill({ status: 503, json: { error: 'Not now.', code: 'busy' } }));
    await k.talk(p, 'hello there');
    await k.until(async () => (await cues()).includes('not-landed'), 'the tone');
    await sleep(300);
    assert.equal((await cues()).filter((c) => c === 'not-landed').length, 1);
  });

  test('the switches, the volume and the test: Classic’s stored choices, both ways, also with Classic open beside it', async () => {
    const c = await k.classic();
    await p.bringToFront();
    const pop = await gear();
    const fold = pop.locator('[data-fold="beeps"]');
    assert.equal(await fold.locator('summary small').innerText(), 'On · 100%');
    await fold.locator('summary').click();
    await k.shot(p, 'beeps');
    await pop.locator('[data-cue-test]').click();
    assert.deepEqual(await cues(), ['thinking', 'tick', 'tick', 'not-landed']);
    await pop.locator('[data-cue="ticks"]').click();
    await fold.locator('input').fill('40');
    assert.deepEqual([await stored('upa.cueTicks'), await stored('upa.cueVolume')], ['1', '0.4']);
    assert.equal(await fold.locator('summary small').innerText(), 'On · 40%');
    await pop.locator('[data-cue="on"]').click();
    assert.equal(await stored('upa.cue'), '0');
    await p.keyboard.press('Escape');
    const n = (await cues()).length;
    await k.talk(p, 'hello there');
    await k.until(() => k.said.length === 1, 'the answer');
    assert.equal((await cues()).length, n, 'off: not a beep');
    // Switched on in Classic: here too, without loading again.
    await c.evaluate(async () => (await import('/ui/app/cues.js' as any)).setBeeps(true));
    await k.until(() => p.evaluate(async () => (await import('/ui/cue.js' as any)).cueSettings.on), 'heard of it');
    await c.reload();
    assert.equal(await c.evaluate(async () => (await import('/ui/cue.js' as any)).cueSettings.volume), 0.4);
  });

  test('how recordings are sent: compressed or WAV, the choice Classic has', async () => {
    const sent: string[] = [];
    p.on('request', (r) => r.url().includes('/api/voice/transcribe') && sent.push(r.headers()['content-type'] ?? ''));
    const pop = await gear();
    await pop.locator('[data-fold="format"] summary').click();
    assert.equal(await pop.locator('[data-format][aria-checked="true"]').getAttribute('data-format'), 'compressed');
    await k.shot(p, 'format');
    await pop.locator('[data-format="wav"]').click();
    assert.equal(await stored('upa.voiceFormat'), 'wav');
    await p.keyboard.press('Escape');
    sent.length = 0;
    await k.talk(p, 'hello there');
    await k.until(() => sent.some((t) => t.includes('wav')), 'a WAV');
  });

  test('voice-only mode: one button to talk and to send, the last words, back; the chosen way to talk stays', async () => {
    const pop = await gear();
    await pop.locator('[data-voice-only]').click();
    const v = p.locator('#voice-only');
    await v.waitFor();
    assert.equal(await v.locator('.vom-big').evaluate((b) => getComputedStyle(b).color), 'rgb(255, 255, 255)', 'the microphone stands out in light and dark');
    await k.shot(p, 'voice-only');
    assert.equal(await p.locator('#kriya').evaluate((e: any) => e.inert), true);
    k.st.words = 'hello from the big button';
    k.st.secs = 2;
    await v.locator('.vom-big').click();
    await p.locator('.voice-only[data-phase="listening"]').waitFor();
    await k.until(async () => /listening · 0:01/.test(await v.locator('.vom-line').innerText()), 'the clock');
    await k.shot(p, 'voice-only-listening');
    await v.locator('.vom-big').click();
    await p.locator('.voice-only[data-phase="speaking"]').waitFor();
    assert.match(await v.locator('.vom-heard').innerText(), /hello from the big button/);
    await v.locator('.vom-cancel').click();
    await p.locator('.voice-only[data-phase="ready"]').waitFor();
    k.st.secs = 0.3;
    // Nothing runs while nothing happens.
    assert.equal(await p.evaluate(async () => {
      let n = 0;
      const o = new MutationObserver((l) => (n += l.length));
      o.observe(document.getElementById('voice-only')!, { subtree: true, attributes: true, childList: true, characterData: true });
      await new Promise((r) => setTimeout(r, 1200));
      return n;
    }), 0);
    // Cancelled: nothing goes to Kriya.
    const turns = k.st.transcribed;
    await v.locator('.vom-big').click();
    await p.locator('.voice-only[data-phase="listening"]').waitFor();
    await sleep(500);
    await v.locator('.vom-cancel').click();
    await p.locator('.voice-only[data-phase="ready"]').waitFor();
    assert.equal(k.st.transcribed, turns);
    await p.reload();
    await v.waitFor(); // left open: it is open again, as in Classic
    await v.locator('.vom-exit').click();
    await v.waitFor({ state: 'hidden' });
    assert.equal(await p.locator('#kriya').evaluate((e: any) => e.inert), false);
    assert.deepEqual([await stored('upa.voiceOnly'), await p.evaluate(async () => (await import('/ui/universe/kriya/talknow.js' as any)).talkNow().L.way)], ['0', 'press']);
  });

  test('voice-only mode, hands-free: it listens while it is open and not after', async () => {
    await fresh({ 'upa.voiceOnly': '1', 'upa.voiceOnlyMode': 'hands-free' });
    const L = () => p.evaluate(async () => { const { L } = (await import('/ui/universe/kriya/talknow.js' as any)).talkNow(); return [L.way, L.muted, L.mic]; });
    await k.until(async () => (await L()).join() === 'hands,false,listening', 'listens');
    await p.locator('.vom-exit').click();
    await k.until(async () => (await L()).join() === 'press,false,off', 'off again');
  });

  test('voice-only mode on a phone', async () => {
    await p.setViewportSize({ width: 390, height: 844 });
    await p.evaluate(async () => (await import('/ui/universe/kriya/talknow.js' as any)).talkNow().voiceOnly.set(true));
    const v = p.locator('#voice-only');
    await k.shot(p, 'phone-voice-only');
    assert.equal(await v.evaluate((e) => e.scrollWidth <= innerWidth), true);
    await v.locator('.vom-exit').click();
    await p.locator('#tabs').waitFor();
    await p.locator('[data-tab-to="kriya"]').click();
    await p.locator('#conv .k-gear').click();
    await p.locator('[data-fold="beeps"] summary').click();
    await k.shot(p, 'phone-beeps');
    const b = (await p.locator('.kw-pop').boundingBox())!;
    assert.ok(b.x >= 0 && b.x + b.width <= 390 && b.y >= 0 && b.y + b.height <= 844, JSON.stringify(b));
    await p.keyboard.press('Escape');
    await p.setViewportSize({ width: 1400, height: 860 });
  });

  test('the UPA Desk pauses: quiet and no microphone until it goes on, then as before', async () => {
    await fresh({ 'test.desk': '1', 'kriya-os-talk': JSON.stringify({ way: 'press' }) });
    const run = (action: string) => k.master('desk', { action });
    k.st.secs = 5;
    await k.talk(p, 'hello there');
    await k.until(() => k.said.length === 1, 'the answer');
    await p.locator('#kriya[data-voice="speaking"]').waitFor();
    const r = (await run('desk.pause')) as any;
    assert.equal(r.ok, true, JSON.stringify(r));
    await p.locator('#kriya[data-voice="muted"]', { hasText: 'Paused' }).waitFor();
    assert.equal(await p.evaluate(async () => (await import('/ui/voice.js' as any)).isSpeaking()), false);
    k.st.secs = 0.3;
    await p.click('#kriya .k-ask .k-orb');
    await sleep(500);
    assert.equal(await p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state), 'idle');
    await k.type(p, 'typed meanwhile').catch(() => {});
    assert.equal(k.said.length, 1);
    await run('desk.resume');
    await k.talk(p, 'hello again');
    await k.until(() => k.said.length === 2, 'it talks again');
    assert.deepEqual(await p.evaluate(() => (window as any).__ran), ['desk.pause', 'desk.resume']);
  });

  test('a reply that another device says: not said here, but Repeat says it', async () => {
    const other = await k.classic();
    await other.evaluate(async () => (await import('/ui/app/api.js' as any)).api('/api/chat', { text: 'What is new on the phone?', voice: true }));
    await p.locator('#kriya .k-you', { hasText: 'on the phone' }).waitFor();
    await k.until(() => p.evaluate(async () => (await import('/ui/universe/kriya/talknow.js' as any)).talkNow().feed.chat.at(-1).meta?.say), 'answered');
    await other.close();
    await sleep(500);
    const was = k.texts(p).length;
    assert.equal(was, 0, JSON.stringify([k.texts(p), await p.evaluate(async () => (await import('/ui/universe/kriya/talknow.js' as any)).talkNow().feed.chat.slice(-2))]));
    await p.keyboard.press('F5');
    await k.until(() => k.texts(p).length === 1, 'said here');
  });

  test('its window was closed before the answer came: not said here either, though something was said here before', async () => {
    await k.talk(p, 'hello there');
    await k.until(() => k.said.length === 1, 'the answer');
    await sleep(5200);
    const other = await k.classic();
    await other.evaluate(async () => (await import('/ui/app/api.js' as any)).api('/api/chat', { text: 'And from the phone?' , voice: true }));
    await other.close();
    await k.until(() => p.evaluate(async () => /phone/.test((await import('/ui/universe/kriya/talknow.js' as any)).talkNow().feed.chat.at(-1).meta?.say ?? '')), 'answered');
    await sleep(400);
    assert.equal(k.said.length, 1);
  });

  test('no errors in the page', () => assert.deepEqual(k.errors, []));
});
