// Kriya One Lab control sidecar · where the Lab lives, and the fence around what the sidecar may write or delete.
// The Lab is instance "lab" in ~/KriyaLab (REPORT nat-sim-vs-real-gaps §6.2); a person's Kriya One is instance
// "assistant" in ~/Kriya. The sidecar keeps its own files in ~/KriyaLab/lab-control (never inside the app's instance
// folder ~/KriyaLab/lab) and destructive tests use ~/KriyaLab/throwaway only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const LAB_INSTANCE = 'lab';
export const LAB_PORT = 8830;
export const RELEASE_INSTANCE = 'assistant';

const home = (env) => env.USERPROFILE || env.HOME || os.homedir();

/** The files of one Kriya instance ({ name, dataDir, port }): its folder, env file, sessions, logs, tmux socket. */
export function instancePaths({ name = LAB_INSTANCE, dataDir, port } = {}, env = process.env) {
  const base = path.resolve(dataDir || path.join(home(env), 'KriyaLab'));
  const instDir = path.join(base, name);
  const envFile = path.join(instDir, 'kriya-one.env');
  const saved = readEnvFile(envFile);
  const p = Number(port || saved.KRIYA_ONE_PORT || LAB_PORT);
  const agentHome = saved.UPA_HOME || path.join(instDir, 'agent');
  return {
    name,
    dataDir: base,
    instDir,
    envFile,
    appRoot: saved.KRIYA_APP_ROOT || '',
    port: p,
    base: `http://127.0.0.1:${p}`,
    agentHome,
    sessionsDir: path.join(agentHome, 'state', 'sessions'),
    oneDir: path.join(agentHome, '.one'),
    logsDir: path.join(instDir, 'logs'),
    tmuxSocket: `kriya-one-${name}`,
    signinSocket: `kriya-signin-kriya-one-${name}`,
  };
}

/** The Lab ({ ...instancePaths, controlDir, throwawayDir, fixturesDir }). KRIYA_LAB_DIR moves the whole Lab (tests). */
export function labPaths(env = process.env) {
  const dataDir = env.KRIYA_LAB_DIR ? path.resolve(env.KRIYA_LAB_DIR) : path.join(home(env), 'KriyaLab');
  const inst = instancePaths({ name: LAB_INSTANCE, dataDir }, env);
  return { ...inst, controlDir: path.join(dataDir, 'lab-control'), throwawayDir: path.join(dataDir, 'throwaway'), fixturesDir: path.join(dataDir, 'fixtures'), appsDir: path.join(dataDir, 'apps') };
}

/** KEY=VALUE lines (quotes stripped). */
export function readEnvFile(file) {
  const out = {};
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return out;
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i <= 0) continue;
    let v = line.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[line.slice(0, i).trim()] = v;
  }
  return out;
}

/** A person's real Kriya One: never written to, deleted from or stopped by the Lab. */
export function personalPaths(env = process.env) {
  const h = home(env);
  return [path.join(h, 'Kriya', RELEASE_INSTANCE), path.join(h, 'Kriya', 'shell-config.json'), path.join(h, 'Library', 'LaunchAgents', 'in.getkriya.one.assistant.plist'), '/Applications/Kriya One.app'];
}

const inside = (p, dir) => {
  const rel = path.relative(path.resolve(dir), path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * Throws unless `p` is inside one of `allowed` (default: the whole Lab data folder) and outside a person's install.
 * Every write, delete or kill target of the sidecar goes through this.
 */
export function assertLabPath(p, allowed = [labPaths().dataDir], env = process.env) {
  const abs = path.resolve(p);
  for (const own of personalPaths(env)) if (inside(abs, own) || inside(own, abs)) throw new Error(`refused: ${abs} is (or holds) a person's own Kriya One (${own})`);
  if (!allowed.some((d) => inside(abs, d))) throw new Error(`refused: ${abs} is outside the Lab (${allowed.join(', ')})`);
  return abs;
}

/** The env a desktop session gives a program it starts: no test harness variables leak into the Lab. */
export function cleanEnv(env = process.env, extra = {}) {
  const keep = /^(HOME|USER|LOGNAME|PATH|SHELL|LANG|LC_[A-Z]+|TERM|TMPDIR|TZ|XDG_RUNTIME_DIR|XDG_DATA_DIRS|XDG_CONFIG_DIRS|DBUS_SESSION_BUS_ADDRESS|DISPLAY|WAYLAND_DISPLAY|SystemRoot|SYSTEMROOT|windir|USERPROFILE|USERNAME|APPDATA|LOCALAPPDATA|ProgramData|ProgramFiles|ProgramFiles\(x86\)|ComSpec|PATHEXT|TEMP|TMP|HOMEDRIVE|HOMEPATH|COMPUTERNAME|SSH_AUTH_SOCK)$/;
  const out = {};
  for (const [k, v] of Object.entries(env)) if (keep.test(k) && v !== undefined) out[k] = v;
  return { ...out, ...extra };
}

export function writePrivate(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, text, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* windows */
  }
}
