import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { installerPort, tmpDir } from './harness.ts';

// 0.4.9 R3b: the installer's port check (deploy/one/install.sh port_taken) looks only at the address the instance
// binds (--bind, KRIYA_ONE_BIND; 127.0.0.1 by default). A forwarder that listens on the same port on another address
// of this machine (a docker bridge, the LAN) doesn't take it: `kriya-one config` and the installer go on. A listener
// on that address, or on every address (0.0.0.0, *, [::]), does; and the refusal names the address and the program.
// The listeners come from a fake `ss` first on PATH (FAKE_SS: its lines); the engine is test/fixtures/fake-docker.mjs.

const REPO = path.resolve(import.meta.dirname, '..');
const SH = path.join(REPO, 'deploy/one/install.sh');
const ROOT = tmpDir('kriya-oneports-');
const BIN = path.join(ROOT, 'bin');
fs.mkdirSync(BIN, { recursive: true });
fs.copyFileSync(path.join(REPO, 'test/fixtures/fake-docker.mjs'), path.join(BIN, 'docker'));
fs.chmodSync(path.join(BIN, 'docker'), 0o755);
const TS = path.join(BIN, 'fake-tailscale');
fs.copyFileSync(path.join(REPO, 'test/fixtures/fake-tailscale.mjs'), TS);
fs.chmodSync(TS, 0o755);
// ss -ltnp as iproute2 prints it: a header, then State Recv-Q Send-Q Local Peer Process.
fs.writeFileSync(path.join(BIN, 'ss'), '#!/bin/sh\necho "State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process"\n[ -z "$FAKE_SS" ] || cat "$FAKE_SS"\n');
fs.chmodSync(path.join(BIN, 'ss'), 0o755);
const PIDS = path.join(ROOT, 'pids');
after(() => {
  for (const p of (fs.existsSync(PIDS) ? fs.readFileSync(PIDS, 'utf8') : '').split('\n').filter(Boolean)) {
    try {
      process.kill(Number(p));
    } catch {}
  }
});

let n = 0;
function home() {
  const h = path.join(ROOT, `home${++n}`);
  fs.mkdirSync(h, { recursive: true });
  return h;
}
const listen = (h: string, lines: string[]) => (fs.writeFileSync(path.join(h, 'ss.txt'), lines.map((l) => `${l}\n`).join('')), path.join(h, 'ss.txt'));
const line = (addr: string, prog?: string) => `LISTEN 0      4096   ${addr}      0.0.0.0:*    ${prog ? `users:(("${prog}",pid=4242,fd=3))` : ''}`;
function run(h: string, args: string[], cli = false) {
  const env: Record<string, string> = {
    PATH: `${BIN}:${process.env.PATH}`,
    HOME: h,
    TZ: 'UTC',
    FAKE_DOCKER_LOG: path.join(h, 'docker.log'),
    FAKE_DOCKER_STATE: path.join(h, 'docker.json'),
    FAKE_DOCKER_PIDS: PIDS,
    KRIYA_ONE_WAIT: '20',
    KRIYA_TAILSCALE: TS,
    FAKE_TS_STATE: path.join(h, 'ts.json'),
    FAKE_TS_LOG: path.join(h, 'ts.log'),
    FAKE_SS: path.join(h, 'ss.txt'),
  };
  const r = spawnSync('sh', [cli ? path.join(h, '.local/bin/kriya-one') : SH, ...args], { env, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

test('forwarders on the same port on other addresses of this machine do not take it (127.0.0.1 bind)', async () => {
  const h = home();
  const p = await installerPort();
  // The instance's forwarders: on a docker bridge address and on the LAN, for the panel and the canvas port.
  listen(h, [line(`203.0.113.1:${p}`, 'socat'), line(`203.0.113.1:${p + 100}`, 'socat'), line(`203.0.113.4:${p}`, 'socat'), line(`[2001:db8::4]:${p}`, 'socat')]);
  const inst = run(h, ['--yes', '--no-open', '--name', 'professional', '--port', String(p)]);
  assert.equal(inst.code, 0, inst.out);
  assert.doesNotMatch(inst.out, /taken/);
  // And `kriya-one config` (it recreates the container on the same port): the case R3b reported.
  const cf = run(h, ['config', '--name', 'professional', '--memory', '2g', '--yes'], true);
  assert.equal(cf.code, 0, cf.out);
  assert.doesNotMatch(cf.out, /taken/);
});

test('a listener on the bound address, or on every address, takes the port: the refusal says which address and program', async () => {
  const p = await installerPort();
  for (const [addr, prog, said] of [
    [`127.0.0.1:${p}`, 'socat', `127.0.0.1:${p}`],
    [`0.0.0.0:${p}`, 'nginx', `0.0.0.0:${p}`],
    [`*:${p}`, 'python3', `*:${p}`],
    [`[::]:${p}`, 'node', `[::]:${p}`],
  ] as const) {
    const h = home();
    listen(h, [line(addr, prog)]);
    const r = run(h, ['--yes', '--no-open', '--name', 'x', '--port', String(p)]);
    assert.notEqual(r.code, 0, `${addr}: ${r.out}`);
    assert.match(r.out, new RegExp(`port ${p} is taken on 127\\.0\\.0\\.1 by ${prog} \\(pid 4242, listening on ${said.replace(/[.*[\]]/g, '\\$&')}\\)`), r.out);
  }
  // No process shown (another user's: ss shows none without root): still the address.
  const h = home();
  listen(h, [line(`127.0.0.1:${p + 100}`)]);
  const r = run(h, ['--yes', '--no-open', '--name', 'x', '--port', String(p)]);
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`port ${p + 100} is taken on 127\\.0\\.0\\.1 by another program \\(listening on 127\\.0\\.0\\.1:${p + 100}\\)`), r.out);
});

test('--bind 0.0.0.0: a listener on any IPv4 address of this machine takes the port', async () => {
  const p = await installerPort();
  const h = home();
  listen(h, [line(`203.0.113.4:${p}`, 'socat')]);
  const r = run(h, ['--yes', '--no-open', '--name', 'y', '--port', String(p), '--bind', '0.0.0.0']);
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`port ${p} is taken on 0\\.0\\.0\\.0 by socat \\(pid 4242, listening on 203\\.0\\.113\\.4:${p}\\)`), r.out);
  // A listener on another address only for IPv6 ([2001:db8::4]) leaves 0.0.0.0 (IPv4) free.
  listen(h, [line(`[2001:db8::4]:${p}`, 'socat')]);
  const ok = run(h, ['--yes', '--no-open', '--name', 'y', '--port', String(p), '--bind', '0.0.0.0']);
  assert.equal(ok.code, 0, ok.out);
});

test('the default port: 8810 held only on another address is still free for a 127.0.0.1 instance', () => {
  const h = home();
  listen(h, [line('203.0.113.1:8810', 'socat'), line('203.0.113.1:8910', 'socat')]);
  const r = run(h, ['--yes', '--no-open', '--name', 'z']);
  // (8810 may be really taken on this machine: then another pair is picked, and the message says by what.)
  if (/port 8810\/8910 is taken/.test(r.out)) assert.doesNotMatch(r.out, /socat/, r.out);
  else assert.equal(r.code, 0, r.out);
});

test('OD1: port taken by Colima ssh forward of an existing Kriya One names that Kriya One (and its display name)', async () => {
  const p = await installerPort();
  const h = home();
  // Existing instance "assistant" (display name GIN in one.json, default KRIYA_ONE_DISPLAY_NAME empty).
  const first = run(h, ['--yes', '--no-open', '--name', 'assistant', '--port', String(p)]);
  assert.equal(first.code, 0, first.out);
  const oneDir = path.join(h, 'Kriya', 'assistant', 'data', '.one');
  fs.mkdirSync(oneDir, { recursive: true });
  fs.writeFileSync(path.join(oneDir, 'one.json'), JSON.stringify({ name: 'GIN' }));
  // Colima forwards container ports over ssh on 127.0.0.1:<port>.
  listen(h, [line(`127.0.0.1:${p}`, 'ssh')]);
  const second = run(h, ['--yes', '--no-open', '--name', 'gin', '--port', String(p)]);
  assert.notEqual(second.code, 0, second.out);
  assert.match(second.out, new RegExp(`port ${p} is taken on 127\\.0\\.0\\.1 by your existing Kriya One 'assistant' \\(GIN\\)`), second.out);
  assert.match(second.out, /--name assistant/, second.out);
});
