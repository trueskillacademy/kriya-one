import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { after, test } from 'node:test';

// SENDNOW1: Kriya's server ends (here: killed) while a turn runs that took messages. The engine's program runs on. The next
// server follows that turn: nothing handed over is lost, and nothing is done twice. Fake Claude Code in real tmux.

const roots: { dir: string; env: NodeJS.ProcessEnv }[] = [];
const procs: ChildProcess[] = [];
function root(name: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `kriya-sendnow-${name}-`));
  fs.mkdirSync(path.join(dir, 'fake'));
  const bin = path.join(dir, 'claude.mjs');
  fs.copyFileSync(path.join(import.meta.dirname, 'fixtures', 'fake-claude-steps.mjs'), bin);
  fs.chmodSync(bin, 0o755);
  const env: NodeJS.ProcessEnv = { ...process.env, UPA_HOME: path.join(dir, 'home'), CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), UPA_CLAUDE_BIN: bin, UPA_TMUX_SOCKET: `upa-test-sendnow-${name}-${process.pid}`, UPA_WATCHDOG_MIN: '0' };
  for (const k of ['UPA_NO_AGENTS', 'UPA_SESSION_USER', 'UPA_LAUNCHPAD_URL', 'NODE_TEST_CONTEXT']) delete env[k];
  roots.push({ dir, env });
  const lines = (f: string) => (fs.existsSync(path.join(dir, 'fake', f)) ? fs.readFileSync(path.join(dir, 'fake', f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).text as string) : []);
  return { dir, env, lines, go: (f: string) => fs.writeFileSync(path.join(dir, 'fake', f), '') };
}
after(async () => {
  for (const p of procs) p.kill('SIGKILL');
  for (const r of roots) {
    await new Promise((f) => spawn('tmux', ['-L', r.env.UPA_TMUX_SOCKET!, 'kill-server'], { stdio: 'ignore' }).on('close', f));
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});
type View = { takes: boolean; busy: boolean; inbox: number; chat: [string, string, string | null][] };
function server(env: NodeJS.ProcessEnv) {
  const p = spawn(process.execPath, [path.join(import.meta.dirname, 'fixtures', 'sendnow-server.ts')], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  procs.push(p);
  let err = '';
  p.stderr.on('data', (d) => (err += d));
  const s = {
    v: null as View | null, err: () => err,
    tell: (l: string) => void p.stdin.write(`${l}\n`),
    gone: new Promise<void>((r) => p.on('close', () => r())),
    kill: () => (p.kill('SIGKILL'), s.gone),
  };
  createInterface({ input: p.stdout }).on('line', (l) => l.startsWith('{') && (s.v = JSON.parse(l)));
  return s;
}
async function until(what: string, fn: () => unknown, more: () => unknown, ms = 45_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (fn()) return;
  assert.fail(`timed out: ${what}\n${JSON.stringify(more(), null, 1)}`);
}

test('handed over, then the server ends: what was read is not sent again, what was queued is read in the same turn; one reply', { timeout: 180_000 }, async () => {
  const k = root('a');
  let s = server(k.env);
  const more = () => ({ v: s.v, err: s.err(), prompts: k.lines('prompts.jsonl'), queued: k.lines('queued.jsonl'), read: k.lines('read.jsonl') });
  s.tell('say write the letter');
  await until('it runs', () => s.v?.takes && k.lines('prompts.jsonl').length === 1, more);
  s.tell('say it is for Asha');
  await until('queued', () => k.lines('queued.jsonl').length === 1, more);
  k.go('step');
  await until('read', () => s.v?.chat.some((m) => m[2] === 'in'), more);
  s.tell('say and keep it short');
  await until('queued too', () => k.lines('queued.jsonl').length === 2, more);
  await s.kill();
  s = server(k.env);
  await until('it follows the turn', () => s.v?.busy, more);
  k.go('step');
  await until('taken in, seen by the new server', () => s.v?.chat.find((m) => m[1] === 'and keep it short')?.[2] === 'in', more);
  k.go('end');
  await until('over', () => s.v && !s.v.busy && s.v.chat.some((m) => m[0] === 'assistant'), more);
  await new Promise((r) => setTimeout(r, 1500));
  assert.deepEqual(s.v!.chat.filter((m) => m[0] === 'assistant').map((m) => m[1]), ['answered: write the letter + it is for Asha + and keep it short']);
  assert.deepEqual([k.lines('prompts.jsonl').length, k.lines('read.jsonl').length, s.v!.inbox], [1, 2, 0]);
  assert.deepEqual(s.v!.chat.filter((m) => m[2]), [], 'no mark is left');
  await s.kill();
});

test('the server ends before the message reached the program: it comes after the turn, once', { timeout: 180_000 }, async () => {
  const k = root('b');
  let s = server(k.env);
  const more = () => ({ v: s.v, err: s.err(), prompts: k.lines('prompts.jsonl'), queued: k.lines('queued.jsonl'), read: k.lines('read.jsonl') });
  s.tell('say write the letter');
  await until('it runs', () => s.v?.takes && k.lines('prompts.jsonl').length === 1, more);
  await new Promise((r) => setTimeout(r, 1700)); // the session has seen the prompt arrive, so the turn is open for messages
  s.tell('say-and-die it is for Asha');
  await s.gone;
  assert.equal(k.lines('queued.jsonl').length, 0);
  s = server(k.env);
  await until('it follows the turn', () => s.v?.busy, more);
  k.go('end');
  await until('the next turn has it', () => k.lines('prompts.jsonl').length === 2, more);
  assert.match(k.lines('prompts.jsonl')[1]!, /it is for Asha$/);
  await until('it takes', () => s.v?.takes, more);
  k.go('end');
  await until('over', () => s.v && !s.v.busy && !s.v.inbox && s.v.chat.filter((m) => m[0] === 'assistant').length === 2, more);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(k.lines('prompts.jsonl').length, 2);
  assert.deepEqual(s.v!.chat.filter((m) => m[0] === 'assistant').map((m) => m[1]), ['answered: write the letter', 'answered: it is for Asha']);
  await s.kill();
});
