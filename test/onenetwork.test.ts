import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// Kriya One's network (server/onenetwork.ts, docs/kriya-one/NETWORK.md): network.json through one.ts's own files
// (0600, ours), the "This machine" port lists, when a restart applies a change, the probe that only goes to this
// machine and the LAN, the two settings in the registry (item 8, approval ask), the routes; effectiveUrl in host
// mode; and docker/entrypoint step 4 itself (the network.json merge, a planted file ignored, host mode skipping the
// firewall), run in bash with a fake `id`.

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-onenetwork-');
process.env.UPA_HOME = path.join(ROOT, 'agent');
process.env.KRIYA_MODE = 'one';
fs.mkdirSync(process.env.UPA_HOME, { recursive: true });

const net_ = await import('../server/onenetwork.ts');
const one = await import('../server/one.ts');
const reg = await import('../server/onesettingsreg.ts');
net_.init({ read: one.readOwn, write: one.writeOwn });

test('hostPorts: closed, all, or a list of ports and ranges', () => {
  assert.equal(net_.parseHostPorts(''), 'none');
  assert.equal(net_.parseHostPorts('closed'), 'none');
  assert.equal(net_.parseHostPorts('ALL'), 'all');
  assert.equal(net_.parseHostPorts(' 22, 11434 8000-8010,22'), '22,11434,8000-8010');
  for (const bad of ['0', '70000', '10-5', 'ssh', '22;rm', '1-2-3']) assert.throws(() => net_.parseHostPorts(bad), /port|range/, bad);
});

test('applied: what the container started with already gives it (else a restart)', () => {
  delete process.env.KRIYA_ONE_NETWORK;
  assert.equal(net_.applied({ hostPorts: 'none', lan: true }, { hostPorts: 'none', lan: true }), true);
  assert.equal(net_.applied({ hostPorts: '22', lan: true }, { hostPorts: 'none', lan: true }), false);
  assert.equal(net_.applied({ hostPorts: '22', lan: true }, { hostPorts: '8150,22', lan: true }), true);
  assert.equal(net_.applied({ hostPorts: '8001-8003', lan: true }, { hostPorts: '8000-8010', lan: true }), true);
  assert.equal(net_.applied({ hostPorts: '8001-8011', lan: true }, { hostPorts: '8000-8010', lan: true }), false);
  assert.equal(net_.applied({ hostPorts: 'all', lan: true }, { hostPorts: '22', lan: true }), false);
  assert.equal(net_.applied({ hostPorts: '22', lan: true }, { hostPorts: 'all', lan: true }), true);
  assert.equal(net_.applied({ hostPorts: 'none', lan: false }, { hostPorts: 'none', lan: true }), false);
  process.env.KRIYA_ONE_NETWORK = 'host';
  assert.equal(net_.applied({ hostPorts: 'all', lan: false }, { hostPorts: 'none', lan: true }), true, 'host mode: no firewall to restart');
  delete process.env.KRIYA_ONE_NETWORK;
});

test('network.json: the server’s own file (0600, its uid), through the registry settings', async () => {
  const keys = reg.oneSettings().map((s) => s.key);
  assert.ok(keys.includes('network.hostPorts') && keys.includes('network.lan'), keys.join(' '));
  const hp = reg.oneSetting('network.hostPorts')!;
  const lan = reg.oneSetting('network.lan')!;
  assert.equal(hp.approval, 'ask');
  assert.equal(lan.approval, 'ask');
  assert.equal(hp.category, 'devices');
  assert.equal(await hp.get(), 'none');
  assert.equal(await lan.get(), 'on');
  process.env.KRIYA_ONE_CONTAINER = '1';
  process.env.UPA_HOST_PORTS = 'none';
  process.env.UPA_ALLOW_LAN = '1';
  assert.deepEqual(await hp.set!('22, 11434'), { restart: true, note: 'Kriya One restarts to apply it (Settings → Devices → Network → Restart now)' });
  const f = path.join(process.env.UPA_HOME!, '.one', 'network.json');
  const s = fs.statSync(f);
  assert.equal(s.mode & 0o777, 0o600);
  assert.equal(s.uid, process.getuid!());
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { hostPorts: '22,11434', lan: true, mode: 'bridge' });
  assert.equal(await hp.get(), '22,11434');
  await assert.rejects(async () => hp.set!('nope'), /not a port/);
  assert.deepEqual(await lan.set!('off'), { restart: true, note: 'Kriya One restarts to apply it (Settings → Devices → Network → Restart now)' });
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).lan, false);
  await assert.rejects(async () => lan.set!('maybe'), /on or off/);
  await lan.set!('on');
  // Started with them already: nothing to restart.
  process.env.UPA_HOST_PORTS = '22,11434';
  assert.deepEqual(await hp.set!('22'), {});
  assert.equal(net_.view().restart, false);
  // The services' host ports (one.ts passes the registry's firewall ports): shown, and a restart until they are open.
  net_.init({ read: one.readOwn, write: one.writeOwn }, () => ['8892', '11434']);
  assert.deepEqual(net_.view().servicePorts, ['8892', '11434']);
  assert.equal(net_.view().restart, true, '8892 is not open yet');
  process.env.UPA_HOST_PORTS = '22,11434,8892';
  assert.equal(net_.view().restart, false);
  net_.init({ read: one.readOwn, write: one.writeOwn });
  // A planted file (not ours) is ignored: the defaults.
  fs.rmSync(f);
  fs.symlinkSync(path.join(ROOT, 'elsewhere.json'), f);
  fs.writeFileSync(path.join(ROOT, 'elsewhere.json'), '{"hostPorts":"all","lan":true}');
  assert.equal(net_.get().hostPorts, 'none');
  fs.rmSync(f);
  delete process.env.KRIYA_ONE_CONTAINER;
});

test('the probe: only this machine, the LAN and the tailnet', async () => {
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
  // In the bridge, localhost is this machine (host.docker.internal), as effectiveUrl does; in host mode it stays.
  process.env.KRIYA_ONE_CONTAINER = '1';
  let asked = '';
  await net_.resolveTarget('localhost', async (h) => ((asked = h), ['172.17.0.1']));
  assert.equal(asked, 'host.docker.internal');
  process.env.KRIYA_ONE_NETWORK = 'host';
  await net_.resolveTarget('localhost', async (h) => ((asked = h), ['127.0.0.1']));
  assert.equal(asked, 'localhost');
  delete process.env.KRIYA_ONE_NETWORK;
  delete process.env.KRIYA_ONE_CONTAINER;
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

test('the routes: GET the view, POST the settings, the probe refuses the internet', async () => {
  let status = 0;
  let body: any = null;
  const ctx = { json: (_res: unknown, s: number, b: unknown) => ((status = s), (body = b)), readJson: async (req: any) => req.body };
  const call = (p: string, method: string, b?: unknown) => net_.route({ body: b } as any, {} as any, p, method, ctx);
  assert.equal(await call('/api/one/network', 'GET'), true);
  assert.equal(status, 200);
  assert.equal(body.mode, 'bridge');
  assert.ok('disk' in body && 'boot' in body);
  await call('/api/one/network', 'POST', { hostPorts: '5432', lan: true });
  assert.equal(status, 200);
  assert.equal(body.hostPorts, '5432');
  await call('/api/one/network', 'POST', { lan: 'yes' });
  assert.equal(status, 400);
  await call('/api/one/network', 'POST', { hostPorts: '99999' });
  assert.equal(status, 400);
  await call('/api/one/network/probe', 'POST', { target: '1.1.1.1:443' });
  assert.equal(status, 400);
  assert.match(body.error, /internet/);
  await call('/api/one/network/probe', 'POST', { target: '127.0.0.1:1' });
  assert.equal(status, 200);
  assert.equal(body.ok, false);
  assert.equal(await call('/api/one/network/other', 'GET'), false, 'not ours: one.ts answers 404');
});

test('effectiveUrl: localhost is host.docker.internal in the bridge, itself in host mode', () => {
  assert.equal(one.effectiveUrl('http://localhost:11434', true), 'http://host.docker.internal:11434');
  process.env.KRIYA_ONE_NETWORK = 'host';
  assert.equal(one.effectiveUrl('http://localhost:11434', true), 'http://localhost:11434');
  assert.equal(one.effectiveUrl('http://127.0.0.1:8150/', true), 'http://127.0.0.1:8150');
  delete process.env.KRIYA_ONE_NETWORK;
});

// ---------------------------------------------------------------- docker/entrypoint step 4, for real

const ENTRY = fs.readFileSync(path.join(REPO, 'docker/entrypoint'), 'utf8');
const STEP4 = ENTRY.slice(ENTRY.indexOf('# 4. Which host ports'), ENTRY.indexOf('[ -n "$skipfw" ] || /opt/upa/docker/upa-firewall'));
const hasJq = spawnSync('jq', ['--version']).status === 0;
function step4(files: { network?: unknown; firewall?: unknown }, env: Record<string, string> = {}, owner = 'me') {
  const A = fs.mkdtempSync(path.join(ROOT, 'ep-'));
  fs.mkdirSync(path.join(A, '.one'));
  if (files.network) fs.writeFileSync(path.join(A, '.one', 'network.json'), JSON.stringify(files.network));
  if (files.firewall) fs.writeFileSync(path.join(A, '.one', 'firewall.json'), JSON.stringify(files.firewall));
  const bin = path.join(A, 'bin');
  fs.mkdirSync(bin);
  // `id -u upa`: this test's uid (the files are ours), or another one (a planted file).
  const uid = owner === 'me' ? process.getuid!() : process.getuid!() + 1;
  fs.writeFileSync(path.join(bin, 'id'), `#!/bin/sh\n[ "$1 $2" = "-u upa" ] && { echo ${uid}; exit 0; }\nexec /usr/bin/id "$@"\n`, { mode: 0o755 });
  const script = `set -euo pipefail\nA=${JSON.stringify(A)}\nlog() { echo "LOG $*"; }\n${STEP4}\necho "HP=$UPA_HOST_PORTS LAN=$UPA_ALLOW_LAN AD=$UPA_ALLOW_DESTS SKIP=$skipfw"\n`;
  const r = spawnSync('bash', ['-c', script], { env: { PATH: `${bin}:${process.env.PATH}`, KRIYA_MODE: 'one', ...env }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

test('entrypoint step 4: network.json merges like firewall.json; host mode skips the firewall', { skip: !hasJq && 'no jq' }, () => {
  assert.ok(STEP4.includes('network.json') && STEP4.length > 500);
  assert.match(step4({}), /HP=none LAN=1 AD= SKIP=$/m);
  assert.match(step4({ network: { hostPorts: '22,8000-8010', lan: true, mode: 'bridge' } }), /HP=22,8000-8010 LAN=1 /);
  assert.match(step4({ network: { hostPorts: '22', lan: true }, firewall: { hostPorts: ['8150'], dests: ['gpu.lan:8160'] } }), /HP=22,8150 LAN=1 AD=gpu.lan:8160 /);
  assert.match(step4({ network: { hostPorts: '22' } }, { UPA_HOST_PORTS: '9000' }), /HP=9000,22 /);
  assert.match(step4({ network: { hostPorts: 'all', lan: false } }), /HP=all LAN=0 /);
  assert.match(step4({ network: { hostPorts: '22; reboot', lan: 'x' } }), /HP=none LAN=1 /, 'a bad value is ignored');
  assert.match(step4({ network: { hostPorts: 'all', lan: false } }, {}, 'someone else'), /HP=none LAN=1 /, 'a planted file is ignored');
  // Host network: on this test machine /sys/class/net has more than lo + eth0, like the host's own namespace.
  const many = fs.readdirSync('/sys/class/net').filter((n) => n !== 'lo').join(' ') !== 'eth0';
  const out = step4({ network: { hostPorts: 'none', lan: false } }, { KRIYA_ONE_NETWORK: 'host' });
  if (many) {
    assert.match(out, /HP=all LAN=1 AD= SKIP=1/);
    assert.match(out, /firewall skipped \(host network\)/);
  } else assert.match(out, /the firewall stays on/);
});
