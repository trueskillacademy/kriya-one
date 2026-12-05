// browser_act's scroll words (item 103), pure: what each "scroll …" step means, and that none of them is ever a click
// (a "scroll …" the words can't read is refused: "scroll down in the cart drawer" once fell through to a click on the
// page's floating "Scroll to Top" button). The pages themselves: scroll.browser.mjs.
//   node tools/web-browser/test/scroll-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.WEB_BROWSER_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-scroll-parse-'));
const { parseStep, splitSteps } = await import('../lib/act.mjs');
const { movedPhrase } = await import('../lib/scroll.mjs');

const step = (t) => parseStep(t);

test('the plain forms: direction, amount, times', () => {
  assert.deepEqual(step('scroll down'), { op: 'scroll', dir: 1, frac: 0.8, times: 1, target: null });
  assert.deepEqual(step('scroll up'), { op: 'scroll', dir: -1, frac: 0.8, times: 1, target: null });
  assert.deepEqual(step('scroll'), { op: 'scroll', dir: 1, frac: 0.8, times: 1, target: null });
  assert.equal(step('scroll down half a page').frac, 0.5);
  assert.equal(step('scroll up half a screen').frac, 0.5);
  assert.equal(step('scroll down a page').frac, 1);
  assert.equal(step('scroll down 2 pages').frac, 2);
  assert.equal(step('scroll down a bit').frac, 0.35);
  assert.equal(step('scroll down a little bit more').frac, 0.35);
  assert.equal(step('scroll down a lot').frac, 2);
  assert.deepEqual(step('scroll down 500px'), { op: 'scroll', dir: 1, px: 500, times: 1, target: null });
  assert.deepEqual(step('scroll up by 120 pixels'), { op: 'scroll', dir: -1, px: 120, times: 1, target: null });
  assert.equal(step('scroll down 3 times').times, 3);
  assert.equal(step('scroll down twice').times, 2);
  assert.equal(step('scroll the page down').target, null, 'the page is the default');
  assert.equal(step('scroll down on the product page').target, null);
});

test('where: a container by name, by [n], near some text', () => {
  assert.equal(step('scroll down in the cart drawer').target, 'the cart drawer');
  assert.equal(step('scroll down inside the modal').target, 'the modal');
  assert.deepEqual(step('scroll down 3 times inside [12]'), { op: 'scroll', dir: 1, frac: 0.8, times: 3, target: '[12]' });
  assert.equal(step('scroll the cart drawer down').target, 'the cart drawer');
  assert.deepEqual(step("scroll the list near 'Subtotal'"), { op: 'scroll', dir: 1, frac: 0.8, times: 1, target: "the list near 'Subtotal'" });
  assert.equal(step("scroll the list near 'Subtotal' up").dir, -1);
  assert.equal(step('scroll up half a page within the sidebar').target, 'the sidebar');
});

test('edges, until, to an element', () => {
  assert.deepEqual(step('scroll to the top'), { op: 'scroll', edge: 'top', dir: -1, times: 1, target: null });
  assert.deepEqual(step('scroll to the bottom of the page'), { op: 'scroll', edge: 'bottom', dir: 1, times: 1, target: null });
  assert.deepEqual(step('scroll to the bottom of the drawer'), { op: 'scroll', edge: 'bottom', dir: 1, times: 1, target: 'the drawer' });
  assert.deepEqual(step('scroll the drawer to the top'), { op: 'scroll', edge: 'top', dir: -1, times: 1, target: 'the drawer' });
  assert.equal(step('scroll down to the end of the list').target, 'the list');
  assert.deepEqual(step("scroll until 'Item 57' is visible"), { op: 'scrollUntil', target: "'Item 57'", max: 30 });
  assert.deepEqual(step('scroll to the Pricing section'), { op: 'scrollTo', target: 'the Pricing section' });
});

test('a scroll is never a click: the "Scroll to Top" words scroll, unreadable ones are refused', () => {
  for (const t of ['Scroll to Top', 'scroll to top', 'scroll down in the cart drawer', 'scroll down 3 times', 'scroll down a bit more please', "scroll the list near 'Subtotal'",
    'scroll down and down and down', 'scroll 3', 'scroll down three times to the left', 'scroll sideways', 'scroll ↓']) {
    for (const s of splitSteps(t).map(step)) assert.notEqual(s.op, 'click', `${t} → ${JSON.stringify(s)}`);
  }
  assert.equal(step('Scroll to Top').op, 'scroll', '"Scroll to Top" scrolls to the top, never clicks the button');
  assert.equal(step('scroll the drawer down in the modal').op, 'error', 'a subject and a place: unclear, refused');
  assert.match(step('scroll the drawer down in the modal').message, /can't read the scroll/);
  // Clicking the button is still possible when asked for in so many words.
  assert.deepEqual(step('click the Scroll to Top button'), { op: 'click', target: 'the Scroll to Top button', clicks: 1, button: 'left' });
});

test('the result says what moved', () => {
  assert.equal(movedPhrase({ name: 'cart drawer "Your cart"', moved: 420, top: 420, max: 1180 }), 'cart drawer "Your cart" scrolled 420 px down (420/1180px)');
  assert.equal(movedPhrase({ name: 'the page', moved: -300, top: 0, max: 2000 }), 'the page scrolled 300 px up (0/2000px)');
  assert.equal(movedPhrase({ name: 'list', moved: 0, end: true }), 'nothing scrolled (end of the list)');
  assert.equal(movedPhrase({ name: 'the page', moved: 0, end: true }), 'nothing scrolled (end of the page)');
  assert.equal(movedPhrase({ error: 'nothing on this page scrolls' }), 'nothing scrolled (nothing on this page scrolls)');
  assert.match(movedPhrase({ name: 'panel', moved: 90, top: 90, max: 400, via: 'script' }), /by script/);
});

// BR1: a point from a screenshot
test('click at x,y parses to a point click, not a target', () => {
  assert.deepEqual(parseStep('click at 412,230'), { op: 'clickAt', x: 412, y: 230, clicks: 1, button: 'left' });
  assert.deepEqual(parseStep('click at (412, 230)'), { op: 'clickAt', x: 412, y: 230, clicks: 1, button: 'left' });
  assert.deepEqual(parseStep('double-click at x=10 y=20'), { op: 'clickAt', x: 10, y: 20, clicks: 2, button: 'left' });
  assert.equal(parseStep('right-click at 5,6').button, 'right');
  assert.equal(parseStep('click at the top of the page').op, 'click');
  assert.equal(parseStep('click on Settings').op, 'click');
});
