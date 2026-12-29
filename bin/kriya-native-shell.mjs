#!/usr/bin/env node
// D13 · Native guarded shell / engine wrapper.
//
//   As a shell (SHELL / CLAUDE_CODE_SHELL):  kriya-native-shell.mjs [bash args…]          plan: $KRIYA_NATIVE_PLAN
//   Around a whole engine (S2/S3):           kriya-native-shell.mjs --plan <file> --exec -- <argv…>
//   Around an engine turn script (tmux):     kriya-native-shell.mjs --plan <file> -c '<script>'
//
// The plan (JSON written by server/engineguard.ts in the session's conf/ dir) is executed inside the OS guard: Linux
// Bubblewrap + seccomp (+ systemd user scope), macOS Seatbelt (sandbox-exec), Windows kriya-win-guard.exe.
// Never silently drops isolation: a missing plan or guard binary exits 126 with a clear error.
//
// W2 security: S12 seccomp on FD 3 also under the systemd scope + bwrap --new-session for shells; S13 Kriya's tokens and
// the user's secrets scrubbed from a shell's environment; S14 writable caches in the worker's tmp; S15 process cap
// (RLIMIT_NPROC); S6 egress proxy env. A shell started from inside an engine's guard (KRIYA_NATIVE_GUARD_OUTER) nests
// a stricter bwrap on Linux; where sandboxes can't nest (Seatbelt, AppContainer) it runs in the engine's sandbox.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import {
  bashArgsWithoutUserStartFiles,
  buildSeatbeltProfile,
  buildSeccompFilter,
  bwrapArgs,
  bwrapBin,
  guardedEnv,
  nprocLimitFor,
  nprocWrap,
  openSeccompFd,
  removeSeatbeltProfileFile,
  sandboxExecBin,
  scrubGuardedEnv,
  seatbeltArgs,
  systemdRunBin,
  systemdScopeArgs,
  winGuardArgs,
  winGuardBin,
  winGuardIsolation,
  writeSeatbeltProfileFile,
} from '../server/nativeguard.ts';
import { onPath } from '../server/safeenv.ts';

function fail(msg) {
  process.stderr.write(`kriya-native-shell: ${msg}\n`);
  process.exit(126);
}

// ---------------------------------------------------------------- arguments
let argv = process.argv.slice(2);
let planPath = process.env.KRIYA_NATIVE_PLAN || '';
let execArgv = null;
if (argv[0] === '--plan') {
  planPath = argv[1] || '';
  argv = argv.slice(2);
}
if (argv[0] === '--exec') {
  execArgv = argv[1] === '--' ? argv.slice(2) : argv.slice(1);
  if (!execArgv.length) fail('--exec needs a command');
  argv = [];
}
const shellArgs = argv;

if (!planPath) fail('KRIYA_NATIVE_PLAN is not set');

let plan;
try {
  plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
} catch (e) {
  fail(`cannot read guard plan ${planPath}: ${e.message}`);
}

const isWin = process.platform === 'win32' || plan.platform === 'win32';
const role = plan.role || 'shell';
const outer = process.env.KRIYA_NATIVE_GUARD_OUTER || '';

// A wrapped engine that is not installed: 127 (sessionhost.ts maps it back to the engine's "not found" exit).
if (execArgv) {
  const b = execArgv[0];
  const found = /[\\/]/.test(b) ? fs.existsSync(b) : isWin ? ['', '.exe', '.cmd', '.bat'].some((x) => onPath(b + x, process.env.PATH)) : onPath(b, process.env.PATH);
  if (!found) {
    process.stderr.write(`kriya-native-shell: ${b}: command not found\n`);
    process.exit(127);
  }
}

function wireSignals(child) {
  const sigs = isWin ? ['SIGTERM', 'SIGINT'] : ['SIGTERM', 'SIGINT', 'SIGHUP'];
  for (const sig of sigs) {
    process.on(sig, () => {
      try {
        child.kill(sig);
      } catch {}
    });
  }
}

function defaultWindowsShell(env = process.env) {
  const gitBash = [
    env.KRIYA_WINDOWS_BASH,
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
    onPath('bash.exe', env.PATH),
  ].find((p) => p && fs.existsSync(p));
  if (gitBash) return gitBash;
  return env.ComSpec || 'C:\\Windows\\System32\\cmd.exe';
}

/** What runs inside the guard: the engine argv (.cmd shims through cmd.exe on Windows) or the shell. */
function innerArgv() {
  if (execArgv) {
    if (isWin && /\.(cmd|bat)$/i.test(execArgv[0])) {
      const q = (a) => (!a ? '""' : /[\s"&|<>^()%!]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);
      return [process.env.ComSpec || 'cmd.exe', '/d', '/s', '/c', execArgv.map(q).join(' ')];
    }
    return execArgv;
  }
  // MACGUARD1: on macOS a command's shell doesn't load ~/.profile and the like (the guard refuses them).
  if (role === 'shell' && plan.platform === 'darwin') return ['/bin/bash', ...bashArgsWithoutUserStartFiles(shellArgs)];
  return [isWin ? defaultWindowsShell(process.env) : '/bin/bash', ...shellArgs];
}

/** The child's env: guard env (S13 scrub for shells, S14 caches, S6 proxy) + the marker an inner shell looks for. */
function childEnv(backend, tmpDir = plan.tmpDir) {
  const env = guardedEnv(process.env, { ...plan, tmpDir });
  env.KRIYA_NATIVE_GUARD = backend;
  if (role === 'engine') env.KRIYA_NATIVE_GUARD_OUTER = backend;
  return env;
}

function run(file, args, env, stdio = 'inherit', onExit = () => {}) {
  const child = spawn(file, args, { stdio, env });
  wireSignals(child);
  child.on('exit', (code, sig) => {
    onExit();
    process.exit(code ?? (sig ? 128 : 0));
  });
  child.on('error', (e) => {
    onExit();
    fail(e.message);
  });
  return child;
}

/** Can a nested bwrap start here (inside the engine's bwrap)? */
function nestedBwrapWorks(bw) {
  const r = spawnSync(bw, ['--ro-bind', '/', '/', '--', '/bin/true'], { timeout: 5000, stdio: 'ignore' });
  return r.status === 0 && !r.error;
}

/** Can kriya-win-guard start an isolated shell from inside the engine's job (restricted token)? */
function nestedWinGuardIsolation() {
  const wg = winGuardBin(process.env);
  if (!wg) return '';
  const r = spawnSync(wg, ['--probe', '--isolation', 'appcontainer'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  try {
    const j = JSON.parse((r.stdout || '').trim());
    return j.jobObject && j.isolation && j.isolation !== 'none' ? j.isolation : '';
  } catch {
    return '';
  }
}

/** Nested sandbox possible here? Linux: a nested bwrap. Windows: a nested win-guard. macOS: Seatbelt can't nest. */
function canNest() {
  if (!outer) return true;
  if (isWin) return !!nestedWinGuardIsolation();
  if (plan.platform === 'darwin') return false;
  return nestedBwrapWorks(bwrapBin(process.env) || '/usr/bin/bwrap');
}

// ---------------------------------------------------------------- explicit opt-out
if (plan.mode === 'unguarded') {
  // KRIYA_NATIVE_GUARD=unguarded: no sandbox, but Kriya's own tokens still never reach a command (S13).
  const env = role === 'shell' ? scrubGuardedEnv(process.env, plan) : { ...process.env };
  run(innerArgv()[0], innerArgv().slice(1), env);
} else if (outer && role === 'shell' && !canNest()) {
  // Already inside the engine's sandbox, which can't nest here: run in it, with the shell's env scrub and caps.
  const a = innerArgv();
  const wrapped = isWin ? a : nprocWrap(a, nprocLimitFor(plan));
  run(wrapped[0], wrapped.slice(1), childEnv(outer));
} else if (isWin) {
  const wg = winGuardBin(process.env);
  if (!wg) fail('kriya-win-guard.exe not found (refusing unguarded fallback)');
  const args = winGuardArgs(plan, innerArgv(), planPath, winGuardIsolation(plan, process.env, outer ? { winIsolation: nestedWinGuardIsolation() } : undefined));
  run(wg, args, childEnv('appcontainer'));
} else if (plan.backend === 'seatbelt' || plan.platform === 'darwin') {
  const sb = sandboxExecBin(process.env);
  if (!sb || !fs.existsSync(sb)) fail(`sandbox-exec not found at ${sb || '/usr/bin/sandbox-exec'}`);
  let resolvedTmpDir = plan.tmpDir;
  if (resolvedTmpDir) {
    try {
      resolvedTmpDir = fs.realpathSync(resolvedTmpDir);
    } catch {}
  }
  const inline = process.env.KRIYA_NATIVE_SEATBELT_INLINE === '1';
  let profile;
  try {
    profile = buildSeatbeltProfile(plan);
  } catch (e) {
    fail(`cannot build Seatbelt profile: ${e.message}`);
  }
  let profilePath;
  try {
    if (!inline) profilePath = writeSeatbeltProfileFile(profile);
  } catch (e) {
    fail(`cannot write Seatbelt profile: ${e.message}`);
  }
  const args = seatbeltArgs(plan, nprocWrap(innerArgv(), nprocLimitFor(plan)), { inline, profilePath, profile });
  run(sb, args, childEnv('seatbelt', resolvedTmpDir), 'inherit', () => removeSeatbeltProfileFile(profilePath));
} else if (plan.backend === 'bwrap' || plan.platform === 'linux') {
  const bw = bwrapBin(process.env);
  if (!bw) fail('bwrap not found on PATH');
  // S12: the seccomp filter goes on FD 3 whether or not the systemd scope wraps bwrap (systemd-run --scope keeps FDs).
  let seccompFd;
  if (plan.seccomp) {
    const buf = buildSeccompFilter(process.arch, role === 'engine' ? 'engine' : 'shell');
    if (buf) seccompFd = openSeccompFd(buf);
  }
  const bwArgs = bwrapArgs(plan, nprocWrap(innerArgv(), nprocLimitFor(plan)), seccompFd !== undefined ? 3 : undefined);
  let file = bw;
  let args = bwArgs;
  // Inside an engine's guard there is no user bus for systemd-run: the engine's scope already caps the tree.
  if (plan.useScope && !outer) {
    const sd = systemdRunBin(process.env);
    if (sd) {
      const unit = `kriya-nw-${String(plan.id || 'sh').replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 24)}-${process.pid}.scope`;
      file = sd;
      args = systemdScopeArgs(unit, plan.limits || { tasksMax: 4096, memoryMax: '' }, [bw, ...bwArgs]);
    }
  }
  const stdio = ['inherit', 'inherit', 'inherit'];
  if (seccompFd !== undefined) stdio[3] = seccompFd;
  run(file, args, childEnv('bwrap'), stdio);
  if (seccompFd !== undefined) {
    try {
      fs.closeSync(seccompFd);
    } catch {}
  }
} else {
  fail(`unsupported native guard backend "${plan.backend || plan.platform || 'unknown'}"`);
}
