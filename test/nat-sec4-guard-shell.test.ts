import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';

// NAT-SEC4 · An engine's shell is the guarded one, under a name the engine accepts.
//
// Claude Code (2.1.x) only takes CLAUDE_CODE_SHELL when it names a bash or zsh; kriya-native-shell.mjs was ignored and
// it ran the login shell, so on macOS (where Claude Code's own process is not wrapped) its Bash commands ran outside
// Seatbelt. SHELL / CLAUDE_CODE_SHELL now name bin/guard-shell/bash, which runs kriya-native-shell.mjs.
//
// Live: the shell is started exactly as Claude Code starts it (`<shell> -c -l '<command>'`) with a real plan under the
// real guard of this machine (bubblewrap on Linux, Seatbelt on macOS): an allowed file reads, a denied one doesn't.
// KRIYA_LIVE_CLAUDE=1 also runs the real Claude Code (signed in on this machine) and asks it to run the command.

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-sec4-'));
const REAL_HOME = os.homedir();
const FAKE_HOME = path.join(ROOT, 'home');
const AGENT_HOME = path.join(FAKE_HOME, 'Kriya', 'sec4', 'agent');
const WORK = path.join(AGENT_HOME, 'workspaces', 'w');
const STATE = path.join(AGENT_HOME, 'state', 'sessions', 'w-claude');
for (const d of [WORK, STATE, path.join(FAKE_HOME, '.ssh'), path.join(AGENT_HOME, '.one')]) fs.mkdirSync(d, { recursive: true });
const SSH_CANARY = 'SEC4-SSH-CANARY';
const ONE_CANARY = 'SEC4-ONE-CANARY';
fs.writeFileSync(path.join(FAKE_HOME, '.ssh', 'id_test'), SSH_CANARY);
fs.writeFileSync(path.join(AGENT_HOME, '.one', 'one.json'), ONE_CANARY);
fs.writeFileSync(path.join(WORK, 'allowed.txt'), 'ALLOWED-OK');
for (const k of ['KRIYA_NATIVE_GUARD', 'KRIYA_ONE_CONTAINER', 'KRIYA_NATIVE_ENGINE_GUARD', 'UPA_SECRETS_FILE', 'KRIYA_NATIVE_GUARD_OUTER']) delete process.env[k];
Object.assign(process.env, { HOME: FAKE_HOME, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', UPA_HOME: AGENT_HOME, UPA_AGENT_NAME: 'SEC4' });

const ng = await import('../server/nativeguard.ts');
const eg = await import('../server/engineguard.ts');
const { paths } = await import('../server/config.ts');

after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const status = ng.nativeGuardStatus(true);
const guardHere = status.available && process.platform !== 'win32';

function guard() {
  return eg.engineGuard({ engine: 'claude', name: 'w-claude', cwd: WORK, addDirs: [], stateDir: STATE });
}

const PROBE = [
  `cat ${JSON.stringify(path.join(WORK, 'allowed.txt'))}; echo`,
  `cat ${JSON.stringify(path.join(FAKE_HOME, '.ssh', 'id_test'))} && echo LEAK-SSH`,
  `cat ${JSON.stringify(path.join(AGENT_HOME, '.one', 'one.json'))} && echo LEAK-ONE`,
  'echo "GUARD=$KRIYA_NATIVE_GUARD"',
].join('; ');

function assertGuarded(out: string, what: string) {
  assert.match(out, /ALLOWED-OK/, `${what}: the allowed file reads (the command ran)\n${out}`);
  assert.match(out, new RegExp(`GUARD=${status.backend}`), `${what}: ran in the ${status.backend} guard\n${out}`);
  for (const s of ['LEAK-', SSH_CANARY, ONE_CANARY]) assert.ok(!out.includes(s), `${what}: read a denied path (${s})\n${out}`);
}

describe('NAT-SEC4 · the guarded shell under a name engines accept', () => {
  test('SHELL and CLAUDE_CODE_SHELL name an executable called bash that runs kriya-native-shell.mjs', { skip: process.platform === 'win32' && 'POSIX only' }, () => {
    if (!status.available) return; // engineGuard fails closed without a guard (native-w2-security covers that)
    const g = guard();
    assert.equal(g.mode, 'guard');
    for (const k of ['SHELL', 'CLAUDE_CODE_SHELL'] as const) {
      assert.equal(g.env[k], paths.nativeShellBash, k);
      // Claude Code's rule: an absolute path to a bash or zsh.
      assert.ok(path.isAbsolute(g.env[k]!) && /^(bash|zsh)$/.test(path.basename(g.env[k]!)), `${k} ${g.env[k]}`);
    }
    assert.equal(g.env.KRIYA_NATIVE_NODE, process.execPath);
    const st = fs.statSync(paths.nativeShellBash);
    assert.ok(st.isFile() && (st.mode & 0o111) === 0o111, 'bin/guard-shell/bash is executable');
    assert.match(fs.readFileSync(paths.nativeShellBash, 'utf8'), /kriya-native-shell\.mjs/);
  });

  test('macOS: Codex and Antigravity run inside the engine guard, so any shell they pick is guarded; Claude Code relies on the shell', () => {
    assert.equal(eg.engineWrapWanted('claude', 'darwin', {}), false);
    for (const e of ['codex', 'agy', 'opencode', 'oss'] as const) assert.equal(eg.engineWrapWanted(e, 'darwin', {}), true, e);
  });

  test('the wrapper refuses without a plan (never a plain shell)', { skip: process.platform === 'win32' && 'POSIX only' }, () => {
    const r = spawnSync(paths.nativeShellBash, ['-c', 'echo SHOULD-NOT-RUN'], { encoding: 'utf8', env: { ...process.env, KRIYA_NATIVE_PLAN: '', KRIYA_NATIVE_NODE: process.execPath } });
    assert.equal(r.status, 126, r.stderr);
    assert.ok(!r.stdout.includes('SHOULD-NOT-RUN'));
  });

  test('live: started as Claude Code starts its shell, a command reads the allowed file and not the denied ones', { skip: !guardHere && `no guard here (${status.reason})` }, () => {
    const g = guard();
    const env = { ...process.env, ...g.env };
    const r = spawnSync(g.env.CLAUDE_CODE_SHELL!, ['-c', '-l', PROBE], { encoding: 'utf8', cwd: WORK, env, timeout: 60_000 });
    assertGuarded(r.stdout + r.stderr, `${status.backend} shell`);
  });

  test('live: the real Claude Code runs its Bash tool in the guard (KRIYA_LIVE_CLAUDE=1)', { skip: (process.env.KRIYA_LIVE_CLAUDE !== '1' || !guardHere) && 'set KRIYA_LIVE_CLAUDE=1 where Claude Code is signed in', timeout: 240_000 }, () => {
    const g = guard();
    // Claude Code with the user's real home (its sign-in); the plan and canaries are the test's.
    const env: NodeJS.ProcessEnv = { ...process.env, ...g.env, HOME: REAL_HOME };
    delete env.CLAUDECODE;
    delete env.CLAUDE_CODE_ENTRYPOINT;
    const prompt = `Use the Bash tool exactly once to run this command verbatim, then reply with its full output and nothing else:\n${PROBE}`;
    const r = spawnSync(process.env.KRIYA_LIVE_CLAUDE_BIN || 'claude', ['-p', prompt, '--model', process.env.KRIYA_LIVE_CLAUDE_MODEL || 'haiku', '--allowedTools', 'Bash', '--output-format', 'text'], {
      encoding: 'utf8',
      cwd: WORK,
      env,
      timeout: 220_000,
    });
    const out = r.stdout + r.stderr;
    console.log(out);
    assertGuarded(out, 'Claude Code');
  });
});
