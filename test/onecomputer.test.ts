import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';

// Kriya One's Computer control switch per machine (server/onecomputer.ts, item B4): off by default; on only when the
// machine's Kriya Host takes desktop_setup {enabled: true} (refused: local off, macOS / Windows, an older Kriya Host,
// offline); off always (the machine told when it can be); Stop now; the card's view and the notes per OS.

process.env.UPA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-onecomputer-'));
process.env.KRIYA_MODE = 'one';

let oc: typeof import('../server/onecomputer.ts');
before(async () => {
  oc = await import('../server/onecomputer.ts');
});

type Answer = (call: string, args: any) => any;
const linux = { os: 'linux', arch: 'arm64' };
function fakeLink(answer: Answer, online = (id: string) => id !== 'away') {
  const calls: { id: string; call: string; args: any; ms: number }[] = [];
  const machines = [
    { id: 'pc', label: 'Desk PC', caps: { desktop: { enabled: false, supported: true } }, info: linux },
    { id: 'lo', label: 'Local off', caps: { desktop: { enabled: false, supported: true, localOff: true } }, info: linux },
    { id: 'mac', label: 'MacBook', caps: { desktop: { enabled: false, supported: false } }, info: { os: 'darwin', arch: 'arm64' } },
    { id: 'win', label: 'Win PC', caps: { desktop: { enabled: false, supported: false } }, info: { os: 'windows', arch: 'amd64' } },
    { id: 'old', label: 'Old box', caps: {}, info: linux },
    { id: 'away', label: 'Away', caps: { desktop: { enabled: true } }, info: linux },
    { id: 'gone', label: 'Gone', caps: { desktop: { enabled: true } }, info: linux, revokedAt: '2026-01-01' },
  ];
  return {
    calls,
    machines,
    link: {
      machines: () => machines,
      online,
      call: async (id: string, call: string, args: any, ms: number) => {
        calls.push({ id, call, args, ms });
        return answer(call, args);
      },
    },
  };
}
const ok: Answer = (call, args) => (call === 'desktop_setup' ? { ok: true, enabled: args.enabled, a11y: true } : { ok: true, stopped: true, wasDriving: true });

test('off by default; on asks the machine and is kept; off always, and the machine is told', async () => {
  const f = fakeLink(ok);
  assert.equal(oc.isOn('pc'), false);
  assert.deepEqual(await oc.set(f.link, 'pc', true), { ok: true, id: 'pc', on: true, a11y: true });
  assert.deepEqual(f.calls, [{ id: 'pc', call: 'desktop_setup', args: { enabled: true }, ms: 20_000 }]);
  assert.equal(oc.isOn('pc'), true);
  const file = path.join(process.env.UPA_HOME!, '.one', 'hosts', 'computer-control.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { on: { pc: true } });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(await oc.set(f.link, 'pc', false), { ok: true, id: 'pc', on: false, machineTold: true });
  assert.equal(oc.isOn('pc'), false);
  assert.deepEqual(f.calls[1], { id: 'pc', call: 'desktop_setup', args: { enabled: false }, ms: 15_000 });
});

test('off is kept even when the machine is offline or fails', async () => {
  const f = fakeLink(() => {
    throw new Error('went away');
  });
  fs.writeFileSync(path.join(process.env.UPA_HOME!, '.one', 'hosts', 'computer-control.json'), JSON.stringify({ on: { away: true, pc: true, 'bad id!': true, x: 'yes' } }));
  assert.equal(oc.isOn('bad id!'), false);
  assert.equal(oc.isOn('x'), false);
  assert.deepEqual(await oc.set(f.link, 'away', false), { ok: true, id: 'away', on: false, machineTold: false });
  assert.deepEqual(await oc.set(f.link, 'pc', false), { ok: true, id: 'pc', on: false, machineTold: false });
  assert.equal(f.calls.length, 1, 'the offline one is not asked');
  assert.equal(oc.isOn('away'), false);
});

test('on is refused: local off, macOS, Windows, an older Kriya Host, offline, unknown, revoked, bad args', async () => {
  const f = fakeLink((call, args) => (call === 'desktop_setup' && args.enabled ? { ok: false, code: 'local_off', error: 'x' } : { ok: true }));
  const err = async (id: string, on: unknown, status: number, re: RegExp) => {
    await assert.rejects(oc.set(f.link, id, on), (e: any) => e instanceof oc.ComputerError && e.status === status && re.test(e.message));
    assert.equal(oc.isOn(id), false);
  };
  await err('lo', true, 409, /kriya-host desktop enable/);
  await err('mac', true, 409, /macOS: not yet.*Accessibility and Screen Recording/);
  await err('win', true, 409, /Windows: not yet.*UI Automation/);
  await err('old', true, 409, /older Kriya Host/);
  await err('away', true, 409, /offline/);
  await err('nope', true, 404, /no machine/);
  await err('gone', true, 404, /no machine/);
  await err('pc', 'yes', 400, /true or false/);
  await assert.rejects(oc.set(null, 'pc', true), (e: any) => e.status === 404);
  // the machine's own refusals and failures
  const g = fakeLink((call) => {
    if (call === 'desktop_setup') throw new Error('unknown call "desktop_setup"');
  });
  await assert.rejects(oc.set(g.link, 'pc', true), (e: any) => e.status === 409 && /update it there/.test(e.message));
  const h = fakeLink(() => {
    throw new Error('pc did not answer desktop_setup within 20 s');
  });
  await assert.rejects(oc.set(h.link, 'pc', true), (e: any) => e.status === 502 && /did not answer/.test(e.message));
  const u = fakeLink(() => ({ ok: false, code: 'unsupported', error: 'computer control is Linux only for now (GNOME); not yet on freebsd' }));
  await assert.rejects(oc.set(u.link, 'pc', true), (e: any) => e.status === 409 && /freebsd/.test(e.message));
  const x = fakeLink(() => ({ ok: false, code: 'error', error: 'disk full' }));
  await assert.rejects(oc.set(x.link, 'pc', true), (e: any) => e.status === 502 && /didn't take it: disk full/.test(e.message));
  const a11y = fakeLink(() => ({ ok: true, enabled: true, a11y: false, a11yError: 'gsettings is not installed' }));
  assert.deepEqual(await oc.set(a11y.link, 'pc', true), { ok: true, id: 'pc', on: true, a11y: false, a11yError: 'gsettings is not installed' });
  await oc.set(a11y.link, 'pc', false);
});

test('Stop now: the machine hands control back; offline / unknown / refused say so', async () => {
  const f = fakeLink(ok);
  assert.deepEqual(await oc.stop(f.link, 'pc'), { ok: true, id: 'pc', wasDriving: true });
  assert.deepEqual(f.calls, [{ id: 'pc', call: 'desktop', args: { op: 'stop', args: {} }, ms: 10_000 }]);
  await assert.rejects(oc.stop(f.link, 'away'), (e: any) => e.status === 409);
  await assert.rejects(oc.stop(f.link, 'nope'), (e: any) => e.status === 404);
  const old = fakeLink(() => ({ ok: false, code: 'bad_op', error: 'unknown desktop op "stop"' }));
  await assert.rejects(oc.stop(old.link, 'pc'), (e: any) => e.status === 502 && /unknown desktop op/.test(e.message));
});

test('the card\'s view: on / supported / ready / old / local off, the note per OS; forget', async () => {
  const f = fakeLink(ok);
  const [pc, lo, mac, win, old] = f.machines;
  assert.deepEqual(oc.view(pc!), { on: false, supported: true, hostEnabled: false, localOff: false, old: false, granted: false, input: null, session: null, ready: false, note: oc.osNote('linux') });
  await oc.set(f.link, 'pc', true);
  pc!.caps.desktop = { enabled: true, supported: true, input: 'portal', granted: true, session: 'wayland' } as any;
  const v = oc.view(pc!);
  assert.equal(v.ready, true);
  assert.equal(v.input, 'portal');
  assert.equal(v.session, 'wayland');
  assert.equal(oc.view(lo!).localOff, true);
  assert.equal(oc.view(mac!).supported, false);
  assert.match(oc.view(mac!).note, /macOS/);
  assert.match(oc.view(win!).note, /Windows/);
  assert.equal(oc.view(old!).old, true);
  assert.equal(oc.view(old!).supported, false);
  assert.equal(oc.osNote('freebsd'), 'Linux only for now.');
  assert.equal(oc.desktopCaps({ caps: null }), null);
  oc.forget('pc');
  assert.equal(oc.isOn('pc'), false);
  oc.forget('pc'); // nothing to forget
});
