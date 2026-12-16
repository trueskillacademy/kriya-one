import assert from 'node:assert/strict';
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
const pad512 = (b: Buffer) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
function makeTarGz(files: { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = [];
  for (const f of files) parts.push(tarHeader(f.name, f.data.length), pad512(f.data));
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

test('Node precedence rule: never shadows user newer or equal node; prefers bundled node when user has none or older', () => {
  assert.equal(pt.compareSemver('25.1.0', '24.24.0') > 0, true);
  assert.equal(pt.compareSemver('24.24.0', '24.24.0'), 0);
  assert.equal(pt.compareSemver('22.24.0', '24.24.0') < 0, true);
  assert.equal(pt.compareSemver('18.19.1', '22.24.0') < 0, true);

  const bundledDir = '/opt/kriya/node/bin';
  const userDir = '/usr/local/bin';
  const baseEnv = { HOME: '/home/ana', KRIYA_DIR: '/home/ana/Kriya', PATH: `${userDir}:/usr/bin:/bin` } as NodeJS.ProcessEnv;

  // Case A: no user node -> bundled Node placed before system dirs
  const noUser = pt.buildToolsEnv({
    env: baseEnv,
    platform: 'linux',
    bundledNodeDir: bundledDir,
    bundledNodeVersion: '24.24.0',
    findUserNode: () => null,
  });
  const partsA = noUser.PATH.split(':');
  assert.ok(partsA.includes(bundledDir), 'bundled node on PATH');
  assert.ok(partsA.indexOf(bundledDir) < partsA.indexOf('/usr/bin'), 'bundled node before /usr/bin');
  assert.equal(noUser.NPM_CONFIG_CACHE, '/home/ana/Kriya/tools/npm-cache');
  assert.equal(noUser.npm_config_cache, '/home/ana/Kriya/tools/npm-cache');
  assert.equal(noUser.NPM_CONFIG_PREFIX, '/home/ana/Kriya/tools/npm-global');
  assert.equal(noUser.npm_config_prefix, '/home/ana/Kriya/tools/npm-global');
  assert.equal(noUser.NPM_CONFIG_UPDATE_NOTIFIER, 'false');
  assert.ok(partsA.includes('/home/ana/Kriya/tools/npm-global/bin'), 'npm-global bin on PATH');

  // Case B: user has newer node (25.2.0 > 24.24.0) -> bundled Node goes AFTER user node dir (never shadows!)
  const newerUser = pt.buildToolsEnv({
    env: { ...baseEnv, PATH: `${bundledDir}:${userDir}:/usr/bin:/bin` },
    platform: 'darwin',
    bundledNodeDir: bundledDir,
    bundledNodeVersion: '24.24.0',
    findUserNode: () => ({ path: `${userDir}/node`, version: '25.2.0' }),
  });
  const partsB = newerUser.PATH.split(':');
  assert.ok(partsB.indexOf(userDir) < partsB.indexOf(bundledDir), `newer user node must come first: ${newerUser.PATH}`);

  // Case C: user has equal node on Intel Mac (22.24.0 == 22.24.0) -> user node wins (not shadowed)
  const equalUser = pt.buildToolsEnv({
    env: { ...baseEnv, PATH: `${bundledDir}:${userDir}:/usr/bin:/bin` },
    platform: 'darwin',
    bundledNodeDir: bundledDir,
    bundledNodeVersion: '22.24.0',
    findUserNode: () => ({ path: `${userDir}/node`, version: '22.24.0' }),
  });
  const partsC = equalUser.PATH.split(':');
  assert.ok(partsC.indexOf(userDir) < partsC.indexOf(bundledDir), 'equal user node not shadowed');

  // Case D: user only has old legacy node (18.19.0 < 24.24.0) -> bundled Node 24 placed BEFORE user's old node
  const olderUser = pt.buildToolsEnv({
    env: { ...baseEnv, PATH: `${userDir}:/usr/bin:/bin` },
    platform: 'linux',
    bundledNodeDir: bundledDir,
    bundledNodeVersion: '24.24.0',
    findUserNode: () => ({ path: `${userDir}/node`, version: '18.19.0' }),
  });
  const partsD = olderUser.PATH.split(':');
  assert.ok(partsD.indexOf(bundledDir) < partsD.indexOf(userDir), 'bundled Node 24 precedes legacy Node 18');

  // Case E: Windows paths with semicolon delimiter and MinGit cmd dir when present
  const winEnv = pt.buildToolsEnv({
    env: { USERPROFILE: 'C:\\Users\\ana', PATH: 'C:\\Windows\\System32' } as NodeJS.ProcessEnv,
    platform: 'win32',
    bundledNodeDir: 'C:\\KriyaApp\\runtime\\node',
    bundledNodeVersion: '24.24.0',
    findUserNode: () => null,
    exists: (p) => p === 'C:\\Users\\ana\\Kriya\\tools\\mingit\\cmd\\git.exe',
  });
  const partsW = winEnv.PATH.split(';');
  assert.ok(partsW.includes('C:\\KriyaApp\\runtime\\node'));
  assert.ok(partsW.includes('C:\\Users\\ana\\Kriya\\bin'));
  assert.ok(partsW.includes('C:\\Users\\ana\\Kriya\\tools\\npm-global'));
  assert.ok(partsW.includes('C:\\Users\\ana\\Kriya\\tools\\mingit\\cmd'));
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
  const uvCalls: string[][] = [];
  const res = await pt.installPython({
    platform: 'linux',
    arch: 'arm64',
    env,
    fetchImpl: rel.fetch,
    uvVersion: '0.99.0',
    uvPins: { [asset.name]: hash },
    runUv: async (uvPath, args) => {
      uvCalls.push([uvPath, ...args]);
      if (args[0] === 'python' && args[1] === 'install') {
        fs.mkdirSync(path.dirname(pyBin), { recursive: true });
        fs.writeFileSync(pyBin, '#!/bin/sh\necho "Python 3.13.3"\n', { mode: 0o755 });
        return { stdout: 'Installed Python 3.13.3\n', stderr: '' };
      }
      if (args[0] === 'python' && args[1] === 'find') {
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
  assert.equal(uvCalls.some((c) => c.includes('python') && c.includes('install') && c.includes(path.join(kDir, 'tools', 'python'))), true);
  assert.equal(downloads.get('tool:python')?.state, 'done', 'NAT-PROG1 download tracker marked done');

  // Detection reports Kriya-managed Python (removable: true)
  const detected = pt.detectPython({ env, platform: 'linux', probeVersion: () => '3.13.3' });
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
  assert.deepEqual(executed, [], 'must never execute /usr/bin/git shim on macOS without CLT');
  assert.equal(gitRes.state, 'missing');
  assert.equal(gitRes.installKind, 'macos-clt');
  assert.equal(gitRes.offerOnce, true);
  assert.equal(gitRes.offerDismissed, false);
  assert.match(gitRes.installHint ?? '', /Command Line Tools/i);
  assert.match(gitRes.installHint ?? '', /1 GB/i);

  // Dismissing the one-time offer persists it
  pt.dismissGitOffer({ env, platform: 'darwin' });
  const afterDismiss = pt.detectGit({
    platform: 'darwin',
    env,
    exists: (p) => p === '/usr/bin/git',
    xcodeSelectPath: () => null,
    probeVersion: (bin) => {
      executed.push(bin);
      return '2.39.0';
    },
  });
  assert.equal(afterDismiss.offerDismissed, true);
  assert.deepEqual(executed, []);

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
  assert.deepEqual(executed, [], 'must never execute /usr/bin/python3 shim on macOS without CLT');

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

test('toolsPromptLine accurately reflects available and missing tools so agents never blindly call python3 or macOS git', () => {
  const macNoPyNoGit = pt.toolsPromptLine({
    platform: 'darwin',
    tools: [
      { id: 'node', name: 'Node.js', commands: ['node', 'npm', 'npx'], state: 'ready', version: '24.24.0', source: 'bundled', sourceLabel: 'Bundled with Kriya', path: '/app/node/bin/node', removable: false, installKind: 'none' },
      { id: 'python', name: 'Python', commands: ['python3', 'python', 'uv'], state: 'missing', version: null, source: 'none', sourceLabel: 'Not installed', path: null, removable: false, installKind: 'uv-python', installSizeLabel: '~40 MB' },
      { id: 'git', name: 'Git', commands: ['git'], state: 'missing', version: null, source: 'none', sourceLabel: 'Not installed', path: null, removable: false, installKind: 'macos-clt', installSizeLabel: '~1 GB', offerOnce: true },
    ],
    notBundled: [],
  });
  assert.match(macNoPyNoGit, /node 24\.24\.0/);
  assert.match(macNoPyNoGit, /not installed:.*python3/i);
  assert.match(macNoPyNoGit, /~40 MB/);
  assert.match(macNoPyNoGit, /git.*Command Line Tools/i);
  assert.match(macNoPyNoGit, /swift\/xcode, java, compilers/i);

  const readyAll = pt.toolsPromptLine({
    platform: 'linux',
    tools: [
      { id: 'node', name: 'Node.js', commands: ['node', 'npm', 'npx'], state: 'ready', version: '24.24.0', source: 'bundled', sourceLabel: 'Bundled with Kriya', path: '/app/node/bin/node', removable: false, installKind: 'none' },
      { id: 'python', name: 'Python', commands: ['python3', 'python', 'uv'], state: 'ready', version: '3.13.3', source: 'kriya', sourceLabel: 'Installed by Kriya (uv)', path: '/k/bin/python3', removable: true, installKind: 'uv-python' },
      { id: 'git', name: 'Git', commands: ['git'], state: 'ready', version: '2.43.0', source: 'system', sourceLabel: 'Installed on this computer', path: '/usr/bin/git', removable: false, installKind: 'manual' },
    ],
    notBundled: [],
  });
  assert.match(readyAll, /python3 3\.13\.3.*uv venv/i);
  assert.match(readyAll, /git 2\.43\.0/);
  assert.doesNotMatch(readyAll, /not installed:/i);
});

test('on-demand offer flow: offers Python (~40 MB) when missing and clears on dismiss', () => {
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

  // macOS Git CLT offer once + explicit triggerMacOsCltInstall
  const gitOffer = pt.offerTool('git', 'Clone repo', {
    env,
    platform: 'darwin',
    exists: (p) => p === '/usr/bin/git',
    xcodeSelectPath: () => null,
  });
  assert.equal(gitOffer.state, 'offered');
  assert.match(gitOffer.message, /Command Line Tools.*~1 GB/i);

  const cltCalls: [string, string[]][] = [];
  const cltRes = pt.triggerMacOsCltInstall({
    env,
    platform: 'darwin',
    spawnImpl: ((cmd: string, args: string[]) => {
      cltCalls.push([cmd, args]);
      return { status: 0, stdout: '', stderr: '' };
    }) as unknown as typeof import('node:child_process').spawnSync,
  });
  assert.equal(cltRes.started, true);
  assert.deepEqual(cltCalls, [['/usr/bin/xcode-select', ['--install']]]);

  // Windows Git offer proposes portable MinGit
  const winGitOffer = pt.offerTool('git', 'Clone repo', {
    env: { USERPROFILE: path.join(ROOT, 'win-offer'), KRIYA_DIR: path.join(ROOT, 'win-offer-k'), PATH: 'C:\\Windows\\System32' } as NodeJS.ProcessEnv,
    platform: 'win32',
    exists: () => false,
  });
  assert.equal(winGitOffer.state, 'offered');
  assert.match(winGitOffer.message, /MinGit.*~35 MB/i);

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
