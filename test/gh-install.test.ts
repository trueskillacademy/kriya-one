import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-GH1 · "Sign in to GitHub" on a fresh native machine: no gh anywhere, so the server downloads the pinned GitHub
// CLI release for this OS and CPU into Kriya's managed bin folder (~/Kriya/bin), after checking its SHA-256 against
// the pin AND the release's checksums file, takes gh out of the archive in Node (no tar/unzip run), writes it
// atomically (0755) and puts the folder on the PATH that the assistant, its workers and their git inherit.

const ROOT = tmpDir('gh-install-');
const KDIR = path.join(ROOT, 'Kriya');
process.env.KRIYA_DIR = KDIR;
process.env.UPA_HOME = path.join(ROOT, 'upa');
delete process.env.KRIYA_GH_BIN;
delete process.env.UPA_SESSION_USER;
delete process.env.KRIYA_GH_DIR;

const mt = await import('../server/managedtools.ts');
const acct = await import('../server/githubaccount.ts');
const { scrubbedEnv } = await import('../server/safeenv.ts');

// ---------------------------------------------------------------- archives built here (gh's own layout)

function tarHeader(name: string, size: number, type = '0'): Buffer {
  const h = Buffer.alloc(512);
  h.write(name.slice(0, 100), 0);
  h.write('0000755\0', 100);
  h.write('0000000\0', 108);
  h.write('0000000\0', 116);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124);
  h.write('00000000000\0', 136);
  h.write(type, 156);
  h.write('ustar\0', 257);
  h.write('00', 263);
  h.write('        ', 148);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}
const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
function tarGz(files: { name: string; data: Buffer; type?: string }[]): Buffer {
  const parts: Buffer[] = [];
  for (const f of files) parts.push(tarHeader(f.name, f.data.length, f.type), pad(f.data));
  parts.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(parts));
}
function zip(files: { name: string; data: Buffer; store?: boolean }[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let off = 0;
  for (const f of files) {
    const name = Buffer.from(f.name);
    const comp = f.store ? f.data : zlib.deflateRawSync(f.data);
    const crc = zlib.crc32(f.data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(f.store ? 0 : 8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(f.data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(f.store ? 0 : 8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(f.data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(off, 42);
    locals.push(lh, name, comp);
    central.push(ch, name);
    off += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const GH_PROGRAM = Buffer.from('#!/bin/sh\necho "gh version 9.9.9 (fake)"\n');

/** A fake GitHub releases server (as a fetch): each path → bytes; records the URLs asked for. */
function fakeReleases(files: Record<string, Buffer | string>) {
  const asked: string[] = [];
  const f = (async (url: string | URL) => {
    const u = String(url);
    asked.push(u);
    const key = Object.keys(files).find((k) => u.endsWith(`/${k}`));
    if (!key) return new Response('not found', { status: 404 });
    return new Response(new Uint8Array(Buffer.from(files[key]!)), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetch: f, asked };
}

// ---------------------------------------------------------------- which archive, where

test('ghAsset: the official archive for macOS, Linux and Windows on x64 and arm64; none elsewhere', () => {
  assert.deepEqual(
    ['darwin', 'linux', 'win32'].flatMap((p) => ['x64', 'arm64'].map((a) => mt.ghAsset(p as NodeJS.Platform, a)!.name)),
    ['gh_2.107.0_macOS_amd64.zip', 'gh_2.107.0_macOS_arm64.zip', 'gh_2.107.0_linux_amd64.tar.gz', 'gh_2.107.0_linux_arm64.tar.gz', 'gh_2.107.0_windows_amd64.zip', 'gh_2.107.0_windows_arm64.zip'],
  );
  assert.equal(mt.ghAsset('win32', 'x64')!.exe, 'gh.exe');
  assert.equal(mt.ghAsset('linux', 'ia32'), null);
  assert.equal(mt.ghAsset('freebsd', 'x64'), null);
  // Every archive Kriya may download has its SHA-256 pinned (64 hex characters).
  for (const p of ['darwin', 'linux', 'win32'] as const) for (const a of ['x64', 'arm64']) assert.match(mt.GH_SHA256[mt.ghAsset(p, a)!.name] ?? '', /^[0-9a-f]{64}$/);
});

test('ghBin: standard install folders, then Kriya’s managed bin folder, ~/.local/bin and the PATH (POSIX and Windows)', () => {
  const env = { HOME: '/Users/ana', KRIYA_DIR: '/Users/ana/Kriya', PATH: '/usr/bin:/somewhere/bin' } as NodeJS.ProcessEnv;
  const only = (...files: string[]) => (p: string) => files.includes(p);
  assert.equal(acct.ghBin('darwin', env, only('/opt/homebrew/bin/gh', '/Users/ana/Kriya/bin/gh')), '/opt/homebrew/bin/gh');
  assert.equal(acct.ghBin('darwin', env, only('/usr/local/bin/gh')), '/usr/local/bin/gh');
  assert.equal(acct.ghBin('darwin', env, only('/Users/ana/Kriya/bin/gh', '/Users/ana/.local/bin/gh')), '/Users/ana/Kriya/bin/gh');
  assert.equal(acct.ghBin('linux', env, only('/Users/ana/.local/bin/gh')), '/Users/ana/.local/bin/gh');
  assert.equal(acct.ghBin('linux', env, only('/somewhere/bin/gh')), '/somewhere/bin/gh');
  assert.equal(acct.ghBin('linux', env, only()), null);
  const wenv = { USERPROFILE: 'C:\\Users\\ana', ProgramFiles: 'C:\\Program Files', PATH: 'C:\\Windows\\System32' } as NodeJS.ProcessEnv;
  assert.equal(acct.ghBin('win32', wenv, only('C:\\Program Files\\GitHub CLI\\gh.exe')), 'C:\\Program Files\\GitHub CLI\\gh.exe');
  assert.equal(acct.ghBin('win32', wenv, only('C:\\Users\\ana\\Kriya\\bin\\gh.exe')), 'C:\\Users\\ana\\Kriya\\bin\\gh.exe');
  assert.equal(acct.ghBin('win32', wenv, only()), null);
  assert.equal(mt.managedGhPath({ USERPROFILE: 'C:\\Users\\ana' } as NodeJS.ProcessEnv, 'win32'), 'C:\\Users\\ana\\Kriya\\bin\\gh.exe');
  assert.equal(mt.managedGhPath({ HOME: '/home/ana' } as NodeJS.ProcessEnv, 'linux'), '/home/ana/Kriya/bin/gh');
});

test('ghBin with the server and the sessions split (the container): only root-owned system folders, never the managed or user folders', () => {
  process.env.UPA_SESSION_USER = 'someone-else-for-test';
  try {
    const env = { HOME: '/home/ana', PATH: '/home/ana/bin' } as NodeJS.ProcessEnv;
    assert.equal(acct.ghBin('linux', env, (p) => p === '/home/ana/Kriya/bin/gh' || p === '/home/ana/bin/gh' || p === '/home/ana/.local/bin/gh'), null);
    assert.equal(acct.canInstallGh({ KRIYA_RUNTIME: 'native' } as NodeJS.ProcessEnv), false);
  } finally {
    delete process.env.UPA_SESSION_USER;
  }
});

test('canInstallGh: Kriya Native (or KRIYA_GH_AUTO_INSTALL=1); never when KRIYA_GH_BIN names one or it is switched off', () => {
  assert.equal(acct.canInstallGh({ KRIYA_RUNTIME: 'native' } as NodeJS.ProcessEnv), true);
  assert.equal(acct.canInstallGh({} as NodeJS.ProcessEnv), false);
  assert.equal(acct.canInstallGh({ KRIYA_GH_AUTO_INSTALL: '1' } as NodeJS.ProcessEnv), true);
  assert.equal(acct.canInstallGh({ KRIYA_RUNTIME: 'native', KRIYA_GH_AUTO_INSTALL: '0' } as NodeJS.ProcessEnv), false);
  assert.equal(acct.canInstallGh({ KRIYA_RUNTIME: 'native', KRIYA_GH_BIN: '/x/gh' } as NodeJS.ProcessEnv), false);
});

// ---------------------------------------------------------------- archives

test('tarGzEntry and zipEntry take the one gh program out (ustar, GNU long names, pax paths, stored and deflated zips)', () => {
  const tgz = tarGz([
    { name: 'gh_1_linux_arm64/LICENSE', data: Buffer.from('MIT') },
    { name: 'gh_1_linux_arm64/bin/gh', data: GH_PROGRAM },
  ]);
  assert.deepEqual(mt.tarGzEntry(tgz, /(^|\/)bin\/gh$/), GH_PROGRAM);
  assert.equal(mt.tarGzEntry(tgz, /(^|\/)bin\/nope$/), null);
  const long = 'gh_1_linux_arm64/' + 'x'.repeat(120) + '/bin/gh';
  const gnu = tarGz([{ name: '././@LongLink', data: Buffer.from(long + '\0'), type: 'L' }, { name: 'trunc', data: GH_PROGRAM }]);
  assert.deepEqual(mt.tarGzEntry(gnu, /(^|\/)bin\/gh$/), GH_PROGRAM);
  const rec = ` path=${long}\n`;
  const paxRec = `${rec.length + String(rec.length + 2).length}${rec}`;
  const pax = tarGz([{ name: 'PaxHeader', data: Buffer.from(paxRec), type: 'x' }, { name: 'trunc', data: GH_PROGRAM }]);
  assert.deepEqual(mt.tarGzEntry(pax, /(^|\/)bin\/gh$/), GH_PROGRAM);
  const z = zip([{ name: 'LICENSE', data: Buffer.from('MIT') }, { name: 'bin/gh.exe', data: GH_PROGRAM }]);
  assert.deepEqual(mt.zipEntry(z, /(^|\/)bin\/gh\.exe$/), GH_PROGRAM);
  const zs = zip([{ name: 'gh_1_macOS_arm64/bin/gh', data: GH_PROGRAM, store: true }]);
  assert.deepEqual(mt.zipEntry(zs, /(^|\/)bin\/gh$/), GH_PROGRAM);
  assert.throws(() => mt.zipEntry(Buffer.from('not a zip at all, definitely not'), /gh/), /valid archive/);
});

test('parseChecksums reads the release’s checksums file', () => {
  const m = mt.parseChecksums(`${'a'.repeat(64)}  gh_1_linux_amd64.tar.gz\n${'B'.repeat(64)}  gh_1_macOS_arm64.zip\nnoise\n`);
  assert.equal(m.get('gh_1_linux_amd64.tar.gz'), 'a'.repeat(64));
  assert.equal(m.get('gh_1_macOS_arm64.zip'), 'b'.repeat(64));
  assert.equal(m.size, 2);
});

// ---------------------------------------------------------------- installGh: verified, atomic, 0755

const VERSION = '1.2.3';
function release(platform: NodeJS.Platform, arch: string, program = GH_PROGRAM) {
  const a = mt.ghAsset(platform, arch, VERSION)!;
  const dir = a.name.replace(/\.(zip|tar\.gz)$/, '');
  const archive = a.kind === 'zip' ? zip([{ name: `${dir}/LICENSE`, data: Buffer.from('MIT') }, { name: `${dir}/bin/${a.exe}`, data: program }]) : tarGz([{ name: `${dir}/LICENSE`, data: Buffer.from('MIT') }, { name: `${dir}/bin/gh`, data: program }]);
  const hash = mt.sha256(archive);
  return { asset: a, archive, hash, sums: `${hash}  ${a.name}\n${'0'.repeat(64)}  gh_${VERSION}_other.zip\n` };
}

for (const [platform, arch] of [['linux', 'arm64'], ['linux', 'x64'], ['darwin', 'arm64'], ['darwin', 'x64']] as const) {
  test(`installGh (${platform} ${arch}): checksum matches pin and checksums.txt → gh in the managed bin folder, 0755, atomically`, async () => {
    const dir = tmpDir('gh-managed-');
    const r = release(platform, arch);
    const rel = fakeReleases({ [`gh_${VERSION}_checksums.txt`]: r.sums, [r.asset.name]: r.archive });
    const bin = await mt.installGh({ platform, arch, env: { KRIYA_GH_DIR: dir } as NodeJS.ProcessEnv, fetchImpl: rel.fetch, version: VERSION, pins: { [r.asset.name]: r.hash } });
    assert.equal(bin, path.join(dir, 'gh'));
    assert.deepEqual(fs.readFileSync(bin), GH_PROGRAM);
    if (process.platform !== 'win32') assert.equal(fs.statSync(bin).mode & 0o777, 0o755);
    assert.deepEqual(fs.readdirSync(dir), ['gh'], 'no temporary file left behind');
    assert.ok(rel.asked.every((u) => u.startsWith(`https://github.com/cli/cli/releases/download/v${VERSION}/`)), rel.asked.join(' '));
    assert.ok(rel.asked.some((u) => u.endsWith(`/gh_${VERSION}_checksums.txt`)));
  });
}

test('installGh (win32 x64): gh.exe from the Windows zip', async () => {
  const dir = tmpDir('gh-managed-win-');
  const r = release('win32', 'x64');
  const rel = fakeReleases({ [`gh_${VERSION}_checksums.txt`]: r.sums, [r.asset.name]: r.archive });
  // The Windows archive layout and name; written to a folder of this machine's (dest).
  assert.equal(mt.managedGhPath({ KRIYA_GH_DIR: 'C:\\K\\bin' } as NodeJS.ProcessEnv, 'win32'), 'C:\\K\\bin\\gh.exe');
  const bin = await mt.installGh({ platform: 'win32', arch: 'x64', env: {} as NodeJS.ProcessEnv, dest: path.join(dir, 'gh.exe'), fetchImpl: rel.fetch, version: VERSION, pins: { [r.asset.name]: r.hash } });
  assert.match(bin, /gh\.exe$/);
  assert.deepEqual(fs.readFileSync(bin), GH_PROGRAM);
});

test('installGh refuses a tampered archive, a checksums file that disagrees with the pin, and an unpinned asset: nothing written', async () => {
  const r = release('linux', 'x64');
  const tampered = Buffer.from(r.archive);
  tampered[tampered.length - 30] ^= 0xff;
  const dirA = tmpDir('gh-tamper-');
  await assert.rejects(
    mt.installGh({ platform: 'linux', arch: 'x64', env: { KRIYA_GH_DIR: dirA } as NodeJS.ProcessEnv, fetchImpl: fakeReleases({ [`gh_${VERSION}_checksums.txt`]: r.sums, [r.asset.name]: tampered }).fetch, version: VERSION, pins: { [r.asset.name]: r.hash } }),
    /didn’t match its checksum/,
  );
  assert.deepEqual(fs.readdirSync(dirA), []);
  // An attacker who controls the download and its checksums file still doesn't match the pin compiled into Kriya.
  const evil = release('linux', 'x64', Buffer.from('#!/bin/sh\necho evil\n'));
  const dirB = tmpDir('gh-tamper2-');
  await assert.rejects(
    mt.installGh({ platform: 'linux', arch: 'x64', env: { KRIYA_GH_DIR: dirB } as NodeJS.ProcessEnv, fetchImpl: fakeReleases({ [`gh_${VERSION}_checksums.txt`]: evil.sums, [r.asset.name]: evil.archive }).fetch, version: VERSION, pins: { [r.asset.name]: r.hash } }),
    /published checksum doesn’t match/,
  );
  assert.equal(fs.existsSync(path.join(dirB, 'gh')), false);
  await assert.rejects(mt.installGh({ platform: 'linux', arch: 'x64', env: { KRIYA_GH_DIR: dirB } as NodeJS.ProcessEnv, fetchImpl: fakeReleases({}).fetch, version: VERSION, pins: {} }), /No checksum is pinned/);
  await assert.rejects(mt.installGh({ platform: 'linux', arch: 'x64', env: { KRIYA_GH_DIR: dirB } as NodeJS.ProcessEnv, fetchImpl: fakeReleases({}).fetch, version: VERSION, pins: { [r.asset.name]: r.hash } }), /HTTP 404/);
  await assert.rejects(mt.installGh({ platform: 'linux', arch: 'ia32', env: { KRIYA_GH_DIR: dirB } as NodeJS.ProcessEnv, fetchImpl: fakeReleases({}).fetch }), /can’t install GitHub CLI for this computer/);
});

// ---------------------------------------------------------------- the PATH the workers and git inherit

test('prependPath: first on the PATH once (POSIX), and on Windows’ Path case-insensitively', () => {
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
  assert.equal(mt.prependPath('/k/bin', env, 'linux'), true);
  assert.equal(env.PATH, '/k/bin:/usr/bin:/bin');
  assert.equal(mt.prependPath('/k/bin/', env, 'linux'), false);
  const w: NodeJS.ProcessEnv = { Path: 'C:\\Windows' };
  assert.equal(mt.prependPath('C:\\Users\\a\\Kriya\\bin', w, 'win32'), true);
  assert.equal(w.Path, 'C:\\Users\\a\\Kriya\\bin;C:\\Windows');
  assert.equal(mt.prependPath('c:\\users\\a\\kriya\\bin\\', w, 'win32'), false);
});

test('ensureGh: no gh → "Preparing GitHub sign-in…" while it installs, then the managed folder is on the PATH workers and git inherit', async () => {
  process.env.KRIYA_RUNTIME = 'native';
  const one = path.join(ROOT, 'one');
  fs.mkdirSync(one, { recursive: true });
  acct.init({ read: () => null, write: () => {}, remove: () => {}, ghDir: path.join(one, 'gh') });
  const managed = mt.managedGhPath();
  assert.equal(path.dirname(managed), path.join(KDIR, 'bin'));
  let release!: () => void;
  let installs = 0;
  const install = async () => {
    installs++;
    await new Promise<void>((r) => (release = r));
    fs.mkdirSync(path.dirname(managed), { recursive: true });
    fs.writeFileSync(managed, GH_PROGRAM, { mode: 0o755 });
    return managed;
  };
  const a = acct.ensureGh({ install, find: () => null });
  const b = acct.ensureGh({ install, find: () => null });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(acct.view().preparing, true, 'the card says Preparing GitHub sign-in… meanwhile');
  release();
  assert.equal(await a, managed);
  assert.equal(await b, managed);
  assert.equal(installs, 1, 'two clicks: one download');
  assert.equal(acct.view().preparing, undefined);
  const first = (process.env.PATH ?? '').split(path.delimiter)[0];
  assert.equal(first, path.join(KDIR, 'bin'));
  assert.equal(scrubbedEnv().PATH?.split(path.delimiter)[0], path.join(KDIR, 'bin'), 'the sessions’ (workers’, git’s) env carries it');
  // A failed download is a plain message on the card, with "on this computer", never "on this server".
  await assert.rejects(acct.ensureGh({ find: () => null, install: async () => Promise.reject(new mt.ToolInstallError('GitHub couldn’t be reached from this computer: check its internet connection and try again')) }), (e: Error) => e instanceof acct.GithubError && /this computer/.test(e.message));
  // Not allowed to install: the plain "isn't installed … on this computer".
  delete process.env.KRIYA_RUNTIME;
  await assert.rejects(acct.ensureGh({ find: () => null, install }), /isn’t installed where Kriya can use it on this computer/);
});

test('real gh: the pinned release for this machine installs and runs (KRIYA_TEST_NET=1 only)', { skip: process.env.KRIYA_TEST_NET !== '1' }, async () => {
  const dir = tmpDir('gh-real-');
  const bin = await mt.installGh({ env: { KRIYA_GH_DIR: dir } as NodeJS.ProcessEnv });
  const { execFileSync } = await import('node:child_process');
  assert.match(execFileSync(bin, ['--version'], { encoding: 'utf8' }), new RegExp(`gh version ${mt.GH_VERSION.replace(/\./g, '\\.')}`));
});
