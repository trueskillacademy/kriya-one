import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import zlib from 'node:zlib';
import {
  AUDIOCPP_ASSETS,
  audioCppAssetFor,
  dedupDarwinDylibs,
  extractTar,
  extractZip,
  findAudioCppBinary,
  installAudioCppEngine,
  installOnnxEngine,
  isAudioCppInstalled,
  isOnnxInstalled,
  ONNX_ENGINE_VERSION,
  ONNX_PACKAGES,
  onnxNodeModulesDir,
  pruneOnnxInstall,
  scanGplEspeakSymbols,
  uninstallAudioCppEngine,
  uninstallOnnxEngine,
  voiceEngineRoot,
  voiceEnginesStatus,
  type AudioCppAsset,
  type PinnedNpmPackage,
} from '../server/voiceengineinstall.ts';

/** Build a minimal ustar tar archive from a map of path -> bytes. */
function makeTar(files: Record<string, Buffer | string>): Buffer {
  const parts: Buffer[] = [];
  for (const [name, raw] of Object.entries(files)) {
    const body = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8');
    const h = Buffer.alloc(512);
    h.write(name, 0, 'utf8');
    h.write('0000755\0', 100);
    h.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('0', 156);
    h.write('ustar\0', 257);
    parts.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}

/** Build a minimal ZIP archive (STORED or DEFLATE) for cross-platform zip extraction tests. */
function makeZip(files: Record<string, { data: Buffer | string; deflate?: boolean }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const [name, spec] of Object.entries(files)) {
    const raw = Buffer.isBuffer(spec.data) ? spec.data : Buffer.from(spec.data, 'utf8');
    const method = spec.deflate ? 8 : 0;
    const comp = spec.deflate ? zlib.deflateRawSync(raw) : raw;
    const nameBuf = Buffer.from(name, 'utf8');

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE((0o100755 << 16) >>> 0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + comp.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, centralBuf, eocd]);
}

const sha512b64 = (b: Buffer) => crypto.createHash('sha512').update(b).digest('base64');
const sha256hex = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

describe('V2 voiceengineinstall (Stage 2A ONNX + Stage 2B audio.cpp)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-v2-enginst-'));
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('pinned package and audio.cpp asset tables have valid SHA-512 / SHA-256 digests and zero GPL phonemizer', () => {
    assert.ok(ONNX_PACKAGES.some((p) => p.name === 'onnxruntime-node' && p.version === '1.31.1'));
    assert.ok(ONNX_PACKAGES.some((p) => p.name === '@huggingface/transformers' && p.version === '4.3.2'));
    assert.ok(ONNX_PACKAGES.some((p) => p.name === 'kokoro-js'));
    assert.ok(!ONNX_PACKAGES.some((p) => p.name === 'phonemizer'), 'GPL phonemizer must never be in default ONNX packages');
    for (const p of ONNX_PACKAGES) {
      assert.equal(Buffer.from(p.sha512, 'base64').length, 64, `${p.name} sha512 must decode to 64 bytes`);
    }
    for (const a of AUDIOCPP_ASSETS) {
      assert.match(a.sha256, /^[0-9a-f]{64}$/, `${a.id} sha256 must be 64 hex chars`);
    }
    assert.equal(audioCppAssetFor('darwin', 'arm64', true)?.backend, 'metal');
    assert.equal(audioCppAssetFor('win32', 'x64', true)?.backend, 'vulkan');
    assert.equal(audioCppAssetFor('win32', 'x64', false)?.backend, 'cpu');
    assert.equal(audioCppAssetFor('linux', 'x64', true)?.backend, 'vulkan');
    assert.equal(audioCppAssetFor('linux', 'arm64', true), null, 'upstream audio.cpp v0.9.8 has no linux-arm64 prebuilt');
  });

  test('voiceEngineRoot honors KRIYA_VOICE_ENGINE_DIR and cross-platform home defaults', () => {
    assert.equal(voiceEngineRoot({ KRIYA_VOICE_ENGINE_DIR: '/srv/kriya-eng' }, 'linux'), '/srv/kriya-eng');
    assert.equal(voiceEngineRoot({ HOME: '/home/u' }, 'linux'), '/home/u/Kriya/engine');
    assert.equal(voiceEngineRoot({ USERPROFILE: 'C:\\Users\\Alice' }, 'win32'), 'C:\\Users\\Alice\\Kriya\\engine');
  });

  test('installOnnxEngine verifies SHA-512, prunes non-host bins + sharp/ort-web, dedups macOS dylibs, enforces GPL guard, and uninstalls cleanly', async () => {
    const engineRoot = path.join(tmp, 'onnx-root');
    const fakeDylib = Buffer.alloc(16_384, 0x42);

    const ortTgz = zlib.gzipSync(
      makeTar({
        'package/package.json': JSON.stringify({ name: 'onnxruntime-node', version: '1.31.1' }),
        'package/dist/index.js': 'module.exports = { InferenceSession: {} };\n',
        'package/bin/napi-v6/darwin/arm64/onnxruntime_binding.node': Buffer.from('mac-arm64-binding'),
        'package/bin/napi-v6/darwin/arm64/libonnxruntime.1.31.1.dylib': fakeDylib,
        'package/bin/napi-v6/darwin/arm64/libonnxruntime.1.dylib': Buffer.from(fakeDylib),
        'package/bin/napi-v6/linux/x64/onnxruntime_binding.node': Buffer.from('linux-x64-binding'),
        'package/bin/napi-v6/win32/x64/DirectML.dll': Buffer.from('win-dml'),
        'package/bin/napi-v3/linux/x64/old.node': Buffer.from('old'),
      }),
    );
    const tfTgz = zlib.gzipSync(
      makeTar({
        'package/package.json': JSON.stringify({ name: '@huggingface/transformers', version: '4.3.2' }),
        'package/dist/transformers.node.mjs': 'export const env = {};\n',
        'package/node_modules/sharp/index.js': 'module.exports = {};\n',
        'package/node_modules/onnxruntime-web/index.js': 'module.exports = {};\n',
        'package/node_modules/onnxruntime-node/index.js': 'module.exports = {};\n',
      }),
    );

    const pkgs: PinnedNpmPackage[] = [
      { name: 'onnxruntime-node', version: '1.31.1', tarball: 'https://mock.test/ort.tgz', sha512: sha512b64(ortTgz) },
      { name: '@huggingface/transformers', version: '4.3.2', tarball: 'https://mock.test/tf.tgz', sha512: sha512b64(tfTgz) },
    ];

    // 1. Offline error leaves nothing installed
    await assert.rejects(
      installOnnxEngine({
        engineRoot,
        platform: 'darwin',
        arch: 'arm64',
        packages: pkgs,
        fetcher: (async () => {
          throw new Error('ENOTFOUND registry.npmjs.org');
        }) as unknown as typeof fetch,
      }),
      /offline/,
    );
    assert.equal(isOnnxInstalled(engineRoot, 'darwin', 'arm64'), false);

    // 2. SHA-512 mismatch refused
    await assert.rejects(
      installOnnxEngine({
        engineRoot,
        platform: 'darwin',
        arch: 'arm64',
        packages: pkgs,
        fetcher: (async () => new Response(zlib.gzipSync(Buffer.from('tampered')))) as unknown as typeof fetch,
      }),
      /SHA-512 mismatch/,
    );
    assert.equal(isOnnxInstalled(engineRoot, 'darwin', 'arm64'), false);

    // 3. Valid install for darwin/arm64: prunes linux & win32, prunes sharp/ort-web/nested ort-node, symlinks duplicate dylib
    const fetcher = (async (url: string) => {
      if (url === 'https://mock.test/ort.tgz') return new Response(new Uint8Array(ortTgz));
      if (url === 'https://mock.test/tf.tgz') return new Response(new Uint8Array(tfTgz));
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const res = await installOnnxEngine({ engineRoot, platform: 'darwin', arch: 'arm64', packages: pkgs, fetcher });
    assert.equal(res.version, ONNX_ENGINE_VERSION);
    assert.equal(isOnnxInstalled(engineRoot, 'darwin', 'arm64'), true);

    const nm = onnxNodeModulesDir(engineRoot);
    assert.equal(fs.existsSync(path.join(nm, 'onnxruntime-node/bin/napi-v6/darwin/arm64/onnxruntime_binding.node')), true);
    assert.equal(fs.existsSync(path.join(nm, 'onnxruntime-node/bin/napi-v6/linux')), false, 'non-host linux bin pruned');
    assert.equal(fs.existsSync(path.join(nm, 'onnxruntime-node/bin/napi-v6/win32')), false, 'non-host win32 bin pruned');
    assert.equal(fs.existsSync(path.join(nm, 'onnxruntime-node/bin/napi-v3')), false, 'old napi-v3 pruned');
    assert.equal(fs.existsSync(path.join(nm, '@huggingface/transformers/node_modules/sharp')), false, 'sharp pruned');
    assert.equal(fs.existsSync(path.join(nm, '@huggingface/transformers/node_modules/onnxruntime-web')), false, 'onnxruntime-web pruned');
    assert.equal(fs.existsSync(path.join(nm, '@huggingface/transformers/node_modules/onnxruntime-node')), false, 'nested onnxruntime-node pruned');

    // macOS dylib symlink dedup verified
    const aliasPath = path.join(nm, 'onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.1.dylib');
    assert.equal(fs.lstatSync(aliasPath).isSymbolicLink(), true, 'libonnxruntime.1.dylib replaced with symlink');
    assert.equal(fs.readlinkSync(aliasPath), 'libonnxruntime.1.31.1.dylib');
    assert.equal(res.dylibDedup.savedBytes, fakeDylib.length);

    // GPL guard: 0 espeak symbols
    assert.deepEqual(scanGplEspeakSymbols(res.dir), []);

    // Status reflects installed engine
    const st = voiceEnginesStatus(engineRoot, 'darwin', 'arm64');
    assert.equal(st.onnx.installed, true);
    assert.ok(st.onnx.bytes > 0);

    // Clean uninstall
    const un = uninstallOnnxEngine(engineRoot);
    assert.equal(un.removed, true);
    assert.equal(isOnnxInstalled(engineRoot, 'darwin', 'arm64'), false);
  });

  test('GPL guard rejects any tarball containing eSpeak NG symbols', async () => {
    const engineRoot = path.join(tmp, 'gpl-root');
    const badTgz = zlib.gzipSync(
      makeTar({
        'package/package.json': JSON.stringify({ name: 'onnxruntime-node', version: '1.31.1' }),
        'package/bin/napi-v6/linux/arm64/binding.node': 'ok',
        'package/dist/bad.js': 'export function call() { return espeak_Initialize(0); }\n',
      }),
    );
    const pkgs: PinnedNpmPackage[] = [
      { name: 'onnxruntime-node', version: '1.31.1', tarball: 'https://mock.test/bad.tgz', sha512: sha512b64(badTgz) },
    ];
    await assert.rejects(
      installOnnxEngine({
        engineRoot,
        platform: 'linux',
        arch: 'arm64',
        packages: pkgs,
        fetcher: (async () => new Response(new Uint8Array(badTgz))) as unknown as typeof fetch,
      }),
      /GPL guard refused install/,
    );
    assert.equal(isOnnxInstalled(engineRoot, 'linux', 'arm64'), false);
  });

  test('extractTar and extractZip reject path traversal entries and handle STORED/DEFLATE zip entries', () => {
    const evilTar = makeTar({ '../escape.txt': 'nope' });
    assert.throws(() => extractTar(evilTar, path.join(tmp, 'tar-out')), /unsafe archive entry/);

    const zipBuf = makeZip({
      'bin/audiocpp_server.exe': { data: 'MZ-fake-binary-content', deflate: true },
      'README.txt': { data: 'hello-stored', deflate: false },
    });
    const zipOut = path.join(tmp, 'zip-out');
    const files = extractZip(zipBuf, zipOut);
    assert.equal(files.length, 2);
    assert.equal(fs.readFileSync(path.join(zipOut, 'bin/audiocpp_server.exe'), 'utf8'), 'MZ-fake-binary-content');
    assert.equal(fs.readFileSync(path.join(zipOut, 'README.txt'), 'utf8'), 'hello-stored');

    const evilZip = makeZip({ '../evil.exe': { data: 'bad' } });
    assert.throws(() => extractZip(evilZip, path.join(tmp, 'zip-evil')), /unsafe archive entry/);
  });

  test('installAudioCppEngine verifies SHA-256 for tar.gz and zip archives and uninstalls cleanly', async () => {
    const engineRoot = path.join(tmp, 'acpp-root');
    const binData = '#!/bin/sh\necho audiocpp\n';
    const tgz = zlib.gzipSync(makeTar({ 'audio-v0.9.8/bin/audiocpp_server': binData }));
    const asset: AudioCppAsset = {
      id: 'darwin-arm64-metal',
      platform: 'darwin',
      arch: 'arm64',
      backend: 'metal',
      filename: 'audio-v0.9.8-bin-macos-arm64-metal.tar.gz',
      url: 'https://mock.test/audiocpp.tar.gz',
      sha256: sha256hex(tgz),
      bytes: tgz.length,
      archive: 'tar.gz',
      binaryName: 'audiocpp_server',
    };

    // Wrong SHA-256 rejected
    await assert.rejects(
      installAudioCppEngine({
        engineRoot,
        platform: 'darwin',
        arch: 'arm64',
        asset,
        fetcher: (async () => new Response(Buffer.from('corrupt'))) as unknown as typeof fetch,
      }),
      /SHA-256 mismatch/,
    );
    assert.equal(isAudioCppInstalled(engineRoot, 'darwin'), false);

    // Valid tar.gz install
    const r = await installAudioCppEngine({
      engineRoot,
      platform: 'darwin',
      arch: 'arm64',
      asset,
      fetcher: (async () => new Response(new Uint8Array(tgz))) as unknown as typeof fetch,
    });
    assert.equal(r.backend, 'metal');
    assert.equal(isAudioCppInstalled(engineRoot, 'darwin'), true);
    assert.equal(findAudioCppBinary(engineRoot, 'darwin'), r.binary);

    const un = uninstallAudioCppEngine(engineRoot);
    assert.equal(un.removed, true);
    assert.equal(isAudioCppInstalled(engineRoot, 'darwin'), false);

    // Valid Windows .zip install
    const winZip = makeZip({ 'audio-v0.9.8/audiocpp_server.exe': { data: 'MZ-win-audiocpp', deflate: true } });
    const winAsset: AudioCppAsset = {
      id: 'win32-x64-vulkan',
      platform: 'win32',
      arch: 'x64',
      backend: 'vulkan',
      filename: 'audio-v0.9.8-bin-windows-x64-vulkan-portable.zip',
      url: 'https://mock.test/audiocpp.zip',
      sha256: sha256hex(winZip),
      bytes: winZip.length,
      archive: 'zip',
      binaryName: 'audiocpp_server.exe',
    };
    const wr = await installAudioCppEngine({
      engineRoot,
      platform: 'win32',
      arch: 'x64',
      asset: winAsset,
      fetcher: (async () => new Response(new Uint8Array(winZip))) as unknown as typeof fetch,
    });
    assert.ok(wr.binary.endsWith('audiocpp_server.exe'));
    assert.equal(isAudioCppInstalled(engineRoot, 'win32'), true);
    uninstallAudioCppEngine(engineRoot);
  });

  test('pruneOnnxInstall and dedupDarwinDylibs are idempotent', () => {
    const dir = path.join(tmp, 'idem');
    const macDir = path.join(dir, 'node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64');
    fs.mkdirSync(macDir, { recursive: true });
    const body = Buffer.from('identical-dylib-bytes');
    fs.writeFileSync(path.join(macDir, 'libonnxruntime.1.31.1.dylib'), body);
    fs.writeFileSync(path.join(macDir, 'libonnxruntime.1.dylib'), body);
    const first = pruneOnnxInstall(dir, 'darwin', 'arm64');
    assert.equal(first.dylibDedup.savedBytes, body.length);
    const second = dedupDarwinDylibs(path.join(dir, 'node_modules/onnxruntime-node'));
    assert.equal(second.savedBytes, 0);
  });
});
