// fitViewport's sizing (lib/browser.mjs fitWindow) on a fake window that behaves like Chromium on Xvfb: the browser
// UI takes 143 px off the window, and a resize is acknowledged at once (getWindowForTarget already has the new bounds)
// but reaches the page later (on a busy machine the X configure event lands after the next measurement). CI 0.4.6
// (run 46481283559) saw the result in engine-browser-test 5: a 1280×943 page, the UI height added twice by the two
// fits back to back (ensureBrowser's, then Tab.attach's).
//   node tools/web-browser/test/fitviewport-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-fit-'));
process.env.WEB_BROWSER_STATE = path.join(TMP, 'state');
const { fitWindow, VIEWPORT } = await import('../lib/browser.mjs');
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

/** A window whose page sees a resize `lagMs` after it was asked for (0: at once, as headless). */
function fakeWindow({ ui = 143, outer = [1280, 800], lagMs = 0, steps = 1 } = {}) {
  const w = { ui, bounds: { width: outer[0], height: outer[1] }, page: [outer[0], outer[1] - ui], resizes: 0 };
  return {
    w,
    inner: async () => [...w.page],
    window: async () => ({ windowId: 1, bounds: { ...w.bounds } }),
    setBounds: async (id, b) => {
      w.resizes++;
      const from = [...w.page];
      w.bounds = { ...w.bounds, ...b };
      const to = [b.width, b.height - w.ui];
      // A resize may land in steps (configure events): the page passes through sizes in between.
      for (let s = 1; s <= steps; s++) {
        const at = [Math.round(from[0] + ((to[0] - from[0]) * s) / steps), Math.round(from[1] + ((to[1] - from[1]) * s) / steps)];
        if (lagMs === 0 && steps === 1) w.page = at;
        else setTimeout(() => { w.page = at; }, (lagMs * s) / steps);
      }
    },
  };
}

test('a resize that reaches the page at once (headless): one resize, the page is VIEWPORT', async () => {
  const f = fakeWindow();
  await fitWindow(f);
  await fitWindow(f);
  assert.deepEqual(f.w.page, [VIEWPORT.width, VIEWPORT.height]);
  assert.equal(f.w.resizes, 1);
});

test('a resize that reaches the page late (Xvfb on a busy runner): two fits back to back still give VIEWPORT', async () => {
  const f = fakeWindow({ lagMs: 300 });
  await fitWindow(f);
  await fitWindow(f);
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(f.w.page, [VIEWPORT.width, VIEWPORT.height], 'not the UI height twice (CI 0.4.6: 1280×943)');
  assert.equal(f.w.resizes, 1);
});

test('a resize that lands in steps: the fit waits for the page to settle, then it is VIEWPORT', async () => {
  const f = fakeWindow({ lagMs: 400, steps: 4 });
  await fitWindow(f);
  await fitWindow(f);
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(f.w.page, [VIEWPORT.width, VIEWPORT.height]);
});

test('a window that does not take the size: one try, no growing on every call', async () => {
  const f = fakeWindow();
  f.setBounds = async () => { f.w.resizes++; }; // ignored
  const t0 = Date.now();
  await fitWindow(f);
  assert.equal(f.w.resizes, 1);
  assert.ok(Date.now() - t0 < 5000);
});

test('the browser UI changes after a resize (an info bar shows up): the next round corrects it', async () => {
  const f = fakeWindow({ lagMs: 100 });
  const set = f.setBounds;
  f.setBounds = async (id, b) => {
    await set(id, b);
    if (f.w.resizes === 1) setTimeout(() => { f.w.ui += 57; f.w.page = [f.w.page[0], f.w.bounds.height - f.w.ui]; }, 150); // the bar takes 57 px
  };
  await fitWindow(f);
  assert.deepEqual(f.w.page, [VIEWPORT.width, VIEWPORT.height]);
});
