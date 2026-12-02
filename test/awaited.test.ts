import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, mock, test } from 'node:test';

// Results the user is waiting for (docs/voice-session.md): a watch registered while handling a user's item is awaited
// and keeps where they asked; the later turn that unwatches it (a worker finished, a task notification, a watchdog
// check, long after the conversation window) is a reply for that client, not a background update. In process, on a
// temp home and a fake clock, turns played the way the master loop plays them.

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-awaited-'));
process.env.UPA_HOME = HOME;
const { hhmm, store } = await import('../server/store.ts');
const inbox = await import('../server/inbox.ts');
const { pendingUpdates, clearUpdates } = await import('../server/updates.ts');
const wd = await import('../server/watchdog.ts');
const { callVerb } = await import('../server/verbs.ts');
store.load();

const MIN = 60_000;
const T0 = Date.parse('2026-10-25T14:27:00Z');
const master = { session: 'master', role: 'master', workerId: null } as const;

// Which voice sessions are connected.
const voices = new Set(['voice:vs1']);
inbox.setLiveCheck((o) => !o.startsWith('voice:') || voices.has(o));

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: T0 });
  store.state.inbox = [];
  store.state.watchdog = { watches: [], log: [] };
  clearUpdates('all');
  voices.clear();
  voices.add('voice:vs1');
});
after(() => mock.timers.reset());

/** One master turn: drain the inbox, run `during` (the verbs it calls), post the reply, end. Returns the reply's meta. */
async function turn(reply: string, during: () => Promise<unknown> | unknown = () => {}) {
  const items = inbox.drain();
  inbox.turnEvents.emit('start', items);
  await during();
  const meta = inbox.turnOrigin(true);
  const m = store.postChat('assistant', reply, { ...meta });
  inbox.turnEvents.emit('end', { items, sent: true, ok: true, text: reply });
  return { meta, m, cls: inbox.turnClass(items) };
}
const said = (o: string, text: string, from = 'you (spoken)') => inbox.origin.run(o, () => inbox.enqueue(from, text));
const watchVerb = (a: Record<string, unknown>) => callVerb('watch', a, master, 'mcp') as Promise<any>;
const unwatchVerb = (id: string) => callVerb('unwatch', { id }, master, 'mcp') as Promise<any>;

test('a watch made while handling the user\'s item is awaited, keeps their origin, and is flagged after 15 min', async () => {
  said('voice:vs1', 'Go ahead and push to prod');
  await turn('SAY: Deploying to prod now.', async () => {
    const r = await watchVerb({ id: 'prod-206', what: 'prod deploy of 206' });
    assert.match(r.note, /user is waiting/);
  });
  const w = wd.watchdogView().watches[0]!;
  assert.equal(w.awaited, true);
  assert.equal(w.origin, 'voice:vs1');
  assert.equal(w.checkBy, new Date(T0 + 15 * MIN).toISOString());
  // Persisted with the state.
  store.flush();
  assert.equal(JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8')).watchdog.watches[0].origin, 'voice:vs1');
  // The digest says the user waits, and flags it once check_by has passed.
  const s = await wd.snapshot(T0 + 16 * MIN);
  const text = wd.digest(s, T0 + 16 * MIN);
  assert.match(text, /- ⚠ watch "prod-206" \(the user is waiting for this\): prod deploy of 206/);
  assert.ok(text.includes(`overdue: expected by ${hhmm(T0 + 15 * 60_000)}`), text); // local time
  // awaited: false, given explicitly, is plain.
  said('panel:tabA', 'also watch the CDN purge', 'you');
  await turn('ok', () => watchVerb({ id: 'cdn', what: 'cdn purge', awaited: false }));
  const cdn = wd.watchdogView().watches.find((x) => x.id === 'cdn')!;
  assert.equal(cdn.awaited, undefined);
  assert.equal(cdn.checkBy, null);
});

test('the turn that unwatches it 10 minutes later is a reply for that voice session: no update; the window starts again', async () => {
  said('voice:vs1', 'Go ahead and push to prod');
  await turn('Deploying.', () => watchVerb({ id: 'prod-206', what: 'prod deploy' }));
  mock.timers.tick(10 * MIN);
  inbox.enqueue('task notification', 'background deploy prod-206 finished: ok');
  const before = pendingUpdates().length;
  const { meta, cls } = await turn('SAY: Prod is live.\n\nDeploy 206 finished.', async () => {
    assert.match((await unwatchVerb('prod-206')).note, /reaches them like a normal reply/);
  });
  // Asked by voice: `awaited: 'spoken'`, so whoever reads it reads it aloud.
  assert.deepEqual(meta, { origin: ['voice:vs1'], awaited: 'spoken' });
  assert.deepEqual(cls, { origin: ['voice:vs1'], awaited: 'spoken' }); // what the voice session's adopt() reads
  assert.equal(pendingUpdates().length, before, 'no background update');
  assert.equal(wd.watchdogView().watches.length, 0);
  // The conversation goes on from the report: a worker finishing 30 s later is spoken there too.
  assert.equal(inbox.lastActivity()!.origin, 'voice:vs1');
  assert.equal(inbox.lastActivity()!.at, T0 + 10 * MIN);
  mock.timers.tick(30_000);
  inbox.enqueue('worker "seo" (wab12) finished: done', 'done');
  assert.deepEqual((await turn('The SEO report is ready.')).meta, { origin: ['voice:vs1'] });
});

test('asked on a panel tab: the tab reads it (still connected); the tab closed: a background update', async () => {
  const gone = inbox.panelConnected('tabA');
  said('panel:tabA', 'deploy it', 'you');
  await turn('Deploying.', () => watchVerb({ id: 'd1', what: 'deploy' }));
  said('panel:tabA', 'and deploy the docs', 'you');
  await turn('Deploying the docs.', () => watchVerb({ id: 'd2', what: 'docs deploy' }));
  mock.timers.tick(10 * MIN);
  inbox.enqueue('worker "deploy" (wd1) finished: done', 'ok');
  assert.deepEqual((await turn('The site is live.', () => unwatchVerb('d1'))).meta, { origin: ['panel:tabA'] });
  // The tab is closed, and no other client is there: the next report falls back to a background update with its
  // notification.
  voices.clear();
  assert.equal(gone(), true, 'its last stream');
  mock.timers.tick(10 * MIN);
  inbox.enqueue('worker "docs" (wd2) finished: done', 'ok');
  const before = pendingUpdates().length;
  const { meta } = await turn('The docs are live.', () => unwatchVerb('d2'));
  assert.equal(meta.background, true);
  assert.equal(pendingUpdates().length, before + 1);
  assert.equal(pendingUpdates().at(-1)!.text, 'The docs are live.');
  // Reopened (the same tab reconnects its stream): live again.
  const again = inbox.panelConnected('tabA');
  assert.equal(inbox.originLive('panel:tabA'), true);
  again();
});

test('the tab that asked is gone: the tab used last that is in view reads it instead, the same person\'s', async () => {
  voices.clear();
  const offA = inbox.panelConnected('tabA', 'ann', T0);
  said('panel:tabA', 'deploy it', 'you (spoken)');
  await turn('Deploying.', () => watchVerb({ id: 'd', what: 'deploy' }));
  assert.equal(wd.watchdogView().watches[0]!.spoken, true);
  offA(); // reloaded: tabA is gone, tabNew is the page after the reload; tabBob is a colleague's (staff accounts)
  const offB = inbox.panelConnected('tabNew', 'ann', T0 + MIN);
  const offC = inbox.panelConnected('tabBob', 'bob', T0 + 2 * MIN);
  const offD = inbox.panelConnected('tabAnn2', 'ann', T0 + 3 * MIN);
  inbox.panelActive('tabAnn2', false, false); // Ann's other tab, newer but hidden
  mock.timers.tick(10 * MIN);
  inbox.enqueue('task notification', 'deploy finished');
  const before = pendingUpdates().length;
  const { meta } = await turn('SAY: It is live.', () => unwatchVerb('d'));
  assert.deepEqual(meta, { origin: ['panel:tabNew'], awaited: 'spoken' });
  assert.equal(pendingUpdates().length, before, 'no update: it is spoken once, there');
  // The conversation goes on in tabNew.
  assert.equal(inbox.lastActivity()!.origin, 'panel:tabNew');
  for (const off of [offB, offC, offD]) off();
});

test('after a server restart every tab id is new: a never-seen origin is gone too (it was taken as there)', async () => {
  voices.clear();
  said('panel:oldtab', 'deploy it', 'you (spoken)'); // asked before the restart: this process never saw that tab's stream
  await turn('Deploying.', () => watchVerb({ id: 'r', what: 'deploy' }));
  const off = inbox.panelConnected('newtab');
  mock.timers.tick(10 * MIN);
  inbox.enqueue('task notification', 'deploy finished');
  assert.deepEqual((await turn('SAY: Done.', () => unwatchVerb('r'))).meta, { origin: ['panel:newtab'], awaited: 'spoken' });
  // No tab at all: a background update (it waits in the pill and on the phone).
  off();
  said('panel:newtab', 'deploy again', 'you');
  await turn('Deploying.', () => watchVerb({ id: 'r2', what: 'deploy' }));
  mock.timers.tick(10 * MIN);
  inbox.enqueue('task notification', 'deploy finished');
  const before = pendingUpdates().length;
  assert.equal((await turn('Done again.', () => unwatchVerb('r2'))).meta.background, true);
  assert.equal(pendingUpdates().length, before + 1);
});

test('the tab that asked is hidden: another tab in view reads it; none: a background update, played when it is back', async () => {
  voices.clear();
  const offA = inbox.panelConnected('tabA');
  said('panel:tabA', 'deploy it', 'you');
  await turn('Deploying.', () => watchVerb({ id: 'h', what: 'deploy' }));
  inbox.panelActive('tabA', false, false);
  mock.timers.tick(10 * MIN);
  inbox.enqueue('task notification', 'deploy finished');
  const before = pendingUpdates().length;
  const { meta } = await turn('Deployed.', () => unwatchVerb('h'));
  assert.equal(meta.background, true, 'typed, hidden, alone: the pill');
  assert.equal(pendingUpdates().length, before + 1);
  // In view again, asked again: its own (typed: no `awaited: 'spoken'`, so read only in a voice conversation, as before).
  inbox.panelActive('tabA', true, true);
  said('panel:tabA', 'deploy again', 'you');
  await turn('Deploying.', () => watchVerb({ id: 'h2', what: 'deploy' }));
  mock.timers.tick(10 * MIN);
  inbox.enqueue('task notification', 'deploy finished');
  assert.deepEqual((await turn('Deployed.', () => unwatchVerb('h2'))).meta, { origin: ['panel:tabA'] });
  offA();
});

test('the voice session that asked has disconnected: a background update', async () => {
  said('voice:vs1', 'push to prod');
  await turn('Deploying.', () => watchVerb({ id: 'p', what: 'prod' }));
  voices.clear();
  mock.timers.tick(10 * MIN);
  inbox.enqueue('task notification', 'done');
  const before = pendingUpdates().length;
  const { meta } = await turn('Prod is live.', () => unwatchVerb('p'));
  assert.equal(meta.background, true);
  assert.equal(pendingUpdates().length, before + 1);
});

test('a watch nobody waits for, or one made in a watchdog turn, unwatched later: a background update as before', async () => {
  said('voice:vs1', 'upload it in the background, no rush');
  await turn('Uploading.', () => watchVerb({ id: 'up', what: 'upload', awaited: false }));
  // A watch made in a watchdog turn (no user item): not awaited.
  mock.timers.tick(2 * MIN);
  inbox.enqueue('watchdog', 'Watchdog check: 1 item in flight, none flagged.');
  await turn('I restarted the upload and watch it again.', () => watchVerb({ id: 'up2', what: 'upload retry', check_by: '+30m' }));
  const up2 = wd.watchdogView().watches.find((w) => w.id === 'up2')!;
  assert.equal(up2.awaited, undefined);
  assert.equal(up2.checkBy, new Date(T0 + 32 * MIN).toISOString());
  for (const id of ['up', 'up2']) {
    mock.timers.tick(10 * MIN);
    inbox.enqueue('task notification', `${id} finished`);
    const before = pendingUpdates().length;
    const { meta } = await turn(`${id} is done.`, () => unwatchVerb(id));
    assert.equal(meta.background, true, id);
    assert.equal(pendingUpdates().length, before + 1, id);
  }
});

test('re-registering an awaited watch in a background turn keeps it awaited; a report within the window stays as it was', async () => {
  said('voice:vs1', 'push to prod');
  await turn('Deploying.', () => watchVerb({ id: 'p', what: 'prod' }));
  mock.timers.tick(20 * MIN);
  inbox.enqueue('watchdog', 'Watchdog check: 1 item in flight, 1 possibly stuck (⚠).');
  await turn('The deploy was retried.', () => watchVerb({ id: 'p', what: 'prod, retried', check_by: '+10m' }));
  const w = wd.watchdogView().watches[0]!;
  assert.deepEqual([w.awaited, w.origin, w.what], [true, 'voice:vs1', 'prod, retried']);
  // The user talks on the panel meanwhile; the report comes within that window: the panel tab that was active speaks.
  said('panel:tabB', 'anything else?', 'you');
  await turn('Nothing else.');
  mock.timers.tick(20_000);
  inbox.enqueue('task notification', 'done');
  assert.deepEqual((await turn('Prod is live.', () => unwatchVerb('p'))).meta, { origin: ['panel:tabB'] });
});

test('the CLAUDE.md sections say how to report an awaited result (in full in reference/watchdog.md)', () => {
  const md = wd.watchdogSection();
  assert.match(md, /A watch made while you handle the user's message is awaited: in the turn where you `unwatch` it, lead your reply\nwith the result/);
  assert.match(md, /it reaches them like a normal reply/);
  const ref = wd.watchdogReference();
  assert.ok(ref.includes('When you started something the user is waiting for, register it with `watch` (awaited); report the result in the turn where you unwatch it, and it reaches the user like a normal reply.'), ref);
});
