import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

process.env.UPA_HOME = tmpDir('osdesk');
const osDesk = await import('../server/osdesk.ts');

const start = (was: unknown) => {
  const kept: { now: any } = { now: was };
  osDesk.init({ read: () => kept.now, write: (_n, d) => void (kept.now = structuredClone(d)) });
  return kept;
};

test('Kriya opens in the OS view: new, existing, and with whatever an earlier version kept', () => {
  for (const was of [null, {}, { view: 'classic' }, { view: 'classic', choice: 'done' }, { view: 'classic', choice: 'ask' }, { view: 'os', choice: 'done' }, { chosen: 'desktop' }, { chosen: null }]) {
    start(was);
    assert.equal(osDesk.view(), 'os', JSON.stringify(was));
  }
});

test('Classic, once chosen, stays over a restart, and so does the OS view after it', () => {
  let kept = start({ view: 'os', choice: 'done', layout: { scene: 'paper' } });
  osDesk.setView('classic');
  kept = start(kept.now);
  assert.equal(osDesk.view(), 'classic');
  assert.equal(kept.now.layout.scene, 'paper', 'the desktop is as it was');
  osDesk.setView('os');
  kept = start(kept.now);
  assert.equal(osDesk.view(), 'os');
  assert.throws(() => osDesk.setView('desktop'), { code: 'bad_request' });
});

test('a layout: what a page may keep, and nothing else', () => {
  const was = osDesk.cleanLayout({}, { scene: 'valley', quiet: false, icons: {}, widgets: null, form: null, talk: null, fill: {}, wins: {} });
  const l = osDesk.cleanLayout({
    scene: '../x', quiet: 1, icons: { sheet: [10.4, -5], 'tool:hum': [99_999, 3], '<b>': [1, 1], bad: 'x' },
    widgets: [{ id: 'clock', size: 'S', at: [3, 0] }, { id: 'clock', size: 'M' }, { id: 'nope' }, { id: 'usage', size: 'huge', at: ['a', 2] }],
  }, was);
  assert.equal(l.scene, 'valley');
  assert.equal(l.quiet, false);
  assert.deepEqual(l.icons, { sheet: [10, 0], 'tool:hum': [20_000, 3] });
  assert.deepEqual(l.widgets, [{ id: 'clock', size: 'S', at: [3, 0] }, { id: 'usage', size: 'M', at: [0, 2] }]);
  assert.deepEqual(osDesk.cleanLayout({ quiet: true }, l), { ...l, quiet: true }, 'what is not sent stays');
  assert.equal(osDesk.cleanLayout({ widgets: null }, l).widgets, null);
  const f = osDesk.cleanLayout({ fill: { files: true, 'tool:calc': false, sheet: 'yes', '<b>': true } }, l);
  assert.deepEqual(f.fill, { files: true, 'tool:calc': false }, 'which windows fill the area: true or false, nothing else');
  assert.deepEqual(osDesk.cleanLayout({ fill: [true] }, f).fill, f.fill, 'what is no list of apps changes nothing');
  assert.deepEqual(osDesk.cleanLayout({ fill: {} }, f).fill, {});
  const w = osDesk.cleanLayout({ wins: {
    files: { width: 700, height: 500, of: '1040x660', cx: 0.5, cy: 0.25, more: 1 }, sheet: { cx: 0.1, cy: 1 }, 'tool:none': { width: 300, height: 300, of: '' },
    a: { width: 279, height: 500, of: '' }, b: { width: 300, height: 300 }, c: { cx: 2, cy: 0 }, d: [1], e: { width: 300.5, height: 300, of: '' }, '<b>': { cx: 0, cy: 0 },
  } }, f).wins;
  assert.deepEqual(w, { files: { width: 700, height: 500, of: '1040x660', cx: 0.5, cy: 0.25 }, sheet: { cx: 0.1, cy: 1 }, 'tool:none': { width: 300, height: 300, of: '' } });
});

test('temperatures: the warmest sensor that says something believable; no sensors, no number', () => {
  const dir = tmpDir('osdesk-heat');
  for (const [n, t] of [['thermal_zone0', '48200'], ['thermal_zone1', '61900'], ['thermal_zone2', '-274000'], ['cooling_device0', '99000']]) {
    fs.mkdirSync(path.join(dir, n!));
    fs.writeFileSync(path.join(dir, n!, 'temp'), `${t}\n`);
  }
  assert.equal(osDesk.kernelHeat(dir), 62);
  assert.equal(osDesk.kernelHeat(path.join(dir, 'none')), null);
});
