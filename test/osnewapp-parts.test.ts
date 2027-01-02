import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { createParts, PINS, type Opts } from '../server/osshellparts.ts';
import { tmpDir } from './harness.ts';

// The parts for native apps (server/osshellparts.ts) against a server on this computer: nothing leaves it.

const body = crypto.randomBytes(3 * 1024 * 1024);
const sha256 = crypto.createHash('sha256').update(body).digest('hex');
const pin = { file: 'shell-linux', size: body.length, sha256 };
let server: http.Server;
let url = '';
let how: (req: http.IncomingMessage, res: http.ServerResponse) => void;
const ranges: (string | undefined)[] = [];
const whole = (req: http.IncomingMessage, res: http.ServerResponse) => {
  const at = Number(req.headers.range?.match(/bytes=(\d+)-/)?.[1] ?? 0);
  res.writeHead(at ? 206 : 200, { 'content-length': body.length - at, ...(at ? { 'content-range': `bytes ${at}-${body.length - 1}/${body.length}` } : {}) });
  res.end(body.subarray(at));
};
/** Breaks off after `n` bytes. */
const cut = (n: number) => (_: http.IncomingMessage, res: http.ServerResponse) => {
  res.writeHead(200, { 'content-length': body.length });
  res.write(body.subarray(0, n), () => setTimeout(() => res.destroy(), 30));
};
const make = (o: Partial<Opts> = {}) => {
  const dir = o.dir ?? tmpDir('newapp-parts');
  return { dir, p: createParts({ dir, platform: 'linux', arch: 'x64', pins: { 'linux-x64': pin }, url, waitMs: 1, stallMs: 400, free: () => 1e12, ...o }) };
};
const state = (p: ReturnType<typeof createParts>) => p.list()[0]!;

describe('the parts for native apps', () => {
  before(async () => {
    server = http.createServer((q, r) => (ranges.push(q.headers.range), how(q, r)));
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v`;
  });
  after(() => void (server.closeAllConnections(), server.close()));
  beforeEach(() => void ((how = whole), (ranges.length = 0)));

  test('every system but the Intel Mac has a pin; there it is said so, and nothing is asked for', async () => {
    const { 'darwin-x64': intel, ...others } = PINS;
    assert.equal(intel, null, 'never tried on one (native-shell/BUILD.md)');
    assert.deepEqual(Object.keys(others).sort(), ['darwin-arm64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']);
    assert.equal(new Set(Object.values(others).map((x) => x!.sha256)).size, 5);
    for (const [k, v] of Object.entries(others)) {
      assert.ok(v && v.file === `kriya-app-shell-${k}${k.startsWith('win32') ? '.exe' : ''}` && v.size > 1e6 && /^[0-9a-f]{64}$/.test(v.sha256), `${k}: ${JSON.stringify(v)}`);
      const [platform, arch] = k.split('-') as [NodeJS.Platform, string];
      const { p } = make({ platform, arch, pins: undefined });
      assert.deepEqual([state(p).state, state(p).size], ['none', v.size], k);
    }
    const { p } = make({ platform: 'darwin', arch: 'x64', pins: undefined });
    assert.deepEqual([state(p).state, state(p).note, state(p).size], ['unavailable', 'Not available yet', null]);
    await assert.rejects(p.get(), { code: 'unavailable' });
    assert.equal(ranges.length, 0);
  });
  test('pinned, but not on the server: not available yet, not a broken download', async () => {
    how = (_, r) => void r.writeHead(404).end();
    const { p, dir } = make();
    await assert.rejects(p.get(), { code: 'unavailable' });
    assert.equal(ranges.length, 1, 'no second try');
    assert.match(state(p).note!, /not available yet/);
    const at = path.join(dir, 'shell-1.0.0', pin.file); // put there by hand meanwhile
    fs.writeFileSync(at, body);
    assert.deepEqual([state(p).state, state(p).note], ['have', null]);
    assert.equal(await p.file(), at);
  });
  test('downloaded, checked, there after a restart, removed', async () => {
    const { p, dir } = make();
    assert.equal(state(p).state, 'none');
    const a = p.get();
    assert.equal(state(p).state, 'loading');
    assert.equal(p.get(), a, 'a second click joins the first');
    await a;
    assert.deepEqual(fs.readFileSync(await p.file()), body);
    const again = make({ dir }).p;
    assert.equal(state(again).state, 'have');
    await again.get();
    assert.equal(ranges.length, 1);
    await again.remove();
    assert.equal(state(again).state, 'none');
    assert.equal(fs.readdirSync(dir).length, 0);
    await assert.rejects(again.file(), { code: 'no_parts' });
  });
  test('a wrong file is deleted and never used; the next try starts from nothing', async () => {
    how = (_, r) => void r.writeHead(200).end(Buffer.alloc(body.length, 7));
    const { p, dir } = make();
    await assert.rejects(p.get(), { code: 'checksum' });
    assert.deepEqual([state(p).state, state(p).done], ['failed', 0]);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'shell-1.0.0')), []);
    how = whole;
    await p.get();
    assert.equal(ranges.at(-1), undefined);
    assert.equal(state(p).state, 'have');
  });
  test('more than it can be is refused', async () => {
    how = (_, r) => void r.writeHead(200).end(Buffer.concat([body, Buffer.from('x')]));
    await assert.rejects(make().p.get(), { code: 'checksum' });
  });
  test('broken off: goes on where it stopped, by itself and after a restart', async () => {
    let n = 0;
    how = (q, r) => (n++ ? whole(q, r) : cut(1024 * 1024)(q, r));
    const { p } = make();
    await p.get();
    assert.deepEqual(ranges, [undefined, `bytes=${1024 * 1024}-`]);
    how = cut(500_000);
    const b = make({ attempts: 1 });
    await assert.rejects(b.p.get(), { code: 'offline' });
    how = whole;
    const later = make({ dir: b.dir }).p;
    assert.equal(state(later).done, 500_000);
    await later.get();
    assert.equal(ranges.at(-1), 'bytes=500000-');
    assert.deepEqual(fs.readFileSync(await later.file()), body);
  });
  test('a server that can’t go on sends it all again: still right', async () => {
    let n = 0;
    how = (q, r) => (n++ ? void r.writeHead(200).end(body) : cut(700_000)(q, r));
    const { p } = make();
    await p.get();
    assert.deepEqual(fs.readFileSync(await p.file()), body);
  });
  test('a stuck download is given up, in plain words', async () => {
    how = (_, r) => void (r.writeHead(200), r.write('x'));
    const { p } = make({ attempts: 2 });
    await assert.rejects(p.get(), { code: 'offline' });
    assert.match(state(p).note!, /internet connection/);
  });
  test('no space: said before anything is asked for', async () => {
    const { p } = make({ free: () => 10 * 1024 * 1024 });
    await assert.rejects(p.get(), { code: 'no_space' });
    assert.equal(ranges.length, 0);
    assert.match(state(p).note!, /3 MB/);
  });
  test('stopped while it runs: nothing is left', async () => {
    how = (_, r) => void (r.writeHead(200, { 'content-length': body.length }), r.write(body.subarray(0, 100_000)));
    const { p, dir } = make({ stallMs: 5000 });
    const g = p.get();
    while (state(p).done < 100_000) await new Promise((r) => setTimeout(r, 5));
    await p.remove();
    await assert.rejects(g, { code: 'stopped' });
    assert.deepEqual([state(p).state, fs.readdirSync(dir).length], ['none', 0]);
  });
  test('changed after the download: noticed, removed', async () => {
    const { p, dir } = make();
    await p.get();
    fs.writeFileSync(path.join(dir, 'shell-1.0.0', pin.file), Buffer.alloc(body.length));
    await assert.rejects(p.file(), { code: 'no_parts' });
    assert.equal(state(p).state, 'none');
  });
});
