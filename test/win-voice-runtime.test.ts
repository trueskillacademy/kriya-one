// Voice on a new Windows (2 Jan 2027): the engine needs Microsoft's Visual C++ runtime, which Windows does not have, and
// Kriya may not pass it on. Without it: nothing is downloaded or started, one calm card with Microsoft's own download and
// "Check again"; the check goes on with the set-up in the running Kriya.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

process.env.UPA_HOME = tmpDir('vc-home-');
process.env.KRIYA_RUNTIME = 'native';
delete process.env.KRIYA_VC_RUNTIME;
const { VoiceHost } = await import('../server/voicehost.ts');
const { VC_RUNTIME_DLLS, vcRuntimeMissing } = await import('../server/winvcruntime.ts');
type Backend = import('../server/voicehost.ts').VoiceBackend;

test('missing: one of the DLLs is not in System32; the download is Microsoft\'s own, for this processor; other systems never', () => {
  const root = tmpDir('vc-win-');
  const sys = path.join(root, 'System32');
  fs.mkdirSync(sys);
  const at = (arch: string, platform: NodeJS.Platform = 'win32') => vcRuntimeMissing({ platform, arch, env: { SystemRoot: root } });
  for (const f of VC_RUNTIME_DLLS.slice(1)) fs.writeFileSync(path.join(sys, f), '');
  assert.equal(at('x64')?.download, 'https://aka.ms/vs/17/release/vc_redist.x64.exe', 'an older runtime without one of them is not enough');
  assert.equal(at('arm64')?.download, 'https://aka.ms/vs/17/release/vc_redist.arm64.exe');
  assert.equal(at('x64', 'linux'), null);
  fs.writeFileSync(path.join(sys, VC_RUNTIME_DLLS[0]!), '');
  assert.equal(at('x64'), null);
  assert.equal(vcRuntimeMissing({ platform: 'win32', arch: 'x64', env: { SystemRoot: root, KRIYA_VC_RUNTIME: '0' } })?.component, 'Microsoft Visual C++ Redistributable (x64)');
});

function host(there: { v: boolean }) {
  const n = { install: 0, start: 0, bench: 0 };
  let running = false;
  const b: Backend = {
    id: 'onnx', label: 'ONNX Runtime', version: 't', isInstalled: () => n.install > 0, isRunning: () => running, pid: () => null, url: () => '',
    start: async () => void (n.start++, (running = true)),
    stop: async () => void (running = false),
    health: async () => ({ ok: true, running, backend: 'onnx', version: 't', pid: 1, rssMb: 1, ep: 'cpu', ramProfile: 'low', loaded: [], idleExitInS: 9 }),
    models: async () => [], voices: async () => ({ voices: [], default: null }),
    transcribe: async () => ({ text: 'Hello, this is a voice test.', ms: 1, model: 'moonshine-tiny', ep: 'cpu' }),
    tts: async () => ({ audio: Buffer.alloc(2000), type: 'audio/wav', ms: 1, model: 'kitten-nano', ep: 'cpu' }),
    warmup: async () => ({ ms: 1 }), unload: async () => ({ unloaded: 0, rssMb: 1, freedMb: 0 }),
  } as unknown as Backend;
  const dir = tmpDir('vc-host-');
  const vh = new VoiceHost({
    modelsDir: () => dir, crashFile: () => path.join(dir, 'c.json'), unavailableFile: () => path.join(dir, 'u.json'),
    probeCpu: () => ({ name: 'Test CPU', avx: true, avx2: true, source: 'cpuid' }),
    detectCaps: () => ({ os: 'win32', arch: 'x64', gpu: { available: false }, recommendedBackend: 'onnx', ramGb: 16 }),
    vcRuntime: () => (there.v ? null : { component: 'Microsoft Visual C++ Redistributable (x64)', download: 'https://aka.ms/vs/17/release/vc_redist.x64.exe' }),
  } as never);
  vh.registerBackend(b);
  const opts = { runtime: 'native' as const, stateFile: path.join(dir, 'auto.json'), installBackend: async () => void n.install++ };
  return { vh, n, opts };
}

test('no runtime: no download, no start, no computer test, no error, also when voice is set up again by hand', async () => {
  const { vh, n, opts } = host({ v: false });
  for (const force of [false, true]) {
    const st = await vh.autoSetup({ ...opts, force });
    assert.equal(st.state, 'browser');
    const bs = vh.bootstrapStatus(opts.stateFile);
    assert.equal(bs.error, undefined);
    assert.equal(bs.needs?.download, 'https://aka.ms/vs/17/release/vc_redist.x64.exe');
    assert.doesNotMatch(JSON.stringify(bs), /crash/);
  }
  assert.equal(vh.nativeBlock()?.why, 'no-runtime');
  assert.match(vh.nativeBlock()!.message, /^Voice needs a free Microsoft component that this PC doesn.t have yet/);
  assert.match(vh.benchmark.blocker({ fromSetup: true }), /Microsoft component/);
  await assert.rejects(vh.ensureRunning('onnx'), /Microsoft component/);
  assert.equal(vh.shouldFallbackToBrowser(), true);
  assert.deepEqual(n, { install: 0, start: 0, bench: 0 });
});

test('installed, then "Check again": the set-up goes on in the same Kriya', async () => {
  const there = { v: false };
  const { vh, n, opts } = host(there);
  await vh.autoSetup(opts);
  there.v = true;
  const going = vh.autoSetup(opts);
  assert.notEqual(vh.bootstrapStatus(opts.stateFile).state, 'browser', 'the page sees the set-up run at once');
  assert.equal((await going).state, 'ready');
  assert.equal(n.install, 1);
  assert.equal(vh.nativeBlock(), null);
});

/** As much of a page as the card needs: h() makes plain nodes. */
type Node = { tag: string; attrs: Record<string, any>; kids: (Node | string)[]; textContent: string; disabled?: boolean };
const h = (tag: string, attrs: Record<string, any>, ...kids: (Node | string)[]): Node => ({ tag, attrs, kids, disabled: false, get textContent() { return this.kids.map((k) => (typeof k === 'string' ? k : k.textContent)).join(' '); }, set textContent(t) { this.kids = [t]; } });
const find = (n: Node | string, ok: (n: Node) => boolean): Node | undefined => (typeof n === 'string' ? undefined : ok(n) ? n : n.kids.map((k) => find(k, ok)).find(Boolean));

test('the card: plain words, Microsoft\'s download, and Check again, which says so when it is still missing', async () => {
  // @ts-ignore: a plain browser module
  const { runtimeCard } = await import('../web/one/runtimecard.js');
  const needs = { component: 'Microsoft Visual C++ Redistributable (x64)', download: 'https://aka.ms/vs/17/release/vc_redist.x64.exe' };
  let there = false;
  let went = 0;
  const calls: string[] = [];
  const card = runtimeCard({ h, api: async (p: string) => (calls.push(p), there ? { ok: true, bootstrap: { state: 'checking' } } : { ok: false, needs }), needs, onReady: () => went++ });
  assert.match(card.textContent, /Voice needs a free Microsoft component that this PC doesn’t have yet/);
  assert.match(card.textContent, /Windows asks for permission/);
  const a = find(card, (n) => n.tag === 'a')!;
  assert.equal(a.attrs.href, needs.download);
  assert.equal(a.attrs.target, '_blank');
  const again = find(card, (n) => n.attrs.name === 'voice-runtime-check')!.attrs;
  await again.onclick();
  assert.match(card.textContent, /still isn’t there/);
  assert.equal(went, 0);
  there = true;
  await again.onclick();
  assert.equal(went, 1);
  assert.deepEqual(calls, ['/api/one/voice/native/check', '/api/one/voice/native/check']);
});

test('the package, its workflow and the licence list have no Microsoft runtime file of ours', () => {
  const root = path.resolve(import.meta.dirname, '..');
  for (const f of ['scripts/package-windows-native.ps1', '.github/workflows/build-windows-native.yml', 'THIRD_PARTY_LICENSES.md'])
    assert.doesNotMatch(fs.readFileSync(path.join(root, f), 'utf8'), /bundle-vcruntime|vendor\\vcruntime/, f);
});

const PWSH = [process.env.PWSH, path.join(os.homedir(), '.cache', 'kriya-formal', 'pwsh', 'pwsh'), '/usr/bin/pwsh', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'].find((p) => p && fs.existsSync(p));
test('the package build stops at any file of that runtime: a third one, one elsewhere, one that is not Python’s', { skip: !PWSH && 'no PowerShell' }, () => {
  const ps1 = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'scripts', 'package-windows-native.ps1'), 'utf8').replaceAll('\r\n', '\n');
  const stage = tmpDir('vc-stage-');
  const at = (f: string) => (fs.mkdirSync(path.dirname(path.join(stage, f)), { recursive: true }), fs.writeFileSync(path.join(stage, f), 'x'));
  for (const f of ['app/vendor/progtools/python/vcruntime140.dll', 'app/vendor/progtools/python/msvcp140.dll', 'app/vendor/vcruntime/vcruntime140_1.dll', 'shell/VC_redist.x64.exe', 'shell/ffmpeg.dll']) at(f);
  const run = path.join(tmpDir('vc-run-'), 'run.ps1');
  fs.writeFileSync(run, `${ps1.match(/^function Get-ForbiddenVcFiles\b[\s\S]*?^\}/m)![0]}\nGet-ForbiddenVcFiles '${stage}' | ForEach-Object { Split-Path -Leaf $_ }`);
  const r = spawnSync(PWSH!, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', run], { encoding: 'utf8' });
  assert.deepEqual(r.stdout.trim().split(/\r?\n/).sort(), ['VC_redist.x64.exe', 'msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'], r.stderr);
});
