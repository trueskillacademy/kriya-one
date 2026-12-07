// "/healthz stays under 200 ms while X" (0.4.14, docs/RESPONSIVE.md): a real server (node server/main.ts, Kriya One
// mode, no agents) in a temp folder, signed in as the owner, with a /healthz sampler every 50 ms and the server's own
// event-loop lag (from /healthz once it reports it). The approach of the 0.4.13 main-thread audit (its hz.mjs and
// lag.cjs probes), as a test. Each scenario writes its numbers to $KRIYA_RESP_OUT (a folder) when that is set.
import { type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { agentPorts, freePort, killTracked, spawnTracked, tmpDir } from '../harness.ts';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PASSWORD = 'responsive test pw';
export const TOKEN = 'resp-master-token-0000000000000000';

export type Server = {
  base: string;
  home: string;
  proc: ChildProcess;
  log: () => string;
  api: (method: string, p: string, body?: unknown, raw?: Buffer | null, headers?: Record<string, string>) => Promise<{ status: number; body: any; ms: number }>;
  verb: (name: string, args?: unknown) => Promise<{ status: number; body: any; ms: number }>;
  stop: (signal?: NodeJS.Signals) => Promise<void>;
  /** The panel's sign-in headers (after a first api() call). */
  authHeaders: () => Record<string, string>;
};

/** A Kriya One home whose first-run setup is done (password PASSWORD) and a master session with TOKEN. */
export function makeHome(prefix = 'kriya-resp-') {
  const home = tmpDir(prefix);
  const salt = crypto.randomBytes(16).toString('base64url');
  const hash = crypto.scryptSync(PASSWORD, salt, 32, { N: 16384, r: 8, p: 1 }).toString('base64url');
  fs.mkdirSync(path.join(home, '.one'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(home, '.one', 'one.json'), JSON.stringify({ version: 1, password: { scrypt: { salt, N: 16384, hash } }, cookieKey: crypto.randomBytes(32).toString('base64url'), name: 'Resp', setupDone: true, voice: { mode: 'browser' } }), { mode: 0o600 });
  fs.mkdirSync(path.join(home, 'state'), { recursive: true });
  fs.writeFileSync(path.join(home, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }), { mode: 0o600 });
  return home;
}

/** Start the server on `home` (makeHome) with `env` on top; resolves once it listens. */
// Every server a test file started is killed when the file ends, also when a test failed before its own stop().
const started = new Set<ChildProcess>();
after(async () => {
  for (const p of started) if (p.exitCode === null && !p.signalCode) await killTracked(p);
});

export async function startServer(home: string, env: Record<string, string> = {}): Promise<Server> {
  const port = await freePort(2);
  const e: Record<string, string> = { ...(process.env as Record<string, string>), KRIYA_MODE: 'one', UPA_HOME: home, ...agentPorts(port), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', KRIYA_ONE_CLI: '0', UPA_TMUX_SOCKET: `resp-${port}`, ...env };
  for (const k of ['UPA_SESSION_USER', 'UPA_LAUNCHPAD_URL', 'UPA_PASSWORD', 'KRIYA_ONE_CONTAINER']) delete e[k];
  let out = '';
  const proc = spawnTracked('node', [path.join(REPO, 'server', 'main.ts')], { env: e, stdio: ['ignore', 'pipe', 'pipe'], cwd: REPO });
  const add = (d: Buffer) => {
    out += String(d);
    if (out.length > 2_000_000) out = out.slice(-1_000_000);
  };
  proc.stdout!.on('data', add);
  proc.stderr!.on('data', add);
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`the server did not start:\n${out.slice(-3000)}`)), 60_000);
    proc.stdout!.on('data', () => out.includes('upa: http') && (clearTimeout(t), resolve()));
    proc.on('exit', (c) => (clearTimeout(t), reject(new Error(`server exited ${c}:\n${out.slice(-3000)}`))));
  });
  const base = `http://127.0.0.1:${port}`;
  let cookie = '';
  let panelToken = '';
  // (http.get, not fetch: fetch drops the Sec-Fetch-* headers the panel token is issued on.)
  const nav = (p: string) =>
    new Promise<string>((resolve, reject) => {
      http
        .get(base + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
          let d = '';
          r.setEncoding('utf8');
          r.on('data', (c) => (d += c));
          r.on('end', () => resolve(d));
        })
        .on('error', reject);
    });
  const login = async () => {
    const r = await fetch(base + '/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'same-origin', origin: base }, body: `password=${encodeURIComponent(PASSWORD)}`, redirect: 'manual' });
    cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
    panelToken = (await nav('/')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
    if (!cookie || !panelToken) throw new Error(`no sign-in (cookie ${!!cookie}, panel token ${!!panelToken})`);
  };
  const api: Server['api'] = async (method, p, body, raw, headers = {}) => {
    if (!cookie) await login();
    const h: Record<string, string> = { cookie, 'x-upa-panel': panelToken, origin: base, 'sec-fetch-site': 'same-origin', ...headers };
    if (raw) h['content-type'] = 'application/octet-stream';
    else if (body !== undefined) h['content-type'] = 'application/json';
    const t = performance.now();
    const r = await fetch(base + p, { method, headers: h, body: raw ? (raw as unknown as BodyInit) : body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(600_000) });
    const txt = await r.text();
    let b: any = txt;
    try {
      b = JSON.parse(txt);
    } catch {}
    return { status: r.status, body: b, ms: performance.now() - t };
  };
  const verb: Server['verb'] = async (name, args = {}) => {
    const t = performance.now();
    const r = await fetch(`${base}/api/agent/${name}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args), signal: AbortSignal.timeout(600_000) });
    const txt = await r.text();
    let b: any = txt;
    try {
      b = JSON.parse(txt);
    } catch {}
    return { status: r.status, body: b, ms: performance.now() - t };
  };
  const stop = async (signal: NodeJS.Signals = 'SIGTERM') => {
    if (proc.exitCode !== null || proc.signalCode) return;
    if (signal === 'SIGKILL') return killTracked(proc);
    const gone = new Promise<void>((r) => proc.once('exit', () => r()));
    proc.kill(signal);
    await Promise.race([gone, new Promise((r) => setTimeout(r, 15_000))]);
    await killTracked(proc);
  };
  started.add(proc);
  return { base, home, proc, log: () => out, api, verb, stop, authHeaders: () => ({ cookie, 'x-upa-panel': panelToken, origin: base, 'sec-fetch-site': 'same-origin' }) };
}

export type Sample = { at: number; ms: number; ok: boolean };
export type Summary = { n: number; p50: number; p99: number; max: number; over200: number; fails: number; serverLagMaxMs: number | null; serverLagP99Ms: number | null };

/** GET /healthz every `every` ms (at most 5 in flight) until stop(); then the latencies' summary. */
export function sampleHealth(base: string, every = 50) {
  const samples: Sample[] = [];
  const t0 = Date.now();
  let inflight = 0;
  let lagMax: number | null = null;
  let lagP99: number | null = null;
  const one = async () => {
    inflight++;
    const s = performance.now();
    let ok = false;
    try {
      const r = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(300_000) });
      const j: any = await r.json();
      ok = r.ok;
      if (j?.lag && typeof j.lag.maxMs === 'number') {
        lagMax = Math.max(lagMax ?? 0, j.lag.maxMs);
        lagP99 = Math.max(lagP99 ?? 0, j.lag.p99Ms ?? 0);
      }
    } catch {}
    samples.push({ at: Date.now() - t0, ms: performance.now() - s, ok });
    inflight--;
  };
  const iv = setInterval(() => inflight < 5 && void one(), every);
  return {
    samples,
    /** Lag from the server's own monitor counts from now (what /healthz said before is dropped). */
    resetLag() {
      lagMax = lagP99 = null;
    },
    async stop(): Promise<Summary> {
      clearInterval(iv);
      while (inflight) await new Promise((r) => setTimeout(r, 20));
      return summarize(samples, lagMax, lagP99);
    },
  };
}

export function summarize(samples: Sample[], lagMax: number | null = null, lagP99: number | null = null): Summary {
  const v = samples.map((s) => s.ms).sort((a, b) => a - b);
  const q = (p: number) => Math.round((v[Math.min(v.length - 1, Math.floor(p * v.length))] ?? 0) * 10) / 10;
  return { n: v.length, p50: q(0.5), p99: q(0.99), max: Math.round((v.at(-1) ?? 0) * 10) / 10, over200: v.filter((x) => x > 200).length, fails: samples.filter((s) => !s.ok).length, serverLagMaxMs: lagMax, serverLagP99Ms: lagP99 };
}

/** sampleHealth from a separate process (sampler.mjs), so a busy test process can't delay its samples (0.4.15). The
 *  same summary; resetLag is asynchronous here: await it before the work starts. */
export async function sampleHealthProcess(base: string, every = 50) {
  const proc = spawnTracked(process.execPath, [path.join(REPO, 'test', 'responsive', 'sampler.mjs'), base, String(every)], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const next = () =>
    new Promise<unknown>((resolve, reject) => {
      const onExit = (c: number | null) => reject(new Error(`the /healthz sampler exited (${c})`));
      proc.once('exit', onExit);
      proc.once('message', (m) => (proc.off('exit', onExit), resolve(m)));
    });
  if ((await next()) !== 'ready') throw new Error('the /healthz sampler did not start');
  const ask = (m: string) => new Promise<void>((resolve, reject) => proc.send(m, (e) => (e ? reject(e) : resolve())));
  return {
    pid: proc.pid!,
    /** Lag from the server's own monitor counts from now (what /healthz said before is dropped). */
    resetLag: () => ask('resetLag'),
    async stop(): Promise<Summary> {
      const got = next();
      await ask('stop');
      const r = (await got) as { samples: Sample[]; lagMax: number | null; lagP99: number | null };
      return summarize(r.samples, r.lagMax, r.lagP99);
    },
  };
}

/** Wait for fn() to give a truthy value (polling every `every` ms), up to `ms`. */
export async function until<T>(what: string, fn: () => Promise<T> | T, ms = 600_000, every = 250): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, every));
  }
}

/** Record a scenario's numbers ($KRIYA_RESP_OUT/<name>.json) for the report and trend charts. */
export function record(name: string, data: unknown) {
  const dir = process.env.KRIYA_RESP_OUT;
  console.log(`[responsive] ${name} ${JSON.stringify(data)}`);
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ name, at: new Date().toISOString(), ...(data as object) }, null, 1));
}

/** n markdown files (~4.7 KB, 3 chunks each, as the audit's gen.mjs) under root/d<i%100>/e<…>/f<i>.md. */
export function genTree(root: string, n: number, from = 0) {
  const words = 'alpha beta gamma delta kriya index search purge loop event main thread worker sqlite chunk vector'.split(' ');
  const out: { path: string; size: number; mtime: number; text: string }[] = [];
  for (let i = from; i < from + n; i++) {
    const d = path.join(root, `d${i % 100}`, `e${Math.floor(i / 100) % 50}`);
    fs.mkdirSync(d, { recursive: true });
    let t = `# file ${i}\n`;
    for (let l = 0; l < 40; l++) t += Array.from({ length: 12 }, (_, k) => words[(i * 7 + l * 3 + k) % words.length]).join(' ') + ` ${i}-${l}\n`;
    const f = path.join(d, `f${i}.md`);
    fs.writeFileSync(f, t);
    const st = fs.statSync(f);
    out.push({ path: f, size: st.size, mtime: st.mtimeMs, text: t });
  }
  return out;
}

/** The server's RSS in MB (Linux /proc). */
export function rssMb(pid: number) {
  try {
    const m = fs.readFileSync(`/proc/${pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/);
    return m ? Math.round(Number(m[1]) / 1024) : null;
  } catch {
    return null;
  }
}

/** The files a process (and its children) have open whose path ends in `suffix`. */
export function openFiles(pid: number, suffix: string): string[] {
  const pids = [pid];
  try {
    for (const c of fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(/\s+/).filter(Boolean)) pids.push(Number(c));
  } catch {}
  const out: string[] = [];
  for (const p of pids) {
    let fds: string[] = [];
    try {
      fds = fs.readdirSync(`/proc/${p}/fd`);
    } catch {
      continue;
    }
    for (const fd of fds) {
      try {
        const l = fs.readlinkSync(`/proc/${p}/fd/${fd}`);
        if (l.endsWith(suffix)) out.push(`${p}:${l}`);
      } catch {}
    }
  }
  return out;
}
