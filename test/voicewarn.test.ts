import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { voiceWarn } from '../server/voicewarn.ts';

// 0.4.5 N4b: the title bar's voice warning (server/voicewarn.ts decides, web/voicechip.js shows it). Only with voice
// on "Voice servers" and the DEFAULT speech-to-text and/or text-to-speech service down.
const W = await import(path.join(import.meta.dirname, '..', 'web', 'voicechip.js'));
const svc = (id: string, ok: boolean | null, enabled = true) => ({ id, label: id.toUpperCase(), enabled, ...(ok === null ? {} : { lastCheck: { ok, at: '2026-11-30T10:00:00Z', ...(ok ? {} : { error: 'ECONNREFUSED' }) } }) });

test('which words, when', () => {
  assert.equal(voiceWarn('servers', svc('asr', true), svc('tts', true)), null, 'all up');
  assert.equal(voiceWarn('servers', svc('asr', false), svc('tts', true))!.text, 'Speech recognition down');
  assert.equal(voiceWarn('servers', svc('asr', true), svc('tts', false))!.text, 'Voice down');
  assert.equal(voiceWarn('servers', svc('asr', false), svc('tts', false))!.text, 'Voice servers down');
  assert.equal(voiceWarn('servers', null, svc('tts', false))!.text, 'Voice down', 'no speech-to-text service at all: only the voice');
  assert.equal(voiceWarn('servers', svc('asr', null), svc('tts', null)), null, 'not checked yet');
  assert.equal(voiceWarn('servers', svc('asr', false, false), null), null, 'a turned-off service is not "down"');
  for (const mode of ['browser', 'off', 'unset']) assert.equal(voiceWarn(mode, svc('asr', false), svc('tts', false)), null, `nothing with voice ${mode}`);
  const w = voiceWarn('servers', svc('asr', false), null)!;
  assert.deepEqual(w.asr, { id: 'asr', label: 'ASR', error: 'ECONNREFUSED', at: '2026-11-30T10:00:00Z' });
  assert.equal(w.tts, null);
});

test('the chip: its words and tooltip', () => {
  assert.equal(W.voiceWarnText(null), null);
  const t = W.voiceWarnText(voiceWarn('servers', svc('asr', false), svc('tts', false)));
  assert.equal(t.text, 'Voice servers down');
  assert.equal(t.title, 'The default speech-to-text service “ASR” is down: ECONNREFUSED; the default text-to-speech service “TTS” is down: ECONNREFUSED. Open Settings → Services');
});

test('0.4.7 U11: with the browser fallback on, the chip says what happens instead (amber, not "down")', () => {
  const url = (id: string, port: number, host = 'host.docker.internal') => ({ ...svc(id, false), url: `http://${host}:${port}` });
  assert.equal(voiceWarn('servers', url('asr', 8150), null, true)!.text, 'Using this browser’s voice: ASR (localhost:8150) is down', 'this machine is localhost, not the container’s name for it');
  assert.equal(voiceWarn('servers', url('asr', 8150, '10.0.0.20'), url('tts', 8160, '10.0.0.20'), true)!.text, 'Using this browser’s voice: ASR (10.0.0.20:8150) and TTS (10.0.0.20:8160) are down');
  assert.equal(voiceWarn('servers', svc('asr', true), svc('tts', true), true), null, 'all up: nothing');
  assert.equal(voiceWarn('browser', svc('asr', false), null, true), null, 'only on voice servers');
  const t = W.voiceWarnText(voiceWarn('servers', url('asr', 8150), null, true));
  assert.equal(t.fallback, true);
  assert.match(t.title, /speech runs in this browser until the server answers again/);
});
