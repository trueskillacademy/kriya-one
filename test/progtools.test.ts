import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-TOOLS1 · Programming tools for non-developer laptops:
//   1. Bundled Node.js (node, npm, npx) on PATH without shadowing a user's newer/equal node; npm cache & global prefix
//      inside Kriya's own folder.
//   2. Python on demand via uv (checksum-verified, latest stable standalone CPython into Kriya's folder, NAT-PROG1
//      progress, shims on PATH, removable from Settings).
//   3. Git: macOS Command Line Tools detection with zero silent /usr/bin/git trigger + one-time offer; Windows
//      checksum-verified portable MinGit into Kriya's folder + removable.
//   4. Not bundled (Swift/Xcode, Java, compilers): plain explanation + official installer links, zero macOS stub triggers.
//   5. Prompt awareness one-liner + inventory view.

const ROOT = tmpDir('kriya-progtools-');
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const mt = await import('../server/managedtools.ts');
const rt = await import('../server/runtime.ts');
const pt = await import('../server/progtools.ts');
const { downloads } = await import('../server/downloads.ts');

// ---------------------------------------------------------------- test archive helpers

function tarHeader(name: string, size: number, type = '0', linkname = '', mode = '0000755'): Buffer {
  const h = Buffer.alloc(512);
  h.write(name.slice(0, 100), 0);
  h.write(`${mode}\0`, 100);
  h.write('0000000\0', 108);
  h.write('0000000\0', 116);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124);
  h.write('00000000000\0', 136);
  h.write(type, 156);
  if (linkname) h.write(linkname.slice(0, 100), 157);
  h.write('ustar\0', 257);
  h.write('00', 263);
  h.write('        ', 148);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}
const pad512 = (b: Buffer) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
function makeTarGz(files: { name: string; data?: Buffer; type?: string; linkname?: string; mode?: string }[]): Buffer {
  const parts: Buffer[] = [];
  for (const f of files) {
    const data = f.data ?? Buffer.alloc(0);
    parts.push(tarHeader(f.name, data.length, f.type ?? '0', f.linkname ?? '', f.mode ?? '0000755'));
    if (data.length) parts.push(pad512(data));
  }
  parts.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(parts));
}
function makeZip(files: { name: string; data: Buffer; store?: boolean }[]): Buffer {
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

function fakeFetch(files: Record<string, Buffer | string>) {
  const asked: string[] = [];
  const fn = (async (url: string | URL) => {
    const u = String(url);
    asked.push(u);
    const key = Object.keys(files).find((k) => u.endsWith(`/${k}`));
    if (!key) return new Response('not found', { status: 404 });
    const body = Buffer.from(files[key]!);
    return new Response(new Uint8Array(body), { status: 200, headers: { 'content-length': String(body.length) } });
  }) as unknown as typeof fetch;
  return { fetch: fn, asked };
}

// ---------------------------------------------------------------- 1. Kriya tool folders & Node precedence

test('runtime tool paths live inside Kriya base folder across Linux, macOS and Windows', () => {
  const lEnv = { HOME: '/home/ana', KRIYA_DIR: '/home/ana/Kriya' } as NodeJS.ProcessEnv;
  assert.equal(rt.kriyaToolsDir(lEnv, 'linux'), '/home/ana/Kriya/tools');
  assert.equal(rt.kriyaNpmCacheDir(lEnv, 'linux'), '/home/ana/Kriya/tools/npm-cache');
  assert.equal(rt.kriyaNpmPrefixDir(lEnv, 'linux'), '/home/ana/Kriya/tools/npm-global');
  assert.equal(rt.kriyaPythonDir(lEnv, 'linux'), '/home/ana/Kriya/tools/python');
  assert.equal(rt.kriyaMinGitDir(lEnv, 'linux'), '/home/ana/Kriya/tools/mingit');

  const wEnv = { USERPROFILE: 'C:\\Users\\ana' } as NodeJS.ProcessEnv;
  assert.equal(rt.kriyaToolsDir(wEnv, 'win32'), 'C:\\Users\\ana\\Kriya\\tools');
  assert.equal(rt.kriyaNpmCacheDir(wEnv, 'win32'), 'C:\\Users\\ana\\Kriya\\tools\\npm-cache');
  assert.equal(rt.kriyaNpmPrefixDir(wEnv, 'win32'), 'C:\\Users\\ana\\Kriya\\tools\\npm-global');
  assert.equal(rt.kriyaPythonDir(wEnv, 'win32'), 'C:\\Users\\ana\\Kriya\\tools\\python');
  assert.equal(rt.kriyaMinGitDir(wEnv, 'win32'), 'C:\\Users\\ana\\Kriya\\tools\\mingit');
});

test('Presence-decides precedence (Node, Python, Git independently): system presence wins regardless of version; bundled exposed only when absent', () => {
  assert.equal(pt.compareSemver('25.1.0', '24.24.0') > 0, true);
  assert.equal(pt.compareSemver('24.24.0', '24.24.0'), 0);
  assert.equal(pt.compareSemver('22.24.0', '24.24.0') < 0, true);

  const bundledNodeDir = '/opt/kriya/node/bin';
  const bundledToolsDir = '/opt/kriya/vendor/progtools';
  const bundledPyDir = `${bundledToolsDir}/python/bin`;
  const bundledUvDir = `${bundledToolsDir}/uv/bin`;
  const bundledGitDir = `${bundledToolsDir}/git/shim`;
  const userDir = '/usr/local/bin';
  const baseEnv = { HOME: '/home/ana', KRIYA_DIR: '/home/ana/Kriya', PATH: `${userDir}:/usr/bin:/bin` } as NodeJS.ProcessEnv;
  const allBundledFiles = new Set([
    `${bundledPyDir}/python3`,
    `${bundledUvDir}/uv`,
    `${bundledGitDir}/git`,
    `${bundledToolsDir}/git/bin/git`,
  ]);

  // Case A: fresh laptop (no user node, python, or git) -> ALL THREE bundled copies placed before /usr/bin
  const freshEnv = pt.buildToolsEnv({
    env: baseEnv,
    platform: 'linux',
    bundledNodeDir,
    bundledNodeVersion: '24.24.0',
    bundledToolsDir,
    findUserNode: () => null,
    exists: (p) => allBundledFiles.has(p),
  });
  const partsA = freshEnv.PATH.split(':');
  assert.ok(partsA.includes(bundledNodeDir), 'bundled node on PATH');
  assert.ok(partsA.includes(bundledPyDir), 'bundled python on PATH');
  assert.ok(partsA.includes(bundledUvDir), 'bundled uv on PATH');
  assert.ok(partsA.includes(bundledGitDir), 'bundled git on PATH');
  assert.ok(partsA.indexOf(bundledNodeDir) < partsA.indexOf('/usr/bin'), 'bundled node before /usr/bin');
  assert.ok(partsA.indexOf(bundledPyDir) < partsA.indexOf('/usr/bin'), 'bundled python before /usr/bin');
  assert.ok(partsA.indexOf(bundledGitDir) < partsA.indexOf('/usr/bin'), 'bundled git before /usr/bin');
  assert.equal(freshEnv.NPM_CONFIG_CACHE, '/home/ana/Kriya/tools/npm-cache');
  assert.equal(freshEnv.npm_config_cache, '/home/ana/Kriya/tools/npm-cache');
  assert.equal(freshEnv.NPM_CONFIG_PREFIX, '/home/ana/Kriya/tools/npm-global');
  assert.equal(freshEnv.npm_config_prefix, '/home/ana/Kriya/tools/npm-global');
  assert.equal(freshEnv.NPM_CONFIG_UPDATE_NOTIFIER, 'false');

  // Case B: developer has OLDER user node (18.19.0 < 24.24.0) -> presence decides! Bundled Node NOT on PATH at all!
  const olderUser = pt.buildToolsEnv({
    env: { ...baseEnv, PATH: `${bundledNodeDir}:${userDir}:/usr/bin:/bin` },
    platform: 'linux',
    bundledNodeDir,
    bundledNodeVersion: '24.24.0',
    bundledToolsDir,
    findUserNode: () => ({ path: `${userDir}/node`, version: '18.19.0' }),
    exists: (p) => allBundledFiles.has(p),
  });
  const partsB = olderUser.PATH.split(':');
  assert.equal(partsB.includes(bundledNodeDir), false, `bundled node must NOT be on PATH when user node exists: ${olderUser.PATH}`);
  assert.ok(partsB.includes(bundledPyDir), 'python still bundled independently when absent');
  assert.ok(partsB.includes(bundledGitDir), 'git still bundled independently when absent');

  const nodeDetSys = pt.detectNode({
    env: baseEnv,
    platform: 'linux',
    bundledNodeDir,
    bundledNodeVersion: '24.24.0',
    findUserNode: () => ({ path: `${userDir}/node`, version: '18.19.0' }),
  });
  assert.equal(nodeDetSys.source, 'system');
  assert.equal(nodeDetSys.version, '18.19.0');
  assert.match(nodeDetSys.sourceLabel, /Using your system’s Node\.js/);

  // Case C: user has system python3 & system git, NO node -> ONLY bundled Node is exposed!
  const mixedEnv = pt.buildToolsEnv({
    env: { ...baseEnv, PATH: `${bundledPyDir}:${bundledUvDir}:${bundledGitDir}:/usr/bin:/bin` },
    platform: 'linux',
    bundledNodeDir,
    bundledNodeVersion: '24.24.0',
    bundledToolsDir,
    findUserNode: () => null,
    exists: (p) => allBundledFiles.has(p) || p === '/usr/bin/python3' || p === '/usr/bin/git',
  });
  const partsC = mixedEnv.PATH.split(':');
  assert.ok(partsC.includes(bundledNodeDir), 'bundled node exposed when user has none');
  assert.equal(partsC.includes(bundledPyDir), false, 'bundled python NOT on PATH when system python3 exists');
  assert.equal(partsC.includes(bundledUvDir), false, 'bundled uv NOT on PATH when system python3 exists');
  assert.equal(partsC.includes(bundledGitDir), false, 'bundled git NOT on PATH when system git exists');

  const pyDetSys = pt.detectPython({
    env: baseEnv,
    platform: 'linux',
    bundledToolsDir,
    exists: (p) => allBundledFiles.has(p) || p === '/usr/bin/python3',
    probeVersion: () => '3.12.3',
  });
  assert.equal(pyDetSys.source, 'system');
  assert.match(pyDetSys.sourceLabel, /Using your system’s Python/);

  const pyDetBundled = pt.detectPython({
    env: baseEnv,
    platform: 'linux',
    bundledToolsDir,
    exists: (p) => allBundledFiles.has(p),
    probeVersion: () => '3.13.18',
  });
  assert.equal(pyDetBundled.source, 'bundled');
  assert.equal(pyDetBundled.removable, false);
  assert.match(pyDetBundled.sourceLabel, /Using Kriya’s bundled Python/);
  assert.deepEqual(pyDetBundled.commands, ['python3', 'python', 'uv']);

  // Case D: Windows paths with semicolon delimiter and bundled MinGit + bundled Python/uv when user has none
  const winTools = 'C:\\KriyaApp\\app\\vendor\\progtools';
  const winBundledFiles = new Set([
    `${winTools}\\python\\python.exe`,
    `${winTools}\\uv\\bin\\uv.exe`,
    `${winTools}\\git\\cmd\\git.exe`,
  ]);
  const winEnv = pt.buildToolsEnv({
    env: { USERPROFILE: 'C:\\Users\\ana', PATH: 'C:\\Windows\\System32' } as NodeJS.ProcessEnv,
    platform: 'win32',
    bundledNodeDir: 'C:\\KriyaApp\\runtime\\node',
    bundledNodeVersion: '24.24.0',
    bundledToolsDir: winTools,
    findUserNode: () => null,
    exists: (p) => winBundledFiles.has(p),
  });
  const partsW = winEnv.PATH.split(';');
  assert.ok(partsW.includes('C:\\KriyaApp\\runtime\\node'));
  assert.ok(partsW.includes(`${winTools}\\python`));
  assert.ok(partsW.includes(`${winTools}\\uv\\bin`));
  assert.ok(partsW.includes(`${winTools}\\git\\cmd`));
  assert.equal(winEnv.NPM_CONFIG_CACHE, 'C:\\Users\\ana\\Kriya\\tools\\npm-cache');
  assert.equal(winEnv.NPM_CONFIG_PREFIX, 'C:\\Users\\ana\\Kriya\\tools\\npm-global');
});

// ---------------------------------------------------------------- 2. uv + Python on demand

test('uvAsset covers all 6 OS/CPU targets and every asset has a 64-hex pinned SHA-256', () => {
  const names = (['darwin', 'linux', 'win32'] as const).flatMap((p) =>
    ['x64', 'arm64'].map((a) => {
      const asset = pt.uvAsset(p, a);
      assert.ok(asset, `uvAsset(${p}, ${a})`);
      assert.match(pt.UV_SHA256[asset.name] ?? '', /^[0-9a-f]{64}$/, `pinned sha256 for ${asset.name}`);
      return asset.name;
    }),
  );
  assert.deepEqual(names, [
    'uv-x86_64-apple-darwin.tar.gz',
    'uv-aarch64-apple-darwin.tar.gz',
    'uv-x86_64-unknown-linux-gnu.tar.gz',
    'uv-aarch64-unknown-linux-gnu.tar.gz',
    'uv-x86_64-pc-windows-msvc.zip',
    'uv-aarch64-pc-windows-msvc.zip',
  ]);
  assert.equal(pt.uvAsset('linux', 'ia32'), null);
  assert.equal(pt.uvAsset('freebsd', 'x64'), null);
});

test('installPython: checksum-verified uv + uv python install into Kriya folder, shims on PATH, progress tracked, removable', async () => {
  downloads.clear();
  const kDir = path.join(ROOT, 'py-kriya');
  const env = { HOME: path.join(ROOT, 'py-home'), KRIYA_DIR: kDir, PATH: '/usr/bin:/bin' } as NodeJS.ProcessEnv;
  const asset = pt.uvAsset('linux', 'arm64', '0.99.0')!;
  const uvProgram = Buffer.from('#!/bin/sh\necho "uv 0.99.0"\n');
  const archive = makeTarGz([{ name: 'uv-aarch64-unknown-linux-gnu/uv', data: uvProgram }]);
  const hash = mt.sha256(archive);
  const rel = fakeFetch({
    [`${asset.name}.sha256`]: `${hash}  ${asset.name}\n`,
    [asset.name]: archive,
  });

  const pyBin = path.join(kDir, 'tools', 'python', 'cpython-3.13.3-linux-aarch64-gnu', 'bin', 'python3');
  const uvCalls: { args: string[]; installDir?: string }[] = [];
  const res = await pt.installPython({
    platform: 'linux',
    arch: 'arm64',
    env,
    fetchImpl: rel.fetch,
    uvVersion: '0.99.0',
    uvPins: { [asset.name]: hash },
    runUv: async (uvPath, args, uvEnv) => {
      uvCalls.push({ args: [uvPath, ...args], installDir: uvEnv.UV_PYTHON_INSTALL_DIR });
      if (args[0] === 'python' && args[1] === 'install') {
        fs.mkdirSync(path.dirname(pyBin), { recursive: true });
        fs.writeFileSync(pyBin, '#!/bin/sh\necho "Python 3.13.3"\n', { mode: 0o755 });
        return { stdout: 'Installed Python 3.13.3\n', stderr: '' };
      }
      if (args[0] === 'python' && args[1] === 'find') {
        assert.equal(args.includes('--install-dir'), false, 'uv python find rejects --install-dir and reads UV_PYTHON_INSTALL_DIR');
        assert.equal(uvEnv.UV_PYTHON_INSTALL_DIR, path.join(kDir, 'tools', 'python'));
        return { stdout: `${pyBin}\n`, stderr: '' };
      }
      return { stdout: '', stderr: '' };
    },
    probeVersion: (bin) => (bin === pyBin || bin.endsWith('/python3') ? '3.13.3' : '0.99.0'),
  });

  assert.equal(res.version, '3.13.3');
  assert.equal(res.uvVersion, '0.99.0');
  assert.ok(fs.existsSync(path.join(kDir, 'bin', 'uv')), 'uv written to Kriya bin');
  assert.ok(fs.existsSync(path.join(kDir, 'bin', 'python3')), 'python3 shim in Kriya bin');
  assert.ok(fs.existsSync(path.join(kDir, 'bin', 'python')), 'python shim in Kriya bin');
  assert.equal(uvCalls.some((c) => c.args.includes('python') && c.args.includes('install') && c.args.includes(path.join(kDir, 'tools', 'python'))), true);
  assert.equal(downloads.get('tool:python')?.state, 'done', 'NAT-PROG1 download tracker marked done');

  // Detection reports Kriya-managed fallback Python (removable: true) when no system or bundled Python exists
  const detected = pt.detectPython({
    env: { ...env, PATH: '/nonexistent-dir' },
    platform: 'linux',
    bundledToolsDir: path.join(ROOT, 'no-bundled-here'),
    probeVersion: () => '3.13.3',
  });
  assert.equal(detected.state, 'ready');
  assert.equal(detected.source, 'kriya');
  assert.equal(detected.version, '3.13.3');
  assert.equal(detected.removable, true);

  // Removal deletes Kriya's python dir + shims + uv cleanly
  pt.removePython({ env, platform: 'linux' });
  assert.equal(fs.existsSync(path.join(kDir, 'tools', 'python')), false);
  assert.equal(fs.existsSync(path.join(kDir, 'bin', 'python3')), false);
  assert.equal(fs.existsSync(path.join(kDir, 'bin', 'python')), false);
  assert.equal(fs.existsSync(path.join(kDir, 'bin', 'uv')), false);
});

test('installUv refuses tampered archive or mismatched sidecar checksum and writes nothing', async () => {
  downloads.clear();
  const kDir = path.join(ROOT, 'uv-tamper');
  const env = { HOME: ROOT, KRIYA_DIR: kDir } as NodeJS.ProcessEnv;
  const asset = pt.uvAsset('darwin', 'arm64', '0.99.0')!;
  const archive = makeTarGz([{ name: 'uv-aarch64-apple-darwin/uv', data: Buffer.from('#!/bin/sh\necho ok\n') }]);
  const hash = mt.sha256(archive);
  const tampered = Buffer.from(archive);
  tampered[tampered.length - 10] ^= 0xff;

  await assert.rejects(
    pt.installUv({
      platform: 'darwin',
      arch: 'arm64',
      env,
      uvVersion: '0.99.0',
      uvPins: { [asset.name]: hash },
      fetchImpl: fakeFetch({ [`${asset.name}.sha256`]: `${hash}  ${asset.name}\n`, [asset.name]: tampered }).fetch,
    }),
    /checksum/i,
  );
  assert.equal(fs.existsSync(path.join(kDir, 'bin', 'uv')), false);

  await assert.rejects(
    pt.installUv({
      platform: 'darwin',
      arch: 'arm64',
      env,
      uvVersion: '0.99.0',
      uvPins: { [asset.name]: hash },
      fetchImpl: fakeFetch({ [`${asset.name}.sha256`]: `${'0'.repeat(64)}  ${asset.name}\n`, [asset.name]: archive }).fetch,
    }),
    /checksum/i,
  );
  assert.equal(fs.existsSync(path.join(kDir, 'bin', 'uv')), false);
});

// ---------------------------------------------------------------- 3. Git (macOS CLT safe detection & Windows MinGit)

test('macOS git & python detection NEVER runs /usr/bin/git or /usr/bin/python3 shims when Command Line Tools are absent', () => {
  const kDir = path.join(ROOT, 'mac-noclt');
  const env = { HOME: path.join(ROOT, 'mac-home'), KRIYA_DIR: kDir, PATH: '/usr/bin:/bin' } as NodeJS.ProcessEnv;
  const executed: string[] = [];

  const gitRes = pt.detectGit({
    platform: 'darwin',
    env,
    exists: (p) => p === '/usr/bin/git',
    xcodeSelectPath: () => null, // CLT NOT installed
    probeVersion: (bin) => {
      executed.push(bin);
      return '2.39.0';
    },
  });
  assert.equal(executed.length, 0, 'must never execute /usr/bin/git shim on macOS without CLT');
  assert.equal(gitRes.state, 'missing');
  assert.equal(gitRes.installKind, 'portable-git');
  assert.match(gitRes.installSizeLabel ?? '', /MB/);
  assert.match(gitRes.installHint ?? '', /portable Git/i);
  assert.doesNotMatch(gitRes.installHint ?? '', /1 GB/);

  // Same guarantee for macOS /usr/bin/python3 stub!
  const pyRes = pt.detectPython({
    platform: 'darwin',
    env,
    exists: (p) => p === '/usr/bin/python3',
    xcodeSelectPath: () => null,
    probeVersion: (bin) => {
      executed.push(bin);
      return '3.9.6';
    },
  });
  assert.equal(pyRes.state, 'missing');
  assert.equal(executed.length, 0, 'must never execute /usr/bin/python3 shim on macOS without CLT');

  // With CLT present, /usr/bin/git IS detected as ready (Apple Command Line Tools)
  const withClt = pt.detectGit({
    platform: 'darwin',
    env,
    exists: (p) => p === '/usr/bin/git' || p === '/Library/Developer/CommandLineTools/usr/bin/git',
    xcodeSelectPath: () => '/Library/Developer/CommandLineTools',
    probeVersion: () => '2.39.5 (Apple Git-154)',
  });
  assert.equal(withClt.state, 'ready');
  assert.equal(withClt.source, 'macos-clt');
  assert.equal(withClt.version, '2.39.5');
});

test('portable Git (dugite-native): pinned for macOS & Linux (arm64/x64), checksum-verified, symlink-safe, removable', async () => {
  downloads.clear();
  const names = (['darwin', 'linux'] as const).flatMap((p) =>
    ['arm64', 'x64'].map((a) => {
      const asset = pt.portableGitAsset(p, a);
      assert.ok(asset, `portableGitAsset(${p}, ${a})`);
      assert.match(pt.DUGITE_SHA256[asset.name] ?? '', /^[0-9a-f]{64}$/, `pinned sha256 for ${asset.name}`);
      return asset.name;
    }),
  );
  assert.equal(names.length, 4);
  assert.equal(pt.portableGitAsset('win32', 'x64'), null);
  assert.equal(pt.portableGitAsset('linux', 'ia32'), null);

  const kDir = path.join(ROOT, 'pg-kriya');
  const destDir = path.join(kDir, 'tools', 'git');
  const env = { HOME: path.join(ROOT, 'pg-home'), KRIYA_DIR: kDir, PATH: '/usr/bin:/bin' } as NodeJS.ProcessEnv;
  const asset = pt.portableGitAsset('linux', 'arm64', '2.99.0', 'abc1234')!;
  const archive = makeTarGz([
    { name: './bin/git', data: Buffer.from('#!/bin/sh\necho "git version 2.99.0"\n'), mode: '0000755' },
    { name: './libexec/git-core/git', data: Buffer.from('#!/bin/sh\necho ok\n'), mode: '0000755' },
    { name: './libexec/git-core/git-commit', type: '2', linkname: 'git' },
    { name: './share/git-core/templates/description', data: Buffer.from('Unnamed repo\n'), mode: '0000644' },
    { name: './etc/gitconfig', data: Buffer.from('[maintenance]\n  strategy = gc\n'), mode: '0000644' },
    { name: './ssl/cacert.pem', data: Buffer.from('# ca\n'), mode: '0000644' },
  ]);
  const hash = mt.sha256(archive);

  const installed = await pt.installPortableGit({
    platform: 'linux',
    arch: 'arm64',
    env,
    destDir,
    version: '2.99.0',
    build: 'abc1234',
    pins: { [asset.name]: hash },
    fetchImpl: fakeFetch({ [`${asset.name}.sha256`]: `${hash}\n`, [asset.name]: archive }).fetch,
    probeVersion: () => '2.99.0',
  });
  assert.equal(installed.version, '2.99.0');
  assert.equal(installed.gitExe, path.join(destDir, 'shim', 'git'));
  assert.ok(fs.existsSync(path.join(destDir, 'bin', 'git')), 'bin/git unpacked');
  assert.equal(fs.lstatSync(path.join(destDir, 'libexec', 'git-core', 'git-commit')).isSymbolicLink(), true, 'intra-tree symlink preserved');
  const shimBody = fs.readFileSync(path.join(destDir, 'shim', 'git'), 'utf8');
  assert.match(shimBody, /GIT_EXEC_PATH/);
  assert.match(shimBody, /GIT_TEMPLATE_DIR/);
  assert.match(shimBody, /GIT_SSL_CAINFO/);
  const sourceTxt = fs.readFileSync(path.join(destDir, 'SOURCE.txt'), 'utf8');
  assert.match(sourceTxt, /GPL-2\.0-only/);
  assert.match(sourceTxt, /github\.com\/git\/git/);
  assert.match(sourceTxt, /dugite-native/);
  assert.equal(downloads.get('tool:git')?.state, 'done');

  // Checksum mismatch (tampered archive) refused with nothing written
  const tampered = Buffer.from(archive);
  tampered[tampered.length - 12] ^= 0xff;
  const badDest = path.join(ROOT, 'pg-bad', 'git');
  await assert.rejects(
    pt.installPortableGit({
      platform: 'linux',
      arch: 'arm64',
      env,
      destDir: badDest,
      version: '2.99.0',
      build: 'abc1234',
      pins: { [asset.name]: hash },
      fetchImpl: fakeFetch({ [`${asset.name}.sha256`]: `${hash}\n`, [asset.name]: tampered }).fetch,
    }),
    /checksum/i,
  );
  assert.equal(fs.existsSync(badDest), false);

  // Sidecar checksum mismatch refused with nothing written
  await assert.rejects(
    pt.installPortableGit({
      platform: 'linux',
      arch: 'arm64',
      env,
      destDir: badDest,
      version: '2.99.0',
      build: 'abc1234',
      pins: { [asset.name]: hash },
      fetchImpl: fakeFetch({ [`${asset.name}.sha256`]: `${'f'.repeat(64)}\n`, [asset.name]: archive }).fetch,
    }),
    /checksum/i,
  );
  assert.equal(fs.existsSync(badDest), false);

  // Tar-slip & escaping symlink rejected before writing outside destDir
  const evilTar = makeTarGz([{ name: '../escape.txt', data: Buffer.from('nope') }]);
  const evilHash = mt.sha256(evilTar);
  await assert.rejects(
    pt.installPortableGit({
      platform: 'linux',
      arch: 'arm64',
      env,
      destDir: path.join(ROOT, 'pg-evil', 'git'),
      version: '2.99.0',
      build: 'abc1234',
      pins: { [asset.name]: evilHash },
      fetchImpl: fakeFetch({ [`${asset.name}.sha256`]: `${evilHash}\n`, [asset.name]: evilTar }).fetch,
    }),
    /escapes|invalid/i,
  );
  assert.equal(fs.existsSync(path.join(ROOT, 'pg-evil', 'escape.txt')), false);

  const evilLinkTar = makeTarGz([
    { name: './bin/git', data: Buffer.from('ok') },
    { name: './libexec/evil', type: '2', linkname: '../../../etc/passwd' },
  ]);
  const evilLinkHash = mt.sha256(evilLinkTar);
  await assert.rejects(
    pt.installPortableGit({
      platform: 'linux',
      arch: 'arm64',
      env,
      destDir: path.join(ROOT, 'pg-evillink', 'git'),
      version: '2.99.0',
      build: 'abc1234',
      pins: { [asset.name]: evilLinkHash },
      fetchImpl: fakeFetch({ [`${asset.name}.sha256`]: `${evilLinkHash}\n`, [asset.name]: evilLinkTar }).fetch,
    }),
    /symlink|escapes/i,
  );

  // Removable cleanly
  pt.removePortableGit({ env, platform: 'linux', destDir });
  assert.equal(fs.existsSync(destDir), false);
});

test('Git precedence: prefers Homebrew / Apple CLT / system Git (omitting bundled Git from PATH); puts bundled Git before /usr/bin on macOS without CLT', () => {
  const kDir = '/Users/ana/Kriya';
  const bundledToolsDir = '/Applications/Kriya One.app/Contents/Resources/kriya/vendor/progtools';
  const shimDir = `${bundledToolsDir}/git/shim`;
  const shimExe = `${shimDir}/git`;
  const realBin = `${bundledToolsDir}/git/bin/git`;
  const baseEnv = { HOME: '/Users/ana', KRIYA_DIR: kDir, PATH: '/usr/local/bin:/usr/bin:/bin' } as NodeJS.ProcessEnv;

  // Case 1: macOS without CLT (/usr/bin/git is only a stub), bundled Git present -> shim placed BEFORE /usr/bin
  const macNoCltEnv = pt.buildToolsEnv({
    env: baseEnv,
    platform: 'darwin',
    bundledNodeDir: '/Applications/Kriya One.app/Contents/Resources/node/bin',
    bundledNodeVersion: '24.24.0',
    bundledToolsDir,
    findUserNode: () => null,
    xcodeSelectPath: () => null,
    exists: (p) => p === '/usr/bin/git' || p === shimExe || p === realBin,
  });
  const macParts = macNoCltEnv.PATH.split(':');
  assert.ok(macParts.includes(shimDir), `bundled git shim on PATH: ${macNoCltEnv.PATH}`);
  assert.ok(macParts.indexOf(shimDir) < macParts.indexOf('/usr/bin'), `bundled git shim must precede /usr/bin stub on macOS: ${macNoCltEnv.PATH}`);

  const macDet = pt.detectGit({
    env: baseEnv,
    platform: 'darwin',
    arch: 'arm64',
    bundledToolsDir,
    xcodeSelectPath: () => null,
    exists: (p) => p === '/usr/bin/git' || p === shimExe || p === realBin,
    probeVersion: (bin) => {
      assert.notEqual(bin, '/usr/bin/git', 'must NEVER execute /usr/bin/git stub');
      return '2.56.1';
    },
  });
  assert.equal(macDet.state, 'ready');
  assert.equal(macDet.source, 'bundled');
  assert.equal(macDet.removable, false);
  assert.match(macDet.sourceLabel, /Using Kriya’s bundled Git/);

  // Case 2: macOS WITH Homebrew git -> Homebrew git wins AND bundled Git is NOT on PATH at all!
  const macBrewEnv = pt.buildToolsEnv({
    env: { ...baseEnv, PATH: `${shimDir}:/opt/homebrew/bin:/usr/bin:/bin` },
    platform: 'darwin',
    bundledNodeDir: '/Applications/Kriya One.app/Contents/Resources/node/bin',
    bundledNodeVersion: '24.24.0',
    bundledToolsDir,
    findUserNode: () => null,
    xcodeSelectPath: () => null,
    exists: (p) => p === '/opt/homebrew/bin/git' || p === shimExe || p === realBin,
  });
  const brewParts = macBrewEnv.PATH.split(':');
  assert.equal(brewParts.includes(shimDir), false, `bundled git must NOT be on PATH when Homebrew git exists: ${macBrewEnv.PATH}`);

  const brewDet = pt.detectGit({
    env: baseEnv,
    platform: 'darwin',
    arch: 'arm64',
    bundledToolsDir,
    xcodeSelectPath: () => null,
    exists: (p) => p === '/opt/homebrew/bin/git' || p === shimExe || p === realBin,
    probeVersion: () => '2.49.0',
  });
  assert.equal(brewDet.state, 'ready');
  assert.equal(brewDet.source, 'homebrew');
  assert.equal(brewDet.path, '/opt/homebrew/bin/git');
  assert.match(brewDet.sourceLabel, /Using your system’s Git/);

  // Case 3: Linux WITH system /usr/bin/git -> system git wins over bundled git
  const lnxSysDet = pt.detectGit({
    env: { HOME: '/home/ana', KRIYA_DIR: '/home/ana/Kriya', PATH: '/usr/bin:/bin' },
    platform: 'linux',
    arch: 'arm64',
    bundledToolsDir,
    exists: (p) => p === '/usr/bin/git' || p === shimExe || p === realBin,
    probeVersion: () => '2.43.0',
  });
  assert.equal(lnxSysDet.state, 'ready');
  assert.equal(lnxSysDet.source, 'system');
  assert.equal(lnxSysDet.path, '/usr/bin/git');
});

test('bundle-progtools.mjs: pins manifest covers all 6 targets, filters GCM/git-lfs, verifies SHA-256, and writes licences', async () => {
  // @ts-expect-error: plain ESM packager script
  const bp = await import('../scripts/bundle-progtools.mjs');
  const pins = bp.loadPins();
  for (const key of ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64', 'win32-arm64']) {
    assert.match(pins.uv.assets[key]?.sha256 ?? '', /^[0-9a-f]{64}$/, `uv pin ${key}`);
    assert.match(pins.python.assets[key]?.sha256 ?? '', /^[0-9a-f]{64}$/, `python pin ${key}`);
    const gitPin = key.startsWith('win32') ? pins.git.mingit.assets[key]?.sha256 : pins.git.dugite.assets[key]?.sha256;
    assert.match(gitPin ?? '', /^[0-9a-f]{64}$/, `git pin ${key}`);
  }
  // Filter keeps Git unmodified while dropping optional .NET GCM and git-lfs helpers
  assert.equal(bp.keepDugiteEntry('bin/git'), true);
  assert.equal(bp.keepDugiteEntry('libexec/git-core/git-remote-http'), true);
  assert.equal(bp.keepDugiteEntry('libexec/git-core/git-lfs'), false);
  assert.equal(bp.keepDugiteEntry('libexec/git-core/git-credential-manager'), false);
  assert.equal(bp.keepDugiteEntry('libexec/git-core/System.Private.CoreLib.dll'), false);
  assert.equal(bp.keepDugiteEntry('libexec/git-core/libSkiaSharp.dylib'), false);

  // Full end-to-end mocked bundle for darwin-arm64 (cross-OS staging)
  const uvTar = makeTarGz([
    { name: 'uv-aarch64-apple-darwin/uv', data: Buffer.from('#!/bin/sh\necho "uv 0.13.15"\n'), mode: '0000755' },
    { name: 'uv-aarch64-apple-darwin/LICENSE-MIT', data: Buffer.from('MIT License uv\n'), mode: '0000644' },
  ]);
  const pyTar = makeTarGz([
    { name: 'python/bin/python3', data: Buffer.from('#!/bin/sh\necho "Python 3.13.18"\n'), mode: '0000755' },
    { name: 'python/LICENSE', data: Buffer.from('PSF-2.0 License\n'), mode: '0000644' },
  ]);
  const gitTar = makeTarGz([
    { name: './bin/git', data: Buffer.from('#!/bin/sh\necho "git version 2.56.1"\n'), mode: '0000755' },
    { name: './libexec/git-core/git-commit', type: '2', linkname: 'git' },
    { name: './libexec/git-core/git-lfs', data: Buffer.from('skip-me'), mode: '0000755' },
    { name: './libexec/git-core/System.Private.CoreLib.dll', data: Buffer.from('skip-me'), mode: '0000644' },
    { name: './etc/gitconfig', data: Buffer.from('[maintenance]\n  strategy = gc\n'), mode: '0000644' },
    { name: './share/git-core/templates/description', data: Buffer.from('repo\n'), mode: '0000644' },
  ]);
  const fakePins = {
    uv: { version: '0.99.0', releaseBase: 'https://mock.test/uv', license: 'Apache-2.0 OR MIT', sourceUrl: 'https://github.com/astral-sh/uv', assets: { 'darwin-arm64': { name: 'uv.tar.gz', kind: 'tar.gz', exe: 'uv', sha256: mt.sha256(uvTar) } } },
    python: { version: '3.13.18', releaseTag: '20261215', releaseBase: 'https://mock.test/py', license: 'PSF-2.0', sourceUrl: 'https://github.com/astral-sh/python-build-standalone', upstreamSourceUrl: 'https://github.com/python/cpython', assets: { 'darwin-arm64': { name: 'cpython.tar.gz', sha256: mt.sha256(pyTar) } } },
    git: { version: '2.56.1', license: 'GPL-2.0-only', upstreamSourceUrl: 'https://github.com/git/git/tree/v2.56.1', dugite: { tag: 'v2.56.1-1', releaseBase: 'https://mock.test/git', releaseUrl: 'https://github.com/desktop/dugite-native', assets: { 'darwin-arm64': { name: 'dugite.tar.gz', sha256: mt.sha256(gitTar) } } }, mingit: { tag: 'v2.56.1.windows.1', releaseBase: 'https://mock.test/mg', releaseUrl: 'https://github.com/git-for-windows/git', assets: {} } },
  };
  const mock = fakeFetch({
    'uv.tar.gz.sha256': `${mt.sha256(uvTar)}  uv.tar.gz\n`,
    'uv.tar.gz': uvTar,
    'cpython.tar.gz': pyTar,
    'dugite.tar.gz.sha256': `${mt.sha256(gitTar)}\n`,
    'dugite.tar.gz': gitTar,
  });
  const outDir = path.join(ROOT, 'bundled-darwin-arm64');
  await bp.bundleProgTools({ platform: 'darwin', arch: 'arm64', outDir, fetchImpl: mock.fetch, pins: fakePins, log: () => {} });
  assert.ok(fs.existsSync(path.join(outDir, 'uv', 'bin', 'uv')));
  assert.ok(fs.existsSync(path.join(outDir, 'python', 'bin', 'python3')));
  assert.ok(fs.existsSync(path.join(outDir, 'git', 'shim', 'git')));
  assert.equal(fs.existsSync(path.join(outDir, 'git', 'libexec', 'git-core', 'git-lfs')), false, 'git-lfs omitted');
  assert.equal(fs.existsSync(path.join(outDir, 'git', 'libexec', 'git-core', 'System.Private.CoreLib.dll')), false, '.NET GCM omitted');
  assert.match(fs.readFileSync(path.join(outDir, 'licenses', 'git-LICENSE.txt'), 'utf8'), /GPL-2\.0-only/);
  assert.match(fs.readFileSync(path.join(outDir, 'licenses', 'python-LICENSE.txt'), 'utf8'), /PSF-2\.0/);
  assert.match(fs.readFileSync(path.join(outDir, 'licenses', 'uv-LICENSE.txt'), 'utf8'), /MIT/);
  assert.match(fs.readFileSync(path.join(outDir, 'licenses', 'SOURCE.txt'), 'utf8'), /github\.com\/git\/git/);

  // Tampered checksum rejected with nothing written
  const badOut = path.join(ROOT, 'bundled-bad');
  const badPins = structuredClone(fakePins);
  badPins.python.assets['darwin-arm64'].sha256 = '0'.repeat(64);
  await assert.rejects(
    bp.bundleProgTools({ platform: 'darwin', arch: 'arm64', outDir: badOut, fetchImpl: mock.fetch, pins: badPins, log: () => {} }),
    /SHA-256 mismatch/i,
  );
  assert.equal(fs.existsSync(badOut), false);
});

test('auto-install on first start: installs Python and portable Git when absent, skips Git when user Git exists, retries offline failures, respects Remove', async () => {
  const kDir = path.join(ROOT, 'auto-kriya');
  const env = { HOME: path.join(ROOT, 'auto-home'), KRIYA_DIR: kDir, PATH: '/usr/bin:/bin' } as NodeJS.ProcessEnv;
  fs.mkdirSync(env.HOME!, { recursive: true });

  // 1. Fresh first start with no Python and no user Git -> installs both
  let pyRuns = 0;
  let gitRuns = 0;
  const res1 = await pt.ensureDefaultProgTools({
    env,
    platform: 'darwin',
    arch: 'arm64',
    exists: (p) => p === '/usr/bin/git', // macOS stub only, no CLT
    xcodeSelectPath: () => null,
    installPythonImpl: async () => { pyRuns++; },
    installGitImpl: async () => { gitRuns++; },
    log: () => {},
  });
  assert.equal(res1.python, 'installed');
  assert.equal(res1.git, 'installed');
  assert.equal(pyRuns, 1);
  assert.equal(gitRuns, 1);

  // 2. When real user Git is present (e.g. Homebrew) -> skips portable Git download!
  let gitRuns2 = 0;
  const res2 = await pt.ensureDefaultProgTools({
    env,
    platform: 'darwin',
    arch: 'arm64',
    exists: (p) => p === '/opt/homebrew/bin/git',
    xcodeSelectPath: () => null,
    installPythonImpl: async () => {},
    installGitImpl: async () => { gitRuns2++; },
    log: () => {},
  });
  assert.equal(res2.git, 'already');
  assert.equal(gitRuns2, 0, 'must not download portable Git when user Git is already present');

  // 3. Offline failure records errors and background retry succeeds when network returns
  const kOff = path.join(ROOT, 'auto-offline');
  const offEnv = { HOME: path.join(ROOT, 'auto-offline-home'), KRIYA_DIR: kOff, PATH: '/usr/bin:/bin' } as NodeJS.ProcessEnv;
  fs.mkdirSync(offEnv.HOME!, { recursive: true });
  let attempts = 0;
  let retriedDone: () => void;
  const retriedP = new Promise<void>((r) => { retriedDone = r; });
  const firstAttempt = await pt.startDefaultProgToolsAutoInstall({
    env: offEnv,
    platform: 'linux',
    arch: 'arm64',
    exists: () => false,
    retryDelaysMs: [20, 50],
    installPythonImpl: async () => {
      attempts++;
      if (attempts === 1) throw new Error('offline: network unreachable');
      retriedDone();
    },
    installGitImpl: async () => {
      if (attempts === 1) throw new Error('offline: network unreachable');
    },
    log: () => {},
  });
  assert.equal(firstAttempt.python, 'failed');
  assert.equal(firstAttempt.git, 'failed');
  assert.match(firstAttempt.errors.python ?? '', /offline/i);
  await retriedP;
  pt.stopDefaultProgToolsAutoInstall();
  assert.ok(attempts >= 2, 'background retry ran after offline failure');

  // 4. User removal in Settings prevents auto-install from re-downloading on next restart
  const kRm = path.join(ROOT, 'auto-removed');
  const rmEnv = { HOME: path.join(ROOT, 'auto-rm-home'), KRIYA_DIR: kRm, PATH: '/usr/bin:/bin' } as NodeJS.ProcessEnv;
  fs.mkdirSync(path.join(kRm, 'tools', 'python'), { recursive: true });
  fs.mkdirSync(path.join(kRm, 'tools', 'git'), { recursive: true });
  pt.removePython({ env: rmEnv, platform: 'linux' });
  pt.removePortableGit({ env: rmEnv, platform: 'linux' });
  let pyReinstall = 0;
  let gitReinstall = 0;
  const resRm = await pt.ensureDefaultProgTools({
    env: rmEnv,
    platform: 'linux',
    arch: 'arm64',
    exists: () => false,
    installPythonImpl: async () => { pyReinstall++; },
    installGitImpl: async () => { gitReinstall++; },
    log: () => {},
  });
  assert.equal(resRm.python, 'skipped-removed');
  assert.equal(resRm.git, 'skipped-removed');
  assert.equal(pyReinstall, 0);
  assert.equal(gitReinstall, 0);
});

test('Windows portable MinGit: checksum-verified zip unpacked into Kriya folder, zip-slip blocked, removable', async () => {
  downloads.clear();
  for (const arch of ['x64', 'arm64']) {
    const asset = pt.minGitAsset('win32', arch);
    assert.ok(asset);
    assert.match(pt.MINGIT_SHA256[asset.name] ?? '', /^[0-9a-f]{64}$/);
  }
  assert.equal(pt.minGitAsset('linux', 'x64'), null);

  const kDir = path.join(ROOT, 'win-mingit');
  const destDir = path.join(kDir, 'tools', 'mingit');
  const env = { USERPROFILE: path.join(ROOT, 'win-user'), KRIYA_DIR: kDir, PATH: 'C:\\Windows\\System32' } as NodeJS.ProcessEnv;
  const asset = pt.minGitAsset('win32', 'x64', '2.99.0')!;
  const zipBuf = makeZip([
    { name: 'cmd/git.exe', data: Buffer.from('MZ-fake-git') },
    { name: 'mingw64/bin/git-receive-pack.exe', data: Buffer.from('MZ-helper') },
  ]);
  const hash = mt.sha256(zipBuf);

  const installed = await pt.installMinGit({
    platform: 'win32',
    arch: 'x64',
    env,
    destDir,
    version: '2.99.0',
    pins: { [asset.name]: hash },
    fetchImpl: fakeFetch({ [asset.name]: zipBuf }).fetch,
    probeVersion: () => '2.99.0.windows.1',
  });
  assert.equal(installed.version, '2.99.0.windows.1');
  assert.equal(fs.readFileSync(path.join(destDir, 'cmd', 'git.exe'), 'utf8'), 'MZ-fake-git');
  assert.equal(downloads.get('tool:git')?.state, 'done');

  // Zip-slip traversal must be rejected before writing outside destDir
  const evilZip = makeZip([{ name: '../escaped.txt', data: Buffer.from('evil') }]);
  const evilHash = mt.sha256(evilZip);
  const evilDest = path.join(ROOT, 'win-evil', 'mingit');
  await assert.rejects(
    pt.installMinGit({
      platform: 'win32',
      arch: 'x64',
      env,
      destDir: evilDest,
      version: '2.99.0',
      pins: { [asset.name]: evilHash },
      fetchImpl: fakeFetch({ [asset.name]: evilZip }).fetch,
    }),
    /outside|invalid|path/i,
  );
  assert.equal(fs.existsSync(path.join(ROOT, 'win-evil', 'escaped.txt')), false);

  // Tampered checksum rejected
  const badBuf = Buffer.from(zipBuf);
  badBuf[badBuf.length - 12] ^= 0xff;
  await assert.rejects(
    pt.installMinGit({
      platform: 'win32',
      arch: 'x64',
      env,
      destDir: path.join(ROOT, 'win-bad'),
      version: '2.99.0',
      pins: { [asset.name]: hash },
      fetchImpl: fakeFetch({ [asset.name]: badBuf }).fetch,
    }),
    /checksum/i,
  );

  // Removable from Settings
  pt.removeMinGit({ env, platform: 'win32', destDir });
  assert.equal(fs.existsSync(destDir), false);
});

// ---------------------------------------------------------------- 4. Not bundled + 5. Prompt line + on-demand offer

test('notBundled tools provide plain messages and official installer URLs; macOS avoids stubs', () => {
  const executed: string[] = [];
  const nb = pt.detectNotBundled({
    platform: 'darwin',
    env: { HOME: '/Users/ana', PATH: '/usr/bin:/bin' } as NodeJS.ProcessEnv,
    exists: (p) => ['/usr/bin/swift', '/usr/bin/clang', '/usr/bin/java'].includes(p),
    xcodeSelectPath: () => null,
    probeVersion: (bin) => {
      executed.push(bin);
      return '1.0.0';
    },
  });
  assert.deepEqual(executed, [], 'no macOS stubs invoked');
  assert.deepEqual(
    nb.map((x) => x.id),
    ['swift', 'java', 'compilers'],
  );
  for (const t of nb) {
    assert.equal(t.installed, false);
    assert.match(t.installerUrl, /^https:\/\//);
    assert.ok(t.message.length > 10);
  }
});

test('Swift that is on a Mac is seen, whether Xcode or only the Command Line Tools are chosen, and never by a stub', () => {
  const XCODE = '/Applications/Xcode.app/Contents/Developer';
  const CLT = '/Library/Developer/CommandLineTools';
  const tc = `${XCODE}/Toolchains/XcodeDefault.xctoolchain/usr/bin`;
  const look = (chosen: string | null, files: string[], version: string | null = '6.2.4') => {
    const ran: string[] = [];
    const nb = pt.detectNotBundled({
      platform: 'darwin', env: { HOME: '/Users/ana', PATH: '/usr/bin:/bin' } as NodeJS.ProcessEnv,
      exists: (p) => ['/usr/bin/swift', '/usr/bin/clang', ...files].includes(p), xcodeSelectPath: () => chosen, probeVersion: (b) => (ran.push(b), version),
    });
    return { swift: nb.find((x) => x.id === 'swift')!, c: nb.find((x) => x.id === 'compilers')!, ran };
  };
  const x = look(XCODE, [`${tc}/swift`, `${tc}/clang`]);
  assert.deepEqual([x.swift.installed, x.swift.version, x.c.installed], [true, '6.2.4', true]);
  assert.deepEqual(look(CLT, [`${CLT}/usr/bin/swift`]).swift.installed, true);
  // A first start of the tools can take longer than the look at its version: it is there all the same.
  assert.deepEqual([look(XCODE, [`${tc}/swift`], null).swift.installed, look(XCODE, [`${tc}/swift`], null).swift.version], [true, null]);
  // Nothing chosen, or a folder that is gone: the stub is never run (it would open Apple's installer).
  for (const y of [look(null, [`${tc}/swift`]), look(XCODE, [])]) assert.deepEqual([y.swift.installed, y.ran], [false, []]);
});

test('the version is Swift\u2019s own, not that of its driver', () => {
  assert.equal(pt.swiftVersion('swift-driver version: 1.127.15 Apple Swift version 6.2.4 (swiftlang-6.2.4.1.4 clang-1700.6.4.2)\nTarget: arm64-apple-macosx15.0'), '6.2.4');
  assert.equal(pt.swiftVersion('Swift version 6.1 (swift-6.1-RELEASE)'), '6.1');
  assert.equal(pt.swiftVersion('nothing'), null);
});

test('the line for the assistant and the workers: what is installed is said with its version, only the rest is "not bundled"', () => {
  const nb = (on: Record<string, string | null>) => ['swift', 'java', 'compilers'].map((id) => ({ id, name: id, installed: id in on, version: on[id] ?? null })) as any;
  const line = (on: Record<string, string | null>) => pt.toolsPromptLine({ platform: 'darwin', tools: [], notBundled: nb(on) });
  assert.match(line({ swift: '6.2.4', compilers: '17.0.0' }), /; also here: Swift 6\.2\.4, C\/C\+\+ compilers 17\.0\.0; not bundled: Java \(link installer\)\.$/);
  assert.match(line({ swift: null, java: '21.0', compilers: '17.0.0' }), /also here: Swift, Java 21\.0, C\/C\+\+ compilers 17\.0\.0\.$/);
  assert.match(line({}), /; not bundled: Swift\/Xcode, Java, compilers \(link installer\)\.$/);
});

test('toolsPromptLine accurately reflects available, installing, and missing tools so agents never blindly call python3 or macOS git', () => {
  const macNoPyNoGit = pt.toolsPromptLine({
    platform: 'darwin',
    tools: [
      { id: 'node', name: 'Node.js', commands: ['node', 'npm', 'npx'], state: 'ready', version: '24.24.0', source: 'bundled', sourceLabel: 'Bundled with Kriya', path: '/app/node/bin/node', removable: false, installKind: 'none' },
      { id: 'python', name: 'Python', commands: ['python3', 'python', 'uv'], state: 'missing', version: null, source: 'none', sourceLabel: 'Not installed', path: null, removable: false, installKind: 'uv-python', installSizeLabel: '~40 MB' },
      { id: 'git', name: 'Git', commands: ['git'], state: 'missing', version: null, source: 'none', sourceLabel: 'Not installed', path: null, removable: false, installKind: 'portable-git', installSizeLabel: '~61 MB' },
    ],
    notBundled: [],
  });
  assert.match(macNoPyNoGit, /node 24\.24\.0/);
  assert.match(macNoPyNoGit, /missing:.*python3/i);
  assert.match(macNoPyNoGit, /~40 MB/);
  assert.match(macNoPyNoGit, /git.*never run \/usr\/bin\/git/i);
  assert.match(macNoPyNoGit, /swift\/xcode, java, compilers/i);

  const installing = pt.toolsPromptLine({
    platform: 'darwin',
    tools: [
      { id: 'node', name: 'Node.js', commands: ['node', 'npm', 'npx'], state: 'ready', version: '24.24.0', source: 'bundled', sourceLabel: 'Using Kriya’s bundled Node.js', path: '/app/node/bin/node', removable: false, installKind: 'none' },
      { id: 'python', name: 'Python', commands: ['python3', 'python', 'uv'], state: 'installing', version: null, source: 'kriya', sourceLabel: 'Installing fallback Python via uv…', path: null, removable: false, installKind: 'uv-python' },
      { id: 'git', name: 'Git', commands: ['git'], state: 'installing', version: null, source: 'kriya', sourceLabel: 'Installing fallback portable Git…', path: null, removable: false, installKind: 'portable-git' },
    ],
    notBundled: [],
  });
  assert.match(installing, /installing:.*python3\/uv.*git/i);

  const readyAll = pt.toolsPromptLine({
    platform: 'darwin',
    tools: [
      { id: 'node', name: 'Node.js', commands: ['node', 'npm', 'npx'], state: 'ready', version: '24.24.0', source: 'bundled', sourceLabel: 'Using Kriya’s bundled Node.js', path: '/app/node/bin/node', removable: false, installKind: 'none' },
      { id: 'python', name: 'Python', commands: ['python3', 'python', 'uv'], state: 'ready', version: '3.13.18', source: 'bundled', sourceLabel: 'Using Kriya’s bundled Python', path: '/app/vendor/progtools/python/bin/python3', removable: false, installKind: 'uv-python' },
      { id: 'git', name: 'Git', commands: ['git'], state: 'ready', version: '2.56.1', source: 'bundled', sourceLabel: 'Using Kriya’s bundled Git', path: '/app/vendor/progtools/git/shim/git', removable: false, installKind: 'portable-git' },
    ],
    notBundled: [],
  });
  assert.match(readyAll, /python3 3\.13\.18\/uv.*uv venv.*never pip install globally/i);
  assert.match(readyAll, /git 2\.56\.1 \(Kriya bundled\)/);
  assert.match(readyAll, /never npm install -g/i);
  assert.doesNotMatch(readyAll, /missing:/i);
  // Keep prompt line concise so CLAUDE.md stays within the 22,000-character fresh prompt budget (test/promptsize.test.ts).
  assert.ok(readyAll.length <= 265, `readyAll promptLine too long (${readyAll.length} chars): ${readyAll}`);
  assert.ok(macNoPyNoGit.length <= 265, `macNoPyNoGit promptLine too long (${macNoPyNoGit.length} chars): ${macNoPyNoGit}`);
});

test('on-demand offer flow: offers Python (~40 MB) and portable Git as fallback and clears on dismiss', () => {
  const kDir = path.join(ROOT, 'offer-kriya');
  const env = { HOME: path.join(ROOT, 'offer-home'), KRIYA_DIR: kDir, PATH: '/usr/bin:/bin' } as NodeJS.ProcessEnv;
  const offered = pt.offerTool('python', 'Run data script', {
    env,
    platform: 'darwin',
    exists: () => false,
    xcodeSelectPath: () => null,
  });
  assert.equal(offered.state, 'offered');
  assert.match(offered.message, /This needs Python, install it\? ~40 MB/);
  assert.equal(pt.readPendingOffer({ env, platform: 'darwin' })?.tool, 'python');
  pt.dismissToolOffer({ env, platform: 'darwin' });
  assert.equal(pt.readPendingOffer({ env, platform: 'darwin' }), null);

  // macOS Git offer proposes portable Git (NOT 1 GB Xcode CLT)
  const gitOffer = pt.offerTool('git', 'Clone repo', {
    env,
    platform: 'darwin',
    arch: 'arm64',
    exists: (p) => p === '/usr/bin/git',
    xcodeSelectPath: () => null,
  });
  assert.equal(gitOffer.state, 'offered');
  assert.match(gitOffer.message, /portable Git/i);
  assert.doesNotMatch(gitOffer.message, /1 GB/i);
  assert.equal(pt.readPendingOffer({ env, platform: 'darwin' })?.installKind, 'portable-git');

  // Linux Git offer also proposes portable Git when system git is absent
  const linuxGitOffer = pt.offerTool('git', 'Clone repo', {
    env,
    platform: 'linux',
    arch: 'arm64',
    exists: () => false,
  });
  assert.equal(linuxGitOffer.state, 'offered');
  assert.match(linuxGitOffer.message, /portable Git.*~24 MB/i);

  // Windows Git offer proposes portable MinGit
  const winGitOffer = pt.offerTool('git', 'Clone repo', {
    env: { USERPROFILE: path.join(ROOT, 'win-offer'), KRIYA_DIR: path.join(ROOT, 'win-offer-k'), PATH: 'C:\\Windows\\System32' } as NodeJS.ProcessEnv,
    platform: 'win32',
    arch: 'x64',
    exists: () => false,
  });
  assert.equal(winGitOffer.state, 'offered');
  assert.match(winGitOffer.message, /MinGit.*~38 MB/i);

  // Not-bundled tools return plain explanation + official installer link
  for (const name of ['swift', 'java', 'gcc']) {
    const res = pt.offerTool(name, undefined, { env, platform: 'darwin', exists: () => false, xcodeSelectPath: () => null });
    assert.equal(res.state, 'not-bundled');
    assert.match(res.installerUrl ?? '', /^https:\/\//);
    assert.match(res.message, /does not bundle/i);
  }

  // Removing non-Kriya system Python is refused cleanly
  assert.throws(() => pt.removePython({ env, platform: 'darwin' }), /didn’t install Python/);
});

test('bundled Python path never depends on uv python find', () => {
  const bRoot = path.join(ROOT, 'bundled-no-uv-find');
  const kDir = path.join(ROOT, 'bundled-no-uv-kriya');
  const marker = path.join(bRoot, 'uv-was-invoked');
  const pyBinDir = path.join(bRoot, 'python', 'bin');
  const uvBinDir = path.join(bRoot, 'uv', 'bin');
  fs.mkdirSync(pyBinDir, { recursive: true });
  fs.mkdirSync(uvBinDir, { recursive: true });
  const pyExe = path.join(pyBinDir, 'python3');
  const uvExe = path.join(uvBinDir, 'uv');
  fs.writeFileSync(pyExe, '#!/bin/sh\necho "Python 3.13.18"\n', { mode: 0o755 });
  // Trap uv binary: if bundled Python detection/placement ever calls `uv python find`, fail loudly.
  fs.writeFileSync(uvExe, `#!/bin/sh\necho "$*" > "${marker}"\nexit 99\n`, { mode: 0o755 });

  const env: NodeJS.ProcessEnv = {
    HOME: path.join(ROOT, 'bundled-no-uv-home'),
    KRIYA_DIR: kDir,
    KRIYA_BUNDLED_TOOLS_DIR: bRoot,
    PATH: '/nonexistent-clean-bin',
  };
  const place = pt.resolvePythonPlacement({ env, platform: 'linux', bundledToolsDir: bRoot });
  assert.equal(place.effectiveSource, 'bundled');
  assert.equal(place.effectivePath, pyExe);
  const det = pt.detectPython({ env, platform: 'linux', bundledToolsDir: bRoot });
  assert.equal(det.state, 'ready');
  assert.equal(det.source, 'bundled');
  assert.equal(det.version, '3.13.18');
  assert.equal(det.path, pyExe);
  const built = pt.buildToolsEnv({ env, platform: 'linux', bundledToolsDir: bRoot });
  assert.ok(built.PATH.includes(pyBinDir), 'bundled python dir exposed on PATH');
  assert.equal(fs.existsSync(marker), false, 'bundled Python path must NEVER invoke uv python find');
});

test('real uv binary argv check: uvPythonInstallArgs + uvPythonFindArgs (with UV_PYTHON_INSTALL_DIR, no --install-dir on find)', async (t) => {
  const pyDir = path.join(ROOT, 'real-uv-py');
  fs.mkdirSync(pyDir, { recursive: true });
  const installArgs = pt.uvPythonInstallArgs(pyDir);
  const findArgs = pt.uvPythonFindArgs();
  assert.deepEqual(installArgs, ['python', 'install', '--install-dir', pyDir]);
  assert.deepEqual(findArgs, ['python', 'find', '--managed-python']);
  assert.equal(findArgs.includes('--install-dir'), false, 'uv python find must never pass --install-dir');

  // Resolve a REAL uv binary (never a mock): KRIYA_TEST_UV_BIN -> repo bundled -> KRIYA_TEST_REAL_UV pinned download -> PATH uv
  const win = process.platform === 'win32';
  const uvName = win ? 'uv.exe' : 'uv';
  let uvBin = '';
  const pinnedKDir = path.join(ROOT, 'real-uv-pinned-kriya');
  const pinnedEnv: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: path.join(ROOT, 'real-uv-home'),
    KRIYA_DIR: pinnedKDir,
  };
  if (process.env.KRIYA_TEST_UV_BIN && fs.existsSync(process.env.KRIYA_TEST_UV_BIN)) {
    uvBin = process.env.KRIYA_TEST_UV_BIN;
  } else if (process.env.KRIYA_TEST_REAL_UV === '1') {
    fs.mkdirSync(pinnedEnv.HOME!, { recursive: true });
    uvBin = await pt.installUv({ env: pinnedEnv, platform: process.platform, arch: process.arch });
  } else {
    const repoBundled = path.resolve(import.meta.dirname, '..', 'vendor', 'progtools', 'uv', 'bin', uvName);
    if (fs.existsSync(repoBundled)) {
      uvBin = repoBundled;
    } else {
      for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
        const c = path.join(dir, uvName);
        if (fs.existsSync(c)) {
          uvBin = c;
          break;
        }
      }
    }
  }
  if (!uvBin) {
    t.skip('no real uv binary found locally (set KRIYA_TEST_UV_BIN or KRIYA_TEST_REAL_UV=1)');
    return;
  }

  const probeEnv: NodeJS.ProcessEnv = {
    ...process.env,
    UV_PYTHON_INSTALL_DIR: pyDir,
    UV_CACHE_DIR: path.join(ROOT, 'real-uv-cache'),
    UV_PYTHON_DOWNLOADS: 'never',
  };

  // 1. Positive argv check: real uv accepts uvPythonInstallArgs(pyDir) with zero CLI argument errors
  const rInstall = spawnSync(uvBin, installArgs, { env: probeEnv, encoding: 'utf8', timeout: 15_000 });
  const installOut = `${rInstall.stdout ?? ''}\n${rInstall.stderr ?? ''}`;
  assert.doesNotMatch(installOut, /unexpected argument/i, `real uv rejected uvPythonInstallArgs: ${installOut}`);

  // 2. Positive argv check: real uv accepts uvPythonFindArgs() with UV_PYTHON_INSTALL_DIR env (zero CLI argument errors)
  const rFind = spawnSync(uvBin, findArgs, { env: probeEnv, encoding: 'utf8', timeout: 15_000 });
  const findOut = `${rFind.stdout ?? ''}\n${rFind.stderr ?? ''}`;
  assert.doesNotMatch(findOut, /unexpected argument/i, `real uv rejected uvPythonFindArgs: ${findOut}`);

  // 3. Negative regression check: passing --install-dir to `uv python find` IS rejected by real uv (the exact Mac 0.5.5 bug)
  const rBad = spawnSync(uvBin, [...findArgs, '--install-dir', pyDir], { env: probeEnv, encoding: 'utf8', timeout: 15_000 });
  const badOut = `${rBad.stdout ?? ''}\n${rBad.stderr ?? ''}`;
  assert.notEqual(rBad.status, 0, 'uv python find --install-dir must fail');
  assert.match(badOut, /unexpected argument.*--install-dir/i, `expected real uv to reject --install-dir on find, got: ${badOut}`);

  // 4. Full end-to-end check with the exact pinned uv 0.13.15 binary when KRIYA_TEST_REAL_UV=1
  if (process.env.KRIYA_TEST_REAL_UV === '1') {
    const verOut = spawnSync(uvBin, ['--version'], { encoding: 'utf8', timeout: 10_000 });
    assert.equal(verOut.status, 0);
    assert.match(verOut.stdout, new RegExp(`\\b${pt.UV_VERSION.replace(/\./g, '\\.')}\\b`), `expected pinned uv ${pt.UV_VERSION}`);

    const installed = await pt.installPython({ env: pinnedEnv, platform: process.platform, arch: process.arch });
    assert.equal(installed.uvVersion, pt.UV_VERSION);
    assert.ok(fs.existsSync(installed.pythonExe), `installed python exists: ${installed.pythonExe}`);
    assert.ok(installed.pythonExe.startsWith(rt.kriyaPythonDir(pinnedEnv, process.platform)), 'python installed inside UV_PYTHON_INSTALL_DIR');
    const pyCheck = spawnSync(installed.pythonExe, ['--version'], { encoding: 'utf8', timeout: 10_000 });
    assert.equal(pyCheck.status, 0, pyCheck.stderr);
    assert.match(pyCheck.stdout + pyCheck.stderr, /^Python 3\./);
  }
});

test('bundle-progtools.mjs: the licence kept for Python is Python’s own, never one of a package inside it', async () => {
  // @ts-expect-error: plain ESM packager script
  const { pythonLicence } = await import('../scripts/bundle-progtools.mjs');
  const put = (root: string, f: string, t: string) => (fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }), fs.writeFileSync(path.join(root, f), t));
  const pip = 'site-packages/pip/_vendor/certifi/LICENSE';
  const win = tmpDir('py-win-');
  put(win, `Lib/${pip}`, 'of a package');
  assert.equal(pythonLicence(win), null, 'a package’s licence does not stand for Python’s');
  put(win, 'LICENSE.txt', 'Python, with Microsoft Distributable Code');
  assert.equal(pythonLicence(win), path.join(win, 'LICENSE.txt'));
  const unix = tmpDir('py-unix-');
  put(unix, `lib/python3.13/${pip}`, 'of a package');
  put(unix, 'lib/python3.13/LICENSE.txt', 'Python');
  assert.equal(pythonLicence(unix), path.join(unix, 'lib', 'python3.13', 'LICENSE.txt'));
});
