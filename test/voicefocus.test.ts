import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, beforeEach, mock, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Only the agent in focus speaks (item 78, docs/voice-focus.md). In process, on a temp home and a fake clock, turns
// played the way the master loop plays them: a reply for clients that have switched to another agent is held (not
// spoken, counted as unheard) and is taken, oldest first, by the first device that switches back.

const HOME = tmpDir('upa-voicefocus-');
process.env.UPA_HOME = HOME;
delete process.env.UPA_LAUNCHPAD_URL;
delete process.env.UPA_VOICE_FOCUS;
const { store } = await import('../server/store.ts');
const inbox = await import('../server/inbox.ts');
const { pendingUpdates, clearUpdates, addUpdate } = await import('../server/updates.ts');
const vf = await import('../server/voicefocus.ts');
const uh = await import('../server/unheard.ts');
const wd = await import('../server/watchdog.ts');
const { callVerb } = await import('../server/verbs.ts');
const { bus } = await import('../server/bus.ts');
const { autoRead } = await import(path.join(import.meta.dirname, '..', 'web', 'speakrule.js'));
store.load();

const MIN = 60_000;
const T0 = Date.parse('2026-11-06T10:00:00Z');
const master = { session: 'master', role: 'master', workerId: null } as const;
const voices = new Set<string>();
inbox.setLiveCheck((o) => !o.startsWith('voice:') || voices.has(o));
const offs: (() => unknown)[] = [];

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: T0 });
  store.state.inbox = [];
  store.state.watchdog = { watches: [], log: [] };
  clearUpdates('all');
  uh.resetUnheard();
  vf.resetFocus();
  voices.clear();
  for (const off of offs.splice(0)) off();
});
after(() => {
  mock.timers.reset();
});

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
const tab = (id: string) => (offs.push(inbox.panelConnected(id)), `panel:${id}`);
const counts: number[] = [];
uh.unheardEvents.on('count', (n: number) => counts.push(n));

test('a reply from an agent that is not in focus is held, not spoken, and the unheard count rises', async () => {
  const tv = tab('tvB');
  said(tv, 'summarise my inbox');
  vf.setFocus(tv, false); // the TV switched to another agent while this one worked
  counts.length = 0;
  const { meta, m } = await turn('SAY: Three emails need you.\n\nDetails…');
  assert.match(meta.held!, /^h/);
  assert.deepEqual(meta.origin, [tv]);
  assert.equal(meta.background, undefined);
  assert.equal(pendingUpdates().length, 0, 'not a background update');
  assert.equal(uh.unheardCount(), 1);
  assert.deepEqual(counts, [1]);
  const u = uh.pendingUnheard()[0]!;
  assert.equal(u.text, 'Three emails need you.');
  assert.equal(u.spoken, true);
  // No panel reads it aloud by itself, not even the one that asked.
  const ctx = { origin: 'tvB', speakOn: true, voiceTurn: true, hidden: false, lastSent: T0, now: T0, windowMs: 60_000 };
  assert.equal(autoRead(m, ctx), false);
  // A second held reply counts too.
  said(tv, 'and my calendar');
  await turn('SAY: Two meetings.');
  assert.equal(uh.unheardCount(), 2);
  assert.deepEqual(counts, [1, 2]);
});

test('the agent in focus speaks as before: nothing held', async () => {
  const tv = tab('tvA');
  said(tv, 'hello');
  vf.setFocus(tv, true);
  const { meta } = await turn('SAY: Hi.');
  assert.deepEqual(meta, { origin: [tv] });
  assert.equal(uh.unheardCount(), 0);
  // A client that never said anything about focus (a standalone tab, an old app) is in focus.
  const other = tab('plain');
  said(other, 'hello');
  assert.deepEqual((await turn('SAY: Hi.')).meta, { origin: [other] });
});

test('a switch plays the held replies in order, oldest first, and clears them; the next device gets none', async () => {
  const tv = tab('tvC');
  vf.setFocus(tv, false);
  const posted: any[] = [];
  for (const [q, a] of [['one', 'SAY: First.'], ['two', 'SAY: Second.'], ['three', 'SAY: Third.']] as const) {
    said(tv, q);
    posted.push((await turn(a)).m);
    mock.timers.tick(MIN);
  }
  assert.equal(uh.unheardCount(), 3);
  counts.length = 0;
  const got = uh.takeUnheard('voice:vs9', 'Pixel');
  assert.deepEqual(got.map((u) => u.text), ['First.', 'Second.', 'Third.']);
  assert.equal(uh.unheardCount(), 0);
  assert.deepEqual(counts, [0]);
  // Heard per device: the phone heard them, the TV switching back later doesn't hear them again.
  assert.deepEqual(uh.takeUnheard(tv, 'TV'), []);
  assert.equal(uh.heardOn('Pixel').length, 3);
  assert.equal(uh.heardOn('TV').length, 0);
  // They stay in the chat (as posted, marked held: no panel reads them again by itself).
  assert.deepEqual(posted.map((m) => m.text), ['SAY: First.', 'SAY: Second.', 'SAY: Third.']);
  assert.ok(posted.every((m) => m.meta.held));
});

test('per device: a reply heard on the TV is not replayed on the phone; a held reply goes to whichever switches first', async () => {
  const desk = tab('deskD');
  vf.setFocus(desk, false);
  said(desk, 'q1');
  await turn('SAY: For the desk.');
  // The TV switches first.
  assert.deepEqual(uh.takeUnheard('panel:tvD', 'TV').map((u) => u.text), ['For the desk.']);
  said(desk, 'q2');
  await turn('SAY: Later one.');
  // Now the phone switches first.
  assert.deepEqual(uh.takeUnheard('voice:vs3', 'Pixel').map((u) => u.text), ['Later one.']);
  assert.deepEqual(uh.heardOn('TV').map((u) => u.text), ['For the desk.']);
  assert.deepEqual(uh.heardOn('Pixel').map((u) => u.text), ['Later one.']);
  assert.deepEqual(uh.takeUnheard('panel:tvD', 'TV'), []);
});

test('the phone switched away (its session here closed): the reply to what it said is held, not a background update', async () => {
  voices.add('voice:vs1');
  said('voice:vs1', 'push to prod');
  vf.setFocus('voice:vs1', false); // the launchpad moved the phone to another agent
  voices.clear(); // and its session here closed
  mock.timers.tick(10 * MIN);
  const { meta } = await turn('SAY: Prod is live.');
  assert.match(meta.held!, /^h/);
  assert.deepEqual(meta.origin, ['voice:vs1']);
  assert.equal(pendingUpdates().length, 0);
  assert.equal(uh.unheardCount(), 1);
});

test('an awaited-watch result for a device that switched away is held; a hidden launchpad panel is no successor', async () => {
  const tv = tab('tvE');
  const hiddenPanel = tab('tvE2'); // another panel of this agent, mounted but hidden in a launchpad
  said(tv, 'deploy it');
  await turn('Deploying.', () => callVerb('watch', { id: 'dep', what: 'deploy' }, master, 'mcp'));
  assert.equal(wd.watchdogView().watches[0]!.awaited, true);
  vf.setFocus(tv, false);
  vf.setFocus(hiddenPanel, false);
  mock.timers.tick(10 * MIN);
  inbox.enqueue('task notification', 'deploy finished');
  const { meta } = await turn('SAY: It is live.', () => callVerb('unwatch', { id: 'dep' }, master, 'mcp'));
  assert.match(meta.held!, /^h/);
  assert.deepEqual(meta.origin, [tv]);
  assert.equal(meta.awaited, 'spoken');
  assert.equal(pendingUpdates().length, 0);
  assert.equal(uh.pendingUnheard()[0]!.text, 'It is live.');
});

test('"speak other agents\' replies right away" is off by default; on, the client counts as in focus and nothing is held', async () => {
  assert.equal(vf.FOCUS_DEFAULTS.speakNow, false);
  assert.equal(vf.FOCUS_DEFAULTS.chime, true);
  assert.equal(vf.FOCUS_DEFAULTS.cue, true);
  const tv = tab('tvF');
  said(tv, 'q');
  // With the setting on, the panel keeps reporting itself in focus (web/voicefocus.js) when it is hidden.
  vf.setFocus(tv, true);
  assert.deepEqual((await turn('SAY: Right away.')).meta, { origin: [tv] });
  assert.equal(uh.unheardCount(), 0);
  // UPA_VOICE_FOCUS=off: the whole feature off.
  process.env.UPA_VOICE_FOCUS = 'off';
  vf.setFocus(tv, false);
  said(tv, 'q2');
  assert.deepEqual((await turn('SAY: Old way.')).meta, { origin: [tv] });
  delete process.env.UPA_VOICE_FOCUS;
});

test('approvals and browser hand-offs still notify at once', async () => {
  const tv = tab('tvG');
  vf.setFocus(tv, false);
  said(tv, 'publish the post');
  const events: any[] = [];
  const on = (e: any) => events.push(e);
  bus.on('event', on);
  // The approval card is posted mid-turn: not held (its meta has no `held`), so it is announced as before.
  const items = inbox.drain();
  inbox.turnEvents.emit('start', items);
  const approvalMeta = inbox.turnOrigin();
  assert.equal(approvalMeta.held, undefined);
  assert.deepEqual(approvalMeta.origin, [tv]);
  const meta = inbox.turnOrigin(true);
  store.postChat('assistant', 'SAY: Ready to publish.', { ...meta });
  inbox.turnEvents.emit('end', { items, sent: true, ok: true, text: 'SAY: Ready to publish.' });
  assert.ok(meta.held);
  // A browser hand-off is a "handoff" update, made at once whatever has the focus (browserhandoff.ts).
  addUpdate({ id: 'u-bh', ts: new Date().toISOString(), title: 'x', text: 'The browser needs you', detail: '', kind: 'handoff', source: 'browser', approvals: [] });
  assert.equal(pendingUpdates().at(-1)!.kind, 'handoff');
  assert.ok(events.some((e) => e.type === 'updates'));
  assert.ok(events.some((e) => e.type === 'unheard' && e.count === 1));
  bus.off('event', on);
});

test('the cue line names the agent and says nothing of the reply', () => {
  assert.equal(vf.cueLine('Professional'), 'Professional has a reply for you');
  assert.equal(vf.cueLine('Work', 3), 'Work has 3 replies for you');
  assert.equal(vf.cueLine(''), 'Another agent has a reply for you');
});

test('held replies survive a restart (state/unheard.json)', async () => {
  const tv = tab('tvH');
  vf.setFocus(tv, false);
  said(tv, 'q');
  await turn('SAY: Kept.');
  const saved = JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'unheard.json'), 'utf8'));
  assert.equal(saved.unheard.at(-1).text, 'Kept.');
});
