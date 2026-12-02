// Kriya b21: faster macro runs. The user's Meatigo macros took 74–83 s on the phone (clear_cart 53 s), and a UI read
// there costs ≈ 1.8 s, an act ≈ 3.5 s (the bridge settles the screen after it: two reads). The runner read the screen
// again (and again, until two reads agreed) before every tap, type, read and back_until, although the act it had just
// sent already brought back a settled screen; on Meatigo's home the auto-scrolling banner means two reads never agree,
// so each of those "settled reads" cost 7 reads. This runs the user's saved macros (fixtures/macros/meatigo-saved.json,
// read-only copies) and whatsapp.send_message on scripted phones with the real phone's costs on a virtual clock
// (test/macro-world.mjs REAL_COST) and checks the runs end the same way with far fewer reads and sleeps.
//
// Usage: node test/macro-timing-test.mjs              the checks
//        node test/macro-timing-test.mjs --profile [path/to/macros.mjs]
//                                                     a table (virtual seconds, reads, acts, sleeps) for that runner
//                                                     (default ../lib/macros.mjs; give main's copy for "before")
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MacroStore } from '../lib/macrostore.mjs';
import { bridgeDriver } from '../lib/macroverbs.mjs';
import { REAL_COST, WA, driver, fixture, world } from './macro-world.mjs';
import { MEATIGO, meatigoWorld } from './meatigo-world.mjs';

const profile = process.argv.includes('--profile');
const runnerPath = profile && process.argv[process.argv.indexOf('--profile') + 1];
const { runMacro } = await import(runnerPath ? path.resolve(runnerPath) : '../lib/macros.mjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'android-macro-timing-'));
let k = 0;
function store() {
  const s = new MacroStore(path.join(tmp, `s${++k}`));
  for (const m of fixture('meatigo-saved')) fs.writeFileSync(path.join(s.dir, `${m.app}.${m.name}.json`), JSON.stringify(m));
  return s;
}
async function run(id, params, w, { approvalId = null, s = store(), cost = REAL_COST } = {}) {
  const d = driver(w, { cost, packages: { whatsapp: WA, meatigo: MEATIGO } });
  const t0 = d.now();
  const r = await runMacro({ drv: d, store: s.kv(), approvalId, lookup: (x) => s.get(x) }, s.get(id), params);
  return { r, w, d, s, secs: (d.now() - t0) / 1000, ...d.calls };
}
const BANNER = Number(process.env.BANNER_EVERY ?? 2);
const CASES = [
  ['meatigo.clear_cart', {}, () => meatigoWorld({ cart: { fish: 2 }, bannerEvery: BANNER })],
  ['meatigo.clear_cart (empty cart)', {}, () => meatigoWorld({ cart: {}, bannerEvery: BANNER })],
  ['meatigo.usual_fish', {}, () => meatigoWorld({ cart: { chicken: 1 }, bannerEvery: BANNER })],
  ['meatigo.usual_chicken', {}, () => meatigoWorld({ cart: { fish: 1 }, bannerEvery: BANNER })],
  ['whatsapp.send_message', { contact: 'Asha Kumar', text: 'On my way' }, () => world({ fg: WA, hideLag: 1 })],
];

if (profile) {
  console.log(`runner: ${runnerPath ?? 'lib/macros.mjs'} · costs ${JSON.stringify(REAL_COST)}`);
  console.log('macro                              status          virtual s  reads  acts  observed  sleeps (s)');
  for (const [name, p, mk] of CASES) {
    const x = await run(name.split(' ')[0], p, mk());
    console.log(`${name.padEnd(34)} ${x.r.status.padEnd(15)} ${x.secs.toFixed(1).padStart(9)} ${String(x.dumps).padStart(6)} ${String(x.acts).padStart(5)} ${String(x.observed).padStart(9)}  ${x.sleeps} (${(x.slept / 1000).toFixed(1)})`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(0);
}

let failed = 0;
const t = async (what, fn) => { try { await fn(); console.log(`PASS ${what}`); } catch (e) { failed++; console.log(`FAIL ${what}\n  ${e.stack}`); } };

// "before": main 9fc3f94's runner on the same worlds and costs (--profile with a copy of it; the banner moving every
// 2nd read reproduces the user's clear_cart of 52.9 s exactly): clear_cart 52.9 s / 14 reads / 8 sleeps, empty cart
// 45.6 s, usual_fish 98.7 s / 27 reads / 15 sleeps (real: 82 s), usual_chicken 91.4 s / 25 reads (real: 74 s),
// whatsapp.send_message to the gate 59.9 s / 15 reads. With a banner that moves on every read it was 81 / 135 / 127 s.
await t('meatigo.clear_cart: the same run (cart cleared, back on home) in under half the time, few reads', async () => {
  const x = await run('meatigo.clear_cart', {}, meatigoWorld({ cart: { fish: 2 } }));
  assert.equal(x.r.status, 'done', `${x.r.reason} (${x.r.step?.id})`);
  assert.deepEqual(x.w.state.cart, {});
  assert.equal(x.w.state.screen, 'home');
  assert.equal(x.w.state.popup, false, 'the pop-up was dismissed');
  assert.ok(x.secs <= 26, `${x.secs} s`);
  assert.ok(x.dumps <= 2, `${x.dumps} reads`);
  assert.ok(x.sleeps <= 1 && x.slept <= 3000, `${x.sleeps} sleeps, ${x.slept} ms: only the macro's own wait: 3`);
  assert.ok(x.acts <= 5, `${x.acts} acts (close goes with open)`);
  assert.equal(x.shots, 0, 'no screenshot on success');
});

await t('meatigo.clear_cart with an empty cart: START SHOPPING, done', async () => {
  const x = await run('meatigo.clear_cart', {}, meatigoWorld({ cart: {} }));
  assert.equal(x.r.status, 'done', `${x.r.reason} (${x.r.step?.id})`);
  assert.ok(x.secs <= 23, `${x.secs} s`);
});

await t('meatigo.usual_fish: four basa in the cart, cart page open, well under half the time', async () => {
  const x = await run('meatigo.usual_fish', {}, meatigoWorld({ cart: { chicken: 1 } }));
  assert.equal(x.r.status, 'done', `${x.r.reason} (${x.r.step?.id})`);
  assert.deepEqual(x.w.state.cart, { fish: 4 });
  assert.equal(x.w.state.screen, 'cart');
  assert.ok(x.secs <= 47, `${x.secs} s`);
  assert.ok(x.dumps <= 2, `${x.dumps} reads`);
  assert.ok(x.sleeps <= 1, `${x.sleeps} sleeps`);
  assert.equal(x.shots, 0);
});

await t('meatigo.usual_chicken: three drumsticks, cart page open, well under half the time', async () => {
  const x = await run('meatigo.usual_chicken', {}, meatigoWorld({ cart: { fish: 1 } }));
  assert.equal(x.r.status, 'done', `${x.r.reason} (${x.r.step?.id})`);
  assert.deepEqual(x.w.state.cart, { chicken: 3 });
  assert.ok(x.secs <= 44, `${x.secs} s`);
});

await t('expectations are not looser: a "+" that does not add stops at that step', async () => {
  const w = meatigoWorld({ cart: {} });
  const orig = w.act;
  let plus = 0;
  w.act = (steps, ...rest) => { if (steps.some((s) => s.op === 'tap' && s.x === 950) && ++plus === 2) return orig([{ op: 'wait' }], ...rest); return orig(steps, ...rest); };
  const x = await run('meatigo.usual_fish', {}, w);
  assert.equal(x.r.status, 'stopped');
  assert.equal(x.r.step.id, 'add2');
  assert.match(x.r.reason, /starting "2, White Basa Fillet" is not on screen/);
  assert.equal(x.shots, 1, 'a screenshot when it stops');
});

await t('whatsapp.send_message to the gate: fewer reads, the same stop (ready to send, nothing sent)', async () => {
  const x = await run('whatsapp.send_message', { contact: 'Asha Kumar', text: 'On my way' }, world({ fg: WA, hideLag: 1 }));
  assert.equal(x.r.status, 'ready_to_send', `${x.r.reason} (${x.r.step?.id})`);
  assert.equal(x.w.state.sent.length, 0);
  assert.equal(x.w.state.wa.chat, 'Asha Kumar');
  assert.ok(x.secs <= 28, `${x.secs} s`);
  assert.ok(x.dumps <= 2, `${x.dumps} reads (the settled screen after the keyboard hides; open_chat's last screen is the caller's first)`);
  assert.ok(x.acts <= 6, `${x.acts} acts (focus + type in one)`);
});

await t('the phone bridge driver passes observe:false through (a close sent ahead costs no settled read)', async () => {
  const runs = [];
  const drv = bridgeDriver({ dev: { run: async (steps, o) => { runs.push(o); return { steps: [], uiNodes: null, pkg: '' }; } } }, null);
  await drv.act([{ op: 'close', pkg: MEATIGO }], { observe: false });
  await drv.act([{ op: 'back' }]);
  assert.deepEqual(runs, [{ approved: false, observe: false }, { approved: false, observe: true }]);
});

console.log(failed ? `\n${failed} failed` : '\nall passed');
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
