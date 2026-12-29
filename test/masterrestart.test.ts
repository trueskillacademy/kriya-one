import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// NOTIF1, the assistant's side: workers' reports it took out of the inbox for its next prompt, when the server ends before
// that prompt is in (its session is still starting) or after. The real master loop in a process that is killed.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-masterrestart-'));
const fakeDir = path.join(tmp, 'fake');
fs.mkdirSync(fakeDir);
const bin = path.join(tmp, 'claude.mjs');
// It takes 4 s to start, as Claude Code can.
fs.writeFileSync(bin, fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'fake-claude-delivery.mjs'), 'utf8').replace("process.stdout.write(' Claude Code (fake)\\n\\n');", "await new Promise((r) => setTimeout(r, Number(fs.readFileSync(path.join(DIR, 'slow'), 'utf8'))));\nprocess.stdout.write(' Claude Code (fake)\\n\\n');"), { mode: 0o755 });
const socket = `upa-test-masterrestart-${process.pid}`;
const env: NodeJS.ProcessEnv = { ...process.env, UPA_HOME: path.join(tmp, 'home'), CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), UPA_CLAUDE_BIN: bin, UPA_TMUX_SOCKET: socket, UPA_WATCHDOG_MIN: '0', UPA_TOOLS: 'none' };
for (const k of ['UPA_NO_AGENTS', 'UPA_SESSION_USER', 'UPA_LAUNCHPAD_URL']) delete env[k];
let running: ChildProcess | null = null;
after(() => {
  running?.kill('SIGKILL');
  spawnSync('tmux', ['-L', socket, 'kill-server']);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const S = path.resolve(import.meta.dirname, '..', 'server');
/** The master, with these reports arriving together. */
function boot(reports: string[]) {
  const code = `
    const { store } = await import(${JSON.stringify(path.join(S, 'store.ts'))});
    store.load();
    const { enqueue } = await import(${JSON.stringify(path.join(S, 'inbox.ts'))});
    const master = await import(${JSON.stringify(path.join(S, 'master.ts'))});
    master.startMaster();
    for (const r of ${JSON.stringify(reports)}) enqueue('worker "' + r + '" finished: done', 'report ' + r);
    await store.flushAsync();
    setInterval(() => {}, 1000);`;
  const p = spawn(process.execPath, ['--input-type=module', '-e', code], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  running = p;
  return { crash: () => new Promise((r) => (p.once('exit', r), p.kill('SIGKILL'))) };
}
const state = () => JSON.parse(fs.readFileSync(path.join(tmp, 'home', 'state', 'state.json'), 'utf8'));
const prompts = () => (fs.existsSync(path.join(fakeDir, 'prompts.jsonl')) ? fs.readFileSync(path.join(fakeDir, 'prompts.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).text as string) : []);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, fn: () => boolean, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    try {
      if (fn()) return;
    } catch {}
  }
  assert.fail(`timed out: ${what}: ${JSON.stringify(prompts())}`);
}
const times = (r: string) => prompts().join('\n').split(`report ${r}`).length - 1;

test('reports taken for a prompt that never went in come again after a restart; those that went in do not', { timeout: 90_000 }, async () => {
  fs.writeFileSync(path.join(fakeDir, 'slow'), '4000');
  let m = boot(['one', 'two', 'three']);
  await until('taken out of the inbox', () => state().inbox.length === 0 && Object.keys(state().sessions).length > 0);
  await sleep(500);
  assert.equal(prompts().length, 0, 'the session is still starting');
  await m.crash();

  fs.writeFileSync(path.join(fakeDir, 'slow'), '0');
  fs.writeFileSync(path.join(fakeDir, 'master'), 'hold\n');
  m = boot([]);
  await until('the reports in a prompt', () => times('three') === 1);
  for (const r of ['one', 'two', 'three']) assert.equal(times(r), 1, r);

  // The server ends in the middle of that turn: the reports are in the session, so they don't come a second time.
  await sleep(1000);
  await m.crash();
  m = boot(['four']);
  await sleep(1500);
  fs.writeFileSync(path.join(fakeDir, 'master.release'), '');
  await until('the next report', () => times('four') === 1);
  await sleep(1500);
  await m.crash();
  for (const r of ['one', 'two', 'three', 'four']) assert.equal(times(r), 1, r);
});
