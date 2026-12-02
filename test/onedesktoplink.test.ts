import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';

// desktop_link in Kriya One (KRIYA_MODE=one, no launchpad): the machines joined to this agent directly, through the
// link server/onehosts.ts registers in server/onehostlink.ts (gap 3). The launchpad's rules (launchpad/server/
// desktoplink.ts): only machines whose Kriya Host has desktop control, turned on, online; the known ops; the time
// limits; 240 steps a minute. Kriya Desktop's health (onedesktop.ts) comes with the list, matched by hostname.

process.env.UPA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-onedesktoplink-'));
process.env.KRIYA_MODE = 'one';
delete process.env.UPA_LAUNCHPAD_URL;
process.env.UPA_DESKTOP_CALLS_PER_MIN = '5';

let mod: typeof import('../server/desktoplink.ts');
let link: typeof import('../server/onehostlink.ts');
let one: typeof import('../server/onedesktop.ts');
before(async () => {
  mod = await import('../server/desktoplink.ts');
  link = await import('../server/onehostlink.ts');
  one = await import('../server/onedesktop.ts');
  // Kriya One's Computer control switch (server/onecomputer.ts) is on for these, except "lap2"
  writeSwitch(['desk', 'lap', 'old', 'gone', 'off', 'mac']);
});
const writeSwitch = (ids: string[]) => {
  fs.mkdirSync(path.join(process.env.UPA_HOME!, '.one', 'hosts'), { recursive: true });
  fs.writeFileSync(path.join(process.env.UPA_HOME!, '.one', 'hosts', 'computer-control.json'), JSON.stringify({ on: Object.fromEntries(ids.map((i) => [i, true])) }));
};

const calls: { id: string; call: string; args: any; ms: number }[] = [];
const machines = [
  { id: 'desk', label: 'Desk PC', caps: { desktop: { enabled: true, input: 'portal', granted: true, session: 'wayland' } }, info: { os: 'linux', arch: 'arm64', hostname: 'spark-desk' } },
  { id: 'lap', label: 'Laptop', caps: { desktop: { enabled: false } }, info: { os: 'linux', arch: 'amd64', hostname: 'lap' } },
  { id: 'old', label: 'Old box', caps: {}, info: { os: 'linux', arch: 'amd64' } },
  { id: 'gone', label: 'Revoked', caps: { desktop: { enabled: true } }, revokedAt: '2026-11-01T00:00:00Z' },
  { id: 'off', label: 'Offline', caps: { desktop: { enabled: true } }, info: null },
  { id: 'mac', label: 'MacBook', caps: { desktop: { enabled: false, supported: false } }, info: { os: 'darwin', arch: 'arm64' } },
  { id: 'lap2', label: 'Switched off', caps: { desktop: { enabled: true, input: 'ydotool' } }, info: { os: 'linux', arch: 'amd64' } },
];
const fake = {
  machines: () => machines,
  online: (id: string) => id !== 'off',
  call: async (id: string, call: string, args: any, ms: number) => {
    calls.push({ id, call, args, ms });
    if (args.op === 'focus') throw new Error('unknown call "desktop"');
    if (args.op === 'scroll') throw new Error('the machine went away');
    return args.op === 'read' ? { ok: true, window: { app: 'Files' }, nodes: ['[1] button "Open"'] } : { ok: true };
  },
};
const run = (a: any) => mod.DESKTOP_VERBS.desktop_link.run(a) as Promise<any>;

test('enabled in Kriya One without a launchpad; no machine joined yet says how to join one', async () => {
  assert.equal(mod.DESKTOP_VERBS.desktop_link.enabled(), true);
  link.setOneHostLink(null);
  const r = await run({ action: 'list' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'no_desktop');
  assert.match(r.error, /Machines → Add machine/);
  assert.match(r.error, /Computer control/);
});

test('list: the joined machines with desktop control (not revoked, not without it), online, with Kriya Desktop health', async () => {
  link.setOneHostLink(fake);
  one._reset();
  one.report({ host: 'SPARK-DESK', os: 'linux', version: '0.1.8', health: { rendererMB: 200, state: 'dot' } });
  const r = await run({ action: 'list' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.desktops.map((d: any) => [d.id, d.online, d.enabled, d.computerControl, d.supported]), [['desk', true, true, true, true], ['lap', true, false, true, true], ['off', false, true, true, true], ['mac', true, false, true, false], ['lap2', true, false, false, true]]);
  assert.equal(r.desktops[0].os, 'linux/arm64');
  assert.equal(r.desktops[0].input, 'portal');
  assert.equal(r.desktops[0].health.state, 'dot');
  assert.equal(r.desktops[0].health.version, '0.1.8');
  assert.equal(r.desktops[1].health, null);
});

test('call: one step on the machine\'s Kriya Host ("desktop" call, the op\'s time limit); its answer as it is', async () => {
  link.setOneHostLink(fake);
  mod._resetOne();
  calls.length = 0;
  assert.deepEqual(await run({ action: 'call', machine: 'desk', op: 'read', args: { max: 50 } }), { ok: true, window: { app: 'Files' }, nodes: ['[1] button "Open"'] });
  assert.deepEqual(calls, [{ id: 'desk', call: 'desktop', args: { op: 'read', args: { max: 50 } }, ms: 30_000 }]);
  assert.equal((await run({ action: 'call', machine: 'desk', op: 'click', args: { target: '[1]' } })).ok, true);
  assert.equal(calls[1]!.ms, 210_000);
  assert.equal((await run({ action: 'call', machine: 'desk', op: 'focus' })).code, 'old_host');
  assert.deepEqual(await run({ action: 'call', machine: 'desk', op: 'scroll' }), { ok: false, code: 'error', error: 'the machine went away' });
});

test('call: refused before the machine is asked: unknown machine or op, revoked, no desktop control, off, offline', async () => {
  link.setOneHostLink(fake);
  mod._resetOne();
  calls.length = 0;
  assert.equal((await run({ action: 'call', machine: 'nope', op: 'read' })).code, 'no_such_desktop');
  assert.equal((await run({ action: 'call', machine: 'gone', op: 'read' })).code, 'no_such_desktop');
  assert.equal((await run({ action: 'call', machine: 'desk', op: 'format' })).code, 'error');
  assert.equal((await run({ action: 'call', machine: 'old', op: 'read' })).code, 'old_host');
  assert.equal((await run({ action: 'call', machine: 'lap', op: 'read' })).code, 'disabled');
  assert.equal((await run({ action: 'call', machine: 'off', op: 'read' })).code, 'offline');
  assert.equal((await run({ action: 'call', machine: 'desk' })).code, 'bad_args');
  assert.equal(calls.length, 0);
});

test('Kriya One\'s Computer control switch off refuses every step (status too), whatever the machine says; macOS: not yet', async () => {
  link.setOneHostLink(fake);
  mod._resetOne();
  calls.length = 0;
  for (const op of ['status', 'read', 'click', 'type', 'screenshot']) {
    const r = await run({ action: 'call', machine: 'lap2', op, args: { text: 'x' } });
    assert.equal(r.code, 'disabled');
    assert.match(r.error, /Settings → Devices → Machines → Computer control/);
  }
  const mac = await run({ action: 'call', machine: 'mac', op: 'read' });
  assert.equal(mac.code, 'unsupported');
  assert.match(mac.error, /Linux only for now/);
  assert.equal(calls.length, 0);
  // on here, turned off on the machine itself
  machines.push({ id: 'loc', label: 'Local off', caps: { desktop: { enabled: false, localOff: true } as any }, info: { os: 'linux', arch: 'amd64' } } as any);
  writeSwitch(['desk', 'lap', 'old', 'gone', 'off', 'mac', 'loc']);
  assert.match((await run({ action: 'call', machine: 'loc', op: 'read' })).error, /kriya-host desktop enable/);
  machines.pop();
  writeSwitch(['desk', 'lap', 'old', 'gone', 'off', 'mac']);
});

test('call: the steps a minute are limited', async () => {
  link.setOneHostLink(fake);
  mod._resetOne();
  for (let i = 0; i < 5; i++) assert.equal((await run({ action: 'call', machine: 'desk', op: 'read' })).ok, true);
  assert.equal((await run({ action: 'call', machine: 'desk', op: 'read' })).code, 'rate_limited');
  mod._resetOne();
});
