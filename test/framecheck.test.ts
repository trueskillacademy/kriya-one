import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

// URL canvas items whose site refuses to be framed (server/framecheck.ts): the headers that forbid it, the check
// against a live site, and the reason kept on the version for the panels (itemView → frameBlocked).

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-framecheck-'));
const HEADERS: Record<string, Record<string, string>> = {
  '/deny': { 'x-frame-options': 'DENY' },
  '/same': { 'x-frame-options': 'sameorigin' },
  '/csp-none': { 'content-security-policy': "default-src 'self'; frame-ancestors 'none'" },
  '/csp-self': { 'content-security-policy': "frame-ancestors 'self' https://partner.example" },
  '/csp-any': { 'content-security-policy': 'frame-ancestors *' },
  '/open': {},
  '/redirect': { location: '/deny' },
};
const site = http.createServer((req, res) => res.writeHead(req.url === '/redirect' ? 302 : 200, { 'content-type': 'text/html', ...HEADERS[req.url ?? ''] }).end('<p>hi</p>'));
let base = '';
let fc: typeof import('../server/framecheck.ts');
let canvas: typeof import('../server/canvas.ts');

before(async () => {
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  process.env.UPA_HOME = HOME;
  fc = await import('../server/framecheck.ts');
  canvas = await import('../server/canvas.ts');
});
after(() => site.close());

test('frameBlock: X-Frame-Options and CSP frame-ancestors', () => {
  assert.match(fc.frameBlock({ 'x-frame-options': 'DENY' })!, /DENY/);
  assert.match(fc.frameBlock({ 'x-frame-options': 'SAMEORIGIN' })!, /SAMEORIGIN/);
  assert.match(fc.frameBlock({ 'content-security-policy': "frame-ancestors 'none'" })!, /'none'/);
  assert.match(fc.frameBlock({ 'content-security-policy': "script-src 'self'; frame-ancestors 'self'" })!, /'self'/);
  assert.equal(fc.frameBlock({ 'content-security-policy': 'frame-ancestors *' }), null);
  assert.equal(fc.frameBlock({ 'content-security-policy': 'frame-ancestors https:' }), null);
  assert.equal(fc.frameBlock({ 'content-security-policy': "default-src 'self'" }), null);
  assert.equal(fc.frameBlock({ 'x-frame-options': 'ALLOW-FROM https://x' }), null); // obsolete, browsers ignore it
  assert.equal(fc.frameBlock({}), null);
  assert.equal(fc.frameBlock(new Headers({ 'X-Frame-Options': 'deny' }))?.includes('DENY'), true);
});

test('checkFrame asks the site (following redirects); unreachable or own pages count as framable', async () => {
  assert.match((await fc.checkFrame(`${base}/deny`))!, /DENY/);
  assert.match((await fc.checkFrame(`${base}/same`))!, /SAMEORIGIN/);
  assert.match((await fc.checkFrame(`${base}/csp-none`))!, /'none'/);
  assert.match((await fc.checkFrame(`${base}/csp-self`))!, /'self'/);
  assert.match((await fc.checkFrame(`${base}/redirect`))!, /DENY/);
  assert.equal(await fc.checkFrame(`${base}/csp-any`), null);
  assert.equal(await fc.checkFrame(`${base}/open`), null);
  assert.equal(await fc.checkFrame('http://127.0.0.1:1/'), null);
  assert.equal(await fc.checkFrame('/canvas/c1/v1/index.html'), null);
});

test('a URL item that refuses framing gets frameBlocked on its version, for the panels', async () => {
  const until = async (fn: () => unknown) => {
    for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 30));
  };
  const blocked = canvas.showPage({ title: 'Blocked', url: `${base}/deny` });
  const open = canvas.showPage({ title: 'Open', url: `${base}/open` });
  await until(() => canvas.itemView(canvas.getItem(blocked.item_id)).versions[0].frameBlocked);
  assert.match(canvas.itemView(canvas.getItem(blocked.item_id)).versions[0].frameBlocked!, /X-Frame-Options: DENY/);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(canvas.itemView(canvas.getItem(open.item_id)).versions[0].frameBlocked, null);
  // A new version is checked again on its own.
  canvas.showPage({ title: 'Blocked', url: `${base}/open`, item_id: blocked.item_id });
  await new Promise((r) => setTimeout(r, 200));
  const v = canvas.itemView(canvas.getItem(blocked.item_id)).versions;
  assert.deepEqual(v.map((x) => !!x.frameBlocked), [true, false]);
});
