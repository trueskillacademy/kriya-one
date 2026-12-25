import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import zlib from 'node:zlib';

// NAT-DESKCTL1 (0.5.9, stream desktop-setup):
// - tools/desktop/lib/agent-desktop-bin.mjs: pinned agent-desktop 1.4.1 official GitHub release archives,
//   SHA-256 verification before unpack, resolveAgentDesktop() -> {path, version, ok, why}, installAgentDesktop().
// - server/agentdesktop.ts: per-machine "desktop.beta" flag (default OFF), Settings-only auth guard (refused for
//   assistant or worker sessions), download-on-enable, Check again probe.

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-agent-desktop-'));
process.env.UPA_HOME = path.join(TMP, 'home');
process.env.KRIYA_DIR = path.join(TMP, 'kriya-data');
process.env.KRIYA_MODE = 'one';

const sha256 = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex');

/** Build a valid POSIX ustar .tar.gz buffer containing the given files. */
function makeTarGz(entries: { name: string; content: Buffer | string; mode?: number }[]): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const data = Buffer.isBuffer(e.content) ? e.content : Buffer.from(e.content, 'utf8');
    const hdr = Buffer.alloc(512, 0);
    hdr.write(e.name, 0, Math.min(100, Buffer.byteLength(e.name)), 'utf8');
    hdr.write((e.mode ?? 0o755).toString(8).padStart(7, '0') + '\0', 100, 8, 'ascii');
    hdr.write('0000000\0', 108, 8, 'ascii');
    hdr.write('0000000\0', 116, 8, 'ascii');
    hdr.write(data.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
    hdr.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136, 12, 'ascii');
    hdr.fill(0x20, 148, 156);
    hdr[156] = 0x30; // regular file '0'
    hdr.write('ustar\0', 257, 6, 'ascii');
    hdr.write('00', 263, 2, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += hdr[i]!;
    hdr.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
    blocks.push(hdr);
    if (data.length) {
      blocks.push(data);
      const rem = data.length % 512;
      if (rem) blocks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(blocks));
}

function fakeBinScript(): string {
  return [
    '#!/usr/bin/env sh',
    'if [ "$1" = "--version" ]; then echo "agent-desktop 1.4.1"; exit 0; fi',
    'if [ "$1" = "permissions" ]; then echo \'{"version":"2.7","ok":true,"command":"permissions","data":{"accessibility":{"state":"granted"},"automation":{"state":"not_required"},"screen_recording":{"state":"granted"}}}\'; exit 0; fi',
    'echo "{}"',
  ].join('\n') + '\n';
}

let binMod: typeof import('../tools/desktop/lib/agent-desktop-bin.mjs');
let srvMod: typeof import('../server/agentdesktop.ts');
let panelAuth: typeof import('../server/panelauth.ts');

before(async () => {
  binMod = await import('../tools/desktop/lib/agent-desktop-bin.mjs');
  srvMod = await import('../server/agentdesktop.ts');
  panelAuth = await import('../server/panelauth.ts');
});

test('pinned official GitHub release assets exist for Mac arm64/x64, Windows x64/arm64, Linux x64/arm64', () => {
  assert.equal(binMod.AGENT_DESKTOP_VERSION, '1.4.1');
  const expected: [NodeJS.Platform, string, string][] = [
    ['darwin', 'arm64', 'agent-desktop-v1.4.1-aarch64-apple-darwin.tar.gz'],
    ['darwin', 'x64', 'agent-desktop-v1.4.1-x86_64-apple-darwin.tar.gz'],
    ['win32', 'x64', 'agent-desktop-v1.4.1-x86_64-pc-windows-msvc.tar.gz'],
    ['win32', 'arm64', 'agent-desktop-v1.4.1-aarch64-pc-windows-msvc.tar.gz'],
    ['linux', 'x64', 'agent-desktop-v1.4.1-x86_64-unknown-linux-gnu.tar.gz'],
    ['linux', 'arm64', 'agent-desktop-v1.4.1-aarch64-unknown-linux-gnu.tar.gz'],
  ];
  for (const [platform, arch, name] of expected) {
    const a = binMod.agentDesktopAsset(platform, arch);
    assert.ok(a, `asset missing for ${platform}/${arch}`);
    assert.equal(a.name, name);
    assert.match(a.url, /^https:\/\/github\.com\/vercel-labs\/agent-desktop\/releases\/download\/v1\.4\.1\//);
    assert.match(a.sha256, /^[0-9a-f]{64}$/);
    assert.equal(a.exe, platform === 'win32' ? 'agent-desktop.exe' : 'agent-desktop');
  }
  assert.equal(binMod.agentDesktopAsset('freebsd' as NodeJS.Platform, 'x64'), null);
  assert.equal(binMod.agentDesktopAsset('linux', 'ia32'), null);
});

test('resolveAgentDesktop() reports not installed and unsupported platform without downloading', () => {
  const dir = path.join(TMP, 'resolve-empty');
  const r = binMod.resolveAgentDesktop({ dir, platform: 'linux', arch: 'arm64' });
  assert.equal(r.ok, false);
  assert.equal(r.path, null);
  assert.equal(r.version, null);
  assert.match(r.why ?? '', /not installed/i);

  const u = binMod.resolveAgentDesktop({ dir, platform: 'freebsd' as NodeJS.Platform, arch: 'x64' });
  assert.equal(u.ok, false);
  assert.equal(u.path, null);
  assert.equal(u.version, null);
  assert.match(u.why ?? '', /no official|not supported|freebsd/i);
});

test('installAgentDesktop(): wrong hash is refused and nothing is installed', async () => {
  const dir = path.join(TMP, 'wrong-hash');
  const badArchive = makeTarGz([{ name: 'agent-desktop', content: fakeBinScript() }]);
  const fetchImpl = async () => new Response(new Uint8Array(badArchive), { status: 200 });
  await assert.rejects(
    binMod.installAgentDesktop({ dir, platform: 'linux', arch: 'arm64', fetchImpl }),
    (e: any) => e instanceof binMod.AgentDesktopError && /checksum|sha-256|hash/i.test(e.message),
  );
  assert.equal(fs.existsSync(path.join(dir, 'agent-desktop')), false);
  assert.equal(binMod.resolveAgentDesktop({ dir, platform: 'linux', arch: 'arm64' }).ok, false);
});

test('installAgentDesktop(): download failure (HTTP 500 & network error) and cut-off archive fail cleanly; retry works', async () => {
  const dir = path.join(TMP, 'retry-flow');
  const goodArchive = makeTarGz([
    { name: 'agent-desktop', content: fakeBinScript() },
    { name: 'agent-desktop-linux-clipboard-owner', content: '#!/bin/sh\nexit 0\n' },
  ]);
  const goodHash = sha256(goodArchive);
  const pins = { 'agent-desktop-v1.4.1-aarch64-unknown-linux-gnu.tar.gz': goodHash };

  // 1. HTTP 500 failure
  await assert.rejects(
    binMod.installAgentDesktop({
      dir,
      platform: 'linux',
      arch: 'arm64',
      pins,
      fetchImpl: async () => new Response('boom', { status: 500 }),
    }),
    (e: any) => e instanceof binMod.AgentDesktopError && /HTTP 500/.test(e.message),
  );
  assert.equal(binMod.resolveAgentDesktop({ dir, platform: 'linux', arch: 'arm64', pins }).ok, false);

  // 2. Network error
  await assert.rejects(
    binMod.installAgentDesktop({
      dir,
      platform: 'linux',
      arch: 'arm64',
      pins,
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
    }),
    (e: any) => e instanceof binMod.AgentDesktopError && /internet|reached|download/i.test(e.message),
  );

  // 3. Cut-off / truncated download (stream errors mid-body)
  await assert.rejects(
    binMod.installAgentDesktop({
      dir,
      platform: 'linux',
      arch: 'arm64',
      pins,
      fetchImpl: async () =>
        new Response(
          new ReadableStream({
            start(ctrl) {
              ctrl.enqueue(new Uint8Array(goodArchive.subarray(0, 64)));
              ctrl.error(new Error('connection reset'));
            },
          }),
          { status: 200, headers: { 'content-length': String(goodArchive.length) } },
        ),
    }),
    (e: any) => e instanceof binMod.AgentDesktopError && /cut off|interrupted|connection|download/i.test(e.message),
  );

  // 4. Cut-off truncated bytes (EOF early, hash mismatch)
  const truncated = goodArchive.subarray(0, Math.floor(goodArchive.length / 2));
  await assert.rejects(
    binMod.installAgentDesktop({
      dir,
      platform: 'linux',
      arch: 'arm64',
      pins,
      fetchImpl: async () => new Response(new Uint8Array(truncated), { status: 200 }),
    }),
    (e: any) => e instanceof binMod.AgentDesktopError && /checksum|sha-256|cut short/i.test(e.message),
  );

  // 5. Retry succeeds and installs both binary and sibling helper
  let calls = 0;
  const res = await binMod.installAgentDesktop({
    dir,
    platform: 'linux',
    arch: 'arm64',
    pins,
    fetchImpl: async () => {
      calls++;
      return new Response(new Uint8Array(goodArchive), { status: 200, headers: { 'content-length': String(goodArchive.length) } });
    },
  });
  assert.equal(calls, 1);
  assert.equal(res.alreadyInstalled, false);
  assert.equal(res.version, '1.4.1');
  assert.equal(fs.existsSync(path.join(dir, 'agent-desktop')), true);
  assert.equal(fs.existsSync(path.join(dir, 'agent-desktop-linux-clipboard-owner')), true);

  const resolved = binMod.resolveAgentDesktop({ dir, platform: 'linux', arch: 'arm64', pins });
  assert.deepEqual(resolved, { path: path.join(dir, 'agent-desktop'), version: '1.4.1', ok: true, why: null });

  // 6. Already installed skips download completely
  const res2 = await binMod.installAgentDesktop({
    dir,
    platform: 'linux',
    arch: 'arm64',
    pins,
    fetchImpl: async () => {
      calls++;
      throw new Error('should not fetch when already installed');
    },
  });
  assert.equal(calls, 1);
  assert.equal(res2.alreadyInstalled, true);
  assert.equal(res2.path, path.join(dir, 'agent-desktop'));
});

test('installAgentDesktop(): unsupported platform is refused with 501', async () => {
  const dir = path.join(TMP, 'unsupported');
  await assert.rejects(
    binMod.installAgentDesktop({
      dir,
      platform: 'freebsd' as NodeJS.Platform,
      arch: 'x64',
      fetchImpl: async () => {
        throw new Error('must not download for unsupported platform');
      },
    }),
    (e: any) => e instanceof binMod.AgentDesktopError && e.status === 501 && /freebsd/i.test(e.message),
  );
});

test('installAgentDesktop(): rejects path traversal inside tar archive', async () => {
  const dir = path.join(TMP, 'traversal');
  const evilArchive = makeTarGz([{ name: '../evil.sh', content: 'echo bad' }]);
  const pins = { 'agent-desktop-v1.4.1-aarch64-unknown-linux-gnu.tar.gz': sha256(evilArchive) };
  await assert.rejects(
    binMod.installAgentDesktop({
      dir,
      platform: 'linux',
      arch: 'arm64',
      pins,
      fetchImpl: async () => new Response(new Uint8Array(evilArchive), { status: 200 }),
    }),
    (e: any) => e instanceof binMod.AgentDesktopError && /escapes|invalid path/i.test(e.message),
  );
  assert.equal(fs.existsSync(path.join(TMP, 'evil.sh')), false);
});

test('desktop.beta flag is OFF by default, persists per machine, and refuses assistant/worker sessions', async () => {
  srvMod._resetForTest();
  assert.equal(srvMod.isDesktopBetaOn('local'), false);
  assert.equal(srvMod.isDesktopBetaOn('desk-pc'), false);

  // Assistant or worker session (Bearer token or missing panel token) is refused with 403
  const fakeReq = (headers: Record<string, string>) => ({ headers }) as any;
  const tok = panelAuth.issue();
  assert.throws(() => srvMod.assertSettingsUser(fakeReq({})), (e: any) => e.status === 403);
  assert.throws(() => srvMod.assertSettingsUser(fakeReq({ authorization: 'Bearer worker-token' })), (e: any) => e.status === 403);
  assert.throws(() => srvMod.assertSettingsUser(fakeReq({ 'x-upa-panel': tok, authorization: 'Bearer worker-token' })), (e: any) => e.status === 403);
  assert.throws(() => srvMod.assertSettingsUser(fakeReq({ 'x-upa-panel': 'invalid-token' })), (e: any) => e.status === 403);
  assert.doesNotThrow(() => srvMod.assertSettingsUser(fakeReq({ 'x-upa-panel': tok })));

  // Turning on for local machine downloads, verifies, enables flag, and probes
  const goodArchive = makeTarGz([{ name: 'agent-desktop', content: fakeBinScript() }]);
  const pins = { 'agent-desktop-v1.4.1-aarch64-unknown-linux-gnu.tar.gz': sha256(goodArchive) };
  const dir = path.join(TMP, 'srv-local');
  const vOn = await srvMod.setDesktopBeta('local', true, {
    dir,
    platform: 'linux',
    arch: 'arm64',
    pins,
    fetchImpl: async () => new Response(new Uint8Array(goodArchive), { status: 200 }),
  });
  assert.equal(vOn.on, true);
  assert.equal(srvMod.isDesktopBetaOn('local'), true);
  assert.equal(srvMod.isDesktopBetaOn('other-pc'), false);
  assert.equal(vOn.install.state, 'installed');
  assert.equal(vOn.check?.binaryOk, true);
  assert.equal(vOn.check?.accessibility, 'granted');

  // Check file permissions on desktop-beta.json
  const flagFile = path.join(process.env.UPA_HOME!, '.one', 'hosts', 'desktop-beta.json');
  assert.equal(fs.statSync(flagFile).mode & 0o777, 0o600);

  // Check again always returns a result
  const checked = await srvMod.checkDesktopBeta({ dir, platform: 'linux', arch: 'arm64', pins });
  assert.ok(checked.check?.at);
  assert.match(checked.check?.summary ?? '', /1\.4\.1/);

  // Turning off flips flag off immediately without downloading
  const vOff = await srvMod.setDesktopBeta('local', false, { dir, platform: 'linux', arch: 'arm64', pins });
  assert.equal(vOff.on, false);
  assert.equal(srvMod.isDesktopBetaOn('local'), false);
});

test('switched off while it still downloads: it stays off', async () => {
  const srvMod = await import('../server/agentdesktop.ts');
  srvMod._resetForTest();
  const archive = makeTarGz([{ name: 'agent-desktop', content: fakeBinScript() }]);
  const opts = { dir: path.join(TMP, 'srv-off'), platform: 'linux' as const, arch: 'arm64', pins: { 'agent-desktop-v1.4.1-aarch64-unknown-linux-gnu.tar.gz': sha256(archive) } };
  let arrive = () => {};
  const waiting = new Promise<void>((ok) => (arrive = ok));
  const on = srvMod.setDesktopBeta('local', true, { ...opts, fetchImpl: async () => (await waiting, new Response(new Uint8Array(archive), { status: 200 })) });
  assert.equal((await srvMod.setDesktopBeta('local', false, opts)).on, false);
  arrive();
  assert.equal((await on).on, false, 'the last word was off');
  assert.equal(srvMod.isDesktopBetaOn('local'), false);
  assert.equal((await srvMod.setDesktopBeta('local', true, opts)).on, true, 'on again: the program is here already');
  srvMod._resetForTest();
});

test('only the computer Kriya runs on can be switched on; a joined one never', async () => {
  const srvMod = await import('../server/agentdesktop.ts');
  srvMod._resetForTest();
  for (const id of ['joined-mac', 'this-computer', 'desk-pc']) {
    await assert.rejects(srvMod.setDesktopBeta(id, true), (e: any) => e.status === 409 && /works in the apps of the computer Kriya runs on, not on a joined one/.test(e.message), id);
    assert.equal(srvMod.isDesktopBetaOn(id), false);
    assert.equal((await srvMod.setDesktopBeta(id, false)).on, false, 'off is always allowed');
  }
});


test('the permission check speaks in Kriya\'s words, not in the program\'s; a Mac names the node that runs Kriya', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-ad-words-'));
  const exe = path.join(dir, 'agent-desktop');
  const raw = 'Run `agent-desktop permissions --guide` to allow Terminal, iTerm, or Codex';
  fs.writeFileSync(exe, `#!/bin/sh\n[ "$1" = --version ] && echo "agent-desktop 1.4.1" || echo '${JSON.stringify({ ok: true, data: { accessibility: { state: 'denied', suggestion: raw } } })}'\n`, { mode: 0o755 });
  const bin = await import('../tools/desktop/lib/agent-desktop-bin.mjs');
  for (const [platform, want] of [['darwin', /Turn on “node”[^]*No restart is needed/], ['linux', /Settings → Accessibility/], ['win32', /Follow the steps below/]] as const) {
    const r = await bin.probeAgentDesktop({ platform, env: { ...process.env, KRIYA_AGENT_DESKTOP_BIN: exe } } as any);
    assert.equal(r.accessibility, 'denied');
    assert.match(String(r.suggestion), want);
    assert.doesNotMatch(JSON.stringify(r), /--guide|iTerm|Codex/);
  }
  const ad = await import('../server/agentdesktop.ts');
  assert.deepEqual(ad.desktopBetaView({ platform: 'darwin', arch: 'arm64' }).permission, { entry: path.basename(fs.realpathSync(process.execPath)), path: fs.realpathSync(process.execPath) });
  assert.equal(ad.desktopBetaView({ platform: 'linux' }).permission, null);
  fs.rmSync(dir, { recursive: true, force: true });
});
