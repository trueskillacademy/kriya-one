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
    let writing = 0; // how long writing it down takes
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
      k = await kriyaOne({ testApps: false });
      await k.ctx.addInitScript(MIC);
      await k.ctx.route('**/api/voice/status**', (r) => r.fulfill({ json: { engine, asr: true, tts: true } }));
      await k.ctx.route('**/api/voice/tts**', (r) => r.fulfill({ status: 500, body: '' }));
      await k.ctx.route('**/api/voice/transcribe**', async (r) => {
        const whole = await p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state !== 'rec').catch(() => true);
        if (whole) takes.push({ type: r.request().headers()['content-type'] ?? '', body: r.request().postDataBuffer()! });
        if (whole && writing) await new Promise((f) => setTimeout(f, writing));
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
      await $('.kw-ws').waitFor(); // the row of workers comes a moment later, and takes its place from the conversation
      const high = (await $('.k-log').boundingBox())!.height;
      assert.equal(await $('.k-recal').isVisible(), false, 'only in hands-free');
      await p.evaluate(() => {
        const w = window as any;
        w.__told = [];
        new MutationObserver(() => { const t = document.querySelector('.kw-pop .k-say[role="status"]')?.textContent; if (t && t !== w.__told.at(-1)) w.__told.push(t); }).observe(document.body, { childList: true, characterData: true, subtree: true });
      });
      await chooseHands();
      await until(async () => /^Calibrating background noise… Stay quiet for a moment$/.test(await line()), 'it says that it measures', 3000);
      const pop = p.locator('.kw-pop');
      const part = pop.locator('.k-hands');
      assert.ok(await part.isVisible(), 'the row opened in place, and the gear stays open');
      assert.equal(await part.locator('.k-cal b').textContent(), 'Measuring the room’s noise…');
      // The bar is the measuring's own: it only goes up, and is full when the measuring is over.
      const bar = part.locator('[role="progressbar"]');
      assert.ok(await bar.isVisible());
      const seen: number[] = [];
      // The wait is changed meanwhile, and the measuring goes on.
      await part.locator('[data-step="1"]').click();
      assert.equal(await part.locator('output').textContent(), '1.1 s');
      assert.equal((await mic()).phase, 'calibrating');
      await shot('19-measuring');
      while ((await mic()).phase === 'calibrating') seen.push(Number(await bar.getAttribute('aria-valuenow').catch(() => 100)));
      assert.ok(seen.length > 2 && seen.every((x, i) => !i || x >= seen[i - 1]!), seen.join());
      assert.ok(new Set(seen).size > 2 && seen.some((x) => x > 10 && x < 95), seen.join());
      await listening();
      await until(async () => (await line()) === 'Listening Calibrated. Just talk', 'it says that it is done', 1500);
      assert.equal(await part.locator('.k-cal b').textContent(), 'Ready');
      assert.equal(await bar.isVisible(), false);
      assert.match(await part.locator('[data-recalibrate]').innerText(), /Re-calibrate/);
      assert.deepEqual(await p.evaluate(() => (window as any).__told), ['Measuring the room’s noise… Stay quiet for a moment', 'Ready. The room’s noise is measured. Just talk'], 'each is told once');
      await part.locator('[data-step="-1"]').click();
      await nothing(2500);
      await shot('18-gear');
      await p.keyboard.press('Escape');
      await until(async () => (await line()) === 'Listening Just talk', 'the word that it is done goes away', 1500);
      assert.equal((await $('.k-log').boundingBox())!.height, high, `the conversation keeps its height: ${await $('.k-talk').innerText()}`);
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
      const said = p.evaluate(() => (window as any).__say([[0, 0.4], [0.7, 0], [1.1, 0.4], [1.9, 0]]));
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

    test('opened again: the same part with the last result, and nothing is measured; another way closes it', async () => {
      const phases = () => p.evaluate(async () => { const v = await import('/ui/voice.js' as any); const w = window as any; w.__phases ??= (v.onHandsFree((h: any) => w.__phases.push(h.phase)), []); return w.__phases as string[]; });
      await phases();
      await $('.k-gear').click();
      const part = p.locator('.kw-pop .k-hands');
      assert.equal(await part.locator('.k-cal b').textContent(), 'Ready');
      assert.equal(await p.locator('.kw-pop .k-say[role="status"]').textContent(), '', 'nothing new is told');
      await p.waitForTimeout(500);
      assert.deepEqual(await phases(), [], 'not measured again');
      await p.click('.kw-pop [data-way="hold"]');
      assert.equal(await part.isVisible(), false);
      assert.equal(await p.locator('.kw-pop').count(), 1, 'the gear stays');
      await p.click('.kw-pop [data-way="hands"]');
      assert.ok(await part.isVisible());
      await listening();
      await p.keyboard.press('Escape');
    });

    test('“Silence before sending”: 1.0 s, by click and by key, kept, used at once, and the same in Settings', async () => {
      const kept = () => p.evaluate(() => localStorage.getItem('upa.handsFreePauseSec'));
      const waits = () => p.evaluate(async () => (await import('/ui/voiceprefs.js' as any)).handsFreePauseSec());
      await p.evaluate(() => localStorage.removeItem('upa.handsFreePauseSec'));
      assert.equal(await waits(), 1);
      await $('.k-gear').click();
      const ctl = p.locator('.kw-pop .silence-step');
      assert.equal(await ctl.getAttribute('aria-label'), 'Silence before sending');
      assert.equal(await ctl.locator('output').textContent(), '1.0 s');
      const [less, more] = [ctl.locator('[data-step="-1"]'), ctl.locator('[data-step="1"]')];
      if (phone) for (const b of [less, more]) { const r = (await b.boundingBox())!; assert.ok(r.width >= 44 && r.height >= 44, JSON.stringify(r)); }
      await less.focus();
      for (let i = 0; i < 6; i++) await p.keyboard.press('Enter'); // 0.5 is the least
      assert.equal(await kept(), '0.5');
      assert.equal(await less.getAttribute('aria-disabled'), 'true');
      assert.ok(await less.evaluate((b) => b === document.activeElement), 'the keyboard stays on it');
      await more.focus();
      for (let i = 0; i < 15; i++) await p.keyboard.press('Enter');
      assert.equal(await kept(), '2');
      await p.keyboard.press('Escape');
      // A sentence that is being said has it at once: 2 s now, 0.5 s below.
      const ends = async () => { const n = takes.length; await p.evaluate(() => (window as any).__say()); const t = Date.now(); await until(() => takes.length > n, 'the take ended', 6000); return Date.now() - t; };
      const slow = await ends();
      await until(async () => (await mic()).voice === 'idle', 'idle');
      await p.evaluate(async () => (await import('/ui/voiceprefs.js' as any)).setHandsFreePauseSec(0.5));
      const quick = await ends();
      assert.ok(slow > 1800 && slow - quick > 800, `${slow} and ${quick} ms`);
      await until(async () => (await mic()).voice === 'idle', 'idle');
      // Settings → Voice, in Express and in Advanced: the same value, changed there and seen in the gear.
      await $('.k-gear').click();
      await p.click('.kw-pop .k-more');
      const W = '#win-settings';
      for (const [mode, from, to] of [['express', '0.5 s', '0.6 s'], ['advanced', '0.6 s', '0.7 s']]) {
        await p.locator(`${W} .mode-seg input[value="${mode}"]`).waitFor({ state: 'attached', timeout: 20_000 });
        await p.evaluate(async (m) => (document.querySelector(`#win-settings .mode-seg input[value="${m}"]`) as HTMLElement).click(), mode);
        await p.waitForSelector(`${W} #app[data-page^="${mode}:"]`);
        await p.evaluate(async (m) => { (await import('/ui/one/place.js' as any)).place.hash = m === 'express' ? '#settings/voice/basics' : '#settings/voice/voice'; }, mode);
        const box = p.locator(`${W} [data-silence]`);
        await box.scrollIntoViewIfNeeded();
        assert.match(await box.innerText(), /Silence before sending/);
        assert.equal(await box.locator('output').textContent(), from);
        await shot(`20-settings-${mode}`);
        await box.locator('[data-step="1"]').click();
        assert.equal(await box.locator('output').textContent(), to);
        const [s, c] = await p.locator(`${W} .set-page`).evaluate((e) => [e.scrollWidth, e.clientWidth]);
        assert.ok(s! <= c!, `${mode}: ${s} in ${c}`);
      }
      assert.equal(await waits(), 0.7);
      await p.click(phone ? `${W} [data-win="home"]` : `${W} [data-win="close"]`);
      if (phone) await p.click('[data-tab-to="kriya"]');
      await $('.k-gear').click();
      assert.equal(await ctl.locator('output').textContent(), '0.7 s');
      await p.keyboard.press('Escape');
      await p.evaluate(() => localStorage.removeItem('upa.handsFreePauseSec'));
    });

    test('what is said while the sentence before is still being written down is a message too, from its first word', async () => {
      await until(async () => (await mic()).voice === 'idle', 'idle');
      const [n, m] = [takes.length, sent.length];
      writing = 2500;
      await p.evaluate(() => (window as any).__say());
      await until(async () => (await mic()).voice === 'busy', 'the first is being written down');
      const said = performance.now();
      await p.evaluate(() => (window as any).__say([[0.3, 0.4], [0.45, 0], [0.7, 0.4], [1.9, 0]])); // over before the first is written down
      assert.equal((await mic()).voice, 'busy');
      assert.ok(performance.now() - said < 2400);
      await until(() => takes.length === n + 2 && sent.length === m + 2, 'both were sent', 9000);
      writing = 0;
      const runs = await loud(takes.at(-1)!);
      assert.equal(runs.length, 2, `the short first word and the rest: ${JSON.stringify(runs)}`);
      assert.ok(runs[1]![1]! > 1.1, 'whole');
      await until(async () => (await mic()).voice === 'idle', 'idle');
      await nothing(1200);
      assert.equal(takes.length, n + 2, 'each once');
    });

    test('the microphone is not allowed: the part says that it could not measure, and why; Try again', async () => {
      await p.evaluate(() => { const m = navigator.mediaDevices as any; (window as any).__get = m.getUserMedia; m.getUserMedia = async () => { throw new DOMException('no', 'NotAllowedError'); }; });
      await $('.k-gear').click();
      await p.click('.kw-pop [data-mute]');
      const part = p.locator('.kw-pop .k-hands');
      assert.match(await part.locator('.k-cal').innerText(), /Microphone off/);
      await p.click('.kw-pop [data-mute]');
      await until(async () => (await part.locator('.k-cal').getAttribute('data-cal-state')) === 'failed', 'it says so');
      assert.match(await part.locator('.k-cal').innerText(), /I could not measure the room’s noise\s+This computer does not let Kriya use the microphone/);
      await shot('19-failed');
      await p.evaluate(() => { (navigator.mediaDevices as any).getUserMedia = (window as any).__get; });
      const again = part.locator('[data-recalibrate]');
      assert.match(await again.innerText(), /Try again/);
      await again.click();
      await listening();
      assert.equal(await part.locator('.k-cal b').textContent(), 'Ready');
      await p.keyboard.press('Escape');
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
