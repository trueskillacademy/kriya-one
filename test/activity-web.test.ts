import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore: plain JS module of the panel
import { BEAT_MS, createBeat, fmt, nudgeFor, nudgeText, timersView } from '../web/activity.js';

// The top bar's usage timers, the panel's pure part (web/activity.js): the text and colours from the server's view,
// the nudge once per session, and the heartbeat throttle (at most one every 15 s, with a trailing one).

const MIN = 60_000;
const S = { sessionWarnMin: 20, breakMin: 5, dailyLimitMin: 180, nudge: true, nudgeVoice: false };
const v = (o: Record<string, unknown>) => ({ todayMs: 0, sessionMs: 0, sessionStart: null, lastAt: null, sessionLevel: '', todayLevel: '', settings: S, ...o });

test('"Today 1h 42m · Now 18m" and its colours', () => {
  assert.equal(fmt(102 * MIN), '1h 42m');
  assert.equal(fmt(18 * MIN + 59_000), '18m');
  assert.equal(fmt(60 * MIN), '1h 00m');
  assert.equal(timersView(null), null);
  const start = Date.now() - 18 * MIN;
  let t = timersView(v({ todayMs: 102 * MIN, sessionMs: 18 * MIN, sessionStart: start, sessionLevel: 'warn' }));
  assert.deepEqual([t.today, t.now], [{ text: '1h 42m', level: '' }, { text: '18m', level: 'warn', onBreak: false }]);
  assert.equal(t.aria, 'Today 1h 42m active, current session 18m');
  assert.match(t.title, /^Active in Kriya today 1h 42m \(limit 3h\) · This session 18m, since \d\d:\d\d · A session turns amber at 15 min and red at 20 min; 5 min without activity is a break$/);
  t = timersView(v({ todayMs: 190 * MIN, sessionMs: 21 * MIN, sessionStart: start, sessionLevel: 'bad', todayLevel: 'bad' }));
  assert.equal(t.now.level, 'bad');
  assert.equal(t.today.level, 'bad');
  assert.match(t.title, /: time for a break/);
  // A break: 0m, not coloured, says so.
  t = timersView(v({ todayMs: 25 * MIN }));
  assert.deepEqual(t.now, { text: '0m', level: '', onBreak: true });
  assert.match(t.title, /No session now/);
});

test('the nudge: once per session, only when red and turned on', () => {
  const red = v({ sessionMs: 20 * MIN, sessionStart: 1000, sessionLevel: 'bad' });
  assert.equal(nudgeFor(red, null), 1000);
  assert.equal(nudgeFor(red, 1000), null, 'this session was nudged');
  assert.equal(nudgeFor({ ...red, sessionStart: 5000 }, 1000), 5000, 'a new session after a break');
  assert.equal(nudgeFor({ ...red, sessionLevel: 'warn' }, null), null);
  assert.equal(nudgeFor({ ...red, settings: { ...S, nudge: false } }, null), null);
  assert.equal(nudgeText(red), '20 minutes — time to rest your neck');
});

test('heartbeats: at most one per 15 s, the latest activity sent by a trailing one', () => {
  let now = 0;
  const timers: { at: number; fn: () => void }[] = [];
  let sent = 0;
  const b = createBeat(() => sent++, { now: () => now, later: (fn: () => void, ms: number) => (timers.push({ at: now + ms, fn }), 1) });
  b.poke();
  assert.equal(sent, 1, 'the first one goes at once');
  for (now = 1000; now < 14_000; now += 1000) b.poke();
  assert.equal(sent, 1);
  assert.equal(timers.length, 1, 'one trailing beat scheduled, not one per poke');
  assert.equal(timers[0].at, BEAT_MS);
  now = BEAT_MS;
  timers.shift()!.fn();
  assert.equal(sent, 2);
  assert.equal(b.waiting, false);
  // Quiet: nothing more. Later activity goes at once again.
  now = BEAT_MS * 3;
  b.poke();
  assert.equal(sent, 3);
  assert.equal(timers.length, 0);
});
