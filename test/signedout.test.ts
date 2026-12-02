import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// A chat turn while Claude Code isn't signed in (a new agent before its owner signs in): Claude answers
// "Not logged in · Please run /login" and its Stop hook never fires. The turn must end at once with a clear
// "not signed in" error instead of waiting (the chat showed "thinking" for an hour). A fake `claude` in real tmux.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-signedout-'));
const fake = path.join(tmp, 'fake-claude.mjs');
fs.writeFileSync(
  fake,
  `#!/usr/bin/env node
import { existsSync } from 'node:fs';
process.title = 'claude'; // what the server looks for in the pane (Node's own name is MainThread)
const rule = '─'.repeat(60);
// With an "expired" file next to it: signed in, but the login reaches its time limit at the first prompt.
const expired = existsSync(${JSON.stringify(path.join(tmp, 'expired'))});
const box = () => process.stdout.write(rule + '\\n❯ \\n' + rule + '\\n  assistant · Opus · $0 · context 0%' + (expired ? '' : '     Not logged in · Run /login') + '\\n');
process.stdout.write(' Claude Code (fake)\\n\\n');
box();
process.stdin.setRawMode?.(true);
process.stdin.on('data', (d) => { if (String(d).includes('\\r')) { process.stdout.write(expired ? '❯ hi\\n  ⎿  Login reached its time limit · Please run /login\\n\\n' : '  ⎿  Not logged in · Please run /login\\n\\n'); box(); } });
`,
  { mode: 0o755 },
);
process.env.UPA_HOME = path.join(tmp, 'home');
process.env.UPA_CLAUDE_BIN = fake;
process.env.UPA_TMUX_SOCKET = `upa-test-signedout-${process.pid}`;
delete process.env.UPA_SESSION_USER;

const { Session } = await import('../server/session.ts');
const { LOGIN_EXPIRED_TEXT, NOT_SIGNED_IN } = await import('../server/screen.ts');
const { tmux } = await import('../server/tmux.ts');

after(async () => {
  await tmux(['kill-server']);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const spec = { label: 'assistant', cwd: path.join(tmp, 'home', 'master'), model: 'opus', effort: 'low', mcpServers: {}, allowTools: [], addDirs: [] };

test('a turn while Claude is not signed in ends at once with "Not signed in to Claude", nothing sent', async () => {
  const s = new Session('signedout');
  // Started and drawn first (the fake starts slower than bash forks it).
  await s.ensure(spec);
  for (let i = 0; i < 50 && (await s.read()).status !== 'idle'; i++) await new Promise((r) => setTimeout(r, 100));
  const t0 = Date.now();
  const r = await s.runTurn(spec, 'hi', { timeoutMs: 60_000 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'signed-out', JSON.stringify(r));
  assert.equal(r.sent, false);
  assert.equal(r.error, NOT_SIGNED_IN);
  assert.match(r.error!, /^Not signed in to Claude: sign in/);
  assert.ok(Date.now() - t0 < 30_000, 'no hang');
  // The panel's status says so too, instead of "Working".
  const v = await s.view();
  assert.equal(v.status, 'attention');
  assert.equal(v.waitingFor, NOT_SIGNED_IN);
  assert.equal(s.isBusy, false);
});

// Item 82: signed in, then the stored login reaches its time limit mid-session (Claude Code 2.1.318+). The turn is
// sent, Claude answers with the error and no Stop hook: it ends within a screen read with "Claude login expired".
test('a turn whose login reaches its time limit ends at once with "Claude login expired"', async () => {
  fs.writeFileSync(path.join(tmp, 'expired'), '');
  const s = new Session('expired');
  await s.ensure(spec);
  for (let i = 0; i < 50 && (await s.read()).status !== 'idle'; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal((await s.read()).signedOut, undefined, 'signed in at the start');
  const t0 = Date.now();
  const r = await s.runTurn(spec, 'hi', { timeoutMs: 60_000 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'signed-out', JSON.stringify(r));
  assert.equal(r.sent, true);
  assert.match(r.error!, new RegExp(`^${LOGIN_EXPIRED_TEXT}: sign in`));
  assert.ok(Date.now() - t0 < 30_000, 'no hang');
  assert.equal(s.isBusy, false);
});
