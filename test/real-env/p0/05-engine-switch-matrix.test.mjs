// RE-06 engine-switch matrix, P0 short (REPORT §5.1, C2/C5): real switches through the panel API with a real turn
// after each, and one switch made in the middle of a running turn. Each switch must end with the master on the new
// engine, idle, answering; the interrupted turn must END (an answer, "Interrupted." or an error event), never hang.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tokensAllowed } from '../lib/budget.mjs';
import { CHEAP, EFFORT, get, labUp, masterOn as masterIdleOn, needs, post, realTurn, record, shot, waitFor } from '../lib/lab.mjs';

const have = async () => {
  const list = await get('/engines?fresh=1');
  return list.filter((e) => ['claude', 'codex', 'agy'].includes(e.id) && e.available && e.signedIn).map((e) => e.id);
};
const masterOn = (id, o = {}) => masterIdleOn(id, { test: 'engine-switch-matrix', ...o });

test('RE-06 switch matrix: each available engine to the next, a real turn after each', { timeout: 1_800_000 }, async (t) => {
  if (!needs(t, await labUp(), 'the Lab is not running')) return;
  if (!needs(t, tokensAllowed(), 'real turns are off (REAL_ENV_TOKENS=1)')) return;
  const engines = await have();
  if (!needs(t, engines.length >= 2, `needs two signed-in engines (have: ${engines.join(', ') || 'none'})`)) return;
  const start = (await get('/sessions/master')).engine;
  // a ring starting after the current engine and coming back to it
  const order = [...engines.slice(engines.indexOf(start) + 1), ...engines.slice(0, engines.indexOf(start) + 1)].filter((e, i, a) => a.indexOf(e) === i);
  let from = start;
  const stuck = [];
  for (const to of order) {
    if (to === from) continue;
    const t0 = Date.now();
    await post('/engine/switch', { engine: to, model: CHEAP[to], effort: EFFORT, wait: false });
    // a switch whose master never goes idle is recorded (masterOn says why), and the ring goes on: a message is
    // what a person would send next, and it shows whether the new engine answers at all
    const m = await masterOn(to, { timeoutMs: 240_000 }).catch((e) => (stuck.push(`${from}→${to}`), { model: null, stuckError: e.message }));
    const idleMs = Date.now() - t0;
    const turn = await realTurn(to, { test: `switch ${from}→${to}` });
    record(`switch.${from}-${to}`, !m.stuckError, { switchMs: m.stuckError ? null : idleMs, stuckFor: m.stuckError ? idleMs : null, turnMs: turn.ms, answeredAfterwards: true, model: m.model ?? (await get('/sessions/master')).model });
    await shot(`switch-${from}-to-${to}`);
    from = to;
  }
  assert.deepEqual(stuck, [], `the master never went idle after: ${stuck.join(', ')} (see switch.<engine>.stuck)`);
});

test('RE-06 mid-turn switch: switching while a turn runs ends that turn and answers on the new engine', { timeout: 1_200_000 }, async (t) => {
  if (!needs(t, await labUp(), 'the Lab is not running')) return;
  if (!needs(t, tokensAllowed(), 'real turns are off (REAL_ENV_TOKENS=1)')) return;
  const engines = await have();
  if (!needs(t, engines.length >= 2, `needs two signed-in engines (have: ${engines.join(', ') || 'none'})`)) return;
  const from = (await get('/sessions/master')).engine;
  const to = engines.find((e) => e !== from);
  // a turn that runs long enough to be caught mid-way (short output: cheap)
  const { turnId } = await post('/chat', { text: 'Count from 1 to 40, one number per line, nothing else.' });
  await waitFor(() => get('/sessions/master').then((m) => (m.status === 'working' || m.status === 'busy' ? m : null)), { timeoutMs: 60_000, everyMs: 500, what: 'the turn to start' }).catch(() => null);
  const t0 = Date.now();
  await post('/engine/switch', { engine: to, model: CHEAP[to], effort: EFFORT, wait: false });
  const m = await masterOn(to);
  const first = await waitFor(() => get(`/turn/${turnId}`).then((x) => (x.done ? x : null)), { timeoutMs: 120_000, everyMs: 2000, what: 'the interrupted turn to end' }).catch((e) => ({ done: false, error: e.message }));
  const after = await realTurn(to, { test: `mid-turn switch ${from}→${to}` });
  record('switch.mid-turn', first.done === true, { from, to, switchMs: Date.now() - t0 - after.ms, interruptedTurn: { done: first.done, error: first.error ?? null, replyChars: first.reply?.length ?? 0 }, model: m.model });
  await shot('switch-mid-turn');
  assert.equal(first.done, true, `the turn running during the switch never ended: ${first.error ?? ''}`);
});
