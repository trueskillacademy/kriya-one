import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

// A unix socket's whole path has at most 107 bytes on Linux (103 on macOS). The sign-ins' tmux socket
// (kriya-signin-<socket>) is 13 longer than the sessions' own: with a long TMUX_TMPDIR the assistant ran, and "Sign in
// with Claude" said "something on this computer stopped it" at every try ("File name too long" in the log). Such a
// sign-in now runs without tmux, as on a computer that has none. Real tmux, a stand-in for Claude Code; no sign-in is made.

const LIMIT = process.platform === 'darwin' ? 103 : 107;
const LABEL = `kriya-one-lp${process.pid % 100000}`;
// parallel-safe: mkdtemp, a unique folder each run. Under /tmp, so that its length is known.
const ROOT = fs.realpathSync(fs.mkdtempSync('/tmp/lp-'));
const HOME = path.join(ROOT, 'home');
const uid = process.getuid?.() ?? 0;
/** A TMUX_TMPDIR with which the sign-in's socket path has `n` bytes. */
const tmuxDir = (n: number) => {
  const rest = `/tmux-${uid}/kriya-signin-${LABEL}`.length;
  const d = path.join(ROOT, 'x'.repeat(n - rest - ROOT.length - 1));
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const LONG = process.platform === 'win32' ? '' : tmuxDir(LIMIT + 5);

fs.mkdirSync(path.join(HOME, '.local', 'bin'), { recursive: true });
const claude = path.join(HOME, '.local', 'bin', 'claude');
fs.writeFileSync(
  claude,
  `#!/bin/sh
echo "https://claude.ai/oauth/authorize?code=true&client_id=test-long-path"
read -r code
[ "$code" = "VALID_TEST_CODE_1234" ] || exit 1
mkdir -p "$HOME/.claude" && printf '{"ok":true}' > "$HOME/.claude/.credentials.json"
`,
  { mode: 0o755 },
);
Object.assign(process.env, {
  HOME, UPA_HOME: path.join(ROOT, 'data'), UPA_TMUX_SOCKET: LABEL, UPA_CLAUDE_BIN: claude, UPA_ENGINE_INSTALL: '0', KRIYA_RUNTIME: 'native', TMUX_TMPDIR: LONG,
});
delete process.env.CLAUDE_CONFIG_DIR;
const login = await import('../server/claudelogin.ts');

const tmux = (...a: string[]) => spawnSync('tmux', a, { encoding: 'utf8', env: { ...process.env, TMUX_TMPDIR: LONG } });
const noTmux = process.platform === 'win32' ? 'no tmux on Windows' : tmux('-V').status !== 0 ? 'no tmux here' : false;
after(async () => {
  await login.cancel().catch(() => {});
  if (!noTmux) tmux('-L', LABEL, 'kill-server');
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('the longest path tmux takes keeps tmux; one byte more signs in without it', { skip: process.platform === 'win32' }, () => {
  const direct = (n: number) => login.useDirectSpawn(process.platform, { KRIYA_RUNTIME: 'native', PATH: '/x', TMUX_TMPDIR: tmuxDir(n) }, () => '/x/tmux');
  assert.equal(direct(LIMIT), false);
  assert.equal(direct(LIMIT + 1), true);
  assert.equal(login.useDirectSpawn(process.platform, { KRIYA_RUNTIME: 'native', PATH: '/x' }, () => '/x/tmux'), false, 'the usual place keeps tmux');
});

test('a folder where the sessions’ tmux starts and the sign-in’s can’t: the sign-in starts, takes the code, can be cancelled', { skip: noTmux }, async () => {
  assert.equal(tmux('-L', LABEL, 'new-session', '-d', '-s', 'keep', 'sleep 60').status, 0, 'the sessions’ socket fits');
  assert.match(tmux('-L', `kriya-signin-${LABEL}`, 'new-session', '-d', '-s', 'x', 'sleep 1').stderr, /too long/i, 'the sign-in’s does not');
  const first = await login.start('claudeai');
  assert.equal(first.status, 'waiting-code');
  assert.equal(first.url, 'https://claude.ai/oauth/authorize?code=true&client_id=test-long-path');
  assert.equal((await login.cancel()).status, 'idle');
  assert.equal((await login.start('claudeai')).status, 'waiting-code', 'and again after Cancel');
  assert.equal((await login.sendCode('VALID_TEST_CODE_1234')).status, 'signed-in');
});
