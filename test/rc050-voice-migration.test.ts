import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// RC 0.5.0 residual 3 (rc050-integrate REPORT §6): a native install set up before f5c7a28 saved
// `voice.native.tts: 'supertonic-3'`, the old default, the moment its voice settings were written (onEnableNative wrote
// the whole defaults object). f5c7a28 made the default 'auto' (Kitten TTS nano on a low-memory PC), but a saved model
// wins, so oldwindows (3.5 GB) kept Supertonic 3 (399 MB). One time, on a low-memory profile, a saved 'supertonic-3'
// that the user never picked goes back to 'auto', with a notice. one.json kept no record of who chose the model, so:
// from 0.5.0 on, a model chosen in Settings → Voice is marked (native.ttsPicked); a 'supertonic-3' without the mark was
// written before 0.5.0 by the old default, and is not the user's choice.
//
// Real data: test/fixtures/oldwindows-vox1/voice-autosetup.json is oldwindows' own file (/shared/host-jobs/
// oldwin-hang-logs/logs/): models.tts 'supertonic-3' on the 3.5 GB PC. Its one.json was not captured; SAVED_VOICE is the
// voice object the native builds before f5c7a28 wrote for such an install: onEnableNative's { mode: 'native',
// native: { ...NATIVE_VOICE_DEFAULTS (c4cc59c^: tts DEFAULT_TTS = 'supertonic-3'), backend: 'auto' } }, settleAutoStop's
// browser.autoStop (false: set up after 0.4.4) and settleAsr's browser.asr (moonshine-base, once setup was done).

const HOME = tmpDir('upa-rc050-voicemig-');
Object.assign(process.env, {
  KRIYA_MODE: 'one',
  KRIYA_RUNTIME: 'native',
  KRIYA_VOICE_AUTO_SETUP: '0',
  UPA_HOME: path.join(HOME, 'agent'),
  UPA_SHARED_DIR: path.join(HOME, 'shared'),
  KRIYA_ONE_CLI: '0',
  UPA_NO_AGENTS: '1',
  UPA_AGENT_NAME: 'Test',
});
fs.mkdirSync(path.join(HOME, 'shared'), { recursive: true });
const one = await import('../server/one.ts');
after(() => fs.rmSync(HOME, { recursive: true, force: true }));

const REAL_AUTOSETUP = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'oldwindows-vox1', 'voice-autosetup.json'), 'utf8'));
const OLD_NATIVE = { backend: 'auto', ep: 'auto', idleExitMin: 0, asr: 'auto', tts: 'supertonic-3', ttsVoice: '', language: 'en', autoStop: false, handsFree: false };
const SAVED_VOICE = { mode: 'native', asr: null, tts: null, browser: { autoStop: false, asr: 'moonshine-base' }, native: OLD_NATIVE };
const NOTICE = "Kriya switched the speaking voice to Kitten nano (23 MB) to suit this computer's memory; change it in Settings → Voice → Models.";

const withRam = <T>(gb: string | undefined, fn: () => T): T => {
  const was = process.env.KRIYA_VOICE_RAM_GB;
  if (gb === undefined) delete process.env.KRIYA_VOICE_RAM_GB;
  else process.env.KRIYA_VOICE_RAM_GB = gb;
  try {
    return fn();
  } finally {
    if (was === undefined) delete process.env.KRIYA_VOICE_RAM_GB;
    else process.env.KRIYA_VOICE_RAM_GB = was;
  }
};
const onePath = () => path.join(HOME, 'agent', '.one', 'one.json');
const oneJson = () => JSON.parse(fs.readFileSync(onePath(), 'utf8'));
/** An install as the earlier build left it: its one.json with this voice object (after a first init made the rest). */
const installWith = (voice: unknown) => {
  one.init();
  one.takeNotices();
  const j = oneJson();
  j.voice = structuredClone(voice);
  j.setupDone = true;
  fs.writeFileSync(onePath(), JSON.stringify(j));
};

test('the real oldwindows setup state: Supertonic 3 on the 3.5 GB PC (what this migration is for)', () => {
  assert.deepEqual(REAL_AUTOSETUP.models, { asr: 'moonshine-tiny', tts: 'supertonic-3' });
  assert.equal(one.OLD_NATIVE_TTS_DEFAULT, 'supertonic-3');
  assert.equal(one.NATIVE_VOICE_DEFAULTS.tts, 'auto');
});

test('settleLowRamTts: on a low-memory PC the old default, never picked, goes back to auto (once); nothing else changes', () => {
  const r = one.settleLowRamTts(structuredClone(SAVED_VOICE) as never, true);
  assert.equal(r.switched, true);
  assert.equal(r.voice.native!.tts, 'auto');
  assert.deepEqual({ ...r.voice.native, tts: 'supertonic-3' }, OLD_NATIVE, 'only the speaking model changes');
  assert.deepEqual(r.voice.browser, SAVED_VOICE.browser);
  // Once: what it wrote is no longer the old default.
  assert.equal(one.settleLowRamTts(r.voice, true).switched, false);
});

test('settleLowRamTts keeps: a normal PC, a model the user picked, any other model, no native settings', () => {
  assert.equal(one.settleLowRamTts(structuredClone(SAVED_VOICE) as never, false).switched, false);
  const picked = { ...SAVED_VOICE, native: { ...OLD_NATIVE, ttsPicked: true } };
  assert.equal(one.settleLowRamTts(picked as never, true).voice.native!.tts, 'supertonic-3');
  for (const tts of ['kokoro', 'kitten-nano', 'auto']) assert.equal(one.settleLowRamTts({ ...SAVED_VOICE, native: { ...OLD_NATIVE, tts } } as never, true).switched, false, tts);
  assert.equal(one.settleLowRamTts({ mode: 'browser', asr: null, tts: null } as never, true).switched, false);
});

test('a model chosen in Settings → Voice is marked as picked; saving other settings is not a pick', () => {
  // The panel (web/one/cards/voicemap.js) posts the whole panel, the unchanged model included.
  const same = one.checkNativeVoice({ ...OLD_NATIVE, language: 'hi' }, OLD_NATIVE as never);
  assert.equal(same.tts, 'supertonic-3');
  assert.ok(!same.ttsPicked, 'the same model posted back with another change is not a choice');
  const chose = one.checkNativeVoice({ ...OLD_NATIVE, tts: 'supertonic-3' }, { ...OLD_NATIVE, tts: 'auto' } as never);
  assert.equal(chose.ttsPicked, true);
  // Kept by later saves.
  assert.equal(one.checkNativeVoice({ ...chose, language: 'en' }, chose).ttsPicked, true);
});

test('oldwindows after the update (3.5 GB): the start switches to Kitten nano once, saves it, and posts the notice once', () => {
  withRam('3.5', () => {
    installWith(SAVED_VOICE);
    one.init(); // the first start of 0.5.0
    assert.equal(oneJson().voice.native.tts, 'auto', 'one.json now says auto');
    assert.deepEqual({ ...oneJson().voice.native, tts: 'supertonic-3' }, OLD_NATIVE);
    assert.equal(one.nativeVoice()!.tts, 'auto');
    assert.deepEqual(one.takeNotices(), [NOTICE]);
    one.init(); // the next start
    assert.deepEqual(one.takeNotices(), [], 'the notice is posted once');
    assert.equal(oneJson().voice.native.tts, 'auto');
  });
});

test('after the switch, picking Supertonic 3 again in Settings sticks on later starts', () => {
  withRam('3.5', () => {
    installWith(SAVED_VOICE);
    one.init();
    one.takeNotices();
    const j = oneJson();
    j.voice.native = one.checkNativeVoice({ ...j.voice.native, tts: 'supertonic-3' }, j.voice.native);
    fs.writeFileSync(onePath(), JSON.stringify(j));
    one.init();
    assert.equal(oneJson().voice.native.tts, 'supertonic-3');
    assert.deepEqual(one.takeNotices(), []);
  });
});

test('a normal PC (16 GB) keeps Supertonic 3 and gets no notice', () => {
  withRam('16', () => {
    installWith(SAVED_VOICE);
    one.init();
    assert.equal(oneJson().voice.native.tts, 'supertonic-3');
    assert.deepEqual(one.takeNotices(), []);
  });
});

test('voice not on the native service (browser, off): the model is switched quietly, no notice', () => {
  withRam('3.5', () => {
    installWith({ ...SAVED_VOICE, mode: 'off' });
    one.init();
    assert.equal(oneJson().voice.native.tts, 'auto');
    assert.deepEqual(one.takeNotices(), []);
  });
});

test('the server posts the start-up notices in the chat once the chat store is loaded (main.ts)', () => {
  const main = fs.readFileSync(path.join(import.meta.dirname, '..', 'server', 'main.ts'), 'utf8');
  const load = main.indexOf('store.load();');
  const post = main.indexOf('one.takeNotices()');
  assert.ok(load > 0 && post > load, 'after store.load()');
  assert.match(main.slice(post, post + 200), /store\.postChat\('event'/);
});
