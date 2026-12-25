import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';

// COMPANION1, the window's rules (web/companion/companionlib.js), without a page: the start step and its countdown, what
// a spoken sentence means (Stop, carry on, the strict yes for sending, a click for the rest), the microphone (only open
// with no reason against it, shut at once, one open at a time), and what is shown for each state of the server.

const cl = await import(pathToFileURL(path.resolve(import.meta.dirname, '..', 'web', 'companion', 'companionlib.js')).href);
const tick = () => new Promise((r) => setImmediate(r));

const MODELS = [
  { id: 'claude/opus', label: 'Opus', engine: 'claude', engineLabel: 'Claude Code', efforts: ['low', 'medium', 'high'] },
  { id: 'local/x', label: 'X', engine: 'local', engineLabel: 'Local', efforts: [] },
];
const last = (o: object = {}) => ({ model: 'claude/opus', label: 'Opus', effort: 'high', available: true, ...o });

describe('COMPANION1 the start step', () => {
  test('the first time waits; the last choice counts down; a model that is gone asks', () => {
    assert.deepEqual(cl.startFrom({ models: MODELS, last: null }), { mode: 'first', model: 'claude/opus', effort: 'medium', why: '' });
    assert.deepEqual(cl.startFrom({ models: MODELS, last: last() }), { mode: 'soon', model: 'claude/opus', effort: 'high', why: '' });
    const gone = cl.startFrom({ models: MODELS, last: last({ model: 'claude/old', label: 'Old', available: false, why: 'Old is no longer offered.' }) });
    assert.equal(gone.mode, 'gone');
    assert.equal(gone.why, 'Old is no longer offered.');
    assert.equal(gone.model, 'claude/opus');
    assert.equal(cl.startFrom({ models: MODELS, last: last({ model: 'claude/old' }) }).mode, 'gone', 'said to be there, but not in the list: no auto start');
    assert.equal(cl.startFrom({ models: [], last: last() }).mode, 'none');
    assert.equal(cl.effortFor(MODELS[1], 'high'), '');
    assert.equal(cl.effortFor(MODELS[0], 'max'), 'medium');
  });

  test('the countdown: 3, 2, 1, start; stopped once, it never starts by itself', () => {
    const run = () => {
      const s = { said: [] as number[], went: 0, beat: () => {} };
      const c = cl.countdown({ tick: (n: number) => s.said.push(n), go: () => s.went++, every: (f: () => void) => ((s.beat = f), 1), clear: () => {} });
      return { s, c };
    };
    const a = run();
    a.s.beat(), a.s.beat();
    assert.deepEqual(a.s.said, [3, 2, 1]);
    assert.equal(a.s.went, 0);
    a.s.beat(), a.s.beat();
    assert.equal(a.s.went, 1);
    const b = run();
    b.s.beat();
    b.c.stop();
    for (let i = 0; i < 5; i++) b.s.beat();
    assert.equal(b.s.went, 0);
    assert.equal(b.c.running(), false);
  });
});

describe('COMPANION1 what a sentence means', () => {
  const send = { id: 'a1', voiceAllowed: true };
  const del = { id: 'a2', voiceAllowed: false };
  const on = (ask: object | null, o: object = {}) => ({ ask, askAt: 1000, began: 5000, phase: 'asking', ...o });

  test('"stop" on its own stops; in a sentence it is a request', () => {
    for (const t of ['Stop.', 'stop', 'STOP!', 'Stop, stop.', 'Kriya, stop', 'Please stop', 'stop it', 'Stop now.']) assert.equal(cl.meaning(t).do, 'stop', t);
    for (const t of ['Stop the music in the slides', 'Add a stop sign', 'Find the bus stop', 'don’t stop', 'nonstop']) assert.equal(cl.meaning(t).do, 'say', t);
    assert.equal(cl.meaning('stop', on(send)).do, 'stop', 'also while a question is up');
  });

  test('sending: only "yes, send it" and "approve" are a yes', () => {
    for (const t of ['Yes, send it.', 'yes send it', 'Approve', 'Approve.', 'Kriya, approve', 'Yes, approve', 'Yes, send it, please']) assert.deepEqual(cl.meaning(t, on(send)), { do: 'answer', yes: true, id: 'a1' }, t);
    for (const t of ['Yes', 'ok', 'Sure.', 'go ahead', 'approved', 'send it', 'yeah okay', 'Yes, please send it', 'Yes, approve it']) assert.equal(cl.meaning(t, on(send)).do, 'note', t);
    for (const t of ['Approve the budget in the sheet', 'Yes, send it to Asha as well', 'I approve of that plan', 'He said yes send it tomorrow']) assert.equal(cl.meaning(t, on(send)).do, 'say', t);
  });

  test('anything else needs a click: a spoken yes decides nothing and reaches nobody', () => {
    for (const t of ['Yes, send it', 'Approve', 'yes', 'delete it', 'Yes, delete them']) {
      const m = cl.meaning(t, on(del));
      assert.equal(m.do, 'note', t);
      assert.match(m.text, /click/);
    }
  });

  test('a no is always taken; a correction is a request', () => {
    for (const ask of [send, del]) for (const t of ['No', 'No.', 'No, don’t send it', "don't", 'Cancel']) assert.equal(cl.meaning(t, on(ask)).yes, false, t);
    assert.equal(cl.meaning('No, leave out Export', on(send)).do, 'say');
  });

  test('a yes that began before the question was on screen is not an answer to it', () => {
    assert.equal(cl.meaning('approve', on(send, { began: 900 })).do, 'note');
    assert.equal(cl.meaning('approve', on(send, { began: 1200 })).do, 'note', 'the detector fires a moment after speech begins');
    assert.equal(cl.meaning('approve', on(send, { began: 1400 })).do, 'answer');
    assert.equal(cl.meaning('approve', on(send, { askAt: Infinity })).do, 'note', 'not drawn yet');
    assert.equal(cl.meaning('approve', on(null)).do, 'say', 'no question: just words');
  });

  test('carry on: only when something waits for it', () => {
    const w = [{ id: 'm1' }];
    assert.equal(cl.meaning('Carry on.', { phase: 'paused', waiting: w }).do, 'carry-on');
    assert.equal(cl.meaning('Continue', { phase: 'stopped', waiting: w }).do, 'carry-on');
    assert.equal(cl.meaning('Carry on', { phase: 'idle', waiting: [] }).do, 'say');
    assert.deepEqual(cl.meaning('  …'), { do: 'note', text: '' });
  });
});

describe('COMPANION1 the microphone', () => {
  function rig() {
    const s = { open: 0, shut: 0, live: false, calibrate: [] as boolean[], done: [] as ((p?: string) => void)[] };
    const mic = {
      open: ({ calibrate }: any) => (s.open++, s.calibrate.push(calibrate), new Promise<string>((r) => s.done.push((p = '') => ((s.live = !p), r(p))))),
      shut: () => (s.shut++, void (s.live = false)),
    };
    return { s, ear: cl.createEar({ mic }) };
  }

  test('off until started; mute shuts it at once, and unmuting opens it without calibrating again', async () => {
    const { s, ear } = rig();
    ear.set('muted', true);
    ear.set('muted', false);
    assert.equal(s.open, 0, 'not before Start');
    ear.set('start', false);
    s.done[0]!();
    await tick();
    assert.equal(ear.state, 'open');
    ear.set('muted', true);
    assert.equal(s.live, false, 'in the same moment');
    assert.equal(ear.listening, false);
    ear.set('muted', false);
    s.done[1]!();
    await tick();
    assert.deepEqual(s.calibrate, [true, false]);
  });

  test('muted while the microphone is still opening: shut again when it does, never two at once', async () => {
    const { s, ear } = rig();
    ear.set('start', false);
    ear.set('muted', true);
    ear.set('muted', false);
    ear.set('muted', true);
    assert.equal(s.open, 1);
    s.done[0]!();
    await tick();
    assert.equal(s.live, false);
    assert.equal(ear.state, 'shut');
    ear.set('muted', false);
    assert.equal(s.open, 2);
  });

  test('muted and unmuted again while it is still opening: opened anew, not left half open', async () => {
    const { s, ear } = rig();
    ear.set('start', false);
    ear.set('muted', true);
    ear.set('muted', false);
    s.done[0]!();
    await tick();
    assert.equal(s.open, 2);
    s.done[1]!();
    await tick();
    assert.deepEqual([ear.state, ear.problem, s.live], ['open', '', true]);
  });

  test('every reason must be gone: locked, a meeting, muted', async () => {
    const { s, ear } = rig();
    ear.set('start', false);
    s.done[0]!();
    await tick();
    ear.set('away', true);
    ear.set('hold', true);
    ear.set('muted', true);
    ear.set('away', false);
    ear.set('hold', false);
    assert.equal(s.open, 1, 'unlocked, but muted before: it stays off');
    ear.set('muted', false);
    assert.equal(s.open, 2);
  });

  test('refused, unplugged, tried again', async () => {
    const { s, ear } = rig();
    ear.set('start', false);
    s.done[0]!('NotAllowedError');
    await tick();
    assert.equal(ear.problem, 'NotAllowedError');
    void ear.retry();
    s.done[1]!();
    await tick();
    assert.equal(ear.problem, '');
    ear.lost('NotFoundError');
    assert.equal(ear.state, 'shut');
    assert.equal(ear.problem, 'NotFoundError');
  });

  test('silence is no sound at all for ten seconds, not a quiet room', () => {
    const w = cl.silenceWatch();
    const zero = new Float32Array(4800);
    let said = false;
    for (let i = 0; i < 99; i++) said = w.feed(zero, 48000);
    assert.equal(said, false);
    assert.equal(w.feed(zero, 48000), true);
    const room = new Float32Array(4800).fill(0.0004);
    assert.equal(w.feed(room, 48000), false);
    for (let i = 0; i < 300; i++) assert.equal(w.feed(room, 48000), false);
  });
});

describe('COMPANION1 what is shown', () => {
  const S = (o: object = {}) => ({ phase: 'idle', steps: [], waiting: [], result: null, ask: null, error: null, pausedBy: null, ...o });
  const L = (o: object = {}) => ({ step: 'session', mic: 'listening', muted: false, heard: '', live: '', speaking: '', note: '', ...o });
  const acts = (v: any) => v.work.acts.map((a: string[]) => a[0]);
  const run = (id: string, text: string, state = 'running') => ({ id, text, state });

  test('the start step: microphone off and said so; Start now and Don’t start yet only while it counts', () => {
    const v = cl.view(S({ phase: 'notready' }), L({ step: 'start', left: 3, start: { mode: 'soon', why: '' } }));
    assert.equal(v.title, 'Microphone off');
    assert.equal(v.mute, false);
    assert.equal(v.start.line, 'Starting in 3');
    assert.deepEqual(acts(v), ['start', 'wait']);
    const gone = cl.view(null, L({ step: 'start', start: { mode: 'gone', why: 'Old is no longer offered.' } }));
    assert.equal(gone.work.title, 'Old is no longer offered.');
    assert.deepEqual(acts(gone), ['start']);
  });

  test('one step, several at once, and one Stop', () => {
    const one = cl.view(S({ phase: 'working', steps: [run('1', 'Reading a', 'done'), run('2', 'Changing b')] }), L());
    assert.equal(one.work.title, 'Changing b');
    assert.equal(one.work.stop, true);
    assert.equal(one.work.many, null);
    const many = cl.view(S({ phase: 'working', steps: [run('1', 'Reading a'), run('2', 'Reading b'), run('3', 'Reading c')] }), L());
    assert.equal(many.work.title, 'Doing 3 things at once');
    assert.equal(many.work.many.length, 3);
  });

  test('muted: said plainly, the work goes on with its Stop', () => {
    const v = cl.view(S({ phase: 'working', steps: [run('1', 'x')] }), L({ muted: true }));
    assert.equal(v.ear, 'off');
    assert.equal(v.title, 'Muted');
    assert.match(v.heard, /work goes on/);
    assert.equal(v.work.stop, true);
  });

  test('a question: voice is offered only for sending, and only while it listens', () => {
    const ask = { id: 'a', question: 'Send?', detail: 'd', voiceAllowed: true, warnings: [] };
    assert.match(cl.view(S({ phase: 'asking', ask }), L()).work.fine, /Or say/);
    assert.equal(cl.view(S({ phase: 'asking', ask }), L({ muted: true })).work.fine, '');
    const v = cl.view(S({ phase: 'asking', ask: { ...ask, voiceAllowed: false } }), L());
    assert.match(v.work.fine, /needs a click/);
    assert.deepEqual(acts(v), ['yes', 'no']);
  });

  test('nothing is spoken: a result is text, and it stays while the next sentence is heard', () => {
    const s = S({ result: { text: 'Done. The total is 2,450.', file: null, at: '' } });
    const v = cl.view(s, L({ speaking: 'Done. The total is 2,450.' }));
    assert.equal(v.title, 'Listening', 'there is no “Kriya is speaking” any more');
    assert.equal(v.work.title, 'Done. The total is 2,450.');
    assert.equal(cl.view(s, L({ live: 'and then' })).work.title, 'Done. The total is 2,450.');
    const long = `${'The rent is in the sheet now. '.repeat(12)}Is that right?`;
    assert.equal(cl.view(S({ result: { text: long, file: null, at: '' } }), L()).work.title, long, 'not cut off: it is said nowhere else');
  });

  test('a question stands out without a sound: an approval, and a result that asks something', () => {
    const ask = { id: 'a', question: 'Send?', detail: 'd', voiceAllowed: true, warnings: [] };
    assert.equal(cl.view(S({ phase: 'asking', ask }), L()).work.asks, true);
    const q = cl.view(S({ result: { text: 'I found two budgets. Which one do you mean?', file: null, at: '' } }), L()).work;
    assert.deepEqual([q.asks, q.icon, q.alert], [true, 'circle-help', true]);
    assert.ok(!cl.view(S({ result: { text: 'Done.', file: null, at: '' } }), L()).work.asks);
  });

  test('a note gives way to the words being heard, and is there again after them', () => {
    const note = 'That did not reach Kriya. Say it again.';
    assert.equal(cl.view(S(), L({ note })).heard, note);
    assert.equal(cl.view(S(), L({ note, live: 'add the' })).heard, '“add the”');
    assert.equal(cl.view(S(), L({ note, gotIt: true })).title, 'Got it');
  });

  test('a question names everyone it goes to, once', () => {
    const ask = { id: 'a', question: 'Send the mail to Asha?', detail: 'One file.', recipients: ['asha', 'ravi@example.com'], voiceAllowed: true, warnings: ['New recipient'] };
    const w = cl.view(S({ phase: 'asking', ask }), L()).work;
    assert.equal(w.sub, 'To ravi@example.com. One file.');
    assert.deepEqual(w.warnings, ['New recipient']);
  });

  test('a question that needs a click names what it is about, whatever the worker wrote', () => {
    const ask = { id: 'a', question: 'Tidy up?', detail: 'Old things.', target: '/home/x/Documents', recipients: [], voiceAllowed: false };
    assert.equal(cl.view(S({ phase: 'asking', ask }), L()).work.sub, 'For: /home/x/Documents. Old things.');
    assert.equal(cl.view(S({ phase: 'asking', ask: { ...ask, detail: 'All of /home/x/Documents' } }), L()).work.sub, 'All of /home/x/Documents');
  });

  test('paused, stopped, failed, done, closing', () => {
    const waiting = [{ id: 'm', text: 'Add rent', kind: 'unfinished', held: true }];
    const p = cl.view(S({ phase: 'paused', pausedBy: 'locked', waiting }), L());
    assert.match(p.work.title, /locked/);
    assert.deepEqual(acts(p), ['carry-on', 'leave']);
    assert.deepEqual(acts(cl.view(S({ phase: 'stopped', waiting }), L())), ['undo', 'carry-on']);
    assert.equal(cl.view(S({ phase: 'error', error: 'It is open elsewhere.' }), L()).work.sub, 'It is open elsewhere.');
    assert.deepEqual(acts(cl.view(S({ phase: 'error', error: 'x', waiting }), L())), ['carry-on', 'leave']);
    assert.equal(cl.view(S({ result: { text: 'Done.', file: 'a.xlsx', at: '' } }), L()).work.sub, 'a.xlsx');
    assert.equal(cl.view(S(), L()).work, null, 'idle: nothing below');
    const c = cl.view(S({ phase: 'working', steps: [run('1', 'x')] }), L({ closing: true }));
    assert.equal(c.title, 'Microphone off');
    assert.deepEqual(acts(c), ['close-finish', 'close-stop', 'close-keep']);
  });

  test('the microphone’s trouble: refused, missing, silent; beside running work, not instead of it', () => {
    for (const [mic, title] of [['refused', 'No microphone'], ['missing', 'No microphone'], ['failed', 'No microphone'], ['silent', 'I hear nothing']]) {
      const v = cl.view(S(), L({ mic }));
      assert.equal(v.title, title);
      assert.ok(acts(v).includes('retry'), mic);
    }
    const v = cl.view(S({ phase: 'working', steps: [run('1', 'x')] }), L({ mic: 'refused' }));
    assert.equal(v.work.stop, true);
    assert.equal(v.acts[0][0], 'retry');
  });

  test('the microphone is coming on again after Mute: not “calibrating”, and it says when to speak', () => {
    const v = cl.view(S(), L({ mic: 'opening' }));
    assert.equal(v.title, 'Turning the microphone on');
    assert.match(v.heard, /when it says Listening/);
    assert.equal(cl.view(S(), L({ mic: 'calibrating' })).title, 'Calibrating to the room');
  });

  test('a meeting or dictation has the microphone: said on screen', () => {
    assert.match(cl.view(S(), L({ hold: 'meeting', mic: 'off' })).heard, /Meeting Coach/);
    assert.match(cl.view(S(), L({ hold: 'dictation', mic: 'off' })).heard, /dictating/);
    assert.match(cl.view(S(), L({ other: true, mic: 'off' })).heard, /another window/);
  });

  test('what working in the user’s apps still needs: a click starts it, never in the way of work or a result', () => {
    const d = (state: string, o: object = {}) => ({ state, why: null, percent: null, platform: 'darwin', permission: { entry: 'node', path: '/x/node' }, ...o });
    const box = (desktop: object | null, o: object = {}) => cl.view(S(), L({ desktop, ...o })).work;
    assert.equal(box(null), null);
    assert.equal(box(d('ready')), null);
    for (const s of ['new', 'off', 'missing']) assert.deepEqual([box(d(s)).acts[0][0], box(d(s)).acts.at(-1)[0]], ['desktop-setup', 'desktop-later'], s);
    assert.match(box(d('new')).sub, /answer you and work on files/);
    assert.match(box(d('off')).title, /May Kriya use your apps\?/, 'switched off before: asked first');
    assert.deepEqual([box(d('downloading', { percent: 40 })).sub, box(d('downloading')).acts], ['40%', []]);
    assert.equal(box(d('failed', { why: 'No internet.' })).sub, 'No internet.');
    const mac = box(d('permission'), { accessSettings: true });
    assert.match(mac.title + mac.sub, /allow “node”.*Accessibility/);
    assert.deepEqual(mac.acts.map((a: string[]) => a[0]), ['desktop-access', 'desktop-check', 'desktop', 'desktop-later']);
    assert.doesNotMatch(JSON.stringify(box(d('permission', { platform: 'linux' }))), /node/);
    assert.match(box(d('unsupported', { why: 'Not on this one.' })).sub, /Not on this one/);
    assert.equal(cl.view(S({ phase: 'working', steps: [run('1', 'Changing b')] }), L({ desktop: d('new') })).work.title, 'Changing b');
    assert.equal(cl.view(S({ result: { text: 'Done.', file: null, at: '' } }), L({ desktop: d('new') })).work.title, 'Done.');
    for (const s of ['new', 'off', 'missing', 'failed', 'permission', 'unsupported']) assert.doesNotMatch(JSON.stringify(box(d(s))), /Desktop control/);
  });
});
