import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import path from 'node:path';

// spawnSync with a time limit that holds on Windows. A program that waits for a drive which doesn't answer can't be ended
// there (PowerShell asks every drive when it starts), and spawnSync waits for its end although the time is over: the whole
// server stood still. So another Node.js starts it, and leaves it behind when the time is over.

const HELPER = `const q=JSON.parse(require('fs').readFileSync(0,'utf8'));let o='',e='';
const end=(r)=>{require('fs').writeFileSync(1,JSON.stringify({o,e,...r}));process.exit(0)};
const c=require('child_process').spawn(q.file,q.args,{windowsHide:true});
c.stdout.setEncoding('utf8').on('data',(d)=>o+=d);c.stderr.setEncoding('utf8').on('data',(d)=>e+=d);
c.on('error',(x)=>end({error:x.message}));c.on('close',(s)=>end({s}));
c.stdin.on('error',()=>{}).end(q.input);setTimeout(()=>{c.kill();end({late:true})},q.timeout)`;

const SILENT_MS = 10 * 60_000;
const silent = new Map<string, { until: number; waited: number }>();

export interface RunOptions {
  timeout: number;
  input?: string;
  env?: NodeJS.ProcessEnv;
}
export type Ran = Pick<SpawnSyncReturns<string>, 'status' | 'stdout' | 'stderr' | 'error'>;

/** What the helper wrote. Damaged: an error that quotes nothing of it, for the answer may be a key (JSON.parse's own message does). */
export function answerOf(text: string): Ran & { late?: boolean } {
  let a: { o?: unknown; e?: unknown; s?: number | null; error?: string; late?: boolean } | null = null;
  try {
    a = JSON.parse(text);
  } catch {}
  if (typeof a?.o !== 'string' || typeof a.e !== 'string') return { status: null, stdout: '', stderr: '', error: new Error('its answer arrived damaged') };
  return { status: a.s ?? null, stdout: a.o, stderr: a.e, error: a.error ? new Error(a.error) : undefined, late: a.late };
}

/** As spawnSync, but back in time whatever the program does. One that was late is not asked again for ten minutes, unless the call waits longer. */
export function runInTime(file: string, args: string[], o: RunOptions, now = Date.now()): Ran {
  const name = path.basename(file).toLowerCase();
  const late = (stdout = '', stderr = ''): Ran => ({ status: null, stdout, stderr, error: new Error(`${name} did not answer in time`) });
  const was = silent.get(name);
  if (was && was.until > now && was.waited >= o.timeout) return late();
  // Its own limit: for a helper that does not even start. It has nothing open on a drive, so Windows can end it.
  const r = spawnSync(process.execPath, ['-e', HELPER], { timeout: o.timeout + 10_000, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: o.env ?? process.env, input: JSON.stringify({ file, args, input: o.input ?? '', timeout: o.timeout }) });
  if (r.error || !r.stdout) return { status: null, stdout: '', stderr: r.stderr ?? '', error: r.error ?? new Error(`${name}: no answer`) };
  const { late: tooLate, ...a } = answerOf(r.stdout);
  if (!tooLate) return a;
  silent.set(name, { until: now + SILENT_MS, waited: o.timeout });
  console.error(`${name} did not answer in ${Math.round(o.timeout / 1000)} s: left behind (a drive of this computer may not answer)`);
  return late(a.stdout, a.stderr);
}

/** A program's answer: on Windows in time, whatever it does; elsewhere plain spawnSync, whose limit holds. */
export const runSync = (file: string, args: string[], o: RunOptions): Ran =>
  process.platform === 'win32' ? runInTime(file, args, o) : spawnSync(file, args, { encoding: 'utf8', windowsHide: true, env: process.env, ...o });
