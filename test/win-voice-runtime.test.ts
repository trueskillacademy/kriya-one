// Voice on a new Windows (2 Jan 2027): the engine's files were there, but Windows had no Visual C++ runtime, so its
// native module did not load. The DLLs the app carries go beside the engine; without them the user is told what to install.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import zlib from 'node:zlib';
// @ts-ignore: a plain .mjs script
import { imports, missingDlls } from '../scripts/win-missing-dlls.mjs';
import { installOnnxEngine, onnxNodeModulesDir } from '../server/voiceengineinstall.ts';
import { placeVcRuntime, VC_RUNTIME_DLLS, VC_RUNTIME_MISSING, vcRuntimeProblem } from '../server/winvcruntime.ts';
import { tmpDir } from './harness.ts';

const app = tmpDir('vc-app-');
for (const f of VC_RUNTIME_DLLS) fs.writeFileSync(path.join(app, f), `ms ${f}`);
const none = tmpDir('vc-none-');

function tgz(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  for (const [name, raw] of Object.entries(files)) {
    const h = Buffer.alloc(512);
    h.write(`package/${name}`, 0);
    h.write('0000644\0', 100);
    h.write(`${raw.length.toString(8).padStart(11, '0')}\0`, 124);
    h.write('0', 156);
    h.write('ustar\0', 257);
    parts.push(h, Buffer.from(raw), Buffer.alloc((512 - (raw.length % 512)) % 512));
  }
  return zlib.gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)]));
}
const pkg = (name: string, b: Buffer) => ({ name, version: '1', tarball: `https://mock.test/${name}`, sha512: crypto.createHash('sha512').update(b).digest('base64') });

describe('voice without the Visual C++ runtime in Windows', () => {
  const ort = tgz({ 'package.json': '{}', 'bin/napi-v6/win32/x64/onnxruntime.dll': 'x' });
  const packages = [pkg('onnxruntime-node', ort)];
  let downloads = 0;
  const fetcher = (async () => (downloads++, new Response(new Uint8Array(ort)))) as unknown as typeof fetch;
  const install = (vcRuntime: { from: string; system: string }) => {
    const engineRoot = tmpDir('vc-engine-');
    return installOnnxEngine({ engineRoot, platform: 'win32', arch: 'x64', packages, fetcher, vcRuntime }).then(() => path.join(onnxNodeModulesDir(engineRoot, 'win32', 'x64'), 'onnxruntime-node', 'bin', 'napi-v6', 'win32', 'x64'));
  };

  test('set-up puts the DLLs of the app beside the engine', async () => {
    const dir = await install({ from: app, system: none });
    for (const f of VC_RUNTIME_DLLS) assert.equal(fs.readFileSync(path.join(dir, f), 'utf8'), `ms ${f}`);
  });

  test('nothing to put there and none in Windows: said before the download, with what to install', async () => {
    downloads = 0;
    await assert.rejects(install({ from: none, system: none }), (e: Error) => e.message === VC_RUNTIME_MISSING);
    assert.equal(downloads, 0);
    assert.equal(vcRuntimeProblem({ from: none, system: app }), '', 'the runtime in Windows will do');
  });

  test('an engine set up before the fix gets them when it starts; files that are the same are not written', () => {
    const dir = tmpDir('vc-old-');
    placeVcRuntime(dir, { from: app, system: none });
    const t = new Date(1000);
    fs.utimesSync(path.join(dir, 'vcruntime140.dll'), t, t);
    placeVcRuntime(dir, { from: app, system: none });
    assert.equal(fs.statSync(path.join(dir, 'vcruntime140.dll')).mtimeMs, 1000);
  });
});

test('whatever loads the engine puts the DLLs there first: the daemon and the computer test, which runs before it', () => {
  for (const f of ['voicebackends/onnx.ts', 'voicebench.ts']) {
    const s = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'server', f), 'utf8');
    const place = s.indexOf('readyVcRuntime(nm)');
    assert.ok(place > 0 && place < s.indexOf('spawn(process.execPath'), f);
  }
});

test('win-missing-dlls finds a DLL that Windows does not have, and not one that is beside the file', { skip: process.platform !== 'win32' && 'reads this Windows\' node.exe' }, () => {
  const i = imports(process.execPath);
  assert.ok(i?.now.some((d: string) => /^kernel32\.dll$/i.test(d)));
  const dir = tmpDir('vc-scan-');
  const b = fs.readFileSync(process.execPath);
  const at = b.indexOf('KERNEL32.dll', 0, 'latin1');
  assert.ok(at > 0);
  const name = i!.now.find((d: string) => /^kernel32\.dll$/i.test(d))!;
  let n = -1;
  while ((n = b.indexOf(`${name}\0`, n + 1, 'latin1')) >= 0) b.write('VCRTIM14.dll', n, 'latin1');
  fs.writeFileSync(path.join(dir, 'a.exe'), b);
  assert.deepEqual(missingDlls(dir).map((x: { file: string; missing: string[] }) => [x.file, x.missing]), [['a.exe', ['VCRTIM14.dll']]]);
  fs.writeFileSync(path.join(dir, 'vcrtim14.dll'), 'x');
  assert.deepEqual(missingDlls(dir).filter((x: { missing: string[] }) => x.missing.length), []);
});
