import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// UI5: "thinking" must end with the turn, also when Claude Code's Stop hook never fires: Esc pressed in the session's
// terminal, or a hook that was lost. The real Session on a fake Claude Code in real tmux.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-turnover-'));
const fakeDir = path.join(tmp, 'fake');
fs.mkdirSync(fakeDir);
const bin = path.join(tmp, 'claude.mjs');
fs.copyFileSync(path.join(import.meta.dirname, 'fixtures', 'fake-claude-delivery.mjs'), bin);
fs.chmodSync(bin, 0o755);
Object.assign(process.env, { UPA_HOME: path.join(tmp, 'home'), CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), UPA_CLAUDE_BIN: bin, UPA_TMUX_SOCKET: `upa-test-turnover-${process.pid}`, UPA_STALE_BUSY_MS: '4000' });
delete process.env.UPA_SESSION_USER;
const { Session } = await import('../server/session.ts');
const { store } = await import('../server/store.ts');
const { tmux } = await import('../server/tmux.ts');
store.load();
after(async () => {
  await tmux(['kill-server']).catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
});

const mode = (name: string, m: string) => fs.writeFileSync(path.join(fakeDir, name), m + '\n');
const spec = (label: string) => ({ label, cwd: path.join(tmp, 'home', label), model: 'opus', effort: 'low', mcpServers: {}, allowTools: [], addDirs: [] });

// Each on a session of its own, at the same time.
test('the turn is over without its Stop hook', { concurrency: true, timeout: 60_000 }, async (t) => {
  await Promise.all([
    t.test('a lost Stop hook: over with its answer once the screen is quiet, and the next message is taken', async () => {
      const s = new Session('lost');
      mode('lost', 'nostop');
      const r = await s.runTurn(spec('lost'), 'hello', { timeoutMs: 20_000 });
      assert.deepEqual([r.ok, r.reason, r.text], [true, 'done', 'Done with that.']);
      assert.equal((await s.view()).status, 'idle', 'no "thinking" any more');
      assert.equal((await s.runTurn(spec('lost'), 'again', { timeoutMs: 20_000 })).ok, true);
    }),
    t.test('Esc in the terminal: cancelled within seconds', async () => {
      const s = new Session('esc');
      mode('esc', 'interrupted');
      const r = await s.runTurn(spec('esc'), 'hello', { timeoutMs: 20_000 });
      assert.deepEqual([r.ok, r.reason], [false, 'cancelled']);
      assert.equal((await s.view()).status, 'idle');
    }),
    t.test('a turn that is at work longer than that goes on', async () => {
      const s = new Session('busy');
      mode('busy', 'hold');
      const run = s.runTurn(spec('busy'), 'hello', { timeoutMs: 30_000 });
      await new Promise((r) => setTimeout(r, 9000));
      assert.equal(s.isBusy, true);
      assert.equal((await s.view()).status, 'working');
      fs.writeFileSync(path.join(fakeDir, 'busy.release'), '');
      assert.equal((await run).ok, true);
    }),
  ]);
});
