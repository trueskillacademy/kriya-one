import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// The founder's decision (12 Dec 2026, 15:47): on a low-memory PC (the "low" profile, under 6 GB, e.g. oldwindows with
// 3.5 GB) the voice auto-setup takes the SMALLEST models, not Supertonic 3 (399 MB). Before: NATIVE_VOICE_DEFAULTS
// named supertonic-3, which overrode the daemon's own low-profile default (kitten-nano). Normal and high: unchanged.
// Sizes checked at the pinned revisions on Hugging Face (12 Dec 2026): kitten-tts-2-nano 22.6 MB (onnx 17.4 + voices
// 5.2), Supertonic 3 398 MB, Kokoro q8 92 MB; moonshine-tiny ~28 MB (quantized encoder + merged decoder).
process.env.UPA_HOME = path.join(tmpDir('upa-rc050-voicelow-'), 'home');
process.env.KRIYA_RUNTIME = 'native';
const one = await import('../server/one.ts');
const { resolveActiveVoiceModels, voiceModelsLine } = await import('../server/voicehost.ts');
const { config } = await import('../server/config.ts');
const { TTS_MODELS, ASR_MODELS } = await import('../web/browservoicelib.js');

const withRam = <T>(gb: number, fn: () => T): T => {
  const was = process.env.KRIYA_VOICE_RAM_GB;
  process.env.KRIYA_VOICE_RAM_GB = String(gb);
  try {
    return fn();
  } finally {
    if (was === undefined) delete process.env.KRIYA_VOICE_RAM_GB;
    else process.env.KRIYA_VOICE_RAM_GB = was;
  }
};
const resolved = (gb: number) =>
  withRam(gb, () => {
    config.nativeVoice = one.nativeVoiceDefaults() as never;
    return resolveActiveVoiceModels(process.env, { ramGb: gb, os: 'win32', arch: 'x64' } as never);
  });

test('the low profile (3.5 GB, oldwindows) sets up the smallest models: moonshine-tiny and kitten-nano', () => {
  assert.deepEqual(resolved(3.5), { asr: 'moonshine-tiny', tts: 'kitten-nano' });
  assert.deepEqual(resolved(5.9), { asr: 'moonshine-tiny', tts: 'kitten-nano' });
});

test('normal and high profiles are unchanged (Supertonic 3, the profile’s ASR)', () => {
  assert.equal(resolved(8).tts, 'supertonic-3');
  assert.equal(resolved(16).tts, 'supertonic-3');
  assert.equal(resolved(8).asr, 'parakeet-110m');
});

test('they really are the smallest the catalogue offers (CPU / WASM downloads)', () => {
  const smallest = (m: Record<string, { mb?: Record<string, number> }>) => Object.entries(m).filter(([, v]) => v.mb?.wasm).sort((a, b) => a[1].mb!.wasm - b[1].mb!.wasm)[0]![0];
  assert.equal(smallest(TTS_MODELS as never), 'kitten-nano');
  assert.equal(smallest(ASR_MODELS as never), 'moonshine-tiny');
  assert.ok((TTS_MODELS as any)['kitten-nano'].mb.wasm <= 23, 'the size Hugging Face lists at the pinned revision (22.6 MB)');
});

test('a choice made in Settings → Voice still wins on a low-memory PC', () => {
  const r = withRam(3.5, () => {
    config.nativeVoice = { ...one.nativeVoiceDefaults(), tts: 'supertonic-3', asr: 'whisper-base' } as never;
    return resolveActiveVoiceModels(process.env, { ramGb: 3.5, os: 'win32', arch: 'x64' } as never);
  });
  assert.deepEqual(r, { asr: 'whisper-base', tts: 'supertonic-3' });
});

test('the setup’s voice step names the models it downloads and their sizes', () => {
  assert.equal(voiceModelsLine({ asr: 'moonshine-tiny', tts: 'kitten-nano' }), 'Moonshine tiny (28 MB) for listening · Kitten TTS nano (23 MB) for speaking');
  assert.match(voiceModelsLine({ asr: 'parakeet-110m', tts: 'supertonic-3' }), /^Parakeet .*\(101 MB\) for listening · Supertonic 3 \(399 MB\) for speaking$/);
});
