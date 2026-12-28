import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  CALIBRATE_MS_DEFAULT,
  HandsFreeDetector,
  PAUSE_SEC_DEFAULT,
  PAUSE_SEC_MAX,
  PAUSE_SEC_MIN,
  clampPauseSec,
  closeCut,
  migrateHandsFreeSetting,
} from '../web/handsfree.js';

// NAT-HANDSFREE1: local silence-based hands-free detection (reusing VadGate + dbfs + calibrateMicDb from
// web/browservoicelib.js), background-noise auto-calibration, TTS mute guard, and legacy VAD settings migration.

const SR = 16000;
const FRAME = 512; // 32 ms at 16 kHz

/** Deterministic pseudo-noise frame at peak amplitude `amp`. */
function noiseFrame(amp: number, seed = 1): Float32Array {
  const out = new Float32Array(FRAME);
  let x = (seed * 1103515245 + 12345) >>> 0;
  for (let i = 0; i < FRAME; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = ((x / 0xffffffff) * 2 - 1) * amp;
  }
  return out;
}

/** Deterministic speech-like sine+harmonic frame at amplitude `amp`. */
function speechFrame(amp: number, idx = 0): Float32Array {
  const out = new Float32Array(FRAME);
  for (let i = 0; i < FRAME; i++) {
    const t = (idx * FRAME + i) / SR;
    out[i] = amp * (0.7 * Math.sin(2 * Math.PI * 220 * t) + 0.3 * Math.sin(2 * Math.PI * 660 * t));
  }
  return out;
}

function feedMs(det: any, ms: number, makeFrame: (i: number) => Float32Array) {
  const n = Math.ceil(ms / 32);
  for (let i = 0; i < n; i++) det.feed(makeFrame(i), SR);
}

describe('NAT-HANDSFREE1: HandsFreeDetector with synthetic audio streams', () => {
  test('calibrates background noise for ~1.5 s then enters listening; noise alone produces zero sends', () => {
    const events: string[] = [];
    let calibrated: any = null;
    const det = new HandsFreeDetector({
      pauseSec: 1.0,
      calibrateMs: 1500,
      onCalibrated: (info: any) => {
        calibrated = info;
        events.push('calibrated');
      },
      onStart: () => events.push('start'),
      onEnd: () => events.push('end'),
    });

    assert.equal(det.state, 'calibrating');
    // Feed 1.6 s of steady fan/AC room noise (~ -48 dBFS)
    feedMs(det, 1600, (i) => noiseFrame(0.005, i + 1));
    assert.equal(det.state, 'listening');
    assert.ok(calibrated, 'onCalibrated fired');
    assert.ok(calibrated.thresholdDb > calibrated.noiseFloorDb, `threshold ${calibrated.thresholdDb} > floor ${calibrated.noiseFloorDb}`);
    assert.deepEqual(events, ['calibrated']);

    // Feed 5 more seconds of background noise: no start, no send
    feedMs(det, 5000, (i) => noiseFrame(0.005, i + 200));
    assert.deepEqual(events, ['calibrated']);
  });

  test('speech then silence produces exactly one start and one send (and no repeat sends)', () => {
    const events: string[] = [];
    const det = new HandsFreeDetector({
      pauseSec: 1.0,
      calibrateMs: 1200,
      onStart: () => events.push('start'),
      onEnd: () => events.push('end'),
    });

    // Calibrate on quiet room noise
    feedMs(det, 1300, (i) => noiseFrame(0.004, i + 1));
    assert.equal(det.state, 'listening');

    // Speak for 0.8 s
    feedMs(det, 800, (i) => speechFrame(0.18, i));
    assert.deepEqual(events, ['start']);

    // Silence for 0.5 s: still below pauseSec (1.0 s), no send yet
    feedMs(det, 500, (i) => noiseFrame(0.004, i + 50));
    assert.deepEqual(events, ['start']);

    // Silence for another 0.7 s (total 1.2 s > 1.0 s): exactly one send
    feedMs(det, 700, (i) => noiseFrame(0.004, i + 100));
    assert.deepEqual(events, ['start', 'end']);

    // Continued silence for 3 s: must not send again
    feedMs(det, 3000, (i) => noiseFrame(0.004, i + 200));
    assert.deepEqual(events, ['start', 'end']);
  });

  test('pause length in seconds controls silence wait (0.8 s vs 2.0 s)', () => {
    const events: string[] = [];
    const det = new HandsFreeDetector({
      pauseSec: 2.0,
      calibrateMs: 1000,
      onStart: () => events.push('start'),
      onEnd: () => events.push('end'),
    });

    feedMs(det, 1100, (i) => noiseFrame(0.003, i + 1));
    feedMs(det, 600, (i) => speechFrame(0.2, i));
    assert.deepEqual(events, ['start']);

    // 1.2 s of silence is not enough for pauseSec = 2.0 s
    feedMs(det, 1200, (i) => noiseFrame(0.003, i + 50));
    assert.deepEqual(events, ['start']);

    // Another 1.0 s of silence (total 2.2 s) triggers send
    feedMs(det, 1000, (i) => noiseFrame(0.003, i + 150));
    assert.deepEqual(events, ['start', 'end']);
  });

  test('TTS playing mutes detection: loud playback produces zero starts and zero sends', () => {
    const events: string[] = [];
    const det = new HandsFreeDetector({
      pauseSec: 0.8,
      calibrateMs: 1000,
      onStart: () => events.push('start'),
      onEnd: () => events.push('end'),
    });

    feedMs(det, 1100, (i) => noiseFrame(0.003, i + 1));
    assert.equal(det.state, 'listening');

    // Kriya's own TTS starts playing
    det.setTtsPlaying(true);
    feedMs(det, 1000, (i) => speechFrame(0.3, i));
    feedMs(det, 1200, (i) => noiseFrame(0.003, i + 100));
    assert.deepEqual(events, [], 'no start or send while TTS is playing');

    // TTS stops; after brief echo guard (~300 ms), user speech works again
    det.setTtsPlaying(false);
    feedMs(det, 350, (i) => noiseFrame(0.003, i + 200));
    feedMs(det, 700, (i) => speechFrame(0.2, i));
    feedMs(det, 1000, (i) => noiseFrame(0.003, i + 300));
    assert.deepEqual(events, ['start', 'end']);
  });

  test('recalibrate() re-measures room noise and raises threshold for a noisier room', () => {
    let lastInfo: any = null;
    const events: string[] = [];
    const det = new HandsFreeDetector({
      pauseSec: 0.8,
      calibrateMs: 1000,
      onCalibrated: (info: any) => (lastInfo = info),
      onStart: () => events.push('start'),
      onEnd: () => events.push('end'),
    });

    // Quiet room first
    feedMs(det, 1100, (i) => noiseFrame(0.002, i + 1));
    const quietThreshold = lastInfo.thresholdDb;

    // Fan turns on (louder background noise) -> re-calibrate
    det.recalibrate();
    assert.equal(det.state, 'calibrating');
    feedMs(det, 1100, (i) => noiseFrame(0.02, i + 50));
    assert.equal(det.state, 'listening');
    assert.ok(lastInfo.thresholdDb > quietThreshold, `louder room threshold ${lastInfo.thresholdDb} > quiet ${quietThreshold}`);

    // Fan noise does not trigger send after recalibration
    feedMs(det, 2000, (i) => noiseFrame(0.02, i + 200));
    assert.deepEqual(events, []);
  });
});

describe('NAT-HANDSFREE1: settings migration and pause-length clamping', () => {
  test('clampPauseSec: 0.5 to 3.0 s in steps of 0.1, 1.0 s for who saved none; a saved value stays', () => {
    assert.equal(PAUSE_SEC_MIN, 0.5);
    assert.equal(PAUSE_SEC_MAX, 3.0);
    assert.equal(PAUSE_SEC_DEFAULT, 1.0);
    assert.equal(CALIBRATE_MS_DEFAULT, 1500);
    assert.equal(clampPauseSec(undefined), 1.0);
    assert.equal(clampPauseSec(null), 1.0);
    assert.equal(clampPauseSec(''), 1.0);
    assert.equal(clampPauseSec('bad'), 1.0);
    assert.equal(clampPauseSec(0.2), 0.5);
    for (const v of ['0.8', '1.2', '0.5', '3']) assert.equal(clampPauseSec(v), Number(v), 'as it was saved');
    assert.equal(clampPauseSec(5.5), 3.0);
    assert.equal(clampPauseSec(1.6), 1.6);
  });

  test('migrateHandsFreeSetting maps legacy VAD / handsFree settings to the new hands-free toggle', () => {
    // Explicit new key always wins
    assert.equal(migrateHandsFreeSetting({ savedNew: '1', savedLegacy: '0', serverStatus: { browser: { autoStop: false } } }), true);
    assert.equal(migrateHandsFreeSetting({ savedNew: '0', savedLegacy: '1', serverStatus: { browser: { autoStop: true } } }), false);
    // Legacy browser localStorage upa.handsFree maps directly
    assert.equal(migrateHandsFreeSetting({ savedNew: null, savedLegacy: '1', serverStatus: null }), true);
    assert.equal(migrateHandsFreeSetting({ savedNew: null, savedLegacy: '0', serverStatus: { browser: { autoStop: true } } }), false);
    // Legacy server/browser/native autoStop or handsFree maps when no localStorage choice exists
    assert.equal(migrateHandsFreeSetting({ savedNew: null, savedLegacy: null, serverStatus: { browser: { autoStop: true } } }), true);
    assert.equal(migrateHandsFreeSetting({ savedNew: null, savedLegacy: null, serverStatus: { native: { autoStop: true } } }), true);
    assert.equal(migrateHandsFreeSetting({ savedNew: null, savedLegacy: null, serverStatus: { browser: { handsFree: true } } }), true);
    assert.equal(migrateHandsFreeSetting({ savedNew: null, savedLegacy: null, serverStatus: { engine: 'servers' } }), false);
  });
});

describe('the measuring tells how far it is', () => {
  test('progress goes from 0 to 1 with the sound that was measured, waits while Kriya speaks, and starts again', () => {
    const det: any = new HandsFreeDetector({ calibrateMs: 1500 } as any);
    const room = (ms: number) => { for (let t = 0; t < ms; t += 32) det.feed(new Float32Array(512).fill(0.002), 16000); };
    assert.equal(det.progress, 0);
    room(750);
    assert.ok(Math.abs(det.progress - 0.5) < 0.03, String(det.progress));
    det.setTtsPlaying(true);
    const half = det.progress;
    room(500);
    assert.equal(det.progress, half);
    det.setTtsPlaying(false);
    det.setPauseSec(1.4); // changed meanwhile: nothing is measured again
    assert.equal(det.progress, half);
    room(1200);
    assert.equal(det.state, 'listening');
    assert.equal(det.progress, 1);
    assert.equal(det.gate.silenceFrames, Math.ceil(1400 / 32));
    det.recalibrate();
    assert.equal(det.progress, 0);
  });
});

describe('COMPANION1: someone already talks while the room is measured (keepHeard, only Companion asks for it)', () => {
  const run = (keepHeard: boolean, talkFrom: number, talkMs: number, room = 0.002) => {
    const starts: number[] = [];
    const cal: any[] = [];
    const det: any = new HandsFreeDetector({ keepHeard, onStart: (ago?: number) => void starts.push(ago ?? 0), onCalibrated: (i: any) => void cal.push(i) } as any);
    const talk = (i: number) => i * 32 >= talkFrom && i * 32 < talkFrom + talkMs;
    feedMs(det, 3000, (i) => (talk(i) ? speechFrame(i % 8 < 5 ? 0.3 : 0.1, i) : noiseFrame(room, i)));
    return { det, starts, cal };
  };
  test('without it, as Kriya’s own hands-free is: the threshold goes far up, and what was said meanwhile is gone', () => {
    const { det, starts } = run(false, 100, 1700);
    assert.ok(det.thresholdDb >= -20, String(det.thresholdDb));
    assert.deepEqual(starts.filter((ago) => ago > 0), []);
  });
  test('with it: the room is measured between the words, and the sentence starts a take, told how long ago it began', () => {
    const { det, starts, cal } = run(true, 250, 1700);
    assert.ok(det.thresholdDb <= -40, String(det.thresholdDb));
    assert.equal(cal[0].clean, false);
    assert.equal(starts.length, 1);
    // Talk from 250 ms, seven loud frames to be sure, measured until 1504 ms.
    assert.ok(Math.abs(starts[0]! - 1024) <= 64, `${starts[0]} ms ago`);
  });
  test('one word that was over before the measuring was: it starts a take too', () => {
    assert.equal(run(true, 200, 400).starts.length, 1);
  });
  test('talk without any gap: the threshold stays under the voice', () => {
    const { det, starts } = run(true, 0, 3000);
    assert.ok(det.thresholdDb <= -25, String(det.thresholdDb));
    assert.equal(starts.length, 1);
  });
  test('a microphone that opens with silence, then a loud steady room: that is no voice; the same threshold as without it', () => {
    for (const silentMs of [100, 300, 450]) {
      const of = (keepHeard: boolean) => {
        const starts: number[] = [];
        const det: any = new HandsFreeDetector({ keepHeard, onStart: (ago?: number) => void starts.push(ago ?? 0) } as any);
        feedMs(det, 6000, (i) => (i * 32 < silentMs ? new Float32Array(512) : noiseFrame(0.03, i)));
        return { starts, thresholdDb: det.thresholdDb };
      };
      assert.deepEqual(of(true).starts, [], `${silentMs} ms: it took the room for a voice, and that take never ended`);
      assert.equal(of(true).thresholdDb, of(false).thresholdDb);
    }
  });
  test('a quiet, a noisy and a very loud steady room, nobody talking: the same threshold with and without it, no take', () => {
    for (const room of [0.002, 0.03, 0.12]) {
      const [a, b] = [run(false, 9e9, 0, room), run(true, 9e9, 0, room)];
      assert.equal(a.det.thresholdDb, b.det.thresholdDb);
      assert.equal(b.cal[0].clean, true);
      assert.deepEqual(b.starts, []);
    }
  });
});

describe('COMPANION1: closeCut, the same take nearer to its words', () => {
  const take = (lead: number, talk: number, end: number, amp = 0.2) => {
    const x = new Float32Array(Math.round((lead + talk + end) * SR));
    for (let i = 0; i < x.length; i++) x[i] = Math.sin(i * 1.7) * 0.001;
    for (let i = Math.round(lead * SR); i < (lead + talk) * SR; i++) x[i] = Math.sin(i / 8) * amp;
    return x;
  };
  test('0.3 s before the first sound and 0.5 s after the last; soft sound just under the threshold counts too', () => {
    const cut = closeCut(take(0.8, 0.4, 1.2), { thresholdDb: -45, before: 0.3, after: 0.5 })!;
    assert.ok(Math.abs(cut.length / SR - 1.2) < 0.07, String(cut.length / SR));
    assert.ok(closeCut(take(0.8, 0.4, 1.2, 0.0068), { thresholdDb: -45, before: 0.3, after: 0.5 }), 'about -46 dB');
  });
  test('never longer than the take; nothing loud in it: null', () => {
    const x = take(0.1, 0.4, 0.1);
    assert.equal(closeCut(x, { thresholdDb: -45, before: 0.3, after: 0.5 })!.length, x.length);
    assert.equal(closeCut(take(1, 0, 1), { thresholdDb: -45, before: 0.3, after: 0.5 }), null);
  });
});

describe('COMPANION1: a word just long enough to start a take (“Stop.”)', () => {
  const ends = (o: object) => {
    let n = 0;
    const det = new HandsFreeDetector({ skipCalibration: true, initialThresholdDb: -45, onEnd: () => void n++, ...o } as any);
    feedMs(det, 4000, (i) => (i >= 10 && i < 18 ? speechFrame(0.25, i) : noiseFrame(0.001, i)));
    return n;
  };
  test('Kriya’s own hands-free, unchanged: that take waits for more speech', () => assert.equal(ends({}), 0));
  test('Companion’s: it ends after the pause like any other', () => assert.equal(ends({ minSpeechMs: 200 }), 1));
});

describe('OSVOICE1: a take’s own detector knows that a voice started it', () => {
  // The listener and the take cut the sound into frames at different places: a short word only just over the threshold may
  // start the one and not the other, which then never saw a beginning, and so no end.
  const missed = (tell: boolean) => {
    let n = 0;
    const det = new HandsFreeDetector({ skipCalibration: true, initialThresholdDb: -45, minSpeechMs: 200, onEnd: () => void n++ }) as any;
    feedMs(det, 600, (i) => (i >= 10 && i < 16 ? speechFrame(0.25, i) : noiseFrame(0.001, i))); // one frame too few
    assert.equal(det.speaking, false);
    if (tell) det.begun();
    feedMs(det, 4000, (i) => noiseFrame(0.001, i));
    return n;
  };
  test('not told: such a take never ends', () => assert.equal(missed(false), 0));
  test('told (begun): it ends after the pause', () => assert.equal(missed(true), 1));
  test('begun changes nothing about a take whose start was seen', () => {
    let n = 0;
    const det = new HandsFreeDetector({ skipCalibration: true, initialThresholdDb: -45, onEnd: () => void n++ }) as any;
    feedMs(det, 1000, (i) => speechFrame(0.25, i));
    const { speech, below } = det.gate;
    det.begun();
    assert.deepEqual([det.gate.speech, det.gate.below], [speech, below]);
  });
});
