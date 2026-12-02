import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Item 65: a voice take the panel or the phone resends (the first upload failed, or seemed to) carries the same client
// id, `take:<random>`. The agent keeps those ids for 7 days, also across a restart, so a resend of a take whose first
// attempt did get through is refused, never a second message. Press ids (`press:…`, shared by the panels that heard one
// clicker press) stay a 15 minute matter.

const HOME = tmpDir('upa-takes-');
process.env.UPA_HOME = HOME;
delete process.env.UPA_LAUNCHPAD_URL;
const { claimTake, resetTakes, reloadTakes, TAKE_KEEP_MS } = await import('../server/takes.ts');

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

describe('take ids', { concurrency: false }, () => {
  test('a client take id is accepted once, and refused for 7 days after', async () => {
    let t = 1_000_000;
    const at = () => t;
    assert.deepEqual(await claimTake('take:abcdef0001', { now: at }), { ok: true });
    t += 2 * 60 * MIN; // 2 hours later: a resend of the same recording
    assert.equal((await claimTake('take:abcdef0001', { now: at })).ok, false);
    t += 6 * DAY;
    assert.equal((await claimTake('take:abcdef0001', { now: at })).ok, false);
    t += DAY; // past 7 days: forgotten
    assert.equal((await claimTake('take:abcdef0001', { now: at })).ok, true);
    assert.equal(TAKE_KEEP_MS, 7 * DAY);
  });

  test('a press id is still forgotten after 15 minutes', async () => {
    let t = 5_000_000;
    const at = () => t;
    assert.equal((await claimTake('press:abc12345', { now: at })).ok, true);
    t += 10 * MIN;
    assert.equal((await claimTake('press:abc12345', { now: at })).ok, false);
    t += 6 * MIN;
    assert.equal((await claimTake('press:abc12345', { now: at })).ok, true);
  });

  test('client take ids survive a restart (kept in state/takes.json)', async () => {
    const t = Date.now();
    assert.equal((await claimTake('take:restart0001', { now: () => t })).ok, true);
    resetTakes(); // the process is gone
    reloadTakes();
    assert.equal((await claimTake('take:restart0001', { now: () => t + 3 * DAY })).ok, false);
    const file = JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'takes.json'), 'utf8'));
    assert.ok(file['take:restart0001']);
    assert.equal(file['press:abc12345'], undefined, 'press ids are not written');
  });

  test('no id or a malformed one: accepted as before', async () => {
    assert.equal((await claimTake(undefined)).ok, true);
    assert.equal((await claimTake('x')).ok, true);
    assert.equal((await claimTake('x')).ok, true);
  });
});
