import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// Kriya One's network, native only (server/onenetwork.ts): Kriya runs on this computer, so there is no container
// firewall to set (no host ports, no LAN switch, no restart); the probe only goes to this computer, the LAN and the
// tailnet; the routes; effectiveUrl.

const ROOT = tmpDir('kriya-onenetwork-');
process.env.UPA_HOME = path.join(ROOT, 'agent');
process.env.KRIYA_MODE = 'one';
fs.mkdirSync(process.env.UPA_HOME, { recursive: true });

const net_ = await import('../server/onenetwork.ts');
const one = await import('../server/one.ts');
const reg = await import('../server/onesettingsreg.ts');
net_.init({ read: one.readOwn, write: one.writeOwn });

test('no container firewall settings: no host ports, no LAN switch, nothing to restart', () => {
  const keys = reg.oneSettings().map((s) => s.key);
  assert.ok(!keys.includes('network.hostPorts') && !keys.includes('network.lan'), keys.join(' '));
  const v = net_.view();
  assert.equal(v.mode, 'native');
  assert.match(v.note, /on this computer/);
  assert.ok(!('restart' in v) && !('hostPorts' in v));
});

test('the probe: only this computer, the LAN and the tailnet', async () => {
  for (const ip of ['10.0.0.1', '10.0.0.5', '172.20.1.1', '100.100.1.1', '169.254.1.1', '127.0.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.9']) assert.equal(net_.isLocalAddress(ip), true, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '2001:4860::8888', '::ffff:8.8.8.8']) assert.equal(net_.isLocalAddress(ip), false, ip);
  assert.deepEqual(net_.parseTarget('10.0.0.20:8123'), { host: '10.0.0.20', port: 8123 });
  assert.deepEqual(net_.parseTarget('[fd00::1]:22'), { host: 'fd00::1', port: 22 });
  assert.deepEqual(net_.parseTarget('NAS.local:445'), { host: 'nas.local', port: 445 });
  for (const bad of ['10.0.0.20', '10.0.0.20:0', 'x:70000', 'http://x:80', 'a b:1', '']) assert.throws(() => net_.parseTarget(bad), /host:port/, bad);
  await assert.rejects(net_.resolveTarget('8.8.8.8'), /on the internet/);
  await assert.rejects(net_.resolveTarget('example.com', async () => ['93.184.215.14']), /on the internet/);
  await assert.rejects(net_.resolveTarget('rebind.example', async () => ['8.8.8.8', '1.1.1.1']), /on the internet/);
  await assert.rejects(net_.resolveTarget('gone.lan', async () => { throw new Error('ENOTFOUND'); }), /doesn't resolve/);
  assert.equal(await net_.resolveTarget('nas.lan', async () => ['10.0.0.40']), '10.0.0.40');
  // An old address that named this computer host.docker.internal is this computer.
  let asked = '';
  assert.equal(await net_.resolveTarget('host.docker.internal'), '127.0.0.1');
  await net_.resolveTarget('localhost', async (h) => ((asked = h), ['127.0.0.1']));
  assert.equal(asked, 'localhost');
  // A real connect: one that listens, one that doesn't.
  const srv = net.createServer((s) => s.end()).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const port = (srv.address() as net.AddressInfo).port;
  assert.equal((await net_.connect('127.0.0.1', port)).ok, true);
  srv.close();
  await new Promise((r) => srv.once('close', r));
  const shut = await net_.connect('127.0.0.1', port);
  assert.equal(shut.ok, false);
  assert.match(shut.error!, /refused/);
});

test('the routes: GET the view, the probe refuses the internet; no POST to change the network', async () => {
  let status = 0;
  let body: any = null;
  const ctx = { json: (_res: unknown, s: number, b: unknown) => ((status = s), (body = b)), readJson: async (req: any) => req.body };
  const call = (p: string, method: string, b?: unknown) => net_.route({ body: b } as any, {} as any, p, method, ctx);
  assert.equal(await call('/api/one/network', 'GET'), true);
  assert.equal(status, 200);
  assert.equal(body.mode, 'native');
  assert.ok('disk' in body);
  assert.equal(await call('/api/one/network', 'POST', { hostPorts: '5432' }), false, 'nothing to set');
  await call('/api/one/network/probe', 'POST', { target: '1.1.1.1:443' });
  assert.equal(status, 400);
  assert.match(body.error, /internet/);
  await call('/api/one/network/probe', 'POST', { target: '127.0.0.1:1' });
  assert.equal(status, 200);
  assert.equal(body.ok, false);
  assert.equal(await call('/api/one/network/other', 'GET'), false, 'not ours: one.ts answers 404');
});

test('effectiveUrl: Kriya runs on this computer, so localhost is itself; an old host.docker.internal address is 127.0.0.1', () => {
  assert.equal(one.effectiveUrl('http://localhost:11434'), 'http://localhost:11434');
  assert.equal(one.effectiveUrl('http://127.0.0.1:8150/'), 'http://127.0.0.1:8150');
  assert.equal(one.effectiveUrl('http://host.docker.internal:8150'), 'http://127.0.0.1:8150');
});
