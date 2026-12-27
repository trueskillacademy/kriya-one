import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// Hands-free in the OS view in a noisy room, against a whole throwaway Kriya: it measures the room as Classic does and says
// so, Re-calibrate is one press away, noise alone starts nothing, a sentence ends when the speaker stops, and its first
// word is in it, in both upload formats. The microphone is a stand-in: steady noise, silent for its first 0.3 s as a real
// one can be, and a tone for a voice. CHAT_SHOTS=<folder>: pictures of the measuring and of the button.

const SHOTS = process.env.CHAT_SHOTS;

export const MIC = () => {
  const w = window as any;
  if (!navigator.mediaDevices) return;
  w.__room ??= 0.012; // about -43 dBFS, a fan close by
  navigator.mediaDevices.getUserMedia = async () => {
    const ac = new AudioContext();
    await ac.resume();
    const dest = ac.createMediaStreamDestination();
    const b = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
    const x = b.getChannelData(0);
    for (let i = 0; i < x.length; i++) x[i] = (Math.random() * 2 - 1) * 1.732;
    const [src, room, osc, voice] = [ac.createBufferSource(), ac.createGain(), ac.createOscillator(), ac.createGain()];
    Object.assign(src, { buffer: b, loop: true });
    room.gain.setValueAtTime(0, ac.currentTime);
    room.gain.setValueAtTime(w.__room * 0.577, ac.currentTime + 0.3);
    voice.gain.value = 0;
    osc.frequency.value = 300;
    src.connect(room).connect(dest);
    osc.connect(voice).connect(dest);
    src.start();
    osc.start();
    w.__noise = (v: number) => room.gain.setValueAtTime((w.__room = v) * 0.577, ac.currentTime);
    /** A short first word, a gap, and the rest; or parts: [at, how loud]. Resolves when the last sound is over. */
    w.__say = async (parts = [[0, 0.4], [0.15, 0], [0.4, 0.4], [1.6, 0]]) => {
      const t = ac.currentTime + 0.05;
      for (const [at, v] of parts) voice.gain.setValueAtTime(v!, t + at!);
      await new Promise((r) => setTimeout(r, 50 + 1000 * parts.at(-1)![0]!));
    };
    (w.__mics ??= []).push(dest.stream.getAudioTracks()[0]);
    return dest.stream;
  };
};

export function handsFreeCases(phone: boolean) {
  describe(`Hands-free in the OS view, in a noisy room, ${phone ? 'on a phone' : 'on a computer'}`, () => {
    let k: Awaited<ReturnType<typeof kriyaOne>>;
    let p: Page;
    let engine = 'native';
    const takes: { type: string; body: Buffer }[] = [];
    const sent: string[] = [];
    const at = phone ? '#conv' : '#kriya';
    const $ = (s: string) => p.locator(`${at} ${s}`).first();
    const line = async () => $('.k-word').evaluate((w) => [...w.children].map((c) => c.textContent).filter(Boolean).join(' '));
    const mic = () => p.evaluate(async () => { const v = await import('/ui/voice.js' as any); return { ...v.handsFreeState(), voice: v.voice.state as string }; });
    /** The round button: its state, and its colour. */
    const orb = phone ? '#talk' : '#kriya';
    const look = () => p.locator(orb).getAttribute('data-voice');
    const colour = () => p.locator(`${orb} .k-orb:visible`).first().evaluate((b) => { const c = getComputedStyle(b); return c.backgroundImage === 'none' ? c.backgroundColor : c.backgroundImage; });
    const until = async (f: () => unknown, what: string, ms = 8000) => {
      for (const end = Date.now() + ms; Date.now() < end; await p.waitForTimeout(40)) if (await f()) return;
      assert.fail(`never: ${what}. The line: ${await line()}; ${JSON.stringify(await mic())}`);
    };
    const shot = async (name: string) => {
      if (!SHOTS) return;
      for (const theme of ['light', 'dark']) {
        await p.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
        await p.screenshot({ path: `${SHOTS}/${phone ? 'phone' : 'desktop'}-${name}-${theme}.png` });
      }
      await p.evaluate(() => (document.documentElement.dataset.theme = 'light'));
    };
    const load = async () => {
      await p.goto(`${k.base}/universe`);
      if (phone) await p.click('[data-tab-to="kriya"]');
      await $('textarea').waitFor();
    };
    /** Kriya's bars, the line and the state all say it listens, and the room is measured. */
    const listening = async () => {
      await until(async () => (await mic()).phase === 'listening', 'listening');
      const m = await mic();
      assert.ok(m.thresholdDb > m.noiseFloorDb + 5, `threshold ${m.thresholdDb} dB over a room of ${m.noiseFloorDb} dB`);
    };
    /** Nothing but the room for a while: no take. */
    const nothing = async (ms: number) => {
      for (const end = Date.now() + ms; Date.now() < end; await p.waitForTimeout(100)) {
        assert.equal((await mic()).voice, 'idle', 'the noise alone started a take');
        assert.notEqual(await look(), 'recording', 'red with nobody talking');
      }
    };
    const sentence = async () => {
      const [n, m] = [takes.length, sent.length];
      await p.evaluate(() => (window as any).__say());
      const over = Date.now();
      await until(() => takes.length > n, 'the take ended', 5000);
      assert.ok(Date.now() - over < 3000, `it took ${Date.now() - over} ms to end`);
      await until(() => sent.length > m, 'the sentence was sent');
      return takes.at(-1)!;
    };
    /** The sound that went out: when each loud piece of it begins, and how long it is (seconds). */
    const loud = (t: { body: Buffer }) => p.evaluate(async (b64) => {
      const ac = new AudioContext();
      const a = await ac.decodeAudioData(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
      const [x, step, runs] = [a.getChannelData(0), Math.round(a.sampleRate * 0.02), [] as number[][]];
      for (let i = 0; i + step <= x.length; i += step) {
        const on = Math.sqrt(x.subarray(i, i + step).reduce((s, v) => s + v * v, 0) / step) > 0.1;
        const last = runs.at(-1);
        const [s, e] = [i / a.sampleRate, (i + step) / a.sampleRate];
        if (on && last && s - last[1]! < 0.05) last[1] = e;
        else if (on) runs.push([s, e]);
      }
      void ac.close();
      return runs.map(([s, e]) => [s!, e! - s!]);
    }, t.body.toString('base64'));
    const chooseHands = async () => {
      await $('.k-gear').click();
      await p.click('.kw-pop [data-way="hands"]');
    };
    before(async () => {
      k = await kriyaOne({ on: true, testApps: false });
      await k.ctx.addInitScript(MIC);
      await k.ctx.route('**/api/voice/status**', (r) => r.fulfill({ json: { engine, asr: true, tts: true } }));
      await k.ctx.route('**/api/voice/tts**', (r) => r.fulfill({ status: 500, body: '' }));
      await k.ctx.route('**/api/voice/transcribe**', async (r) => {
        const whole = await p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state !== 'rec').catch(() => true);
        if (whole) takes.push({ type: r.request().headers()['content-type'] ?? '', body: r.request().postDataBuffer()! });
        await r.fulfill({ json: { text: whole ? 'open my notes' : '' } }).catch(() => {});
      });
      await k.ctx.route('**/api/universe/say', (r) => (sent.push(r.request().postDataJSON().text), r.fulfill({ json: { ok: true } })));
      p = await k.ctx.newPage();
      p.on('pageerror', (e) => k.errors.push(e.message));
      await p.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      await load();
      if (!phone) await p.click('button[data-form="right"]');
    });
    after(async () => void (await k?.close()));

    test('choosing hands-free measures the room first, in Classic’s words; noise alone then starts nothing', async () => {
      const high = (await $('.k-log').boundingBox())!.height;
      assert.equal(await $('.k-recal').isVisible(), false, 'only in hands-free');
      await chooseHands();
      await until(async () => /^Calibrating background noise… Stay quiet for a moment$/.test(await line()), 'it says that it measures', 3000);
      const pop = p.locator('.kw-pop [data-recalibrate]');
      assert.match(await pop.innerText(), /Calibrating background noise…/);
      await listening();
      await until(async () => (await line()) === 'Listening Calibrated. Just talk', 'it says that it is done', 1500);
      assert.match(await pop.innerText(), /Re-calibrate\s+Done\. I am listening/);
      await nothing(2500);
      await shot('18-gear');
      await p.keyboard.press('Escape');
      assert.equal((await $('.k-log').boundingBox())!.height, high, 'the conversation keeps its height');
      assert.equal(await line(), 'Listening Just talk');
      await shot('18-listening');
    });

    test('a sentence ends when the speaker stops, with its short first word, uncompressed and compressed', async () => {
      const wav = await sentence();
      assert.match(wav.type, /wav/);
      assert.equal((await loud(wav)).length, 2, 'the first word and the rest');
      engine = 'servers'; // these get the compressed recording
      await p.reload();
      await until(async () => (await mic().catch(() => ({ phase: '' }))).phase === 'listening', 'left listening, it listens again', 10_000);
      if (phone) await p.click('[data-tab-to="kriya"]');
      await listening();
      const opus = await sentence();
      assert.match(opus.type, /webm|ogg|mp4/);
      const runs = await loud(opus);
      assert.equal(runs.length, 2, JSON.stringify(runs));
      assert.ok(runs[0]![1]! > 0.1, 'the first word is whole');
      engine = 'native';
    });

    test('green while nobody talks, red from the moment a take opens until it ends, in a short pause too; told once', async () => {
      await until(async () => (await look()) === 'listening', 'green');
      const green = 'rgb(14, 135, 89)';
      const red = 'rgb(217, 45, 32)';
      assert.equal(await colour(), green);
      assert.equal(await $('.k-word b').textContent(), 'Listening');
      await p.evaluate(async ([o, a]) => {
        const w = window as any;
        const v = await import('/ui/voice.js' as any);
        w.__log = [];
        const root = document.querySelector<HTMLElement>(o!)!;
        const word = document.querySelector<HTMLElement>(`${a} .k-word`)!;
        let was = v.voice.state;
        v.onVoice((x: any) => x.state !== was && w.__log.push(['voice', (was = x.state), performance.now()]));
        new MutationObserver(() => w.__log.push(['orb', root.dataset.voice, performance.now()])).observe(root, { attributes: true, attributeFilter: ['data-voice'] });
        let told = '';
        new MutationObserver(() => word.textContent !== told && w.__log.push(['told', (told = word.textContent!), performance.now()])).observe(word, { childList: true, characterData: true, subtree: true });
      }, [orb, at]);
      const [n, m] = [takes.length, sent.length];
      const said = p.evaluate(() => (window as any).__say([[0, 0.4], [0.7, 0], [1.4, 0.4], [2.2, 0]]));
      await until(async () => (await look()) === 'recording', 'red', 2000);
      assert.equal(await colour(), red);
      assert.equal(await $('.k-word b').textContent(), 'Recording');
      assert.equal(await $('.k-dot').evaluate((d) => getComputedStyle(d).backgroundColor), red);
      assert.equal(await p.locator(`${orb} .k-orb:visible .k-lv i`).count(), 4, 'the level bars');
      await said;
      await until(() => takes.length > n && sent.length > m, 'the sentence was sent');
      await until(async () => (await look()) === 'listening', 'green again');
      const log = (await p.evaluate(() => (window as any).__log)) as [string, string, number][];
      const when = (kind: string, what: string) => log.filter((x) => x[0] === kind && x[1] === what).map((x) => x[2]);
      const [reds, opened, ended] = [when('orb', 'recording'), when('voice', 'rec'), when('voice', 'busy')];
      assert.equal(reds.length, 1, `once, without a flicker in the pause: ${JSON.stringify(log)}`);
      assert.ok(Math.abs(reds[0]! - opened[0]!) < 200, `${reds[0]! - opened[0]!} ms after the take opened`);
      const left = log.find((x) => x[0] === 'orb' && x[2] > reds[0]! && x[1] !== 'recording')!;
      assert.equal(left[1], 'thinking', 'then it writes the words');
      assert.ok(Math.abs(left[2] - ended[0]!) < 200, `${left[2] - ended[0]!} ms after the take ended`);
      assert.equal(log.filter((x) => x[0] === 'told' && x[1].startsWith('Recording')).length, 1, 'a screen reader hears it once');
    });

    test('the room gets louder, then quieter: Re-calibrate, one press, also while the noise has opened a take', async () => {
      const b = $('.k-recal');
      const box = (await b.boundingBox())!;
      if (phone) {
        // What a finger hits: 44 px, also where the words are small.
        const hit = (y: number) => p.evaluate(([x, v]) => !!document.elementFromPoint(x!, v!)?.closest('.k-recal'), [box.x + box.width / 2, y]);
        assert.ok(await hit(box.y + 1) && await hit(box.y + 43), 'it is 44 px high');
        assert.ok(box.width >= 44);
      }
      await until(async () => (await mic()).voice === 'idle', 'idle');
      const before = (await mic()).thresholdDb;
      await p.evaluate(() => (window as any).__noise(0.06));
      await until(async () => (await mic()).voice === 'rec', 'the louder room is taken for a voice');
      assert.equal(await look(), 'recording');
      const n = sent.length;
      await b.click();
      await until(async () => (await look()) === 'calibrating', 'dropped: not red any more', 500);
      await until(async () => /^Calibrating background noise…/.test(await line()), 'it says that it measures', 2000);
      assert.equal(await b.getAttribute('aria-disabled'), 'true');
      await shot('18-calibrating');
      await listening();
      const up = (await mic()).thresholdDb;
      assert.ok(up > before + 8, `${before} → ${up}`);
      await nothing(1500);
      assert.equal(sent.length, n, 'the noise went to nobody');
      await sentence();
      await p.evaluate(() => (window as any).__noise(0.003));
      await until(async () => (await mic()).voice === 'idle', 'idle');
      await b.click();
      await until(async () => (await mic()).phase === 'calibrating', 'measuring', 2000);
      await listening();
      assert.ok((await mic()).thresholdDb < up - 15, 'the threshold comes down with the room');
      await sentence();
    });

    test('Mute, then on again: the room is measured again; muted stays muted when the page is opened again', async () => {
      await $('.k-gear').click();
      await p.click('.kw-pop [data-mute]');
      await until(async () => (await mic()).phase === 'off', 'off');
      assert.equal(await look(), 'muted');
      assert.equal(await colour(), 'rgb(98, 107, 127)', 'grey');
      assert.equal(await p.locator(`${orb} .k-orb:visible .k-lv`).count(), 0);
      assert.equal(await $('.k-word b').textContent(), 'Muted');
      assert.equal(await $('.k-recal').isVisible(), false);
      await p.evaluate(() => ((window as any).__room = 0.03));
      await p.click('.kw-pop [data-mute]');
      await until(async () => (await mic()).phase === 'calibrating', 'measured again', 3000);
      await listening();
      await nothing(1000);
      await p.click('.kw-pop [data-mute]');
      await load();
      await p.waitForTimeout(1200);
      assert.equal((await mic()).phase, 'off');
      assert.equal(await p.evaluate(() => ((window as any).__mics ?? []).length), 0, 'no microphone was opened');
      assert.deepEqual(k.errors, []);
    });
  });
}
