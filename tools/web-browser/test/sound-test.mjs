// browser_audio's bookkeeping, without a browser (lib/sound.mjs): the agent's sound request per session, which turns
// the live view's sound on for that session even with the install's "Stream audio to the live view" off; what the
// live views reported back; the device names a tap is waited for on; and the verb's one-line answers.
//   node tools/web-browser/test/sound-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readSettings, refreshSettings } from '../lib/settings.mjs';
import { audioOn, clearSound, deviceName, readSound, readViews, setSound, soundLine, soundVerb, writeViews } from '../lib/sound.mjs';

const state = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wb-sound-'));
const UA = {
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  androidApp: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36',
  tablet: 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
};

test('device names from the live view\'s user agent', () => {
  assert.equal(deviceName(UA.android), 'Android phone');
  assert.equal(deviceName(UA.androidApp), 'Kriya app (Android)');
  assert.equal(deviceName(UA.tablet), 'Android tablet');
  assert.equal(deviceName(UA.iphone), 'iPhone');
  assert.equal(deviceName(UA.ipad), 'iPad');
  assert.equal(deviceName(UA.mac), 'Mac');
  assert.equal(deviceName(UA.windows), 'Windows PC');
  assert.equal(deviceName(UA.linux), 'Linux PC');
  assert.equal(deviceName(''), 'a browser');
  assert.equal(deviceName(undefined), 'a browser');
});

test('a sound request turns sound on for its session only, on top of the install\'s setting; off and close clear it', () => {
  const s = state();
  assert.equal(audioOn(s, 'main', false), false);
  assert.equal(audioOn(s, 'main', true), true, 'the install\'s setting still counts');
  const r = setSound(s, 'job-a', { on: true, volume: 70 });
  assert.equal(r.on, true);
  assert.equal(r.volume, 70);
  assert.ok(r.at > 0);
  assert.deepEqual(readSound(s, 'job-a'), r);
  assert.equal(readSound(s, 'main'), null);
  assert.equal(audioOn(s, 'job-a', false), true);
  assert.equal(audioOn(s, 'main', false), false, 'another session stays off');
  assert.equal(audioOn(s, undefined, false), true, 'no session: any session wants sound (the guard routes the pages)');
  // A later request always has a later `at`, so the live views can tell it from a replay of the same one.
  const r2 = setSound(s, 'job-a', { on: false });
  assert.ok(r2.at > r.at);
  assert.equal(r2.volume, null);
  assert.equal(audioOn(s, 'job-a', false), false);
  assert.equal(audioOn(s, undefined, false), false);
  setSound(s, 'job-a', { on: true });
  clearSound(s, 'job-a');
  assert.equal(readSound(s, 'job-a'), null);
  // The file names follow the tool's per-session convention (sound.json for main).
  setSound(s, 'main', { on: true });
  assert.ok(fs.existsSync(path.join(s, 'sound.json')));
  assert.throws(() => setSound(s, 'main', { on: true, volume: 101 }), /volume/);
});

test('the live views\' reports and the verb\'s line', () => {
  const s = state();
  assert.deepEqual(readViews(s, 'main'), []);
  writeViews(s, 'main', [{ id: 'v1', device: 'Android phone', playing: false, waiting: true, req: 5 }]);
  assert.deepEqual(readViews(s, 'main').map((v) => v.device), ['Android phone']);
  const req = { on: true, at: 4 };
  assert.equal(soundLine(req, []), 'sound on; waiting for a tap on the live view (not open: browser_show puts it on the canvas)');
  assert.equal(soundLine(req, [{ device: 'Android phone', playing: false }]), 'sound on; waiting for a tap on Android phone');
  assert.equal(soundLine(req, [{ device: 'Mac', playing: false, problem: 'Sound is off in Settings' }]), 'sound on, but no sound reaches Mac: Sound is off in Settings (the live view keeps trying)');
  assert.equal(soundLine(req, [{ device: 'Android phone', playing: false }, { device: 'Mac', playing: false }, { device: 'Mac', playing: false }]), 'sound on; waiting for a tap on Android phone or Mac');
  assert.equal(soundLine(req, [{ device: 'Android phone', playing: false }, { device: 'Mac', playing: true }]), 'playing');
  assert.equal(soundLine({ on: true, at: 4, volume: 40 }, [{ device: 'Mac', playing: true }]), 'playing (volume 40)');
  assert.equal(soundLine({ on: false, at: 4 }, [{ device: 'Mac', playing: false }]), 'sound off');
});

test('the org setting "Agents may turn on browser sound": off, a request counts for nothing and the verb says so', async () => {
  const s = state();
  setSound(s, 'job-a', { on: true });
  assert.equal(audioOn(s, 'job-a', false, true), true, 'allowed (the default): the request streams');
  assert.equal(audioOn(s, 'job-a', false, false), false, 'not allowed: an earlier request stops counting');
  assert.equal(audioOn(s, undefined, false, false), false, 'nor for the guard');
  assert.equal(audioOn(s, 'job-a', true, false), true, 'the install\'s own "Stream audio to the live view" still streams');
  const noViews = async () => [];
  const b = state();
  assert.equal(await soundVerb(b, 'main', { on: true }, { agentAudio: false }, noViews), 'sound is turned off by your admin');
  assert.equal(readSound(b, 'main'), null, 'no request is recorded');
  assert.equal(await soundVerb(b, 'main', { on: false }, { agentAudio: false }, noViews), 'sound off', 'turning it off still works');
  assert.match(await soundVerb(b, 'main', { on: true, volume: 30 }, { agentAudio: true }, noViews), /^sound on; waiting for a tap/);
  assert.deepEqual([readSound(b, 'main').on, readSound(b, 'main').volume], [true, 30]);
  assert.match(await soundVerb(b, 'main', { on: true }, {}, noViews), /^sound on/, 'settings without the field (an older agent): allowed');
});

test('the tool\'s settings carry agentAudio: on by default, from browser_settings, or KRIYA_BROWSER_AGENT_AUDIO=0', async () => {
  const s = state();
  assert.equal(readSettings(s).agentAudio, true);
  await refreshSettings(s, async () => ({ audio: false, agentAudio: false, display: 'headless', displaySites: [] }), true);
  assert.equal(readSettings(s).agentAudio, false);
  await refreshSettings(s, async () => ({ audio: false, display: 'headless', displaySites: [] }), true);
  assert.equal(readSettings(s).agentAudio, true, 'an agent server that doesn\'t send it: allowed');
  const was = process.env.KRIYA_BROWSER_AGENT_AUDIO;
  process.env.KRIYA_BROWSER_AGENT_AUDIO = '0';
  try {
    assert.equal(readSettings(state()).agentAudio, false);
  } finally {
    if (was === undefined) delete process.env.KRIYA_BROWSER_AGENT_AUDIO;
    else process.env.KRIYA_BROWSER_AGENT_AUDIO = was;
  }
});
