// BR1, headless end to end: elements inside cross-origin iframes. A checkout page (127.0.0.1:P1) embeds a card form
// from another site (localhost:P2: an out-of-process frame) and a newsletter widget from another origin of the same
// site (127.0.0.1:P2: same renderer, still unreadable by the page). browser_read({elements: true}) lists both
// frames' controls, "click [n]" / "type … into [n]" act on them, focus moves into the frame (Tab, typing), and
// "click at x,y" clicks a point from a screenshot (and says what is there, inside the frame).
// Usage: node test/frames.browser.mjs
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const DIR = path.resolve(import.meta.dirname, '..');
const SDK = process.env.UPA_NODE_MODULES || path.join(DIR, '../../node_modules');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-frames-')));
process.env.WEB_BROWSER_STATE = path.join(TMP, 'state');
const B = await import('../lib/browser.mjs');
if (!B.chromePath()) { console.log('skip: no Chromium'); process.exit(0); }

let failed = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${ok || !detail ? '' : `\n     ${String(detail).slice(0, 900)}`}`); if (!ok) failed++; };

const events = [];
const html = (h) => (req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(h);
const report = `<script>const say = (m) => parent.postMessage(m, '*');</script>`;
const frameSite = http.createServer((req, res) => {
  if (req.url === '/card') return html(`<!doctype html><title>Card</title>${report}<body style="font:16px sans-serif;margin:12px">
    <label>Card number <input id="num" oninput="say('num=' + this.value)"></label><br><br>
    <label>Name on card <input id="name" oninput="say('name=' + this.value)"></label><br><br>
    <button onclick="say('pay clicked')">Pay now</button></body>`)(req, res);
  if (req.url === '/widget') return html(`<!doctype html><title>News</title>${report}<body style="font:16px sans-serif;margin:12px">
    <button style="width:200px;height:40px" onclick="say('subscribe clicked')">Subscribe</button></body>`)(req, res);
  res.writeHead(404).end();
});
await new Promise((r) => frameSite.listen(0, '0.0.0.0', r));
const P2 = frameSite.address().port;
const pageSite = http.createServer((req, res) => {
  if (req.url === '/log') { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { events.push(b); res.end(); }); return; }
  html(`<!doctype html><title>Checkout</title><body style="font:16px sans-serif;margin:20px">
    <h1>Checkout</h1><button>Back to cart</button>
    <p><iframe title="card" src="http://localhost:${P2}/card" style="width:420px;height:190px;border:1px solid #888"></iframe></p>
    <p><iframe title="news" src="http://127.0.0.1:${P2}/widget" style="width:300px;height:80px;border:1px solid #888"></iframe></p>
    <script>addEventListener('message', (e) => fetch('/log', { method: 'POST', body: String(e.data) }));</script></body>`)(req, res);
});
await new Promise((r) => pageSite.listen(0, '127.0.0.1', r));
const P1 = pageSite.address().port;

const { Client } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
const { StdioClientTransport } = await import(`${SDK}/@modelcontextprotocol/sdk/dist/esm/client/stdio.js`);
const env = { ...process.env, UPA_NODE_MODULES: SDK, UPA_SHARED_DIR: path.join(TMP, 'shared'), DOWNLOAD_DIR: path.join(TMP, 'downloads') };
for (const k of ['LOCATE_URL', 'UPA_SERVICE_VISION_URL', 'UPA_SERVICE_VISION_LIST', 'UPA_API', 'UPA_HOME']) delete env[k];
const client = new Client({ name: 'frames-test', version: '1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(DIR, 'mcp.mjs')], env, stderr: 'inherit' }));
const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); return { s: r.content.map((x) => x.text).join('\n'), err: !!r.isError }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const saw = async (m, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (events.some((e) => (m instanceof RegExp ? m.test(e) : e === m))) return true; await sleep(100); } return false; };
const idx = (list, re) => { const m = list.split('\n').find((l) => re.test(l)); return m ? { n: Number(/^\[(\d+)\]/.exec(m)[1]), x: Number(/@(\d+),/.exec(m)[1]), y: Number(/@\d+,(\d+)/.exec(m)[1]), line: m } : null; };

try {
  let r = await call('browser_open', { url: `http://127.0.0.1:${P1}/` });
  check(/Checkout/.test(r.s), 'opened the checkout page', r.s);
  await sleep(500);
  const list = (await call('browser_read', { elements: true })).s;
  const back = idx(list, /button "Back to cart"/);
  const num = idx(list, /textbox "Card number".*frame "localhost:/);
  const name = idx(list, /textbox "Name on card".*frame "localhost:/);
  const pay = idx(list, /button "Pay now".*frame "localhost:/);
  const sub = idx(list, /button "Subscribe".*frame "127\.0\.0\.1:/);
  check(!!back, 'the page\'s own button is listed', list);
  check(!!(num && name && pay), 'a cross-SITE frame (out of process): its fields and button are listed, marked with the frame', list);
  check(!!sub, 'a cross-ORIGIN frame of the same site (another port): its button is listed', list);
  check(!!pay && pay.y > back.y && pay.x > 20 && pay.x < 460, 'frame rows are in page coordinates (inside the frame\'s box)', pay?.line);

  r = await call('browser_act', { instruction: `click [${pay.n}]` });
  check(!r.err && /clicked button "Pay now" in frame "localhost:\d+"/.test(r.s), 'click [n] inside the cross-site frame', r.s);
  check(await saw('pay clicked'), 'the frame got the click');
  r = await call('browser_act', { instruction: `type '4242 4242 4242 4242' into [${num.n}]` });
  check(!r.err && /typed/.test(r.s), 'type into [n] in the frame', r.s);
  check(await saw('num=4242 4242 4242 4242'), 'the text landed in the frame\'s field');
  r = await call('browser_act', { instruction: "press Tab and type 'Ada Lovelace'" });
  check(!r.err, 'keyboard: Tab moves focus within the frame', r.s);
  check(await saw('name=Ada Lovelace'), 'focus went to the next field of the frame (Name on card)', events.join(' | '));

  r = await call('browser_act', { instruction: `click [${sub.n}]` });
  check(!r.err && /Subscribe/.test(r.s), 'click [n] inside the same-site cross-origin frame', r.s);
  check(await saw('subscribe clicked'), 'that frame got the click');

  events.length = 0;
  r = await call('browser_act', { instruction: `click at ${sub.x},${sub.y}` });
  check(!r.err && /clicked button "Subscribe" in frame "127\.0\.0\.1:\d+" at \(\d+,\d+\) \[point\]/.test(r.s), '"click at x,y": clicks the point and says what is there, inside the frame', r.s);
  check(await saw('subscribe clicked'), 'the point click reached the frame');
  r = await call('browser_act', { instruction: `click at (${pay.x}, ${pay.y})` });
  check(!r.err && /Pay now/.test(r.s) && (await saw('pay clicked')), '"click at (x, y)" into the cross-site frame', r.s);
  r = await call('browser_act', { instruction: 'click at 5000,10' });
  check(/FAILED: not clicked: .*outside the viewport/.test(r.s), 'a point outside the viewport is refused', r.s);

  // The frame navigates: its old [n] is refused, not clicked somewhere else.
  await call('browser_act', { instruction: 'wait 0.2' });
  const page = await B.sessionPage('main');
  const c = await B.CDP.connect(page.webSocketDebuggerUrl);
  await c.send('Runtime.evaluate', { expression: `document.querySelector('iframe[title=card]').src = 'http://localhost:${P2}/widget'` });
  c.close();
  await sleep(800);
  r = await call('browser_act', { instruction: `click [${pay.n}]` });
  check(/FAILED: not done/.test(r.s) && !/\bclicked button/.test(r.s), 'a stale [n] in a frame that navigated is refused', r.s);
} catch (e) {
  check(false, 'no exception', e.stack);
} finally {
  await client.close().catch(() => {});
  await B.stopBrowser().catch(() => {});
  frameSite.close();
  pageSite.close();
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
