import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-VSC1: VS Code for the canvas on a native install (server/vscodeinstall.ts, server/vscode.ts): code-server is
// fetched at run time per platform (pinned version + SHA-256), unpacked in Node with no way out of its folder,
// licence-checked, trimmed (Copilot), its CVE'd npm packages replaced (sha512-pinned), Kriya's extension added; the
// verbs start the download and the canvas shows it; when it can't be fetched, the user's own VS Code is offered.

const HOME = tmpDir('nat-vsc1-home-');
const SHARED = tmpDir('nat-vsc1-shared-');
const VSHOME = tmpDir('nat-vsc1-vscode-');
const BIN = tmpDir('nat-vsc1-bin-');
process.env.UPA_HOME = HOME;
process.env.UPA_SHARED_DIR = SHARED;
process.env.UPA_FILE_ROOTS = SHARED;
process.env.UPA_TOOLS = 'vscode';
process.env.KRIYA_RUNTIME = 'native';
process.env.KRIYA_VSCODE_HOME = VSHOME;
process.env.UPA_VSCODE_WAIT_MS = '200';
process.env.UPA_VSCODE_FETCH_PEEK_MS = '15000';
delete process.env.KRIYA_CODE_SERVER_DIR;
fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });

const inst = await import('../server/vscodeinstall.ts');
const vs = await import('../server/vscode.ts');
const { loadTools } = await import('../server/tools.ts');
const { alwaysBlockedPaths } = await import('../server/nativeguard.ts');
loadTools();

// ---------------------------------------------------------------- a tar writer for the archives below

type Ent = { name: string; data?: string | Buffer; type?: '0' | '5' | '2' | '1'; link?: string; mode?: number };
function tar(ents: Ent[]): Buffer {
  const blocks: Buffer[] = [];
  for (const e of ents) {
    const data = Buffer.from(e.data ?? '');
    const h = Buffer.alloc(512);
    h.write(e.name, 0, 100, 'utf8');
    h.write(((e.mode ?? (e.type === '5' ? 0o755 : 0o644)).toString(8)).padStart(7, '0') + '\0', 100, 'ascii');
    h.write('0000000\0', 108, 'ascii');
    h.write('0000000\0', 116, 'ascii');
    h.write((e.type === '0' || !e.type ? data.length : 0).toString(8).padStart(11, '0') + '\0', 124, 'ascii');
    h.write('00000000000\0', 136, 'ascii');
    h.write('        ', 148, 'ascii');
    h.write(e.type ?? '0', 156, 'ascii');
    if (e.link) h.write(e.link, 157, 100, 'utf8');
    h.write('ustar\0', 257, 'ascii');
    h.write('00', 263, 'ascii');
    let sum = 0;
    for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
    blocks.push(h);
    if ((e.type ?? '0') === '0' && data.length) {
      blocks.push(data, Buffer.alloc((512 - (data.length % 512)) % 512));
    }
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks));
}
const write = (name: string, buf: Buffer) => {
  const f = path.join(tmpDir('nat-vsc1-tgz-'), name);
  fs.writeFileSync(f, buf);
  return f;
};

/** A stand-in code-server release: the files the checks look at, Copilot, an old ws in lib/vscode. */
function fakeRelease(top = 'code-server-4.150.0-linux-arm64', extra: Ent[] = []) {
  const pj = (o: unknown) => JSON.stringify(o);
  return tar([
    { name: `${top}/`, type: '5' },
    { name: `${top}/package.json`, data: pj({ name: 'code-server', version: '4.150.0', license: 'MIT' }) },
    { name: `${top}/LICENSE`, data: 'The MIT License\n\nCopyright (c) 2019 Coder Technologies Inc.\n' },
    { name: `${top}/out/node/entry.js`, data: 'console.log("4.150.0 abc with Code 1.150.0")\n' },
    { name: `${top}/lib/node`, data: '#!/bin/sh\n', mode: 0o755 },
    { name: `${top}/node_modules/.bin/semver`, type: '2', link: '../semver/bin/semver.js' },
    { name: `${top}/node_modules/semver/bin/semver.js`, data: '//\n' },
    { name: `${top}/node_modules/semver/package.json`, data: pj({ name: 'semver', version: '7.7.0', license: 'ISC' }) },
    { name: `${top}/lib/vscode/extensions/git/package.json`, data: pj({ name: 'git', license: 'MIT' }) },
    { name: `${top}/lib/vscode/extensions/copilot/package.json`, data: pj({ name: 'copilot', license: 'SEE LICENSE IN LICENSE.txt' }) },
    { name: `${top}/lib/vscode/node_modules/@vscode/copilot-api/package.json`, data: pj({ name: '@vscode/copilot-api', version: '0.5.2', license: 'SEE LICENSE' }) },
    { name: `${top}/lib/vscode/node_modules/@microsoft/copilot-sdk-linux-arm64/package.json`, data: pj({ name: '@microsoft/copilot-sdk-linux-arm64', version: '2.0.10', license: 'MIT' }) },
    { name: `${top}/lib/vscode/node_modules/@microsoft/copilot-sdk/package.json`, data: pj({ name: '@microsoft/copilot-sdk', version: '2.0.10', license: 'MIT' }) },
    { name: `${top}/lib/vscode/node_modules/ws/package.json`, data: pj({ name: 'ws', version: '8.21.0', license: 'MIT' }) },
    { name: `${top}/lib/vscode/node_modules/ws/index.js`, data: 'old' },
    { name: `${top}/lib/vscode/node_modules/ws/node_modules/dep/package.json`, data: pj({ name: 'dep', version: '1.0.0', license: 'MIT' }) },
    { name: `${top}/lib/vscode/node_modules/ws/copy.js`, type: '1', link: `${top}/lib/vscode/node_modules/ws/index.js` },
    ...extra,
  ]);
}
const WS_NEW = tar([
  { name: 'package/package.json', data: JSON.stringify({ name: 'ws', version: '8.23.0', license: 'MIT' }) },
  { name: 'package/index.js', data: 'new' },
]);
const DEP_PINS = { ws: { min: '8.23.0', version: '8.23.0', sha512: crypto.createHash('sha512').update(WS_NEW).digest('hex'), why: 'test' } };

/** A fetch for the release (resuming with Range) and the npm registry's ws. */
function fakeFetch(release: Buffer, o: { cutAt?: number; log?: string[] } = {}): typeof fetch {
  let first = true;
  return (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const range = (init?.headers as Record<string, string> | undefined)?.range;
    o.log?.push(`${u}${range ? ` ${range}` : ''}`);
    if (u.includes('registry.test/ws/-/ws-8.23.0.tgz')) return new Response(new Uint8Array(WS_NEW), { status: 200 });
    if (u.endsWith('.tar.gz')) {
      if (range) {
        const from = Number(/bytes=(\d+)-/.exec(range)![1]);
        return new Response(new Uint8Array(release.subarray(from)), { status: 206 });
      }
      if (first && o.cutAt) {
        first = false;
        // The connection breaks after cutAt bytes.
        const part = release.subarray(0, o.cutAt);
        let sent = false;
        const body = new ReadableStream({
          pull(c) {
            if (!sent) return void ((sent = true), c.enqueue(new Uint8Array(part)));
            // Later, as a real connection breaks: the bytes before it are written first.
            return new Promise<void>((r) => setTimeout(() => (c.error(new Error('socket hang up')), r()), 50));
          },
        });
        return new Response(body, { status: 200 });
      }
      return new Response(new Uint8Array(release), { status: 200 });
    }
    return new Response('no', { status: 404 });
  }) as typeof fetch;
}
const pinFor = (buf: Buffer): import('../server/vscodeinstall.ts').Pin => ({
  version: '4.150.0',
  platform: 'linux-arm64',
  url: 'https://example.test/v4.150.0/code-server-4.150.0-linux-arm64.tar.gz',
  size: buf.length,
  sha256: crypto.createHash('sha256').update(buf).digest('hex'),
});

after(() => inst._resetState());

describe('the pins', () => {
  test('one pinned code-server for Mac (arm64, x64), Windows x64 and Linux (amd64, arm64); nothing for other machines', () => {
    assert.equal(inst.platformKey('darwin', 'arm64'), 'macos-arm64');
    assert.equal(inst.platformKey('darwin', 'x64', '24.6.0'), 'macos-amd64');
    // NAT-MACX64: code-server's macos-amd64 Node.js is built for macOS 13.5 (Darwin 22.6): none for older Intel Macs.
    assert.equal(inst.platformKey('darwin', 'x64', '22.6.0'), 'macos-amd64');
    assert.equal(inst.platformKey('darwin', 'x64', '22.5.0'), null, 'macOS 13.4');
    assert.equal(inst.platformKey('darwin', 'x64', '21.6.0'), null, 'macOS 12.7 (Monterey)');
    assert.match(inst.macosTooOld('darwin', 'x64', '21.6.0') ?? '', /macOS 13\.5 or newer on an Intel Mac/);
    assert.equal(inst.macosTooOld('darwin', 'arm64', '21.6.0'), null, 'Apple silicon: code-server arm64 is not this gate');
    assert.equal(inst.macosTooOld('linux', 'x64', '5.0.0'), null);
    assert.equal(inst.platformKey('win32', 'x64'), 'windows-amd64');
    assert.equal(inst.platformKey('linux', 'x64'), 'linux-amd64');
    assert.equal(inst.platformKey('linux', 'arm64'), 'linux-arm64');
    assert.equal(inst.platformKey('win32', 'arm64'), null);
    assert.equal(inst.platformKey('linux', 'ia32'), null);
    assert.equal(inst.platformKey('freebsd', 'x64'), null);
    for (const [k, p] of Object.entries(inst.PINS)) {
      assert.equal(p.platform, k);
      assert.equal(p.version, inst.CODE_SERVER_VERSION);
      assert.match(p.sha256, /^[0-9a-f]{64}$/);
      assert.ok(p.size > 150_000_000 && p.size < 300_000_000, `${k}: ${p.size}`);
      assert.equal(p.url, `https://github.com/coder/code-server/releases/download/v${p.version}/code-server-${p.version}-${k}.tar.gz`);
    }
    assert.equal(new Set(Object.values(inst.PINS).map((p) => p.sha256)).size, 5);
  });

  test('a mirror replaces the address, not the hash; the folders are under ~/Kriya/vscode, never the agent state', () => {
    const p = inst.currentPin({ KRIYA_VSCODE_MIRROR: 'https://mirror.example/cs/' })!;
    assert.equal(p.url, `https://mirror.example/cs/v4.150.0/code-server-4.150.0-${p.platform}.tar.gz`);
    assert.equal(p.sha256, inst.PINS[p.platform].sha256);
    assert.equal(inst.vscodeHome({ HOME: '/home/ann' }, 'linux'), '/home/ann/Kriya/vscode');
    assert.equal(inst.vscodeHome({ USERPROFILE: 'C:\\Users\\ann' }, 'win32'), 'C:\\Users\\ann\\Kriya\\vscode');
    assert.equal(inst.vscodeDataDir({ HOME: '/home/ann', KRIYA_DIR: '/data/k' }, 'linux'), '/data/k/vscode/data');
    // The guard keeps the assistant's commands out of VS Code's own data (its sign-ins, extensions' secrets).
    assert.ok(alwaysBlockedPaths({ HOME: '/home/ann' }, 'linux', '/home/ann/Kriya/one/agent').includes('/home/ann/Kriya/vscode/data'));
    assert.ok(alwaysBlockedPaths({ HOME: '/home/ann', KRIYA_VSCODE_HOME: '/opt/kv' }, 'linux', '/home/ann/Kriya/one/agent').includes('/opt/kv/data'));
  });
});

describe('unpacking', () => {
  test('files, folders, modes, links inside the release and hard links (copies)', async () => {
    const dest = path.join(tmpDir('nat-vsc1-x-'), 'out');
    const r = await inst.extractTarGz(write('r.tgz', fakeRelease()), dest, { strip: 1 });
    assert.ok(r.files >= 10);
    assert.equal(fs.readFileSync(path.join(dest, 'out', 'node', 'entry.js'), 'utf8').includes('4.150.0'), true);
    assert.equal(fs.statSync(path.join(dest, 'lib', 'node')).mode & 0o777, 0o755);
    assert.equal(fs.readlinkSync(path.join(dest, 'node_modules', '.bin', 'semver')), '../semver/bin/semver.js');
    assert.equal(fs.readFileSync(path.join(dest, 'lib', 'vscode', 'node_modules', 'ws', 'copy.js'), 'utf8'), 'old');
  });

  for (const [why, ents] of [
    ['“..” in a path', [{ name: 'top/../../evil', data: 'x' }]],
    ['absolute path', [{ name: '/tmp/evil', data: 'x' }]],
    ['a link out of the folder', [{ name: 'top/l', type: '2', link: '../../../etc' }]],
    ['a link to an absolute path', [{ name: 'top/l', type: '2', link: '/etc' }]],
    ['a path through a link', [{ name: 'top/d', type: '2', link: '.' }, { name: 'top/x/', type: '5' }, { name: 'top/l2', type: '2', link: 'x' }, { name: 'top/l2/../../a', data: '' }]],
    ['a hard link to something not unpacked before', [{ name: 'top/h', type: '1', link: '/etc/passwd' }]],
  ] as [string, Ent[]][]) {
    test(`refused: ${why}`, async () => {
      const root = tmpDir('nat-vsc1-bad-');
      const dest = path.join(root, 'out');
      await assert.rejects(inst.extractTarGz(write('bad.tgz', tar(ents)), dest, { strip: 1 }), /not a plain release/);
      assert.deepEqual(fs.readdirSync(root).filter((e) => e !== 'out'), [], 'nothing written beside the folder');
    });
  }

  test('a link that would let a later file land outside is refused before the file is written', async () => {
    const root = tmpDir('nat-vsc1-bad2-');
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    const dest = path.join(root, 'out');
    fs.mkdirSync(dest);
    // A link planted on disk (not from the archive) is caught by the real-path check.
    fs.symlinkSync(outside, path.join(dest, 'esc'));
    await assert.rejects(inst.extractTarGz(write('esc.tgz', tar([{ name: 'top/esc/pwned', data: 'x' }])), dest, { strip: 1 }), /a path through a link/);
    assert.deepEqual(fs.readdirSync(outside), []);
  });
});

describe('install', () => {
  test('download (resumed after a break), SHA-256, unpack, licences, Copilot out, ws patched, Kriya’s extension in; one copy on disk', async () => {
    inst._resetState();
    const home = tmpDir('nat-vsc1-inst-');
    const rel = fakeRelease();
    const pin = pinFor(rel);
    const log: string[] = [];
    const dir = await inst.install({ pin, home, fetchImpl: fakeFetch(rel, { cutAt: 300, log }), depPins: DEP_PINS, registry: 'https://registry.test', smoke: false });
    assert.equal(dir, path.join(home, 'code-server-4.150.0-linux-arm64'));
    assert.ok(log.some((l) => l.endsWith('bytes=300-')), `resumed with a Range: ${log.join(' | ')}`);
    assert.equal(inst.installedDir(pin, home), dir);
    for (const gone of inst.TRIM) assert.equal(fs.existsSync(path.join(dir, gone)), false, gone);
    assert.equal(fs.existsSync(path.join(dir, 'lib/vscode/node_modules/@microsoft/copilot-sdk-linux-arm64')), false, 'the Copilot agent runtime binaries');
    assert.ok(fs.existsSync(path.join(dir, 'lib/vscode/node_modules/@microsoft/copilot-sdk/package.json')), 'its JS front stays');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'lib/vscode/node_modules/ws/package.json'), 'utf8')).version, '8.23.0');
    assert.equal(fs.readFileSync(path.join(dir, 'lib/vscode/node_modules/ws/index.js'), 'utf8'), 'new');
    assert.ok(fs.existsSync(path.join(dir, 'lib/vscode/node_modules/ws/node_modules/dep/package.json')), 'its own dependencies stay');
    assert.ok(fs.existsSync(path.join(dir, 'lib/vscode/extensions/kriya-control/extension.js')));
    const m = JSON.parse(fs.readFileSync(path.join(dir, '.kriya-install.json'), 'utf8'));
    assert.equal(m.sha256, pin.sha256);
    assert.equal(m.licences.codeServer, 'MIT');
    assert.deepEqual(m.patched, ['ws 8.21.0 → 8.23.0 (lib/vscode/node_modules/ws)']);
    assert.deepEqual(fs.readdirSync(home).sort(), ['.download', 'code-server-4.150.0-linux-arm64']);
    assert.deepEqual(fs.readdirSync(path.join(home, '.download')), [], 'the archive is gone once installed');
    // Installed: a second call does nothing.
    assert.equal(await inst.install({ pin, home, fetchImpl: (() => assert.fail('no download')) as any }), dir);
    inst.uninstall(home);
    assert.equal(inst.installedDir(pin, home), null);
  });

  test('a download whose SHA-256 isn’t the pinned one is deleted and never unpacked; the state says why', async () => {
    inst._resetState();
    const home = tmpDir('nat-vsc1-sha-');
    const rel = fakeRelease();
    const pin = { ...pinFor(rel), sha256: '0'.repeat(64) };
    await assert.rejects(inst.install({ pin, home, fetchImpl: fakeFetch(rel), depPins: DEP_PINS, registry: 'https://registry.test', smoke: false }), /didn’t match its pinned SHA-256/);
    assert.deepEqual(fs.readdirSync(path.join(home, '.download')), []);
    assert.equal(fs.readdirSync(home).some((e) => e.startsWith('code-server-') || e.startsWith('.staging')), false);
  });

  test('a release with a package that isn’t open source (after the trim) fails the licence check, nothing installed', async () => {
    inst._resetState();
    const home = tmpDir('nat-vsc1-lic-');
    const rel = fakeRelease(undefined, [{ name: 'code-server-4.150.0-linux-arm64/lib/vscode/node_modules/closed/package.json', data: JSON.stringify({ name: 'closed', version: '1.0.0', license: 'UNLICENSED' }) }]);
    await assert.rejects(inst.install({ pin: pinFor(rel), home, fetchImpl: fakeFetch(rel), depPins: DEP_PINS, registry: 'https://registry.test', smoke: false }), /licence check: not open source: closed@1.0.0/);
    assert.equal(fs.readdirSync(home).some((e) => e.startsWith('code-server-') || e.startsWith('.staging')), false);
    assert.equal(inst.status().state === 'error' || inst.status().state === 'ready', true);
  });

  test('a pinned dependency from the registry with the wrong sha512 stops the install', async () => {
    inst._resetState();
    const home = tmpDir('nat-vsc1-dep-');
    const rel = fakeRelease();
    await assert.rejects(inst.install({ pin: pinFor(rel), home, fetchImpl: fakeFetch(rel), depPins: { ws: { ...DEP_PINS.ws, sha512: 'f'.repeat(128) } }, registry: 'https://registry.test', smoke: false }), /didn’t match its pinned sha512/);
    assert.equal(inst.installedDir(pinFor(rel), home), null);
  });

  test('the real dep pins cover what code-server 4.150.0 still bundles (undici, ws, tar) and are well-formed', () => {
    const pins = inst.loadDepPins();
    for (const n of ['undici', 'ws', 'tar', 'cross-spawn']) {
      assert.ok(pins[n], n);
      assert.match(pins[n]!.sha512, /^[0-9a-f]{128}$/);
      assert.equal(inst.below(pins[n]!.version, pins[n]!.min), false);
    }
    assert.equal(inst.below('7.29.1', pins.undici!.min), true);
    assert.equal(inst.below('8.21.0', pins.ws!.min), true);
    assert.equal(inst.below('7.5.22', pins.tar!.min), true);
    assert.equal(inst.below('7.1.2', pins['cross-spawn']!.min), false);
  });
});

describe('native VS Code without code-server yet', () => {
  const PROJ = path.join(SHARED, 'proj');
  fs.mkdirSync(PROJ, { recursive: true });
  const fakeCode = path.join(BIN, 'code');
  const opened = path.join(BIN, 'opened.txt');
  fs.writeFileSync(fakeCode, `#!/bin/sh\necho "$@" > "${opened}"\n`, { mode: 0o755 });

  test('listed (it can be fetched); Settings says not installed; the picker info says native', () => {
    inst._resetState();
    assert.equal(vs.available(), true);
    const info = vs.installInfo();
    assert.equal(info.native, true);
    assert.equal(info.install.state, 'not-installed');
    assert.equal((info.install as { version: string }).version, '4.150.0');
  });

  test('downloads off: code_open offers the user’s own VS Code (409), and desktop: true opens it there', async () => {
    inst._resetState();
    process.env.KRIYA_VSCODE_DOWNLOAD = '0';
    process.env.KRIYA_VSCODE_BIN = fakeCode;
    try {
      assert.equal(vs.installInfo().install.state, 'disabled');
      await assert.rejects(vs.codeOpen({ folder: PROJ }), (e: Error & { status?: number }) => e.status === 409 && /turned off/.test(e.message) && /desktop: true/.test(e.message));
      const r = await vs.codeOpen({ folder: PROJ, file: undefined, desktop: true });
      assert.equal(r.mode, 'desktop');
      for (let i = 0; i < 50 && !fs.existsSync(opened); i++) await new Promise((res) => setTimeout(res, 50));
      assert.equal(fs.readFileSync(opened, 'utf8').trim(), fs.realpathSync(PROJ));
      // Without a desktop VS Code: 404 and what to install.
      process.env.KRIYA_VSCODE_BIN = path.join(BIN, 'missing');
      const oldPath = process.env.PATH;
      process.env.PATH = tmpDir('nat-vsc1-empty-');
      try {
        await assert.rejects(vs.codeOpen({ folder: PROJ }), (e: Error & { status?: number }) => e.status === 404 && /No desktop VS Code/.test(e.message));
      } finally {
        process.env.PATH = oldPath;
      }
    } finally {
      delete process.env.KRIYA_VSCODE_DOWNLOAD;
      delete process.env.KRIYA_VSCODE_BIN;
    }
  });

  test('the download can’t start (offline): code_open says so and offers the desktop VS Code; Settings shows the error', async () => {
    inst._resetState();
    process.env.KRIYA_VSCODE_MIRROR = 'http://127.0.0.1:1/nowhere';
    process.env.KRIYA_VSCODE_BIN = fakeCode;
    try {
      await assert.rejects(vs.codeOpen({ folder: PROJ }), (e: Error & { status?: number }) => e.status === 409 && /could not be downloaded/.test(e.message) && /desktop: true/.test(e.message));
      const st = vs.installInfo().install as { state: string; error?: string };
      assert.equal(st.state, 'error');
      assert.match(st.error ?? '', /download/);
    } finally {
      delete process.env.KRIYA_VSCODE_MIRROR;
      delete process.env.KRIYA_VSCODE_BIN;
    }
  });

  test('downloading: code_open puts VS Code on the canvas, says it is being set up, and the item shows the progress', async () => {
    inst._resetState();
    // A server that sends the first bytes and then holds on: the download stays "downloading".
    const held: http.ServerResponse[] = [];
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-length': String(inst.PINS[inst.currentPin()!.platform].size) });
      res.write(Buffer.alloc(4 * 1048576));
      held.push(res);
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    process.env.KRIYA_VSCODE_MIRROR = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    process.env.UPA_VSCODE_FETCH_PEEK_MS = '300';
    try {
      const r = (await vs.codeOpen({ folder: PROJ })) as Record<string, unknown>;
      assert.ok(r.item_id);
      assert.equal(r.installing, 'downloading');
      assert.match(String(r.note), /being set up for the first time/);
      // A file at a line waits in the queue for the extension (not lost, not failed).
      fs.writeFileSync(path.join(PROJ, 'a.js'), '1\n2\n');
      const f = (await vs.codeOpen({ file: path.join(PROJ, 'a.js'), line: 2 })) as Record<string, unknown>;
      assert.equal(f.delivery, 'queued');
      // code_run / code_state: said plainly, not run late.
      await assert.rejects(vs.codeState(), /not on the canvas yet/);
      // The canvas item's page while it downloads: progress, and it reloads itself.
      let html = '';
      const res = { writeHead() { return res; }, end(t: string) { html = t; } } as unknown as http.ServerResponse;
      vs.settingUp(res);
      assert.match(html, /data-state="downloading"/);
      assert.match(html, /http-equiv="refresh"/);
      assert.match(html, /<progress/);
    } finally {
      for (const h of held) h.destroy();
      srv.close();
      delete process.env.KRIYA_VSCODE_MIRROR;
      process.env.UPA_VSCODE_FETCH_PEEK_MS = '15000';
    }
  });
});
