// web/kit/bootguard.js: a page whose own scripts fail to load is reloaded (a few times at most) instead of staying
// blank. In a full test run, a page now and then "loaded but never drew": Chromium had aborted its module scripts with
// net::ERR_NETWORK_CHANGED (the host's network changed mid-load: a Docker network, a VPN), and one failed import takes
// the whole module graph with it. A user whose Wi-Fi switches or whose VPN comes up mid-load saw the same blank panel.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { agentServer, launchChromium, needsChromium, type AgentServer } from './fixtures.ts';
import { freePort, tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const skip = needsChromium;
let server: AgentServer;
let browser: Browser;

before(async () => {
  if (skip) return;
  const home = tmpDir('upa-bootguard-');
  server = await agentServer({ home, port: await freePort(2), chat: [{ id: 'm1', ts: new Date().toISOString(), role: 'assistant', text: 'Hello there.', meta: {} }] });
  browser = await launchChromium();
});
after(async () => {
  await browser?.close().catch(() => {});
  await server?.stop();
});

test('the guard is in the page itself, allowed by its hash', { skip }, async () => {
  // In the page, before the module script: a file of its own would fail with the requests it is there for.
  const r = await fetch(server.base, { headers: { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' } });
  const html = await r.text();
  assert.match(html, /<script>\/\* A page whose own scripts fail[\s\S]*\(function \(\) \{[\s\S]*<\/script>[\s\S]*<script type="module"/);
  const inline = html.match(/<script>([\s\S]*?)<\/script>/)![1];
  const hash = `sha256-${(await import('node:crypto')).createHash('sha256').update(inline).digest('base64')}`;
  assert.ok(String(r.headers.get('content-security-policy')).includes(`'${hash}'`), 'the CSP allows exactly that script');
});

test('every request of the first load fails (a network change): the page loads again and draws, with no CSP error', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const csp: string[] = [];
  page.on('console', (m) => /Content Security Policy/i.test(m.text()) && csp.push(m.text()));
  let failing = true;
  let docs = 0;
  // The document comes; everything it asks for fails, the guard's way out included, until the page loads again.
  await page.route('**/*', (r) => {
    if (r.request().resourceType() === 'document') return (++docs > 1 && (failing = false), r.continue());
    return failing ? r.abort('internetdisconnected') : r.continue();
  });
  await page.goto(server.base);
  await page.waitForFunction(() => /Hello there\./.test(document.querySelector('#messages')?.textContent ?? ''), null, { timeout: 20_000 });
  assert.equal(docs, 2, 'loaded again once');
  assert.deepEqual(csp, []);
  await ctx.close();
});

test('an import of the panel that fails while the page loads: the page reloads once and draws', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  let tries = 0;
  // One module deep in the panel's graph fails the way a network change makes it fail, the first time only.
  await page.route('**/ui/app/render.js', (r) => (++tries === 1 ? r.abort('internetdisconnected') : r.continue()));
  await page.goto(server.base);
  await page.waitForSelector('#messages .msg', { state: 'attached', timeout: 20_000 });
  assert.equal(tries, 2, 'loaded again once');
  // The count is forgotten after a good load: the next failure gets its retries again.
  assert.equal(await page.evaluate(() => sessionStorage.getItem(`kriya-bootguard:${location.pathname}`)), null);
  await ctx.close();
});

test('a script that keeps failing: three reloads, then the page is left alone (no loop)', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  let tries = 0;
  await page.route('**/ui/app/render.js', (r) => (++tries, r.abort('internetdisconnected')));
  await page.goto(server.base);
  // 0.4 + 1.2 + 3.6 s of waits, then nothing more.
  await page.waitForTimeout(8000);
  assert.equal(tries, 4, 'the first load and three more');
  assert.equal(await page.evaluate(() => sessionStorage.getItem(`kriya-bootguard:${location.pathname}`)), '3');
  await ctx.close();
});

test('the first /api/state the network drops: the panel asks again and draws (web/app/boot.js)', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  let tries = 0;
  await page.route('**/api/state', (r) => (++tries === 1 ? r.abort('internetdisconnected') : r.continue()));
  await page.goto(server.base);
  await page.waitForFunction(() => /Hello there\./.test(document.querySelector('#messages')?.textContent ?? ''), null, { timeout: 20_000 });
  assert.ok(tries >= 2, `asked again (${tries})`);
  assert.doesNotMatch(await page.textContent('#messages') ?? '', /Could not load/);
  await ctx.close();
});
