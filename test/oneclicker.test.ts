import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

// The Kriya Host clicker on the server side (docs/CLICKER.md): a machine's {t:"clicker", ev} is cleaned and
// rate-limited (launchpad/server/hostclicker.ts), a repeated press id is dropped, and Kriya One puts it on the panels'
// stream for the one panel tab the user is at (server/oneclicker.ts, inbox.ts foremostPanel).

process.env.UPA_HOME = tmpDir('upa-oneclicker-');
const hc = await import('../server/hosts/hostclicker.ts');
const oc = await import('../server/oneclicker.ts');
const { bus } = await import('../server/bus.ts');
const inbox = await import('../server/inbox.ts');

const published: any[] = [];
bus.on('event', (e: any) => e.type === 'clicker' && published.push(e));
oc.init(hc, (id) => `Label ${id}`);

describe('clicker events', { concurrency: false }, () => {
  test('clean: known fields only, short strings, bad ones dropped', () => {
    assert.deepEqual(hc.cleanClickerEvent({ type: 'key', key: 'PageDown', code: 'KEY_PAGEDOWN', down: true, repeat: false, id: 'habc-1', at: 1.4, seize: true, extra: 'x', shift: true }), { type: 'key', key: 'PageDown', code: 'KEY_PAGEDOWN', down: true, repeat: false, id: 'habc-1', at: 1, seize: true, shift: true });
    assert.equal(hc.cleanClickerEvent({ type: 'key', key: '' }), null);
    assert.equal(hc.cleanClickerEvent({ type: 'pointer', dx: 1 }), null);
    assert.equal(hc.cleanClickerEvent({ type: 'button', button: 9 }), null);
    const k = hc.cleanClickerEvent({ type: 'key', key: 'x'.repeat(100), code: 'not a code', id: 'bad id!' }) as any;
    assert.equal(k.key.length, 32);
    assert.equal(k.code, '');
    assert.equal('id' in k, false);
    assert.equal(k.seize, false);
    const h = hc.cleanClickerEvent({ type: 'hello', devices: [{ name: 'Norwii N9S Keyboard', vid: '3243', pid: '0122', kind: 'keys', grabbed: true, path: '/dev/input/event5' }], configured: true, seize: true }) as any;
    assert.deepEqual(h.devices, [{ name: 'Norwii N9S Keyboard', vid: '3243', pid: '0122', kind: 'keys', grabbed: true }]);
    assert.deepEqual(hc.cleanClickerCaps({ enabled: true, only: true, devices: 'x' }), { enabled: true, only: true, configured: false, seize: false, devices: [] });
  });

  test('to the foremost panel tab; hellos to all; a repeated or older id is dropped', () => {
    published.length = 0;
    const goneA = inbox.panelConnected('tabA', null, 1000);
    const goneB = inbox.panelConnected('tabB', null, 2000);
    inbox.panelActive('tabA', true, true, 3000); // A focused last
    inbox.panelActive('tabB', true, false, 3500);
    hc.clickerIn('m1', { type: 'hello', devices: [], configured: true, seize: true });
    hc.clickerIn('m1', { type: 'key', key: 'PageDown', code: 'KEY_PAGEDOWN', down: true, id: 'hb1-1', seize: true });
    hc.clickerIn('m1', { type: 'key', key: 'PageDown', code: 'KEY_PAGEDOWN', down: true, id: 'hb1-1', seize: true }); // the same press again
    hc.clickerIn('m1', { type: 'key', key: 'PageDown', code: 'KEY_PAGEDOWN', down: false, id: 'hb1-2', seize: true });
    hc.clickerIn('m1', { type: 'key', key: 'PageDown', code: 'KEY_PAGEDOWN', down: true, id: 'hb1-2', seize: true }); // out of order copy
    assert.deepEqual(published.map((e) => [e.ev.type, e.ev.id ?? null, e.to, e.label]), [['hello', null, null, 'Label m1'], ['key', 'hb1-1', 'tabA', 'Label m1'], ['key', 'hb1-2', 'tabA', 'Label m1']]);
    // B is the one in view now (A went out of view): B gets it.
    inbox.panelActive('tabA', false, false, 4000);
    hc.clickerIn('m1', { type: 'key', key: 'Tab', code: 'KEY_TAB', down: true, id: 'hb1-3', seize: true });
    assert.equal(published.at(-1).to, 'tabB');
    // kriya-host restarted: a new boot starts its seq again.
    hc.clickerIn('m1', { type: 'key', key: 'Tab', code: 'KEY_TAB', down: true, id: 'hb2-1', seize: true });
    assert.equal(published.at(-1).ev.id, 'hb2-1');
    assert.equal(oc.status().machines[0]!.configured, true);
    hc.clickerGone('m1');
    assert.equal(published.at(-1).ev.online, false);
    assert.equal(oc.status().machines[0]!.online, false);
    goneA();
    goneB();
    assert.equal(inbox.foremostPanel(), null);
  });

  test('rate limit: at most RATE a second per machine', () => {
    published.length = 0;
    const t = 10_000_000;
    for (let i = 0; i < 200; i++) hc.clickerIn('m2', { type: 'key', key: 'a', code: 'KEY_A', down: true, id: `hr-${i + 1}` }, t);
    assert.equal(published.length, hc.RATE);
    hc.clickerIn('m2', { type: 'key', key: 'a', code: 'KEY_A', down: true, id: 'hr-500' }, t + 1000);
    assert.equal(published.length, hc.RATE + 1);
  });
});

// 0.4.5 N6: the air mouse's click as Talk: an "action" talk event (and nothing else of that type) gets through, the
// hello carries airClick, and Settings → Clicker sets it on the machine through its "clicker" call.
describe('air mouse click = Talk', { concurrency: false }, () => {
  test('clean: only talk actions, with phase; airClick in the hello and the caps', () => {
    assert.deepEqual(hc.cleanClickerEvent({ type: 'action', action: 'talk', phase: 'down', code: 'BTN_LEFT', down: true, id: 'ha-1', at: 5, seize: true }), { type: 'action', action: 'talk', code: 'BTN_LEFT', phase: 'down', id: 'ha-1', at: 5, seize: true });
    assert.deepEqual(hc.cleanClickerEvent({ type: 'action-up', action: 'talk', phase: 'up', code: 'BTN_LEFT', id: 'ha-2', seize: true }), { type: 'action-up', action: 'talk', code: 'BTN_LEFT', phase: 'up', id: 'ha-2', seize: true });
    assert.equal(hc.cleanClickerEvent({ type: 'action', action: 'approve', code: 'BTN_LEFT' }), null, 'no other action from a machine');
    assert.equal((hc.cleanClickerEvent({ type: 'action', action: 'talk', phase: 'sideways', code: 'x y' }) as any).phase, undefined);
    const h = hc.cleanClickerEvent({ type: 'hello', devices: [], configured: true, seize: true, airClick: 'mouse', airClickWhy: 'no virtual mouse: /dev/uinput: permission denied' }) as any;
    assert.equal(h.airClick, 'mouse');
    assert.match(h.airClickWhy, /uinput/);
    assert.equal((hc.cleanClickerEvent({ type: 'hello', airClick: 'both' }) as any).airClick, undefined);
    assert.equal(hc.cleanClickerCaps({ enabled: true, airClick: 'talk' })!.airClick, 'talk');
  });

  test('the talk press reaches the foremost panel; status says airClick; setAirClick calls the machine', async () => {
    published.length = 0;
    const gone = inbox.panelConnected('tabC', null, 1000);
    inbox.panelActive('tabC', true, true, 2000);
    hc.clickerIn('m3', { type: 'hello', devices: [{ name: 'Norwii Mouse', vid: '3243', pid: '03f2', kind: 'pointer', grabbed: true }], configured: true, seize: true, pointer: 'forward', airClick: 'talk' });
    hc.clickerIn('m3', { type: 'action', action: 'talk', phase: 'down', code: 'BTN_LEFT', down: true, id: 'hm3-1', seize: true });
    hc.clickerIn('m3', { type: 'action-up', action: 'talk', phase: 'up', code: 'BTN_LEFT', id: 'hm3-2', seize: true });
    assert.deepEqual(published.map((e) => [e.ev.type, e.to]), [['hello', null], ['action', 'tabC'], ['action-up', 'tabC']]);
    assert.equal(oc.status().machines.find((m) => m.machine === 'm3')!.airClick, 'talk');
    const calls: any[] = [];
    const call = async (id: string, op: string, args: Record<string, unknown>) => (calls.push([id, op, args]), { enabled: true, airClick: args.airClick });
    assert.deepEqual(await oc.setAirClick({ machine: 'm3', airClick: 'mouse' }, call), { ok: true, airClick: 'mouse' });
    assert.deepEqual(calls, [['m3', 'clicker', { airClick: 'mouse' }]]);
    await assert.rejects(oc.setAirClick({ machine: 'm3', airClick: 'left' }, call), /talk" or "mouse/);
    await assert.rejects(oc.setAirClick({ machine: 'nope', airClick: 'talk' }, call), (e: any) => e.status === 404);
    gone();
  });
});
