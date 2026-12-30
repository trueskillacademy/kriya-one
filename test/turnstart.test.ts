import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// TURNMISS1: the pages are told at every start and end of a turn. Before, the server looked every 1.5 seconds and told only
// what differed from its last look, so a pause shorter than that was never told, and a page that loaded in it saw no
// "Thinking". The real master loop (server/master.ts) on a fake Claude Code in real tmux.

const tmp = fs.realpathSync(tmpDir('kriya-turnstart-'));
const fakeDir = path.join(tmp, 'fake');
fs.mkdirSync(fakeDir);
const bin = path.join(tmp, 'claude.mjs');
fs.copyFileSync(path.join(import.meta.dirname, 'fixtures', 'fake-claude-delivery.mjs'), bin);
fs.chmodSync(bin, 0o755);
Object.assign(process.env, { UPA_HOME: path.join(tmp, 'home'), CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), UPA_CLAUDE_BIN: bin, UPA_TMUX_SOCKET: `upa-test-turnstart-${process.pid}`, UPA_WATCHDOG_MIN: '0' });
for (const k of ['UPA_NO_AGENTS', 'UPA_SESSION_USER', 'UPA_LAUNCHPAD_URL']) delete process.env[k];

const { store } = await import('../server/store.ts');
store.load();
(await import('../server/tools.ts')).loadTools();
const { bus } = await import('../server/bus.ts');
const { enqueue } = await import('../server/inbox.ts');
const master = await import('../server/master.ts');
const { tmux } = await import('../server/tmux.ts');
after(async () => {
  await master.masterSession.kill().catch(() => {});
  await tmux(['kill-server']).catch(() => {});
});

const prompts = () => (fs.existsSync(path.join(fakeDir, 'prompts.jsonl')) ? fs.readFileSync(path.join(fakeDir, 'prompts.jsonl'), 'utf8').split('\n').filter(Boolean).length : 0);
const until = async (what: string, fn: () => boolean) => {
  for (const end = Date.now() + 30_000; Date.now() < end; await new Promise((r) => setTimeout(r, 5))) if (fn()) return;
  assert.fail(`timed out: ${what}`);
};

test('every start and end of a turn is told, also when the pause before it was short', { timeout: 120_000 }, async () => {
  const told: string[] = [];
  bus.on('event', (e: { type: string; status?: { status: string } }) => e.type === 'master' && told.push(e.status!.status));
  fs.writeFileSync(path.join(fakeDir, 'master'), Array(8).fill('hold').join('\n') + '\n');
  const turn = async (i: number) => {
    const n = prompts();
    const from = told.length;
    fs.rmSync(path.join(fakeDir, 'master.release'), { force: true });
    enqueue('you', `question ${i}`);
    await until('the prompt', () => prompts() === n + 1);
    // The prompt is in: the start has been told, not only at the next look.
    await new Promise((r) => setTimeout(r, 150));
    const start = told.slice(from);
    fs.writeFileSync(path.join(fakeDir, 'master.release'), '');
    await until('the end', () => !master.masterSession.isBusy);
    await new Promise((r) => setTimeout(r, 150));
    return { start, all: told.slice(from) };
  };
  master.startMaster();
  await turn(0); // the session starts
  const missed: string[] = [];
  for (let i = 1; i <= 6; i++) {
    const { start, all } = await turn(i);
    if (!start.includes('working')) missed.push(`turn ${i}: no start (${start})`);
    if (all.at(-1) !== 'idle') missed.push(`turn ${i}: no end (${all})`);
  }
  assert.deepEqual(missed, []);
});
