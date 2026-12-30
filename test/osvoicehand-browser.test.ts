import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { sleep, voiceKriya, type VoiceKriya } from './osvoice-one.ts';

// The clicker in the OS view: about the page or the app on the screen, the music's volume, secure dictation and a TV's clicker
// helper. F7 is "answer" (a presenter's double press), F6 "talk", F8 "secure dictation".

describe('what a clicker does in the OS view', () => {
  let k: VoiceKriya;
  let p: Page;
  before(async () => {
    k = await voiceKriya();
    await k.ctx.addInitScript(() => {
      if (top !== window) return;
      localStorage.setItem('upa.clicker.seen', '1');
      const b = (key: string, action: string) => ({ input: { type: 'key', key }, gesture: 'press', action });
      localStorage.setItem('upa.clicker.map', JSON.stringify({ v: 3, bindings: [b('F7', 'answer'), b('F6', 'talk'), b('F9', 'dictate-secret'), b('F10', 'cancel'), b('F2', 'volume-up'), b('F4', 'volume-down')] }));
    });
  });
  after(async () => void (await k?.close()));
  beforeEach(async () => {
    for (const x of k.ctx.pages()) await x.close();
    p = await k.os();
    k.said.length = 0;
  });
  const talk = <T>(f: string) => p.evaluate(`import('/ui/universe/kriya/talknow.js').then((m) => (${f})(m.talkNow()))`) as Promise<T>;
  const show = async (title: string) => {
    const { item_id } = (await k.master('canvas_show', { title, html: `<!doctype html><title>${title}</title><h1>${title}</h1>` })) as any;
    await k.until(() => talk<boolean>(`(t) => t.feed.canvas.focus === '${item_id}'`), 'known here');
    await k.until(() => p.locator('#win-whiteboard.front .wb iframe.frame').count(), 'on the screen', 15_000);
    return item_id as string;
  };
  const say = async (words: string, key = 'F7') => {
    k.st.words = words;
    await p.keyboard.press(key);
    await p.locator('#kriya[data-voice="recording"]').waitFor();
    await sleep(600);
    await p.keyboard.press(key);
    await k.idle(p);
  };
  const sends = () => {
    const l: { id: string; text: string; voice: boolean }[] = [];
    p.on('request', (r) => {
      const m = r.url().match(/\/api\/canvas\/(\w+)\/send$/);
      if (m) l.push({ id: m[1]!, ...r.postDataJSON() });
    });
    return l;
  };

  test('a double press talks about the page on the screen; under the full-screen chat, or with nothing open, to Kriya', async () => {
    const sent = sends();
    await say('hello Kriya');
    await p.locator('#kriya .k-you', { hasText: 'hello Kriya' }).waitFor();
    assert.equal(sent.length, 0);
    const id = await show('Holiday plan');
    k.st.words = 'make the title bigger';
    await p.keyboard.press('F7');
    await p.locator('#kriya .k-talk', { hasText: 'About “Holiday plan”' }).waitFor();
    await k.shot(p, 'about-page');
    await sleep(600);
    await p.keyboard.press('F7');
    await k.until(() => sent.length === 1, 'sent about it');
    assert.deepEqual(sent[0], { id, text: 'make the title bigger', voice: true });
    await k.until(() => k.said.length > 1, 'and the answer is said');
    await sleep(500);
    await say('only for Kriya', 'F6'); // a single press is for Kriya
    await p.locator('#kriya .k-you', { hasText: 'only for Kriya' }).waitFor();
    await sleep(500);
    await p.click('#kriya .k-full-btn');
    await say('under the chat');
    await p.locator('#kriya .k-you', { hasText: 'under the chat' }).waitFor();
    assert.equal(sent.length, 1);
  });

  test('a question waits as well: a clear “approve” answers it, all else is about the page', async () => {
    const sent = sends();
    const id = await show('Price list');
    await k.ask('Print the list');
    await k.until(() => talk<boolean>('(t) => t.feed.pending().length === 1'), 'it waits');
    await say('put the prices in euros');
    await k.until(() => sent.length === 1, 'about the page');
    assert.deepEqual([sent[0]!.id, (await k.approvals())['Print the list'].status], [id, 'pending']);
    await sleep(400);
    await say('approve');
    await k.until(async () => (await k.approvals())['Print the list'].status === 'approved', 'approved');
    assert.equal(sent.length, 1);
  });

  test('the volume buttons: the open music player, 10 % a press; none open: nothing', async () => {
    let volume = 0.5;
    const set: number[] = [];
    await p.route('**/api/canvas/mus1', (r) => r.fulfill({ json: { state: { volume } } }));
    await p.route('**/api/canvas/mus1/state', (r) => (set.push((volume = r.request().postDataJSON().state.volume)), r.fulfill({ json: { ok: true } })));
    await p.keyboard.press('F2');
    await sleep(300);
    assert.equal(set.length, 0);
    await talk('(t) => void t.feed.canvas.items.push({ id: "mus1", kind: "tool", tool: "music-player", title: "Music" })');
    await p.keyboard.press('F2'), await p.keyboard.press('F2'), await p.keyboard.press('F4');
    await k.until(() => set.length === 3, 'three presses');
    assert.deepEqual(set, [0.6, 0.7, 0.6]);
    assert.match(await p.locator('.vol-ind').innerText(), /Music\s+60 %/);
    await k.shot(p, 'volume');
  });

  /** The server's side of secure dictation, played: what is said there, and what it was asked. */
  const vault = async (o: { heard?: string } = {}) => {
    const asked: string[] = [];
    await p.route('**/api/dictate/**', async (r) => {
      const u = new URL(r.request().url());
      asked.push(u.pathname.replace('/api/dictate/', ''));
      if (u.pathname.endsWith('/status')) return r.fulfill({ json: { focus: { kind: 'password' }, host: 'bank.example' } });
      if (u.pathname.endsWith('/start')) return r.fulfill({ json: { id: 'd1', kind: 'password', host: 'bank.example' } });
      if (u.pathname.endsWith('/take')) return r.fulfill({ json: { heard: true, length: 9, preview: '9 characters' } });
      if (u.pathname.endsWith('/enter')) return r.fulfill({ json: { ok: true, text: 'typed 9 characters' } });
      return r.fulfill({ json: { ok: true, value: o.heard } });
    });
    return asked;
  };
  const live = () => p.evaluate(() => ((window as any).__mics ?? []).filter((t: MediaStreamTrack) => t.readyState === 'live').length);
  const mics = () => p.evaluate(() => {
    const md = navigator.mediaDevices as any;
    const g = md.getUserMedia.bind(md);
    (window as any).__mics = [];
    md.getUserMedia = async (c: object) => { const s = await g(c); (window as any).__mics.push(...s.getAudioTracks()); return s; };
  });

  test('secure dictation: what is said goes only to its own address; not to the chat, a log, the store of recordings or the screen', async () => {
    const SECRET = 'Kr1ya_77#';
    k.st.words = SECRET; // were any of it transcribed the ordinary way, this would be heard
    const asked = await vault({ heard: SECRET });
    const bodies: string[] = [];
    const logs: string[] = [];
    p.on('console', (m) => logs.push(m.text()));
    p.on('request', (r) => !r.url().includes('/api/dictate/') && r.method() === 'POST' && bodies.push(`${r.url()} ${r.postData()?.slice(0, 300) ?? ''}`));
    await mics();
    const was = k.st.transcribed;
    await talk('(t) => t.setWay("hands")'); // hands-free would hear it
    await k.until(() => talk<boolean>('(t) => t.L.mic === "listening"'), 'hands-free listens');
    await p.keyboard.press('F9');
    await p.locator('.dx-card').waitFor();
    assert.equal(await live(), 0, 'nobody listens while the dialog is there');
    await k.shot(p, 'secure-dictation');
    await p.keyboard.press('F6'); // the clicker is the dialog's: speak
    await p.locator('.dx-speak.on').waitFor();
    assert.equal(await live(), 1, 'one microphone');
    await sleep(900);
    await p.keyboard.press('F6');
    await p.locator('.dx-count', { hasText: '9 characters' }).waitFor();
    for (const key of ['Control+Alt+k', 'Space']) await p.keyboard.press(key).catch(() => {});
    assert.equal(await talk('(t) => t.L.take'), false);
    if (await p.locator('.dx-speak.on').count()) await p.keyboard.press('F10');
    const seen = () => p.evaluate(() => document.documentElement.outerHTML + JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    assert.ok(!(await seen()).includes(SECRET), 'masked');
    // Looked at while the dialog is open: afterwards hands-free hears the made-up microphone again.
    assert.equal(await p.evaluate(async () => (await (await import('/ui/voicekeep.js' as any)).keptTakes()).length), 0);
    await p.locator('.dx-count', { hasText: /characters|Press Speak/ }).waitFor();
    await p.locator('[name="dx-enter"]').click();
    await p.locator('.dx-card').waitFor({ state: 'detached' });
    assert.ok(asked.includes('d1/take') && asked.includes('d1/enter'), asked.join());
    await k.until(() => talk<boolean>('(t) => t.L.mic === "listening"'), 'hands-free goes on');
    assert.equal(k.st.transcribed, was, 'never the ordinary way');
    assert.ok(![...bodies, ...logs, await seen(), fs.readFileSync(path.join(k.home, 'state', 'state.json'), 'utf8')].some((t) => t.includes(SECRET)));
    await talk('(t) => t.setWay("press")');
  });

  test('“secure dictation” said to Kriya opens it and is no message; a meeting stops the recording; closed: as before', async () => {
    await vault();
    await mics();
    await say('Secure dictation.', 'F6');
    await p.locator('.dx-card').waitFor();
    assert.equal(await p.locator('#kriya .k-you', { hasText: /secure dictation/i }).count(), 0);
    await p.locator('.dx-speak').click();
    await p.locator('.dx-speak.on').waitFor();
    await p.evaluate(async () => (await import('/ui/dictate.js' as any)).stopDictating());
    await k.until(async () => (await live()) === 0, 'off');
    assert.match(await p.locator('.dx-count').innerText(), /something else uses the microphone/);
    await p.keyboard.press('Escape');
    await p.locator('.dx-card').waitFor({ state: 'detached' });
    await say('hello again', 'F6');
    await p.locator('#kriya .k-you', { hasText: 'hello again' }).waitFor();
  });

  test('a text box is being spoken into: secure dictation does not open, says why, and leaves the box alone', async () => {
    const asked = await vault();
    const r = await talk<string[]>(`async (t) => {
      const log = [];
      const box = (window.__box = { name: 'A box', stop: (why) => log.push('stop ' + why) });
      await t.lend(box);
      const { openDictation } = await import('/ui/dictate.js');
      const at = performance.now();
      await openDictation();
      log.push(document.querySelector('.dx-card') ? 'open' : 'no dialog', t.L.app, t.L.note, performance.now() - at < 2000 ? 'at once' : 'late');
      return log;
    }`);
    assert.deepEqual([r[0], r[1], r[3]], ['no dialog', 'A box', 'at once'], r.join(' | '));
    assert.match(r[2]!, /text box is listening/);
    assert.deepEqual(asked, [], 'the server is not asked for it');
    // The box is done: it opens.
    await talk('async (t) => { t.giveBack(window.__box); await (await import("/ui/dictate.js")).openDictation(); }');
    await p.locator('.dx-card').waitFor();
    assert.equal(await talk('(t) => t.L.app'), 'Secure dictation');
    assert.equal(await talk('(t) => t.micTaken()'), 'Secure dictation', 'and no text box begins meanwhile');
    await p.keyboard.press('Escape');
    await p.locator('.dx-card').waitFor({ state: 'detached' });
  });

  test('a text box that waits for its turn counts too; one that gives up while it waits does not keep the microphone', async () => {
    await vault();
    const r = await talk<unknown[]>(`async (t) => {
      const { voice } = await import('/ui/voice.js');
      const { openDictation } = await import('/ui/dictate.js');
      const box = { name: 'A box', stop: () => {} };
      voice.state = 'busy'; // what was said to Kriya is still being written down
      const lent = t.lend(box);
      const opened = openDictation();
      await new Promise((r) => setTimeout(r, 120));
      voice.state = 'idle';
      await Promise.all([lent, opened]);
      const first = [!!document.querySelector('.dx-card'), t.L.app];
      t.giveBack(box);
      voice.state = 'busy';
      const again = t.lend(box);
      t.giveBack(box);
      voice.state = 'idle';
      await again;
      return [...first, t.L.app];
    }`);
    assert.deepEqual(r, [false, 'A box', null]);
  });

  /** Opened, and held at the server's answer to `at` while `meanwhile` happens. */
  const heldAt = async (q: Page, at: string, meanwhile: () => Promise<unknown>) => {
    const asked: string[] = [];
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    await q.route('**/api/dictate/**', async (r) => {
      const what = new URL(r.request().url()).pathname.replace('/api/dictate/', '');
      asked.push(what);
      if (what === at) await gate;
      await r.fulfill({ json: what === 'start' ? { id: 'd9', kind: 'password', host: 'bank.example' } : { focus: { kind: 'password' }, host: 'bank.example' } });
    });
    await q.evaluate(async () => void (await import('/ui/dictate.js' as any)).openDictation());
    await k.until(() => asked.includes(at), `asked for ${at}`);
    await meanwhile();
    go();
    await k.until(() => q.evaluate(async () => !(await import('/ui/dictate.js' as any)).dictationHas()), 'over');
    assert.equal(await q.locator('.dx-card').count(), 0, `${at}: it did not open`);
    assert.equal(await q.evaluate(async () => (await import('/ui/universe/kriya/talknow.js' as any)).talkNow().L.app), null, 'the microphone is given back');
    await q.unroute('**/api/dictate/**');
    return asked;
  };

  test('the page is hidden while secure dictation is still opening: it does not open afterwards', async () => {
    const hide = (on: boolean) => p.evaluate((h) => {
      for (const [n, v] of [['hidden', h], ['visibilityState', h ? 'hidden' : 'visible']] as const) Object.defineProperty(document, n, { configurable: true, get: () => v });
      document.dispatchEvent(new Event('visibilitychange'));
    }, on);
    await p.unroute('**/api/dictate/**');
    try {
      assert.ok(!(await heldAt(p, 'status', () => hide(true))).includes('start'), 'not even begun at the server');
      await hide(false);
      // Back again before it was ready: still not. What the server had begun is ended.
      const asked = await heldAt(p, 'start', async () => (await hide(true), await hide(false)));
      await k.until(() => asked.includes('d9/cancel'), 'ended at the server');
    } finally {
      await hide(false);
    }
  });

  test('the desktop app locks or hides its window while secure dictation is still opening: the same', async () => {
    const q = await k.ctx.newPage();
    await q.addInitScript(() => {
      const w = window as any;
      w.kriyaUniverse = { onEvent: (f: any) => (w.shell = f), call: async (n: string) => (n === 'info' ? { platform: 'linux', hold: null, away: null } : undefined) };
    });
    await q.goto(`${k.base}/universe`);
    await k.until(() => q.evaluate(async () => !!(window as any).shell && !!(await import('/ui/universe/kriya/talknow.js' as any)).talkNow()?.feed.loaded), 'the OS view is there', 15_000);
    const tell = (m: object) => q.evaluate((x) => (window as any).shell(x), m);
    await tell({ type: 'shown', on: true });
    await heldAt(q, 'start', async () => (await tell({ type: 'away', why: 'locked' }), await tell({ type: 'away', why: null })));
    await heldAt(q, 'status', async () => (await tell({ type: 'shown', on: false }), await tell({ type: 'shown', on: true })));
    await q.close();
  });

  test('asked about a password field only while a browser is on the screen: not a request while idle', async () => {
    const asked = await vault();
    await sleep(3200);
    assert.deepEqual(asked, []);
    await talk('async (t) => { t.feed.canvas.items.push({ id: "web1", kind: "tool", tool: "web-browser", title: "Web", state: {} }); }');
    await p.evaluate(async () => {
      const { watchLive, initDictate } = await import('/ui/dictate.js' as any);
      initDictate({ focusedItem: () => (window as any).__web && { id: 'web1', kind: 'tool', tool: 'web-browser', state: {} }, onlyLive: true, toast: () => {} });
      (window as any).__web = true;
      watchLive();
    });
    await p.locator('.dx-fab', { hasText: 'Dictate password' }).waitFor();
    await k.shot(p, 'dictate-button');
    await p.evaluate(async () => (((window as any).__web = false), (await import('/ui/dictate.js' as any)).watchLive()));
    await p.locator('.dx-fab').waitFor({ state: 'detached' });
    const m = asked.length;
    await sleep(3200);
    assert.equal(asked.length, m);
  });

  test('TV mode: the clicker helper of the TV’s computer is asked only then; Classic’s stored choice', async () => {
    let asked = 0;
    await k.ctx.route('http://127.0.0.1:7979/**', (r) => (asked++, r.fulfill({ contentType: 'text/event-stream', headers: { 'access-control-allow-origin': '*' }, body: 'retry: 60000\n\n' })));
    await p.reload();
    await p.locator('#kriya .k-gear').click();
    await sleep(500);
    assert.equal(asked, 0);
    const sw = p.locator('.kw-pop [data-tv]');
    assert.equal(await sw.getAttribute('aria-checked'), 'false');
    await sw.click();
    await k.until(() => asked > 0, 'connected');
    assert.deepEqual([await sw.getAttribute('aria-checked'), await p.evaluate(() => localStorage.getItem('upa.tv'))], ['true', '1']);
    const c = await k.classic();
    assert.equal(await c.evaluate(() => document.body.classList.contains('tv')), true);
    await c.close();
    await sw.click();
    assert.equal(await p.evaluate(async () => (await import('/ui/clicker.js' as any)).bridgeStatus().state), 'off');
  });

  test('no errors in the page', () => assert.deepEqual(k.errors, []));
});
