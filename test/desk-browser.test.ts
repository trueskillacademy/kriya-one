import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { agentPorts, freePort, inFrame, tmpDir } from './harness.ts';

// UPA Desk support in the real panel (headless Chromium, a fake mic; plan §3.1): window.UPADesk (stubbed as the
// shell's preload exposes it) or the launchpad's desk hello makes 'auto' connect to the clicker bridge; bridge
// actions with phases (a hold: down, then up as "action-up" or phase 'up') do push-to-talk; the new approve /
// changes / play-updates actions; and a photo from UPADesk.onAction is staged in the composer and goes with the
// next voice take (POST /api/chat attachments → "Attached files:" for the assistant). The transcript is faked.
// Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-desk-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'desk-test-token';
// Stand-ins for the glasses' thumbnail and full-resolution photo (base64, as the shell sends them).
const THUMB = Buffer.from('thumbnail bytes').toString('base64');
const FULL = Buffer.from('the full-resolution photo bytes').toString('base64');

let server: ChildProcess;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
let said = 'what is this label';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 10_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await Promise.resolve()
      .then(fn)
      .catch(() => null);
    if (v) return v as NonNullable<T>;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return (await r.json()) as any;
};
const vs = (p: Page, js: string) => p.evaluate(`import('/ui/voice.js').then((v) => (${js}))`) as Promise<any>;
const live = (p: Page) => until('recording', () => vs(p, "v.voice.state === 'rec' && v.voice.level.length > 0"));
const idle = (p: Page) => until('idle', () => vs(p, "v.voice.state === 'idle'"), 15_000);
const bridge = (p: Page, d: unknown) => p.evaluate(async (d) => (await import('/ui/clicker.js' as any)).fromBridge(d), d);
const toastText = (p: Page) => p.evaluate(() => document.getElementById('toast')!.textContent);
/** The JSON bodies POSTed to a path, in order. */
const posts: Record<string, any[]> = {};

async function open(desk: boolean) {
  await page.evaluate((desk) => sessionStorage.setItem('desk', desk ? '1' : ''), desk).catch(() => {});
  await page.goto(BASE);
  await page.evaluate((desk) => sessionStorage.setItem('desk', desk ? '1' : ''), desk);
  await page.reload();
  await page.waitForSelector('#input', { state: 'attached' });
  // The app has loaded its state (#input is in the page's HTML from the start): the clicker bridge's setting is known.
  await page.waitForSelector('#master .pill', { state: 'attached' });
  await page.mouse.click(5, 300);
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-desktest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  await ctx.addInitScript(() => {
    // The desk shell's preload (upa-desk shell/src/preload.ts), as far as the panel uses it.
    if (sessionStorage.getItem('desk') !== '1') return;
    const listeners = new Set<(a: unknown) => void>();
    (window as any).UPADesk = { isDesk: () => true, version: () => 'test', onAction: (cb: any) => (listeners.add(cb), () => listeners.delete(cb)) };
    (window as any).__deskSend = (a: unknown) => listeners.forEach((cb) => cb(a));
  });
  await ctx.route('**/api/voice/transcribe', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: said }) }));
  // Watch what the panel posts (and let it through to the server).
  await ctx.route(/\/api\/(chat|approvals\/[^/?]+)$/, (r) => {
    const p = new URL(r.request().url()).pathname;
    if (r.request().method() === 'POST') (posts[p] ??= []).push(JSON.parse(r.request().postData() ?? '{}'));
    return r.continue();
  });
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-desktest-${PORT}`, 'kill-server']);
});

describe('UPA Desk in the panel', { skip, concurrency: false }, () => {
  test('the clicker bridge: auto connects with window.UPADesk or the launchpad’s desk hello, not in a plain browser', { timeout: 30_000 }, async () => {
    const url = () => page.evaluate(async () => (await import('/ui/clicker.js' as any)).bridgeStatus().url as string | null);
    await open(false);
    assert.equal(await url(), null);
    await page.evaluate(() => dispatchEvent(new CustomEvent('upa:desk'))); // what web/launchpad.js does on a desk hello
    assert.match((await url()) ?? '', /^http:\/\/127\.0\.0\.1:7979\/events\?token=/);
    await open(true);
    assert.match((await url()) ?? '', /^http:\/\/127\.0\.0\.1:7979\/events\?token=/);
  });

  test('a bridge hold: push-to-talk with "action-up" or phase up; a short hold keeps recording (press again to send)', { timeout: 60_000 }, async () => {
    await open(true);
    for (const up of [{ type: 'action-up', phase: 'up' }, { type: 'action', phase: 'up' }]) {
      posts['/api/chat'] = [];
      await bridge(page, { type: 'action', action: 'talk', code: 'KEY_PAGEDOWN', gesture: 'hold', held: true, phase: 'down' });
      await live(page);
      await sleep(900); // past PTT_MS
      await bridge(page, { ...up, action: 'talk', code: 'KEY_PAGEDOWN', gesture: 'hold', held: false });
      await until('sent', () => posts['/api/chat']!.length === 1, 15_000);
      assert.equal(posts['/api/chat']![0].text, said, JSON.stringify(up));
      await idle(page);
    }
    // Let go at once: the take goes on, the next press sends it.
    posts['/api/chat'] = [];
    await bridge(page, { type: 'action', action: 'talk', code: 'KEY_PAGEDOWN', phase: 'down', held: true });
    await live(page);
    await bridge(page, { type: 'action-up', action: 'talk', code: 'KEY_PAGEDOWN', phase: 'up', held: false });
    await sleep(800);
    assert.equal(await vs(page, 'v.voice.state'), 'rec');
    await bridge(page, { type: 'action', action: 'talk', code: 'KEY_PAGEDOWN' });
    await until('sent', () => posts['/api/chat']!.length === 1, 15_000);
    await idle(page);
    // An "action-up" never starts anything.
    await bridge(page, { type: 'action-up', action: 'talk', code: 'KEY_PAGEDOWN', phase: 'up' });
    await sleep(300);
    assert.equal(await vs(page, 'v.voice.state'), 'idle');
  });

  test('approve and changes decide the approval on screen (changes with a spoken comment); play-updates', { timeout: 60_000 }, async () => {
    await open(true);
    const shown = await agent('canvas_show', { title: 'Spring offers', html: '<!doctype html><h1>Spring offers</h1>' });
    const item = shown.item_id;
    assert.ok(item, JSON.stringify(shown));
    const asked = await agent('request_approval', { title: 'Publish the spring offers page', item_id: item });
    const id = asked.approval_id;
    assert.ok(id, JSON.stringify(asked));
    await page.waitForSelector('iframe.frame');
    await until('the approval on screen', () => page.evaluate(() => !!document.querySelector('[data-approval], .approval-bar, .pending')));
    said = 'make the headline shorter';
    await bridge(page, { type: 'action', action: 'changes', code: 'BTN_EXTRA' });
    await live(page);
    await sleep(500);
    await bridge(page, { type: 'action', action: 'talk', code: 'KEY_PAGEDOWN' });
    await until('changes sent', () => posts[`/api/approvals/${id}`]?.length === 1, 15_000);
    assert.deepEqual(posts[`/api/approvals/${id}`]![0], { decision: 'changes', comment: 'make the headline shorter', voice: true });
    await idle(page);

    const again = await agent('request_approval', { title: 'Publish v2', item_id: item });
    const id2 = again.approval_id;
    await until('the new approval', () => page.evaluate((id2) => !!document.querySelector(`[data-approval="${id2}"]`) || document.body.textContent!.includes('Publish v2'), id2));
    await bridge(page, { type: 'action', action: 'approve', code: 'BTN_SIDE' });
    await until('approved', () => posts[`/api/approvals/${id2}`]?.length === 1);
    assert.equal(posts[`/api/approvals/${id2}`]![0].decision, 'approve');
    await until('the toast', async () => (await toastText(page))?.startsWith('Approved: Publish v2'));
    await bridge(page, { type: 'action', action: 'approve', code: 'BTN_SIDE' });
    await until('nothing left', async () => (await toastText(page)) === 'No approval waiting');

    await bridge(page, { type: 'action', action: 'play-updates', code: 'BTN_EXTRA' });
    await until('no updates', async () => (await toastText(page)) === 'No updates waiting');
    said = 'what is this label';
  });

  test('a photo from UPADesk.onAction: a chip, the photo cue, then it goes with the next voice take', { timeout: 60_000 }, async () => {
    await open(true);
    await page.evaluate(() => {
      const w = window as any;
      w.__press = [];
      addEventListener('upa:press-cue', (e: any) => w.__press.push(e.detail.cue));
    });
    posts['/api/chat'] = [];
    await page.evaluate((bytes) => (window as any).__deskSend({ type: 'attachment', name: 'glasses-0007.jpg', mime: 'image/jpeg', bytes, source: 'glasses', thumb: true }), THUMB);
    await page.waitForSelector('#attachments .chip.att-done');
    assert.equal(await page.locator('#attachments .chip').count(), 1);
    assert.deepEqual(await page.evaluate(() => (window as any).__press), ['photo']);
    assert.match(await toastText(page) ?? '', /Photo from the glasses/);
    // The full-resolution one replaces the thumbnail (not sent yet).
    await page.evaluate((bytes) => (window as any).__deskSend({ type: 'attachment', name: 'glasses-0007.jpg', mime: 'image/jpeg', bytes, source: 'glasses', full: true }), FULL);
    await until('replaced', () => page.evaluate(() => document.querySelectorAll('#attachments .chip').length === 1 && !!document.querySelector('#attachments .chip.att-done')));
    // Not an attachment, or broken: ignored.
    await page.evaluate(() => ((window as any).__deskSend({ type: 'status' }), (window as any).__deskSend({ type: 'attachment', name: 'x.jpg', bytes: '%%%' })));
    assert.equal(await page.locator('#attachments .chip').count(), 1);

    await page.click('#btn-talk');
    await live(page);
    await sleep(600);
    await page.click('#btn-talk');
    await until('sent', () => posts['/api/chat']!.length === 1, 15_000);
    const body = posts['/api/chat']![0];
    assert.equal(body.text, said);
    assert.equal(body.voice, true);
    assert.equal(body.attachments.length, 1);
    assert.match(body.attachments[0].name, /^glasses-0007/);
    assert.ok(fs.existsSync(body.attachments[0].path), 'uploaded to the server');
    await until('the chip is gone', () => page.evaluate(() => !document.querySelector('#attachments .chip')));
    // The assistant gets "Attached files:" with the path (the chat log keeps the attachment).
    const log = fs.readFileSync(path.join(HOME, 'state', 'chat.jsonl'), 'utf8');
    assert.ok(log.includes(body.attachments[0].path), 'the message carries the photo');
    await idle(page);
  });

  test('review mode: the bridge\'s ▼ (talk) / ▲ (cancel) presses and the volume keys scroll the item; a held ▼ is push-to-talk', { timeout: 60_000 }, async () => {
    await open(true);
    const rows = Array.from({ length: 40 }, (_, i) => `<p style="height:120px;margin:0">Row ${i + 1}</p>`).join('');
    const item = (await agent('canvas_show', { title: 'Long', html: `<!doctype html><html><body style="margin:0"><h1 id="t">Long</h1>${rows}</body></html>` })).item_id;
    await agent('review_mode', { on: true, item_id: item });
    await until('review mode', () => page.evaluate(() => document.body.classList.contains('review')));
    await until('the page loaded', () => page.frameLocator('iframe.frame').locator('#t').count());
    // The page is on the canvas origin (cross-origin to the panel): read it through its own frame.
    const y = async () => (await inFrame(page)).evaluate(() => Math.round(scrollY));
    const h = await (await inFrame(page)).evaluate(() => innerHeight);
    const settled = async () => {
      let prev = await y();
      for (;;) {
        await sleep(150);
        const now = await y();
        if (now === prev) return now;
        prev = now;
      }
    };
    const step = Math.round(h * 0.8);
    const talk = { type: 'action', action: 'talk', code: 'KEY_PAGEDOWN', device: 'presenter', gesture: 'press', held: false };
    const cancel = { type: 'action', action: 'cancel', code: 'KEY_PAGEUP', device: 'presenter', gesture: 'press', held: false };
    const vol = (dir: 'Up' | 'Down', down = true) => ({ type: 'key', key: `AudioVolume${dir}`, code: `KEY_VOLUME${dir.toUpperCase()}`, down, repeat: false, device: 'presenter' });

    await bridge(page, talk);
    assert.ok(Math.abs((await settled()) - step) <= 2, '▼ scrolled down 80% of the view');
    assert.equal(await vs(page, 'v.voice.state'), 'idle', 'no take');
    await bridge(page, cancel);
    assert.equal(await settled(), 0, '▲ scrolled back up');
    await bridge(page, vol('Down'));
    await bridge(page, vol('Down', false));
    assert.ok(Math.abs((await settled()) - step) <= 2, 'volume down scrolled down');
    await bridge(page, vol('Up'));
    await bridge(page, vol('Up', false));
    assert.equal(await settled(), 0, 'volume up scrolled up');

    // Held ▼: push-to-talk, sent on release, no scroll.
    posts['/api/chat'] = [];
    await bridge(page, { ...talk, gesture: 'hold', held: true, phase: 'down' });
    await live(page);
    await sleep(900);
    await bridge(page, { ...talk, type: 'action-up', gesture: 'hold', held: false, phase: 'up' });
    await until('the take sent', () => posts['/api/chat']!.length === 1, 15_000);
    await idle(page);
    assert.equal(await y(), 0, 'a hold does not scroll');
    assert.equal(await page.evaluate(() => document.body.classList.contains('review')), true, 'still in review mode');
    await agent('review_mode', { on: false });
  });
});
