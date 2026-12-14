import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { tmpDir } from './harness.ts';

// NAT-MACX64-ONNX · The 2017 MacBook Air (Intel, macOS 12.7.6) running the x64 build: Settings → Voice said
// "Auto-setup: attention needed — onnxruntime-node@v1.31.1 has no prebuilt binary for darwin/x64". onnxruntime-node
// ships no darwin/x64 binary after 1.23.2, and 1.20.1 .. 1.23.2's darwin/x64 binaries are built for macOS 13.3 / 13.4.
// 1.19.2 is the newest whose darwin/x64 binding and dylib are built for macOS 11.0: Intel Macs get it, everyone else
// keeps 1.31.1. An engine that still can't be installed moves voice to the window with the reason (no "attention" loop).

const ROOT = tmpDir('upa-macx64-onnx-');
process.env.UPA_HOME = path.join(ROOT, 'home');
process.env.KRIYA_RUNTIME = 'native';

const inst = await import('../server/voiceengineinstall.ts');
const { ortBinDir } = await import('../server/voicehw.ts');
const { onnxGraphIo, ortHasMetadata, patchOrtSessionMetadata } = await import('../server/voicedaemon/ortcompat.ts');
const { buildBenchModel } = await import('../server/voicedaemon/benchmodel.ts');
const { VoiceHost } = await import('../server/voicehost.ts');
type Backend = import('../server/voicehost.ts').VoiceBackend;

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
const sha512b64 = (b: Buffer) => crypto.createHash('sha512').update(b).digest('base64');

test('Intel Macs get onnxruntime-node 1.19.2 (napi-v3, its own engine folder); every other platform keeps 1.31.1', () => {
  const mac = inst.onnxRuntimeFor('darwin', 'x64');
  assert.equal(mac.version, 'v1.19.2');
  assert.equal(mac.napi, 'napi-v3');
  const pkgs = Object.fromEntries(mac.packages.map((p) => [p.name, p.version]));
  assert.equal(pkgs['onnxruntime-node'], '1.19.2');
  assert.equal(pkgs['onnxruntime-common'], '1.19.2');
  assert.equal(pkgs['@huggingface/transformers'], '4.3.2', 'the JS side is the same on every platform');
  assert.ok(!('phonemizer' in pkgs), 'never the GPL phonemizer');
  for (const p of mac.packages) {
    assert.equal(Buffer.from(p.sha512, 'base64').length, 64, `${p.name}: a full SHA-512`);
    assert.match(p.tarball, new RegExp(`^https://registry\\.npmjs\\.org/.+-${p.version.replace(/\./g, '\\.')}\\.tgz$`));
  }
  assert.equal(inst.ONNX_MAC_X64_PACKAGES.find((p) => p.name === 'onnxruntime-node')!.sha512, '9eHMP/HKbbeUcqte1JYzaaRC8JPn7ojWeCeoyShO86TOR97OCyIyAIOGX3V95ErjslVhJRXY8Em/caIUc0hm1Q==');
  for (const [os, arch] of [['darwin', 'arm64'], ['linux', 'x64'], ['linux', 'arm64'], ['win32', 'x64']] as const) {
    const pin = inst.onnxRuntimeFor(os, arch);
    assert.deepEqual([pin.version, pin.napi, pin.packages], [inst.ONNX_ENGINE_VERSION, 'napi-v6', inst.ONNX_PACKAGES], `${os}/${arch}`);
  }
  assert.equal(inst.onnxEngineDir('/e', 'darwin', 'x64'), path.join('/e', 'voice', 'v1.19.2'));
  assert.equal(inst.onnxEngineDir('/e', 'darwin', 'arm64'), path.join('/e', 'voice', 'v1.31.1'));
  assert.equal(inst.ortHostBinRel('darwin', 'x64'), 'bin/napi-v3/darwin/x64');
  assert.equal(ortBinDir('/nm', 'darwin', 'x64'), path.join('/nm', 'onnxruntime-node', 'bin', 'napi-v3', 'darwin', 'x64'));
  assert.equal(ortBinDir('/nm', 'linux', 'x64'), path.join('/nm', 'onnxruntime-node', 'bin', 'napi-v6', 'linux', 'x64'));
});

test('installOnnxEngine on darwin/x64: keeps bin/napi-v3/darwin/x64 only, says installed (Settings), reports v1.19.2', async () => {
  const engineRoot = path.join(ROOT, 'eng-ok');
  const dylib = Buffer.alloc(8192, 0x11);
  const ortTgz = zlib.gzipSync(
    makeTar({
      'package/package.json': JSON.stringify({ name: 'onnxruntime-node', version: '1.19.2' }),
      'package/dist/index.js': 'module.exports = {};\n',
      'package/bin/napi-v3/darwin/x64/onnxruntime_binding.node': 'mac-x64',
      'package/bin/napi-v3/darwin/x64/libonnxruntime.1.19.2.dylib': dylib,
      'package/bin/napi-v3/darwin/arm64/onnxruntime_binding.node': 'mac-arm64',
      'package/bin/napi-v3/linux/x64/onnxruntime_binding.node': 'linux-x64',
    }),
  );
  const tfTgz = zlib.gzipSync(makeTar({ 'package/package.json': JSON.stringify({ name: '@huggingface/transformers', version: '4.3.2' }) }));
  const packages = [
    { name: 'onnxruntime-node', version: '1.19.2', tarball: 'https://mock.test/ort.tgz', sha512: sha512b64(ortTgz) },
    { name: '@huggingface/transformers', version: '4.3.2', tarball: 'https://mock.test/tf.tgz', sha512: sha512b64(tfTgz) },
  ];
  const fetcher = (async (url: string) => new Response(new Uint8Array(url.endsWith('ort.tgz') ? ortTgz : tfTgz))) as unknown as typeof fetch;
  const res = await inst.installOnnxEngine({ engineRoot, platform: 'darwin', arch: 'x64', packages, fetcher });
  assert.equal(res.version, 'v1.19.2');
  assert.equal(res.dir, path.join(engineRoot, 'voice', 'v1.19.2'));
  const ort = path.join(res.nodeModules, 'onnxruntime-node', 'bin');
  assert.deepEqual(fs.readdirSync(ort), ['napi-v3']);
  assert.deepEqual(fs.readdirSync(path.join(ort, 'napi-v3')), ['darwin']);
  assert.deepEqual(fs.readdirSync(path.join(ort, 'napi-v3', 'darwin')), ['x64']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(res.dir, 'engine.json'), 'utf8')).version, 'v1.19.2');
  assert.equal(inst.isOnnxInstalled(engineRoot, 'darwin', 'x64'), true);
  const st = inst.voiceEnginesStatus(engineRoot, 'darwin', 'x64');
  assert.deepEqual([st.onnx.installed, st.onnx.version], [true, 'v1.19.2']);
  assert.equal(inst.isOnnxInstalled(engineRoot, 'darwin', 'arm64'), false, 'the arm64 engine lives in v1.31.1');
});

test('a runtime tarball without a darwin/x64 build is refused with 409 and the version it tried', async () => {
  const engineRoot = path.join(ROOT, 'eng-409');
  const ortTgz = zlib.gzipSync(
    makeTar({
      'package/package.json': JSON.stringify({ name: 'onnxruntime-node', version: '1.31.1' }),
      'package/bin/napi-v6/darwin/arm64/onnxruntime_binding.node': 'mac-arm64',
    }),
  );
  const packages = [{ name: 'onnxruntime-node', version: '1.31.1', tarball: 'https://mock.test/ort.tgz', sha512: sha512b64(ortTgz) }];
  const fetcher = (async () => new Response(new Uint8Array(ortTgz))) as unknown as typeof fetch;
  await assert.rejects(inst.installOnnxEngine({ engineRoot, platform: 'darwin', arch: 'x64', packages, fetcher }), (e: any) => {
    assert.equal(e.status, 409);
    assert.match(e.message, /onnxruntime-node@v1\.19\.2 has no prebuilt binary for darwin\/x64/);
    return true;
  });
  assert.equal(fs.existsSync(inst.onnxEngineDir(engineRoot, 'darwin', 'x64')), false);
});

// ---------------------------------------------------------------- ortcompat: inputMetadata for onnxruntime-node 1.19.2

/** A tiny protobuf writer: enough of ONNX's ModelProto for graph inputs / outputs / initializers. */
const varint = (n: number): number[] => {
  const out: number[] = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
};
const fld = (no: number, body: Uint8Array | number[] | string): number[] => {
  const b = typeof body === 'string' ? [...Buffer.from(body)] : [...body];
  return [...varint(no * 8 + 2), ...varint(b.length), ...b];
};
const num = (no: number, v: number) => [...varint(no * 8), ...varint(v)];
const valueInfo = (name: string, elem: number, dims: Array<number | string>) =>
  fld(1, name).concat(fld(2, fld(1, [...num(1, elem), ...fld(2, dims.flatMap((d) => fld(1, typeof d === 'number' ? num(1, d) : fld(2, d))))])));

test('onnxGraphIo reads names, types and symbolic shapes; initializers listed as inputs are left out', () => {
  const graph = [
    ...fld(5, [...fld(8, 'weight'), ...num(2, 1)]), // initializer "weight" (also listed as an input, as old exporters do)
    ...fld(11, valueInfo('input_ids', 7, ['batch_size', 'sequence_length'])),
    ...fld(11, valueInfo('past_key_values.0.decoder.key', 10, ['batch_size', 8, 'past_sequence_length', 36])),
    ...fld(11, valueInfo('weight', 1, [4, 4])),
    ...fld(12, valueInfo('logits', 1, ['batch_size', 'sequence_length', 32768])),
  ];
  const model = Uint8Array.from([...num(1, 8), ...fld(7, graph)]); // ir_version 8, graph
  const io = onnxGraphIo(model);
  assert.deepEqual(io.inputs, [
    { name: 'input_ids', isTensor: true, type: 'int64', shape: ['batch_size', 'sequence_length'] },
    { name: 'past_key_values.0.decoder.key', isTensor: true, type: 'float16', shape: ['batch_size', 8, 'past_sequence_length', 36] },
  ]);
  assert.deepEqual(io.outputs, [{ name: 'logits', isTensor: true, type: 'float32', shape: ['batch_size', 'sequence_length', 32768] }]);
  // The voice test's own model (server/voicedaemon/benchmodel.ts) parses too.
  const bench = onnxGraphIo(buildBenchModel());
  assert.ok(bench.inputs.length >= 1 && bench.outputs.length >= 1);
  assert.equal(bench.inputs[0]!.type, 'float32');
  assert.throws(() => onnxGraphIo(Uint8Array.from([0x3a, 0x50, 1])), /truncated/);
});

test('patchOrtSessionMetadata gives 1.19.2 sessions inputMetadata in inputNames order; 1.22+ runtimes are left alone', async () => {
  const model = Uint8Array.from([
    ...fld(7, [...fld(11, valueInfo('a', 1, [1, 'n'])), ...fld(11, valueInfo('b', 7, [2])), ...fld(12, valueInfo('y', 1, ['n']))]),
  ]);
  class Old {
    inputNames = ['b', 'a'];
    outputNames = ['y'];
    static async create(_m: unknown, _o?: unknown) {
      return new Old();
    }
  }
  const ort = { InferenceSession: Old };
  assert.equal(ortHasMetadata(ort), false);
  assert.equal(patchOrtSessionMetadata(ort, () => model), true);
  assert.equal(patchOrtSessionMetadata(ort), false, 'once');
  const fromBuf: any = await ort.InferenceSession.create(model, {});
  assert.deepEqual(fromBuf.inputMetadata.map((m: any) => [m.name, m.type, m.shape]), [['b', 'int64', [2]], ['a', 'float32', [1, 'n']]]);
  assert.deepEqual(fromBuf.outputMetadata.map((m: any) => m.name), ['y']);
  const fromPath: any = await ort.InferenceSession.create('/models/x.onnx', {});
  assert.equal(fromPath.inputMetadata.length, 2);
  const ab = model.buffer.slice(0);
  const fromAb: any = await ort.InferenceSession.create(ab as ArrayBuffer);
  assert.equal(fromAb.inputMetadata[1].name, 'a');

  class New {
    get inputMetadata() {
      return [];
    }
    static async create() {
      return new New();
    }
  }
  const ortNew = { InferenceSession: New };
  const before = New.create;
  assert.equal(patchOrtSessionMetadata(ortNew), false);
  assert.equal(New.create, before);
});

// ---------------------------------------------------------------- VoiceHost: no engine build → in-window voice

const macCaps = { os: 'darwin' as const, arch: 'x64', ramGb: 8, ramProfile: 'std' as const, gpu: { available: false, kind: 'none' as const, name: 'Intel HD Graphics 6000' }, recommendedBackend: 'onnx' as const, reason: 'Intel Mac CPU' };
const haswell = { name: 'Intel(R) Core(TM) i5-5350U CPU @ 1.80GHz', arch: 'x64', avx: true, avx2: true, source: 'sysctl' as const };

function fakeOnnx() {
  let installed = false;
  const counts = { start: 0 };
  const b: Backend = {
    id: 'onnx',
    label: 'ONNX Runtime',
    version: 'test',
    isInstalled: () => installed,
    isRunning: () => false,
    pid: () => null,
    url: () => '',
    start: async () => void counts.start++,
    health: async () => ({ ok: true, running: false, backend: 'onnx', version: 'test', pid: 1, rssMb: 1, ep: 'cpu', ramProfile: 'std', loaded: [], idleExitInS: 1 }),
    models: async () => [],
    voices: async () => ({ voices: [], default: null }),
    transcribe: async () => ({ text: '', ms: 1, model: 'parakeet-110m', ep: 'cpu' }),
    tts: async () => ({ audio: Buffer.alloc(0), type: 'audio/wav', ms: 1, model: 'kitten-nano', ep: 'cpu' }),
    warmup: async () => ({ ok: true, loaded: [], rssMb: 1 }),
    unload: async () => ({ ok: true, unloaded: [], rssMb: 1 }),
    stop: async () => {},
    stopSync: () => {},
  } as Backend;
  return { b, counts, setInstalled: (v: boolean) => (installed = v) };
}

function macHost(dir: string) {
  const h = new VoiceHost({
    detectCaps: () => macCaps as never,
    probeCpu: () => haswell,
    crashFile: () => path.join(dir, 'crashes.json'),
    unavailableFile: () => path.join(dir, 'unavailable.json'),
    engineRoot: () => path.join(dir, 'engine'),
    modelsDir: () => path.join(dir, 'models'),
    env: {},
  });
  const o = fakeOnnx();
  h.registerBackend(o.b);
  return { h, ...o };
}

test('an engine with no build for this computer (409): voice runs in the window with the reason, not "attention needed"', async () => {
  const dir = tmpDir('upa-macx64-409-');
  const stateFile = path.join(dir, 'voice-autosetup.json');
  const tries: string[] = [];
  const opts = {
    stateFile,
    runtime: 'native' as const,
    warmupModels: false,
    runSelfTest: false,
    benchmark: false,
    asrModel: 'parakeet-110m',
    ttsModel: 'kitten-nano',
    installBackend: async (id: string) => {
      tries.push(id);
      throw new inst.VoiceEngineInstallError(`onnxruntime-node@${inst.onnxEngineVersion()} has no prebuilt binary for darwin/x64`, 409);
    },
  };
  const a = macHost(dir);
  const st = await a.h.autoSetup(opts);
  assert.equal(st.state, 'browser');
  assert.match(st.note!, /can't be installed on this computer \(onnxruntime-node@v[\d.]+ has no prebuilt binary for darwin\/x64\).*in this window/);
  assert.equal(a.h.nativeBlock()?.why, 'no-engine');
  assert.equal(a.h.shouldFallbackToBrowser(), true);
  const bs = a.h.bootstrapStatus(stateFile);
  assert.equal(bs.state, 'browser');
  assert.match(bs.steps!.test.detail, /no build for this computer/);
  // The next start: no download again, the same reason at once.
  const b = macHost(dir);
  assert.equal((await b.h.autoSetup(opts)).state, 'browser');
  assert.deepEqual(tries, ['onnx']);
  // Settings → Voice → retry (force) tries the install again; it works now (an update brought the build).
  const c = macHost(dir);
  const ok = await c.h.autoSetup({ ...opts, installBackend: async () => void c.setInstalled(true) });
  assert.equal(ok.state, 'browser', 'without force the saved reason holds');
  const forced = await c.h.autoSetup({ ...opts, force: true, installBackend: async () => void c.setInstalled(true) });
  assert.equal(forced.state, 'ready');
  assert.equal(c.h.nativeBlock(), null);
  assert.equal(fs.existsSync(path.join(dir, 'unavailable.json')), false);
});

test('the Air: its saved "v1.31.1 has no prebuilt binary for darwin/x64" error is run again once with the new engine', async () => {
  const dir = tmpDir('upa-macx64-air-');
  const stateFile = path.join(dir, 'voice-autosetup.json');
  // What 0.5.1 x64 saved on the Air (an engine error that is not retried: not a network error).
  const msg = 'onnxruntime-node@v1.31.1 has no prebuilt binary for darwin/x64';
  fs.writeFileSync(stateFile, JSON.stringify({ attempted: true, state: 'error', backend: 'onnx', note: msg, error: { stage: 'engine', message: msg, status: 409, retryable: false }, tries: 1 }));
  const installs: string[] = [];
  const a = macHost(dir);
  const opts = { stateFile, runtime: 'native' as const, warmupModels: false, runSelfTest: false, benchmark: false, asrModel: 'parakeet-110m', ttsModel: 'kitten-nano' };
  const st = await a.h.autoSetup({ ...opts, installBackend: async (id: string) => void (installs.push(id), a.setInstalled(true)) });
  assert.equal(st.state, 'ready');
  assert.deepEqual(installs, ['onnx']);
  // An engine error of the current version is not run again by itself (only network errors are).
  const err = 'some engine error';
  fs.writeFileSync(stateFile, JSON.stringify({ attempted: true, state: 'error', note: err, error: { stage: 'engine', message: err, retryable: false }, tries: 1, engineVersion: inst.onnxEngineVersion() }));
  const b = macHost(dir);
  const st2 = await b.h.autoSetup({ ...opts, installBackend: async (id: string) => void installs.push(id) });
  assert.equal(st2.state, 'error');
  assert.deepEqual(installs, ['onnx']);
});
