// BR-HEAVY: heavy SPAs (Oracle Cloud Console, Outlook on the web: 30k+ DOM nodes, fixed app shells, busy main thread)
// in 4 GB containers:
// 1. launchArgs includes low-RAM container flags without weakening security/sandbox or adding --enable-automation;
// 2. browser_read (text & elements) and browser_act stay bounded and responsive on a 35,000-node SPA;
// 3. Runtime.evaluate passes a CDP-level timeout and recovers cleanly from both a synchronous JS stall and an
//    unresolved Promise timeout so subsequent commands are never wedged.
//   PLAYWRIGHT_BROWSERS_PATH=~/.cache/ms-playwright node --test tools/web-browser/test/heavy-spa.browser.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SDK = process.env.UPA_NODE_MODULES || path.resolve(DIR, '..', '..', 'node_modules');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-heavy-')));
process.env.WEB_BROWSER_STATE = path.join(TMP, 'state');
for (const k of ['LOCATE_URL', 'LOCATE_TOKEN', 'UPA_SERVICE_VISION_URL', 'UPA_SERVICE_VISION_TOKEN', 'UPA_SERVICE_VISION_LIST']) delete process.env[k];

const B = await import('../lib/browser.mjs');
const { launchArgs } = await import('../lib/engine.mjs');
const skip = !B.chromePath() ? 'no Chromium' : !fs.existsSync(`${SDK}/@modelcontextprotocol/sdk`) ? 'no MCP SDK' : false;

// Heavy SPA fixture: fixed app shell + 35,000+ DOM nodes (deeply nested rows, spans, hidden text, comments)
const HEAVY_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Heavy Cloud Console SPA</title>
<style>
  body { margin: 0; font-family: sans-serif; }
  .shell { position: fixed; inset: 0; display: flex; flex-direction: column; overflow: hidden; }
  header { padding: 12px 16px; background: #1a202c; color: #fff; display: flex; gap: 12px; align-items: center; }
  main { flex: 1; overflow: auto; padding: 12px; }
  .row { display: flex; gap: 8px; padding: 4px; border-bottom: 1px solid #eee; }
</style>
</head>
<body>
<div class="shell" id="app">
  <header>
    <h1>Cloud Console</h1>
    <input id="q" type="search" placeholder="Search resources" aria-label="Search resources">
    <button id="run" type="button">Run Action</button>
    <span id="status">idle</span>
  </header>
  <main id="grid"></main>
</div>
<script>
  document.getElementById('run').addEventListener('click', () => {
    document.getElementById('status').textContent = 'action-ok';
  });
  // Build ~35,000 DOM nodes synchronously before load completes
  const grid = document.getElementById('grid');
  const frag = document.createDocumentFragment();
  for (let i = 0; i < 5000; i++) {
    const row = document.createElement('div');
    row.className = 'row';
    for (let j = 0; j < 6; j++) {
      const span = document.createElement('span');
      span.textContent = 'cell-' + i + '-' + j;
      row.appendChild(span);
    }
    frag.appendChild(row);
  }
  grid.appendChild(frag);
  window.__nodeCount = document.querySelectorAll('*').length;
</script>
</body>
</html>`;

const site = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(HEAVY_HTML);
});

let base = '';
let client;

before(async () => {
  if (skip) return;
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${site.address().port}`;
  const { Client } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
  const { StdioClientTransport } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/stdio.js`);
  const env = { ...process.env, UPA_NODE_MODULES: SDK, DOWNLOAD_DIR: path.join(TMP, 'downloads') };
  for (const k of ['UPA_API', 'UPA_TOKEN', 'UPA_HOME', 'LOCATE_URL']) delete env[k];
  client = new Client({ name: 'heavy-spa-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(DIR, 'mcp.mjs')], env, stderr: 'inherit' }));
});

after(async () => {
  if (client) await client.close().catch(() => {});
  await B.stopBrowser().catch(() => {});
  site.close();
  if (!process.env.KEEP) fs.rmSync(TMP, { recursive: true, force: true });
});

const call = async (name, args = {}) => (await client.callTool({ name, arguments: args })).content.map((c) => c.text).join('\n');

test('BR-HEAVY: launchArgs includes low-RAM container flags while keeping security/identity invariants', () => {
  const args = launchArgs({ profile: '/tmp/p', userAgent: 'UA' });
  for (const flag of ['--disable-dev-shm-usage', '--disable-background-networking', '--disable-component-update', '--disable-extensions', '--disable-sync', '--renderer-process-limit=4']) {
    assert.ok(args.includes(flag), `missing flag ${flag}`);
  }
  assert.ok(args.includes('--remote-debugging-pipe'));
  assert.ok(!args.some((a) => /enable-automation/.test(a)));
});

test('BR-HEAVY: 35k-node SPA stays bounded and responsive for browser_read (text & elements) and browser_act', { skip }, async () => {
  await call('browser_open', { url: `${base}/`, session: 'heavy' });
  await call('browser_grounding', { use: 'dom', session: 'heavy' });

  const tab = new B.Tab('heavy');
  await tab.attach();
  const count = await tab.js('window.__nodeCount');
  assert.ok(count >= 35000, `expected >= 35000 DOM nodes, got ${count}`);

  // 1. browser_read (text) must return quickly (< 4s) with visible header text
  const t0 = Date.now();
  const textOut = await call('browser_read', { session: 'heavy' });
  const dtText = Date.now() - t0;
  assert.match(textOut, /Cloud Console/);
  assert.ok(dtText < 4000, `browser_read text took ${dtText}ms (should be bounded)`);

  // 2. browser_read({ elements: true }) must return quickly (< 4s) and list Run Action + Search resources
  const t1 = Date.now();
  const elsOut = await call('browser_read', { elements: true, session: 'heavy' });
  const dtEls = Date.now() - t1;
  assert.match(elsOut, /Run Action/);
  assert.match(elsOut, /Search resources/);
  assert.ok(dtEls < 4000, `browser_read elements took ${dtEls}ms (should be bounded)`);

  // 3. browser_act clicks Run Action cleanly without timing out in popup scans / grounding
  const actOut = await call('browser_act', { instruction: 'click Run Action', session: 'heavy' });
  assert.doesNotMatch(actOut, /timed out|FAILED/i);
  assert.equal(await tab.js("document.getElementById('status').textContent"), 'action-ok');
});

test('BR-HEAVY: Runtime.evaluate timeout (sync loop & hung promise) recovers cleanly without poisoning next calls', { skip }, async () => {
  await call('browser_open', { url: `${base}/`, session: 'recover' });
  const tab = new B.Tab('recover');
  await tab.attach();

  // 1. Synchronous busy-loop exceeding timeout: CDP Runtime.evaluate timeout terminates V8 execution promptly
  const t0 = Date.now();
  await assert.rejects(
    () => tab.js('(() => { const end = Date.now() + 10000; while (Date.now() < end) {} return 1; })()', undefined, 1000),
    /timed out|Execution was terminated/i,
  );
  const dtSync = Date.now() - t0;
  assert.ok(dtSync < 4000, `sync loop timeout took ${dtSync}ms`);

  // Immediately responsive on the next evaluation
  assert.equal(await tab.js('21 + 21', undefined, 3000), 42);

  // 2. Hung unresolved Promise: client-side timeout fires, closes stale CDP session, and next call reconnects cleanly
  const t1 = Date.now();
  await assert.rejects(
    () => tab.js('new Promise(() => {})', undefined, 900),
    /timed out/i,
  );
  const dtAsync = Date.now() - t1;
  assert.ok(dtAsync < 3000, `hung promise timeout took ${dtAsync}ms`);

  // Next evaluation & MCP browser_read succeed cleanly
  assert.equal(await tab.js('100 + 23', undefined, 3000), 123);
  const readAfter = await call('browser_read', { session: 'recover' });
  assert.match(readAfter, /Cloud Console/);
});
