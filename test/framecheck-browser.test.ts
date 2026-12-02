import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// A URL item whose site refuses to be framed shows a card (what happened, "Show in the live browser", "Open in a new
// tab") instead of a blank frame; a site that allows framing stays in its iframe, rendered, through re-renders of the
// canvas; and the item bar's live-browser button asks the assistant to show it with the web-browser tool.
// Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-framecheck-b-');
const PORT = await freePort(2);
const PANEL = `http://127.0.0.1:${PORT}`;
const TOKEN = 'framecheck-test-token';

let server: ChildProcess;
let site: http.Server;
let SITE = '';
let browser: Browser;

const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${PANEL}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return (await r.json()) as any;
};

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  // Another site (localhost vs 127.0.0.1): one page refuses framing, one is a small SPA that renders itself.
  site = http.createServer((q, r) => {
    if (q.url === '/deny') return r.writeHead(200, { 'content-type': 'text/html', 'x-frame-options': 'DENY' }).end('<h1>no frames</h1>');
    r.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><body style="background:#e6eaef"><div id=root></div><script>document.getElementById("root").innerHTML="<h1>Admin sign in</h1>"</script>');
  });
  await new Promise<void>((r) => site.listen(0, '::', r)); // both stacks: the browser and the server's check resolve localhost on their own
  SITE = `http://localhost:${(site.address() as { port: number }).port}`;
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-fctest-${PORT}`, UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  site?.close();
  spawnSync('tmux', ['-L', `upa-fctest-${PORT}`, 'kill-server']);
});

describe('URL items that cannot be framed', { skip }, () => {
  test('a framable SPA stays rendered in its iframe; a refusing site gets the card', { timeout: 90_000 }, async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await agent('canvas_show', { title: 'SPA', url: `${SITE}/admin` });
    await page.goto(`${PANEL}/`);
    const spa = page.frameLocator('iframe.frame');
    await spa.locator('h1', { hasText: 'Admin sign in' }).waitFor();
    const el = await page.locator('iframe.frame').elementHandle();
    // Canvas events that don't change the item (another item without focus, a title-only change) keep the same frame.
    await agent('canvas_show', { title: 'Other', html: '<p>other</p>', focus: false });
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate((e) => e!.isConnected, el), true, 'the same iframe element');
    assert.equal(await spa.locator('h1').innerText(), 'Admin sign in');
    assert.equal(await page.locator('.frame-blocked').count(), 0);

    const r = await agent('canvas_show', { title: 'Denied', url: `${SITE}/deny` });
    await page.locator('.frame-blocked').waitFor();
    assert.match(await page.locator('.frame-blocked').innerText(), /X-Frame-Options: DENY/);
    assert.equal(await page.locator('.frame-blocked a[target=_blank]').getAttribute('href'), `${SITE}/deny`);
    assert.equal(await page.locator('iframe.frame').count(), 0, 'no blank frame left behind');

    // "Show in the live browser" asks the assistant (a canvas message in the chat).
    await page.locator('.frame-blocked button', { hasText: 'Show in the live browser' }).click();
    const chat = async () => (await (await fetch(`${PANEL}/api/state`)).json()).chat as any[];
    let msg: any;
    for (let i = 0; i < 50 && !msg; i++) {
      msg = (await chat()).find((m) => m.role === 'user' && /live browser/.test(m.text ?? ''));
      if (!msg) await page.waitForTimeout(100);
    }
    assert.ok(msg, 'a message to the assistant');
    assert.match(msg.text, /browser_open/);
    assert.match(msg.text, new RegExp(`${SITE}/deny`.replace(/[.:/]/g, '\\$&')));
    assert.equal(msg.meta?.itemId ?? msg.itemId, r.item_id);

    // Back to the framable item: an iframe again, rendered, with the live-browser button in its bar.
    await page.locator('#item-tabs button', { hasText: 'SPA' }).click();
    await spa.locator('h1', { hasText: 'Admin sign in' }).waitFor();
    assert.equal(await page.locator('.item-bar button[aria-label="Show in the live browser"]').count(), 1);
    await page.close();
  });
});
