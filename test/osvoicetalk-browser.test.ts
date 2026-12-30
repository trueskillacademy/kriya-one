import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { sleep, voiceKriya, type VoiceKriya } from './osvoice-one.ts';

// The OS view tells the server where the person is, and says what is for it: a result they waited for, a question that waits,
// an error. Beside Classic only one of them speaks. (test/osvoice-one.ts: a whole Kriya with the stub master.)

describe('what the OS view says aloud', () => {
  let k: VoiceKriya;
  before(async () => void (k = await voiceKriya({ replyWindow: 0 }))); // what comes later is no longer the conversation
  after(async () => void (await k?.close()));
  beforeEach(async () => {
    for (const p of k.ctx.pages()) await p.close();
    k.said.length = 0; // after that: a page may still ask for a line while it closes
  });
  const LATER = 'Started it, I will tell you when it is done.';

  test('it tells the server when it is in view and in focus, once for each change, and again after a break in the stream', async () => {
    const p = await k.ctx.newPage();
    const told: any[] = [];
    p.on('request', (r) => r.url().endsWith('/api/panel/active') && told.push({ ...r.postDataJSON(), tab: !!r.headers()['x-upa-origin'] }));
    await p.goto(`${k.base}/universe`);
    await k.until(() => told.length, 'told at the start');
    assert.deepEqual(told.at(-1), { visible: true, focused: true, clickers: [], tab: true });
    await sleep(500);
    told.length = 0;
    await k.focus(p, false);
    await k.until(() => told.length === 1, 'the focus went');
    assert.equal(told[0].focused, false);
    await p.evaluate(() => (dispatchEvent(new Event('blur')), document.dispatchEvent(new Event('visibilitychange'))));
    await p.evaluate(() => localStorage.setItem('upa.clicker.here', JSON.stringify(['m1'])));
    await sleep(1500);
    assert.equal(told.length, 1, 'nothing changed: nothing is sent, and nothing runs by itself');
    await k.focus(p, true);
    await k.until(() => told.length === 2, 'and came back');
    assert.deepEqual(told[1].clickers, ['m1'], 'the machine whose clicker this browser chose');
    await p.evaluate(() => localStorage.removeItem('upa.clicker.here'));
    told.length = 0;
    await k.restart();
    await k.until(() => told.length, 'after the server was away', 15_000);
  });

  test('asked by voice: the answer, and the result that comes later, in this window only', async () => {
    const c = await k.classic();
    const p = await k.os();
    await k.talk(p, 'watch job1');
    await k.until(() => k.said.length === 1, 'the answer');
    await k.type(p, 'What is new?'); // something else, typed: its answer is not said
    await k.unasked('unwatch job1');
    await k.until(() => k.said.length === 2, 'the result');
    await sleep(1200);
    assert.deepEqual([k.texts(p), k.texts(c)], [[LATER, 'job1 is done.'], []]);
  });

  test('the window was loaded again meanwhile: the result is still said, once; with “Read replies aloud” off it is not', async () => {
    let p = await k.os();
    await k.talk(p, 'watch job2'), await k.until(() => k.said.length === 1, 'the answer');
    await k.type(p, 'What is new?');
    await p.close();
    p = await k.os();
    await k.unasked('unwatch job2');
    await k.until(() => k.texts(p).includes('job2 is done.'), 'the result, here');
    await k.talk(p, 'watch job3'), await k.until(() => k.said.length === 3, 'the answer');
    await sleep(400);
    await p.click('#kriya .k-gear');
    await p.click('.kw-pop [data-aloud]');
    await p.keyboard.press('Escape');
    await k.unasked('unwatch job3');
    await p.locator('#kriya .k-kri', { hasText: 'reports job3' }).waitFor();
    await sleep(800);
    assert.equal(k.said.length, 3);
    await p.evaluate(() => localStorage.setItem('kriya-os-talk', JSON.stringify({ way: 'press' })));
  });

  test('typed: a result that comes later is not said', async () => {
    const p = await k.os();
    // Older updates still wait from the tests before, and one is read after a quiet moment in focus: that is not what is meant here.
    const readUpdates = (on: boolean) => p.evaluate(async (o) => (await import('/ui/universe/kriya/talknow.js' as any)).talkNow().updates.setAloud(o), on);
    await readUpdates(false);
    await p.fill('#kriya textarea', 'watch job4'), await p.press('#kriya textarea', 'Enter');
    await p.locator('#kriya .k-kri', { hasText: 'Watching job4' }).waitFor();
    await sleep(400);
    await k.unasked('unwatch job4');
    await p.locator('#kriya .k-kri', { hasText: 'reports job4' }).waitFor();
    await sleep(2500);
    assert.deepEqual(k.texts(), []);
    await readUpdates(true);
  });

  test('a question that waits is said where it was asked by voice, and not in Classic beside it', async () => {
    const c = await k.classic();
    const p = await k.os();
    await k.talk(p, 'publish the post');
    await k.until(() => k.said.length >= 2, 'both');
    await sleep(1000);
    assert.deepEqual([k.texts(p).sort(), k.texts(c)], [['Approval needed: Publish the weekend post. Double-press to answer.', 'I need your approval to publish the weekend post.'], []]);
  });

  // Replies are held for a window whose agent is not the one on the screen (web/voicefocus.js): that is told by the launchpad, to
  // the pages in its frames. The OS view is one agent's own page and in nobody's frame, so nothing is ever held for it, and it
  // has no code for that. Should it be framed one day, this says so.
  test('the OS view is never out of focus for another agent: it stands in no frame, and no reply is held for it', async () => {
    const p = await k.ctx.newPage();
    const focus: string[] = [];
    p.on('request', (r) => /\/api\/voice\/(focus|unheard)/.test(r.url()) && focus.push(r.url()));
    await p.goto(`${k.base}/universe`);
    await k.until(() => p.evaluate(async () => !!(await import('/ui/universe/kriya/talknow.js' as any)).talkNow()?.feed.loaded), 'there');
    await p.evaluate(async () => (await import('/ui/universe/kriya/talknow.js' as any)).talkNow().setWay('press'));
    await k.focus(p, false); // another program is in front
    await k.talk(p, 'watch job9');
    await k.until(() => k.said.length === 1, 'said all the same');
    await k.unasked('unwatch job9');
    await k.until(() => k.said.length === 2, 'the result too');
    assert.deepEqual([await p.evaluate(() => window.parent === window), focus], [true, []]);
    assert.equal(((await (await k.ctx.request.get(`${k.base}/api/state`)).json()) as any).chat.some((m: any) => m.meta?.held), false);
    const c = await k.classic();
    assert.equal(await c.evaluate(() => [...document.querySelectorAll('iframe')].some((f) => /\/universe(\?|$)/.test(f.src))), false);
  });

  test('no errors in the page', () => assert.deepEqual(k.errors, []));
});
