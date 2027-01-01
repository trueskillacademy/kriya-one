// Headless Chromium, end to end: a click lands on what it names, also at the edge of the screen (BROWSERCLICK1).
//   - a link of which only the top few pixels show at the bottom edge: scrolled into view first, then clicked (it was
//     aimed at its centre, below the screen: the page's link got nothing and the answer was "nothing changed");
//   - a row half hidden by its own scrolling list: the row gets the click, not the button under the list;
//   - something fixed that hangs off the screen and can't be scrolled: clicked on the part that shows;
//   - one mouse press for each of these, never a second one;
//   - "nothing changed" stays as it is for a button that does nothing, and says more when the click did not get there;
//   - the same for a link well inside the page, when the press gets lost or lands elsewhere; a click that the link did get
//     and that did nothing stays a plain "nothing changed";
//   - the same on a page lower than 800 px (on a slow machine the window is sometimes not fitted: other links are at the edge).
// Usage: node test/clickedge.browser.mjs
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-clickedge-')));
process.env.WEB_BROWSER_STATE = path.join(TMP, 'state');
const B = await import('../lib/browser.mjs');
const { act } = await import('../lib/act.mjs');
if (!B.chromePath()) { console.log('skip: no Chromium'); process.exit(0); }

let failed = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${ok || !detail ? '' : `\n     ${detail}`}`); if (!ok) failed++; };

// Every page tells which mouse presses and clicks it got, and on what.
const got = [];
const TELL = `<script>for (const t of ['mousedown', 'click']) addEventListener(t, (e) => navigator.sendBeacon('/log?' + t + ':' + (e.target.closest('[id]')?.id || e.target.tagName)), true)</script>`;
const PAGES = {
  edge: (q) => `<body style="margin:0;height:843px"><a id="more" href="/there" style="position:absolute;left:594px;top:${q.get('top')}px;font:16px/19px sans-serif">Learn more</a>`,
  dead: () => `<body style="margin:0;height:843px"><a id="more" href="/there" onclick="event.preventDefault()" style="position:absolute;left:594px;top:739px;font:16px/19px sans-serif">Learn more</a>`,
  list: () => `<body style="margin:0"><div style="height:210px;overflow:auto;width:400px">${Array.from({ length: 9 }, (_, i) => `<button id="r${i}" style="display:block;height:50px;width:300px" onclick="document.title='row ${i}'">Row ${i}</button>`).join('')}</div><button id="pay" style="display:block;height:80px;width:300px" onclick="document.title='paid'">Pay now</button>`,
  fixed: () => `<body><button id="help" style="position:fixed;left:600px;bottom:-34px;height:44px;width:120px" onclick="document.title='helped'">Help</button>`,
  idle: () => `<body><button id="idle">Does nothing</button>`,
  swap: () => `<body><div id="box"><button id="b">Save</button></div><script>addEventListener('mousedown', () => { const b = document.getElementById('b'); b.replaceWith(b.cloneNode(true)); })</script>`,
};
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), name = u.pathname.slice(1);
  if (name === 'log') { got.push(u.search.slice(1)); return res.writeHead(204).end(); }
  res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>${name}</title>${PAGES[name]?.(u.searchParams) ?? '<h1>There</h1>'}${TELL}`);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const tab = new B.Tab('main');
await tab.attach({ create: true });
/** Open a page, do one thing: [the result line, what the page got]. */
const on = async (at, instruction) => {
  await tab.cmd('Page.navigate', { url: `${base}/${at}` });
  await tab.settle(200);
  got.length = 0;
  const line = await act(tab, instruction, { grounding: 'dom' });
  await B.sleep(150);
  return [line, got.join(' ')];
};

try {
  for (const top of [780, 793, 795, 796, 797, 798, 799, 800, 820]) {
    const [line, page] = await on(`edge?top=${top}`, "click the 'Learn more' link");
    check(/new URL/.test(line) && page === 'mousedown:more click:more', `a link whose top is at ${top} of 800: reached, with one click`, `${line} || the page got: ${page}`);
  }
  {
    const [line, page] = await on('list', "click 'Row 4'"); // 200-250 of a list that ends at 210
    check(page === 'mousedown:r4 click:r4', 'a row half hidden by its list: the row is clicked, not the button under the list', `${line} || the page got: ${page}`);
  }
  {
    const [line, page] = await on('fixed', 'click the Help button');
    check(page === 'mousedown:help click:help', 'a fixed button hanging off the screen: clicked where it shows', `${line} || the page got: ${page}`);
  }
  {
    const [line, page] = await on('idle', "click 'Does nothing'");
    check(/ → nothing changed → /.test(line) && page === 'mousedown:idle click:idle', 'a button that does nothing: "nothing changed", clicked once', `${line} || the page got: ${page}`);
  }
  {
    const [line, page] = await on('swap', "click 'Save'");
    check(/it was pressed, but the page made no click of it/.test(line) && (page.match(/mousedown/g) ?? []).length === 1, 'a button replaced while it is pressed: said so, not pressed again', `${line} || the page got: ${page}`);
  }
  {
    await tab.cmd('Page.navigate', { url: `${base}/idle` });
    await tab.settle(200);
    got.length = 0;
    const line = await act(tab, 'click at 900,500');
    check(/nothing changed \(the click landed on the empty page\)/.test(line), 'a click beside everything: said so', line);
  }
  {
    // The link's centre is at (640,749), in full view. What the page got is told, whatever the cause.
    const mouse = tab.mouse;
    const miss = async (how) => {
      tab.mouse = how;
      try { return await on('edge?top=739', "click the 'Learn more' link"); } finally { tab.mouse = mouse; }
    };
    let [line, page] = await miss(async () => {});
    check(/^.*"Learn more" at \(6\d\d,749\) \[dom\] → nothing changed \(the page saw no mouse press\)/.test(line) && !page, 'a link in full view, the press never arrives: said so', `${line} || the page got: ${page}`);
    [line, page] = await miss(function (x, y, o) { return mouse.call(this, x + 300, y, o); });
    check(/nothing changed \(the click landed on the empty page\)/.test(line), 'a link in full view, the click lands beside it: said so', `${line} || the page got: ${page}`);
    [line, page] = await on('dead', "click the 'Learn more' link");
    check(/nothing changed(?! \()/.test(line) && page === 'mousedown:more click:more', 'a link that got the click and did nothing: a plain "nothing changed"', `${line} || the page got: ${page}`);
  }
  {
    const w = await tab.c.send('Browser.getWindowForTarget', { targetId: tab.id });
    await tab.c.send('Browser.setWindowBounds', { windowId: w.windowId, bounds: { width: 1280, height: 800 } });
    await B.sleep(600);
    const high = await tab.js('innerHeight');
    const [line, page] = await on(`edge?top=${high - 3}`, "click the 'Learn more' link");
    check(high < 800 && /new URL/.test(line) && page === 'mousedown:more click:more', `a page only ${high} px high, the link at its bottom edge: reached, with one click`, `${line} || the page got: ${page}`);
  }
} finally {
  await B.stopBrowser();
  srv.close();
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
