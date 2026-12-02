import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
// @ts-expect-error: plain JS module of the panel
import { paceLines, paceView, weeklyPace } from '../web/usagepace.js';

// Item 97: the weekly Claude limit, pro-rated. "Should have used by now" = the elapsed share of the week since the
// weekly reset (the reset time from status.json's rate_limits.seven_day.resets_at). Epoch maths only, so the numbers
// do not depend on the time zone; only the reset label is local time.

const at = (iso: string) => Date.parse(iso);
const sec = (iso: string) => at(iso) / 1000;
// The user's week: Thu 12 Nov 22:30 IST → Thu 19 Nov 22:30 IST (17:00 UTC).
const RESET = sec('2026-11-19T17:00:00Z');
const TUE_1347_IST = at('2026-11-17T08:17:00Z');

function withTZ<T>(tz: string, fn: () => T): T {
  const was = process.env.TZ;
  process.env.TZ = tz;
  try {
    return fn();
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
}

describe('weeklyPace', () => {
  test('the master\'s example: Tue 17 Nov 13:47 IST, 41 % used → pro-rata 66.2 %, 25.2 pts under, 59 % over 56.7 h = 1.04 %/h (25 %/day)', () => {
    const p = weeklyPace({ usedPct: 41, resetsAt: RESET }, TUE_1347_IST);
    assert.equal(p.used, 41);
    assert.equal(p.proRata.toFixed(1), '66.2');
    assert.equal(p.under.toFixed(1), '25.2');
    assert.equal(p.ahead, true, 'under pace: capacity left over');
    assert.equal(p.left, 59);
    assert.equal(p.hoursLeft.toFixed(1), '56.7');
    assert.equal(p.perHour.toFixed(2), '1.04');
    assert.equal(Math.round(p.perDay), 25);
    assert.equal(p.weekStart, RESET - 7 * 86400);
    assert.equal(p.stale, false);
  });

  test('the weekday and reset are pinned: Thursday 22:30 in IST, and the same numbers in any time zone', () => {
    const ist = withTZ('Asia/Kolkata', () => paceView({ usedPct: 41, resetsAt: RESET }, TUE_1347_IST));
    assert.equal(ist.resetLabel, 'Thu 22:30');
    assert.equal(withTZ('Asia/Kolkata', () => new Date(ist.pace.weekStart * 1000).toString().slice(0, 21)), 'Thu Nov 12 2026 22:30');
    const la = withTZ('America/Los_Angeles', () => paceView({ usedPct: 41, resetsAt: RESET }, TUE_1347_IST));
    assert.equal(la.resetLabel, 'Thu 09:00', 'local time where the panel is');
    assert.deepEqual({ ...la.pace }, { ...ist.pace }, 'the maths ignores the zone');
  });

  test('over pace: used more than the elapsed share', () => {
    const p = weeklyPace({ usedPct: 80, resetsAt: RESET }, TUE_1347_IST);
    assert.equal(p.ahead, false);
    assert.equal(p.under.toFixed(1), '-13.8');
    assert.equal(p.perHour.toFixed(2), (20 / p.hoursLeft).toFixed(2));
  });

  test('week boundaries: at the start of the week 0 %, a minute before the reset ~100 %', () => {
    assert.equal(weeklyPace({ usedPct: 0, resetsAt: RESET }, (RESET - 7 * 86400) * 1000).proRata, 0);
    const end = weeklyPace({ usedPct: 90, resetsAt: RESET }, (RESET - 60) * 1000);
    assert.ok(end.proRata > 99.9 && end.proRata < 100);
    assert.equal(end.hoursLeft.toFixed(3), (1 / 60).toFixed(3));
  });

  test('the reset has passed (status.json not updated yet): the next week, from 0 % used, marked stale', () => {
    const p = weeklyPace({ usedPct: 97, resetsAt: RESET }, (RESET + 3600) * 1000);
    assert.equal(p.stale, true);
    assert.equal(p.used, 0);
    assert.equal(p.resetsAt, RESET + 7 * 86400);
    assert.equal(p.proRata.toFixed(2), (100 / 168).toFixed(2));
    // Several weeks late: still the current week.
    assert.equal(weeklyPace({ usedPct: 5, resetsAt: RESET }, (RESET + 15 * 86400) * 1000).resetsAt, RESET + 21 * 86400);
  });

  test('missing data: no window, no reset time, no number → null; the % used is clamped', () => {
    assert.equal(weeklyPace(null, TUE_1347_IST), null);
    assert.equal(weeklyPace({ usedPct: 41, resetsAt: null }, TUE_1347_IST), null);
    assert.equal(weeklyPace({ usedPct: NaN, resetsAt: RESET }, TUE_1347_IST), null);
    assert.equal(weeklyPace({ usedPct: 140, resetsAt: RESET }, TUE_1347_IST).used, 100);
    assert.equal(paceView(undefined, TUE_1347_IST), null);
  });

  test('used everything: 0 %/h needed', () => {
    const p = weeklyPace({ usedPct: 100, resetsAt: RESET }, TUE_1347_IST);
    assert.equal(p.left, 0);
    assert.equal(p.perHour, 0);
  });
});

describe('paceLines (the tooltip and the tap sheet)', () => {
  test('used, pro-rata, points under, left, hours to reset, pace needed', () => {
    const v = withTZ('Asia/Kolkata', () => paceView({ usedPct: 41, resetsAt: RESET }, TUE_1347_IST));
    assert.equal(v.state, 'under');
    assert.deepEqual(paceLines(v), [
      ['Used this week', '41%'],
      ['Pro-rata (should have used by now)', '66.2%'],
      ['Under pace by', '25.2 pts'],
      ['Left', '59%'],
      ['Resets', 'Thu 22:30 · in 56.7 h'],
      ['To use it all by then', '1.04%/h · 25.0%/day'],
    ]);
    assert.equal(v.title, 'Weekly 41% used · pro-rata 66.2% · 25.2 pts under pace · 59% left · resets Thu 22:30 (56.7 h) · 1.04%/h (25.0%/day) uses it all');
  });

  test('over pace says "Over pace by"; stale says so', () => {
    const over = withTZ('Asia/Kolkata', () => paceView({ usedPct: 80, resetsAt: RESET }, TUE_1347_IST));
    assert.equal(over.state, 'over');
    assert.deepEqual(paceLines(over)[2], ['Over pace by', '13.8 pts']);
    const stale = withTZ('Asia/Kolkata', () => paceView({ usedPct: 97, resetsAt: RESET }, (RESET + 3600) * 1000));
    assert.match(stale.title, /new week: the % used updates on the next turn/);
  });
});
