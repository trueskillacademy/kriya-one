import assert from 'node:assert/strict';
import { test } from 'node:test';
import { beat, bookOf, dayKey, dayStart, duration, emptyBook, emptyLedger, note, sessionLevel, setSettings, settingsOf, summary, view, viewFor } from '../server/activity.ts';

// The break reminders' screen-time accounting (item 71), the pure part (server/activity.ts; the launchpad keeps a Book
// of these per user, the agent server one without a launchpad): sessions that end after 5 idle minutes, the idle time
// not counted, the day split at midnight in Asia/Kolkata, several devices adding to one ledger, a restart.

const IST = 'Asia/Kolkata';
const MIN = 60_000;
/** IST wall clock → epoch ms. */
const ist = (d: number, h: number, mi: number, s = 0) => Date.UTC(2026, 10, d, h, mi, s) - 5.5 * 3600_000;
/** Activity every minute from `from` to `to` (inclusive). */
function busy(l: ReturnType<typeof emptyLedger>, from: number, to: number) {
  for (let t = from; t <= to; t += MIN) note(l, t, IST);
}

test('day keys and midnights are the user\'s, not UTC', () => {
  assert.equal(dayKey(ist(5, 0, 10), IST), '2026-11-05');
  assert.equal(dayKey(ist(4, 23, 59), IST), '2026-11-04');
  // 2026-11-05 00:10 IST is still 2026-11-04 in UTC.
  assert.equal(new Date(ist(5, 0, 10)).toISOString().slice(0, 10), '2026-11-04');
  assert.equal(dayStart(ist(5, 13, 47), IST), ist(5, 0, 0));
  assert.equal(dayStart(ist(5, 0, 0), IST), ist(5, 0, 0));
  assert.equal(dayKey(Date.UTC(2026, 2, 8, 12), 'America/New_York'), '2026-03-08');
  assert.equal(dayStart(Date.UTC(2026, 2, 8, 12), 'America/New_York'), Date.UTC(2026, 2, 8, 5), 'DST day: midnight was still EST');
});

test('a session counts from the first activity to the latest; the idle time after it is not counted', () => {
  const l = emptyLedger();
  note(l, ist(5, 10, 0), IST);
  for (let s = 15; s <= 18 * 60; s += 15) note(l, ist(5, 10, 0, s), IST); // a beat every 15 s for 18 minutes
  let v = view(structuredClone(l), ist(5, 10, 18), IST);
  assert.equal(v.sessionMs, 18 * MIN);
  assert.equal(v.todayMs, 18 * MIN);
  // Four idle minutes later the session is still open, but has not grown.
  v = view(structuredClone(l), ist(5, 10, 22), IST);
  assert.equal(v.sessionMs, 18 * MIN);
  assert.equal(v.todayMs, 18 * MIN);
  assert.equal(v.idleMs, 4 * MIN);
  // Activity within 5 minutes continues it, the gap included (they were reading, thinking).
  note(l, ist(5, 10, 22), IST);
  v = view(structuredClone(l), ist(5, 10, 22), IST);
  assert.equal(v.sessionMs, 22 * MIN);
});

test('5 minutes without activity ends the session: the next one starts from zero, today keeps adding up', () => {
  const l = emptyLedger();
  for (let m = 0; m <= 24; m += 3) note(l, ist(5, 9, m), IST); // gaps under 5 min
  note(l, ist(5, 9, 25), IST);
  let v = view(structuredClone(l), ist(5, 9, 25), IST);
  assert.equal(v.sessionMs, 25 * MIN);
  assert.equal(v.sessionLevel, 'bad');
  // A 5-minute break: the session is over (a break, 0), today still has the 25 minutes.
  v = view(structuredClone(l), ist(5, 9, 30), IST);
  assert.equal(v.sessionMs, 0);
  assert.equal(v.sessionStart, null);
  assert.equal(v.sessionLevel, '');
  assert.equal(v.todayMs, 25 * MIN);
  // The next activity starts a new session, green.
  note(l, ist(5, 9, 40), IST);
  note(l, ist(5, 9, 43), IST);
  v = view(l, ist(5, 9, 43), IST);
  assert.equal(v.sessionStart, ist(5, 9, 40));
  assert.equal(v.sessionMs, 3 * MIN);
  assert.equal(v.sessionLevel, '');
  assert.equal(v.todayMs, 28 * MIN, 'the 15-minute break is not counted');
  // A gap of just under 5 minutes is not a break.
  note(l, ist(5, 9, 47, 59), IST);
  assert.equal(view(l, ist(5, 9, 48), IST).sessionStart, ist(5, 9, 40));
});

test('session colours: green, amber from 15 min, red from 20; the thresholds are settings', () => {
  const s = settingsOf(undefined);
  assert.deepEqual(s, { sessionWarnMin: 20, breakMin: 5, dailyLimitMin: 180, nudge: true, nudgeVoice: false });
  assert.equal(sessionLevel(14 * MIN + 59_000, s), '');
  assert.equal(sessionLevel(15 * MIN, s), 'warn');
  assert.equal(sessionLevel(19 * MIN + 59_000, s), 'warn');
  assert.equal(sessionLevel(20 * MIN, s), 'bad');
  assert.equal(sessionLevel(30 * MIN, settingsOf({ sessionWarnMin: 40 })), 'warn');
  assert.equal(settingsOf({ sessionWarnMin: -3, breakMin: 9999, dailyLimitMin: 'x' as any }).sessionWarnMin, 2, 'clamped');
  assert.equal(settingsOf({ breakMin: 9999 }).breakMin, 60);
  assert.equal(settingsOf({ dailyLimitMin: 'x' as any }).dailyLimitMin, 180);

  // A 10-minute break gap: a 7-minute pause no longer ends the session.
  const b = emptyBook();
  setSettings(b, 'owner', { breakMin: 10, sessionWarnMin: 30, evil: 1 }, ist(5, 8, 0), IST);
  assert.deepEqual(b.users.owner.settings, { breakMin: 10, sessionWarnMin: 30 });
  beat(b, 'owner', ist(5, 8, 0), IST);
  const v = beat(b, 'owner', ist(5, 8, 7), IST);
  assert.equal(v.sessionMs, 7 * MIN);
  assert.equal(v.settings.sessionWarnMin, 30);
});

test('today turns red over the daily limit (3 h)', () => {
  const l = emptyLedger();
  l.days['2026-11-05'] = 3 * 3600_000 - MIN;
  note(l, ist(5, 20, 0), IST);
  assert.equal(view(structuredClone(l), ist(5, 20, 0), IST).todayLevel, '');
  note(l, ist(5, 20, 2), IST);
  const v = view(l, ist(5, 20, 2), IST);
  assert.equal(v.todayMs, 3 * 3600_000 + MIN);
  assert.equal(v.todayLevel, 'bad');
});

test('the day rolls over at midnight IST: a session across it is split', () => {
  const l = emptyLedger();
  for (let m = 40; m <= 59; m++) note(l, ist(4, 23, m), IST);
  for (let m = 0; m <= 10; m++) note(l, ist(5, 0, m), IST);
  // Still in the session at 00:10: the session is 30 min, today only the 10 after midnight.
  let v = view(structuredClone(l), ist(5, 0, 10), IST);
  assert.equal(v.sessionMs, 30 * MIN);
  assert.equal(v.todayMs, 10 * MIN);
  assert.equal(v.day, '2026-11-05');
  // After the break the closed session lands on both days.
  v = view(l, ist(5, 0, 20), IST);
  assert.equal(l.days['2026-11-04'], 20 * MIN);
  assert.equal(l.days['2026-11-05'], 10 * MIN);
  assert.equal(v.todayMs, 10 * MIN);
  // The next morning starts from zero.
  assert.equal(view(l, ist(6, 7, 0), IST).todayMs, 0);
  // 18:30 UTC is midnight IST, not 00:00 UTC.
  const u = emptyLedger();
  for (let m = 20; m <= 40; m += 2) note(u, Date.UTC(2026, 10, 5, 18, m), IST);
  assert.equal(view(u, Date.UTC(2026, 10, 5, 18, 40), IST).todayMs, 10 * MIN);
});

test('several devices (panel tab, desktop app, phone, the clicker via the agent) add to the one ledger, never twice', () => {
  const b = emptyBook();
  // The TV panel beats every 15 s, the phone overlaps it, the agent notes a spoken message in between.
  for (let s = 0; s <= 10 * 60; s += 15) beat(b, 'u_ab12', ist(5, 11, 0, s), IST); // TV
  for (let s = 5; s <= 8 * 60; s += 15) beat(b, 'u_ab12', ist(5, 11, 2, s), IST); // phone, 11:02:05 – 11:10:05
  beat(b, 'u_ab12', ist(5, 11, 12), IST); // the agent: a spoken message
  const v = viewFor(b, 'u_ab12', ist(5, 11, 12), IST);
  assert.equal(v.sessionMs, 12 * MIN, 'overlapping devices count the wall time once');
  assert.equal(v.todayMs, 12 * MIN);
  // An out-of-order beat (a slow request) never shortens or splits it.
  beat(b, 'u_ab12', ist(5, 11, 5), IST);
  assert.equal(viewFor(b, 'u_ab12', ist(5, 11, 12), IST).sessionMs, 12 * MIN);
  // Another user's ledger is their own.
  beat(b, 'owner', ist(5, 11, 12), IST);
  assert.equal(viewFor(b, 'owner', ist(5, 11, 12), IST).todayMs, 0);
});

test('a restart: the ledger survives as JSON, and a session open before it carries on (or closes) correctly', () => {
  const b = emptyBook();
  for (let m = 0; m <= 12; m++) beat(b, 'owner', ist(5, 14, m), IST);
  setSettings(b, 'owner', { nudgeVoice: true }, ist(5, 14, 12), IST);
  const saved = JSON.parse(JSON.stringify(b));
  // Back up within the break gap: the same session.
  const again = bookOf(saved);
  assert.equal(beat(again, 'owner', ist(5, 14, 15), IST).sessionMs, 15 * MIN);
  assert.equal(viewFor(again, 'owner', ist(5, 14, 15), IST).settings.nudgeVoice, true);
  // Back up after a longer outage: the old session closed at its last activity, a new one started.
  const later = bookOf(saved);
  const v = beat(later, 'owner', ist(5, 15, 0), IST);
  assert.equal(v.sessionMs, 0);
  assert.equal(v.todayMs, 12 * MIN);
  // Garbage in the file is dropped, not trusted.
  const bad = bookOf({ users: { owner: { days: { '2026-11-05': -5, x: 3, '2026-11-04': 60000 }, session: { start: 'a' } }, '../etc': {} } });
  assert.deepEqual(Object.keys(bad.users), ['owner']);
  assert.deepEqual(bad.users.owner.days, { '2026-11-04': 60000 });
  assert.equal(bad.users.owner.session, null);
});

test('old days are pruned; the agent\'s one-line summary', () => {
  const l = emptyLedger();
  l.days['2026-10-01'] = MIN;
  note(l, ist(5, 10, 0), IST);
  assert.equal(l.days['2026-10-01'], undefined);
  busy(l, ist(5, 10, 0), ist(5, 10, 18));
  assert.equal(summary(view(l, ist(5, 10, 18), IST)), 'Today 18m active · current session 18m (since 10:00)');
  busy(l, ist(5, 10, 18), ist(5, 10, 25));
  assert.equal(summary(view(l, ist(5, 10, 25), IST)), 'Today 25m active · current session 25m (since 10:00) · the session is past 20 min: suggest a break');
  assert.match(summary(view(l, ist(5, 11, 0), IST)), /^Today 25m active · on a break now$/);
  assert.equal(duration(102 * MIN + 59_000), '1h 42m');
  assert.equal(duration(65 * MIN), '1h 05m');
  assert.equal(duration(0), '0m');
});
