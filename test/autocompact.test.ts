import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

// Auto-compact (server/autocompact.ts), in process on a temp home: a fake status file (the status line's
// context_window.used_percentage) and fake session states (a turn running or not, approvals, Review mode, awaited
// watches) decide when the master's conversation and a worker's session are compacted.

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-autocompact-'));
process.env.UPA_HOME = HOME;
delete process.env.UPA_AUTOCOMPACT_PCT;
delete process.env.UPA_AUTOCOMPACT_WORKER_PCT;
const { store } = await import('../server/store.ts');
const { Session } = await import('../server/session.ts');
const ac = await import('../server/autocompact.ts');
store.load();

const MIN = 60_000;
const T0 = Date.parse('2026-10-30T12:00:00Z');
const master = new Session('master');
const statusFile = path.join(master.dir, 'status.json');
const setPct = (pct: number | null) =>
  pct === null ? fs.rmSync(statusFile, { force: true }) : fs.writeFileSync(statusFile, JSON.stringify({ session_id: 's1', context_window: { used_percentage: pct } }));

// A fake master: a turn running or not, and the compactions it was asked for.
let clock = T0;
let turnRunning = false;
let queued = false;
const runs: { pct: number; threshold: number }[] = [];
const hooks = {
  pct: () => ac.usedPct(master.status()),
  busy: () => turnRunning || queued,
  run: (d: { pct: number; threshold: number }) => {
    runs.push({ pct: d.pct, threshold: d.threshold });
    queued = true;
  },
  now: () => clock,
};
/** The loop runs the queued compaction: the session is reset, so the status file goes. */
function runQueued() {
  if (!queued) return;
  queued = false;
  setPct(null);
}

function reset() {
  clock = T0;
  turnRunning = false;
  queued = false;
  runs.length = 0;
  setPct(null);
  store.state.approvals = [];
  store.state.canvas.review = undefined;
  store.state.watchdog = { watches: [], log: [] };
  store.state.workers = [];
  delete store.state.autoCompact;
  store.resetChat([]);
  ac.setThresholds({ master: 70, worker: 80 });
}

test('defaults: 70 for the assistant, 80 for workers; env overrides; junk is ignored', () => {
  assert.deepEqual(ac.DEFAULTS, { master: 70, worker: 80 });
  assert.equal(ac.pctSetting('0'), 0);
  assert.equal(ac.pctSetting(75), 75);
  for (const bad of ['', null, undefined, 'x', -1, 101]) assert.equal(ac.pctSetting(bad), null, String(bad));
  assert.equal(ac.note(71.4, 70), 'Auto-compacted at 71% (threshold 70%)');
});

test('crossing 70% between turns triggers exactly one compact; mid-turn it waits for the turn to end', () => {
  reset();
  // Turn 1: 40%, nothing.
  turnRunning = true;
  setPct(40);
  assert.equal(ac.checkMaster(hooks).due, false);
  turnRunning = false;
  assert.deepEqual(ac.checkMaster(hooks), { due: false, why: 'below' });
  // Turn 2: the context crosses 70% mid-turn: not now.
  turnRunning = true;
  setPct(71);
  for (let i = 0; i < 5; i++) assert.deepEqual(ac.checkMaster(hooks), { due: false, why: 'busy' });
  assert.equal(runs.length, 0, 'never mid-turn');
  // The turn ends: one compaction, at 71% of a 70% threshold.
  turnRunning = false;
  assert.deepEqual(ac.checkMaster(hooks), { due: true, pct: 71, threshold: 70 });
  // Looked at again (timer, next loop pass) while it is queued: still one.
  assert.equal(ac.checkMaster(hooks).due, false);
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0], { pct: 71, threshold: 70 });
  // It ran: the new conversation has no status yet, then starts low.
  runQueued();
  assert.deepEqual(ac.checkMaster(hooks), { due: false, why: 'unknown' });
  setPct(12);
  assert.equal(ac.checkMaster(hooks).due, false);
  assert.equal(runs.length, 1, 'exactly one compaction');
  assert.ok(store.state.autoCompact?.lastAt);
});

test('not within 10 minutes of the previous auto-compact', () => {
  reset();
  setPct(75);
  assert.equal(ac.checkMaster(hooks).due, true);
  runQueued();
  // The new conversation is somehow over the threshold again right away.
  setPct(90);
  clock = T0 + 5 * MIN;
  assert.deepEqual(ac.checkMaster(hooks), { due: false, why: 'recent' });
  clock = T0 + 10 * MIN + 1;
  assert.equal(ac.checkMaster(hooks).due, true);
  assert.equal(runs.length, 2);
});

test('an approval asked for since the user\'s last message defers it until decided; an older one does not', () => {
  reset();
  store.postChat('user', 'make the post');
  const asked = new Date(Date.now() + 1000).toISOString();
  store.state.approvals.push({ id: 'a1', title: 'Publish', details: '', itemId: null, version: null, status: 'pending', comment: null, createdAt: asked, decidedAt: null });
  setPct(80);
  for (let i = 0; i < 3; i++) assert.deepEqual(ac.checkMaster(hooks), { due: false, why: 'approval' });
  assert.equal(runs.length, 0);
  // Decided (the decision is a turn of its own; after it the compaction runs).
  store.state.approvals[0].status = 'approved';
  assert.equal(ac.checkMaster(hooks).due, true);
  assert.equal(runs.length, 1);

  // An approval left pending from before the user's latest message doesn't hold it forever.
  reset();
  store.state.approvals.push({ id: 'a0', title: 'Old', details: '', itemId: null, version: null, status: 'pending', comment: null, createdAt: new Date(Date.now() - 3600_000).toISOString(), decidedAt: null });
  store.postChat('user', 'something else');
  setPct(80);
  assert.equal(ac.checkMaster(hooks).due, true);
});

test('Review mode (a canvas review) and an awaited watch defer it; it retries when they end', () => {
  reset();
  setPct(85);
  store.state.canvas.review = { on: true, seq: 1, by: 'agent', at: new Date().toISOString() };
  assert.deepEqual(ac.checkMaster(hooks), { due: false, why: 'review' });
  store.state.canvas.review = { on: false, seq: 2, by: 'user', at: new Date().toISOString() };
  store.state.watchdog!.watches.push({ id: 'deploy', what: 'the deploy', checkBy: null, until: new Date(Date.now() + 3600_000).toISOString(), createdAt: new Date().toISOString(), awaited: true, origin: null });
  assert.deepEqual(ac.checkMaster(hooks), { due: false, why: 'awaited' });
  // A watch the user doesn't wait on is no reason to wait.
  store.state.watchdog!.watches[0].awaited = false;
  assert.equal(ac.checkMaster(hooks).due, true);
  assert.equal(runs.length, 1);
});

test('0 turns it off, at any level', () => {
  reset();
  ac.setThresholds({ master: 0 });
  setPct(99);
  for (let i = 0; i < 3; i++) assert.deepEqual(ac.checkMaster(hooks), { due: false, why: 'off' });
  assert.equal(runs.length, 0);
  // A lower threshold applies at once.
  ac.setThresholds({ master: 50 });
  setPct(55);
  assert.deepEqual(ac.checkMaster(hooks), { due: true, pct: 55, threshold: 50 });
});

test('a worker over 80% between turns writes a summary, starts a fresh session and continues from brief + summary', async () => {
  reset();
  let pct: number | null = 83;
  const prompts: string[] = [];
  let resets = 0;
  const fake = {
    status: () => (pct === null ? null : { context_window: { used_percentage: pct } }),
    runTurn: async (p: string) => (prompts.push(p), { ok: true, sent: true, text: 'Built the parser; next: tests.', reason: 'done' as const }),
    reset: async () => {
      resets++;
      pct = null;
    },
  };
  const w: { autoCompactedAt?: string | null } = {};
  store.state.workers.push(w as never);
  const c = await ac.compactWorkerIfDue(w, fake, '# Brief\nBuild a parser.', { now: T0 });
  assert.ok(c);
  assert.equal(c.pct, 83);
  assert.equal(c.threshold, 80);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0], ac.WORKER_COMPACT_PROMPT);
  assert.equal(resets, 1);
  assert.match(c.carry, /# Brief\nBuild a parser\./);
  assert.match(c.carry, /Built the parser; next: tests\./);
  // Fresh session: nothing more to do; and not again within 10 minutes even if it fills up fast.
  assert.equal(await ac.compactWorkerIfDue(w, fake, 'b', { now: T0 + MIN }), null);
  pct = 95;
  assert.equal(await ac.compactWorkerIfDue(w, fake, 'b', { now: T0 + 5 * MIN }), null);
  assert.equal(prompts.length, 1);
  // Below the threshold, or 0: nothing.
  const w2: { autoCompactedAt?: string | null } = {};
  pct = 79;
  assert.equal(await ac.compactWorkerIfDue(w2, fake, 'b', { now: T0 }), null);
  pct = 99;
  assert.equal(await ac.compactWorkerIfDue(w2, fake, 'b', { now: T0, threshold: 0 }), null);
  assert.equal(prompts.length, 1);
  // A failed summary keeps the session (no reset), and the worker carries on as it was.
  const failing = { ...fake, runTurn: async () => ({ ok: false, sent: true, text: '', reason: 'error' as const }) };
  assert.equal(await ac.compactWorkerIfDue(w2, failing, 'b', { now: T0 }), null);
  assert.equal(resets, 1);
});

// CX1 (0.4.12): on 4 Dec the master reached ~87% with the threshold at 70% while it worked through back-to-back inbox
// items: a hold (an approval it had asked for, an awaited watch) kept deferring the compaction while each next item
// was delivered at once, so the context only grew. With items waiting, the next turn adds to the context anyway: the
// compaction runs first (the items wait in the inbox), whatever the hold.
test('items waiting in the inbox: compacted before the next one, even while an approval or an awaited watch holds it', () => {
  reset();
  store.postChat('user', 'publish it and keep an eye on the deploy');
  store.state.approvals.push({ id: 'a1', title: 'Publish', details: '', itemId: null, version: null, status: 'pending', comment: null, createdAt: new Date(Date.now() + 1000).toISOString(), decidedAt: null });
  store.state.watchdog!.watches.push({ id: 'deploy', what: 'the deploy', checkBy: null, until: new Date(Date.now() + 3600_000).toISOString(), createdAt: new Date().toISOString(), awaited: true, origin: null });
  setPct(87);
  let inbox = 0;
  const h = { ...hooks, queued: () => inbox };
  assert.deepEqual(ac.checkMaster(h), { due: false, why: 'approval' }, 'idle, nothing waiting: the hold stands');
  inbox = 2;
  assert.deepEqual(ac.checkMaster(h), { due: true, pct: 87, threshold: 70 });
  assert.equal(runs.length, 1);
  // Mid-turn still never.
  runQueued();
  turnRunning = true;
  setPct(90);
  clock = T0 + 20 * MIN;
  assert.deepEqual(ac.checkMaster(h), { due: false, why: 'busy' });
});

test('with items waiting the gap after the last auto-compact is 2 minutes, not 10', () => {
  reset();
  let inbox = 3;
  const h = { ...hooks, queued: () => inbox };
  setPct(75);
  assert.equal(ac.checkMaster(h).due, true);
  runQueued();
  setPct(88);
  clock = T0 + 1 * MIN;
  assert.deepEqual(ac.checkMaster(h), { due: false, why: 'recent' });
  clock = T0 + 2 * MIN + 1;
  assert.equal(ac.checkMaster(h).due, true);
  inbox = 0;
  runQueued();
  setPct(88);
  clock = T0 + 5 * MIN;
  assert.deepEqual(ac.checkMaster(h), { due: false, why: 'recent' }, 'idle: the 10 minutes');
});

test('an approval asked more than 200 chat messages after the user\'s last message still holds (idle), and one left 30 minutes no longer does', () => {
  reset();
  const u = store.postChat('user', 'go through the worker reports');
  u.ts = new Date(Date.now() - 60 * MIN).toISOString(); // an hour ago
  // Long back-to-back work: many messages, none from the user.
  for (let i = 0; i < 250; i++) store.postChat(i % 2 ? 'assistant' : 'event', `report ${i}`);
  // Asked long after the user's message (the old look found no user message in the last 200 and held on any approval).
  store.state.approvals.push({ id: 'a2', title: 'Send', details: '', itemId: null, version: null, status: 'pending', comment: null, createdAt: new Date(Date.now() - 40 * MIN).toISOString(), decidedAt: null });
  setPct(80);
  assert.equal(ac.masterHold(), null, 'pending for 40 minutes: the user is not deciding right now');
  store.state.approvals[0].createdAt = new Date(Date.now() - 5 * MIN).toISOString();
  assert.equal(ac.masterHold(), 'approval');
});

test('the decision is visible: lastDecision() says the level, the threshold and why a due compaction waits', () => {
  reset();
  setPct(80);
  store.postChat('user', 'x');
  store.state.approvals.push({ id: 'a3', title: 'Send', details: '', itemId: null, version: null, status: 'pending', comment: null, createdAt: new Date(Date.now() + 1000).toISOString(), decidedAt: null });
  ac.checkMaster(hooks);
  assert.deepEqual(ac.lastDecision(), { due: false, why: 'approval', pct: 80, threshold: 70 });
});
