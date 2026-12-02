import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';

// web/gamepad-map.js: the gamepad's button map and the engine that turns Gamepad API snapshots into actions (dead
// zones, analog scrolling, repeats, hold-to-approve, push to talk, the remap capture). Pure, so it runs here; the
// browser test (gamepad-browser.test.ts) drives the real panel with a fake navigator.getGamepads.
const M = await import(path.join(import.meta.dirname, '..', 'web', 'gamepad-map.js'));

/** A standard-mapping snapshot: 17 buttons, 4 axes. down: button indices held; axes / values override. */
function snap(down: number[] = [], axes: number[] = [0, 0, 0, 0], values: Record<number, number> = {}) {
  return {
    mapping: 'standard',
    axes,
    buttons: Array.from({ length: 17 }, (_, i) => {
      const v = values[i] ?? (down.includes(i) ? 1 : 0);
      return { pressed: down.includes(i) || v > 0.5, value: v };
    }),
  };
}
const B = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, View: 8, Start: 9, L3: 10, R3: 11, Up: 12, Down: 13, Left: 14, Right: 15, Guide: 16 };

/** Run an engine through snapshots at fixed steps; returns every event. */
function drive(e: any, frames: [ReturnType<typeof snap>, number][]) {
  const out: any[] = [];
  for (const [s, t] of frames) out.push(...e.step(s, t));
  return out;
}
const presses = (ev: any[]) => ev.filter((x) => x.type === 'press').map((x) => x.action);
const scrolled = (ev: any[], target: string) => ev.filter((x) => x.type === 'scroll' && x.target === target).reduce((a, x) => a + x.px, 0);

/** An engine already past its first (ignored) snapshot at t=0. */
function engine(cfg?: any) {
  const e = M.createPadEngine(cfg);
  e.step(snap(), 0);
  return e;
}

describe('the default map', () => {
  test('the proposed layout: A talk, B cancel, X send, Y review, bumpers tabs, Start / View hold, Guide legend', () => {
    const m = M.DEFAULT_MAP;
    assert.equal(m[B.A], 'talk');
    assert.equal(m[B.B], 'cancel');
    assert.equal(m[B.X], 'send');
    assert.equal(m[B.Y], 'review');
    assert.equal(m[B.LB], 'prev-tab');
    assert.equal(m[B.RB], 'next-tab');
    assert.equal(m[B.LT], 'fast-up');
    assert.equal(m[B.RT], 'fast-down');
    assert.equal(m[B.Start], 'approve');
    assert.equal(m[B.View], 'changes');
    assert.equal(m[B.Guide], 'legend');
    assert.equal(m[B.L3], 'legend', 'the left stick click too: some systems keep Guide for themselves');
    assert.deepEqual([m[B.Up], m[B.Down], m[B.Left], m[B.Right]], ['focus-up', 'focus-down', 'focus-left', 'focus-right']);
  });

  test('labels for buttons and actions', () => {
    assert.equal(M.buttonLabel(B.Start), 'Menu ≡');
    assert.equal(M.buttonLabel(B.View), 'View');
    assert.equal(M.buttonShort(B.View), 'View');
    assert.equal(M.buttonShort(B.Start), '≡');
    assert.equal(M.buttonLabel(B.Up), 'D-pad ↑');
    assert.equal(M.buttonLabel(30), 'Button 30');
    assert.match(M.actionLabel('approve'), /hold/i);
  });
});

describe('saved map', () => {
  const mem = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
  };

  test('nothing saved: the defaults; saved: what was saved, cleaned', () => {
    const s = mem();
    assert.deepEqual(M.loadPadConfig(s).buttons, M.DEFAULT_MAP);
    const cfg = M.savePadConfig(s, { buttons: { 0: 'send', 2: 'talk', 99: 'nope', 5: 'bogus' }, speed: 'fast', invert: true });
    assert.deepEqual(cfg.buttons, { 0: 'send', 2: 'talk' }, 'unknown buttons and actions dropped');
    const back = M.loadPadConfig(s);
    assert.deepEqual(back, cfg);
    assert.equal(back.speed, 'fast');
    assert.equal(back.invert, true);
  });

  test('Gamepad control (item 99): on by default; off is saved and survives a reload; only a real false turns it off', () => {
    const s = mem();
    assert.equal(M.loadPadConfig(s).enabled, true);
    M.savePadConfig(s, { ...M.loadPadConfig(s), enabled: false });
    assert.equal(M.loadPadConfig(s).enabled, false);
    assert.deepEqual(M.loadPadConfig(s).buttons, M.DEFAULT_MAP, 'the map is kept');
    assert.equal(M.cleanPadConfig({ enabled: 'no' }).enabled, true);
    assert.equal(M.cleanPadConfig({ enabled: 0 }).enabled, true);
    // A map saved by b23 (no field): on.
    s.setItem(M.PAD_KEY, JSON.stringify({ v: 1, buttons: { 0: 'talk' }, speed: 'slow', invert: false }));
    assert.equal(M.loadPadConfig(s).enabled, true);
  });

  test('garbage in storage: the defaults', () => {
    const s = mem();
    s.setItem(M.PAD_KEY, '{nope');
    assert.deepEqual(M.loadPadConfig(s).buttons, M.DEFAULT_MAP);
    assert.equal(M.loadPadConfig(null).speed, 'normal');
  });

  test('assign moves an action to a button: the button\'s old action is dropped, one button per action', () => {
    const b = M.assign(M.DEFAULT_MAP, 'approve', B.R3);
    assert.equal(b[B.R3], 'approve');
    assert.equal(b[B.Start], undefined, 'approve left Start');
    const c = M.assign(M.DEFAULT_MAP, 'send', B.A);
    assert.equal(c[B.A], 'send');
    assert.equal(c[B.X], undefined);
    assert.equal(Object.values(c).includes('talk'), false, 'A no longer talks');
    // legend may sit on two buttons by default; assigning it keeps only the new one.
    const d = M.assign(M.DEFAULT_MAP, 'legend', B.R3);
    assert.deepEqual(Object.entries(d).filter(([, a]) => a === 'legend').map(([k]) => Number(k)), [B.R3]);
    assert.deepEqual(M.buttonsFor(M.DEFAULT_MAP, 'legend'), [B.L3, B.Guide]);
  });
});

describe('dead zone and curve', () => {
  test('inside the dead zone: nothing; at full tilt: 1; signed', () => {
    assert.equal(M.shape(0.1), 0);
    assert.equal(M.shape(-M.DEAD_ZONE), 0);
    assert.equal(M.shape(1), 1);
    assert.equal(M.shape(-1), -1);
    const half = M.shape(0.6);
    assert.ok(half > 0 && half < 0.6, 'the curve is gentle near the centre');
    assert.ok(M.shape(0.9) > M.shape(0.6));
  });
});

describe('the engine', () => {
  test('the first snapshot never fires: buttons already down wait for their release', () => {
    const e = M.createPadEngine();
    assert.deepEqual(e.step(snap([B.A, B.Start]), 0), []);
    const ev = drive(e, [[snap([B.A, B.Start]), 16], [snap([B.A, B.Start]), 1500]]);
    assert.deepEqual(presses(ev), [], 'held from before: no talk, no approve');
    assert.equal(ev.filter((x) => x.type === 'hold').length, 0);
    const ev2 = drive(e, [[snap(), 1600], [snap([B.A]), 1700]]);
    assert.deepEqual(presses(ev2), ['talk'], 'a fresh press works');
  });

  test('a tap fires once on the way down; the release reports how long it was held', () => {
    const e = engine();
    const ev = drive(e, [[snap([B.X]), 10], [snap([B.X]), 30], [snap([B.X]), 60], [snap(), 90]]);
    assert.deepEqual(presses(ev), ['send']);
    const rel = ev.find((x) => x.type === 'release');
    assert.equal(rel.action, 'send');
    assert.equal(rel.heldMs, 80);
  });

  test('push to talk: held long enough, the release sends', () => {
    assert.equal(M.pttSends(M.PTT_MS - 1), false);
    assert.equal(M.pttSends(M.PTT_MS), true);
    const e = engine();
    const ev = drive(e, [[snap([B.A]), 100], [snap([B.A]), 500], [snap([B.A]), 900], [snap(), 1000]]);
    assert.deepEqual(presses(ev), ['talk']);
    assert.equal(ev.find((x) => x.type === 'release').heldMs, 900);
  });

  test('hold to approve: progress, then approve exactly once at HOLD_MS', () => {
    const e = engine();
    const frames: [any, number][] = [];
    for (let t = 100; t <= 1400; t += 50) frames.push([snap([B.Start]), t]);
    frames.push([snap(), 1450]);
    const ev = drive(e, frames);
    assert.deepEqual(presses(ev), ['approve'], 'one approve');
    const holds = ev.filter((x) => x.type === 'hold');
    assert.ok(holds.length > 5, 'progress while held');
    for (let i = 1; i < holds.length; i++) assert.ok(holds[i].progress >= holds[i - 1].progress, 'progress only grows');
    // It fires when the hold reaches HOLD_MS (started at 100), not before.
    const before = drive(M.createPadEngine(), [[snap(), 0], [snap([B.Start]), 100], [snap([B.Start]), 100 + M.HOLD_MS - 1]]);
    assert.deepEqual(presses(before), []);
    const end = ev.find((x) => x.type === 'hold-end');
    assert.equal(end.done, true);
  });

  test('no approve on a tap, nor on a hold let go early: a hint instead', () => {
    const e = engine();
    const ev = drive(e, [[snap([B.Start]), 100], [snap([B.Start]), 200], [snap(), 250]]);
    assert.deepEqual(presses(ev), []);
    const end = ev.find((x) => x.type === 'hold-end');
    assert.deepEqual([end.action, end.done, end.reason], ['approve', false, 'released']);
    const e2 = engine();
    const ev2 = drive(e2, [[snap([B.View]), 100], [snap([B.View]), 500], [snap([B.View]), 900], [snap(), 1050]]);
    assert.deepEqual(presses(ev2), [], 'request changes needs the full hold too');
    assert.equal(ev2.find((x) => x.type === 'hold-end').reason, 'released');
  });

  test('a hold is called off when another button joins (a chord is not deliberate)', () => {
    const e = engine();
    const ev = drive(e, [[snap([B.Start]), 100], [snap([B.Start]), 600], [snap([B.Start, B.A]), 650], [snap([B.Start, B.A]), 1300], [snap([B.Start]), 1600], [snap([B.Start]), 2200], [snap([B.Start]), 2900]]);
    assert.equal(presses(ev).includes('approve'), false);
    assert.equal(ev.find((x) => x.type === 'hold-end').reason, 'chord');
    // Holding on after the chord doesn't resume it: let go and hold again.
    const ev2 = drive(e, [[snap(), 3000], [snap([B.Start]), 3100], [snap([B.Start]), 3500], [snap([B.Start]), 3100 + M.HOLD_MS]]);
    assert.deepEqual(presses(ev2), ['approve']);
  });

  test('a long gap (the tab was in the background) cancels a running hold rather than completing it', () => {
    const e = engine();
    const ev = drive(e, [[snap([B.Start]), 100], [snap([B.Start]), 400], [snap([B.Start]), 4000]]);
    assert.deepEqual(presses(ev), []);
    assert.equal(ev.find((x) => x.type === 'hold-end').reason, 'gap');
  });

  test('approve stays hold-only whichever button it is remapped to', () => {
    const e = engine({ buttons: M.assign(M.DEFAULT_MAP, 'approve', B.A) });
    const ev = drive(e, [[snap([B.A]), 100], [snap(), 150]]);
    assert.deepEqual(presses(ev), [], 'a tap of A (now approve) approves nothing');
  });

  test('reset() drops a hold and waits for the buttons to be let go', () => {
    const e = engine();
    drive(e, [[snap([B.Start]), 100], [snap([B.Start]), 500]]);
    const r = e.reset();
    assert.equal(r.find((x: any) => x.type === 'hold-end')?.reason, 'reset');
    const ev = drive(e, [[snap([B.Start]), 600], [snap([B.Start]), 1200], [snap([B.Start]), 1800]]);
    assert.deepEqual(presses(ev), [], 'still down from before the reset');
  });

  test('resume after a pause in polling (item 99): buttons already held, seen before or not, wait for their release', () => {
    // The panel stops reading the pad while Kriya is minimised / in game mode and resets the engine when it is in use
    // again. Whatever the user is holding in the game at that moment (A, Menu, a bumper) must not act.
    const e = engine();
    drive(e, [[snap([B.X]), 100], [snap([B.X]), 150]]); // X seen held before the pause
    e.reset(); // the pause
    // Back in use 30 s later: X still held, and A + Menu + RB pressed during the pause (never seen).
    const held = snap([B.X, B.A, B.Start, B.RB]);
    const ev = drive(e, [[held, 30_000], [held, 30_016], [held, 30_500], [held, 31_200], [held, 32_000]]);
    assert.deepEqual(presses(ev), [], 'nothing fires: no talk, no send, no approve, no tab');
    assert.equal(ev.filter((x) => x.type === 'hold').length, 0, 'no hold ring either');
    // Let go, then a fresh press works as usual.
    const ev2 = drive(e, [[snap(), 32_100], [snap([B.A]), 32_200], [snap(), 32_300]]);
    assert.deepEqual(presses(ev2), ['talk']);
  });

  test('reset({fresh}) (item 101): the pad just handed over on a press: that press counts; a plain reset still waits', () => {
    // After a reconnect the browser shows the pad only once a button is pressed in the focused page, so the very first
    // snapshot already has it down. b24 dropped it as held; the panel now resets with fresh for a pad that appeared on
    // its own while Kriya was in use.
    const e = engine();
    e.reset({ fresh: true });
    assert.deepEqual(presses(drive(e, [[snap([B.A]), 100], [snap([B.A]), 150], [snap(), 200]])), ['talk'], 'the press that showed the pad');
    // A plain reset (back from a game) after it: held buttons wait, as before.
    e.reset();
    assert.deepEqual(presses(drive(e, [[snap([B.A]), 300], [snap([B.A]), 400]])), [], 'held when the gate opened: nothing');
    // fresh does not clear what was already stale: still waits for A's release, but a new press of B counts.
    e.reset({ fresh: true });
    assert.deepEqual(presses(drive(e, [[snap([B.A, B.B]), 500], [snap([B.A, B.B]), 600], [snap(), 700]])), ['cancel'], 'B new, A stale');
    // Only the next first snapshot is fresh.
    assert.deepEqual(presses(drive(e, [[snap([B.A]), 800], [snap(), 900]])), ['talk']);
  });

  test('repeat: a held bumper steps again after the delay, then at a steady rate', () => {
    const e = engine();
    const frames: [any, number][] = [];
    for (let t = 0; t <= 1200; t += 20) frames.push([snap([B.RB]), 100 + t]);
    const ev = drive(e, frames);
    const n = presses(ev).filter((a) => a === 'next-tab').length;
    const expect = 1 + Math.floor((1200 - M.REPEAT_DELAY) / M.REPEAT_EVERY) + 1;
    assert.ok(n >= expect - 1 && n <= expect, `${n} steps (≈${expect})`);
    assert.ok(ev.filter((x) => x.type === 'press' && x.repeat).length === n - 1, 'all but the first are repeats');
    // A D-pad direction repeats too; a tap doesn't.
    const e2 = engine();
    assert.deepEqual(presses(drive(e2, [[snap([B.Down]), 100], [snap(), 200]])), ['focus-down']);
    // Talk never repeats.
    const e3 = engine();
    const f3: [any, number][] = [];
    for (let t = 100; t <= 2000; t += 20) f3.push([snap([B.A]), t]);
    assert.deepEqual(presses(drive(e3, f3)), ['talk']);
  });

  test('left stick scrolls the chat, right stick the canvas, smooth, outside the dead zone only', () => {
    const e = engine();
    // Inside the dead zone: nothing at all.
    const still = drive(e, [[snap([], [0, 0.12, 0, -0.1]), 16], [snap([], [0, 0.12, 0, -0.1]), 32]]);
    assert.equal(still.filter((x) => x.type === 'scroll').length, 0);
    // Left stick down for 1 s at full tilt: the chat moves down by the stick speed, the canvas not at all.
    const frames: [any, number][] = [];
    for (let t = 48; t <= 1048; t += 16) frames.push([snap([], [0, 1, 0, 0]), t]);
    const ev = drive(e, frames);
    const chat = scrolled(ev, 'chat');
    assert.ok(Math.abs(chat - M.SPEEDS.normal) < M.SPEEDS.normal * 0.05, `chat ${chat}`);
    assert.equal(scrolled(ev, 'canvas'), 0);
    // Right stick up: the canvas goes up (negative).
    const e2 = engine();
    const f2: [any, number][] = [];
    for (let t = 16; t <= 500; t += 16) f2.push([snap([], [0, 0, 0, -1]), t]);
    const ev2 = drive(e2, f2);
    assert.ok(scrolled(ev2, 'canvas') < -M.SPEEDS.normal * 0.4);
    assert.equal(scrolled(ev2, 'chat'), 0);
  });

  test('half tilt scrolls slower than full tilt; speed and invert from the settings', () => {
    const run = (cfg: any, v: number) => {
      const e = engine(cfg);
      const f: [any, number][] = [];
      for (let t = 16; t <= 1000; t += 16) f.push([snap([], [0, v, 0, 0]), t]);
      return scrolled(drive(e, f), 'chat');
    };
    assert.ok(run(undefined, 0.5) < run(undefined, 1) / 2);
    assert.ok(run({ speed: 'fast' }, 1) > run(undefined, 1));
    assert.ok(run({ speed: 'slow' }, 1) < run(undefined, 1));
    assert.ok(run({ invert: true }, 1) < 0, 'inverted: down on the stick scrolls up');
  });

  test('a long gap between snapshots does not jump the page', () => {
    const e = engine();
    e.step(snap([], [0, 1, 0, 0]), 16);
    const ev = e.step(snap([], [0, 1, 0, 0]), 5016);
    assert.ok(scrolled(ev, 'chat') <= M.SPEEDS.normal * (M.MAX_DT / 1000) + 0.01);
  });

  test('triggers: analog fast scroll of the canvas, by how far they are pulled', () => {
    const e = engine();
    const f: [any, number][] = [];
    for (let t = 16; t <= 1000; t += 16) f.push([snap([], undefined, { [B.RT]: 1 }), t]);
    const full = scrolled(drive(e, f), 'canvas');
    assert.ok(full > M.SPEEDS.normal * 1.5, `fast: ${full}`);
    const e2 = engine();
    const f2: [any, number][] = [];
    for (let t = 16; t <= 1000; t += 16) f2.push([snap([], undefined, { [B.RT]: 0.4 }), t]);
    const light = scrolled(drive(e2, f2), 'canvas');
    assert.ok(light > 0 && light < full / 2, `lightly pulled: ${light}`);
    const e3 = engine();
    const f3: [any, number][] = [];
    for (let t = 16; t <= 300; t += 16) f3.push([snap([], undefined, { [B.LT]: 1 }), t]);
    const ev3 = drive(e3, f3);
    assert.ok(scrolled(ev3, 'canvas') < 0, 'LT goes up');
    assert.deepEqual(presses(ev3), [], 'a trigger used for scrolling is no press');
    // Resting trigger noise: nothing.
    const e4 = engine();
    assert.equal(scrolled(drive(e4, [[snap([], undefined, { [B.RT]: 0.03 }), 16], [snap([], undefined, { [B.RT]: 0.03 }), 32]]), 'canvas'), 0);
  });

  test('capture (the remap screen): waits for every button to be let go, then the next press is the answer and nothing fires', () => {
    const e = engine();
    e.step(snap([B.A]), 10); // A pressed to click "Change"
    e.capture(true);
    const ev = drive(e, [[snap([B.A]), 30], [snap(), 50], [snap([B.Start]), 70], [snap([B.Start]), 1500]]);
    assert.deepEqual(ev.filter((x) => x.type === 'captured').map((x) => x.button), [B.Start]);
    assert.deepEqual(presses(ev), [], 'no action while capturing');
    assert.equal(ev.filter((x) => x.type === 'hold').length, 0);
    assert.equal(e.capturing(), false, 'capture ends with the answer');
    // The captured button's release fires nothing either.
    const after = drive(e, [[snap(), 1600]]);
    assert.deepEqual(after.filter((x) => x.type === 'release'), []);
  });

  test('capture with nothing held: the very next press is the answer, even in the first snapshot after', () => {
    const e = engine();
    e.step(snap(), 10);
    e.capture(true);
    const ev = e.step(snap([B.R3]), 20);
    assert.deepEqual(ev.filter((x: any) => x.type === 'captured').map((x: any) => x.button), [B.R3]);
  });

  test('a non-standard pad still works by index; a missing button is up', () => {
    const e = engine();
    const s = { mapping: '', axes: [0, 0], buttons: [{ pressed: true, value: 1 }] };
    assert.deepEqual(presses(e.step(s, 10)), ['talk']);
    assert.deepEqual(e.step({ mapping: '', axes: [], buttons: [] }, 20).filter((x: any) => x.type === 'press'), []);
  });
});

describe('focus navigation', () => {
  // A column of approval-card buttons, and a row of tabs above it.
  const rects = [
    { x: 0, y: 0, w: 100, h: 40 }, // 0 tab
    { x: 110, y: 0, w: 100, h: 40 }, // 1 tab
    { x: 220, y: 0, w: 100, h: 40 }, // 2 tab
    { x: 0, y: 200, w: 120, h: 44 }, // 3 card A: changes
    { x: 130, y: 200, w: 120, h: 44 }, // 4 card A: approve
    { x: 0, y: 400, w: 120, h: 44 }, // 5 card B: changes
  ];
  test('nothing focused: down / right start at the top, up / left at the bottom', () => {
    assert.equal(M.nextFocus(rects, -1, 'down'), 0);
    assert.equal(M.nextFocus(rects, -1, 'right'), 0);
    assert.equal(M.nextFocus(rects, -1, 'up'), 5);
  });
  test('moves to the nearest one in that direction', () => {
    assert.equal(M.nextFocus(rects, 0, 'right'), 1);
    assert.equal(M.nextFocus(rects, 1, 'down'), 4, 'the closest below, favouring the same column');
    assert.equal(M.nextFocus(rects, 0, 'down'), 3);
    assert.equal(M.nextFocus(rects, 3, 'right'), 4);
    assert.equal(M.nextFocus(rects, 4, 'down'), 5);
    assert.equal(M.nextFocus(rects, 5, 'up'), 3);
    assert.equal(M.nextFocus(rects, 4, 'up'), 1);
  });
  test('at an edge: left / right go on in reading order; up / down stay', () => {
    assert.equal(M.nextFocus(rects, 2, 'right'), 3);
    assert.equal(M.nextFocus(rects, 3, 'left'), 2);
    assert.equal(M.nextFocus(rects, 0, 'left'), 0);
    assert.equal(M.nextFocus(rects, 0, 'up'), 0);
    assert.equal(M.nextFocus(rects, 5, 'down'), 5);
    assert.equal(M.nextFocus([], -1, 'down'), -1);
  });
});
