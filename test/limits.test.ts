import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HOLD_PCT, continueText, holdUntil, limitHit, resetClock, waitingLine, wakeAt } from '../server/limits.ts';
import { rateLimits } from '../server/usage.ts';

// Limit-aware workers (item 44), the pure part (server/limits.ts, the launchpad imports it too): Claude Code's
// usage-limit messages, the hold of new worker turns at >= 95% of the 5-hour window, the wake-up time and the labels.

const IST = 'Asia/Kolkata';
// 2026-10-30 10:20:30 IST
const NOW = Date.UTC(2026, 9, 30, 4, 50, 30);
const at = (y: number, mo: number, d: number, h: number, mi: number) => Date.UTC(y, mo - 1, d, h, mi) / 1000 - 5.5 * 3600; // IST wall clock → epoch s

test('the usage-limit messages Claude Code ends a turn with, and when they reset', () => {
  assert.deepEqual(limitHit('Claude AI usage limit reached|1793350800', NOW, IST), { resetsAt: 1793350800 });
  assert.deepEqual(limitHit("You've hit your limit · resets 3pm (Asia/Kolkata)", NOW, IST), { resetsAt: at(2026, 10, 30, 15, 0) });
  assert.deepEqual(limitHit('5-hour limit reached ∙ resets 2:30am', NOW, IST), { resetsAt: at(2026, 10, 31, 2, 30) }, 'a time already past today is tomorrow');
  assert.deepEqual(limitHit('Claude usage limit reached. Your limit will reset at 11am (UTC).', NOW, IST), { resetsAt: Date.UTC(2026, 9, 30, 11, 0) / 1000 });
  assert.deepEqual(limitHit('Session limit reached ∙ resets 10pm', NOW, IST), { resetsAt: at(2026, 10, 30, 22, 0) });
  assert.deepEqual(limitHit('Weekly limit reached ∙ resets Nov 2, 10am', NOW, IST), { resetsAt: at(2026, 11, 2, 10, 0) });
  assert.deepEqual(limitHit('API Error: usage limit reached … resets at 16:45', NOW, IST), { resetsAt: at(2026, 10, 30, 16, 45) });
  assert.deepEqual(limitHit('Claude AI usage limit reached', NOW, IST), { resetsAt: null }, 'no time given: the caller falls back to status.json');
  // Claude Code 2.1.311+ calls the window the "5-hour limit" ("You've hit your 5-hour limit · resets 3pm"), and has
  // weekly, per-model and Fable limits worded the same way.
  assert.deepEqual(limitHit("You've hit your 5-hour limit · resets 3pm (Asia/Kolkata)", NOW, IST), { resetsAt: at(2026, 10, 30, 15, 0) });
  assert.deepEqual(limitHit("You've hit your 5-hour limit · progress saved · resets 4:30pm", NOW, IST), { resetsAt: at(2026, 10, 30, 16, 30) });
  assert.deepEqual(limitHit("You've hit your weekly limit · resets Nov 2, 10am", NOW, IST), { resetsAt: at(2026, 11, 2, 10, 0) });
  assert.deepEqual(limitHit("You've hit your Opus limit · resets Nov 2, 10am", NOW, IST), { resetsAt: at(2026, 11, 2, 10, 0) });
  assert.deepEqual(limitHit("You've reached your Fable limit. Switch to another model to continue.", NOW, IST), { resetsAt: null });
  assert.deepEqual(limitHit("You've hit your session limit · resets 10pm", NOW, IST), { resetsAt: at(2026, 10, 30, 22, 0) }, 'the older wording still counts');
});

test('not a limit: ordinary replies, warnings, long text that mentions limits', () => {
  for (const t of ['', 'Done.', 'Approaching usage limit · resets at 10pm', 'I checked the rate limit settings of the API.', `${'x'.repeat(700)} usage limit reached`])
    assert.equal(limitHit(t, NOW, IST), null, t.slice(0, 60));
});

test('hold new worker turns at >= 95% of the 5-hour window until it resets', () => {
  const rl = (pct: number, resets: number | null, week = 10) => rateLimits({ rate_limits: { five_hour: { used_percentage: pct, resets_at: resets }, seven_day: { used_percentage: week, resets_at: NOW / 1000 + 86400 } } });
  const later = Math.floor(NOW / 1000) + 3600;
  assert.equal(HOLD_PCT, 95);
  assert.equal(holdUntil(rl(94.9, later), NOW), null);
  assert.equal(holdUntil(rl(95, later), NOW), later);
  assert.equal(holdUntil(rl(99, NOW / 1000 - 5), NOW), null, 'the window already reset (status.json is from before)');
  assert.equal(holdUntil(rl(97, null), NOW), Math.floor(NOW / 1000) + 15 * 60, 'no reset time: look again in 15 minutes');
  assert.equal(holdUntil(rl(10, later, 100), NOW), Math.floor(NOW / 1000) + 86400, 'the weekly limit used up holds too');
  assert.equal(holdUntil(null, NOW), null, 'no limits reported (an API key login)');
  assert.equal(holdUntil(rl(96, later), NOW, 97), null, 'the threshold is a parameter');
});

test('the wake-up a minute after the reset, the labels and the message that resumes a worker', () => {
  const until = at(2026, 10, 30, 15, 0);
  assert.equal(wakeAt(until), until * 1000 + 60_000);
  assert.equal(wakeAt(until, 500), until * 1000 + 500);
  assert.equal(resetClock(until, IST), '15:00');
  assert.equal(waitingLine([], IST), '');
  assert.equal(waitingLine([until], IST), '1 worker waiting for the 15:00 reset');
  assert.equal(waitingLine([until + 3600, until, until], IST), '3 workers waiting for the 15:00 reset', 'the first reset');
  assert.match(continueText(until, IST), /usage limit has reset \(15:00\).*continue where you stopped/i);
});
