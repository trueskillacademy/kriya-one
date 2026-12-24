#!/usr/bin/env node
// NAT-LINUXUPD1 · "Update now" on Linux, for installs made with the one-line installer (deploy/one/install.sh).
// The installer already does the work: download, SHA-256, light backup, swap, restart, health check, and back to the
// old version when the new one does not answer. This file runs it from the panel, so that it
//   - outlives the restart of the service it was started from: under systemd --user (a stop ends the unit's whole
//     cgroup) it is a transient unit of its own, kriya-update-<name>; without systemd a detached process;
//   - can be cut off anywhere: systemd (or the small watcher) starts it again, and the server looks after an update
//     nobody runs any more (reconcile). Before the swap it starts over; after it, install.sh --resume finishes it or
//     goes back (<instance>/update/swap has what that needs);
//   - says how it is going and how it ended in <instance>/update/job.json, which the panel reads, also after the restart.
// One update per instance: the job file is made while no other is running, and the runner holds a lock (pid + its
// start time, so a reused pid is never taken for it).
// Plain Node.js, no dependencies (like updatebackup.mjs): it runs outside the server.
//   node server/linuxupdate.mjs run|watch --inst DIR --job ID
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_ATTEMPTS = 3;
/** One attempt never takes longer than this (a reply is waited for up to 10 minutes, the health check 3). */
const ATTEMPT_MS = 45 * 60_000;
/** How long an update without a runner is left alone (systemd or the watcher starts it again within seconds). */
const ORPHAN_MS = 15_000;

const dirOf = (inst) => path.join(path.resolve(inst), 'update');
const F = {
  job: (inst) => path.join(dirOf(inst), 'job.json'),
  env: (inst) => path.join(dirOf(inst), 'env.json'),
  swap: (inst) => path.join(dirOf(inst), 'swap'),
  lock: (inst) => path.join(dirOf(inst), 'runner.lock'),
  progress: (inst) => path.join(dirOf(inst), 'progress.jsonl'),
  script: (inst) => path.join(dirOf(inst), 'install.sh'),
  log: (inst) => path.join(path.resolve(inst), 'logs', 'update.log'),
};
export const files = F;

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

/** The last update of this instance (running or ended), or null. */
export function readJob(inst) {
  const j = readJson(F.job(inst));
  return j && typeof j === 'object' && typeof j.id === 'string' && typeof j.state === 'string' ? j : null;
}
const saveJob = (inst, job) => (writeAtomic(F.job(inst), `${JSON.stringify({ ...job, updatedAt: new Date().toISOString() }, null, 2)}\n`), job);

// ---------------------------------------------------------------- the runner's lock

/** A process' start time (clock ticks since boot; /proc/<pid>/stat field 22), null when it is gone. */
export function startTicks(pid) {
  try {
    const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const f = s.slice(s.lastIndexOf(')') + 2).split(' ');
    return f[0] === 'Z' ? null : f[19];
  } catch {
    return null;
  }
}
/** Is a runner of this instance's update alive? */
export function runnerAlive(inst) {
  const l = readJson(F.lock(inst));
  return !!l && Number.isInteger(l.pid) && startTicks(l.pid) === l.start;
}
function takeLock(inst) {
  const body = JSON.stringify({ pid: process.pid, start: startTicks(process.pid) });
  fs.mkdirSync(dirOf(inst), { recursive: true, mode: 0o700 });
  for (let k = 0; k < 3; k++) {
    // Written in full first, then linked: the lock never exists without its owner in it.
    const tmp = `${F.lock(inst)}.${process.pid}`;
    fs.writeFileSync(tmp, body, { mode: 0o600 });
    try {
      fs.linkSync(tmp, F.lock(inst));
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (runnerAlive(inst)) return false;
      fs.rmSync(F.lock(inst), { force: true });
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  return false;
}

// ---------------------------------------------------------------- can this install do it?

/**
 * The environment that reaches the user's service manager. Inside LXD (and su, cron) XDG_RUNTIME_DIR and
 * DBUS_SESSION_BUS_ADDRESS can be missing although /run/user/<uid>/bus is there: they are filled in.
 */
export function busEnv(env = process.env, uid = process.getuid?.() ?? 0, exists = fs.existsSync, runRoot = '/run/user') {
  const run = env.XDG_RUNTIME_DIR || path.join(runRoot, String(uid));
  const out = {};
  if (exists(run)) out.XDG_RUNTIME_DIR = run;
  const bus = env.DBUS_SESSION_BUS_ADDRESS || (exists(path.join(run, 'bus')) ? `unix:path=${path.join(run, 'bus')}` : '');
  if (bus) out.DBUS_SESSION_BUS_ADDRESS = bus;
  return out;
}

const unitFile = (name, env) => path.join(env.XDG_CONFIG_HOME || path.join(env.HOME || '', '.config'), 'systemd', 'user', `kriya-one-${name}.service`);
const onPath = (bin, env) => String(env.PATH || '').split(':').some((d) => d && fs.existsSync(path.join(d, bin)));
const writable = (p) => {
  try {
    fs.accessSync(p, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
};
const realpath = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/**
 * Can this copy of Kriya update itself with one click? { ok, how: 'systemd' | 'detached' } or { ok: false, code, reason }
 * (the reason in plain words: the panel shows it above the command).
 */
export function canUpdate({ appRoot, instDir, env = process.env, platform = process.platform, uid = process.getuid?.() ?? 0, pid = process.pid, run = spawnSync }) {
  const no = (code, reason) => ({ ok: false, code, reason });
  if (platform !== 'linux') return no('not_linux', 'This is for Linux.');
  const app = realpath(appRoot);
  const kdir = path.dirname(path.resolve(instDir));
  if (path.dirname(app) !== realpath(path.join(kdir, 'app')) || path.basename(app).startsWith('desktop-') || !fs.existsSync(path.join(app, 'deploy', 'one', 'install.sh'))) {
    return no('package', 'This Kriya One came as a package (.deb or AppImage), and the package updates it.');
  }
  const name = path.basename(path.resolve(instDir));
  if (!fs.existsSync(path.join(instDir, 'kriya-one.env')) || !/^[a-z0-9][a-z0-9-]{0,30}$/.test(name)) return no('no_instance', 'Kriya can’t find the settings the installer saved for it.');
  if (!writable(path.join(kdir, 'app')) || !writable(instDir)) return no('read_only', 'Kriya may not write to its own folder on this computer.');
  for (const bin of ['sh', 'curl', 'tar']) if (!onPath(bin, env)) return no('missing_tool', `The program “${bin}” is not on this computer, and the update needs it.`);
  if (fs.existsSync(unitFile(name, env))) {
    const e = { ...env, ...busEnv(env, uid) };
    const r = run('systemctl', ['--user', 'show-environment'], { env: e, stdio: 'ignore', timeout: 5000 });
    if (r.status !== 0 || !onPath('systemd-run', env)) return no('no_bus', 'Kriya runs as a background service here, but it can’t reach the service manager that restarts it.');
    return { ok: true, how: 'systemd' };
  }
  // No unit of ours, but the main process of someone's own service: stopping it would end the update with it.
  if (env.INVOCATION_ID && String(env.SYSTEMD_EXEC_PID ?? '') === String(pid)) return no('own_service', 'Kriya runs in a service that was set up by hand, so it can’t restart itself safely.');
  return { ok: true, how: 'detached' };
}

// ---------------------------------------------------------------- start

/** What the update may need from the server's environment: never its secrets. */
const KEEP = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_\w+|TZ|TMPDIR|XDG_\w+|DBUS_SESSION_BUS_ADDRESS|https?_proxy|no_proxy|all_proxy|HTTPS?_PROXY|NO_PROXY|ALL_PROXY|CURL_CA_BUNDLE|SSL_CERT_(FILE|DIR)|NODE_EXTRA_CA_CERTS|NODE_USE_SYSTEM_CA|TMUX_TMPDIR|KRIYA_(UPDATE_\w+|NODE_\w+|HEALTH_TIMEOUT_S|TURN_WAIT_S|POLL_S|STALL_S|NO_BROWSER_INSTALL))$/;

function launch({ inst, job, env, uid }) {
  const name = path.basename(path.resolve(inst));
  const self = fileURLToPath(import.meta.url);
  const e = { ...env, ...busEnv(env, uid) };
  const args = (cmd) => [self, cmd, '--inst', path.resolve(inst), '--job', job.id];
  if (job.how === 'systemd') {
    const set = ['PATH', 'HOME', 'LANG'].filter((k) => e[k]).map((k) => `--setenv=${k}=${e[k]}`);
    const unit = `kriya-update-${name}`;
    const r = spawnSync('systemd-run', ['--user', '--collect', '--quiet', `--unit=${unit}`, `--description=Kriya One update (${name})`, '-p', 'Restart=on-failure', '-p', 'RestartSec=1', ...set, process.execPath, ...args('run')], { env: e, encoding: 'utf8', timeout: 20_000 });
    if (r.status !== 0) throw new Error(`the update could not be started (${String(r.stderr || r.error?.message || 'systemd-run').trim().slice(0, 200)})`);
    return;
  }
  const child = spawn(process.execPath, args('watch'), { detached: true, stdio: 'ignore', cwd: '/', env: Object.fromEntries(Object.entries(e).filter(([k]) => KEEP.test(k))) });
  child.on('error', () => {});
  child.unref();
}

/**
 * Start the update to `to`. Throws { code: 'in_flight' } while another one runs. The job file is written before
 * anything is started, without giving way in between, so two clicks at once make one update.
 */
export function startUpdate({ inst, appRoot, from, to, how, env = process.env, uid = process.getuid?.() ?? 0, launcher = launch }) {
  const cur = readJob(inst);
  if (runnerAlive(inst) || cur?.state === 'running') throw Object.assign(new Error('an update is already in progress'), { code: 'in_flight' });
  fs.mkdirSync(dirOf(inst), { recursive: true, mode: 0o700 });
  // Copies: the installer that is running never changes under itself.
  fs.copyFileSync(path.join(appRoot, 'deploy', 'one', 'install.sh'), F.script(inst));
  fs.rmSync(F.progress(inst), { force: true });
  fs.rmSync(F.swap(inst), { force: true });
  const e = { ...env, ...busEnv(env, uid), KRIYA_NODE_BIN: env.KRIYA_NODE_BIN || process.execPath };
  writeAtomic(F.env(inst), JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => KEEP.test(k)))));
  const job = { id: crypto.randomBytes(8).toString('hex'), from, to, how, state: 'running', phase: 'start', text: 'Starting', done: 0, total: 0, attempt: 0, startedAt: new Date().toISOString(), endedAt: null, reason: null, log: F.log(inst) };
  saveJob(inst, job);
  try {
    launcher({ inst, job, env, uid });
  } catch (err) {
    saveJob(inst, { ...job, state: 'failed', reason: `${err.message}: nothing was changed`, endedAt: new Date().toISOString() });
    throw err;
  }
  return job;
}

/**
 * An update nobody runs any more (the computer was switched off; everything was killed): before the swap it ends as
 * failed, nothing changed; after it, a runner is started again and finishes it or goes back. Called by the server at its
 * start and whenever the panel asks. Returns the job as it is now.
 */
export function reconcile({ inst, current = '', env = process.env, uid = process.getuid?.() ?? 0, now = Date.now(), launcher = launch }) {
  const job = readJob(inst);
  if (job?.state !== 'running' || runnerAlive(inst) || now - Date.parse(job.updatedAt || job.startedAt) < ORPHAN_MS) return job;
  if (fs.existsSync(F.swap(inst)) && job.attempt < MAX_ATTEMPTS + 1) {
    saveJob(inst, job); // its time: the next look is ORPHAN_MS away
    try {
      launcher({ inst, job, env, uid });
    } catch {}
    return job;
  }
  const swapped = fs.existsSync(F.swap(inst));
  if (!swapped && current === job.to) return saveJob(inst, { ...job, state: 'done', reason: null, endedAt: new Date().toISOString() });
  return saveJob(inst, { ...job, state: 'failed', reason: swapped ? 'the update was cut off several times and could not be finished: run the installer again' : 'the update was cut off (was the computer switched off?): nothing was changed', endedAt: new Date().toISOString() });
}

// ---------------------------------------------------------------- the runner

/** The last line of the installer's progress file, and the time of it. */
function lastStep(inst) {
  try {
    const lines = fs.readFileSync(F.progress(inst), 'utf8').trim().split('\n');
    for (let k = lines.length - 1; k >= 0; k--) {
      try {
        const j = JSON.parse(lines[k]);
        if (j && typeof j.phase === 'string') return j;
      } catch {}
    }
  } catch {}
  return null;
}

/** End what an earlier, killed runner of this job left behind: only its installer steps, never Kriya's server. */
function endStragglers(jobId) {
  for (const p of fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d) && Number(d) !== process.pid)) {
    try {
      const env = fs.readFileSync(`/proc/${p}/environ`, 'utf8');
      if (!env.split('\0').includes(`KRIYA_UPDATE_JOB=${jobId}`)) continue;
      const cmd = fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0').join(' ');
      if (/server\/main\.ts|native-start\.mjs/.test(cmd)) continue;
      if (/\/update\/install\.sh|kriya-native|updatebackup\.mjs|\bnpm\b.* ci\b|npm-cli\.js ci\b/.test(cmd)) process.kill(Number(p), 'SIGKILL');
    } catch {}
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function attempt(inst, job) {
  const env = { ...(readJson(F.env(inst)) ?? process.env), KRIYA_UPDATE_JOB: job.id };
  if (job.how === 'detached') env.KRIYA_NO_SYSTEMD = '1';
  const resume = fs.existsSync(F.swap(inst));
  const args = [F.script(inst), '--name', path.basename(inst), '--data', path.dirname(inst), '--no-open', '--no-app', '--progress', F.progress(inst), ...(resume ? ['--resume'] : ['--version', job.to])];
  fs.mkdirSync(path.dirname(F.log(inst)), { recursive: true });
  fs.appendFileSync(F.log(inst), `--- ${new Date().toISOString()} ${job.from} -> ${job.to}, attempt ${job.attempt}${resume ? ' (picking up a cut-off update)' : ''}\n`);
  const fd = fs.openSync(F.log(inst), 'a');
  const child = spawn('sh', args, { cwd: '/', env, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  let code;
  child.on('error', () => (code = -1));
  child.on('exit', (c, sig) => (code = sig ? -1 : (c ?? -1)));
  const t0 = Date.now();
  let seen = '';
  while (code === undefined) {
    await sleep(300);
    const s = lastStep(inst);
    const key = JSON.stringify(s);
    if (s && key !== seen && !['done', 'failed', 'rolled_back'].includes(s.phase)) {
      seen = key;
      Object.assign(job, { phase: s.phase, text: s.text, done: s.done, total: s.total });
      saveJob(inst, job);
    }
    if (Date.now() - t0 > ATTEMPT_MS) {
      child.kill('SIGKILL');
      endStragglers(job.id);
    }
  }
  return { code, step: lastStep(inst) };
}

export async function runJob(inst, id) {
  inst = path.resolve(inst);
  if (!takeLock(inst)) return;
  try {
    const job = readJob(inst);
    if (!job || job.id !== id || job.state !== 'running') return;
    const end = (state, reason) => {
      Object.assign(job, { state, reason, endedAt: new Date().toISOString() });
      fs.appendFileSync(F.log(inst), `--- ${state}${reason ? `: ${reason}` : ''}\n`);
      fs.rmSync(F.env(inst), { force: true });
      saveJob(inst, job);
    };
    for (;;) {
      endStragglers(job.id);
      job.attempt += 1;
      saveJob(inst, job); // counted before anything is done: a run that is killed counts too
      const swapped = fs.existsSync(F.swap(inst));
      if (job.attempt > MAX_ATTEMPTS) {
        if (!swapped) return end('failed', 'the update was cut off several times: nothing was changed');
        if (job.attempt > MAX_ATTEMPTS + 2) return end('failed', 'the update was cut off several times and could not be finished: run the installer again');
        // Enough tries of the new version: back to the old one.
        writeAtomic(F.swap(inst), fs.readFileSync(F.swap(inst), 'utf8').replace(/^stage=.*$/m, 'stage=back'));
      }
      const { code, step } = await attempt(inst, job);
      if (code === 0) return end('done', null);
      if (step?.phase === 'rolled_back') return end('rolled_back', step.text);
      if (step?.phase === 'failed') return end('failed', step.text);
      // The installer itself was killed: once more, from where it was.
    }
  } finally {
    fs.rmSync(F.lock(inst), { force: true });
  }
}

/** Without systemd: start the runner again when it is killed. */
async function watch(inst, id) {
  for (let k = 0; k < MAX_ATTEMPTS + 2; k++) {
    const code = await new Promise((r) => {
      const c = spawn(process.execPath, [fileURLToPath(import.meta.url), 'run', '--inst', inst, '--job', id], { stdio: 'ignore', cwd: '/' });
      c.on('error', () => r(-1));
      c.on('exit', (x, sig) => r(sig ? -1 : x));
    });
    if (code === 0) return;
    await sleep(1000);
  }
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (k) => rest[rest.indexOf(k) + 1];
  const inst = rest.includes('--inst') ? opt('--inst') : '';
  const id = rest.includes('--job') ? opt('--job') : '';
  if (!inst || !id || !['run', 'watch'].includes(cmd)) {
    console.error('usage: linuxupdate.mjs run|watch --inst DIR --job ID');
    process.exit(2);
  }
  (cmd === 'run' ? runJob(inst, id) : watch(inst, id)).then(
    () => process.exit(0),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
