import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { sleep, voiceKriya, type VoiceKriya } from './osvoice-one.ts';

// Approving with the clicker or by a spoken answer in the OS view, with Classic's safeguards (web/voiceapprove.js): only the one
// that is meant, only by a press of the person's own, never on an unclear answer. F9 is "approve", F10 "request changes",
// F7 "answer" (a presenter's double press).

describe('approvals by the clicker and by voice in the OS view', () => {
  let k: VoiceKriya;
  let p: Page;
  before(async () => {
    k = await voiceKriya();
    await k.ctx.addInitScript(() => {
      if (top !== window || localStorage.getItem('upa.clicker.map')) return;
      localStorage.setItem('upa.clicker.seen', '1');
      const b = (key: string, action: string) => ({ input: { type: 'key', key }, gesture: 'press', action });
      localStorage.setItem('upa.clicker.map', JSON.stringify({ v: 3, bindings: [b('F9', 'approve'), b('F10', 'changes'), b('F7', 'answer'), b('F6', 'talk')] }));
    });
  });
  after(async () => void (await k?.close()));
  beforeEach(async () => {
    for (const x of k.ctx.pages()) await x.close();
    p = await k.os();
    for (const a of Object.values(await k.approvals())) if (a.status === 'pending') await decide(p, a.id);
    await k.until(async () => (await waiting()) === 0, 'none waits');
    k.said.length = 0;
  });
  const decide = (x: Page, id: string) => x.evaluate(async (i) => (await import('/ui/app/api.js' as any)).api(`/api/approvals/${i}`, { decision: 'changes', comment: 'cleared' }), id);
  const waiting = (x = p) => x.evaluate(async () => (await import('/ui/universe/kriya/talknow.js' as any)).talkNow().feed.pending().length) as Promise<number>;
  const ask = async (title: string, o: object = {}) => {
    const n = await waiting();
    const r = await k.ask(title, o);
    await k.until(async () => (await waiting()) === n + 1, `${title} waits`);
    return r.approval_id as string;
  };
  const how = async (title: string) => (await k.approvals())[title]!;
  const note = () => p.locator('#kriya .k-talk').innerText();
  const told = (t: RegExp) => k.until(async () => t.test(await note()), `told ${t}`);
  const say = async (words: string, key = 'F6') => {
    k.st.words = words;
    await p.keyboard.press(key);
    await p.locator('#kriya[data-voice="recording"]').waitFor();
    await sleep(600);
    await p.keyboard.press(key);
    await k.idle(p);
  };

  test('the clicker: the title is said first, the second press approves it; once', async () => {
    await ask('Publish post one');
    await p.keyboard.press('F9');
    await told(/Approve “Publish post one”\? Press approve again to confirm/);
    assert.equal((await how('Publish post one')).status, 'pending');
    await k.until(() => k.texts(p).some((t) => t.startsWith('Approve “Publish post one”?')), 'said');
    await k.shot(p, 'approve-press');
    await p.keyboard.press('F9');
    await k.until(async () => (await how('Publish post one')).status === 'approved', 'approved');
    await p.keyboard.press('F9');
    await told(/No approval waiting|Approved: Publish post one/);
  });

  test('two wait: a press names the newest; another that comes between the presses is asked about anew', async () => {
    await ask('Send letter A'), await ask('Send letter B');
    await p.keyboard.press('F9');
    await told(/Approve “Send letter B”\? .*\(1 more waiting\)/);
    await ask('Send letter C');
    await p.keyboard.press('F9');
    await told(/Approve “Send letter C”\? .*\(2 more waiting\)/);
    await sleep(400);
    for (const t of ['A', 'B', 'C']) assert.equal((await how(`Send letter ${t}`)).status, 'pending', t);
  });

  test('a press that is not the person’s own decides nothing: a script’s key, and one an app’s page hands over', async () => {
    await ask('Delete the archive');
    const fake = () => p.evaluate(() => {
      for (const t of ['keydown', 'keyup']) dispatchEvent(new KeyboardEvent(t, { key: 'F9', bubbles: true }));
      postMessage({ upa: 'clicker-key', key: 'F9', code: 'F9' }, '*');
      postMessage({ type: 'upa:key', key: 'F9' }, '*');
    });
    await fake(), await sleep(400), await fake();
    await sleep(900);
    assert.equal((await how('Delete the archive')).status, 'pending');
    assert.doesNotMatch(await note(), /Approve “/, 'not even asked');
    // One real press and a made-up one are not two.
    await p.keyboard.press('F9');
    await told(/Press approve again/);
    await fake();
    await sleep(900);
    assert.equal((await how('Delete the archive')).status, 'pending');
  });

  test('a spoken answer after the double press: approve, with a comment; unclear words decide nothing and go nowhere', async () => {
    await ask('Book the hall');
    const turns = async () => (await p.locator('#kriya .k-you').count());
    const n = await turns();
    k.st.words = 'maybe the other one';
    await p.keyboard.press('F7');
    await p.locator('#kriya .k-talk', { hasText: 'Say “approve”' }).waitFor();
    await k.shot(p, 'approve-answer');
    await sleep(600);
    await p.keyboard.press('F7');
    await told(/Nothing was decided/);
    assert.equal((await how('Book the hall')).status, 'pending');
    assert.equal(await turns(), n, 'the words were an answer, not a message');
    await say('approve, but only for Friday', 'F7');
    await k.until(async () => (await how('Book the hall')).status === 'approved', 'approved');
    assert.equal((await how('Book the hall')).comment, 'only for Friday');
  });

  test('two wait and the answer does not name one: it asks which; the name decides that one', async () => {
    await ask('Pay the plumber'), await ask('Renew the domain');
    await say('approve', 'F7');
    await told(/2 approvals are waiting/);
    assert.deepEqual([(await how('Pay the plumber')).status, (await how('Renew the domain')).status], ['pending', 'pending']);
    await say('approve the plumber'); // as an ordinary sentence
    await k.until(async () => (await how('Pay the plumber')).status === 'approved', 'the plumber');
    assert.equal((await how('Renew the domain')).status, 'pending');
  });

  test('decided somewhere else, or come only while one speaks: the answer is not for it', async () => {
    const id = await ask('Move the server');
    k.st.words = 'approve';
    await p.keyboard.press('F7');
    await p.locator('#kriya[data-voice="recording"]').waitFor();
    await decide(p, id);
    await ask('Wipe the disk');
    await sleep(600);
    await p.keyboard.press('F7');
    await told(/decided already/);
    assert.equal((await how('Wipe the disk')).status, 'pending');
    await decide(p, (await how('Wipe the disk')).id);
    await k.until(async () => (await waiting()) === 0, 'none');
    // An ordinary “approve” that was begun before the question came.
    await p.keyboard.press('F6');
    await p.locator('#kriya[data-voice="recording"]').waitFor();
    await ask('Close the account');
    await sleep(600);
    await p.keyboard.press('F6');
    await told(/came before the question/);
    assert.equal((await how('Close the account')).status, 'pending');
  });

  test('request changes: what is said is the comment; nothing said: nothing is sent, and the next sentence is a message', async () => {
    await ask('Order the desks');
    await p.keyboard.press('F10');
    await told(/Request changes on “Order the desks”\?/);
    k.st.words = '';
    await p.keyboard.press('F10');
    await p.locator('#kriya .k-talk', { hasText: 'Say what should change' }).waitFor();
    await sleep(600);
    await p.keyboard.press('F6');
    await k.idle(p);
    await sleep(300);
    assert.equal((await how('Order the desks')).status, 'pending');
    await say('hello Kriya');
    await p.locator('#kriya .k-you', { hasText: 'hello Kriya' }).waitFor();
    assert.equal((await how('Order the desks')).status, 'pending');
    await p.locator('#kriya[data-voice="ready"]').waitFor();
    await p.keyboard.press('F10'), await told(/Request changes on “Order the desks”\?/);
    k.st.words = 'only four of them';
    await p.keyboard.press('F10');
    await p.locator('#kriya[data-voice="recording"]').waitFor();
    await sleep(600);
    await p.keyboard.press('F6');
    await k.until(async () => (await how('Order the desks')).comment === 'only four of them', 'the comment');
    assert.equal((await how('Order the desks')).status, 'changes');
  });

  test('the one on the screen, on the Whiteboard: at once, though another is newer; under the full-screen chat it is asked about', async () => {
    const { item_id } = await k.master('canvas_show', { title: 'Plan', html: '<!doctype html><title>Plan</title><h1>Plan</h1>' });
    await ask('Use this plan', { item_id });
    await ask('Something else');
    await k.until(() => p.evaluate((id) => document.querySelector('#win-whiteboard.front .wb iframe.frame') !== null), 'the Whiteboard is in front', 15_000);
    await p.click('#kriya .k-full-btn');
    await p.keyboard.press('F9');
    await told(/Approve “Something else”\?/);
    await p.click('#kriya .k-full-btn');
    await p.keyboard.press('F9');
    await k.until(async () => (await how('Use this plan')).status === 'approved', 'the one on the screen');
    assert.equal((await how('Something else')).status, 'pending');
  });

  test('Classic beside it: one press is one press', async () => {
    const c = await k.classic();
    await ask('Water the plants');
    await p.bringToFront();
    await p.keyboard.press('F9');
    await told(/Press approve again/);
    await sleep(500);
    assert.equal((await how('Water the plants')).status, 'pending');
    assert.equal(k.texts(c).length, 0);
  });

  test('no errors in the page', () => assert.deepEqual(k.errors, []));
});
