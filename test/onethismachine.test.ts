import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';
import { defaultGateway, fromThisMachine, localHostHeader, onSubnet, type Where } from '../server/onethismachine.ts';
import { cookieName } from '../server/config.ts';
import { probeOwners, recoverMovedAside } from '../server/one.ts';
import { accounts, trustedOwner } from '../server/ownfile.ts';

// Kriya One 0.4.8: the first run asks no setup code on the machine it runs on (server/onethismachine.ts), the sign-in
// cookie is named after the port (two instances on localhost no longer sign each other out), and the state folder
// survives a restart on a Mac, whose Docker file sharing doesn't keep file owners (server/one.ts ensureDir).

const req = (remote: string, headers: Record<string, string> = {}) => ({ headers: { host: 'localhost:8810', ...headers }, socket: { remoteAddress: remote } });
const bridge: Where = { container: true, network: 'bridge', bind: '127.0.0.1', gateway: '172.18.0.1', nets: [{ address: '172.18.0.2', netmask: '255.255.0.0', family: 'IPv4', internal: false }, { address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true }] };

test('this machine: loopback, or (Docker bridge) a port published on 127.0.0.1 only, through the proxy', () => {
  // No container (npm start), or the host network: only the browser's own loopback address.
  const bare: Where = { ...bridge, container: false };
  assert.equal(fromThisMachine(req('127.0.0.1'), bare).local, true);
  assert.equal(fromThisMachine(req('::1', { host: '[::1]:8810' }), bare).local, true);
  assert.equal(fromThisMachine(req('::ffff:127.0.0.1'), bare).local, true);
  assert.equal(fromThisMachine(req('10.0.0.50'), bare).local, false);
  assert.equal(fromThisMachine(req('10.0.0.50'), { ...bridge, network: 'host' }).local, false);
  // Docker's bridge, the port on 127.0.0.1: Linux's docker-proxy (the gateway), Docker Desktop / colima's VM address.
  assert.equal(fromThisMachine(req('172.18.0.1'), bridge).local, true);
  assert.equal(fromThisMachine(req('::ffff:172.18.0.1'), bridge).local, true);
  assert.equal(fromThisMachine(req('192.168.65.1'), bridge).local, true);
  assert.equal(fromThisMachine(req('192.168.5.2', { host: '127.0.0.1:8810' }), bridge).local, true);
  // Loopback inside a bridged container is a process in the container (the agent's), never the browser.
  assert.match(fromThisMachine(req('127.0.0.1'), bridge).why, /inside the container/);
  assert.equal(fromThisMachine(req('127.0.0.1'), bridge).local, false);
  // A sibling container on the instance's own network is not this machine.
  assert.match(fromThisMachine(req('172.18.0.7'), bridge).why, /another container/);
  // The port open on every interface (or an older installer that didn't say): Docker's proxy hides who it is.
  assert.equal(fromThisMachine(req('172.18.0.1'), { ...bridge, bind: '0.0.0.0' }).local, false);
  assert.equal(fromThisMachine(req('172.18.0.1'), { ...bridge, bind: '' }).local, false);
});

test('never this machine: another name in Host (DNS rebinding, the LAN address), or a proxy in front', () => {
  assert.equal(fromThisMachine(req('127.0.0.1', { host: 'evil.example:8810' }), { ...bridge, container: false }).local, false);
  assert.equal(fromThisMachine(req('172.18.0.1', { host: '10.0.0.4:8810' }), bridge).local, false);
  assert.equal(fromThisMachine(req('127.0.0.1', { host: '' }), { ...bridge, container: false }).local, false);
  for (const h of ['x-forwarded-for', 'forwarded', 'x-real-ip', 'tailscale-user-login', 'x-forwarded-host', 'x-forwarded-proto']) {
    const v = fromThisMachine(req('127.0.0.1', { [h]: 'x' }), { ...bridge, container: false });
    assert.equal(v.local, false, h);
    assert.match(v.why, /proxy/);
  }
  assert.equal(localHostHeader('LOCALHOST:8810'), true);
  assert.equal(localHostHeader('localhost.evil.example'), false);
  assert.equal(localHostHeader('127.0.0.1.nip.io:8810'), false);
});

test('the container’s gateway and subnets', () => {
  const routes = 'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n' + 'eth0\t00000000\t010012AC\t0003\t0\t0\t0\t00000000\t0\t0\t0\n' + 'eth0\t000012AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0\n';
  assert.equal(defaultGateway(routes), '172.18.0.1');
  assert.equal(defaultGateway(''), '');
  assert.equal(onSubnet('172.18.3.4', bridge.nets), true);
  assert.equal(onSubnet('172.19.0.1', bridge.nets), false);
  assert.equal(onSubnet('127.0.0.5', bridge.nets), false, 'the loopback interface is not a network');
  assert.equal(onSubnet('fe80::1', bridge.nets), false);
});

test('the sign-in cookie is named after the port: two Kriya Ones on localhost keep their own', () => {
  assert.equal(cookieName({ KRIYA_MODE: 'one', UPA_COOKIE_NAME: 'kriya_one_auth', KRIYA_ONE_PORT: '8810' }), 'kriya_one_auth_8810');
  assert.equal(cookieName({ KRIYA_MODE: 'one', KRIYA_ONE_PORT: '8811' }), 'kriya_one_auth_8811');
  assert.equal(cookieName({ KRIYA_MODE: 'one', UPA_COOKIE_NAME: 'kriya_one_auth' }), 'kriya_one_auth', 'no port given: the old name');
  assert.equal(cookieName({ KRIYA_MODE: 'one', UPA_COOKIE_NAME: 'mine', KRIYA_ONE_PORT: '8810' }), 'mine', 'a name of its own is kept');
  assert.equal(cookieName({ KRIYA_ONE_PORT: '8810' }), 'kriya_auth', 'the multi-agent server is unchanged');
  assert.equal(cookieName({ UPA_COOKIE_NAME: 'upa_professional' }), 'upa_professional');
});

test('owners: a file system that keeps them (Linux) is checked; one that doesn’t (a Mac’s Docker file sharing) is not', () => {
  const d = tmpDir('owners-');
  assert.equal(probeOwners(d, process.getuid!(), {}), true, 'this file system keeps owners');
  assert.equal(probeOwners(d, process.getuid!() + 1, {}), false, 'a file this server wrote reads back as someone else’s');
  assert.equal(probeOwners(d, process.getuid!(), { KRIYA_ONE_OWNERS: 'lost' }), false, 'the entrypoint found the chown did not stick');
  assert.deepEqual(fs.readdirSync(d), [], 'no probe left behind');
  assert.equal(probeOwners(path.join(d, 'missing'), 0, {}), true, 'can’t tell: the strict check stays');
  const st = (uid: number) => ({ uid, isSymbolicLink: () => false }) as unknown as fs.Stats;
  const users = accounts('root:x:0:0::/root:/bin/bash\nupa:x:990:1000::/home/agent:/bin/bash\nagent:x:1000:1000::/home/agent:/bin/bash\n');
  assert.deepEqual([...users], [0, 990, 1000]);
  assert.equal(trustedOwner(st(1000), 990, true, users), false, 'another account of the container');
  assert.equal(trustedOwner(st(501), 990, true, users), true, 'the Mac user, as Docker file sharing reports it');
  assert.equal(trustedOwner(st(1000), 990, false, users), true, 'owners not kept: not asked');
});

test('a setup an earlier version moved aside at a restart (on a Mac) comes back', () => {
  const home = tmpDir('recover-');
  const d = path.join(home, '.one');
  const put = (folder: string, j: unknown) => (fs.mkdirSync(folder, { recursive: true }), fs.writeFileSync(path.join(folder, 'one.json'), JSON.stringify(j)));
  put(`${d}.untrusted-1000`, { password: { scrypt: { salt: 'a', hash: 'old' } }, setupDone: true, name: 'Older' });
  put(`${d}.untrusted-2000`, { password: { scrypt: { salt: 'a', hash: 'h' } }, setupDone: true, name: 'Therapist' });
  put(`${d}.untrusted-3000`, { password: null, setupDone: false });
  put(d, { password: null, setupDone: false });
  // A folder this version doesn't trust either (another account of the container's: a plant) stays aside.
  assert.equal(recoverMovedAside(d, () => false), '');
  assert.ok(fs.existsSync(`${d}.untrusted-2000`));
  assert.equal(recoverMovedAside(d, () => true), `${d}.untrusted-2000`, 'the newest one with a password');
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'one.json'), 'utf8')).name, 'Therapist');
  assert.ok(fs.readdirSync(home).some((n) => /^\.one\.replaced-\d+$/.test(n)), 'the empty one in use is kept');
  // A folder with its password (set up again since) is never replaced.
  assert.equal(recoverMovedAside(d, () => true), '');
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'one.json'), 'utf8')).name, 'Therapist');
  // No folder in use yet: the moved-aside one simply comes back.
  const home2 = tmpDir('recover2-');
  put(path.join(home2, '.one.untrusted-5'), { password: { scrypt: { salt: 'a', hash: 'h' } }, setupDone: true });
  assert.equal(recoverMovedAside(path.join(home2, '.one'), () => true), path.join(home2, '.one.untrusted-5'));
  assert.ok(fs.existsSync(path.join(home2, '.one', 'one.json')));
});
