import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Kriya One 0.4.5 (N2c): Settings → Engines → "Workers use by default". spawn_worker without a harness runs the worker
// on the user's engine and model for that kind of task (given, or guessed from the brief); a harness the master names
// wins; a kind without a default, or a default on an engine that is not signed in here, runs on the own engine.

const HOME = tmpDir('upa-wdefaults-');
const SOCKET = `upa-wdefaults-${process.pid}`;
process.env.UPA_HOME = path.join(HOME, 'home');
process.env.KRIYA_MODE = 'one';
process.env.UPA_TMUX_SOCKET = SOCKET;
process.env.UPA_CLAUDE_BIN = '/bin/false';
process.env.UPA_CODEX_BIN = '/bin/false';
process.env.UPA_AGY_BIN = '/nonexistent/agy';
process.env.UPA_AGY_HOME = path.join(HOME, 'agy-home');
process.env.CLAUDE_CONFIG_DIR = path.join(HOME, 'claude-config');
const CODEX = path.join(HOME, 'codex-auth');
process.env.UPA_CODEX_AUTH_DIR = CODEX;
fs.mkdirSync(CODEX, { recursive: true });
fs.writeFileSync(path.join(CODEX, 'auth.json'), '{"fake":true}');

const reg = await import('../server/engineregistry.ts');
const workers = await import('../server/workers.ts');
const files = new Map<string, unknown>();
reg.init({ read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n, d) => void files.set(n, d), models: () => [] });

after(async () => {
  // The workers' sessions start in the background: let them, stop them, then end their tmux server (twice: a late start).
  await new Promise((r) => setTimeout(r, 1500));
  for (const w of workers.workersView()) await workers.stopWorker(w.id).catch(() => {});
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  await new Promise((r) => setTimeout(r, 500));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

test('no harness: the default for the kind of task; a named harness wins; no default: the own engine', async () => {
  reg.setSettings({ workerDefaults: { coding: { engine: 'codex', model: 'gpt-6.1-sol' } } });
  await reg.refresh('test');
  const a = workers.spawnWorker({ name: 'dino', task: 'Build a dinosaur game in the browser', folder: path.join(HOME, 'ws', 'dino') }) as any;
  assert.equal(a.harness, 'codex');
  assert.equal(a.model, 'gpt-6.1-sol');
  assert.match(a.default, /default for coding/);
  // The master's own model choice wins over the default's model.
  const b = workers.spawnWorker({ name: 'dino2', task: 'fix the game', kind: 'coding', model: 'gpt-6-luna', folder: path.join(HOME, 'ws', 'dino2') }) as any;
  assert.equal(b.harness, 'codex');
  assert.equal(b.model, 'gpt-6-luna');
  // A harness named by the master: no default.
  const c = workers.spawnWorker({ name: 'careful', task: 'Build the billing app', harness: 'claude', folder: path.join(HOME, 'ws', 'careful') }) as any;
  assert.equal(c.harness, undefined, 'Claude Code (no harness field)');
  assert.equal(c.default, undefined);
  // Research has no default: the own engine (Claude Code here).
  const d = workers.spawnWorker({ name: 'bikes', task: 'Research e-bikes and write a report', folder: path.join(HOME, 'ws', 'bikes') }) as any;
  assert.equal(d.harness, undefined);
});

test('0.4.7: the model and effort per engine (Settings → Engines, an engine opened) when the master names none; never on the own engine', async () => {
  reg.setSettings({ engineDefaults: { codex: { model: 'gpt-6-luna', effort: 'high' }, claude: { model: 'opus', effort: 'max' } } });
  const a = workers.spawnWorker({ name: 'codexjob', task: 'tidy the repo', harness: 'codex', folder: path.join(HOME, 'ws', 'codexjob') }) as any;
  assert.equal(a.model, 'gpt-6-luna');
  assert.equal(a.effort, 'high');
  // Named by the master: it wins.
  const b = workers.spawnWorker({ name: 'codexjob2', task: 'tidy the repo', harness: 'codex', model: 'gpt-6.1-sol', effort: 'low', folder: path.join(HOME, 'ws', 'codexjob2') }) as any;
  assert.equal(b.model, 'gpt-6.1-sol');
  assert.equal(b.effort, 'low');
  // The kind's default model comes first, the engine's effort fills in.
  const c = workers.spawnWorker({ name: 'dino3', task: 'Build a dinosaur game', kind: 'coding', folder: path.join(HOME, 'ws', 'dino3') }) as any;
  assert.equal(c.model, 'gpt-6.1-sol');
  assert.equal(c.effort, 'high');
  // Claude Code is the assistant's own engine here: its card sets the assistant's model, workers keep theirs.
  const d = workers.spawnWorker({ name: 'own', task: 'a careful plan', harness: 'claude', folder: path.join(HOME, 'ws', 'own') }) as any;
  assert.notEqual(d.model, 'opus');
  assert.notEqual(d.effort, 'max');
  reg.setSettings({ engineDefaults: { codex: null, claude: null } });
});

test('0.4.14: the kind\'s effort when the assistant names none; an explicit effort wins; the kind\'s effort before the engine\'s', async () => {
  reg.setSettings({ workerDefaults: { coding: { engine: 'codex', model: 'gpt-6.1-sol', effort: 'xhigh' }, research: { engine: 'codex', model: '' } }, engineDefaults: { codex: { model: '', effort: 'low' } } });
  const a = workers.spawnWorker({ name: 'effort1', task: 'Build a racing game', kind: 'coding', folder: path.join(HOME, 'ws', 'effort1') }) as any;
  assert.equal(a.harness, 'codex');
  assert.equal(a.effort, 'xhigh', 'the kind\'s default effort');
  const b = workers.spawnWorker({ name: 'effort2', task: 'Build a racing game', kind: 'coding', effort: 'medium', folder: path.join(HOME, 'ws', 'effort2') }) as any;
  assert.equal(b.effort, 'medium', 'an explicit effort wins');
  // A kind without an effort: the engine's default effort (0.4.7), as before.
  const c = workers.spawnWorker({ name: 'effort3', task: 'Research e-bikes', kind: 'research', folder: path.join(HOME, 'ws', 'effort3') }) as any;
  assert.equal(c.harness, 'codex');
  assert.equal(c.effort, 'low');
  reg.setSettings({ workerDefaults: { coding: { engine: 'codex', model: 'gpt-6.1-sol' }, research: null }, engineDefaults: { codex: null } });
});

test('a default on an engine that is not signed in here is skipped, with a note', async () => {
  fs.rmSync(path.join(CODEX, 'auth.json'));
  await reg.refresh('test');
  const r = workers.spawnWorker({ name: 'snake', task: 'Build a snake game', kind: 'coding', folder: path.join(HOME, 'ws', 'snake') }) as any;
  assert.equal(r.harness, undefined, 'the own engine');
  assert.match(r.note, /default for coding is Codex, which is not signed in here: it runs on claude instead/);
});
