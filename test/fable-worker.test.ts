import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Item 83: "fable" is a model alias like opus / sonnet / haiku for spawn_worker and automations. Workers keep the
// alias (Claude Code resolves it to its newest Fable: claude-fable-5-2 in 2.1.322); Codex and local workers, which
// can't run a Claude model, take their own default instead. In process; a worker starts no Claude.

const HOME = tmpDir('upa-fable-');
const SHARED = path.join(HOME, 'shared');
fs.mkdirSync(path.join(SHARED, 'Inbox'), { recursive: true });
const SOCKET = `upa-test-fable-${process.pid}`;

let verbs: typeof import('../server/verbs.ts');
let store: typeof import('../server/store.ts').store;
const master = { session: 'master', role: 'master' as const, workerId: null };

before(async () => {
  Object.assign(process.env, { UPA_HOME: HOME, UPA_SHARED_DIR: SHARED, UPA_GUARD_LLM_SCAN: '0', UPA_TMUX_SOCKET: SOCKET, UPA_CLAUDE_BIN: '/bin/true' });
  verbs = await import('../server/verbs.ts');
  store = (await import('../server/store.ts')).store;
  store.load();
  (await import('../server/tools.ts')).loadTools();
});
after(async () => {
  // The worker's session may still be starting: kill its tmux server once it is up.
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 200));
    spawnSync('tmux', ['-L', SOCKET, 'kill-server'], { stdio: 'ignore' });
  }
});

const call = (verb: string, args: unknown) => verbs.callVerb(verb, args, master, 'rest') as Promise<any>;

test('spawn_worker with model fable: the worker runs on fable', async () => {
  const r = await call('spawn_worker', { name: 'storyteller', task: 'Write the story', model: 'fable', effort: 'high' });
  assert.equal(r.model, 'fable');
  assert.equal(store.state.workers.find((x) => x.id === r.worker_id)!.model, 'fable');
  await call('stop_worker', { worker_id: r.worker_id });
});

test('the verbs name fable among the models', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'server', 'verbs.ts'), 'utf8');
  for (const verb of ['switch_model', 'spawn_worker', 'spawn_host_worker']) assert.ok(new RegExp(`\\b${verb}: \\{[\\s\\S]{0,3000}opus, fable, sonnet`).test(src), verb);
  assert.match(fs.readFileSync(path.join(import.meta.dirname, '..', 'server', 'automationverbs.ts'), 'utf8'), /model: z\.string\(\)\.optional\(\)\.describe\('opus, fable, sonnet, haiku/);
});
