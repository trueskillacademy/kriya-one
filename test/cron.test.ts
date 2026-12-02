import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CronError, describe, lastFireBetween, nextFire, parseCron, parseSchedule } from '../server/cron.ts';

// Schedules for automations (server/cron.ts): cron on a time zone's wall clock, and plain words turned into cron.

const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());

test('plain words become cron, in IST unless a zone is named', () => {
  const cases: [string, string, string][] = [
    ['Every weekday 10:00 IST', '0 10 * * 1-5', 'Asia/Kolkata'],
    ['every weekday at 10am', '0 10 * * 1-5', 'Asia/Kolkata'],
    ['daily at 9:30 pm', '30 21 * * *', 'Asia/Kolkata'],
    ['every day at noon UTC', '0 12 * * *', 'UTC'],
    ['every monday and thursday at 18:30', '30 18 * * 1,4', 'Asia/Kolkata'],
    ['every saturday', '0 9 * * 6', 'Asia/Kolkata'],
    ['weekends at 8', '0 8 * * 0,6', 'Asia/Kolkata'],
    ['every 15 minutes', '*/15 * * * *', 'Asia/Kolkata'],
    ['every 2 hours', '0 */2 * * *', 'Asia/Kolkata'],
    ['hourly', '0 * * * *', 'Asia/Kolkata'],
    ['every month on the 1st at 08:00 Europe/Berlin', '0 8 1 * *', 'Europe/Berlin'],
    ['0 10 * * 1-5', '0 10 * * 1-5', 'Asia/Kolkata'],
    ['at 7:05 every day', '5 7 * * *', 'Asia/Kolkata'],
  ];
  for (const [text, cron, tz] of cases) assert.deepEqual(parseSchedule(text), { cron, timezone: tz }, text);
  assert.equal(parseSchedule('every day at 9', 'Europe/London').timezone, 'Europe/London');
  assert.throws(() => parseSchedule('whenever you feel like it'), CronError);
  assert.throws(() => parseSchedule('every day at 25:00'), CronError);
  assert.throws(() => parseCron('61 * * * *'), CronError);
  assert.throws(() => parseCron('* * *'), CronError);
});

test('next fire on the wall clock of the zone: weekday 10:00 IST is 04:30 UTC, skipping the weekend', () => {
  // Friday 2026-10-30 05:00 UTC (10:30 IST): the next is Monday 2026-11-02 10:00 IST.
  assert.equal(iso(nextFire('0 10 * * 1-5', Date.parse('2026-10-30T05:00:00Z'), 'Asia/Kolkata')), '2026-11-02T04:30:00.000Z');
  // Friday 04:00 UTC (09:30 IST): the same day.
  assert.equal(iso(nextFire('0 10 * * 1-5', Date.parse('2026-10-30T04:00:00Z'), 'Asia/Kolkata')), '2026-10-30T04:30:00.000Z');
  // Strictly after: at exactly the fire time, the next one.
  assert.equal(iso(nextFire('*/15 * * * *', Date.parse('2026-10-30T04:30:00Z'), 'UTC')), '2026-10-30T04:45:00.000Z');
  // A daylight-saving zone: 09:00 Berlin is 08:00 UTC in October before the change, 08:00 UTC after it is 09:00 CET.
  assert.equal(iso(nextFire('0 9 * * *', Date.parse('2026-10-24T12:00:00Z'), 'Europe/Berlin')), '2026-10-25T08:00:00.000Z');
  assert.equal(iso(nextFire('0 9 1 * *', Date.parse('2026-10-24T12:00:00Z'), 'UTC')), '2026-11-01T09:00:00.000Z');
  // Sunday as 7, names.
  assert.equal(iso(nextFire('0 6 * * 7', Date.parse('2026-10-30T00:00:00Z'), 'UTC')), '2026-11-01T06:00:00.000Z');
  assert.equal(iso(nextFire('0 6 * jan mon', Date.parse('2026-10-30T00:00:00Z'), 'UTC')), '2027-01-04T06:00:00.000Z');
});

test('the last fire missed between two times', () => {
  const from = Date.parse('2026-10-29T00:00:00Z');
  assert.equal(iso(lastFireBetween('0 10 * * *', from, Date.parse('2026-10-30T12:00:00Z'), 'UTC')), '2026-10-30T10:00:00.000Z');
  assert.equal(lastFireBetween('0 10 * * *', from, Date.parse('2026-10-29T09:00:00Z'), 'UTC'), null);
});

test('describe', () => {
  assert.equal(describe('0 10 * * 1-5', 'Asia/Kolkata'), 'weekdays 10:00 (Asia/Kolkata)');
  assert.equal(describe('*/15 * * * *', 'UTC'), 'every 15 min (UTC)');
});
