import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

// The watchdog (server/watchdog.ts), in process on a temp home and a fake clock: it injects one digest only while work
// is in flight, skips when idle or while the master is busy, never stacks, flags stalls and approval waits, keeps
// WATCHDOG_OK turns out of the chat and the updates, and keeps the master's watches.

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-watchdog-'));
process.env.UPA_HOME = HOME;
const { store } = await import('../server/store.ts');
const { turnEvents } = await import('../server/inbox.ts');
const { loadTools } = await import('../server/tools.ts');
const { pendingUpdates } = await import('../server/updates.ts');
const wd = await import('../server/watchdog.ts');
const workers = await import('../server/workers.ts');
const { callVerb } = await import('../server/verbs.ts');
store.load();
loadTools();

const MIN = 60_000;
const T0 = Date.parse('2026-10-25T12:00:00Z');
const iso = (t: number) => new Date(t).toISOString();
let busy = false;
wd.setBusyCheck(() => busy);

function reset() {
  store.state.inbox = [];
  store.state.workers = [];
  store.state.approvals = [];
  store.state.watchdog = { watches: [], log: [] };
  fs.rmSync(path.join(HOME, 'tool-data'), { recursive: true, force: true });
  fs.rmSync(path.join(HOME, 'tools'), { recursive: true, force: true });
  busy = false;
}

function addWorker(over: Record<string, unknown> = {}) {
  const w = {
    id: `w${Math.random().toString(36).slice(2, 8)}`, name: 'site', task: 't', approach: '', verification: '', folder: path.join(HOME, 'ws'), model: 'sonnet', effort: 'medium',
    tools: [], extraDirs: [], status: 'working', progress: [], result: null, pending: [], briefSent: true, nudges: 0, costUsd: 0, createdAt: iso(T0 - 5 * MIN), finishedAt: null, ...over,
  } as any;
  store.state.workers.push(w);
  return w;
}
const dogItems = () => store.state.inbox.filter((i) => i.from === 'watchdog');

test('no work in flight: no item; the next look is a full interval later', async () => {
  reset();
  // A finished worker and a stopped one aren't work in flight.
  addWorker({ status: 'done' });
  addWorker({ status: 'stopped' });
  assert.equal((await wd.check(T0)).result, 'idle');
  assert.equal(store.state.inbox.length, 0);
  // Work starts 5 minutes later: not checked until the interval (15 min) is over.
  addWorker();
  assert.equal(dogItems().length, 0, String((await wd.check(T0 + 5 * MIN)).result));
  assert.equal((await wd.check(T0 + 15 * MIN)).result, 'injected');
  assert.equal(dogItems().length, 1);
});

test('one item per tick: missed ticks and an item not yet picked up never stack', async () => {
  reset();
  addWorker();
  assert.equal((await wd.check(T0)).result, 'injected');
  // Within the interval: nothing new.
  await wd.check(T0 + 5 * MIN);
  assert.equal(dogItems().length, 1);
  // Three hours later (the master never picked it up, the box slept): still one item, with the newest digest.
  assert.equal((await wd.check(T0 + 180 * MIN)).result, 'refreshed');
  assert.equal(dogItems().length, 1);
  assert.equal(dogItems()[0]!.ts, iso(T0 + 180 * MIN));
  assert.match(dogItems()[0]!.text, /no progress for 3 h 5 min/);
});

test('skips while the master is busy (or about to run) and tries again at the next look', async () => {
  reset();
  addWorker();
  busy = true;
  assert.equal((await wd.check(T0)).result, 'busy');
  assert.equal(dogItems().length, 0);
  busy = false;
  // Something else waits in the inbox: the master runs anyway, the watchdog waits.
  store.state.inbox.push({ id: 'i1', ts: iso(T0), from: 'you', text: 'hi' });
  assert.equal((await wd.check(T0 + MIN)).result, 'busy');
  store.state.inbox = [];
  // A minute later (not a full interval) it goes in.
  assert.equal((await wd.check(T0 + 2 * MIN)).result, 'injected');
  // Off: nothing at all.
  wd.setWatchdogSettings({ on: false });
  store.state.inbox = [];
  assert.equal((await wd.check(T0 + 60 * MIN)).result, 'off');
  assert.equal(dogItems().length, 0);
  wd.setWatchdogSettings({ on: true, minutes: 30 });
  assert.equal(wd.watchdogSettings().minutes, 30);
  assert.throws(() => wd.setWatchdogSettings({ minutes: 0 }), /1 to 240/);
});

test('the digest: ages, last progress, stall flags by type, unanswered questions, approval waits, tool jobs', async () => {
  reset();
  const at = T0 + 60 * MIN;
  const ok = addWorker({ name: 'fresh', progress: [{ ts: iso(at - 3 * MIN), text: 'building the page' }] });
  addWorker({ name: 'quiet', progress: [{ ts: iso(at - 40 * MIN), text: 'polling for the upload id' }] });
  const asker = addWorker({ name: 'asker', progress: [{ ts: iso(at - 30 * MIN), text: 'need the id' }] });
  workers.askMaster(asker.id, 'Which upload id?');
  asker.askedAt = iso(at - 25 * MIN);
  addWorker({ name: 'crashed', status: 'stalled', finishedAt: iso(at - 2 * MIN) });
  store.state.approvals.push({ id: 'a1', title: 'Publish lesson 19', details: '', itemId: null, version: null, status: 'pending', comment: null, createdAt: iso(at - 90 * MIN), decidedAt: null });
  // Tools declare their jobs with the manifest's `watch` field. batch-render (a user tool) keeps jobs.json under
  // tool-data/<slug>/ (a map of jobs); report-builder keeps a list in its own state/ folder.
  const render = path.join(HOME, 'tools', 'batch-render');
  fs.mkdirSync(render, { recursive: true });
  fs.writeFileSync(path.join(render, 'manifest.json'), JSON.stringify({ slug: 'batch-render', name: 'Batch render', description: 'x', watch: { jobsFile: 'state/jobs.json', running: ['running', 'uploading'], waiting: ['needs_approval'], maxMinutes: 45 } }));
  fs.mkdirSync(path.join(HOME, 'tool-data', 'batch-render'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'tool-data', 'batch-render', 'jobs.json'), JSON.stringify({
    jobs: {
      j1: { title: 'Clip 19', status: 'running', started: iso(at - 50 * MIN), updated: iso(at - 1 * MIN), detail: 'encoding' },
      j2: { title: 'Clip 18', status: 'uploading', started: iso(at - 35 * MIN), updated: iso(at - 31 * MIN), error: 'HTTP 503 from the host' },
      j3: { title: 'Forgotten', status: 'running', started: iso(at - 9000 * MIN), updated: iso(at - 9000 * MIN) },
      j4: { title: 'Clip 20', status: 'needs_approval', updated: iso(at - 10 * MIN) },
      j5: { title: 'Clip 17', status: 'done', updated: iso(at - 100 * MIN) },
    },
  }));
  const report = path.join(HOME, 'tools', 'report-builder');
  fs.mkdirSync(path.join(report, 'state'), { recursive: true });
  fs.writeFileSync(path.join(report, 'manifest.json'), JSON.stringify({ slug: 'report-builder', name: 'Reports', description: 'x', watch: { jobsFile: 'state/jobs.json' } }));
  fs.writeFileSync(path.join(report, 'state', 'jobs.json'), JSON.stringify([{ id: 'r1', name: 'Weekly report', status: 'running', updated: iso(at - 2 * MIN), detail: 'rendering charts' }]));
  // A tool without `watch` and one whose jobsFile tries to leave its folder are ignored.
  const sneaky = path.join(HOME, 'tools', 'sneaky');
  fs.mkdirSync(sneaky, { recursive: true });
  fs.writeFileSync(path.join(sneaky, 'manifest.json'), JSON.stringify({ slug: 'sneaky', name: 's', description: 'x', watch: { jobsFile: '../batch-render/state/jobs.json' } }));
  loadTools();
  const s = await wd.snapshot(at);
  const text = wd.digest(s, at);
  const block = (name: string) => text.split('\n- ').find((b) => b.includes(name)) ?? '';
  assert.match(text, /^Watchdog check: 7 items in flight, 5 possibly stuck/);
  assert.match(block('"fresh"'), /^worker "fresh" \(w\w+\): working · started 1 h 5 min ago · last progress 3 min ago\n  latest: building the page$/);
  assert.match(block('"quiet"'), /^⚠ .*\n.*\n  ⚠ no progress for 40 min \(> 30 min\)/);
  assert.match(block('"asker"'), /asking you[\s\S]*⚠ asked you a question; no answer for 25 min/);
  assert.match(block('"crashed"'), /stalled[\s\S]*⚠ its session stalled 2 min ago/);
  assert.match(block('Clip 19'), /batch-render: Clip 19 \(job j1\): running · [\s\S]*latest: encoding[\s\S]*⚠ running for 50 min \(usually done within 45 min\)/);
  assert.match(block('Clip 18'), /uploading[\s\S]*⚠ not updated for 31 min[\s\S]*⚠ error: HTTP 503 from the host/);
  assert.match(block('Weekly report'), /^report-builder: Weekly report \(job r1\): running · .*\n  latest: rendering charts\n/);
  assert.match(text, /Waiting for the user \(fine, nothing to do\):\n- approval a1 "Publish lesson 19" · 1 h 30 min\n- batch-render: Clip 20 \(job j4\): needs_approval/);
  assert.ok(!text.includes('Forgotten') && !text.includes('Clip 17'));
  assert.equal(s.active.filter((x) => x.label.startsWith('sneaky')).length, 0);
  assert.ok(!block('"fresh"').includes('⚠'));
  void ok;
  // Pending approvals alone are not work in flight: no wake-up for them.
  reset();
  store.state.approvals.push({ id: 'a2', title: 'x', details: '', itemId: null, version: null, status: 'pending', comment: null, createdAt: iso(T0), decidedAt: null });
  assert.equal((await wd.check(T0)).result, 'idle');
});

test('watch / unwatch: persisted, listed, overdue after check_by, dropped after until', async () => {
  reset();
  const r = (await callVerb('watch', { id: 'upload-19', what: 'Background upload of lesson 19', check_by: '+30m' }, { session: 'master', role: 'master', workerId: null }, 'mcp')) as any;
  assert.equal(r.watch.id, 'upload-19');
  store.flush();
  const saved = JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8'));
  assert.equal(saved.watchdog.watches[0].what, 'Background upload of lesson 19');
  // Watches are made on the real clock; look at them relative to it.
  const made = Date.parse(saved.watchdog.watches[0].createdAt);
  let s = await wd.snapshot(made + 10 * MIN);
  assert.equal(s.active.length, 1);
  assert.deepEqual(s.active[0]!.flags, []);
  s = await wd.snapshot(made + 42 * MIN);
  assert.match(s.active[0]!.flags[0]!, /^overdue: expected by \d\d:\d\d, 12 min ago$/);
  assert.match(wd.digest(s, made + 42 * MIN), /⚠ watch "upload-19": Background upload of lesson 19: check by/);
  // A watch is work in flight by itself.
  assert.equal((await wd.check(made + 42 * MIN, { force: true })).result, 'injected');
  // The same id replaces it; unwatch removes it; unknown ids are an error.
  wd.watch({ id: 'upload-19', what: 'Upload, retried', check_by: '+1h' });
  assert.equal(wd.watchdogView().watches.length, 1);
  await callVerb('unwatch', { id: 'upload-19' }, { session: 'master', role: 'master', workerId: null }, 'mcp');
  assert.equal(wd.watchdogView().watches.length, 0);
  assert.throws(() => wd.unwatch('nope'), /no watch nope/);
  // until: listed once more (flagged), then gone.
  wd.watch({ id: 'short', what: 'x', until: '+20m' }, T0);
  s = await wd.snapshot(T0 + 21 * MIN, true);
  assert.match(s.active[0]!.flags[0]!, /past its until/);
  assert.equal(wd.watchdogView().watches.length, 0);
  assert.equal(wd.parseWhen('+2h', T0), T0 + 120 * MIN);
  assert.equal(wd.parseWhen('2026-10-25T13:30:00Z', T0), Date.parse('2026-10-25T13:30:00Z'));
  assert.throws(() => wd.parseWhen('soonish', T0), /can't read the time/);
});

test('WATCHDOG_OK: silent and logged; a normal reply is posted and logged; mixed turns keep their reply', () => {
  reset();
  const dog = { from: 'watchdog', text: 'Watchdog check: 2 items in flight, 1 possibly stuck (⚠).\n...' };
  let r = wd.settleTurn([dog], 'WATCHDOG_OK', T0);
  assert.deepEqual(r, { silent: true, text: '' });
  assert.deepEqual(wd.watchdogView().log[0], { ts: iso(T0), result: 'ok', items: 2, stalls: 1, note: 'all OK' });
  assert.equal(wd.settleTurn([dog], '`WATCHDOG_OK`.\n').silent, true);
  // watchdog_ok, called during the turn, counts as the reply.
  turnEvents.emit('start', [dog]);
  wd.watchdogOk();
  assert.equal(wd.settleTurn([dog], 'Everything is fine.').silent, true);
  // A real report.
  r = wd.settleTurn([dog], 'SAY: The website worker was stuck waiting for an upload id; I sent it the id.\n\nDetails…', T0 + MIN);
  assert.equal(r.silent, false);
  assert.match(r.text, /^SAY: The website worker/);
  assert.equal(wd.watchdogView().log[0]!.result, 'reported');
  assert.match(wd.watchdogView().log[0]!.note, /^The website worker was stuck/);
  // With the user's message in the same turn: always posted, a stray WATCHDOG_OK line dropped.
  r = wd.settleTurn([dog, { from: 'you', text: 'hi' }], 'Hi! Here you go.\n\nWATCHDOG_OK');
  assert.deepEqual(r, { silent: false, text: 'Hi! Here you go.' });
  // Not a watchdog turn: untouched, not logged.
  const n = wd.watchdogView().log.length;
  assert.deepEqual(wd.settleTurn([{ from: 'you', text: 'x' }], 'WATCHDOG_OK'), { silent: false, text: 'WATCHDOG_OK' });
  assert.equal(wd.watchdogView().log.length, n);
});

test('a silent turn makes no background update; a watchdog report does', () => {
  reset();
  const items = [{ id: 'i9', ts: iso(T0), from: 'watchdog', text: 'Watchdog check: 1 item in flight, none flagged.' }];
  const before = pendingUpdates().length;
  turnEvents.emit('start', items);
  turnEvents.emit('end', { items, sent: true, ok: true, text: '', silent: true });
  assert.equal(pendingUpdates().length, before);
  turnEvents.emit('start', items);
  turnEvents.emit('end', { items, sent: true, ok: true, text: 'The upload had failed; I restarted it.' });
  const u = pendingUpdates().at(-1)!;
  assert.equal(pendingUpdates().length, before + 1);
  assert.equal(u.source, 'Watchdog');
  assert.equal(u.text, 'The upload had failed; I restarted it.');
});

test('the CLAUDE.md section explains the item, the checks and WATCHDOG_OK', () => {
  const md = wd.watchdogSection();
  assert.match(md, /^## Watchdog/);
  for (const s of ['[watchdog · HH:MM]', 'get_worker', 'screen: true', 'status verb', 'reply exactly `WATCHDOG_OK`', 'watchdog_ok', 'Never ask the user anything', 'watch({id, what, check_by,', 'unwatch(id)']) assert.ok(md.includes(s), s);
});

test('times are HH:MM in the server\'s time zone: inbox items and the digest', async () => {
  const tz = process.env.TZ;
  process.env.TZ = 'Asia/Kathmandu'; // +05:45, no daylight saving
  try {
    const { hhmm } = await import('../server/store.ts');
    const { formatInbox } = await import('../server/inbox.ts');
    const at = Date.parse('2026-10-27T10:05:00Z');
    assert.equal(hhmm(at), '15:50');
    assert.equal(formatInbox([{ id: 'i1', from: 'you', text: 'hi', ts: new Date(at).toISOString() } as any]), '[you · 15:50]\nhi');
    reset();
    wd.watch({ id: 'tz', what: 'x', check_by: '2026-10-27T10:05:00Z' }, at - 30 * MIN);
    const s = await wd.snapshot(at - 10 * MIN);
    assert.equal(s.active[0]!.status, 'check by 15:50');
    reset();
  } finally {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
});
