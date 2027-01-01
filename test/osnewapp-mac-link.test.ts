// REMOTENATIVE1: an app for the Mac somebody looks from, with a whole Kriya One and a stand-in Mac on the real machine link
// (join code, key, WebSocket, one-time file address). Which Mac it is has to be proven; the page alone can't say it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { elsewhere } from '../server/osnewappmac.ts';
import { macKind } from '../server/osnewapprules.ts';
import { PINS } from '../server/osshellparts.ts';
import { swiftRules } from '../server/osswift.ts';
import { machine, namesIn, PNG } from './maclink.ts';

describe('REMOTENATIVE1: when it is asked', () => {
  const own = new Set(['127.0.0.1', '10.0.0.5', '100.64.0.5', 'fe80::1']);
  const req = (remoteAddress: string, headers: Record<string, string>) => ({ socket: { remoteAddress }, headers });
  const YES = [req('10.0.0.9', { host: '10.0.0.5:8810' }), req('::ffff:10.0.0.9', { host: 'box:8810' }), req('127.0.0.1', { host: 'box.ts.net', 'x-forwarded-for': '100.64.0.9' })];
  const NO = [
    req('127.0.0.1', { host: '127.0.0.1:8810' }), req('::1', { host: 'localhost:8810' }),
    req('10.0.0.5', { host: '10.0.0.5:8810' }), req('::ffff:10.0.0.5', { host: 'box:8810' }), // its own address in the network
    req('127.0.0.1', { host: 'box.ts.net', 'x-forwarded-for': '100.64.0.5' }), // tailscale serve, from the same computer
    req('fe80::1%eth0', { host: '[fe80::1]:8810' }), req('127.0.0.1', { host: 'box:8810' }), // not clear: as it always was
  ];
  test('only from another computer', () => {
    for (const r of YES) assert.equal(elsewhere(r, own), true, JSON.stringify(r));
    for (const r of NO) assert.equal(elsewhere(r, own), false, JSON.stringify(r));
  });
  test('Kriya chooses how it is made', () => {
    const k = (t: string, web = true, swift: 'ready' | 'none' | 'old' = 'ready', asked = false) => {
      const r = macKind(t, { web, swift }, asked);
      return [r.swift, r.missing];
    };
    assert.deepEqual(k('A tea timer'), [false, null]);
    assert.deepEqual(k('A tea timer in Swift'), [true, null]);
    assert.deepEqual(k('Songs of Taylor Swift'), [false, null]);
    assert.deepEqual(k('Reads my barcode scanner'), [true, null]);
    assert.deepEqual(k('Reads my barcode scanner', true, 'none'), [true, 'tools']);
    assert.deepEqual(k('Reads my barcode scanner', true, 'none', true), [false, null], 'without that part');
    assert.deepEqual(k('A tea timer', false), [true, null], 'an Intel Mac with Apple’s tools');
    assert.deepEqual(k('A tea timer', false, 'none'), [true, 'intel']);
    assert.deepEqual(k('In SwiftUI', true, 'old'), [true, 'macos']);
  });
  test('the Mac accepts exactly the program that is pinned here', () => {
    const go = fs.readFileSync(path.join(import.meta.dirname, '..', 'host', 'macapp.go'), 'utf8');
    const there = Object.fromEntries([...go.matchAll(/^\t"(arm64|amd64)":\s+"([0-9a-f]{64})",$/gm)].map((m) => [m[1], m[2]]));
    assert.deepEqual(there, Object.fromEntries([['arm64', PINS['darwin-arm64']?.sha256], ['amd64', PINS['darwin-x64']?.sha256]].filter(([, s]) => s)));
  });
  test('a worker that can’t compile is not told to', () => {
    const t = swiftRules('/w/app', { minimum: '14.0' }, { width: 400, height: 300 }, { files: 'files' });
    assert.ok(!t.includes('xcrun') && !t.includes('undefined') && t.includes('You can NOT compile here'), t);
  });
});

describe('REMOTENATIVE1: with a joined Mac', () => {
  let m: Awaited<ReturnType<typeof machine>>;
  before(async () => void (m = await machine()));
  after(() => m?.stop());

  test('on the same computer nothing is new', async () => {
    const r = await m.call('newapp/list', undefined, { near: true });
    assert.equal(r.status, 200);
    assert.ok(!('mac' in r.body) && !('server' in r.body), JSON.stringify(r.body));
    assert.equal((await m.call('newapp/mac/secret', {}, { near: true })).status, 409);
    assert.equal((await m.create({}, { near: true })).body.code, 'no_mac');
  });

  test('a Mac that is not proven is refused, however it is named', async () => {
    assert.equal((await m.call('newapp/list')).body.mac.state, 'none');
    for (const o of [{}, { machine: m.mac.id }, { on: { id: m.mac.id } }]) assert.equal((await m.create(o)).body.code, 'no_mac');
    assert.equal(m.mac.calls.filter((c) => c.op === 'app').length, 0);
  });

  test('only the Mac’s own key proves it, once, for this page', async () => {
    const secret = (await m.call('newapp/mac/secret', {})).body.secret;
    assert.match(secret, /^[\w-]{43}$/);
    assert.equal(await m.here(secret, 'kh_wrong'), 401);
    assert.equal(await m.here('x'.repeat(43)), 403);
    assert.equal(await m.here(secret), 200);
    assert.equal(await m.here(secret), 403, 'good once');
    const mine = (await m.call('newapp/list')).body;
    assert.deepEqual({ ...mine.mac }, { state: 'ready', name: 'studio', web: true, swift: 'none' });
    // Another window of the same person, with the same sign-in, is not on this Mac.
    const other = await m.page();
    assert.equal((await m.call('newapp/list', undefined, { panel: other })).body.mac.state, 'none');
    assert.equal((await m.create({}, { panel: other })).body.code, 'no_mac');
  });

  test('a joined Linux computer is no Mac', async () => {
    const other = await m.page();
    const s = (await m.call('newapp/mac/secret', {}, { panel: other })).body.secret;
    assert.equal(await m.here(s, m.linux.key), 200);
    assert.equal((await m.call('newapp/list', undefined, { panel: other })).body.mac.state, 'none');
  });

  test('Kriya ended and the Mac slept: when both are back, the app goes there, by an address good once and only for it', async () => {
    m.mac.close();
    m.linux.close();
    const id = 'na0123456789';
    await m.again(() => {
      const src = path.join(m.home, 'workspaces', 'tea-timer');
      fs.mkdirSync(path.join(src, 'Sources'), { recursive: true });
      fs.writeFileSync(path.join(src, 'Sources', 'App.swift'), '@main struct A {}');
      fs.writeFileSync(path.join(src, 'native.json'), '{"permissions":[]}');
      fs.mkdirSync(path.join(m.home, '.one', 'newapp-icons'), { recursive: true });
      fs.writeFileSync(path.join(m.home, '.one', 'newapp-icons', `${id}.png`), PNG);
      fs.writeFileSync(path.join(m.home, '.one', 'osnewapps.json'), JSON.stringify([{ id, kind: 'native', lang: 'swift', name: 'Tea Timer', want: 'A tea timer', slug: 'tea-timer', glyph: 'star', colour: 'sea', state: 'checking', why: null, workerId: null, itemId: null, accepted: true, tool: false, more: null, without: false, open: null, createdAt: new Date().toISOString(), on: { id: m.mac.id, name: 'studio' } }]));
    });
    const app = async () => (await m.call('newapp/list')).body.apps.find((a: any) => a.id === id);
    await m.until(async () => (await app()).on.waits);
    assert.equal((await app()).state, 'checking');
    const got: any = {};
    m.mac.app = async (args) => {
      if (args.action !== 'put') return { ok: true };
      got.args = args;
      got.stranger = (await m.ask(args.path, { key: m.linux.key })).status;
      got.nobody = (await m.ask(args.path, { key: 'kh_wrong' })).status;
      const r = await m.ask(args.path, { key: m.mac.key });
      got.mac = r.status;
      got.names = namesIn(r.raw);
      got.again = (await m.ask(args.path, { key: m.mac.key })).status;
      return { ok: true };
    };
    await m.linux.connect();
    await m.mac.connect();
    await m.until(async () => (await app()).state === 'ready');
    assert.deepEqual(Object.keys(got.args).sort(), ['action', 'id', 'kind', 'name', 'open', 'path']);
    assert.equal(got.args.name, 'Tea Timer.app');
    assert.ok(got.stranger >= 400 && got.nobody === 401 && got.mac === 200 && got.again >= 400, JSON.stringify(got));
    assert.ok(got.names.some((n: string) => n.endsWith('Tea Timer.app/Contents/Info.plist')) && got.names.some((n: string) => n.endsWith('src/App.swift')), got.names.join());
    assert.deepEqual(fs.readdirSync(path.join(m.home, '.one', 'newapp-build')), [], 'nothing is left here');

    // It opens only for a page that is proven to be on that Mac, also after Kriya started again.
    assert.equal((await m.call('newapp/open', { id })).body.code, 'elsewhere');
    await m.here((await m.call('newapp/mac/secret', {})).body.secret);
    assert.equal((await m.call('newapp/open', { id })).status, 200);
    assert.deepEqual({ ...m.mac.calls.at(-1)!.args }, { action: 'open', id: got.args.id, name: 'Tea Timer.app' });
  });

  test('away and too old are said', async () => {
    m.mac.close();
    await m.until(async () => (await m.call('newapp/list')).body.mac.state === 'off');
    assert.equal((await m.create({})).body.code, 'mac_off');
    await m.mac.connect({ v: 0 });
    await m.until(async () => (await m.call('newapp/list')).body.mac.state === 'old');
    assert.equal((await m.create({})).body.code, 'mac_old');
    await m.mac.connect();
    await m.until(async () => (await m.call('newapp/list')).body.mac.state === 'ready');
    assert.equal((await m.create({ want: 'Reads my barcode scanner' })).body.code, 'apple_tools');
  });

  test('another owner’s Mac is refused, also with its own true key', async () => {
    await m.again(() => m.ownerOf(m.mac.id, 'somebody-else'));
    const other = await m.page();
    const s = (await m.call('newapp/mac/secret', {}, { panel: other })).body.secret;
    assert.equal(await m.here(s), 403);
    assert.equal((await m.call('newapp/list', undefined, { panel: other })).body.mac.state, 'none');
    assert.equal((await m.create({}, { panel: other })).body.code, 'no_mac');
    // The same Mac, the owner's own again: what was refused was its owner, nothing else.
    await m.again(() => m.ownerOf(m.mac.id, null));
    const mine = await m.page();
    assert.equal(await m.here((await m.call('newapp/mac/secret', {}, { panel: mine })).body.secret), 200);
    await m.here((await m.call('newapp/mac/secret', {})).body.secret);
  });

  test('a Mac that was removed is none', async () => {
    await m.remove(m.mac.id);
    assert.equal((await m.call('newapp/list')).body.mac.state, 'none');
    assert.equal((await m.create({})).body.code, 'no_mac');
    const s = (await m.call('newapp/mac/secret', {})).body.secret;
    assert.equal(await m.here(s), 401);
  });
});
