import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { tmpDir } from './harness.ts';

const FAKE_PHONE = '../tools/android-device/test/fake-phone.mjs';
const { fakePhone } = await import(FAKE_PHONE);

// Kriya One's phones in-process (server/onephones.ts with the shared relay server/phonerelay.ts): the android-device
// tool's verb phone_link (server/phonelink.ts) is answered by this server itself in KRIYA_MODE=one: list, call (a
// fake phone bridge gets the op), ticket, the live view's video and input with that ticket; a QR code nobody used
// expires; the address must be https; revoking cuts the link.

process.env.KRIYA_MODE = 'one';
process.env.KRIYA_ONE_PAIR_MS = '400';
delete process.env.UPA_LAUNCHPAD_URL;
const DIR = tmpDir('onephones-');
const files = {
  read: <T>(n: string): T | null => {
    try {
      return JSON.parse(fs.readFileSync(path.join(DIR, n), 'utf8')) as T;
    } catch {
      return null;
    }
  },
  write: (n: string, d: unknown) => fs.writeFileSync(path.join(DIR, n), JSON.stringify(d)),
};
const one = await import('../server/onephones.ts');
const link = await import('../server/phonelink.ts');
const relay = await import('../server/phonerelay.ts');
const { deviceForToken } = await import('../server/devices.ts');

let srv: http.Server;
let BASE = '';
before(async () => {
  one.init(files);
  srv = http.createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://x');
    if (await link.route(req, res, url)) return;
    if (one.deviceRoute(req, res, url.pathname, (r, s, b) => void r.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(b)))) return;
    res.writeHead(404).end();
  });
  srv.on('upgrade', (req, socket, head) => one.upgrade(req, socket, head) || socket.destroy());
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
after(() => {
  relay.reset();
  srv.close();
});

const run = (a: any) => link.PHONE_VERBS.phone_link.run(a);

test('the address the phone uses: an https origin only', () => {
  assert.equal(one.checkAddress('desk.tail1234.ts.net'), 'https://desk.tail1234.ts.net');
  assert.equal(one.checkAddress('https://desk.tail1234.ts.net:8443/'), 'https://desk.tail1234.ts.net:8443');
  for (const bad of ['http://pc.local', 'https://u:p@desk.example', 'https://desk.example/panel', 'https://desk.example/?x=1', 'not a url at all ::']) assert.throws(() => one.checkAddress(bad), one.PhoneSetupError, bad);
  assert.equal(one.setupLink('https://a.example', 'upad_x'), 'kriya://setup?server=https%3A%2F%2Fa.example&token=upad_x');
});

test('phone_link is on in Kriya One without a launchpad, and a phone bridge is driven through it', async () => {
  assert.equal(link.PHONE_VERBS.phone_link.enabled(), true);
  one.setAddress('https://desk.example.ts.net');
  const p = one.pair('Phone via desk');
  assert.equal(deviceForToken(p.token)?.id, p.device.id, 'devices.ts takes Kriya One\'s tokens');
  const ph = fakePhone({ url: BASE, token: p.token, bridge: { state: 'connected', line: 'connected over USB' } });
  await ph.ready;
  const list = await run({ action: 'list' });
  assert.equal(list.ok, true);
  assert.deepEqual(list.phones.map((x: any) => [x.id, x.name, x.online, x.agentMode, x.kind]), [[p.device.id, 'Phone via desk', true, true, 'bridge']]);
  const fg = await run({ action: 'call', phone: p.device.id, op: 'foreground', args: {} });
  assert.equal(fg.ok, true);
  assert.equal(fg.result.pkg, 'com.example.chat');
  const tap = await run({ action: 'call', phone: p.device.id, op: 'tap', args: { x: 980, y: 2260 } });
  assert.equal(tap.ok, true);
  assert.deepEqual(ph.ops.at(-1), { op: 'tap', args: { x: 980, y: 2260 } });
  const bad = await run({ action: 'call', phone: p.device.id, op: 'rm_rf', args: {} });
  assert.deepEqual([bad.ok, bad.status], [false, 400]);
  const nope = await run({ action: 'call', phone: 'd00000000', op: 'tap', args: {} });
  assert.deepEqual([nope.ok, nope.status], [false, 404]);
  // The live view: a ticket, then the video stream and take-control input with it (never without).
  const t = await run({ action: 'ticket', phone: p.device.id });
  assert.match(t.ticket, /^plt_/);
  assert.equal((await fetch(`${BASE}/api/phone-link/${p.device.id}/video`, { headers: { 'x-phone-ticket': 'plt_' + 'x'.repeat(32) } })).status, 403);
  const ac = new AbortController();
  const v = await fetch(`${BASE}/api/phone-link/${p.device.id}/video`, { headers: { 'x-phone-ticket': t.ticket }, signal: ac.signal });
  assert.equal(v.status, 200);
  const reader = v.body!.getReader();
  const first = await reader.read();
  assert.equal(first.value![0], 5, 'a STATE message first (video-wire)');
  ac.abort();
  const inp = await fetch(`${BASE}/api/phone-link/${p.device.id}/input`, { method: 'POST', headers: { 'x-phone-ticket': t.ticket, 'content-type': 'application/json' }, body: JSON.stringify({ events: [{ t: 'key', key: 'back' }] }) });
  assert.equal(inp.status, 200);
  await ph.next((e: any) => e.kind === 'input');
  // Revoked: the link is cut (4401) and the bridge can't link again.
  one.revoke(p.device.id);
  assert.equal(await ph.closed, 4401);
  assert.equal((await run({ action: 'list' })).phones.length, 0);
  assert.equal(deviceForToken(p.token), null);
});

test('a QR code nobody used stops working; a used one stays', async () => {
  const unused = one.pair('Unused');
  const used = one.pair('Used');
  const r = await fetch(`${BASE}/api/device/agents`, { headers: { authorization: `Bearer ${used.token}` } });
  assert.equal(r.status, 200);
  assert.equal(((await r.json()) as any).agents[0].url, 'https://desk.example.ts.net');
  await new Promise((res) => setTimeout(res, 500));
  assert.equal(deviceForToken(unused.token), null);
  assert.equal(deviceForToken(used.token)?.id, used.device.id);
  assert.deepEqual(one.list().phones.map((x) => x.name), ['Used']);
  assert.ok(!fs.readFileSync(path.join(DIR, 'phones.json'), 'utf8').includes(unused.device.id));
});

test('pairing needs an address; names are checked', () => {
  one.setAddress(null);
  assert.throws(() => one.pair('x'), /address/);
  one.setAddress('https://desk.example.ts.net');
  assert.throws(() => one.pair('<script>'), /characters/);
  assert.equal(one.pair('').device.name, 'My phone');
});
