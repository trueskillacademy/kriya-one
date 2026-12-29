import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { MIC } from './oshandsfree-cases.ts';
import { shell } from './osshell-one.ts';

// 0.5.10, where its parts meet in the OS view: a page on the canvas waits for every recording, however it is ended and whatever
// "Send sends the recording" says; the small ✕ and the worker strip side by side in every form of Kriya's window; and quick
// taps on ✕, Send and Mute are not the double tap that goes home. UNIVERSE_SHOTS=<folder>: pictures.

type Shell = Awaited<ReturnType<typeof shell>>;

for (const small of [false, true]) {
  describe(`Recording, the worker strip, the canvas and the double tap together, ${small ? 'on a phone' : 'on a computer'}`, () => {
    let x: Shell;
    let p: Page;
    let slow = 0;
    const sent: { text: string; via: string }[] = [];
    const at = small ? '#conv' : '#kriya';
    const $ = (s: string) => p.locator(`${at} ${s}`).first();
    const mic = () => p.evaluate(async () => { const v = await import('/ui/voice.js' as any); return { ...v.handsFreeState(), voice: v.voice.state as string }; });
    const setting = (on: boolean) => p.evaluate((v) => localStorage.setItem('upa.sendSendsRec', v), on ? '1' : '0');
    /** It records and does not end by itself: the room got louder. */
    const record = async () => {
      if ((await mic()).voice === 'rec') await quiet(), await p.keyboard.press('Escape');
      await x.until(async () => (await mic()).phase === 'listening' && (await mic()).voice === 'idle', 'listening', 12_000);
      await p.evaluate(() => { const w = window as any; w.__noise(0.012 * 2.6); return w.__say([[0, 0.4], [0.8, 0]]); });
      await x.until(async () => (await mic()).voice === 'rec', 'it records');
    };
    const quiet = () => p.evaluate(() => (window as any).__noise(0.012));
    const away = async () => {
      if (small) await p.tap('[data-tab-to="kriya"]');
      else await p.click('.dock [data-id="files"]'), await x.until(async () => (await x.front(p)) === 'files', 'Files');
    };
    const waits = async (why: string) => {
      await p.waitForTimeout(700);
      if (small) assert.equal(await p.getAttribute('body', 'data-tab'), 'kriya', why);
      else assert.equal(await x.front(p), 'files', why);
    };
    const mute = () => p.locator(small ? '#talk .k-orb' : '#kriya .k-ask .k-orb').first();
    before(async () => {
      x = await shell();
      for (const ctx of [x.k.ctx, x.touch]) {
        await ctx.addInitScript(MIC);
        await ctx.route('**/api/voice/status**', (r) => r.fulfill({ json: { engine: 'native', asr: true, tts: true } }));
        await ctx.route('**/api/voice/tts**', (r) => r.fulfill({ status: 204, body: '' }));
        await ctx.route('**/api/voice/transcribe**', async (r) => {
          const whole = await p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state !== 'rec').catch(() => true);
          if (whole && slow) await new Promise((ok) => setTimeout(ok, slow));
          await r.fulfill({ json: { text: whole ? 'open my notes' : '' } }).catch(() => {});
        });
        await ctx.route('**/api/universe/say', (r) => (sent.push(r.request().postDataJSON()), r.fulfill({ json: { ok: true } })));
      }
      p = small ? await x.phone() : await x.desk();
      if (small) await p.tap('[data-tab-to="kriya"]');
      else await p.click('#kriya [data-form="right"]');
      await $('.k-gear').click();
      await p.click('.kw-pop [data-way="hands"]');
      await $('.k-gear').click();
    });
    after(async () => void (await x?.close()));

    test('a page on the canvas waits for every recording: ended by ✕, Esc, Send or Mute, also with the Send setting off', async () => {
      let n = 0;
      for (const [send, how, messages] of [[false, '✕', 0], [false, 'Esc', 0], [false, 'Mute', 1], [true, '✕', 0], [true, 'Esc', 0], [true, 'Send', 1], [true, 'Mute', 1]] as const) {
        const name = `${how}, the setting ${send ? 'on' : 'off'}`;
        await setting(send);
        await away();
        await record();
        sent.length = 0;
        const title = `Page ${++n}`;
        await x.show(title);
        await waits(`${name}: still recording`);
        await quiet();
        slow = messages ? 1200 : 0;
        if (how === '✕') await $('.k-drop').click();
        else if (how === 'Esc') await p.keyboard.press('Escape');
        else if (how === 'Send') await $('.k-send').click();
        else await mute().click();
        if (messages) await waits(`${name}: it is still being written down`);
        await x.until(() => x.onBoard(p, title), `${name}: the page, after it`);
        await x.until(async () => sent.length >= messages, `${name}: sent`);
        await p.waitForTimeout(400);
        assert.equal(sent.length, messages, `${name}: ${JSON.stringify(sent)}`);
        if (how === 'Mute') {
          if (small) await p.tap('[data-tab-to="kriya"]');
          await mute().click(); // it listens again
        }
      }
      slow = 0;
      await setting(true);
    });

    test('the ✕ and the worker strip: both there, neither over the other, nothing cut off', async () => {
      const apart = async (what: string) => {
        const [drop, strip, box, line] = await Promise.all([$('.k-talk .k-drop'), p.locator('#worker-strip'), $('.k-ask'), $('.k-talk')].map(async (l) => (await l.boundingBox())!));
        assert.ok(drop && strip && box && line, `${what}: all there`);
        const over = (a: typeof box, b: typeof box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        assert.ok(!over(drop, strip) && !over(line, strip) && !over(strip, box) && !over(line, box), `${what}: ${JSON.stringify({ drop, strip, box, line })}`);
        const wide = await $('.k-word > span').evaluate((w) => [w.scrollWidth, w.clientWidth, w.textContent]);
        assert.ok(wide[0]! <= wide[1]!, `${what}: how it ends is read whole: ${wide}`);
        for (const id of ['hw-asks']) assert.ok(await p.locator(`.ws-item[data-worker-id="${id}"]`).evaluate((e) => { const b = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)); }), `${what}: a worker can be pressed`);
        await x.narrow(p);
      };
      await away();
      if (small) {
        await record();
        await apart('the chat');
        await x.shot(p, 'together-phone-recording-strip');
        await p.tap('[data-tab-to="desk"]');
        await p.locator('.kw-strip .k-drop').waitFor();
        await x.narrow(p);
        await x.shot(p, 'together-phone-home-recording');
        await p.tap('[data-tab-to="kriya"]');
      } else {
        for (const form of ['left', 'right', 'float', 'mini']) {
          await p.click(`#kriya [data-form="${form}"]`);
          await record();
          if (form === 'left' || form === 'right') await apart(form);
          else {
            assert.equal(await p.locator('#worker-strip:visible').count(), 0, `${form}: no strip`);
            if (form === 'mini') await p.locator('#kriya .k-mini > .k-orb').hover();
            const drop = p.locator('#kriya .k-drop:visible');
            if (form === 'float') assert.equal(await drop.count(), 1, form);
          }
          await x.shot(p, `together-desktop-recording-${form}`);
          await quiet();
          await p.keyboard.press('Escape');
          if (form === 'mini') await p.click('#kriya .k-grow');
        }
        await p.click('#kriya [data-form="right"]');
        return;
      }
      await quiet();
      await p.keyboard.press('Escape');
    });

    if (small) test('two and three quick taps on ✕, Send and Mute do not go home', async () => {
      const tap = async (l: ReturnType<typeof $>, times: number) => {
        const b = (await l.boundingBox())!;
        for (let i = 0; i < times; i++) await p.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
      };
      for (const times of [2, 3]) {
        for (const what of ['.k-drop', '.k-send']) {
          await p.tap('[data-tab-to="kriya"]');
          await record();
          await quiet();
          await tap($(what), times);
          await p.waitForTimeout(500);
          assert.equal(await p.getAttribute('body', 'data-tab'), 'kriya', `${times} on ${what}`);
        }
        await record();
        await quiet();
        await tap(mute(), times);
        await p.waitForTimeout(500);
        assert.equal(await p.getAttribute('body', 'data-tab'), 'kriya', `${times} on Mute`);
        if (await p.locator('#talk').getAttribute('data-voice') === 'muted') await mute().tap();
        // The ✕ in the strip over an open app: that app stays.
        await p.tap('[data-tab-to="desk"]');
        await p.waitForTimeout(400);
        if ((await x.front(p)) !== 'whiteboard') await x.show(`Open ${times}`), await x.until(async () => (await x.front(p)) === 'whiteboard', 'an app in front');
        await record();
        await quiet();
        await tap(p.locator('.kw-strip .k-drop'), times);
        await p.waitForTimeout(500);
        assert.equal(await x.front(p), 'whiteboard', `${times} on the strip’s ✕`);
      }
    });

    test('no errors in the page', () => assert.deepEqual([x.k.errors, x.bad], [[], []]));
  });
}
