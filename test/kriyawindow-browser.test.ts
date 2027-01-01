import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { launchChromium } from './fixtures.ts';
import { fakeDesk } from './universe-fake.ts';

// Kriya's window in the OS view, in Chromium: on a stand-in desk (fixtures/kriya-stub.html) with the real server part, a
// scripted main Kriya and a stand-in microphone. Set KRIYA_SHOTS to a folder for pictures of every state.

const SHOTS = process.env.KRIYA_SHOTS;

describe('Kriya’s window', () => {
  let browser: Browser;
  let d: Awaited<ReturnType<typeof fakeDesk>>;
  let ctx: BrowserContext;
  let p: Page;
  const errors: string[] = [];
  let words = ''; // what the stand-in speech-to-text makes of the next sentence
  let spoken: string[] = [];
  let voiceOf: Buffer | null = null; // the sound of Kriya's voice; null: it has none
  before(async () => {
    [d, browser] = await Promise.all([fakeDesk(async () => 'Done.'), launchChromium({ mic: true })]);
  });
  after(async () => {
    await browser?.close().catch(() => {});
    await d?.close();
  });
  const open = async (q = '', o: object = {}) => {
    await ctx?.close();
    const heard: string[] = (spoken = []); // this page's own: one before it may still ask for a line while it closes
    ctx = await browser.newContext({ permissions: ['microphone'], viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce', ...o });
    ctx.setDefaultTimeout(6000);
    // A microphone that is nearly silent until __say(seconds): then a tone, as loud as a voice.
    await ctx.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const ac = new AudioContext();
        await ac.resume();
        const [osc, gain, dest] = [ac.createOscillator(), ac.createGain(), ac.createMediaStreamDestination()];
        osc.frequency.value = 300;
        osc.connect(gain).connect(dest);
        gain.gain.value = 0.001;
        osc.start();
        const w = window as any;
        (w.__mics ??= []).push(dest.stream.getAudioTracks()[0]);
        w.__say = (secs: number) => (gain.gain.setValueAtTime(0.3, ac.currentTime + 0.02), gain.gain.setValueAtTime(0.001, ac.currentTime + 0.02 + secs));
        return dest.stream;
      };
    });
    await ctx.route('**/api/voice/status', (r) => r.fulfill({ json: { engine: 'native', asr: true, tts: true } }));
    await ctx.route('**/api/voice/transcribe', (r) => r.fulfill({ json: { text: words } }));
    await ctx.route('**/api/voice/tts**', (r) => (heard.push(decodeURIComponent(r.request().url() + (r.request().postData() ?? ''))), voiceOf ? r.fulfill({ contentType: 'audio/wav', body: voiceOf }) : r.fulfill({ status: 500, body: '' })));
    p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(String(e)));
    await p.goto(`${d.base}/kriya-stub${q}`);
    await p.waitForFunction(() => (window as any).ready && (window as any).desk.kriya !== undefined || document.body.classList.contains('phone'));
  };
  beforeEach(async () => {
    await d.universe.stop();
    d.universe._test.crash();
    d.kriya.reset();
    d.play(async () => 'Done.');
    d.store.update((s) => ((s.approvals = []), (s.workers = [])));
    d.store.resetChat([]);
    words = '';
    voiceOf = null;
    await open();
  });
  const until = async (f: () => unknown, what: string, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 30))) if (await Promise.resolve(f()).catch(() => false)) return;
    assert.fail(`never: ${what}\nThe window: ${await p.locator('#kriya').innerText().catch(() => '?')}`);
  };
  const voice = (s: string) => until(() => p.locator(`#kriya[data-voice="${s}"]`).count(), `voice ${s}`);
  const said = () => p.locator('.k-word b').first().textContent();
  const liveMics = () => p.evaluate(() => ((window as any).__mics ?? []).filter((t: any) => t.readyState === 'live').length);
  const prompts = () => d.kriya.turns.map((t) => t.prompt);
  const type = async (t: string, at = '#kriya > .k-ask textarea') => (await p.fill(at, t), await p.press(at, 'Enter'));
  /** How to talk is behind the gear. */
  const talkBy = async (w: string) => (await p.click('.k-gear'), await p.click(`.kw-pop [data-way="${w}"]`), await p.click('.k-gear'));
  const lines = () => p.locator('#lines li').allTextContents();
  const front = (id: string | null) => p.evaluate((x) => (x ? (window as any).desk.openApp(x) : (window as any).desk.showDesktop()), id);
  const add = (text: string, app = 'test') => async (_t: unknown, verb: any) => (await verb('app_open', { app }), await verb('app_do', { app, rev: 1, label: `Adding ${text}`, commands: [{ add: text }] }), `SAY: ${text} is in.\nI added **${text}**.`);
  const shot = async (name: string, o: { phone?: boolean } = {}) => {
    if (!SHOTS) return;
    for (const theme of ['light', 'dark']) {
      await p.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      await p.waitForTimeout(60);
      await p.screenshot({ path: `${SHOTS}/${o.phone ? 'phone' : 'desktop'}-${name}-${theme}.png` });
    }
    await p.evaluate(() => (document.documentElement.dataset.theme = 'light'));
  };

  test('four forms, one click each; every one takes a request; the place is kept', async () => {
    for (const form of ['left', 'right', 'float', 'mini'] as const) {
      await p.click(form === 'left' || form === 'right' || form === 'float' ? `[data-form="${form}"]:is(button)` : 'button[data-form="mini"]');
      assert.deepEqual(await p.evaluate(() => { const k = (window as any).desk.kriya; return [k.form, k.width]; }), [form, form === 'left' || form === 'right' ? 348 : 0]);
      d.play(add(`from ${form}`));
      if (form === 'mini') await p.click('.k-mini .k-orb'), await until(() => p.locator('.k-bub').isVisible(), 'the icon’s box');
      await type(`Add from ${form}`, form === 'mini' ? '.k-bub .k-ask textarea' : undefined);
      await until(async () => (await lines()).includes(`from ${form}`), form);
      await until(() => p.locator('.k-kri', { hasText: `from ${form}` }).isVisible(), `the answer in ${form}`);
      await shot(`form-${form}`);
    }
    const r = await p.evaluate(() => (window as any).desk.kriya.rect);
    assert.deepEqual([r.x, r.y, r.width], [1200, 644, 60]);
    // The icon is dragged: that is no click, and it is there again after a reload.
    await p.mouse.move(1230, 674);
    await p.mouse.down();
    await p.mouse.move(700, 300, { steps: 4 });
    await p.mouse.up();
    await until(async () => (await p.evaluate(() => (window as any).desk.kriya.rect.x)) === 670, 'dragged');
    assert.equal(await liveMics(), 0, 'a drag does not talk');
    await p.reload();
    await until(async () => { const k = await p.evaluate(() => (window as any).desk.kriya); return k?.form === 'mini' && k.rect.x === 670; }, 'the same place');
    await p.click('.k-grow');
    assert.equal(await p.evaluate(() => (window as any).kriya.form()), 'float');
    assert.deepEqual(errors, []);
  });

  test('the same conversation as Classic: what is said there is here, the answer too, and what is on the screen goes along', async () => {
    await p.click('button[data-form="right"]');
    await front('test');
    await until(() => p.locator('.k-look', { hasText: 'Test Table, Budget.xlsx' }).isVisible(), 'looking at');
    await p.evaluate(() => (window as any).desk.point({ label: 'B4', rect: { x: 60, y: 200, w: 90, h: 24 } }));
    await until(() => p.locator('.k-pt', { hasText: 'B4' }).isVisible(), 'points at');
    await type('What is this?');
    await until(() => prompts().length === 1, 'the turn');
    assert.match(prompts()[0]!, /What is this\?\n\[on the screen\] \{"app":"test","name":"Test Table","file":"Budget\.xlsx","selected":"B4"/);
    d.store.postChat('user', 'Hello from Classic');
    d.store.postChat('assistant', 'Hello **there**.');
    await until(() => p.locator('.k-kri strong', { hasText: 'there' }).isVisible(), 'Classic’s messages');
    assert.equal(await p.locator('.k-you', { hasText: 'Hello from Classic' }).count(), 1);
    await front(null);
    await until(() => p.locator('.k-look', { hasText: 'your desktop' }).isVisible(), 'the desktop');
  });

  test('a Classic message during app work goes into it: one reply for both, and Undo is for the request here', async () => {
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    d.play(async (t, verb) => {
      await verb('app_open', { app: 'test' });
      await verb('app_do', { app: 'test', rev: 1, label: 'Adding one', commands: [{ add: 'one' }] });
      await gate;
      return t.steered.some((x) => /weather/.test(x)) ? 'One is in. It is sunny.' : 'One is in.';
    });
    await type('Add one');
    await until(async () => (await lines()).length === 1, 'the first change');
    await voice('thinking');
    assert.match((await p.locator('.k-word').first().textContent())!, /Working.*Adding one/);
    await shot('working');
    const { enqueue } = await import('../server/inbox.ts');
    d.store.postChat('user', 'What is the weather?');
    enqueue('you', 'What is the weather?');
    await p.waitForTimeout(150);
    assert.equal(d.kriya.turns.length, 1);
    go();
    await until(() => p.locator('.k-kri', { hasText: 'sunny' }).isVisible(), 'the answer to both');
    assert.equal(d.kriya.turns.length, 1, 'no second turn');
    await p.waitForTimeout(420);
    await p.click('[data-act="undo"]');
    await until(async () => !(await lines()).length, 'undone');
    await until(() => p.locator('.k-below', { hasText: 'Undone: Add one' }).isVisible(), 'said so');
    await p.waitForTimeout(420);
    await p.click('[data-act="redo"]');
    await until(async () => (await lines()).length === 1, 'back again');
  });

  test('Stop: at once, with one press; what was finished stays; Go on', async () => {
    d.play(async (_t, verb) => {
      await verb('app_open', { app: 'test' });
      await verb('app_do', { app: 'test', rev: 1, label: 'First', commands: [{ add: 'first' }] });
      await verb('app_do', { app: 'test', rev: 1, label: 'Second', commands: [{ wait: 1 }] });
      return 'never';
    });
    await type('Do two things');
    await until(() => p.locator('.k-word', { hasText: 'Second' }).first().isVisible(), 'the second step');
    const t0 = Date.now();
    await p.click('.k-ask .stop');
    await until(() => p.locator('.k-below', { hasText: 'Stopped' }).isVisible(), 'stopped');
    assert.ok(Date.now() - t0 < 700, `${Date.now() - t0} ms`);
    assert.deepEqual(await lines(), ['first']);
    await shot('stopped');
    d.play(add('second'));
    await p.waitForTimeout(420);
    await p.click('[data-act="go-on"]');
    await until(async () => (await lines()).length === 2, 'went on');
  });

  test('never pulled away: a change in another app has “Show me”; it goes there with one click', async () => {
    await front('test2');
    d.play(add('there', 'test'));
    await type('Add it to the table');
    await until(() => p.locator('[data-act="show"]').isVisible(), 'Show me');
    assert.equal(await p.evaluate(() => (window as any).desk.front().id), 'test2');
    await p.waitForTimeout(420);
    await p.click('[data-act="show"]');
    assert.equal(await p.evaluate(() => (window as any).desk.front().id), 'test');
    await until(async () => !(await p.locator('[data-act="show"]').count()), 'gone');
  });

  test('a question: in the window, or the icon’s box by itself; a script’s click decides nothing; No sends nothing', async () => {
    const script = async (t: { prompt: string }, verb: any) => {
      if (/said yes/.test(t.prompt)) return 'It is sent.';
      await verb('app_open', { app: 'test' });
      return (await verb('app_do', { app: 'test', rev: 1, label: 'Sending', commands: [{ send: 'priya@example.com' }] })).asked ? 'I have asked you.' : 'not asked';
    };
    d.play(script);
    await p.click('button[data-form="mini"]');
    await p.click('.k-mini .k-orb');
    await type('Send this', '.k-bub .k-ask textarea');
    await until(() => p.locator('.k-bub [data-act="yes"]').isVisible(), 'the question');
    await shot('question-mini');
    await p.waitForTimeout(420);
    await p.locator('[data-act="yes"]').evaluate((b: HTMLElement) => b.click());
    await p.waitForTimeout(150);
    assert.deepEqual(await lines(), []);
    await p.click('[data-act="yes"]');
    await until(async () => (await lines())[0] === 'sent to priya@example.com', 'sent once');
    await p.click('.k-grow');
    await type('Send it again');
    await until(() => p.locator('[data-act="no"]').isVisible(), 'asked again');
    await shot('question');
    await p.waitForTimeout(420);
    // AP1: Deny, and not right beside the yes.
    const [yes, no] = [(await p.locator('[data-act="yes"]').boundingBox())!, (await p.locator('[data-act="no"]').boundingBox())!];
    assert.equal(await p.textContent('[data-act="no"]'), 'Deny');
    assert.ok(no.x - yes.x - yes.width >= 20 || no.y >= yes.y + yes.height, JSON.stringify([yes, no]));
    if (process.env.DENY_SHOTS) for (const mode of ['light', 'dark']) await p.evaluate((m) => (document.documentElement.dataset.theme = m), mode), await p.waitForTimeout(250), await p.screenshot({ path: `${process.env.DENY_SHOTS}/os-desktop-question-${mode}.png` });
    await p.click('[data-act="no"]');
    await until(async () => !(await p.locator('[data-act="no"]').count()), 'answered');
    assert.equal((await lines()).length, 1);
  });

  test('Kriya’s other questions (a page to publish) are here too, with a real click', async () => {
    await p.click('button[data-form="left"]');
    const { approval_id } = d.canvas.requestApproval({ title: 'Publish the page?', details: 'For everyone with the link.' });
    await until(() => p.locator('.k-q', { hasText: 'Publish the page?' }).isVisible(), 'the card');
    await p.waitForTimeout(420);
    await p.click('[data-act="a-yes"]');
    await until(() => d.store.state.approvals.find((a) => a.id === approval_id)?.status === 'approved', 'approved');
    await until(() => p.locator('.k-line', { hasText: 'You said yes: Publish the page?' }).isVisible(), 'a line');
  });

  test('hold to talk: Space from down to up; the microphone is shut before and after; a short touch sends nothing', async () => {
    assert.equal(await said(), 'Ready');
    assert.equal(await liveMics(), 0);
    words = 'Add a row';
    await p.click('#bar');
    await p.keyboard.down('Space');
    await voice('recording');
    await until(async () => (await liveMics()) === 1, 'the microphone');
    await shot('listening');
    await p.evaluate(() => (window as any).__say(0.6));
    await p.waitForTimeout(1500); // a pause in it does not end it
    assert.equal(prompts().length, 0);
    await p.keyboard.up('Space');
    await until(() => prompts().length === 1, 'sent');
    assert.match(prompts()[0]!, /^\[you \(spoken\)[^\n]*\]\nAdd a row/);
    await until(async () => (await liveMics()) === 0, 'shut again');
    await until(() => spoken.some((s) => /Done/.test(s)), 'the answer to a spoken request is spoken');
    await p.keyboard.press('Space');
    await until(() => p.locator('.k-word', { hasText: 'Hold it while you talk' }).first().isVisible(), 'said how');
    assert.equal(prompts().length, 1);
    // The round button does the same.
    const o = (await p.locator('.k-ask .k-orb').boundingBox())!;
    await p.mouse.move(o.x + 20, o.y + 20);
    await p.mouse.down();
    await voice('recording');
    await p.waitForTimeout(700);
    await p.mouse.up();
    await until(() => prompts().length === 2, 'sent by the button');
    await voice('ready');
    // Esc throws it away.
    await p.keyboard.down('Space');
    await voice('recording');
    await p.waitForTimeout(500);
    await p.keyboard.press('Escape');
    await p.keyboard.up('Space');
    await p.waitForTimeout(400);
    assert.equal(prompts().length, 2);
    assert.equal(await liveMics(), 0);
  });

  test('let go while the microphone is still opening: it does not stay open', async () => {
    await p.evaluate(() => {
      const now = navigator.mediaDevices.getUserMedia;
      navigator.mediaDevices.getUserMedia = async (c) => (await new Promise((r) => setTimeout(r, 900)), now.call(navigator.mediaDevices, c));
    });
    await p.click('#bar');
    await p.keyboard.down('Space');
    await until(async () => (await said()) === 'Opening the microphone', 'it does not say Listening before it does');
    await p.waitForTimeout(400);
    await p.keyboard.up('Space');
    await until(() => p.locator('.k-word', { hasText: 'still opening' }).isVisible(), 'says so');
    await until(async () => (await p.evaluate(() => ((window as any).__mics ?? []).length)) === 1, 'it opened late');
    await until(async () => (await liveMics()) === 0, 'and is shut');
    await voice('ready');
    assert.equal(prompts().length, 0);
  });

  test('Space inside a text field is a space, in the desk and in Kriya’s own line', async () => {
    for (const at of ['#field', '#kriya > .k-ask textarea']) {
      if (at === '#field') await front('test');
      await p.focus(at);
      await p.keyboard.type('a b');
      assert.equal(await p.inputValue(at), 'a b');
      assert.equal(await liveMics(), 0);
    }
    assert.equal(await said(), 'Ready');
    // Walking with the keyboard, Space presses the button one is on.
    await p.click('#bar');
    await p.focus('button[data-form="left"]');
    await p.keyboard.press('Tab');
    await p.keyboard.press('Space');
    assert.equal(await p.evaluate(() => (window as any).kriya.form()), 'right');
    assert.equal(await liveMics(), 0);
  });

  /** A quiet sound of so many seconds. */
  const wav = (secs: number) => {
    const n = Math.round(8000 * secs) * 2;
    const b = Buffer.alloc(44 + n);
    b.write('RIFF', 0), b.writeUInt32LE(36 + n, 4), b.write('WAVEfmt ', 8), b.writeUInt32LE(16, 16), b.writeUInt16LE(1, 20), b.writeUInt16LE(1, 22), b.writeUInt32LE(8000, 24), b.writeUInt32LE(16000, 28), b.writeUInt16LE(2, 32), b.writeUInt16LE(16, 34), b.write('data', 36), b.writeUInt32LE(n, 40);
    for (let i = 0; i < n / 2; i++) b.writeInt16LE(Math.round(900 * Math.sin(i / 5)), 44 + i * 2);
    return b;
  };
  const picture = async (name: string) => {
    if (!process.env.CHAT_SHOTS) return;
    for (const t of ['light', 'dark']) await p.evaluate((x) => (document.documentElement.dataset.theme = x), t), await p.screenshot({ path: `${process.env.CHAT_SHOTS}/${name}-${t}.png` });
    await p.evaluate(() => (document.documentElement.dataset.theme = 'light'));
  };
  const down = async () => (await p.keyboard.down('Space'), await voice('recording'));

  test('the words are there while they are said, in all three ways to talk, and go as they were said', async () => {
    for (const w of ['hold', 'press', 'hands']) {
      await talkBy(w);
      if (w !== 'hands') await down();
      if (w === 'press') await p.keyboard.up('Space');
      if (w === 'hands') await until(async () => (await said()) === 'Listening', 'it listens');
      words = `add a ${w} row`;
      await p.evaluate(() => (window as any).__say(2.6));
      await until(() => p.locator('#kriya .k-draft', { hasText: words }).isVisible(), `${w}: the words, live`);
      if (w === 'hold') await picture('desktop-10-live');
      if (w === 'hold') await p.keyboard.up('Space');
      if (w === 'press') await p.keyboard.press('Space');
      await until(() => prompts().some((x) => x.includes(words)), `${w}: sent`, 12_000);
      await until(() => p.locator('#kriya .k-draft').isHidden(), `${w}: the message has taken their place`);
      await voice(w === 'hands' ? 'listening' : 'ready');
    }
  });

  test('the last word: it goes on recording a moment after one lets go', async () => {
    words = 'to the end';
    await down();
    await p.evaluate(() => {
      const w = window as any;
      const [t] = w.__mics.slice(-1);
      const stop = t.stop.bind(t);
      w.__up = 0;
      addEventListener('keyup', () => (w.__up = performance.now()), true);
      t.stop = () => ((w.__shut = performance.now()), stop());
    });
    await p.waitForTimeout(700);
    await p.keyboard.up('Space');
    await until(() => p.evaluate(() => (window as any).__shut), 'the microphone goes off');
    const ms = await p.evaluate(() => (window as any).__shut - (window as any).__up);
    assert.ok(ms >= 290 && ms < 900, `${ms} ms`);
    await until(() => prompts().some((x) => x.includes('to the end')), 'sent');
  });

  test('a press while Kriya reads an answer aloud: it stops reading and listens', async () => {
    voiceOf = wav(6);
    words = 'first';
    await down();
    await p.waitForTimeout(500);
    await p.keyboard.up('Space');
    await voice('speaking');
    await down(); // its own voice is not another window's: this press was swallowed
    words = 'second';
    await p.waitForTimeout(500);
    await p.keyboard.up('Space');
    await until(() => prompts().some((x) => x.includes('second')), 'the second is heard');
  });

  test('read replies aloud, off: the answer to spoken words is only written', async () => {
    await p.click('.k-gear');
    await p.click('.kw-pop [data-aloud]');
    await p.keyboard.press('Escape');
    words = 'quietly';
    await down();
    await p.waitForTimeout(500);
    await p.keyboard.up('Space');
    await p.locator('#kriya .k-kri', { hasText: 'Done.' }).waitFor();
    await p.waitForTimeout(400);
    assert.deepEqual(spoken, []);
  });

  test('a recording that could not be sent is kept and offered again: the same sound, one message', async () => {
    const sent: number[] = [];
    let broken = true;
    await ctx.route('**/api/voice/transcribe', (r) => (sent.push(r.request().postDataBuffer()?.length ?? 0), broken ? r.abort('connectionreset') : r.fulfill({ json: { text: 'keep this' } })));
    await down();
    await p.waitForTimeout(900);
    await p.keyboard.up('Space');
    const again = p.locator('#kriya .vf-resend');
    await again.waitFor();
    assert.match((await p.locator('.k-word').first().textContent())!, /recording is kept/);
    await picture('desktop-14-resend');
    await p.reload(); // it is on this device, not in the page
    await p.waitForFunction(() => (window as any).ready);
    await again.waitFor();
    broken = false;
    const was = sent.at(-1);
    await again.click();
    await until(() => prompts().filter((x) => x.includes('keep this')).length === 1, 'sent once');
    assert.equal(sent.at(-1), was, 'the same recording');
    await again.waitFor({ state: 'hidden' });
    assert.equal(d.store.chatMessages(50).filter((m: any) => m.role === 'user').length, 1);
  });

  test('press to start, press to end: Space, Ctrl+Alt+K, the clicker; text is spoken only for what was spoken', async () => {
    await p.click('button[data-form="right"]');
    await talkBy('press'); // the gear keeps the focus: Space talks all the same
    words = 'One';
    await p.keyboard.press('Space');
    await voice('recording');
    await p.waitForTimeout(600);
    await p.keyboard.press('Space');
    await until(() => prompts().length === 1, 'by Space');
    await voice('ready');
    words = 'Two';
    await p.focus('#kriya > .k-ask textarea'); // Ctrl+Alt+K works while typing too
    await p.keyboard.press('Control+Alt+KeyK');
    await voice('recording');
    await p.waitForTimeout(600);
    await p.keyboard.press('Control+Alt+KeyK');
    await until(() => prompts().length === 2, 'by Ctrl+Alt+K');
    await voice('ready');
    words = 'Three';
    const click = () => d.bus.publish({ type: 'clicker', machine: 'm', label: 'Clicker', ev: { type: 'action', action: 'talk' } } as any);
    click();
    await voice('recording');
    await p.waitForTimeout(600);
    click();
    await until(() => prompts().length === 3, 'by the clicker');
    await until(() => spoken.length === 3, 'each answer was spoken');
    const n = spoken.length;
    await type('Typed');
    await until(() => prompts().length === 4, 'typed');
    await p.waitForTimeout(300);
    assert.equal(spoken.length, n);
  });

  test('hands-free: muted until the person turns it on; a sentence ends by itself; “Stop.” stops; Mute shuts the microphone', async () => {
    await p.click('button[data-form="right"]');
    await talkBy('hands');
    await until(async () => (await said()) === 'Listening', 'listening', 12_000);
    assert.equal(await liveMics(), 1);
    await shot('handsfree');
    let stopped = false;
    d.play(async (t, verb) => { await verb('app_open', { app: 'test' }); await verb('app_do', { app: 'test', rev: 1, label: 'Waiting', commands: [{ wait: 1 }] }); stopped = t.over; return ''; });
    words = 'Add a long list';
    await p.evaluate(() => (window as any).__say(0.6));
    await until(() => prompts().length === 1, 'the sentence', 12_000);
    await until(() => p.locator('.k-ask .stop').isVisible(), 'working');
    words = 'Stop.';
    await p.waitForTimeout(500);
    await p.evaluate(() => (window as any).__say(0.4));
    await until(() => p.locator('.k-below', { hasText: 'Stopped' }).isVisible(), 'stopped by voice', 12_000);
    assert.equal(prompts().length, 1, 'no model heard it');
    await p.click('.k-ask .k-orb');
    await voice('muted');
    assert.equal(await liveMics(), 0);
    await shot('muted');
    // A new window never starts with an open microphone.
    await p.reload();
    await voice('muted');
    assert.equal(await liveMics(), 0);
    void stopped;
  });

  test('in the desktop app, Ctrl+Alt+K from another program: a sentence while the desk is hidden, then the microphone is shut and the shell is told', async () => {
    await ctx.addInitScript(() => {
      const w = window as any;
      w.shellCalls = [];
      w.kriyaUniverse = { onEvent: (f: any) => (w.shell = f), call: async (n: string) => (w.shellCalls.push(n), n === 'info' ? { platform: 'linux', hold: null, away: null } : undefined) };
    });
    await p.reload();
    await p.waitForFunction(() => (window as any).shell && (window as any).desk?.kriya);
    const tell = (m: object) => p.evaluate((x) => (window as any).shell(x), m);
    const done = () => p.evaluate(() => (window as any).shellCalls.filter((n: string) => n === 'talk-done').length);
    await tell({ type: 'shown', on: true });
    await tell({ type: 'shown', on: false });
    for (const [i, way] of (['hold', 'hands'] as const).entries()) {
      if (way === 'hands') {
        await tell({ type: 'shown', on: true });
        await p.click('button[data-form="right"]');
        await talkBy('hands');
        await until(() => p.locator('.k-orb[aria-label="Mute"]').first().isVisible(), 'it listens');
        await p.click('.k-ask .k-orb');
        await tell({ type: 'shown', on: false });
      }
      assert.equal(await liveMics(), 0, way);
      words = `From outside, ${way}`;
      await tell({ type: 'talk', hidden: true });
      await until(async () => (await liveMics()) === 1, `${way}: it listens`);
      await p.waitForTimeout(600);
      await tell({ type: 'talk', hidden: true });
      await until(() => prompts().length === i + 1, `${way}: sent`);
      await until(async () => (await done()) === i + 1, `${way}: the shell is told`);
      assert.equal(await liveMics(), 0, way);
    }
    assert.equal(await p.locator('#kriya[data-voice="muted"]').count(), 1, 'muted, as it was before');
  });

  test('two windows: only one listens, in every way of talking', async () => {
    const q = await ctx.newPage();
    await q.goto(`${d.base}/kriya-stub`);
    await q.waitForSelector('#kriya[data-voice="muted"]');
    assert.match((await q.locator('.k-word').first().textContent())!, /Not listening.*another window/);
    await q.click('#bar');
    await q.keyboard.down('Space');
    await q.waitForTimeout(300);
    assert.equal(await q.evaluate(() => ((window as any).__mics ?? []).length), 0);
    await q.keyboard.up('Space');
    await p.close();
    await q.waitForSelector('#kriya[data-voice="ready"]'); // the first one is gone: this one may
  });

  test('it steps aside for what the person is in, and comes back', async () => {
    await front('test');
    const r = () => p.evaluate(() => (window as any).desk.kriya.rect);
    const home = await r();
    await p.evaluate(({ x, y }) => (window as any).desk.point({ label: 'K9', rect: { x: x + 100, y: y + 60, w: 90, h: 24 } }), home);
    await until(async () => (await r()).x !== home.x || (await r()).y !== home.y, 'aside');
    const [a, c] = [await r(), await p.locator('#cell').boundingBox()];
    assert.ok(a.x + a.width <= c!.x || a.x >= c!.x + c!.width || a.y + a.height <= c!.y || a.y >= c!.y + c!.height, JSON.stringify([a, c]));
    await p.evaluate(() => (window as any).desk.point({ label: 'A1', rect: { x: 40, y: 110, w: 90, h: 24 } }));
    await until(async () => (await r()).x === home.x, 'back');
  });

  test('Kriya is restarted in the middle of a request: the window says so, and it is done again with one click', async () => {
    d.play(async (_t, verb) => (await verb('app_open', { app: 'test' }), await verb('app_do', { app: 'test', rev: 1, label: 'Waiting', commands: [{ wait: 1 }] }), ''));
    await type('Add one');
    await until(() => p.locator('.k-ask .stop').isVisible(), 'working');
    const saved = d.universe._test.saved();
    assert.equal(saved.open.length, 1);
    d.universe._test.crash();
    d.kriya.now!.over = true;
    d.kriya.now = null; // its engine went too
    d.universe.restore();
    await until(() => p.locator('.k-below', { hasText: 'Kriya was restarted before this was done' }).isVisible(), 'said');
    await shot('restarted');
    d.play(add('one'));
    await p.waitForTimeout(420);
    await p.click('[data-act="cut-go"]');
    await until(async () => (await lines()).length === 1, 'done');
  });

  for (const [width, height] of [[390, 844], [360, 740]] as const) {
    test(`phone ${width}x${height}: the conversation is a tab, the round button talks, the strip shows the answer with Undo`, async () => {
      await open('?phone', { viewport: { width, height }, hasTouch: true, isMobile: true });
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      d.play(add('from the phone'));
      await type('Add from the phone', '#kriya .k-ask textarea');
      await until(() => p.locator('.k-kri', { hasText: 'from the phone' }).isVisible(), 'the answer');
      if (width === 390) await shot('kriya', { phone: true });
      // Every button is hit 44 px high; the line's own two reach over the edge of the conversation.
      const low = await p.evaluate(() => [...document.querySelectorAll('#kriya button')].filter((b: any) => b.checkVisibility() && !b.closest('.k-follow-pill')).filter((b) => { const r = b.getBoundingClientRect(); const x = r.x + r.width / 2; const hits = (y: number) => b.contains(document.elementFromPoint(x, y)); let [t, e] = [r.y + r.height / 2, r.y + r.height / 2]; while (hits(t - 1)) t--; while (hits(e + 1)) e++; return e - t < 42.5; }).map((b) => b.textContent || b.getAttribute('aria-label')));
      assert.deepEqual(low, []);
      await p.click('#t-d');
      await until(() => p.locator('#strip [data-act="undo"]').isVisible(), 'the strip');
      if (width === 390) await shot('desktop-strip', { phone: true });
      await p.waitForTimeout(420);
      await p.click('#strip [data-act="undo"]');
      await until(async () => !(await lines()).length, 'undone');
      words = 'Add by voice';
      const o = (await p.locator('#talk .k-orb').boundingBox())!;
      await p.mouse.move(o.x + 20, o.y + 20);
      await p.mouse.down();
      await until(() => p.locator('#strip', { hasText: 'Recording' }).isVisible(), 'recording');
      if (width === 390) await shot('listening', { phone: true });
      await p.waitForTimeout(700);
      await p.mouse.up();
      await until(() => prompts().length === 2, 'sent');
      assert.equal(await liveMics(), 0);
      assert.deepEqual(errors, []);
    });
  }
});
