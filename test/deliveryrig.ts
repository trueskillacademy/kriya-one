import { spawn, type ChildProcess } from 'node:child_process';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

// The delivery tests' rig: the workers' part of the server (fixtures/delivery-server.ts) on a fake Claude Code in real
// tmux, which can be crashed and started again on the same data.

const FIXTURES = path.join(import.meta.dirname, 'fixtures');
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function deliveryRig(name: string, env: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `kriya-${name}-`));
  const fakeDir = path.join(root, 'fake');
  fs.mkdirSync(fakeDir);
  // The real file, not a link: the session's environment is the server's own list, so the fake finds its folder beside it.
  const bin = path.join(root, 'claude.mjs');
  fs.copyFileSync(path.join(FIXTURES, 'fake-claude-delivery.mjs'), bin);
  fs.chmodSync(bin, 0o755);
  const socket = `upa-test-${name}-${process.pid}`;
  const full: NodeJS.ProcessEnv = {
    ...process.env,
    UPA_HOME: path.join(root, 'home'),
    CLAUDE_CONFIG_DIR: path.join(root, 'claude'),
    UPA_CLAUDE_BIN: bin,
    UPA_TMUX_SOCKET: socket,
    UPA_TOOLS: 'none',
    UPA_WATCHDOG_MIN: '15',
    UPA_PROMPT_LOST_MS: '1500',
    ...env,
  };
  for (const k of ['UPA_SESSION_USER', 'UPA_LAUNCHPAD_URL', 'UPA_NO_AGENTS', 'UPA_AUTOCOMPACT_WORKER_PCT', 'UPA_TOKEN', 'UPA_STATE', 'UPA_SESSION', 'UPA_API']) delete full[k];
  let proc: ChildProcess | null = null;
  let n = 0;
  let err = '';
  const waiting = new Map<number, (r: any) => void>();

  const rig = {
    root,
    async start() {
      const p = (proc = spawn(process.execPath, [path.join(FIXTURES, 'delivery-server.ts')], { env: full, stdio: ['pipe', 'pipe', 'pipe'] }));
      p.stderr!.on('data', (d) => (err += d));
      await new Promise<void>((resolve, reject) => {
        p.on('exit', (c) => reject(new Error(`the server ended (${c}): ${err}`)));
        createInterface({ input: p.stdout! }).on('line', (l) => {
          if (!l.startsWith('{')) return; // its log
          const m = JSON.parse(l);
          if (m.ready) return resolve();
          waiting.get(m.id)?.(m);
          waiting.delete(m.id);
        });
      });
    },
    async call(fn: string, ...args: unknown[]): Promise<any> {
      const id = ++n;
      const r = await new Promise<any>((resolve) => {
        waiting.set(id, resolve);
        proc!.stdin!.write(`${JSON.stringify({ id, fn, args })}\n`);
      });
      if (r.error) throw new Error(r.error);
      return r.ok;
    },
    /** The server is gone at once: nothing it had only in memory survives. The engines' sessions go on in tmux. */
    async crash() {
      const p = proc!;
      const gone = new Promise((r) => p.once('exit', r));
      p.kill('SIGKILL');
      await gone;
    },
    async end() {
      if (proc && proc.exitCode === null && proc.signalCode === null) await rig.crash();
      spawnSync('tmux', ['-L', socket, 'kill-server']);
      fs.rmSync(root, { recursive: true, force: true });
    },
    modes: (id: string, ...m: string[]) => fs.writeFileSync(path.join(fakeDir, `w-${id}`), `${m.join('\n')}\n`),
    release: (id: string) => fs.writeFileSync(path.join(fakeDir, `w-${id}.release`), ''),
    prompts: (id: string, file = 'prompts.jsonl'): { sid: string; text: string }[] => {
      const f = path.join(fakeDir, file);
      return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((p) => p.state === `w-${id}`) : [];
    },
    /** A worker whose brief turn runs (held); `then` are the modes of its next prompts. */
    async worker(workerName: string, first = 'hold', ...then: string[]): Promise<string> {
      // The mode must be there before the first prompt, and the id is only known after the spawn: the session takes longer to start.
      const { worker_id: id } = await rig.call('spawn', { name: workerName, task: `Write the ${workerName} report.`, folder: path.join(root, 'ws', workerName) });
      rig.modes(id, first, ...then);
      return id;
    },
    about: async (id: string) => ((await rig.call('inbox')) as { from: string; text: string }[]).filter((i) => i.from.includes(id)),
    finished: async (id: string) => (await rig.about(id)).filter((i) => /finished/.test(i.from)),
    async until(what: string, fn: () => Promise<unknown> | unknown, ms = 30_000) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await fn()) return;
        await sleep(100);
      }
      assert.fail(`timed out: ${what}\ninbox: ${JSON.stringify(await rig.call('inbox').catch(() => null))}\nprompts: ${fs.existsSync(path.join(fakeDir, 'prompts.jsonl')) ? fs.readFileSync(path.join(fakeDir, 'prompts.jsonl'), 'utf8').slice(-3000) : ''}\nserver: ${err.slice(-1500)}`);
    },
  };
  return rig;
}
