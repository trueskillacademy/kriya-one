import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { MIC } from './oshandsfree-cases.ts';
import { kriyaOne } from './universe-one.ts';

// OSVOICE1: a hands-free recording that does not end by itself (the room got louder after it was measured) is ended by the
// person: Send and Mute send what was said, the small ✕ and Esc throw it away. Against a whole throwaway Kriya, with the
// stand-in microphone of oshandsfree-cases.ts. TAKE_SHOTS=<folder>: pictures of the recording state.

const SHOTS = process.env.TAKE_SHOTS;

export function takeCases(phone: boolean) {
  describe(`A recording ended by hand, ${phone ? 'on a phone' : 'on a computer'}`, () => {
    let k: Awaited<ReturnType<typeof kriyaOne>>;
    let p: Page;
    let engine = 'native';
    let words = 'open my notes'; // what the stand-in speech-to-text makes of a recording
    let broken = false;
    let slow = 0;
    const takes: Buffer[] = [];
    const sent: { text: string; via: string; attachments?: { name: string }[] }[] = [];
    const at = phone ? '#conv' : '#kriya';
    const orb = phone ? '#talk' : '#kriya';
    const $ = (s: string) => p.locator(`${at} ${s}`).first();
    const line = async () => $('.k-word').evaluate((w) => [...w.children].map((c) => c.textContent).filter(Boolean).join(' '));
    const mic = () => p.evaluate(async () => { const v = await import('/ui/voice.js' as any); return { ...v.handsFreeState(), voice: v.voice.state as string, open: v.micOpen() as boolean }; });
    const look = () => p.locator(orb).getAttribute('data-voice');
    const until = async (f: () => unknown, what: string, ms = 8000) => {
      for (const end = Date.now() + ms; Date.now() < end; await p.waitForTimeout(40)) if (await f()) return;
      assert.fail(`never: ${what}. The line: ${await line()}; ${JSON.stringify(await mic())}; sent ${JSON.stringify(sent)}`);
    };
    const pressOrb = async () => {
      const b = (await p.locator(`${orb} .k-orb:visible`).first().boundingBox())!;
      await p.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    };
    /** Something is said, and the room is louder than it was measured: the recording goes on when the person is done. */
    const stuck = async (parts = [[0, 0.4], [0.8, 0]]) => {
      await p.evaluate((x) => { const w = window as any; w.__noise(0.012 * 2.6); return w.__say(x); }, parts); // about 8 dB up
      await until(async () => (await mic()).voice === 'rec', 'it records');
    };
    const quiet = () => p.evaluate(() => (window as any).__noise(0.012));
    /** Nothing more goes out for a while. */
    const only = async (n: number, ms = 1500) => (await p.waitForTimeout(ms), assert.equal(sent.length, n, JSON.stringify(sent)));
    const fresh = async () => {
      await p.goto(`${k.base}/universe`);
      if (phone) await p.click('[data-tab-to="kriya"]');
      await $('textarea').waitFor();
      if (!(await mic()).on) {
        await $('.k-gear').click();
        await p.click('.kw-pop [data-way="hands"]');
        await $('.k-gear').click();
      }
      await until(async () => (await mic()).phase === 'listening', 'listening', 10_000);
      sent.length = takes.length = 0;
    };
    before(async () => {
      k = await kriyaOne({ on: true, testApps: false });
      await k.ctx.addInitScript(MIC);
      await k.ctx.route('**/api/voice/status**', (r) => r.fulfill({ json: { engine, asr: true, tts: true } }));
      await k.ctx.route('**/api/voice/tts**', (r) => r.fulfill({ status: 500, body: '' }));
      await k.ctx.route('**/api/voice/transcribe**', async (r) => {
        const whole = await p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state !== 'rec').catch(() => true);
        if (whole) takes.push(r.request().postDataBuffer()!);
        if (whole && slow) await new Promise((ok) => setTimeout(ok, slow));
        if (whole && broken) return void (await r.abort('connectionreset').catch(() => {}));
        await r.fulfill({ json: { text: whole ? words : '' } }).catch(() => {});
      });
      await k.ctx.route('**/api/universe/say', (r) => (sent.push(r.request().postDataJSON()), r.fulfill({ json: { ok: true } })));
      p = await k.ctx.newPage();
      p.on('pageerror', (e) => k.errors.push(e.message));
      await p.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      await p.goto(`${k.base}/universe`);
      if (!phone) await p.click('button[data-form="right"]');
    });
    after(async () => void (await k?.close()));
    beforeEach(async () => {
      [words, broken, slow, engine] = ['open my notes', false, 0, 'native'];
      await fresh();
    });

    test('the room got louder: the recording does not end by itself; Send ends it at once and sends what was said, once', async () => {
      await stuck();
      await p.waitForTimeout(2500);
      assert.equal((await mic()).voice, 'rec', 'the fault: it still records long after the pause');
      assert.equal(await $('.k-send').getAttribute('aria-label'), 'Send the recording');
      await quiet();
      await $('.k-send').click();
      await until(async () => (await mic()).voice !== 'rec', 'it ends at once', 700);
      await until(() => sent.length === 1, 'sent');
      assert.equal(sent[0]!.text, 'open my notes');
      assert.equal(sent[0]!.via, 'voice');
      await until(async () => (await look()) === 'listening', 'it listens again');
      await only(1);
      assert.equal(await $('.k-send').getAttribute('aria-label'), 'Send');
    });

    test('Send with a typed text and a file in the box: one message with all of it, and the box is empty', async () => {
      await $('input[type="file"]').setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
      await $('.att-done').waitFor();
      await $('textarea').fill('About this file:');
      await stuck();
      await quiet();
      await $('.k-send').click();
      await $('.k-send').click({ force: true, timeout: 500 }).catch(() => {}); // pressed twice
      await until(() => sent.length > 0, 'sent');
      await only(1);
      assert.equal(sent[0]!.text, 'About this file:\n\nopen my notes');
      assert.deepEqual(sent[0]!.attachments?.map((a) => a.name), ['plan.txt']);
      assert.equal(await $('textarea').inputValue(), '');
      assert.equal(await $('.chip').count(), 0);
    });

    test('Send while only the noise was recorded: the typed text goes by itself', async () => {
      words = '';
      await $('textarea').fill('typed only');
      await stuck();
      await quiet();
      await $('textarea').press('Enter');
      await until(() => sent.length === 1, 'sent');
      assert.deepEqual([sent[0]!.text, sent[0]!.via], ['typed only', 'typed']);
      await only(1);
      assert.equal(await $('textarea').inputValue(), '');
    });

    test('the recording could not be written down: it is kept with Resend, and the typed text stays in the box', async () => {
      broken = true;
      await $('textarea').fill('do not lose me');
      await stuck();
      await quiet();
      await $('.k-send').click();
      await $('.vf-resend').waitFor();
      assert.equal(await $('textarea').inputValue(), 'do not lose me');
      await only(0, 500);
      broken = false;
      await $('.vf-resend').click();
      await until(() => sent.length === 1, 'sent again');
      assert.equal(sent[0]!.text, 'open my notes');
      await $('.k-send').click();
      await until(() => sent.length === 2, 'the typed text');
      assert.equal(sent[1]!.text, 'do not lose me');
    });

    test('Mute while it records sends what was said, then it is muted and the microphone is off', async () => {
      await stuck();
      await pressOrb();
      await until(async () => !(await mic()).open, 'the microphone goes off', 700);
      await until(() => sent.length === 1, 'sent');
      assert.equal(sent[0]!.text, 'open my notes');
      await until(async () => (await look()) === 'muted', 'muted');
      await only(1);
      assert.equal(await line(), 'Muted I cannot hear you');
    });

    test('Mute just after the recording ended by itself: that sentence still goes', async () => {
      slow = 900;
      await p.evaluate(() => (window as any).__say());
      await until(() => takes.length === 1, 'it ended by itself');
      await pressOrb();
      await until(() => sent.length === 1, 'sent');
      await until(async () => (await look()) === 'muted', 'muted');
      await only(1);
    });

    test('Mute with nothing said: nothing is sent and nothing is wrong, while it only listens and while it records the noise', async () => {
      await pressOrb();
      await until(async () => (await look()) === 'muted', 'muted');
      assert.equal(takes.length, 0);
      await pressOrb();
      await until(async () => (await mic()).phase === 'listening', 'listening again', 10_000);
      words = '';
      await stuck([[0, 0.4], [0.3, 0]]);
      await pressOrb();
      await until(async () => (await mic()).voice === 'idle', 'done');
      await until(async () => (await look()) === 'muted', 'muted');
      assert.equal(await line(), 'Muted I cannot hear you');
      await only(0, 800);
      assert.equal(await $('.vf-resend').count(), 0);
    });

    test('compressed: Mute right after the last word, and the last word is in what goes out', async () => {
      engine = 'servers';
      await fresh();
      await p.evaluate(() => (window as any).__say([[0, 0.4], [0.9, 0]]));
      await pressOrb();
      await until(() => takes.length === 1 && sent.length === 1, 'sent');
      const loud = await p.evaluate(async (b64) => {
        const ac = new AudioContext();
        const a = await ac.decodeAudioData(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
        const [x, step] = [a.getChannelData(0), Math.round(a.sampleRate * 0.02)];
        let n = 0;
        for (let i = 0; i + step <= x.length; i += step) if (Math.sqrt(x.subarray(i, i + step).reduce((s, v) => s + v * v, 0) / step) > 0.1) n++;
        void ac.close();
        return n * 0.02;
      }, takes[0]!.toString('base64'));
      assert.ok(loud > 0.8, `${loud} s of 0.9 s`);
    });

    test('the small ✕ and Esc throw the recording away: nothing is written down or sent, and it goes on listening', async () => {
      const x = $('.k-drop');
      assert.equal(await x.isVisible(), false, 'only while it records');
      await stuck();
      await x.waitFor();
      assert.equal(await x.getAttribute('aria-label'), 'Discard the recording');
      assert.ok(await $('.k-word').evaluate((w) => w.scrollWidth <= w.clientWidth), 'how it ends is read whole');
      const box = (await x.boundingBox())!;
      if (phone) {
        const hit = (dy: number) => p.evaluate(([a, b]) => !!document.elementFromPoint(a!, b!)?.closest('.k-drop'), [box.x + box.width / 2, box.y + dy]);
        assert.ok(await hit(1) && await hit(43), 'a finger hits 44 px');
        assert.ok(box.width >= 44);
      }
      if (SHOTS) {
        for (const theme of ['light', 'dark']) {
          await p.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
          await p.screenshot({ path: `${SHOTS}/${phone ? 'phone' : 'desktop'}-recording-${theme}.png` });
        }
        if (phone) {
          await p.click('[data-tab-to="desk"]');
          await p.screenshot({ path: `${SHOTS}/phone-strip-recording-dark.png` });
          await p.click('[data-tab-to="kriya"]');
        }
      }
      await quiet();
      await x.click();
      await until(async () => (await look()) === 'listening', 'listening', 700);
      await stuck();
      await quiet();
      await p.keyboard.press('Escape');
      await until(async () => (await look()) === 'listening', 'listening', 700);
      await only(0);
      assert.equal(takes.length, 0);
      // A menu that is open gets its Esc first.
      await stuck();
      await $('.k-gear').click();
      await p.keyboard.press('Escape');
      await p.locator('.kw-pop').waitFor({ state: 'detached' });
      assert.equal((await mic()).voice, 'rec');
      await p.keyboard.press('Escape');
      await until(async () => (await mic()).voice === 'idle', 'the next one is for the recording', 700);
      assert.deepEqual(k.errors, []);
    });

    test('Ctrl+Alt+K is the same Mute, and so is the presenter’s talk button', async () => {
      if (!phone) {
        await stuck();
        await p.keyboard.press('Control+Alt+KeyK');
        await until(() => sent.length === 1, 'sent');
        await until(async () => (await look()) === 'muted', 'muted');
        await fresh();
      }
      if (!(await mic()).on) await pressOrb(), await until(async () => (await mic()).phase === 'listening', 'listening', 10_000);
      await stuck();
      await p.evaluate(async () => {
        const [{ talkFor }] = [await import('/ui/universe/kriya/talk.js' as any)];
        talkFor(null).toggle(); // what initClicker's talkToAssistant is (talk.js)
      });
      await until(() => sent.length === 1, 'sent');
      await until(async () => (await look()) === 'muted', 'muted');
      await only(1, 600);
    });
  });
}
