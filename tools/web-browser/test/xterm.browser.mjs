// BR-XTERM: typing & clipboard paste into xterm.js terminals (Google Cloud Shell, etc.) via:
// 1. browser_read({elements: true}), browser_type, and browser_act (including newlines & replace mode without Ctrl+A);
// 2. Canvas live view (server.mjs + app/app.js): keyboard typing (printable chars + Enter) and clipboard paste
//    (Ctrl+V / Cmd+V not swallowed by preventDefault, paste event forwarded via CDP Input.insertText + Enter).
//   PLAYWRIGHT_BROWSERS_PATH=~/.cache/ms-playwright node --test tools/web-browser/test/xterm.browser.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SDK = process.env.UPA_NODE_MODULES || path.resolve(DIR, '..', '..', 'node_modules');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-xterm-')));
process.env.WEB_BROWSER_STATE = path.join(TMP, 'state');
for (const k of ['LOCATE_URL', 'LOCATE_TOKEN', 'UPA_SERVICE_VISION_URL', 'UPA_SERVICE_VISION_TOKEN', 'UPA_SERVICE_VISION_LIST']) delete process.env[k];

const B = await import('../lib/browser.mjs');
const skip = !B.chromePath() ? 'no Chromium' : !fs.existsSync(`${SDK}/@modelcontextprotocol/sdk`) ? 'no MCP SDK' : false;

// Authentic xterm.js-style fixture: canvas inside .xterm-screen + hidden .xterm-helper-textarea that
// captures input/keydown events and immediately clears textarea.value after each input event.
const XTERM_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Cloud Shell — xterm.js fixture</title>
<style>
  body { margin: 0; padding: 20px; background: #1e1e1e; color: #ddd; font-family: monospace; }
  .xterm { position: relative; width: 760px; height: 340px; background: #000; border: 1px solid #444; cursor: text; }
  .xterm-screen { position: relative; width: 100%; height: 100%; }
  .xterm-screen canvas { display: block; width: 100%; height: 100%; }
  .xterm-helper-textarea {
    position: absolute; opacity: 0; left: -9999em; top: 0; width: 0; height: 0; z-index: -5;
    resize: none; border: 0; padding: 0; margin: 0;
  }
</style>
</head>
<body>
  <div id="term" class="xterm" tabindex="0">
    <div class="xterm-screen">
      <canvas id="screen" width="760" height="340"></canvas>
      <textarea class="xterm-helper-textarea" aria-label="Terminal input" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></textarea>
    </div>
  </div>
  <pre id="log"></pre>
<script>
  const term = document.getElementById('term');
  const ta = term.querySelector('.xterm-helper-textarea');
  const log = document.getElementById('log');
  const state = window.__xterm = { buf: '', commands: [], keydowns: [], ctrlA: 0 };

  const render = () => { log.textContent = JSON.stringify(state); };
  term.addEventListener('mousedown', () => { setTimeout(() => ta.focus(), 0); });
  term.addEventListener('click', () => { ta.focus(); });

  ta.addEventListener('keydown', (e) => {
    state.keydowns.push({ key: e.key, ctrl: e.ctrlKey, meta: e.metaKey });
    if (e.ctrlKey && e.key.toLowerCase() === 'a') {
      state.ctrlA++;
      e.preventDefault();
      render();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      state.commands.push(state.buf);
      state.buf = '';
      ta.value = '';
      render();
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      state.buf = state.buf.slice(0, -1);
      render();
    }
  });

  // Real xterm.js reads textarea.value on input and immediately resets it to ''
  ta.addEventListener('input', () => {
    if (ta.value) {
      state.buf += ta.value;
      ta.value = '';
      render();
    }
  });
  render();
</script>
</body>
</html>`;

const site = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(XTERM_HTML);
});

let base = '';
let client;
let viewServer;
let viewBase = '';

before(async () => {
  if (skip) return;
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${site.address().port}`;

  const { Client } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
  const { StdioClientTransport } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/stdio.js`);
  const env = { ...process.env, UPA_NODE_MODULES: SDK, DOWNLOAD_DIR: path.join(TMP, 'downloads') };
  for (const k of ['UPA_API', 'UPA_TOKEN', 'UPA_HOME', 'LOCATE_URL']) delete env[k];
  client = new Client({ name: 'xterm-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(DIR, 'mcp.mjs')], env, stderr: 'inherit' }));

  // Start the canvas live-view server on a random free port.
  const port = await new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  viewBase = `http://127.0.0.1:${port}`;
  viewServer = spawn(process.execPath, [path.join(DIR, 'server.mjs')], {
    env: { ...env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (let i = 0; i < 40; i++) {
    const ok = await fetch(`${viewBase}/api/status?session=main`).then((r) => r.ok, () => false);
    if (ok) break;
    await B.sleep(100);
  }
});

after(async () => {
  if (viewServer) { viewServer.kill('SIGTERM'); viewServer = null; }
  if (client) await client.close().catch(() => {});
  await B.stopBrowser().catch(() => {});
  site.close();
  if (!process.env.KEEP) fs.rmSync(TMP, { recursive: true, force: true });
});

const call = async (name, args = {}) => (await client.callTool({ name, arguments: args })).content.map((c) => c.text).join('\n');
const peek = async (session = 'main') => { const t = new B.Tab(session); await t.attach(); return t; };
const xtermState = async (session = 'main') => (await peek(session)).js('window.__xterm');

test('BR-XTERM: browser_read lists xterm, browser_type and browser_act type commands & newlines without Ctrl+A', { skip }, async () => {
  await call('browser_open', { url: `${base}/`, session: 'xt' });
  await call('browser_grounding', { use: 'dom', session: 'xt' });

  const els = await call('browser_read', { elements: true, session: 'xt' });
  assert.match(els, /textbox "Terminal input"/, `xterm should appear in elements list: ${els}`);

  // 1. browser_type with target + trailing newline executes the command via Enter
  const r1 = await call('browser_type', { text: 'echo hello-xterm\n', target: 'Terminal input', session: 'xt' });
  assert.match(r1, /terminal input/, `should recognize xterm terminal: ${r1}`);

  // 2. browser_act typing into the focused terminal + pressing Enter
  await call('browser_act', { instruction: "type 'gcloud auth list' and press Enter", session: 'xt' });

  // 3. multi-line browser_type with mode: 'replace' must NOT send Ctrl+A and must execute every line
  await call('browser_type', { text: 'pwd\nwhoami\n', mode: 'replace', session: 'xt' });

  const st = await xtermState('xt');
  assert.deepEqual(st.commands, ['echo hello-xterm', 'gcloud auth list', 'pwd', 'whoami']);
  assert.equal(st.ctrlA, 0, 'must never send Ctrl+A in xterm');
});

test('BR-XTERM: canvas live view forwards keyboard typing and clipboard paste (Ctrl+V -> paste -> Input.insertText) into xterm', { skip }, async () => {
  await call('browser_open', { url: `${base}/`, session: 'main' });
  await call('browser_grounding', { use: 'dom', session: 'main' });

  // Connect an SSE viewer so server.mjs attaches its screencast/input CDP session to main
  const ac = new AbortController();
  const sse = fetch(`${viewBase}/api/stream?session=main`, { signal: ac.signal }).catch(() => {});
  for (let i = 0; i < 40; i++) {
    const st = await fetch(`${viewBase}/api/status?session=main`).then((r) => r.json());
    if (st.viewers >= 1 && st.url.startsWith(base)) break;
    await B.sleep(100);
  }

  try {
    // Click the xterm terminal via live-view mouse events
    await fetch(`${viewBase}/api/input?session=main`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        events: [
          { t: 'mouse', type: 'mousePressed', x: 0.2, y: 0.2, button: 'left', clicks: 1, mods: 0 },
          { t: 'mouse', type: 'mouseReleased', x: 0.2, y: 0.2, button: 'left', clicks: 1, mods: 0 },
        ],
      }),
    });
    await B.sleep(150);

    // Type printable characters + Enter via live-view keyboard forwarding
    const typed = 'ls -la';
    const keyBatch = [...typed].map((ch) => ({ t: 'text', text: ch }));
    keyBatch.push({ t: 'key', key: 'Enter', mods: 0 });
    await fetch(`${viewBase}/api/input?session=main`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events: keyBatch }),
    });

    // Forward multi-line clipboard paste via live-view paste event
    await fetch(`${viewBase}/api/input?session=main`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events: [{ t: 'paste', text: 'echo pasted-1\necho pasted-2\n' }] }),
    });
    await B.sleep(200);

    const st = await xtermState('main');
    assert.deepEqual(st.commands, ['ls -la', 'echo pasted-1', 'echo pasted-2']);

    // Now open the real live-view UI (app/index.html) in a separate session and verify Ctrl+V is NOT
    // preventDefault()'d and that a browser paste event forwards clipboard text to /api/input -> xterm!
    await call('browser_open', { url: `${viewBase}/?session=main`, session: 'viewer' });
    const viewer = await peek('viewer');
    // Take control in the live view UI
    await viewer.js(`(() => { document.getElementById('ctl').click(); })()`);
    await B.sleep(150);

    const ctrlVPrevented = await viewer.js(`(() => {
      const stage = document.getElementById('stage');
      stage.focus();
      const ev = new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true });
      stage.dispatchEvent(ev);
      return ev.defaultPrevented;
    })()`);
    assert.equal(ctrlVPrevented, false, 'Ctrl+V must NOT be preventDefault()d so native paste event fires');

    await viewer.js(`(() => {
      const dt = new DataTransfer();
      dt.setData('text/plain', 'echo from-live-view-paste\\n');
      const pe = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      window.dispatchEvent(pe);
    })()`);
    await B.sleep(400);

    const st2 = await xtermState('main');
    assert.deepEqual(st2.commands, ['ls -la', 'echo pasted-1', 'echo pasted-2', 'echo from-live-view-paste']);
  } finally {
    ac.abort();
    await sse;
  }
});
