import assert from 'node:assert/strict';
import path from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';

// The updates that wait and how they are read (web/voiceupdates.js), which Classic and the OS view share, without a page:
// a server's list and claims, and a voice, played here on a clock of our own.

const V = await import(path.join(import.meta.dirname, '..', 'web', 'voiceupdates.js'));
const u = (id: string, o: object = {}) => ({ id, text: `Text ${id}`, title: 'Kriya', source: `Worker ${id} finished`, kind: 'worker', stale: false, ...o });
let server: any[];
let calls: [string, any][];
let held: boolean; // another device reads
let said: string[];
let lines: ((ok: boolean) => void)[]; // the lines being said
let toasts: string[];
let st: { allowed: boolean; busy: boolean | number; talks: boolean; noSound: boolean };
const tick = async (ms = 0) => {
  mock.timers.tick(ms);
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
function make(o: object = {}) {
  let list: any[] = [];
  const U = V.createUpdates({
    client: 'me', get: () => list, set: (l: any[]) => (list = l), changed() {}, toast: (t: string) => toasts.push(t),
    async api(path: string, body: any) {
      calls.push([path.replace('/api/voice/updates', ''), body]);
      if (!body) return { updates: server };
      if (path.endsWith('/ack')) server = server.filter((x) => !body.ids.includes(x.id));
      if (path.endsWith('/claim') && !body.release) return held ? { ids: [], busy: true } : { ids: body.ids };
      return {};
    },
    allowed: () => st.allowed, busy: () => st.busy, goOn: () => !st.talks, whenQuiet: async () => {}, chime: async () => void said.push('chime'),
    speak: (t: string) => (said.push(t), st.noSound ? Promise.resolve(false) : new Promise((r) => lines.push(r))), blocked: () => st.noSound, hush: () => lines.pop()?.(false),
    ...o,
  } as any);
  return { U, ids: () => list.map((x) => x.id) };
}
const acked = () => calls.filter(([p]) => p === '/ack').map(([, b]) => [b.ids.join(), b.played]);
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1e12 });
  (globalThis as any).window = Object.assign(new EventTarget());
  [server, calls, said, lines, toasts, held] = [[], [], [], [], [], false];
  st = { allowed: true, busy: false, talks: false, noSound: false };
  V.saveAuto(false);
  V.saveAloud(true);
});
afterEach(() => (mock.timers.reset(), void delete (globalThis as any).window));

test('a new one is read after a chime, and acknowledged as played when it was heard', async () => {
  const { U, ids } = make();
  server = [u('a')];
  await U.load(true);
  await tick();
  assert.deepEqual(said, ['chime', 'Text a']);
  assert.deepEqual([acked(), ids()], [[], ['a']], 'not before it was heard');
  lines.pop()!(true);
  await tick();
  assert.deepEqual([acked(), ids()], [[['a', true]], []]);
});

test('Play: in order, also the old ones; Stop in the middle: that one and the rest stay, and are given back', async () => {
  const { U, ids } = make();
  U.take([u('a', { stale: true }), u('b'), u('c'), u('h', { kind: 'handoff' })]);
  assert.deepEqual(ids(), ['a', 'b', 'c'], 'a browser hand-off is not one of them');
  st.allowed = false; // “Read replies aloud” off: the button still works
  void U.play();
  await tick();
  lines.pop()!(true);
  await tick();
  assert.deepEqual(said, ['chime', 'Text a', 'chime', 'Text b']);
  U.stop();
  await tick();
  assert.deepEqual([ids(), acked(), U.running], [['b', 'c'], [['a', true]], false]);
  assert.deepEqual(calls.at(-1), ['/claim', { ids: ['b', 'c'], client: 'me', release: true }]);
  V.saveAuto(true);
  st.allowed = true;
  U.goOn();
  await tick(9000);
  assert.equal(said.length, 4, 'stopped by hand: a take does not bring it back');
  void U.play();
  await tick();
  assert.equal(said.at(-1), 'Text b', 'Play begins with the one that was stopped');
});

test('another device has the claim: nothing is read; by itself it tries again, Play says so', async () => {
  const { U, ids } = make();
  held = true;
  U.take([u('a')]);
  assert.equal(await U.play(), 'busy');
  U.schedule();
  await tick();
  assert.deepEqual([said, ids()], [[], ['a']]);
  held = false;
  await tick(V.AUTO_RETRY_MS);
  assert.equal(said.at(-1), 'Text a');
});

test('old ones are not read by themselves', async () => {
  const { U } = make();
  U.take([u('a', { stale: true })]);
  U.schedule();
  await tick(5000);
  assert.deepEqual(said, []);
});

for (const events of [false, true])
  test(`while somebody talks or types it waits${events ? ', without a timer' : ''}`, async () => {
    const { U } = make({ events });
    st.busy = true;
    U.take([u('a')]);
    U.schedule();
    await tick();
    const timers = mock.method(globalThis, 'setTimeout');
    await tick(20_000);
    if (events) assert.equal(timers.mock.callCount(), 0, 'nothing runs while it waits');
    timers.mock.restore();
    assert.deepEqual(said, []);
    st.busy = false;
    U.poke();
    await tick(500);
    assert.deepEqual(said, [], 'quiet for a moment first');
    await tick(V.AUTO_IDLE_MS);
    await tick(V.AUTO_IDLE_MS);
    assert.deepEqual(said, ['chime', 'Text a']);
  });

test('typing begins between two: the next one waits until it is over', async () => {
  const { U, ids } = make({ events: true });
  U.take([u('a'), u('b')]);
  U.schedule();
  await tick();
  st.busy = true;
  lines.pop()!(true);
  await tick();
  assert.deepEqual([said.length, ids()], [2, ['b']]);
  st.busy = false;
  U.poke();
  await tick(V.AUTO_IDLE_MS);
  assert.equal(said.at(-1), 'Text b');
});

test('a take interrupts it: with auto-play it goes on after the take, without it the rest waits', async () => {
  for (const auto of [true, false]) {
    V.saveAuto(auto);
    said = [];
    const { U, ids } = make();
    U.take([u('a')]);
    U.schedule();
    await tick();
    st.talks = true;
    lines.pop()!(false);
    await tick();
    assert.deepEqual(ids(), ['a']);
    st.talks = false;
    U.goOn();
    await tick(3000);
    assert.equal(said.length, auto ? 4 : 2, `auto ${auto}`);
    U.stop();
    await tick();
  }
});

test('no sound before the first press: it says so once, waits, and reads after the press', async () => {
  const { U, ids } = make();
  st.noSound = true;
  U.take([u('a')]);
  U.schedule();
  await tick();
  assert.match(toasts.join(), /plays audio only after a tap/);
  assert.deepEqual([ids(), U.blocked], [['a'], true]);
  U.schedule();
  await tick(60_000);
  assert.equal(said.length, 2, 'not tried again and again');
  st.noSound = false;
  window.dispatchEvent(new Event('pointerdown'));
  await tick(V.AUTO_IDLE_MS);
  assert.equal(said.at(-1), 'Text a');
  assert.equal(toasts.length, 1);
});

test('dismissed on another device while they are read: that one is left out', async () => {
  const { U } = make();
  server = [u('a'), u('b'), u('c')];
  U.take(server);
  U.schedule();
  await tick();
  server = [u('a'), u('c')];
  await U.load(false);
  lines.pop()!(true);
  await tick();
  assert.deepEqual(said, ['chime', 'Text a', 'chime', 'Text c']);
});
