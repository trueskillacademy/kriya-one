import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { pcmToWav } from '../server/voice.ts';
import { agentServer, launchChromium, needsChromium, openPanel, type AgentServer } from './fixtures.ts';
import { freePort, tmpDir, toasts } from './harness.ts';

// Approvals by voice, in the real panel (headless Chromium, a fake mic; the transcript and TTS are faked): a spoken
// "approve" to the assistant decides the single pending approval exactly once and says so; "request changes: …"
// records the comment; with several pending and none on screen it asks which (nothing decided, nothing sent); naming
// the title picks that one. The clicker's approve / changes reach an approval that isn't tied to a canvas item, and say
// its title back first (a second press confirms). Skips when there is no Chromium.

const skip = needsChromium;
const HOME = tmpDir('upa-vapprove-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'vapprove-test-token';

let server: AgentServer;
let browser: Browser;
let page: Page;
let said = 'approve'; // what the fake ASR hears
const tts: string[] = [];
const posts: Record<string, any[]> = {};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 10_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await Promise.resolve()
      .then(fn)
      .catch(() => null);
    if (v) return v as NonNullable<T>;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}
const vs = (p: Page, js: string) => p.evaluate(`import('/ui/voice.js').then((v) => (${js}))`) as Promise<any>;
const voiceNow = (p: Page) => vs(p, '({ state: v.voice.state, status: v.voice.status, hint: v.voice.hint })').catch((e) => String(e));
const idle = (p: Page) => until('idle', () => vs(p, "v.voice.state === 'idle'"), 30_000).catch(async (e) => Promise.reject(new Error(`${e.message}: ${JSON.stringify(await voiceNow(p))}`)));
const bridge = (p: Page, d: unknown) => p.evaluate(async (d) => (await import('/ui/clicker.js' as any)).fromBridge(d), d);
async function agent(verb: string, args: unknown) {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return r.json() as Promise<any>;
}
const status = async (id: string) => (await agent('get_approval', { approval_id: id })).status;
const approvalPosts = () => Object.entries(posts).filter(([k]) => k.startsWith('/api/approvals/')).flatMap(([k, v]) => v.map((b) => ({ id: k.split('/').pop(), ...b })));
function reset() {
  tts.length = 0;
  for (const k of Object.keys(posts)) delete posts[k];
}
const pendingIds = async (): Promise<string[]> => ((await (await fetch(`${BASE}/api/state`)).json()) as any).approvals.map((a: any) => a.id);

/**
 * Each test starts from the same place whatever the one before left (also when it failed half way): no take running,
 * nothing being said, no approval pending, nothing recorded.
 */
async function fresh() {
  await page.evaluate(async () => {
    const v = await import('/ui/voice.js' as any);
    await v.stopListening(false);
    v.stopSpeaking();
  });
  await idle(page);
  for (const id of await pendingIds()) {
    const r = await page.evaluate(async (id) => (await (await import('/ui/panelauth.js' as any)).panelFetch(`/api/approvals/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approve' }) })).status, id);
    assert.equal(r, 200, `the leftover approval ${id} decided`);
  }
  await until('no approval pending in the panel', () => page.evaluate(() => !document.querySelector('.msg.approval.pending')));
  reset();
}

/**
 * Press the Talk button (Talk, or Send while a take is recording), with the mouse. While a take records the panel
 * redraws on every frame of the level meter; it used to replace the button's icon and label each time, and Chromium
 * sends no click when the node the mouse went down on is gone by the time it comes up: on a busy machine Send was
 * lost, the take went on recording and every later step timed out. Fixed in web/app/voice-ui.js (renderOverlay); the
 * last test pins it down.
 */
const pressTalk = () => page.click('#btn-talk');

/**
 * The take is recording and long enough to be sent: the mic is open (the level meter runs, which starts after the
 * take's clock) and the take's own clock is past the 0.4 s under which a take is dropped as "Too short".
 */
const recording = () => until('a take long enough to send', () => vs(page, "v.voice.state === 'rec' && v.voice.level.length > 0 && performance.now() - v.voice.startedAt > 450"), 30_000);

/** Talk to the assistant (the Talk button), say `text`, send; resolves when the take is over (delivered, shown). */
async function sayToAssistant(text: string) {
  said = text;
  await idle(page);
  await pressTalk();
  await recording();
  await pressTalk();
  await idle(page);
}

before(async () => {
  if (skip) return;
  server = await agentServer({ home: HOME, port: PORT, token: TOKEN });
  browser = await launchChromium({ mic: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  const wav = pcmToWav(Buffer.alloc(16000 * 2 * 0.2), 16000);
  await ctx.route('**/api/voice/tts', (r) => (tts.push(JSON.parse(r.request().postData() ?? '{}').text), r.fulfill({ status: 200, contentType: 'audio/wav', headers: { 'x-tts-parts': '1' }, body: wav })));
  await ctx.route('**/api/voice/transcribe', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: said }) }));
  await ctx.route(/\/api\/(approvals\/[\w-]+|chat)$/, (r) => {
    if (r.request().method() === 'POST') (posts[new URL(r.request().url()).pathname] ??= []).push(JSON.parse(r.request().postData() ?? '{}'));
    return r.continue();
  });
  page = await openPanel(ctx, BASE, { ready: '#input' }); // from here on the panel hears of every approval asked for
  await page.mouse.click(5, 300);
});

after(async () => {
  await browser?.close().catch(() => {});
  await server?.stop();
});

describe('approvals by voice', { skip, concurrency: false }, () => {
  test('a spoken "yes, go ahead" decides the single pending approval exactly once, and says so', { timeout: 60_000 }, async () => {
    await fresh();
    const { approval_id: id } = await agent('request_approval', { title: 'Install the Kriya desktop app' });
    await until('the card', () => page.evaluate(() => !!document.querySelector('.msg.approval.pending')));
    await sayToAssistant('Yes, go ahead.');
    await until('approved', async () => (await status(id)) === 'approved');
    // The take is over (sayToAssistant waits for that), and what follows the decision has happened: it was said, shown
    // as a toast and on the card. A second decision would have been posted by now.
    await until('the spoken confirmation', () => tts.some((t) => /^Approved: Install the Kriya desktop app/.test(t)));
    await until('the toast', async () => (await toasts(page)).some((t) => /Approved: Install the Kriya desktop app/.test(t)));
    await until('the card shows the decision', () => page.evaluate(() => !!document.querySelector('.msg.approval.approved')));
    assert.match(await page.locator('.msg.approval.approved').last().innerText(), /by voice/);
    assert.deepEqual(approvalPosts(), [{ id, decision: 'approve', comment: null, voice: true, via: 'chat' }], 'decided once');
    assert.equal(posts['/api/chat'], undefined, 'not sent to the chat as a message');
    // Nothing pending any more: "approve" is just a message to the assistant. (A late second decision of the first
    // take would show here too: this take posts no approval at all.)
    reset();
    await sayToAssistant('approve');
    await until('sent as a message', () => posts['/api/chat']?.length === 1);
    assert.deepEqual(approvalPosts(), []);
  });

  test('several pending, none on screen: it asks which (nothing decided, nothing sent); naming the title picks it', { timeout: 60_000 }, async () => {
    await fresh();
    const { approval_id: a } = await agent('request_approval', { title: 'Run host worker "kriya-desktop" on this machine' });
    const { approval_id: b } = await agent('request_approval', { title: 'Publish the newsletter' });
    await until('two cards', () => page.evaluate(() => document.querySelectorAll('.msg.approval.pending').length === 2));
    await sayToAssistant('approve');
    await until('asked which', () => tts.some((t) => /Which one/i.test(t) && t.includes('Publish the newsletter') && t.includes('kriya-desktop')));
    // The take is over, its answer ("Not sent: which approval?") given: it decided nothing and sent nothing. The next
    // take is the barrier for anything late: its one decision is all that is ever posted, and still no message.
    assert.deepEqual(approvalPosts(), []);
    assert.equal(posts['/api/chat'], undefined);
    assert.equal(await status(a), 'pending');
    assert.equal(await status(b), 'pending');

    await sayToAssistant('approve the kriya desktop worker');
    await until('approved by name', async () => (await status(a)) === 'approved');
    assert.equal(await status(b), 'pending');
    assert.deepEqual(approvalPosts().map((x) => x.id), [a]);
    assert.equal(posts['/api/chat'], undefined, 'neither take was sent as a message');

    // One left: "request changes: …" records the comment.
    reset();
    await sayToAssistant('Request changes: make the subject line shorter.');
    await until('changes', async () => (await status(b)) === 'changes');
    assert.equal((await agent('get_approval', { approval_id: b })).comment, 'make the subject line shorter');
    assert.deepEqual(approvalPosts(), [{ id: b, decision: 'changes', comment: 'make the subject line shorter', voice: true, via: 'chat' }]);
    await until('the spoken confirmation', () => tts.some((t) => /^Sent your changes/.test(t)));
  });

  test('the clicker\'s approve reaches an approval with no canvas item: says its title, a second press approves it once', { timeout: 60_000 }, async () => {
    await fresh();
    const { approval_id: id } = await agent('request_approval', { title: 'Let the host worker use sudo' });
    await until('the card', () => page.evaluate(() => !!document.querySelector('.msg.approval.pending')));
    await bridge(page, { type: 'action', action: 'approve', code: 'BTN_SIDE' });
    await until('the title said back', () => tts.some((t) => t.includes('Let the host worker use sudo') && /again/i.test(t)));
    // A decision is posted before anything is said about it (web/voiceapprove.js), and the requests come here in the
    // order the page made them: with the question heard, a decision by this press would already be in `posts`.
    assert.deepEqual(approvalPosts(), [], 'not yet');
    assert.equal(await status(id), 'pending', 'not yet, the server says');
    await bridge(page, { type: 'action', action: 'approve', code: 'BTN_SIDE' });
    await until('approved', async () => (await status(id)) === 'approved');
    await until('said so', () => tts.some((t) => /^Approved: Let the host worker use sudo/.test(t)));
    assert.equal(approvalPosts().length, 1, 'once');
    await bridge(page, { type: 'action', action: 'approve', code: 'BTN_SIDE' });
    await until('nothing left', async () => (await toasts(page)).includes('No approval waiting'));
    assert.equal(approvalPosts().length, 1, 'exactly once');
  });

  test('the clicker\'s changes: the title first, then the spoken comment goes with the decision', { timeout: 60_000 }, async () => {
    await fresh();
    const { approval_id: id } = await agent('request_approval', { title: 'Order the new laptop' });
    await until('the card', () => page.evaluate(() => !!document.querySelector('.msg.approval.pending')));
    await bridge(page, { type: 'action', action: 'changes', code: 'BTN_EXTRA' });
    await until('the title said back', () => tts.some((t) => t.includes('Order the new laptop')));
    said = 'pick the cheaper one';
    await bridge(page, { type: 'action', action: 'changes', code: 'BTN_EXTRA' });
    await recording();
    await pressTalk();
    await until('changes', async () => (await status(id)) === 'changes');
    assert.equal((await agent('get_approval', { approval_id: id })).comment, 'pick the cheaper one');
    await idle(page); // the take is over: all it posts is posted
    assert.equal(approvalPosts().length, 1);
  });

  // The Send button under the mouse (see pressTalk): a click as a hand makes it, the button held for a moment, while
  // the level meter redraws the panel many times.
  test('a mouse click on Send, held for a tenth of a second, sends the take', { timeout: 60_000 }, async () => {
    await fresh();
    said = 'hello there';
    await pressTalk();
    await recording();
    try {
      const at = await page.evaluate(() => {
        const r = document.querySelector('#btn-talk .lbl')!.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await sleep(100); // how long a finger holds a mouse button: part of the gesture, not a wait for the page
      await page.mouse.up();
      await until('sent as a message', () => posts['/api/chat']?.length === 1, 5000);
    } finally {
      await page.evaluate(async () => (await import('/ui/voice.js' as any)).stopListening(false));
    }
  });
});
