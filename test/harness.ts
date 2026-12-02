// Helpers that keep a test file parallel-safe (see CONTRIBUTING.md, "Parallel-safe tests"): scripts/test.mjs runs
// many files at once, and two checkouts may run the suite at the same moment.
//   freePort(n)        n consecutive free ports, reserved for this process across every test run on the machine
//   tmpDir(prefix)     a fresh folder under this file's own temp root, removed when the process exits
//   spawnTracked(...)  spawn() in its own process group, killed (group and all) when the process exits
//   killTracked(c)     kill one such child's group now and wait for it
//   killPidFile(f)     kill a detached helper someone else started (its pid in a file: a number, or JSON with .pid)
//   agentPorts(port)   UPA_PORT and UPA_CANVAS_PORT for an agent server's env, from the first of freePort(2)
//   watchPanel(ctx)    then panelLive(page): the panel's event stream is open; toasts(page): every toast it showed
// The runner also gives each file its own TMPDIR and kills whatever the file leaves behind, but a file
// that cleans up after itself is the rule; that sweep is the net.
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

// ---------------------------------------------------------------- ports

// Below Linux's ephemeral range (32768+), so a listen(0) or an outgoing connection elsewhere never takes one of
// ours, and clear of the ports a real install uses (7800-8849, 17800-18849, 28800+).
const LO = 20000;
const HI = 32000;
// Shared by every run on the machine on purpose: one file per reserved port, holding the pid that reserved it.
const LOCKS = process.env.KRIYA_TEST_PORTS_DIR || path.join('/tmp', `kriya-test-ports-${process.getuid?.() ?? 0}`);
const held = new Set<string>();

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e.code === 'EPERM';
  }
};

// 0.0.0.0 also fails when something has the port on 127.0.0.1 only.
const bindable = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen({ port, host: '0.0.0.0', exclusive: true }, () => s.close(() => resolve(true)));
  });

function lock(port: number | string): boolean {
  const f = path.join(LOCKS, String(port));
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(f, String(process.pid), { flag: 'wx' });
      held.add(f);
      return true;
    } catch (e: any) {
      if (e.code !== 'EEXIST') throw e;
      // A lock whose owner is gone (killed before its exit hook ran) is free again.
      // (An empty one is being written right now.)
      let owner = 0;
      try {
        owner = Number(fs.readFileSync(f, 'utf8') || 0);
        if (!owner && Date.now() - fs.statSync(f).mtimeMs < 10_000) return false;
      } catch {
        continue; // its owner just let it go
      }
      if (owner && alive(owner)) return false;
      fs.rmSync(f, { force: true });
    }
  }
  return false;
}

function unlock(port: number | string) {
  const f = path.join(LOCKS, String(port));
  fs.rmSync(f, { force: true });
  held.delete(f);
}

/**
 * The first of `n` consecutive free ports (default 1), reserved until this process exits: no other test, in this run
 * or another one on the machine, gets them. Pass the port to whatever the test starts (UPA_PORT, LP_PORT, …).
 */
export async function freePort(n = 1): Promise<number> {
  fs.mkdirSync(LOCKS, { recursive: true });
  for (let i = 0; i < 200; i++) {
    const p = LO + Math.floor(Math.random() * (HI - LO - n));
    const got: number[] = [];
    for (let k = 0; k < n && lock(p + k); k++) got.push(p + k);
    if (got.length === n && (await Promise.all(got.map(bindable))).every(Boolean)) return p;
    got.forEach(unlock);
  }
  throw new Error(`no ${n} free consecutive ports in ${LO}-${HI}`);
}

/**
 * The two ports an agent server (server/main.ts) listens on, for its env: the panel on `port`, its canvas origin on
 * the next one. `port` is the first of `await freePort(2)`. Without UPA_CANVAS_PORT the server puts the canvas origin
 * on UPA_PORT + 100, a port nobody reserved: another file's server may hold it (the canvas origin is then off for
 * this server: its frames stay empty), or this server takes the port another file was just given (that file's server
 * then dies with EADDRINUSE). test/parallel-safe.test.ts refuses a UPA_PORT without it.
 */
export const agentPorts = (port: number) => ({ UPA_PORT: String(port), UPA_CANVAS_PORT: String(port + 1) });

/**
 * A port for the Kriya One installer (install.sh / install.ps1 --port): it checks that port and port + 100 (the canvas)
 * are free, so all three are reserved here: the panel's, the next one (a server's own canvas, agentPorts) and port + 100.
 * With freePort(2) alone, another file now and then held port + 100 and the installer stopped ("port … is taken").
 */
export async function installerPort(): Promise<number> {
  for (let i = 0; i < 200; i++) {
    const p = await freePort(2);
    if (lock(p + 100) && (await bindable(p + 100))) return p;
    unlock(p + 100);
    unlock(p);
    unlock(p + 1);
  }
  throw new Error('no free installer port (port, port + 1 and port + 100)');
}

/**
 * One holder at a time, machine-wide, for a test that uses something fixed outside the reserved ports (the installer's
 * own default port 8810 and the pairs after it): waits until no other process holds `name`, then holds it until the
 * returned release() (or this process's exit). A holder that died lets go (as the port locks).
 */
export async function machineLock(name: string, waitMs = 300_000): Promise<() => void> {
  fs.mkdirSync(LOCKS, { recursive: true });
  const key = `lock-${name.replace(/[^\w.-]/g, '_')}`;
  const end = Date.now() + waitMs;
  while (!lock(key)) {
    if (Date.now() > end) throw new Error(`waited ${Math.round(waitMs / 1000)} s for the machine lock ${name}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  return () => unlock(key);
}

/** `n` reserved ports as LP_AGENT_PORTS wants them: "first-last". */
export async function freePortRange(n: number): Promise<string> {
  const p = await freePort(n);
  return `${p}-${p + n - 1}`;
}

// ---------------------------------------------------------------- temp folders

const dirs: string[] = [];

/** A new folder (os.tmpdir(), which the runner points at this file's own folder), removed at exit unless KRIYA_TEST_KEEP=1. */
export function tmpDir(prefix = 'kriya-test-'): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
}

// ---------------------------------------------------------------- child processes

const children = new Set<ChildProcess>();

/** spawn() in a new process group, so killTracked (or this process exiting) takes its whole tree down. */
export function spawnTracked(cmd: string, args: readonly string[], opts: SpawnOptions = {}): ChildProcess {
  const c = spawn(cmd, args, { ...opts, detached: true });
  children.add(c);
  c.once('exit', () => children.delete(c));
  return c;
}

function killGroup(c: ChildProcess, sig: NodeJS.Signals) {
  if (!c.pid) return;
  try {
    process.kill(-c.pid, sig);
  } catch {
    try {
      c.kill(sig);
    } catch {
      /* gone */
    }
  }
}

/** SIGTERM the child's group, SIGKILL it after `graceMs`, and resolve once the child has exited. */
export async function killTracked(c: ChildProcess | undefined, graceMs = 3000): Promise<void> {
  if (!c) return;
  const done = c.exitCode !== null || c.signalCode !== null;
  const exited = done ? Promise.resolve() : new Promise<void>((r) => c.once('exit', () => r()));
  killGroup(c, 'SIGTERM');
  const t = setTimeout(() => killGroup(c, 'SIGKILL'), graceMs);
  await exited;
  clearTimeout(t);
  killGroup(c, 'SIGKILL'); // the rest of its group, if the leader went first
  children.delete(c);
}

/**
 * Kill the process (and its process group, when it leads one) whose pid is in `file`: a daemon the code under test
 * started detached on purpose, like the web-browser tool's Chromium (state/engine.json) and guard (state/guard.pid).
 */
export function killPidFile(file: string): void {
  let pid = 0;
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    pid = raw.startsWith('{') ? Number(JSON.parse(raw).pid) : Number(raw);
  } catch {
    return;
  }
  if (!Number.isInteger(pid) || pid <= 1) return;
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, 'SIGKILL');
    } catch {
      /* not a group leader, or gone */
    }
  }
}

// ---------------------------------------------------------------- exit

process.once('exit', () => {
  for (const c of children) killGroup(c, 'SIGKILL');
  for (const f of held) fs.rmSync(f, { force: true });
  // A child that is still dying may write into its folder while it goes (ENOTEMPTY): then the folder is left to the
  // runner, which removes this file's whole temp root once everything the file started is dead. (This is why a test
  // does not remove its server's home in an after() hook: server.kill() only asks.)
  if (process.env.KRIYA_TEST_KEEP !== '1')
    for (const d of dirs) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        /* still written to */
      }
    }
});
// Without these an interrupted file (the runner's timeout sends SIGTERM) would skip the exit hook above.
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
  process.once(sig, () => process.exit(128 + (os.constants.signals[sig] ?? 15)));
}

/**
 * A panel token from the agent server at `base` (server/panelauth.ts), as the panel page gets it when the browser
 * navigates to it: send it as x-upa-panel to decide approvals or post spoken messages the way the panel does.
 */
export async function panelToken(base: string, cookie = ''): Promise<string> {
  const http = await import('node:http');
  const html = await new Promise<string>((resolve, reject) =>
    http
      .get(`${base}/`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
        let s = '';
        r.setEncoding('utf8');
        r.on('data', (c) => (s += c));
        r.on('end', () => resolve(s));
      })
      .on('error', reject),
  );
  const t = html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1];
  if (!t) throw new Error(`no panel token from ${base}/ (signed in?)`);
  return t;
}

/**
 * A canvas frame's URL without its canvas origin and token (http://<host>:<canvas port>/_c/<token>/…,
 * server/canvasorigin.ts): the item's own URL, as /api/canvas/<id> gives it. Canvas pages run on another origin, so
 * tests reach into them with Playwright's frames (inFrame), not contentWindow.
 */
export const untokened = (u: string | null | undefined) => (u == null ? null : u.replace(/^(?:https?:\/\/[^/]+)?\/_c\/[\w-]{32}(?=\/)/, ''));

/** The Playwright frame of the panel's canvas iframe (selector: iframe.frame), for evaluate() inside the page. */
export async function inFrame(page: { locator(s: string): { elementHandle(): Promise<any> } }, selector = 'iframe.frame'): Promise<import('playwright-core').Frame> {
  const f = await (await page.locator(selector).elementHandle())?.contentFrame();
  if (!f) throw new Error(`no frame for ${selector}`);
  return f;
}

// ---------------------------------------------------------------- the panel, watched

type Watched = { addInitScript(fn: () => void): Promise<unknown> };
type Evaluating = Pick<import('playwright-core').Page, 'evaluate' | 'waitForFunction'>;

/**
 * Before any page of `target` (a browser context or a page) loads: count the event streams the panel opens and keep
 * every toast it shows, for panelLive() and toasts().
 */
export async function watchPanel(target: Watched): Promise<void> {
  await target.addInitScript(() => {
    if (window.top !== window) return; // canvas frames are not the panel
    const seen = ((window as any).__kriyaTest = { streams: 0, toasts: [] as string[] });
    const ES = window.EventSource;
    window.EventSource = class extends ES {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        this.addEventListener('open', () => void seen.streams++);
      }
    };
    // toast() in web/app.js sets #toast's text (and may append a button) and unhides it: one entry per toast shown.
    new MutationObserver((ms) => {
      const t = document.getElementById('toast');
      if (t && ms.some((m) => m.type === 'childList' && m.target === t) && t.textContent) seen.toasts.push(t.textContent);
    }).observe(document, { subtree: true, childList: true });
  });
}

/**
 * Resolves once this page's panel has its event stream open (/api/events; watchPanel first). The panel fetches
 * /api/state and only then opens the stream, and never asks again for what the server sent in between: an event
 * sent to a page that has just loaded (or reloaded) is lost unless the test waits for this first.
 */
export async function panelLive(page: Evaluating, timeout = 30_000): Promise<void> {
  await page.waitForFunction(() => (window as any).__kriyaTest?.streams > 0, null, { polling: 100, timeout });
}

/** Every toast this page has shown since it loaded, oldest first (watchPanel first): a later toast hides none. */
export const toasts = (page: Evaluating): Promise<string[]> => page.evaluate(() => [...((window as any).__kriyaTest?.toasts ?? [])]);
