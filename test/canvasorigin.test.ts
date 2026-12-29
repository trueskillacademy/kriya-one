import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, test } from 'node:test';
import * as co from '../server/canvasorigin.ts';
import { canvasCsp } from '../server/csp.ts';

// The canvas origin's tokens and rules (server/canvasorigin.ts, item 56): scopes, what a scope reaches, expiry, the
// cookie rule, the redirect of a navigation, the HTML rewrite and a page's storage. The browser side:
// test/injection/canvasorigin-browser.test.ts.

const req = (h: Record<string, string>, method = 'GET') => ({ headers: h, method }) as unknown as http.IncomingMessage;
const res = () => {
  const r: any = { headers: {} as Record<string, string>, setHeader: (k: string, v: string) => (r.headers[k] = v), writeHead: (s: number, h: any) => ((r.status = s), Object.assign(r.headers, h)), end: () => (r.ended = true) };
  return r as http.ServerResponse & { headers: Record<string, string>; status?: number; ended?: boolean };
};

beforeEach(() => co._reset());

describe('scopes', () => {
  test('a canvas page, a tool app (with or without its item), anything else none', () => {
    assert.deepEqual(co.scopeOf('/canvas/c1a2/v3/index.html'), { kind: 'canvas', item: 'c1a2' });
    assert.deepEqual(co.scopeOf('/tools/web-browser/app/?item=c9'), { kind: 'tool', slug: 'web-browser', item: 'c9' });
    assert.deepEqual(co.scopeOf('/tools/gmail/app'), { kind: 'tool', slug: 'gmail', item: null });
    assert.equal(co.scopeOf('/tools/x/app/?item=../c9')?.item ?? null, null);
    for (const u of ['/', '/api/state', '/files?path=/x', '/ui/board.html', '/canvas/', '/tools/x/']) assert.equal(co.scopeOf(u), null, u);
  });

  test('a canvas page reaches its own item only', () => {
    const s = { kind: 'canvas', item: 'c1' } as const;
    assert.ok(co.allows(s, '/canvas/c1/v2/app.js', 'GET'));
    assert.ok(co.allows(s, '/canvas/c1/v2/api/x', 'POST'), 'its own backend');
    assert.ok(co.allows(s, '/api/canvas/c1', 'GET'));
    assert.ok(co.allows(s, '/api/canvas/c1/state', 'POST'));
    assert.ok(co.allows(s, '/api/canvas/c1/send', 'POST'));
    assert.ok(co.allows(s, '/files', 'GET'));
    assert.ok(co.allows(s, '/_upa/bridge.js', 'GET'));
    for (const [p, m] of [['/canvas/c2/v1/index.html', 'GET'], ['/api/canvas/c2', 'GET'], ['/api/canvas/c1/close', 'POST'], ['/api/canvas/c1/review', 'POST'], ['/api/canvas/c1/state', 'GET'], ['/files', 'POST'], ['/api/approvals/a1', 'POST'], ['/api/chat', 'POST'], ['/api/state', 'GET'], ['/api/events', 'GET'], ['/api/memory/file', 'PUT'], ['/api/canvas-origin/token', 'POST'], ['/api/mail/send', 'POST'], ['/api/review-mode', 'POST'], ['/', 'GET'], ['/mcp', 'POST'], ['/api/agent/canvas_show', 'POST'], ['/tools/gmail/app/', 'GET']] as const) {
      assert.equal(co.allows(s, p, m), false, `${m} ${p}`);
    }
  });

  test('a tool app reaches its app, its item, and only its own panel routes', () => {
    const gmail = { kind: 'tool', slug: 'gmail', item: 'c5' } as const;
    assert.ok(co.allows(gmail, '/tools/gmail/app/mail.js', 'GET'));
    assert.ok(co.allows(gmail, '/api/mail/list', 'POST'));
    assert.ok(co.allows(gmail, '/api/canvas/c5/state', 'POST'));
    assert.equal(co.allows(gmail, '/api/browser-handoffs/bhabc123/done', 'POST'), false);
    assert.equal(co.allows(gmail, '/tools/web-browser/app/api/input', 'POST'), false);
    const browser = { kind: 'tool', slug: 'web-browser', item: null } as const;
    assert.ok(co.allows(browser, '/tools/web-browser/app/api/stream', 'GET'));
    assert.ok(co.allows(browser, '/api/browser-handoffs/bhabc123/done', 'POST'));
    assert.equal(co.allows(browser, '/api/mail/send', 'POST'), false);
    assert.equal(co.allows(browser, '/api/canvas/c5/state', 'POST'), false, 'no item, no item routes');
  });
});

describe('tokens', () => {
  test('expire half an hour after their last use, a day after they were made at the latest', () => {
    const t0 = 1_000_000;
    const t = co.mint({ kind: 'canvas', item: 'c1' }, { role: 'owner' }, t0);
    assert.match(t, /^[\w-]{32}$/);
    assert.ok(co.lookup(t, t0 + co.IDLE_MS - 1));
    assert.ok(co.lookup(t, t0 + 2 * co.IDLE_MS - 2), 'its use slid the expiry');
    assert.equal(co.lookup(t, t0 + 4 * co.IDLE_MS), null);
    const u = co.mint({ kind: 'canvas', item: 'c1' }, {}, t0);
    let now = t0;
    while (now < t0 + co.MAX_MS - co.IDLE_MS) assert.ok(co.lookup(u, (now += co.IDLE_MS / 2)));
    assert.equal(co.lookup(u, t0 + co.MAX_MS + 1), null, 'the day is up');
  });

  test('the panel may choose its token (well-formed and new), else one is made', () => {
    const chosen = 'A'.repeat(32);
    assert.equal(co.mint({ kind: 'canvas', item: 'c1' }, {}, Date.now(), chosen), chosen);
    assert.notEqual(co.mint({ kind: 'canvas', item: 'c2' }, {}, Date.now(), chosen), chosen, 'taken: a new one');
    assert.notEqual(co.mint({ kind: 'canvas', item: 'c2' }, {}, Date.now(), 'short'), 'short');
    assert.deepEqual(co.lookup(chosen)?.scope, { kind: 'canvas', item: 'c1' });
  });

  test('an open page’s token, renewed by the panel after a sleep, is good again; for the same scope and viewer only', () => {
    const [chosen, t0, scope] = ['B'.repeat(32), Date.now(), { kind: 'canvas', item: 'c1' } as const];
    co.mint(scope, { role: 'owner' }, t0, chosen);
    assert.equal(co.mint(scope, { role: 'owner' }, t0 + co.IDLE_MS - 1, chosen), chosen, 'while it is good');
    assert.ok(co.lookup(chosen, t0 + 2 * co.IDLE_MS - 2), 'its time starts again');
    assert.equal(co.mint(scope, { role: 'owner' }, t0 + 9 * co.IDLE_MS, chosen), chosen, 'after it ran out');
    assert.ok(co.lookup(chosen, t0 + 9 * co.IDLE_MS + 1));
    assert.notEqual(co.mint(scope, { role: 'shared' }, t0 + 9 * co.IDLE_MS + 2, chosen), chosen, 'another viewer');
    assert.notEqual(co.mint({ kind: 'canvas', item: 'c2' }, { role: 'owner' }, t0 + 9 * co.IDLE_MS + 2, chosen), chosen, 'another item');
  });

  test('enter: the grant and the path asked for; out of scope, unknown or malformed refused; the preflight answered', async () => {
    const t = co.mint({ kind: 'canvas', item: 'c1' }, { role: 'owner' });
    const r1 = res();
    const e = await co.enter(req({}), r1, new URL(`http://x/_c/${t}/canvas/c1/v1/index.html?a=1`));
    assert.ok(e && e !== 'done' && !('error' in e));
    assert.equal((e as any).rest, '/canvas/c1/v1/index.html?a=1');
    assert.equal(r1.headers['access-control-allow-origin'], '*');
    const out = await co.enter(req({}), res(), new URL(`http://x/_c/${t}/api/state`));
    assert.deepEqual(out, { error: 403, message: 'outside this page’s canvas scope' });
    const unknown = await co.enter(req({}), res(), new URL(`http://x/_c/${'B'.repeat(32)}/canvas/c1/v1/`), 'canvas');
    assert.equal((unknown as any).error, 401);
    assert.equal(((await co.enter(req({}), res(), new URL('http://x/_c/short/canvas/c1/v1/'))) as any).error, 404);
    assert.equal(await co.enter(req({}), res(), new URL('http://x/canvas/c1/v1/')), null);
    const pre = res();
    assert.equal(await co.enter(req({ 'access-control-request-headers': 'content-type' }, 'OPTIONS'), pre, new URL(`http://x/_c/${t}/api/canvas/c1/state`)), 'done');
    assert.equal(pre.status, 204);
    // The panel itself never loads a script from under /_c/ on its own port; the canvas origin's pages do.
    const script = req({ 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'script' });
    assert.equal(((await co.enter(script, res(), new URL(`http://x/_c/${t}/canvas/c1/v1/a.js`), 'panel')) as any).error, 403);
    assert.ok(!('error' in ((await co.enter(script, res(), new URL(`http://x/_c/${t}/canvas/c1/v1/a.js`), 'canvas')) as any)));
  });

  test('enter waits for the panel to register a token its frame already uses', async () => {
    const t = 'C'.repeat(32);
    setTimeout(() => co.mint({ kind: 'canvas', item: 'c1' }, {}, Date.now(), t), 150);
    const e = await co.enter(req({}), res(), new URL(`http://x/_c/${t}/canvas/c1/v1/`));
    assert.ok(e && e !== 'done' && !('error' in e));
  });
});

describe('the cookie and navigations', () => {
  test('the cookie stands only for the panel’s own requests and plain navigations', () => {
    assert.ok(co.cookieAllowed(req({})), 'no Fetch Metadata (old clients, tools)');
    assert.ok(co.cookieAllowed(req({ 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' }, 'POST')));
    assert.ok(co.cookieAllowed(req({ 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' })));
    assert.ok(co.cookieAllowed(req({ 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate' })), 'the launchpad’s frame');
    assert.equal(co.cookieAllowed(req({ 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'cors', origin: 'http://h:8910' })), false, 'the canvas origin’s fetch');
    assert.equal(co.cookieAllowed(req({ 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors' }, 'POST')), false);
    assert.equal(co.cookieAllowed(req({ 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate' }, 'POST')), false, 'a form POST from the canvas origin');
    assert.equal(co.cookieAllowed(req({ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' })), false);
    assert.equal(co.cookieAllowed(req({ origin: 'null' }, 'POST')), false, 'an opaque origin');
  });

  test('a navigation of the user’s or the panel’s to a canvas page goes under a fresh token; others don’t', () => {
    const url = new URL('http://x/tools/gmail/app/?item=c3');
    const to = co.redirectFor(req({ 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none' }), url, { role: 'owner' });
    assert.match(to ?? '', /^\/_c\/[\w-]{32}\/tools\/gmail\/app\/\?item=c3$/);
    assert.deepEqual(co.lookup(to!.split('/')[2])?.scope, { kind: 'tool', slug: 'gmail', item: 'c3' });
    assert.equal(co.redirectFor(req({ 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'cross-site' }), url, {}), null);
    assert.equal(co.redirectFor(req({ 'sec-fetch-mode': 'cors', 'sec-fetch-site': 'same-origin' }), url, {}), null, 'the pdf viewer’s fetch');
    assert.equal(co.redirectFor(req({}), url, {}), null);
  });
});

describe('pages', () => {
  test('root-relative URLs in a page’s HTML go under its token', () => {
    const t = 'D'.repeat(32);
    const html = `<img src="/files?path=/a.png"><a href='/files?path=/b&download'>b</a><script src="app.js"></script><a href="//example.test/x">x</a><link href="/_c/${t}/x.css"><form action="/api/x">`;
    const out = co.rewriteHtml(html, t);
    assert.ok(out.includes(`src="/_c/${t}/files?path=/a.png"`));
    assert.ok(out.includes(`href='/_c/${t}/files?path=/b&download'`));
    assert.ok(out.includes('src="app.js"'));
    assert.ok(out.includes('href="//example.test/x"'));
    assert.ok(out.includes(`href="/_c/${t}/x.css"`));
    assert.ok(out.includes(`action="/_c/${t}/api/x"`));
  });

  test('the CSP: sandboxed on the panel’s port, not on the canvas origin (it keeps the microphone and storage)', () => {
    assert.match(canvasCsp(), /form-action 'self'; sandbox allow-scripts /);
    assert.doesNotMatch(canvasCsp(), /allow-same-origin|allow-top-navigation/);
    assert.doesNotMatch(canvasCsp({}, false), /sandbox/);
  });

  test('localStorage per scope and viewer, 512 KB at most', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'co-storage-'));
    const s = { kind: 'canvas', item: 'c1' } as const;
    assert.deepEqual(co.readStorage(dir, s, 'u1'), {});
    assert.ok(co.writeStorage(dir, s, 'u1', { a: 1, b: 'x' }));
    assert.deepEqual(co.readStorage(dir, s, 'u1'), { a: '1', b: 'x' });
    assert.deepEqual(co.readStorage(dir, s, 'u2'), {}, 'another viewer');
    assert.deepEqual(co.readStorage(dir, { kind: 'canvas', item: 'c2' }, 'u1'), {}, 'another item');
    assert.equal(co.writeStorage(dir, s, 'u1', { big: 'x'.repeat(600 * 1024) }), false);
    assert.equal(co.writeStorage(dir, s, 'u1', ['x']), false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
