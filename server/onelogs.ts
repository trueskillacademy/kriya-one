// SET2 Settings → System & diagnostics (Advanced): the server's own console, and "Restart Kriya" anywhere.
// - Logs: GET /api/one/logs?lines=N (one.ts; the settings page only: its panel token). Kriya Native writes the
//   console to <instance>/logs/server.log and server.err.log (scripts/native-start.mjs, deploy/one/kriya-native.*):
//   their last lines. Elsewhere (the container, a terminal): this process's own console since it started, kept in a
//   ring in memory (capture(), called first thing by main.ts). Every line goes through the same redaction as the
//   workers' transcripts (secrets' values, keys, tokens) and the setup code is hidden.
// - Restart: the container's restart policy brings it back (SIGTERM, as before); Kriya Native under its service
//   manager (systemd Restart=on-failure, launchd KeepAlive) exits with 75 so it is started again; Kriya Native
//   started by hand gets a small detached relauncher that starts it again once this process has gone.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';
import { recordServerPid } from './nativepid.ts';
import { redactor } from './workertranscript.ts';

// ---------------------------------------------------------------- the console ring

const RING_MAX = 2000;
const ring: { at: number; stream: 'out' | 'err'; text: string }[] = [];
let partial = { out: '', err: '' };
let captured = false;
/** Keep this process's console (stdout, stderr) in memory too: the last 2000 lines. Idempotent. */
export function capture() {
  if (captured) return;
  captured = true;
  for (const stream of ['out', 'err'] as const) {
    const s = stream === 'out' ? process.stdout : process.stderr;
    const write = s.write.bind(s) as (...a: unknown[]) => boolean;
    (s as unknown as { write: (...a: unknown[]) => boolean }).write = (chunk: unknown, ...rest: unknown[]) => {
      try {
        const text = partial[stream] + (typeof chunk === 'string' ? chunk : Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
        const lines = text.split('\n');
        partial[stream] = (lines.pop() ?? '').slice(-8192);
        for (const l of lines) ring.push({ at: Date.now(), stream, text: l.slice(0, 4000) });
        if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX);
      } catch {
        // the console itself never fails over this
      }
      return write(chunk, ...rest);
    };
  }
}
export const _resetRing = () => ((ring.length = 0), (partial = { out: '', err: '' }));

// ---------------------------------------------------------------- reading them

/** Where Kriya Native keeps the logs: <instance>/logs, next to the agent folder (UPA_HOME = <instance>/agent). */
export const logsDir = () => process.env.KRIYA_LOGS_DIR?.trim() || process.env.KRIYA_LOG_DIR?.trim() || path.join(path.dirname(paths.home), 'logs');

/** The last `n` lines of a file, reading at most its last 512 KB. */
function tail(file: string, n: number): string[] | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 512 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    if (len < size) lines.shift(); // a cut first line
    if (lines.at(-1) === '') lines.pop();
    return lines.slice(-n);
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

const SETUP_CODE = /(setup code:?\s*)[\w-]{6,}/gi;
// The setup link Kriya prints (`…/setup?code=ABCD-EFGH`), and any other `?code=` / `&code=` (OAuth): same rule as
// one.ts scrubLogLine, so the setup code never shows in Settings → System → Logs (NAT-QA2).
const QUERY_CODE = /([?&]code=)[A-Za-z0-9._~%+-]+/gi;
/**
 * The console's last lines → { source: 'files' | 'memory', files?, lines: [{ stream, text }] }. `secrets`: values
 * never to show (the Secrets').
 */
export function readLogs(n: unknown, secrets: string[] = []) {
  const want = Math.max(1, Math.min(2000, Math.floor(Number(n)) || 200));
  const redact = redactor(secrets);
  const clean = (t: string) => redact(t).replace(SETUP_CODE, '$1[hidden]').replace(QUERY_CODE, '$1[hidden]');
  const dir = logsDir();
  const out = tail(path.join(dir, 'server.log'), want);
  const err = tail(path.join(dir, 'server.err.log'), want);
  if (out || err) {
    // Two files: the errors after the console (each in its order); the newest `want` lines of the two.
    const lines = [...(out ?? []).map((text) => ({ stream: 'out' as const, text: clean(text) })), ...(err ?? []).map((text) => ({ stream: 'err' as const, text: clean(text) }))];
    return { source: 'files' as const, files: [out ? 'server.log' : null, err ? 'server.err.log' : null].filter(Boolean), lines: lines.slice(-want), at: new Date().toISOString() };
  }
  return { source: 'memory' as const, lines: ring.slice(-want).map((l) => ({ stream: l.stream, text: clean(l.text) })), at: new Date().toISOString() };
}

// ---------------------------------------------------------------- restarting

export type RestartHow = 'supervisor' | 'relaunch';
/** How this Kriya comes back after a restart. */
export function restartHow(): RestartHow {
  // systemd sets INVOCATION_ID for a unit's processes; launchd names the job (in.getkriya.one.<name>).
  // KRIYA_WIN_SUPERVISED: deploy/one/kriya-native.ps1's supervisor loop (W1), which starts it again on exit 75.
  if (process.env.INVOCATION_ID || process.env.KRIYA_WIN_SUPERVISED === '1' || /^in\.getkriya\./.test(process.env.XPC_SERVICE_NAME ?? '')) return 'supervisor';
  return 'relaunch';
}

let exitCode = 0;
/** The code the process exits with on its next shutdown (main.ts): 75 asks the service manager to start it again. */
export const shutdownCode = () => exitCode;

/**
 * Restart this Kriya in a moment (after the answer is sent): `stop` is the normal shutdown (SIGTERM → main.ts).
 * Returns how it comes back.
 */
export function restartNow(how: RestartHow, why: string, stop = () => process.kill(process.pid, 'SIGTERM')) {
  console.log(`kriya-one: restarting ${why} (${how})`);
  if (how === 'supervisor') exitCode = 75;
  if (how === 'relaunch') relauncher();
  setTimeout(stop, 300).unref();
  return how;
}

/** A detached helper: waits for this process to end, then starts the server again the same way (its logs appended). */
function relauncher() {
  const dir = logsDir();
  const logs = fs.existsSync(dir) ? { out: path.join(dir, 'server.log'), err: path.join(dir, 'server.err.log') } : null;
  const script = `
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const [pid, logs, cwd, ...argv] = JSON.parse(process.argv[1]);
const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
const t0 = Date.now();
const go = () => {
  if (alive() && Date.now() - t0 < 30000) return setTimeout(go, 200);
  const io = logs ? ['ignore', fs.openSync(logs.out, 'a'), fs.openSync(logs.err, 'a')] : 'ignore';
  spawn(argv[0], argv.slice(1), { cwd, detached: true, stdio: io, env: process.env }).unref();
  process.exit(0);
};
setTimeout(go, 300);
`;
  const args = [process.pid, logs, process.cwd(), process.execPath, ...process.execArgv, ...process.argv.slice(1)];
  const helper = spawn(process.execPath, ['-e', script, JSON.stringify(args)], { detached: true, stdio: 'ignore', env: process.env, cwd: process.cwd() });
  helper.unref();
  // NAT-ORPHAN1: until the new server writes its own PID at boot, kriya-native.sh stop ends the helper instead.
  recordServerPid(helper.pid);
}
