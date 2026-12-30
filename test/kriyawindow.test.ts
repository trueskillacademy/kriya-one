import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-expect-error a page's module, without types
import * as R from '../web/universe/kriya/rules.js';
// @ts-expect-error a page's module, without types
import { earView } from '../web/companion/companionlib.js';

// Kriya's window in the OS view, the rules without a page: where it stands, what it says, its buttons, what is read aloud.

const area = { w: 1280, h: 720 };
const size = { w: 314, h: 300 };

test('the small window stands below an app’s title line, the icon in the dock’s band; both stay inside', () => {
  assert.deepEqual(R.placeAt({ form: 'float', at: null, size, area, front: true }), { x: 944, y: 96 });
  assert.deepEqual(R.placeAt({ form: 'float', at: null, size, area }), { x: 950, y: 48 });
  assert.deepEqual(R.placeAt({ form: 'mini', at: null, size: { w: 60, h: 60 }, area }), { x: 1200, y: 644 });
  assert.deepEqual(R.placeAt({ form: 'float', at: [2, 2], size, area }), { x: 960, y: 414 });
  assert.deepEqual(R.placeAt({ form: 'float', at: [-1, -1], size, area }), { x: 6, y: 38 });
  assert.equal(R.nearHome({ form: 'float', x: 930, y: 100, size, area }), true);
  assert.equal(R.nearHome({ form: 'float', x: 400, y: 100, size, area }), false);
});

test('it steps aside for the cell the person is in, and never covers it when there is room', () => {
  for (const [x, y] of [[1000, 150], [1190, 110], [950, 380], [1100, 250]]) {
    const cell = { x, y, w: 90, h: 24 };
    const p = R.placeAt({ form: 'float', at: null, size, area, cell, front: true });
    assert.ok(p.x + size.w <= cell.x || p.x >= cell.x + cell.w || p.y + size.h <= cell.y || p.y >= cell.y + cell.h, JSON.stringify([cell, p]));
  }
  assert.deepEqual(R.placeAt({ form: 'float', at: null, size, area, cell: { x: 10, y: 300, w: 90, h: 24 }, front: true }), { x: 944, y: 96 });
});

const L = (o = {}) => ({ way: 'hold', muted: false, take: false, live: '', gotIt: false, mic: 'off', note: '', sending: 0, speaking: false, phone: false, ear: { title: 'E', heard: 'e' }, ...o });
test('the states in words, for each way to talk', () => {
  const v = (l: object, s: unknown = null, busy = false) => Object.values(R.voiceView(L(l), s, busy));
  assert.deepEqual(v({}), ['ready', 'Ready', 'Hold Space and talk']);
  assert.deepEqual(v({ way: 'press' }), ['ready', 'Ready', 'Press Space and talk']);
  assert.deepEqual(v({ way: 'press', phone: true }), ['ready', 'Ready', 'Tap the round button and talk']);
  assert.deepEqual(v({ take: true }), ['recording', 'Recording', 'Let go when you are done']);
  assert.deepEqual(v({ take: true, live: 'add a row' }), ['recording', 'Recording', '“add a row”']);
  assert.deepEqual(v({ way: 'hands', mic: 'listening', rec: true }), ['recording', 'Recording', 'I send it when you pause'], 'the gate opened a take, before any word is written');
  assert.equal(v({ way: 'hands', mic: 'listening', rec: false, gotIt: true })[0], 'thinking', 'the take ended');
  assert.deepEqual(v({ way: 'hands', mic: 'listening' }), ['listening', 'Listening', 'Just talk']);
  assert.deepEqual(v({ way: 'hands', muted: true }), ['muted', 'Muted', 'I cannot hear you']);
  assert.deepEqual(v({ speaking: true, way: 'hands' }), ['speaking', 'Speaking', 'I listen again after this']);
  assert.deepEqual(v({}, { phase: 'working', job: { title: 'Working in Sheets', parts: [{ s: 'working', t: 'Adding a total' }] } }), ['thinking', 'Working', 'Adding a total']);
  assert.equal(v({ mic: 'refused' })[1], 'E', 'a microphone’s trouble in its own words');
  assert.deepEqual(v({ take: true, mic: 'opening' }), ['ready', 'Opening the microphone', 'Talk when it says Recording'], 'not “Recording” before it does');
  assert.deepEqual(v({}, null, true), ['thinking', 'Thinking', 'About something else. You can talk to me.']);
  assert.match(String(v({ way: 'hands', mic: 'listening' }, null, true)[2]), /busy with something else too/);
  assert.equal(v({ lost: true })[1], 'No connection');
});

const S = (o = {}) => ({ phase: 'done', waiting: [], undo: 'Add a row', redo: null, note: null, ask: null, job: { id: 'j', state: 'done', title: 'Done', steps: 1, sent: [{ app: 'sheet' }], goOn: false, here: true, via: 'voice', parts: [] }, ...o });
test('what can be done with a request: Undo, Show me only when the change is somewhere else, Go on after a Stop', () => {
  const acts = (s: object, front: string | null, seen = false) => R.below(S(s), front ? { id: front } : null, seen)?.acts.map((a: string[]) => a[0]) ?? null;
  assert.deepEqual(acts({}, 'sheet'), ['undo']);
  assert.deepEqual(acts({}, 'doc'), ['undo', 'show']);
  assert.deepEqual(acts({}, 'doc', true), ['undo']);
  assert.deepEqual(acts({ phase: 'stopped', job: { ...S().job, state: 'stopped', goOn: true } }, 'sheet'), ['undo', 'go-on']);
  assert.equal(R.below(S({ undo: null }), { id: 'sheet' }), null);
  const q = R.below(S({ phase: 'asking', ask: { id: 'a', question: 'Send it?', detail: '', recipients: ['priya@example.com'], voiceAllowed: true, warnings: ['w'], target: 'priya@example.com' } }), null);
  assert.deepEqual([q.kind, q.sub, q.acts.map((a: string[]) => a[1]), q.warnings], ['ask', 'To priya@example.com.', ['Yes, send it', 'Deny'], ['w']]);
});

test('read aloud: only the answer to something said here; never room talk or a Classic reply', () => {
  const m = { role: 'assistant', text: 'Done.', meta: {} };
  assert.equal(R.readsAloud(m, S()), true);
  assert.equal(R.readsAloud(m, S({ job: { ...S().job, via: 'typed' } })), false);
  assert.equal(R.readsAloud(m, S({ job: { ...S().job, here: false } })), false);
  assert.equal(R.readsAloud({ ...m, text: 'NO_REQUEST' }, S()), false);
  assert.equal(R.readsAloud({ ...m, meta: { progress: true } }, S()), false);
});

test('said here: what the server sends to this window, a result that was waited for, questions and errors; never twice', () => {
  const c = { me: 'me', spoken: false, mine: false, focused: false, lastSent: 0, now: 1e6, windowMs: 60_000 };
  const m = (meta: object, o = {}) => ({ role: 'assistant', text: 'Done.', meta, ...o });
  const other = S({ job: { ...S().job, here: false } });
  const reads = (x: object, o: object = {}, s: object = S()) => R.readsHere(x, s, { ...c, ...o });
  assert.equal(reads(m({ origin: ['panel:me'] })), true);
  assert.equal(reads(m({ origin: ['panel:another'] }), { mine: true, focused: true, spoken: true }), false, 'another window says it');
  assert.equal(reads(m({ origin: ['panel:me'], awaited: 'spoken' }), {}, other), true, 'it was asked for by voice, in a window that is gone');
  assert.equal(reads(m({ origin: ['panel:me'] }), {}, other), false, 'typed');
  assert.equal(reads(m({ origin: ['panel:me'] }), { spoken: true }, other), true, 'later, in the same conversation');
  for (const meta of [{ background: true }, { held: 'h1' }, { progress: true }, { notRequest: true }]) assert.equal(reads(m({ origin: ['panel:me'], ...meta }), { spoken: true }), false, JSON.stringify(meta));
  assert.deepEqual([reads(m({})), reads(m({}), { mine: true }), reads(m({}), { focused: true })], [false, true, true], 'for nobody in particular: where it was asked, or where the person is');
  const ask = (a: object = {}, meta: object = { origin: ['panel:me'] }) => ({ role: 'event', text: 'Publish the post', meta: { kind: 'approval', approval: { id: 'a', title: 'Publish the post', status: 'pending', ...a }, ...meta } });
  assert.deepEqual([reads(ask(), { spoken: true }), reads(ask()), reads(ask({ status: 'approved' }), { spoken: true }), reads(ask({ companion: true }), { spoken: true })], [true, false, false, false]);
  assert.deepEqual([reads(ask({}, {}), { spoken: true, lastSent: 1e6 - 5000 }), reads(ask({}, {}), { spoken: true, lastSent: 1e6 - 90_000 })], [true, false]);
  assert.equal(reads({ role: 'event', text: 'The turn ended early.', meta: { error: true, origin: ['panel:me'] } }, { spoken: true }), true);
  assert.equal(reads({ role: 'event', text: 'A worker started.', meta: { origin: ['panel:me'] } }, { spoken: true }), false);
  const words = (x: object) => R.spokenWords(x, (t: string) => `short: ${t}`);
  assert.deepEqual([words(ask()), words(ask({ title: 'Send this table?', universe: true })), words(m({ say: 'All done.' })), words(m({}))], ['Approval needed: Publish the post. Double-press to answer.', 'Approval needed: Send this table?', 'All done.', 'short: Done.']);
});

test('the conversation: both sides, questions of others with their buttons, the steps; the small window has the last words', () => {
  const chat = [
    { id: '1', role: 'user', text: 'Hi' }, { id: '2', role: 'assistant', text: 'Hello.' }, { id: '3', role: 'activity', text: '', meta: { steps: [] } }, { id: '3b', role: 'activity', text: '', meta: { steps: [{ tool: 'Bash', text: '$ ls' }] } },
    { id: '4', role: 'event', text: 'Publish?', meta: { kind: 'approval', approval: { id: 'a1', status: 'pending', title: 'Publish the page?' } } },
    { id: '5', role: 'event', text: 'x', meta: { kind: 'approval', approval: { id: 'a2', status: 'pending', title: 'App', universe: true } } },
    { id: '6', role: 'user', text: 'Add one' }, { id: '7', role: 'assistant', text: 'NO_REQUEST' }, { id: '8', role: 'assistant', text: 'Added.' },
  ];
  const rows = R.rows(chat, null);
  assert.deepEqual(rows.map((r: any) => [r.id, r.who]), [['1', 'you'], ['2', 'kriya'], ['3b', 'steps'], ['4', 'ask'], ['6', 'you'], ['8', 'kriya']]);
  assert.deepEqual(R.lastTwo(rows).map((r: any) => r.id), ['6', '8']);
  assert.deepEqual(R.lastTwo(rows.slice(0, 3)).map((r: any) => r.id), ['1', '3b'], 'while it works: the steps');
  assert.deepEqual(R.lastTwo([...rows.slice(0, 1), rows[2], rows[1]]).map((r: any) => r.id), ['1', '3b', '2'], 'then the answer after them');
});

test('Stop is there whenever Kriya thinks or works, on whatever it is', () => {
  const busy = (s: object | null, l: object = {}, m: object | null = null) => R.isBusy(s, L(l), m);
  assert.equal(busy(null), false);
  assert.equal(busy({ phase: 'done' }, {}, { status: 'idle', op: null }), false);
  assert.equal(busy({ phase: 'working' }), true);
  assert.equal(busy({ phase: 'asking', job: { state: 'running' } }), true);
  assert.equal(busy({ phase: 'asking', job: { state: 'done' } }), false);
  assert.equal(busy({ phase: 'done' }, { sending: 1 }), true);
  assert.equal(busy({ phase: 'idle' }, {}, { status: 'working' }), true, 'a message from Classic, a worker’s report');
  assert.equal(busy({ phase: 'idle' }, {}, { status: 'idle', op: 'compacting' }), true);
});

test('what it looks at, in words', () => {
  assert.equal(R.looking(null), 'your desktop');
  assert.equal(R.looking({ id: 'sheet', name: 'Sheets', title: 'Budget.xlsx' }), 'Sheets, Budget.xlsx');
  assert.equal(R.pointing({ id: 'sheet', selection: { label: 'B4' } }, null), 'B4');
  assert.equal(R.pointing({ id: 'sheet' }, { selection: { app: 'sheet', label: 'B5' } }), 'B5');
  assert.equal(R.pointing({ id: 'doc' }, { selection: { app: 'sheet', label: 'B5' } }), '');
});

test('the gear: how the measuring of the room goes, in plain words, and why it could not', () => {
  const v = (o: object) => { const l: any = { step: 'session', way: 'hands', muted: false, mic: 'listening', phone: false, ...o }; return R.measureView({ ...l, ear: earView(l) }); };
  assert.deepEqual(v({ mic: 'opening' }), v({ mic: 'calibrating' }));
  assert.deepEqual(v({ mic: 'calibrating' }), { state: 'measuring', title: 'Measuring the room’s noise…', sub: 'Stay quiet for a moment' });
  assert.match(v({ mic: 'calibrating', speaking: true }).sub, /speaking/);
  assert.equal(v({}).state, 'ready');
  assert.equal(v({ rec: true, live: 'hello' }).state, 'ready');
  for (const [mic, why] of [['refused', /does not let Kriya use the microphone/], ['missing', /can’t find a microphone/], ['failed', /did not start/], ['silent', /no sound comes in/]] as const) {
    const x = v({ mic });
    assert.equal(x.state, 'failed');
    assert.equal(x.title, 'I could not measure the room’s noise');
    assert.match(x.sub, why);
  }
  assert.match(v({ hold: 'meeting', mic: 'off' }).sub, /Meeting Coach/);
  assert.equal(v({ muted: true, mic: 'off' }).state, 'off');
});

test('no AI signed in, or a plan without it: the line has the way to put it right', () => {
  const line = (kind?: string) => R.row({ id: 'e', role: 'event', text: 'No AI engine is ready', meta: { kind, error: true } }, null) as any;
  assert.deepEqual([line('no-engine').fix.tab, line('engine-plan').fix.tab, line().fix], ['signins/accounts', 'assistant/engines', undefined]);
});
