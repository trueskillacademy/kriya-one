import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { rateLimits } from '../server/usage.ts';

// Claude plan usage limits: server/usage.ts takes them out of status.json (sanitized), web/usage.js formats them for the
// panel's toolbar chip and the launchpad tiles. The browser test (usage-browser.test.ts) drives the real chip.
const U = await import(path.join(import.meta.dirname, '..', 'web', 'usage.js'));

/** Epoch seconds for a local date and time (so the tests pass in any time zone). */
const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi).getTime() / 1000;
const NOW = new Date(2026, 9, 30, 9, 15); // Fri 30 Oct 2026, 09:15 local

describe('server/usage.ts: rate_limits out of status.json', () => {
  test('keeps the two numbers per window, nothing else', () => {
    const st = {
      session_id: 's', cost: { total_cost_usd: 1.5 }, model: { display_name: 'Opus' },
      rate_limits: { five_hour: { used_percentage: 10.4, resets_at: 1700000000, extra: 'x' }, seven_day: { used_percentage: 1, resets_at: 1700500000 }, other: { used_percentage: 3 } },
    };
    assert.deepEqual(rateLimits(st), { fiveHour: { usedPct: 10.4, resetsAt: 1700000000 }, sevenDay: { usedPct: 1, resetsAt: 1700500000 } });
  });
  test('absent or malformed: null (an API-key login has none)', () => {
    assert.equal(rateLimits(null), null);
    assert.equal(rateLimits({}), null);
    assert.equal(rateLimits({ rate_limits: null }), null);
    assert.equal(rateLimits({ rate_limits: 'x' }), null);
    assert.equal(rateLimits({ rate_limits: { five_hour: { used_percentage: 'lots' } } }), null);
    assert.equal(rateLimits({ rate_limits: { five_hour: { used_percentage: NaN } } }), null);
  });
  test('one window only, a missing reset time, out-of-range percentages clamp', () => {
    assert.deepEqual(rateLimits({ rate_limits: { seven_day: { used_percentage: 140 } } }), { fiveHour: null, sevenDay: { usedPct: 100, resetsAt: null } });
    assert.deepEqual(rateLimits({ rate_limits: { five_hour: { used_percentage: -3, resets_at: 'soon' } } }), { fiveHour: { usedPct: 0, resetsAt: null }, sevenDay: null });
  });
});

describe('web/usage.js: the chip text, thresholds and tooltip', () => {
  test('thresholds: amber from 80 %, red from 95 %', () => {
    assert.deepEqual([0, 79, 79.9, 80, 94, 95, 100].map(U.usageLevel), ['', '', '', 'warn', 'warn', 'bad', 'bad']);
  });
  test('reset times in local time: today as HH:MM, another day with its weekday', () => {
    assert.equal(U.resetLabel(at(2026, 10, 30, 14, 30), NOW), '14:30');
    assert.equal(U.resetLabel(at(2026, 11, 2, 9, 0), NOW), 'Mon 09:00');
    assert.equal(U.resetLabel(at(2026, 10, 31, 0, 5), NOW), 'Sat 00:05');
  });
  test('"5h 10% · wk 1%" with both reset times in the tooltip', () => {
    const v = U.usageView({ fiveHour: { usedPct: 10.4, resetsAt: at(2026, 10, 30, 14, 30) }, sevenDay: { usedPct: 1, resetsAt: at(2026, 11, 2, 9, 0) } }, NOW);
    assert.equal(v.text, '5h 10% · wk 1%');
    assert.equal(v.short, '10% · 1%');
    assert.equal(v.title, '5-hour limit 10% used, resets 14:30 · weekly 1% used, resets Mon 09:00');
    assert.equal(v.level, '');
    assert.deepEqual(v.items.map((i: any) => [i.key, i.pct, i.level]), [['5h', 10, ''], ['wk', 1, '']]);
  });
  test('each value gets its own level; the chip takes the worst', () => {
    const v = U.usageView({ fiveHour: { usedPct: 96, resetsAt: null }, sevenDay: { usedPct: 82, resetsAt: null } }, NOW);
    assert.deepEqual(v.items.map((i: any) => i.level), ['bad', 'warn']);
    assert.equal(v.level, 'bad');
    assert.equal(v.title, '5-hour limit 96% used · weekly 82% used');
    assert.equal(U.usageView({ fiveHour: { usedPct: 20, resetsAt: null }, sevenDay: { usedPct: 80, resetsAt: null } }, NOW).level, 'warn');
  });
  test('one window: just that one; none: null (the panel then shows the cost)', () => {
    const v = U.usageView({ fiveHour: null, sevenDay: { usedPct: 3, resetsAt: null } }, NOW);
    assert.equal(v.text, 'wk 3%');
    assert.equal(v.title, 'Weekly 3% used');
    assert.equal(U.usageView(null), null);
    assert.equal(U.usageView(undefined), null);
    assert.equal(U.usageView({ fiveHour: null, sevenDay: null }), null);
  });
});

describe('web/usage.js: workers waiting for the plan reset (item 44)', () => {
  test('"N workers waiting for the HH:MM reset", the first reset, stopped ones left out', () => {
    const w = (until: number | null, label: string | null, status = 'idle') => ({ status, waitingForReset: until, waitingLabel: label });
    assert.equal(U.limitWaitLine([]), '');
    assert.equal(U.limitWaitLine([w(null, null, 'working')]), '');
    assert.equal(U.limitWaitLine([w(at(2026, 10, 30, 15, 0), 'waiting for reset (15:00)')]), '1 worker waiting for the 15:00 reset');
    assert.equal(U.limitWaitLine([w(at(2026, 10, 30, 16, 0), 'waiting for reset (16:00)'), w(at(2026, 10, 30, 15, 0), 'waiting for reset (15:00)'), w(at(2026, 10, 30, 14, 0), 'waiting for reset (14:00)', 'stopped')]), '2 workers waiting for the 15:00 reset');
    assert.equal(U.limitWaitLine([w(at(2026, 10, 30, 15, 30), null)], NOW), '1 worker waiting for the 15:30 reset', 'no label: the local clock');
  });
});
