#!/usr/bin/env node
// Rebuild web/vendor/voice/ (the in-browser voice engine's libraries, docs/kriya-one/browser-voice.md): Transformers.js
// (Moonshine, Whisper, Silero VAD) and kokoro-js (Kokoro TTS) in one ES module, voicelibs.js, plus the ONNX Runtime
// Web WASM files it loads. Served by Kriya One itself: no CDN for code. Model weights come from Hugging Face on first
// use (or UPA_VOICE_MODEL_HOST) and stay in the browser's Cache API.
//   node scripts/build-voice-vendor.mjs            (needs network for npm; writes web/vendor/voice/)
//   node scripts/build-voice-vendor.mjs --only kokoro   (kokorolibs.js only; the other files and their hashes stay)
// Pinned versions: change them here, rebuild, and commit the result with VERSIONS.json.
// eSpeak NG (GPL-3.0) is NOT bundled (0.4.8-rc.3): kokoro-js's `phonemizer` import is a stub of ours that loads the
// phonemizer package (eSpeak NG compiled to WASM) at run time from the server, which downloads it from the npm
// registry on first use, pinned and checked (server/voiceruntime.ts PHONEMIZER), with its licences beside it.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TRANSFORMERS = '4.3.2';
const KOKORO = '1.2.1';
const ESBUILD = '0.25.12';
// Kitten TTS runs on ONNX Runtime's plain WASM build (the asyncify build lacks a Cast it needs).
const ORT_PLAIN = '1.31.1';
// = server/voiceruntime.ts PHONEMIZER.version: the phonemizer kokoro-js runs on, served from /voice-runtime/.
const PHONEMIZER = '1.2.1';
const ESPEAK_CODE = /espeak_[A-Za-z]|synthesize_ipa|espeak-ng-data/i;
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
if (only !== null && only !== 'kokoro') (console.error('--only: kokoro'), process.exit(2));
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(REPO, 'web', 'vendor', 'voice');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-vendor-'));
const run = (cmd, args) => execFileSync(cmd, args, { cwd: tmp, stdio: 'inherit' });

fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'voice-vendor', private: true, type: 'module' }));
// --ignore-scripts: nothing downloaded runs here (the node-only sharp / onnxruntime-node aren't used anyway).
run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', `@huggingface/transformers@${TRANSFORMERS}`, `kokoro-js@${KOKORO}`, `esbuild@${ESBUILD}`, `ort-plain@npm:onnxruntime-web@${ORT_PLAIN}`]);
const ver = (p) => JSON.parse(fs.readFileSync(path.join(tmp, 'node_modules', p, 'package.json'), 'utf8')).version;
if (ver('phonemizer') !== PHONEMIZER) throw new Error(`kokoro-js ${KOKORO} resolved phonemizer ${ver('phonemizer')}, not ${PHONEMIZER}: change both here and in server/voiceruntime.ts`);
fs.writeFileSync(path.join(tmp, 'empty.js'), 'export default {};\n');
fs.writeFileSync(
  path.join(tmp, 'entry.js'),
  [
    "export { env, AutoModel, AutoProcessor, AutoTokenizer, Tensor, RawAudio, StyleTextToSpeech2Model, MoonshineForConditionalGeneration, WhisperForConditionalGeneration } from '@huggingface/transformers';",
    // The same ONNX Runtime Transformers.js runs on, for the TTS helpers that drive it directly (Supertonic, Kitten).
    "export * as ort from 'onnxruntime-web/webgpu';",
  ].join('\n'),
);
fs.writeFileSync(path.join(tmp, 'kokoro-entry.js'), "export { KokoroTTS } from 'kokoro-js';\n");
// What kokoro-js's `import { phonemize } from "phonemizer"` becomes: eSpeak NG from this server, loaded when Kokoro
// first speaks (kokorolibs.js sits at /ui/vendor/voice/, so ../../../ is the server's root).
fs.writeFileSync(
  path.join(tmp, 'phonemizer-stub.js'),
  `// eSpeak NG (GPL-3.0) is not bundled with Kriya One: the phonemizer package ${PHONEMIZER} (eSpeak NG compiled to WASM,
// github.com/espeak-ng/espeak-ng; github.com/xenova/phonemizer.js) is downloaded by the server on first use and served
// from /voice-runtime/, its licences beside it (server/voiceruntime.ts).
export const PHONEMIZER_URL = new URL('../../../voice-runtime/phonemizer-${PHONEMIZER}/phonemizer.js', import.meta.url).href;
let mod = null;
export async function phonemize(text, language) {
  mod ??= import(PHONEMIZER_URL).catch((e) => {
    mod = null;
    throw new Error('Kokoro needs eSpeak NG, which this server downloads on first use and could not get (offline?): ' + (e?.message ?? e));
  });
  return (await mod).phonemize(text, language);
}
`,
);
const esbuild = path.join(tmp, 'node_modules', '.bin', 'esbuild');
const common = ['--bundle', '--format=esm', '--platform=browser', '--minify', '--legal-comments=eof', '--alias:fs/promises=./empty.js', '--alias:fs=./empty.js', '--alias:path=./empty.js'];
if (!only) run(esbuild, ['entry.js', ...common, `--outfile=${path.join(OUT, 'voicelibs.js')}`]);
// Kokoro on its own (loaded only when Kokoro is chosen), on voicelibs.js's Transformers.js, with the phonemizer stub
// above instead of the phonemizer package. kokoro-js reads its voices with fs in Node; in a browser it fetches them.
// fs/path are stubs here.
run(esbuild, ['kokoro-entry.js', ...common, '--external:@huggingface/transformers', '--alias:phonemizer=./phonemizer-stub.js', `--outfile=${path.join(OUT, 'kokorolibs.js')}`]);
const kpath = path.join(OUT, 'kokorolibs.js');
fs.writeFileSync(kpath, fs.readFileSync(kpath, 'utf8').replace(/from\s*"@huggingface\/transformers"/g, 'from"./voicelibs.js"'));
// The licence gate: no eSpeak NG in what Kriya One ships (its Emscripten exports; test/voiceruntime.test.ts checks
// every file under web/ the same way).
if (ESPEAK_CODE.test(fs.readFileSync(kpath, 'utf8'))) throw new Error('kokorolibs.js still contains eSpeak NG');
const ortDir = path.join(tmp, 'node_modules', 'onnxruntime-web', 'dist');
if (!only) {
  // Transformers.js 4 runs ONNX Runtime's asyncify build for both WebGPU and WASM.
  for (const f of ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']) fs.copyFileSync(path.join(ortDir, f), path.join(OUT, f));
  fs.mkdirSync(path.join(OUT, 'ort-wasm'), { recursive: true });
  for (const f of ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) fs.copyFileSync(path.join(tmp, 'node_modules', 'ort-plain', 'dist', f), path.join(OUT, 'ort-wasm', f));
  // 0.4.10 V6: the same package's JSPI build (its native C++ WebGPU EP: 8-bit MatMulNBits, which the JSEP/asyncify
  // build rejects), for Rumble-2-Flash only (web/voiceworker.js makeRumble imports it when that model loads).
  fs.mkdirSync(path.join(OUT, 'ort-jspi'), { recursive: true });
  for (const f of ['ort.jspi.min.mjs', 'ort-wasm-simd-threaded.jspi.mjs', 'ort-wasm-simd-threaded.jspi.wasm']) fs.copyFileSync(path.join(tmp, 'node_modules', 'ort-plain', 'dist', f), path.join(OUT, 'ort-jspi', f));
}
const lic = (p) => {
  const dir = path.join(tmp, 'node_modules', p);
  const f = fs.readdirSync(dir).find((x) => /^licen[cs]e/i.test(x));
  return f ? fs.readFileSync(path.join(dir, f), 'utf8') : `License: ${JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).license} (see the package's repository)`;
};
// The phonemizer is not here (it is fetched at run time), so neither is its licence: voiceruntime.ts keeps it, with
// eSpeak NG's GPL-3.0, beside the downloaded file.
const pkgs = ['@huggingface/transformers', 'kokoro-js', 'onnxruntime-web', 'ort-plain'];
// --only kokoro: the other packages' files, versions and licence texts stay as they are.
const prevPkgs = only ? JSON.parse(fs.readFileSync(path.join(OUT, 'VERSIONS.json'), 'utf8')).packages : null;
const pv = (p) => (prevPkgs && p !== 'kokoro-js' ? prevPkgs[p] : ver(p));
const prevLic = only ? fs.readFileSync(path.join(OUT, 'LICENSES.txt'), 'utf8').split(/\n\n(?=====\s)/).filter((x) => x.startsWith('==== ')) : [];
const licText = (p) => prevLic.find((x) => x.startsWith(`==== ${p} ${pv(p)}\n`) && p !== 'kokoro-js') ?? `==== ${p} ${pv(p)}\n\n${lic(p)}`;
// The files copied here by hand, not from npm (README.md): their notices (upstream LICENSE texts) stay after the packages'.
const VENDORED = ['supertonic-helper.js', 'kitten-g2p-en.tsv'];
const kept = fs.existsSync(path.join(OUT, 'LICENSES.txt')) ? fs.readFileSync(path.join(OUT, 'LICENSES.txt'), 'utf8').split(/\n\n(?=====\s)/).filter((x) => VENDORED.some((f) => x.startsWith(`==== ${f} `))) : [];
for (const f of VENDORED) if (!kept.some((x) => x.startsWith(`==== ${f} `))) throw new Error(`LICENSES.txt lost the notice of ${f}: put its upstream LICENSE back`);
fs.writeFileSync(path.join(OUT, 'LICENSES.txt'), [...pkgs.map(licText), ...kept].join('\n\n'));
const built = ['voicelibs.js', 'kokorolibs.js', 'LICENSES.txt', 'ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm', 'ort-wasm/ort.wasm.min.mjs', 'ort-wasm/ort-wasm-simd-threaded.mjs', 'ort-wasm/ort-wasm-simd-threaded.wasm', 'ort-jspi/ort.jspi.min.mjs', 'ort-jspi/ort-wasm-simd-threaded.jspi.mjs', 'ort-jspi/ort-wasm-simd-threaded.jspi.wasm'];
const files = Object.fromEntries(built.map((f) => [f, crypto.createHash('sha256').update(fs.readFileSync(path.join(OUT, f))).digest('hex')]));
fs.writeFileSync(path.join(OUT, 'VERSIONS.json'), JSON.stringify({ packages: Object.fromEntries(pkgs.map((p) => [p, pv(p)])), runtime: { phonemizer: PHONEMIZER }, sha256: files }, null, 2) + '\n');
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`web/vendor/voice: ${Object.keys(files).join(', ')}`);
