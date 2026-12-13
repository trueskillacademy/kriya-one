// Kriya One Lab control sidecar · the guard a session really runs under, from the outside: its plan files
// (conf/native-guard.json, conf/native-guard-engine.json written by server/engineguard.ts), the env of its tmux pane
// process (names + sha256[:8]), its argv; and an engine's sign-in question asked INSIDE that plan with that env
// (node bin/kriya-native-shell.mjs --plan <engine plan> --exec -- <cli>), exactly the master's own prefix.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { procArgv, procEnv, processes, tmuxInfo, tree } from './osinfo.mjs';
import { envDigest, hash8, redactText } from './redact.mjs';

const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};

/** The sign-in question per engine, and how to read its answer (server/enginelogin.ts, engineregistry.ts). */
export const PROBES = {
  // the JSON answers either way (signed out: {"loggedIn": false} with exit 1), as engineregistry.ts claudeAccount reads it
  claude: {
    args: ['auth', 'status', '--json'],
    read: (code, out) => {
      try {
        const j = JSON.parse(out.slice(out.indexOf('{')));
        if (typeof j.loggedIn === 'boolean') return j.loggedIn;
      } catch {
        /* not JSON */
      }
      return /not logged in|not signed in/i.test(out) ? false : null;
    },
  },
  codex: { args: ['login', 'status'], read: (code, out) => (code === 0 && /logged in/i.test(out) ? true : /not logged in|not signed in/i.test(out) || code === 1 ? false : null) },
  agy: {
    args: ['models'],
    read: (code, out) => (code === 0 ? true : code === 127 || /sign in|not signed in|not logged in|authentication required|command not found|No such file/i.test(out) ? false : null),
  },
};

const CLI = { claude: 'claude', codex: 'codex', agy: 'agy' };

/** The plan of a session (shape kept small: what decides access). */
export function planSummary(plan) {
  if (!plan) return null;
  return {
    backend: plan.backend ?? plan.kind ?? null,
    role: plan.role ?? null,
    keychain: !!plan.keychain,
    allowSecrets: [...(plan.allowSecrets ?? [])].map((p) => p.replace(os.homedir(), '~')).sort(),
    rw: (plan.rw ?? []).length,
    ro: (plan.ro ?? []).length,
    network: plan.network ?? null,
  };
}

/** Everything about one session's guard: { session, dir, shellPlan, enginePlan, pane, env (names+hash), argv }. */
export function sessionGuard(inst, session = 'master') {
  const dir = path.join(inst.sessionsDir, session);
  const shellPlan = readJson(path.join(dir, 'conf', 'native-guard.json'));
  const enginePlan = readJson(path.join(dir, 'conf', 'native-guard-engine.json'));
  const tm = tmuxInfo(inst.tmuxSocket);
  const pane = tm.sessions.find((s) => s.name === `upa-${session}`) ?? null;
  const list = processes();
  const kids = pane ? tree(pane.panePid, list) : [];
  const harness = kids.find((p) => /^(claude|codex|agy|node)$/.test(p.comm) && p.pid !== pane?.panePid) ?? null;
  const envPid = harness?.pid ?? pane?.panePid ?? null;
  return {
    session,
    dir,
    shellPlan,
    enginePlan,
    pane,
    envPid,
    env: envPid ? procEnv(envPid) : null,
    argv: pane ? procArgv(pane.panePid) : null,
    harnessArgv: harness ? procArgv(harness.pid) : null,
    processTree: kids.map((p) => ({ pid: p.pid, ppid: p.ppid, comm: p.comm })),
    tmux: { socket: tm.socket, running: tm.running, serverPid: tm.serverPid ?? null, serverCwd: tm.serverCwd ?? null },
  };
}

/** The agy probe's own plan (server/agy.ts agyProbe writes it under sessions/.agy-probe). */
export function agyProbePlan(inst) {
  return readJson(path.join(inst.sessionsDir, '.agy-probe', 'conf', 'native-guard-engine.json'));
}

const which = (bin, env) => {
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'sh', process.platform === 'win32' ? [bin] : ['-c', `command -v ${bin}`], { encoding: 'utf8', env });
  return r.status === 0 ? r.stdout.trim().split(/\r?\n/)[0] : null;
};

/**
 * `engine`'s sign-in question inside the session's own engine plan, with that session's env and cwd. When the session
 * has no engine plan (unguarded, or macOS Claude Code, which runs unwrapped: engineguard.ts engineWrapWanted), the
 * CLI runs with the session env only and `plan` is null.
 */
export function statusInSessionGuard(inst, engine, { session = 'master', appRoot = inst.appRoot, node = process.execPath } = {}) {
  const probe = PROBES[engine];
  if (!probe) throw new Error(`no probe for ${engine}`);
  const g = sessionGuard(inst, session);
  const rawEnv = g.envPid ? procEnv(g.envPid, { raw: true }) : null;
  const env = rawEnv ?? { HOME: os.homedir(), PATH: process.env.PATH };
  const bin = which(CLI[engine], env) || CLI[engine];
  const planFile = path.join(g.dir, 'conf', 'native-guard-engine.json');
  const shell = path.join(appRoot || '', 'bin', 'kriya-native-shell.mjs');
  const wrapped = !!g.enginePlan && fs.existsSync(shell);
  const argv = wrapped ? [node, shell, '--plan', planFile, '--exec', '--', bin, ...probe.args] : [bin, ...probe.args];
  const cwd = g.pane?.paneCwd && fs.existsSync(g.pane.paneCwd) ? g.pane.paneCwd : os.homedir();
  const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', env, cwd, timeout: 60_000 });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  return {
    engine,
    session,
    wrapped,
    plan: planSummary(g.enginePlan),
    planEngine: g.enginePlan?.id ?? null,
    homeHash: env.HOME ? hash8(env.HOME) : null,
    exit: r.status,
    signedIn: probe.read(r.status ?? -1, out),
    said: redactText(out.split('\n').find((l) => l.trim()) ?? '').slice(0, 160),
    envNames: Object.keys(env).sort(),
  };
}

/** `engine`'s sign-in question as a person's terminal asks it: their HOME, the CLI's default store, no guard. */
export function statusOutside(engine, { home = os.homedir(), extraEnv = {} } = {}) {
  const probe = PROBES[engine];
  const env = { HOME: home, PATH: process.env.PATH, ...(process.platform === 'win32' ? { USERPROFILE: home, SystemRoot: process.env.SystemRoot } : {}), ...extraEnv };
  const bin = which(CLI[engine], env) || CLI[engine];
  const r = spawnSync(bin, probe.args, { encoding: 'utf8', env, cwd: home, timeout: 60_000 });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  return { engine, exit: r.status, signedIn: probe.read(r.status ?? -1, out), said: redactText(out.split('\n').find((l) => l.trim()) ?? '').slice(0, 160) };
}

/**
 * RE-00: one instance's guard, env, HOME layout and harness argv in a form two instances can be compared in: the
 * instance's own name, folder, ports and socket replaced by placeholders, env values hashed after that replacement.
 */
export function paritySnapshot(inst, session = 'master') {
  const g = sessionGuard(inst, session);
  const raw = g.envPid ? procEnv(g.envPid, { raw: true }) : null;
  // the app root as this instance's own env names it first (the panel's appRoot may be another spelling of it)
  const subs = [
    [raw?.KRIYA_APP_ROOT || '\u0000', '<APP>'],
    [inst.instDir, '<INST>'],
    [inst.dataDir, '<DATA>'],
    [inst.appRoot || '\u0000', '<APP>'],
    [inst.tmuxSocket, '<SOCKET>'],
    [String(inst.port + 100), '<CANVAS_PORT>'],
    [String(inst.port), '<PORT>'],
    [`in.getkriya.one.${inst.name}`, 'in.getkriya.one.<NAME>'],
  ];
  const norm = (v) => {
    let s = typeof v === 'string' ? v : JSON.stringify(v);
    for (const [a, b] of subs) if (a) s = s.split(a).join(b);
    return s
      .replace(new RegExp(`\\b${inst.name}\\b`, 'g'), '<NAME>')
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<UUID>'); // session ids: new per session
  };
  // values that differ between any two sessions by design: compared as present / absent, not by value
  const perSession = (k, v) => {
    if (/(TOKEN|SECRET|PASSWORD|_KEY)$/.test(k)) return v ? '<SECRET>' : '';
    if (k === 'TMUX') return norm(v).replace(/,\d+,\d+$/, ',<PID>,<N>');
    if (k === 'TMUX_PANE') return '%<N>';
    return norm(v);
  };
  const normPlan = (p) => (p ? JSON.parse(norm(p)) : null);
  const env = {};
  for (const [k, v] of Object.entries(raw ?? {})) env[k] = hash8(perSession(k, v));
  const home = raw?.HOME ?? null;
  let homeLayout = null;
  try {
    homeLayout = home ? fs.readdirSync(home).filter((n) => !n.startsWith('.cache')).sort() : null;
  } catch {
    homeLayout = null;
  }
  return {
    instance: inst.name,
    shellPlan: normPlan(g.shellPlan),
    enginePlan: normPlan(g.enginePlan),
    env,
    envNames: Object.keys(raw ?? {}).sort(),
    home: home ? norm(home) : null,
    homeLayout,
    paneArgv: g.argv ? g.argv.map(norm) : null,
    harnessArgv: g.harnessArgv ? g.harnessArgv.map(norm) : null,
    tmux: { running: g.tmux.running },
  };
}

/** The differences between two parity snapshots: [{ path, a, b }]. */
export function diffSnapshots(a, b, at = '') {
  const out = [];
  const isObj = (x) => x && typeof x === 'object';
  if (isObj(a) && isObj(b) && Array.isArray(a) === Array.isArray(b)) {
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])]) out.push(...diffSnapshots(a[k], b[k], at ? `${at}.${k}` : k));
    return out;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ path: at, a: a === undefined ? '(absent)' : a, b: b === undefined ? '(absent)' : b });
  return out;
}

export { envDigest };
