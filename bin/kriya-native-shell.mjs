#!/usr/bin/env node
// D13 · Native guarded shell wrapper (CLAUDE_CODE_SHELL in native mode).
// Reads KRIYA_NATIVE_PLAN (JSON written by server/session.ts inside the sticky conf/ dir) and executes the shell
// inside the active OS native guard: Linux Bubblewrap + seccomp + systemd user scope, macOS Seatbelt (sandbox-exec),
// or Windows kriya-win-guard.exe (Job Object + Restricted Token + key-file path guard).
// Never silently drops isolation: if the plan is missing or the guard binary fails to start, exits 126 with a clear error.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import {
  buildSeatbeltProfile,
  buildSeccompFilter,
  bwrapArgs,
  bwrapBin,
  openSeccompFd,
  removeSeatbeltProfileFile,
  sandboxExecBin,
  seatbeltArgs,
  systemdRunBin,
  systemdScopeArgs,
  winGuardArgs,
  winGuardBin,
  writeSeatbeltProfileFile,
} from '../server/nativeguard.ts';
import { onPath } from '../server/safeenv.ts';

const planPath = process.env.KRIYA_NATIVE_PLAN || '';
const shellArgs = process.argv.slice(2);

if (!planPath) {
  process.stderr.write('kriya-native-shell: KRIYA_NATIVE_PLAN is not set\n');
  process.exit(126);
}

let plan;
try {
  plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
} catch (e) {
  process.stderr.write(`kriya-native-shell: cannot read guard plan ${planPath}: ${e.message}\n`);
  process.exit(126);
}

const isWin = process.platform === 'win32' || plan.platform === 'win32';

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

if (plan.mode === 'unguarded') {
  const sh = isWin ? defaultWindowsShell(process.env) : '/bin/bash';
  const child = spawn(sh, shellArgs, { stdio: 'inherit', env: process.env });
  wireSignals(child);
  child.on('exit', (code, sig) => process.exit(code ?? (sig ? 128 : 0)));
  child.on('error', (e) => {
    process.stderr.write(`kriya-native-shell: ${e.message}\n`);
    process.exit(126);
  });
} else if (isWin) {
  const wg = winGuardBin(process.env);
  if (!wg) {
    process.stderr.write('kriya-native-shell: kriya-win-guard.exe not found (refusing unguarded fallback)\n');
    process.exit(126);
  }
  const sh = defaultWindowsShell(process.env);
  const args = winGuardArgs(plan, [sh, ...shellArgs], planPath);
  const env = { ...process.env, TMPDIR: plan.tmpDir, TMP: plan.tmpDir, TEMP: plan.tmpDir, KRIYA_NATIVE_GUARD: 'appcontainer' };
  const child = spawn(wg, args, { stdio: 'inherit', env });
  wireSignals(child);
  child.on('exit', (code, sig) => process.exit(code ?? (sig ? 128 : 0)));
  child.on('error', (e) => {
    process.stderr.write(`kriya-native-shell: ${e.message}\n`);
    process.exit(126);
  });
} else if (plan.backend === 'seatbelt' || plan.platform === 'darwin') {
  const sb = sandboxExecBin(process.env);
  if (!sb || !fs.existsSync(sb)) {
    process.stderr.write(`kriya-native-shell: sandbox-exec not found at ${sb || '/usr/bin/sandbox-exec'}\n`);
    process.exit(126);
  }
  const argv = ['/bin/bash', ...shellArgs];
  let resolvedTmpDir = plan.tmpDir;
  if (resolvedTmpDir) {
    try {
      resolvedTmpDir = fs.realpathSync(resolvedTmpDir);
    } catch {}
  }
  const env = { ...process.env, TMPDIR: resolvedTmpDir, TMP: resolvedTmpDir, KRIYA_NATIVE_GUARD: 'seatbelt' };
  const inline = process.env.KRIYA_NATIVE_SEATBELT_INLINE === '1';
  let profile;
  try {
    profile = buildSeatbeltProfile(plan);
  } catch (e) {
    process.stderr.write(`kriya-native-shell: cannot build Seatbelt profile: ${e.message}\n`);
    process.exit(126);
  }
  let profilePath;
  try {
    if (!inline) profilePath = writeSeatbeltProfileFile(profile);
  } catch (e) {
    process.stderr.write(`kriya-native-shell: cannot write Seatbelt profile: ${e.message}\n`);
    process.exit(126);
  }
  const args = seatbeltArgs(plan, argv, { inline, profilePath, profile });
  const cleanup = () => removeSeatbeltProfileFile(profilePath);
  const child = spawn(sb, args, { stdio: 'inherit', env });
  wireSignals(child);
  child.on('exit', (code, sig) => {
    cleanup();
    process.exit(code ?? (sig ? 128 : 0));
  });
  child.on('error', (e) => {
    cleanup();
    process.stderr.write(`kriya-native-shell: ${e.message}\n`);
    process.exit(126);
  });
} else if (plan.backend === 'bwrap' || plan.platform === 'linux') {
  const bw = bwrapBin(process.env);
  if (!bw) {
    process.stderr.write('kriya-native-shell: bwrap not found on PATH\n');
    process.exit(126);
  }
  const argv = ['/bin/bash', ...shellArgs];
  const env = { ...process.env, TMPDIR: plan.tmpDir, TMP: plan.tmpDir, KRIYA_NATIVE_GUARD: 'bwrap' };
  let seccompFd;
  const directBwrap = !plan.useScope && plan.seccomp;
  if (directBwrap) {
    const buf = buildSeccompFilter();
    if (buf) seccompFd = openSeccompFd(buf);
  }
  const bwArgs = bwrapArgs(plan, argv, seccompFd);
  let file = bw;
  let args = bwArgs;
  if (plan.useScope) {
    const sd = systemdRunBin(process.env);
    if (sd) {
      const unit = `kriya-nw-${String(plan.id || 'sh').replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 24)}-${process.pid}.scope`;
      file = sd;
      args = systemdScopeArgs(unit, plan.limits || { tasksMax: 4096, memoryMax: '' }, [bw, ...bwArgs]);
    }
  }
  const stdio = ['inherit', 'inherit', 'inherit'];
  if (seccompFd !== undefined) stdio[3] = seccompFd;
  const child = spawn(file, args, { stdio, env });
  if (seccompFd !== undefined) {
    try {
      fs.closeSync(seccompFd);
    } catch {}
  }
  wireSignals(child);
  child.on('exit', (code, sig) => process.exit(code ?? (sig ? 128 : 0)));
  child.on('error', (e) => {
    process.stderr.write(`kriya-native-shell: ${e.message}\n`);
    process.exit(126);
  });
} else {
  process.stderr.write(`kriya-native-shell: unsupported native guard backend "${plan.backend || plan.platform || 'unknown'}"\n`);
  process.exit(126);
}
