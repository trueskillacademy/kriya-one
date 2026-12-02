import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serverWhere } from '../server/voicewarn.ts';
import { engineWords, serverWho, tagVoice, VOICE_SETTINGS_HREF, voiceProblem } from '../web/voiceerror.js';

// 0.4.9 R10b: a voice message that fails, or a reply that isn't spoken, is said in plain words; the engine's own words
// (a WebAssembly trap, ONNX Runtime, an HTTP status) are only behind "details". web/voiceerror.js is the mapping.

const servers = { asr: { label: 'Granite', machine: 'build-box:8150' }, tts: { label: 'Magpie', machine: 'build-box:8178' } };
const RAW = /memory access out of bounds|OrtRun|RuntimeError|HTTP \d|wasm|onnx/i;

test('an in-browser engine trap: plain words, Resend, the settings link, the trap only in detail', () => {
  for (const e of [
    tagVoice(new Error('memory access out of bounds'), { where: 'browser', half: 'asr' }),
    new Error('memory access out of bounds'), // untagged: the words give it away
    new Error("OrtRun(): ERROR_CODE: 1, ERROR_MESSAGE: Non-zero status code returned while running MatMulNBits node"),
    Object.assign(new Error('speech recognition gave no answer in 246 s'), { stuck: true }),
    new Error('Fluid Speech Mini failed in this browser (memory access out of bounds): Moonshine base hears your speech instead'),
  ]) {
    const p = voiceProblem(e, { servers });
    assert.equal(p.kind, 'browser', e.message);
    assert.equal(p.text, 'Speech recognition stopped working in this browser. Your recording is saved: Resend, or switch the speech model in Settings → Voice & speech.');
    assert.doesNotMatch(p.text + p.short, RAW);
    assert.equal(p.detail, e.message);
    assert.equal(p.settings, true);
    assert.equal(p.resend, true);
  }
  assert.equal(VOICE_SETTINGS_HREF, '/setup#settings/voice');
});

test('a reply this browser could not speak: plain words, no Resend', () => {
  const p = voiceProblem(tagVoice(new Error('RuntimeError: unreachable'), { where: 'browser', half: 'tts' }), { kept: false });
  assert.equal(p.kind, 'browser');
  assert.match(p.text, /^Speech stopped working in this browser, so the reply wasn’t spoken\. .*Settings → Voice & speech\.$/);
  assert.equal(p.resend, false);
  assert.equal(p.settings, true);
  assert.equal(p.detail, 'RuntimeError: unreachable');
});

test('a voice server that is down names the service and the machine', () => {
  const asr = voiceProblem(tagVoice(new Error('The speech server isn’t reachable at http://build-box:8150. Check the Granite service in Settings.'), { where: 'server', half: 'asr', status: 503, down: true }), { servers });
  assert.equal(asr.kind, 'server');
  assert.equal(asr.text, 'The speech server (Granite on build-box:8150) isn’t answering. Your recording is saved: Resend when it’s back.');
  assert.equal(asr.short, 'The speech server (Granite on build-box:8150) isn’t answering');
  assert.match(asr.detail, /isn’t reachable at http:\/\/build-box:8150/);
  assert.equal(asr.resend, true);
  assert.equal(asr.settings, false);

  const tts = voiceProblem(tagVoice(new Error('Speech server is busy'), { where: 'server', half: 'tts', status: 503 }), { servers, kept: false });
  assert.equal(tts.text, 'The voice server (Magpie on build-box:8178) isn’t answering, so the reply wasn’t spoken.');
  assert.equal(tts.resend, false);

  // A server error (Granite answered with a 500): plain words, its text in detail.
  const bad = voiceProblem(tagVoice(new Error('Speech recognition failed (500): Traceback (most recent call last) …'), { where: 'server', half: 'asr', status: 502 }), { servers });
  assert.equal(bad.text, 'The speech server (Granite on build-box:8150) couldn’t hear this recording. Your recording is saved: Resend to try again.');
  assert.match(bad.detail, /Traceback/);

  // Without the server's name (an older status): still plain.
  assert.equal(voiceProblem(tagVoice(new Error('HTTP 504'), { where: 'server', status: 504 })).text, 'The speech server isn’t answering. Your recording is saved: Resend when it’s back.');
});

test('the connection to Kriya One dropped: said so, and that it goes again by itself', () => {
  const p = voiceProblem(tagVoice(new Error('Upload stopped (network)'), { where: 'server', half: 'asr', status: 0 }), { servers });
  assert.equal(p.kind, 'network');
  assert.match(p.text, /^Kriya One couldn’t be reached \(the connection dropped\)\. Your recording is saved: it goes again by itself when Kriya One answers, or Resend\.$/);
  assert.equal(p.detail, 'Upload stopped (network)');
});

test('plain words stay as they are; nothing is lost', () => {
  const p = voiceProblem(new Error('Nothing was heard in it'));
  assert.equal(p.kind, 'other');
  assert.equal(p.text, 'Nothing was heard in it');
  assert.equal(p.detail, '');
  const four = voiceProblem(tagVoice(new Error('Unsupported audio type audio/flac: send audio/wav, audio/webm, audio/ogg or audio/mp4'), { where: 'server', status: 415 }));
  assert.match(four.text, /^Unsupported audio type/);
  assert.equal(engineWords('Sent to the assistant'), false);
  assert.equal(engineWords('memory access out of bounds'), true);
});

test('the status names each voice server and its machine (serverWhere); serverWho words it', () => {
  assert.deepEqual(serverWhere({ label: 'Granite', url: 'http://build-box:8150' }), { label: 'Granite', machine: 'build-box:8150' });
  assert.deepEqual(serverWhere({ label: 'Magpie', url: 'http://host.docker.internal:8178/' }), { label: 'Magpie', machine: 'localhost:8178' });
  assert.deepEqual(serverWhere({ label: 'Speech', url: 'https://speech.example' }), { label: 'Speech', machine: 'speech.example' });
  assert.equal(serverWhere(null), null);
  assert.equal(serverWho({ label: 'Granite', machine: 'build-box:8150' }), 'Granite on build-box:8150');
  assert.equal(serverWho(null), '');
});
