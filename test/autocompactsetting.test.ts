import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// 0.4.9 R16: the auto-compaction thresholds are settings (Settings → Assistant, settings_list / settings_change:
// assistant.autoCompactPct and assistant.autoCompactWorkerPct, 0 or 30–95). A saved one wins over the env var
// (UPA_AUTOCOMPACT_PCT / UPA_AUTOCOMPACT_WORKER_PCT), which stays the install-time default.

const HOME = tmpDir('upa-acset-');
process.env.UPA_HOME = HOME;
process.env.KRIYA_MODE = 'one';
process.env.UPA_AUTOCOMPACT_PCT = '60';
process.env.UPA_AUTOCOMPACT_WORKER_PCT = '85';
process.env.UPA_CODEX_AUTH_DIR = path.join(HOME, 'codex-auth');
const reg = await import('../server/engineregistry.ts');
const ac = await import('../server/autocompact.ts');
const { oneSetting } = await import('../server/onesettingsreg.ts');

const files = new Map<string, unknown>();
const deps = { read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n: string, d: unknown) => void files.set(n, JSON.parse(JSON.stringify(d))), models: () => [] };

test('the env vars are the default; a saved setting wins; null goes back to the default', () => {
  reg.init(deps);
  assert.deepEqual(ac.thresholds(), { master: 60, worker: 85 });
  assert.deepEqual(ac.envThresholds(), { master: 60, worker: 85 });
  reg.setSettings({ autoCompactPct: 50, autoCompactWorkerPct: 0 });
  assert.deepEqual(ac.thresholds(), { master: 50, worker: 0 }, 'the setting wins; 0 is off');
  assert.equal((files.get('engines.json') as any).autoCompactPct, 50);
  assert.equal((files.get('engines.json') as any).autoCompactWorkerPct, 0);
  // A restart: read back from engines.json.
  reg.init(deps);
  assert.deepEqual(ac.thresholds(), { master: 50, worker: 0 });
  reg.setSettings({ autoCompactPct: null, autoCompactWorkerPct: '' });
  assert.deepEqual(ac.thresholds(), { master: 60, worker: 85 }, 'cleared: the env var again');
  assert.equal('autoCompactPct' in (files.get('engines.json') as any), false);
});

test('0 or 30–95 only; a bad saved value is ignored', () => {
  reg.init(deps);
  for (const bad of [20, 96, 70.5, 'x', -1]) assert.throws(() => reg.setSettings({ autoCompactPct: bad }), /0 \(off\) or 30 to 95/, String(bad));
  assert.throws(() => reg.setSettings({ autoCompactWorkerPct: 100 }), /0 \(off\) or 30 to 95/);
  files.set('engines.json', { autoCompactPct: 12, autoCompactWorkerPct: 90 });
  reg.init(deps);
  assert.deepEqual(ac.thresholds(), { master: 60, worker: 90 });
});

test('settings_list / settings_change: assistant.autoCompactPct and assistant.autoCompactWorkerPct', async () => {
  reg.init(deps);
  files.delete('engines.json');
  reg.init(deps);
  const m = oneSetting('assistant.autoCompactPct')!;
  const w = oneSetting('assistant.autoCompactWorkerPct')!;
  assert.equal(m.category, 'assistant');
  assert.equal(w.category, 'assistant');
  assert.equal(m.approval, 'ask');
  assert.equal(await m.get(), 60, 'the value in use (the env default)');
  await m.set!(75);
  await w.set!('40');
  assert.deepEqual(ac.thresholds(), { master: 75, worker: 40 });
  assert.equal(await w.get(), 40);
  await assert.rejects(async () => w.set!(5), /0 \(off\) or 30 to 95/);
});
