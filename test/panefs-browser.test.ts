import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { agentServer, launchChromium, needsChromium, openPanel, type AgentServer } from './fixtures.ts';
import { freePort, panelLive, tmpDir } from './harness.ts';

// NAT-CHATFS1 browser verification in headless Chromium:
//   - Canvas full-screen toggle (separate from Review mode, remembers per session, restores split)
//   - Chat full-screen toggle (hides canvas + chrome, fills viewport, remembers per session, restores original size)
//   - Voice phrases toggle chat full-screen, canvas full-screen, and exit
//   - Clicker LEFT/RIGHT scroll chat UP/DOWN ONLY when chat full-screen is ON, while UP/DOWN keep normal tab-step action
//   - Review mode still works cleanly alongside both toggles
//   - Light + dark color schemes

const skip = needsChromium;
const HOME = tmpDir('upa-panefs-browser-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'panefs-browser-token';

let server: AgentServer;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;

const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  return (await r.json()) as any;
};

describe('NAT-CHATFS1: chat & canvas full-screen + clicker remap (browser)', { skip }, () => {
  before(async () => {
    server = await agentServer({ home: HOME, port: PORT, token: TOKEN });
    await agent('canvas_show', { title: 'Slide One', html: '<!doctype html><html><body><h1>One</h1></body></html>' });
    await agent('canvas_show', { title: 'Slide Two', html: '<!doctype html><html><body><h1>Two</h1></body></html>' });
    await agent('say', {
      text: Array.from({ length: 45 }, (_, i) => `Paragraph ${i + 1}: This is a long assistant reply meant to overflow the chat pane so the founder can scroll through it hands-free with a presentation clicker.`).join('\n\n'),
    });

    browser = await launchChromium();
    ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    page = await openPanel(ctx, BASE);
    await panelLive(page);
    await page.waitForSelector('#btn-chat-fs');
    await page.waitForSelector('#btn-canvas-fs');
    await page.waitForSelector('#messages .msg.assistant');
  });

  after(async () => {
    await browser?.close();
    await server?.stop();
  });

  test('canvas full-screen toggle expands canvas, remembers per session, restores split, and is separate from review mode', async () => {
    const beforeChat = await page.locator('#chat-pane').boundingBox();
    assert.ok(beforeChat && beforeChat.width > 200, 'chat pane visible in split view');

    await page.click('#btn-canvas-fs');
    assert.equal(await page.evaluate(() => document.body.classList.contains('canvas-fs')), true);
    assert.equal(await page.evaluate(() => document.body.classList.contains('review')), false);
    assert.equal(await page.locator('#btn-canvas-fs').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#chat-pane').isVisible(), false);
    assert.equal(await page.locator('header.top').isVisible(), false);

    const fsCanvas = await page.locator('#canvas-pane').boundingBox();
    assert.ok(fsCanvas && fsCanvas.width >= 1270 && fsCanvas.height >= 790, `canvas fills viewport: ${JSON.stringify(fsCanvas)}`);

    // Remembered per session across reload
    await page.reload();
    await panelLive(page);
    assert.equal(await page.evaluate(() => document.body.classList.contains('canvas-fs')), true);
    assert.equal(await page.locator('#btn-canvas-fs').getAttribute('aria-pressed'), 'true');

    // Toggle back restores split
    await page.click('#btn-canvas-fs');
    assert.equal(await page.evaluate(() => document.body.classList.contains('canvas-fs')), false);
    const afterChat = await page.locator('#chat-pane').boundingBox();
    assert.ok(afterChat && Math.abs(afterChat.width - beforeChat.width) < 4, 'chat width restored');
  });

  test('chat full-screen toggle hides canvas+chrome, remembers per session, and restores original size', async () => {
    const beforeChat = await page.locator('#chat-pane').boundingBox();
    assert.ok(beforeChat && beforeChat.width > 200);

    await page.click('#btn-chat-fs');
    assert.equal(await page.evaluate(() => document.body.classList.contains('chat-fs')), true);
    assert.equal(await page.locator('#btn-chat-fs').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#canvas-pane').isVisible(), false);
    assert.equal(await page.locator('header.top').isVisible(), false);

    const fsChat = await page.locator('#chat-pane').boundingBox();
    assert.ok(fsChat && fsChat.width >= 1270 && fsChat.height >= 790, `chat fills viewport: ${JSON.stringify(fsChat)}`);

    // Remembered per session across reload
    await page.reload();
    await panelLive(page);
    assert.equal(await page.evaluate(() => document.body.classList.contains('chat-fs')), true);

    // Escape exits chat full-screen
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.body.classList.contains('chat-fs')), false);

    // Re-enter and toggle back via button, verifying original position & size restored
    await page.click('#btn-chat-fs');
    assert.equal(await page.evaluate(() => document.body.classList.contains('chat-fs')), true);
    await page.click('#btn-chat-fs');
    assert.equal(await page.evaluate(() => document.body.classList.contains('chat-fs')), false);
    assert.equal(await page.locator('#canvas-pane').isVisible(), true);
    const afterChat = await page.locator('#chat-pane').boundingBox();
    assert.ok(afterChat && Math.abs(afterChat.width - beforeChat.width) < 4, 'chat size restored');
  });

  test('PageDown (marking clicker seen) then Esc still exits chat full-screen and canvas full-screen', async () => {
    await page.click('#btn-chat-fs');
    assert.equal(await page.evaluate(() => document.body.classList.contains('chat-fs')), true);

    // Pressing PageDown causes web/clicker.js to mark a clicker as seen (which normally claims Escape).
    await page.keyboard.press('PageDown');
    assert.equal(await page.evaluate(() => localStorage.getItem('upa.clicker.seen')), '1', 'PageDown marks clicker seen');

    // Escape must still exit chat full-screen first.
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.body.classList.contains('chat-fs')), false, 'Esc exits chat full-screen after PageDown');

    // Same for canvas full-screen while clicker is seen.
    await page.click('#btn-canvas-fs');
    assert.equal(await page.evaluate(() => document.body.classList.contains('canvas-fs')), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.body.classList.contains('canvas-fs')), false, 'Esc exits canvas full-screen after PageDown');
  });

  test('voice phrases switch between chat full-screen, canvas full-screen, and split view', async () => {
    const r1 = await page.evaluate(async () => (await import('/ui/panefs.js' as any)).paneFsFromVoice('full screen chat'));
    assert.equal(r1, 'Chat full screen on');
    assert.equal(await page.evaluate(() => document.body.classList.contains('chat-fs')), true);

    const r2 = await page.evaluate(async () => (await import('/ui/panefs.js' as any)).paneFsFromVoice('full screen canvas'));
    assert.equal(r2, 'Canvas full screen on');
    assert.equal(await page.evaluate(() => document.body.classList.contains('canvas-fs')), true);
    assert.equal(await page.evaluate(() => document.body.classList.contains('chat-fs')), false);

    const r3 = await page.evaluate(async () => (await import('/ui/panefs.js' as any)).paneFsFromVoice('exit full screen'));
    assert.equal(r3, 'Split view restored');
    assert.equal(await page.evaluate(() => document.body.classList.contains('canvas-fs')), false);
  });

  test('clicker LEFT/RIGHT scroll chat UP/DOWN only in chat full-screen; UP/DOWN keep tab-step action', async () => {
    // Enter chat full-screen and scroll messages to top
    await page.click('#btn-chat-fs');
    await page.evaluate(() => {
      const m = document.getElementById('messages')!;
      m.scrollTop = 0;
    });
    const maxScroll = await page.evaluate(() => {
      const m = document.getElementById('messages')!;
      return m.scrollHeight - m.clientHeight;
    });
    assert.ok(maxScroll > 200, `messages must overflow to test scrolling (maxScroll=${maxScroll})`);

    // Clicker RIGHT (via bridge) scrolls chat DOWN
    await page.evaluate(async () => {
      const { fromBridge } = await import('/ui/clicker.js' as any);
      fromBridge({ type: 'key', key: 'ArrowRight', code: 'KEY_RIGHT', down: true, repeat: true });
      fromBridge({ type: 'key', key: 'ArrowRight', code: 'KEY_RIGHT', down: false });
    });
    const afterRight = await page.evaluate(() => document.getElementById('messages')!.scrollTop);
    assert.ok(afterRight > 0, `ArrowRight scrolled chat down (scrollTop=${afterRight})`);

    // Clicker LEFT (via bridge) scrolls chat UP
    await page.evaluate(async () => {
      const { fromBridge } = await import('/ui/clicker.js' as any);
      fromBridge({ type: 'key', key: 'ArrowLeft', code: 'KEY_LEFT', down: true, repeat: true });
      fromBridge({ type: 'key', key: 'ArrowLeft', code: 'KEY_LEFT', down: false });
    });
    const afterLeft = await page.evaluate(() => document.getElementById('messages')!.scrollTop);
    assert.ok(afterLeft < afterRight, `ArrowLeft scrolled chat up (${afterLeft} < ${afterRight})`);

    // Clicker UP/DOWN (PageUp / PageDown) keep their normal action (switching canvas tabs), NOT scrolling chat
    const focusBefore = await page.evaluate(async () => (await import('/ui/app/state.js' as any)).S.canvas.focus);
    await page.evaluate(async () => {
      const { fromBridge } = await import('/ui/clicker.js' as any);
      fromBridge({ type: 'key', key: 'PageUp', code: 'KEY_PAGEUP', down: true });
      fromBridge({ type: 'key', key: 'PageUp', code: 'KEY_PAGEUP', down: false });
    });
    const focusAfter = await page.evaluate(async () => (await import('/ui/app/state.js' as any)).S.canvas.focus);
    assert.notEqual(focusAfter, focusBefore, 'PageUp still steps canvas tab while in chat full-screen');

    // Exit chat full-screen: clicker LEFT/RIGHT no longer scroll chat
    await page.click('#btn-chat-fs');
    await page.evaluate(() => {
      document.getElementById('messages')!.scrollTop = 0;
    });
    await page.evaluate(async () => {
      const { fromBridge } = await import('/ui/clicker.js' as any);
      fromBridge({ type: 'key', key: 'ArrowRight', code: 'KEY_RIGHT', down: true, repeat: true });
      fromBridge({ type: 'key', key: 'ArrowRight', code: 'KEY_RIGHT', down: false });
    });
    const afterOff = await page.evaluate(() => document.getElementById('messages')!.scrollTop);
    assert.equal(afterOff, 0, 'ArrowRight does not scroll chat when chat full-screen is OFF');
  });

  test('review mode still works alongside pane full-screen, and light/dark themes render cleanly', async () => {
    await page.click('#btn-review');
    assert.equal(await page.evaluate(() => document.body.classList.contains('review')), true);
    await page.click('.rc-exit');
    assert.equal(await page.evaluate(() => document.body.classList.contains('review')), false);

    // Light + dark theme sanity check in chat full-screen
    await page.click('#btn-chat-fs');
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const bg = await page.evaluate(() => getComputedStyle(document.getElementById('chat-pane')!).backgroundColor);
      assert.ok(bg && bg !== 'rgba(0, 0, 0, 0)', `${scheme} chat-pane has solid background: ${bg}`);
    }
    await page.click('#btn-chat-fs');
    assert.equal(await page.evaluate(() => document.body.classList.contains('chat-fs')), false);
  });
});
