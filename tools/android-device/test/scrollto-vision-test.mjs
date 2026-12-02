// b16: device_scroll_to on a phone bridge with a vision service. Amazon's "Add to cart" (in a web view) is not in the
// UI tree: the tree-only scroll went past it to the end of the page. Now each step's screenshot is checked with the
// grounding service (it only finds: nothing is tapped), in steps of about half a screen, stopping on a match.
// Fakes only: a fake bridge phone (dump / screenshotJpeg / run) over a tall page, and a fake LocateAnything.
// Usage: node test/scrollto-vision-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scrollto-vision-'));
process.env.ANDROID_DEVICE_STATE = tmp;

let failed = 0;
const check = async (what, fn) => { try { await fn(); console.log(`PASS ${what}`); } catch (e) { failed++; console.log(`FAIL ${what}\n  ${e.stack}`); } };

// ---------------------------------------------------------------- a fake LocateAnything
// The "JPEG" the fake phone sends is `page offset=<px>`; the service finds "Add to cart" when it is in that view
// (page y 3000–3100), or, with `pointAt`, always points at a fixed spot (a model that points even when it shouldn't).
const vision = { calls: 0, pointAt: null };
const srv = http.createServer((req, res) => {
  if (req.url === '/health') return res.end('{"ok":true}');
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    vision.calls++;
    const off = Number(/offset=(\d+)/.exec(body)?.[1] ?? -1);
    const items = [];
    if (vision.pointAt) items.push({ type: 'point', point: vision.pointAt });
    else if (/Add to cart/.test(body) && off >= 0 && 3000 - off >= 80 && 3100 - off <= 2320) items.push({ type: 'box', box: [100, (3000 - off) / 2, 500, (3100 - off) / 2] }); // half-size image pixels
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ items }));
  });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const VISION = `http://127.0.0.1:${srv.address().port}`;

const { scrollTo } = await import('../lib/act.mjs');

/** A bridge phone over a 6000 px page; a scroll moves it ~1000 px; "Add to cart" is drawn at 3000–3100 only. */
function fakeBridge({ treeHasCart = false, extraNode = null } = {}) {
  const st = { off: 0, ops: [] };
  const N = (text, y) => ({ text, desc: '', hint: '', id: '', cls: 'android.view.View', pkg: 'in.amazon.mShop.android.shopping', click: false, edit: false, check: false, enabled: true, depth: 1, b: [40, y, 1040, y + 80], x: 540, y: y + 40 });
  return {
    st, fast: true,
    async screenSize() { return { w: 1080, h: 2400 }; },
    async dump() {
      const rows = [];
      for (let py = 0; py < 6000; py += 400) {
        const y = py - st.off;
        if (y >= 0 && y < 2300) rows.push(N(`Item at ${py}`, y));
      }
      // the web button: in the tree as "Submit" (its caption is not)
      const by = 2980 - st.off;
      if (by >= 0 && by < 2300) rows.push({ ...N(treeHasCart ? 'Add to cart' : '', by), desc: 'Submit', click: true, cls: 'android.widget.Button', b: [40, by, 1040, by + 140] });
      if (extraNode) rows.push(extraNode);
      return [{ ...N('', 0), b: [0, 0, 1080, 2400], depth: 0, cls: 'android.webkit.WebView' }, ...rows];
    },
    async screenshotJpeg() { return { jpeg: Buffer.from(`page offset=${st.off}`), w: 540, h: 1200 }; },
    async run(steps) {
      st.ops.push(...steps);
      for (const s of steps) if (s.op === 'scroll') st.off = Math.min(3600, st.off + (s.dir === 'down' ? 1000 : -1000));
      if (steps[0].op === 'scroll_to') return { steps: [{ op: 'scroll_to', scrolls: 3, end: true }], failed: { code: 'not_found', message: '"Add to cart" is not on this screen: scrolled down to the end (3 scrolls)' } };
      return { steps: steps.map((s) => ({ op: s.op })) };
    },
  };
}

await check('not in the UI tree: found on a screenshot, at half-screen steps, never tapped; its position in screen pixels', async () => {
  process.env.LOCATE_URL = VISION;
  vision.calls = 0; vision.pointAt = null;
  const dev = fakeBridge();
  const r = await scrollTo(dev, 'Add to cart', { dir: 'down', max: 8 });
  assert.ok(!r.failed, r.line);
  assert.equal(r.found.via, 'vision');
  assert.deepEqual([r.found.x, r.found.y], [600, 3050 - dev.st.off]);
  assert.equal(dev.st.off, 1000, 'stopped at the first view that shows it (no overshoot)');
  assert.match(r.line, /^scrolled to "Add to cart" at \(600,2050\) after 1 scrolls \(found on the screenshot by .*not tapped\)$/);
  assert.ok(dev.st.ops.every((s) => s.op === 'scroll' && s.amount === 0.5), JSON.stringify(dev.st.ops));
  assert.ok(vision.calls >= 2);
});

await check('in the UI tree: found by its text first (no vision call for that view)', async () => {
  vision.calls = 0;
  const dev = fakeBridge({ treeHasCart: true });
  const r = await scrollTo(dev, 'Add to cart', { dir: 'down' });
  assert.equal(r.found.via, 'UI text');
  assert.equal(vision.calls, 1, 'only the first view (nothing there) went to vision');
});

await check('a model that points at an element named otherwise is not taken; the end of the page stops it', async () => {
  vision.calls = 0; vision.pointAt = [270, 220]; // (540, 440) in screen pixels: on the sticky "Customer reviews" bar
  const dev = fakeBridge({ extraNode: { text: 'Customer reviews', desc: '', hint: '', id: '', cls: 'android.view.View', pkg: 'in.amazon.mShop.android.shopping', click: false, edit: false, check: false, enabled: true, depth: 1, b: [0, 400, 1080, 500], x: 540, y: 450 } });
  const r = await scrollTo(dev, 'Add to cart', { dir: 'down', max: 8 });
  assert.ok(r.failed, r.line);
  assert.match(r.line, /is not on this page: scrolled down to the end/);
  assert.ok(dev.st.ops.every((s) => s.op === 'scroll'), 'never tapped');
  vision.pointAt = null;
});

await check('no vision service: the bridge\'s own scroll_to (one request), as before', async () => {
  delete process.env.LOCATE_URL;
  process.env.UPA_SERVICE_VISION_LIST = '[]';
  const dev = fakeBridge();
  const r = await scrollTo(dev, 'Add to cart', { dir: 'down' });
  assert.ok(r.failed);
  assert.deepEqual(dev.st.ops.map((s) => s.op), ['scroll_to']);
});

srv.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
