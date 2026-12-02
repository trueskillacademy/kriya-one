import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Frame, Page } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// The clicker without Kriya Host (web/canvaskeys.js, web/bridge.js; docs/CLICKER.md): with the focus inside a canvas
// page, the presenter's keys land in that page; its bridge hands the panel's clicker keys over, and the panel runs them,
// but only from its own focused canvas frame and only what a forged press can't hurt with. Also the air mouse's left
// click on the panel's main controls right after the focus was in a canvas page. Headless Chromium, a fake mic. Skips
// when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-canvaskeys-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'canvaskeys-test-token';

let server: ChildProcess;
let other: http.Server;
let OTHER = '';
let browser: Browser;
let page: Page;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 10_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (e) {
      last = e;
    }
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}`);
}
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
};
const status = async (id: string) => (await agent('get_approval', { approval_id: id })).status as string;

// A canvas page: a long body, a text box, a button and a nested frame; it notes the keys it saw (and whether their
// default was prevented) and the keys the panel announced (before the bridge loads, so it hears the first answer).
const PAGE = (name: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${name}</title>
<script>
window.__seen = [];
addEventListener('keydown', (e) => window.__seen.push({ key: e.key, prevented: e.defaultPrevented, target: e.target.id || e.target.tagName }));
addEventListener('message', (e) => { if (e.data && e.data.upa === 'clicker-keys') window.__keys = e.data.keys; });
</script><script src="/_upa/bridge.js"></script></head>
<body style="margin:0;font:16px system-ui">
<h1 id="t" style="margin:0;padding:8px">${name}</h1>
<input id="in" style="position:absolute;left:20px;top:60px;width:200px"><button id="b" style="position:absolute;left:260px;top:60px">Page button</button>
<iframe id="nest" style="position:absolute;left:20px;top:120px;width:200px;height:60px" srcdoc="<p>nested</p>"></iframe>
<div style="height:4000px"></div></body></html>`;

const frameSrc = () => page.locator('iframe.frame').getAttribute('src');
const takes = () => page.evaluate(() => (window as any).__takes as number);
const voiceState = () => page.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state as string);
const stop = () => page.evaluate(async () => (await import('/ui/voice.js' as any)).stopListening(false));
/** The canvas page on screen (Playwright's frame), once its bridge has the panel's keys. */
async function canvas(itemId: string): Promise<Frame> {
  await until(`the ${itemId} page on screen`, async () => (await frameSrc())?.includes(itemId) && !(await page.locator('iframe.frame.loading').count()));
  // (The src can still change: the canvas origin answering late moves the page there.)
  return until('its frame, with the panel\'s keys', async () => {
    const src = await frameSrc();
    const f = src && page.frames().find((x) => !x.isDetached() && x.url() === new URL(src, BASE).href);
    return f && (await f.evaluate(() => Array.isArray((window as any).__keys) && (window as any).__keys.length > 0)) ? f : null;
  });
}
/** A real click inside the canvas frame (on its heading, not a control): the focus is in the page. */
async function clickInto(f: Frame, sel = '#t') {
  const el = await f.$(sel);
  const b = (await el!.boundingBox())!;
  await page.mouse.click(b.x + Math.min(b.width - 4, 300), b.y + b.height / 2);
  await until('the focus in the canvas frame', () => page.evaluate(() => document.activeElement?.tagName === 'IFRAME' && document.activeElement.classList.contains('frame')));
}
const post = (f: Frame, msg: unknown, hops = 1) => f.evaluate(({ msg, hops }) => {
  let w: Window = window;
  for (let i = 0; i < hops; i++) w = w.parent;
  w.postMessage(msg, '*');
}, { msg, hops });

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), JSON.stringify({ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'Ready.' }) + '\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_')));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-cktest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  // Another origin: a page that is none of the panel's canvas frames.
  other = http.createServer((_q, s) => {
    s.setHeader('content-type', 'text/html');
    s.end('<!doctype html><body style="margin:0"><h1 id="o">other origin</h1><script>window.forge = (m) => parent.postMessage(m, "*");</script></body>');
  });
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
  OTHER = `http://127.0.0.1:${(other.address() as any).port}`;
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(BASE);
  await page.waitForSelector('#messages .msg', { state: 'attached' });
  await page.evaluate(async () => {
    const w = window as any;
    w.__takes = 0;
    (await import('/ui/voice.js' as any)).onTake((what: string) => what === 'start' && w.__takes++);
  });
});

after(async () => {
  await browser?.close().catch(() => {});
  other?.close();
  server?.kill();
  spawnSync('tmux', ['-L', `upa-cktest-${PORT}`, 'kill-server']);
});

describe('clicker keys from a canvas page (no Kriya Host)', { skip }, () => {
  const ids: Record<string, string> = {};

  test('PageDown / PageUp with the focus in the canvas page switch the canvas tab; the page doesn\'t scroll', { timeout: 60_000 }, async () => {
    for (const n of ['One', 'Two', 'Three']) ids[n] = (await agent('canvas_show', { title: n, html: PAGE(n) })).item_id;
    await agent('canvas_show', { title: 'One', html: PAGE('One'), item_id: ids.One });
    const one = await canvas(ids.One);
    // Before the clicker was seen, Tab / Enter / Esc stay the page's.
    const keys = await one.evaluate(() => (window as any).__keys as string[]);
    assert.ok(keys.includes('PageDown') && keys.includes('PageUp'), keys.join());
    assert.ok(!keys.includes('Enter') && !keys.includes('Tab'), `no Enter / Tab yet: ${keys.join()}`);
    await clickInto(one);
    await page.keyboard.press('PageDown');
    await until('the next tab', async () => (await frameSrc())?.includes(ids.Two));
    const two = await canvas(ids.Two);
    // The clicker is seen now: Enter and Tab are handed over too.
    await until('Enter announced', () => two.evaluate(() => ((window as any).__keys as string[]).includes('Enter')));
    await clickInto(two);
    await page.keyboard.press('PageUp');
    await until('back to the first tab', async () => (await frameSrc())?.includes(ids.One));
    // The page saw PageDown with its default prevented (no scrolling), and it didn't scroll.
    const back = await canvas(ids.One);
    await clickInto(back);
    await back.evaluate(() => ((window as any).__seen = []));
    // F5 (repeat the last reply): nothing to repeat, and the page doesn't reload.
    await page.keyboard.press('F5');
    await sleep(300);
    const seen = await back.evaluate(() => ({ seen: (window as any).__seen, y: scrollY }));
    assert.deepEqual(seen.seen.map((s: any) => [s.key, s.prevented]), [['F5', true]]);
    assert.equal(seen.y, 0);
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'IFRAME', 'the focus stayed in the page');
  });

  test('Enter (not in a text box) answers the item on screen; in the page\'s text box it types there', { timeout: 60_000 }, async () => {
    const f = await canvas(ids.One);
    await clickInto(f);
    const t0 = await takes();
    await page.keyboard.press('Enter');
    await until('a take', async () => (await takes()) === t0 + 1);
    assert.equal(await voiceState(), 'rec');
    assert.match((await page.locator('#voice-overlay').textContent()) ?? '', /One/, 'answering the item on screen');
    await stop();
    await until('idle', async () => (await voiceState()) === 'idle');

    await clickInto(f, '#in');
    await until('the text box focused', () => f.evaluate(() => document.activeElement?.id === 'in'));
    await f.evaluate(() => ((window as any).__seen = []));
    await page.keyboard.type('hi b.');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await sleep(500);
    assert.equal(await takes(), t0 + 1, 'no take from Enter / Tab in the text box');
    assert.equal(await f.evaluate(() => (document.getElementById('in') as HTMLInputElement).value), 'hi b.', 'the box got the letters');
    const seen = await f.evaluate(() => (window as any).__seen);
    assert.deepEqual(seen.filter((s: any) => ['Enter', 'Tab', 'b', '.'].includes(s.key)).map((s: any) => [s.key, s.prevented]), [['b', false], ['.', false], ['Enter', false], ['Tab', false]]);
    assert.equal(await f.evaluate(() => document.activeElement?.id), 'b', 'Tab moved the focus in the page');
    // Enter on the page's focused button keeps its meaning too.
    await page.keyboard.press('Enter');
    await sleep(400);
    assert.equal(await takes(), t0 + 1);
    assert.ok(((await frameSrc()) ?? '').includes(ids.One));
  });

  test('a forged clicker-key from anything but the focused canvas frame is ignored', { timeout: 60_000 }, async () => {
    const f = await canvas(ids.One);
    const PD = { upa: 'clicker-key', key: 'PageDown', code: 'PageDown', up: false };
    const stays = async (what: string) => {
      await sleep(600);
      assert.ok(((await frameSrc()) ?? '').includes(ids.One), `${what}: no tab switch`);
    };
    // The canvas page's script, while the focus is on the panel, not in the page.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.locator('.item-bar .t').click();
    assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), 'IFRAME');
    await post(f, PD);
    await post(f, { ...PD, up: true });
    await stays('the focus on the panel');
    // A frame nested in the canvas page (focus in the canvas page).
    await clickInto(f);
    const nest = f.childFrames()[0];
    assert.ok(nest, 'the nested frame');
    await post(nest, PD, 2);
    await stays('a nested frame');
    // A frame from another origin put into the panel, with the focus in it.
    await page.evaluate((src) => {
      const x = document.createElement('iframe');
      x.id = 'intruder';
      x.setAttribute('sandbox', 'allow-scripts');
      x.src = src;
      x.style.cssText = 'position:fixed;right:10px;bottom:10px;width:200px;height:80px;z-index:99';
      document.body.append(x);
    }, `${OTHER}/`);
    const intruder = await until('the other-origin frame', () => page.frames().find((x) => x.url().startsWith(OTHER)));
    await intruder.waitForSelector('#o');
    const b = (await page.locator('#intruder').boundingBox())!;
    await page.mouse.click(b.x + 20, b.y + 20);
    await until('the focus in it', () => page.evaluate(() => document.activeElement?.id === 'intruder'));
    await intruder.evaluate((m) => (window as any).forge(m), PD);
    await stays('a frame of another origin');
    await page.evaluate(() => document.getElementById('intruder')!.remove());
    // A message that looks like the launchpad's (upa:key) from the canvas page: the panel isn't framed, so no.
    await clickInto(f);
    await post(f, { type: 'upa:key', key: 'PageDown', code: 'PageDown', canUp: true });
    await stays('a launchpad look-alike');
    // And the real thing still works from there.
    await page.keyboard.press('PageDown');
    await until('the next tab', async () => (await frameSrc())?.includes(ids.Two));
    await page.keyboard.press('PageUp'); // the focus is on the panel now (the frame was replaced)
    await until('back', async () => (await frameSrc())?.includes(ids.One));
  });

  test('a forwarded key never approves: a forged or real press of a key bound to approve does nothing from the canvas', { timeout: 60_000 }, async () => {
    // F9 → approve (learned in Settings → Clicker, say).
    await page.evaluate(async () => {
      const c = await import('/ui/clicker.js' as any);
      c.setBindings([...c.getBindings(), { input: { type: 'key', key: 'F9' }, gesture: 'press', action: 'approve' }, { input: { type: 'key', key: 'F10' }, gesture: 'press', action: 'automation-a' }]);
    });
    const { approval_id: id } = await agent('request_approval', { title: 'Publish page One', item_id: ids.One });
    await page.locator('.approval-bar .primary').waitFor();
    const f = await canvas(ids.One);
    const keys = await f.evaluate(() => (window as any).__keys as string[]);
    assert.ok(!keys.includes('F9') && !keys.includes('F10'), 'approve / automation keys are not handed over');
    const automations: string[] = [];
    page.on('request', (r) => r.url().includes('/api/automations/button') && automations.push(r.url()));
    await clickInto(f);
    // The page's script forges it.
    await post(f, { upa: 'clicker-key', key: 'F9', code: 'F9' });
    await post(f, { upa: 'clicker-key', key: 'F9', code: 'F9', up: true });
    await post(f, { upa: 'clicker-key', key: 'F10', code: 'F10' });
    await post(f, { upa: 'clicker-key', key: 'F10', code: 'F10', up: true });
    // A real F9 in the page: the page keeps it.
    await page.keyboard.press('F9');
    await sleep(800);
    assert.equal(await status(id), 'pending', 'not approved');
    assert.deepEqual(automations, [], 'no automation ran');
    await until('the toast says why', async () => /focus on the panel/.test((await page.locator('#toast').textContent()) ?? ''));
    // The binding itself works with the focus on the panel (so the refusal above is the canvas rule).
    await sleep(1300);
    await page.locator('.item-bar .t').click();
    await page.keyboard.press('F9');
    await until('approved from the panel', async () => (await status(id)) === 'approved');
    await page.evaluate(async () => (await import('/ui/clicker.js' as any)).setBindings(null));
  });

  test('the air mouse: a left click on the panel\'s main controls works right after the focus was in the canvas page', { timeout: 60_000 }, async () => {
    let f = await canvas(ids.One);
    // Talk.
    await clickInto(f);
    const t0 = await takes();
    const talk = (await page.locator('#btn-talk').boundingBox())!;
    await page.mouse.click(talk.x + talk.width / 2, talk.y + talk.height / 2);
    await until('a take from the Talk button', async () => (await takes()) === t0 + 1 && (await voiceState()) === 'rec');
    await stop();
    await until('idle', async () => (await voiceState()) === 'idle');
    // A canvas tab.
    f = await canvas(ids.One);
    await clickInto(f);
    const tab = (await page.locator('#item-tabs button', { hasText: 'Three' }).boundingBox())!;
    await page.mouse.click(tab.x + tab.width / 2, tab.y + tab.height / 2);
    await until('the Three tab', async () => (await frameSrc())?.includes(ids.Three));
    // Approve on the approval bar.
    const { approval_id: id } = await agent('request_approval', { title: 'Publish page Three', item_id: ids.Three });
    await page.locator('.approval-bar .primary').waitFor();
    f = await canvas(ids.Three);
    await clickInto(f);
    const ok = (await page.locator('.approval-bar .primary').boundingBox())!;
    await page.mouse.click(ok.x + ok.width / 2, ok.y + ok.height / 2);
    await until('approved by the click', async () => (await status(id)) === 'approved');
  });

  test('with a Kriya Host clicker live, canvas pages hand over only F8 (no presenter key): one press is one action', { timeout: 60_000 }, async () => {
    await page.locator('#item-tabs button', { hasText: 'One' }).click();
    const f = await canvas(ids.One);
    const host = (ev: unknown) => page.evaluate(async (ev) => (await import('/ui/clicker.js' as any)).clickerFromHost(ev, { machine: 'tv-pc', label: 'TV', mine: true }), ev);
    await host({ type: 'hello', devices: [{ name: 'Norwii N9S' }], configured: true, seize: true });
    assert.equal(await page.evaluate(async () => (await import('/ui/clicker.js' as any)).hostClickerLive()), true);
    // F8 is the keyboard's (talk from anywhere, item U6): no presenter sends it, so it still comes from the page.
    await until('the page told to keep its keys', () => f.evaluate(() => JSON.stringify((window as any).__keys) === '["F8"]'));
    await clickInto(f);
    await f.evaluate(() => ((window as any).__seen = []));
    // The same press reaches the page as a key (a Host that can't seize it) and comes from Kriya Host.
    await page.keyboard.press('PageDown');
    await host({ type: 'key', key: 'PageDown', code: 'KEY_PAGEDOWN', down: true, repeat: false, seize: true });
    await host({ type: 'key', key: 'PageDown', code: 'KEY_PAGEDOWN', down: false, repeat: false, seize: true });
    await until('the next tab', async () => (await frameSrc())?.includes(ids.Two));
    await sleep(800);
    assert.ok(((await frameSrc()) ?? '').includes(ids.Two), 'exactly one step (not on to Three)');
    // A forged canvas key is ignored too while the host has the clicker.
    const two = await until('the Two page', () => page.frames().find((x) => !x.isDetached() && x.url().includes(ids.Two)));
    await until('its bridge told', () => two.evaluate(() => Array.isArray((window as any).__keys)));
    await clickInto(two);
    await post(two, { upa: 'clicker-key', key: 'PageDown', code: 'PageDown' });
    await sleep(600);
    assert.ok(((await frameSrc()) ?? '').includes(ids.Two), 'no step from a canvas key');
    await host({ type: 'hello', devices: [], online: false });
    assert.equal(await page.evaluate(async () => (await import('/ui/clicker.js' as any)).hostClickerLive()), false);
  });
});
