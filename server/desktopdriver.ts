import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { AdDriver, AdError } from '../tools/desktop/lib/ad-driver.mjs';
import { bus } from './bus.ts';
import { config, paths } from './config.ts';
import * as guard from './guard.ts';
import { store } from './store.ts';

// Working in the user's apps, a part of Companion (Beta; NAT-DESKCTL1): the computer Kriya itself runs on, driven through agent-desktop. This is the
// server's side: it starts the program and holds what the tool's process must not decide.
//   - the flag "desktop.beta" (Settings → Devices → Machines, off by default) is read before every single call;
//   - an approval id is checked here, against the kind of step and the app the server itself saw; what the tool says
//     about approvals is not looked at;
//   - an untrusted worker may only look;
//   - the lock screen: not known counts as locked;
//   - Stop kills the running call, and nothing more runs until the user has written again.
// The rules about windows and elements are in tools/desktop/lib/ad-driver.mjs. Neither text nor values are logged.
// The machine id is "local", as in the settings (server/agentdesktop.ts).

export const LOCAL_ID = 'local';
export const LOCAL_LABEL = 'This computer';
const DRIVE_MS = 20_000; // the panel's bar stays this long after the last step
const IDLE_CLEAN_MS = 10 * 60_000;
const MAX_OUT = 16 << 20;
const LOOKS = new Set(['status', 'read', 'windows']);

type Resolved = { path: string | null; version: string | null; ok: boolean; why: string | null };
type Bin = { resolveAgentDesktop: () => Resolved; isDesktopBetaOn: (machine?: string) => boolean };
type Command = { command: string; args: Record<string, unknown> };
type ExecOpts = { stdin?: string; batch?: Command[]; timeoutMs?: number; signal?: AbortSignal };
type Opener = { cmd: string; args: string[]; verbatim?: boolean };
type Step = { op: string; args?: Record<string, unknown> };

// The packaging stream's file: the pinned program and the flag. Missing or broken = not installed and off.
const NO_BIN: Bin = { resolveAgentDesktop: () => ({ path: null, version: null, ok: false, why: 'agent-desktop is not installed' }), isDesktopBetaOn: () => false };
const BIN_FILE = '../tools/desktop/lib/agent-desktop-bin.mjs';
let bin: Bin = NO_BIN;
const binLoaded = import(BIN_FILE).then((m) => void (typeof m.resolveAgentDesktop === 'function' && typeof m.isDesktopBetaOn === 'function' && bin === NO_BIN && (bin = m as Bin)), () => {});

const safe = <T>(f: () => T, or: T): T => {
  try {
    return f();
  } catch {
    return or;
  }
};
export const isOn = () => config.runtime === 'native' && safe(() => bin.isDesktopBetaOn(LOCAL_ID) === true, false);

/** "" when a step may run, else what is missing, for the user. */
function why(): string {
  if (config.runtime !== 'native') return 'this kind of Kriya install can’t use this computer’s apps';
  if (!isOn()) return 'using the apps of this computer is not switched on: only the user turns it on, with “Set it up” in Companion’s window or in Settings → Devices → Machines → Companion (Beta)';
  const r = safe(() => bin.resolveAgentDesktop(), NO_BIN.resolveAgentDesktop());
  return r.ok && r.path ? '' : String(r.why || 'agent-desktop is not installed');
}

// ---------------------------------------------------------------- the program

const stateDir = () => path.join(paths.home, '.one', 'desktop-control');
/** Its saved windows (names of buttons, not values) are only needed while a task runs. */
export const cleanState = () => fs.rmSync(path.join(stateDir(), 'snapshots'), { recursive: true, force: true });

// Only what a desktop program needs: the server's own keys and tokens never reach it, nor the apps it opens.
const ENV = /^(PATH|PATHEXT|HOME|USER|USERNAME|USERPROFILE|USERDOMAIN|LOGNAME|LANG|LANGUAGE|LC_\w+|TZ|TMPDIR|TMP|TEMP|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_\w+|DBUS_SESSION_BUS_ADDRESS|AT_SPI_BUS_ADDRESS|DESKTOP_SESSION|GDK_BACKEND|SESSIONNAME|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES.*|COMMONPROGRAMFILES.*|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|HOMEDRIVE|HOMEPATH|PUBLIC|__CF_USER_TEXT_ENCODING)$/i;
export const childEnv = (env: NodeJS.ProcessEnv = process.env) => ({ ...Object.fromEntries(Object.entries(env).filter(([k]) => ENV.test(k))), AGENT_DESKTOP_HOME: stateDir() });

// Several commands in one run (typing as keys). Its own "batch" takes them on the command line, where other programs of the
// computer can read what is typed; the same command through its mcp mode takes them from stdin, and ends with it.
const batchLines = (cmds: Command[]) =>
  [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'kriya', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'desktop_batch', arguments: { commands_json: JSON.stringify(cmds), stop_on_error: true } } },
  ].map((x) => `${JSON.stringify(x)}\n`).join('');
const batchAnswer = (out: string) => JSON.parse(out.trim().split('\n').map((l) => JSON.parse(l)).find((x) => x.id === 2).result.content[0].text);

/** One run of agent-desktop: its JSON answer. An abort (Stop) ends the program and its children at once. */
export function runProgram(argv: string[], { stdin, batch, timeoutMs = 20_000, signal }: ExecOpts = {}): Promise<any> {
  const r = safe(() => bin.resolveAgentDesktop(), NO_BIN.resolveAgentDesktop());
  if (!r.ok || !r.path) return Promise.reject(new AdError('disabled', String(r.why || 'agent-desktop is not installed')));
  fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  const file = r.path;
  return new Promise((resolve, reject) => {
    const posix = process.platform !== 'win32';
    const child = spawn(file, argv, { env: childEnv(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, detached: posix });
    let out = '';
    let done = false;
    const kill = (sig: NodeJS.Signals) => {
      try {
        if (posix && child.pid) process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch {}
    };
    const end = (f: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      f();
    };
    // Asked to end first, so it can let go of a held key; then killed.
    const halt = () => (kill('SIGTERM'), setTimeout(() => child.exitCode === null && child.signalCode === null && kill('SIGKILL'), 250).unref());
    const stop = () => (halt(), end(() => reject(new Error('stopped'))));
    const timer = setTimeout(() => (halt(), end(() => reject(new AdError('error', 'the desktop did not answer in time: it may have happened in part. Read the window before the next step', { sent: true })))), timeoutMs);
    if (signal?.aborted) return stop();
    signal?.addEventListener('abort', stop, { once: true });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      out += d;
      if (out.length > MAX_OUT) (halt(), end(() => reject(new AdError('error', 'this window is too large to read', { sent: true }))));
    });
    child.on('error', (e) => end(() => reject(new AdError('error', `agent-desktop did not start (${(e as NodeJS.ErrnoException).code ?? 'error'})`, { sent: false }))));
    child.on('close', () => end(() => {
      try {
        resolve(batch ? batchAnswer(out) : JSON.parse(out));
      } catch {
        reject(new AdError('error', 'agent-desktop gave no answer', { sent: true }));
      }
    }));
    child.stdin.on('error', () => {});
    child.stdin.end(batch ? batchLines(batch) : stdin ?? '');
  });
}

/** The computer's own "open this file" (never a shell): did it end well? The app it starts lives on by itself. */
export function startOpener({ cmd, args, verbatim }: Opener, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const { AGENT_DESKTOP_HOME: _own, ...env } = childEnv();
    const child = spawn(cmd, args, { env, stdio: 'ignore', windowsHide: true, detached: true, shell: false, windowsVerbatimArguments: verbatim === true });
    const end = (f: () => void) => (clearTimeout(timer), signal?.removeEventListener('abort', stop), f());
    const stop = () => (child.kill(), end(() => reject(new Error('stopped'))));
    // Some openers stay with the app they started: its window is what counts then.
    const timer = setTimeout(() => (child.unref(), end(() => resolve(true))), 10_000);
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    child.on('error', () => end(() => resolve(false)));
    // explorer.exe answers 1 when all went well
    child.on('exit', (code) => end(() => resolve(code === 0 || process.platform === 'win32')));
  });
}

/** Where this session's own documents are: the assistant's folders or the worker's, and the shared folder. */
export function documentRoots(session: string | null): string[] {
  const w = store.state.workers.find((x) => `w-${x.id}` === session);
  const own = session === 'master' ? [paths.master, paths.workspaces] : w && !w.untrusted && w.folder ? [w.folder] : [];
  return own.length && config.sharedDir ? [...own, config.sharedDir] : own;
}

// ---------------------------------------------------------------- the lock screen

const ask = (cmd: string, args: string[]) => new Promise<string | null>((r) => execFile(cmd, args, { timeout: 4000, windowsHide: true, env: childEnv(), maxBuffer: 4 << 20 }, (e, out) => r(e ? null : String(out))));

/** true, false, or null when it can't be told (then nothing is done). */
export async function screenLocked(platform: NodeJS.Platform = process.platform, run = ask): Promise<boolean | null> {
  if (platform === 'darwin') {
    const o = await run('/usr/sbin/ioreg', ['-n', 'Root', '-d1']);
    if (!o || !o.includes('IOConsoleUsers')) return null;
    return /"?CGSSessionScreenIsLocked"?\s*=\s*(Yes|1|true)/i.test(o);
  }
  if (platform === 'win32') {
    const o = await run(path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe'), ['/FI', 'IMAGENAME eq LogonUI.exe', '/NH', '/FO', 'CSV']);
    return o === null ? null : /logonui\.exe/i.test(o);
  }
  if (platform !== 'linux') return null;
  const saver = async (name: string, at: string) => run('gdbus', ['call', '--session', '--dest', name, '--object-path', at, '--method', `${name}.GetActive`]);
  const said = (await Promise.all([saver('org.gnome.ScreenSaver', '/org/gnome/ScreenSaver'), saver('org.freedesktop.ScreenSaver', '/org/freedesktop/ScreenSaver')])).filter((o): o is string => o !== null);
  const id = process.env.XDG_SESSION_ID;
  const hint = id ? await run('loginctl', ['show-session', id, '-p', 'LockedHint', '--value']) : null;
  if (hint?.trim() === 'yes' || said.some((o) => /true/.test(o))) return true;
  return hint?.trim() === 'no' || said.some((o) => /false/.test(o)) ? false : null;
}

// ---------------------------------------------------------------- the one driver, and its stop

let driver: AdDriver | null = null;
let quiet: NodeJS.Timeout | null = null;
let idle: NodeJS.Timeout | null = null;
let deps: { exec?: typeof runProgram; start?: typeof startOpener; fileMs?: number; sameMs?: number; locked?: () => Promise<boolean | null>; settleMs?: number } = {};

/** When the user last wrote. Not what a canvas page posts in their name: the assistant makes those pages (http.ts marks them). */
const lastUserAt = (companion = true) => {
  const m = store.chatMessages(400).findLast((x) => x.role === 'user' && x.meta?.kind !== 'canvas' && !x.meta?.fromPage && !x.meta?.universe && (!x.meta?.companion || (companion && !(x.meta.companion as { notRequest?: boolean }).notRequest)));
  return m ? Date.parse(m.ts) : 0;
};

function driving(on: boolean, op?: string) {
  if (quiet) clearTimeout(quiet);
  quiet = on ? setTimeout(() => driving(false), DRIVE_MS) : null;
  quiet?.unref();
  bus.publish({ type: 'desktop', driving: on, ...(op ? { op } : {}) });
}

const theDriver = () =>
  (driver ??= new AdDriver({
    exec: (argv: string[], o: ExecOpts) => (deps.exec ?? runProgram)(argv, o),
    locked: () => (deps.locked ?? screenLocked)(),
    start: (o: Opener, signal?: AbortSignal) => (deps.start ?? startOpener)(o, signal),
    enabled: why,
    carryOn: (at: number) => lastUserAt() > at,
    names: [...new Set(['kriya', process.env.UPA_AGENT_NAME ?? ''].filter(Boolean))],
    ...(deps.settleMs != null ? { settleMs: deps.settleMs } : {}),
    ...(deps.sameMs != null ? { sameMs: deps.sameMs } : {}),
    ...(deps.fileMs != null ? { fileMs: deps.fileMs } : {}),
    onDrive: (op: string) => driving(true, op),
  }));

/** The entry of desktop_link's list, or null when this Kriya can't or may not. */
export async function listed() {
  await binLoaded;
  if (!isOn()) return null;
  return { id: LOCAL_ID, label: LOCAL_LABEL, driver: 'agent-desktop', beta: true, online: true, enabled: why() === '', computerControl: true, supported: true, input: 'accessibility', granted: true, session: null, os: `${process.platform}/${process.arch}`, health: null };
}

export { why as whyNot };

let stopAt = 0; // the last Stop

/** One step on this computer, for the session that asked. */
export async function step(session: string | null, { op, args = {} }: Step): Promise<Record<string, unknown>> {
  await binLoaded;
  const off = why();
  if (off) return { ok: false, code: 'disabled', error: off };
  if (!LOOKS.has(op) && (!session || guard.isUntrustedSession(session))) return { ok: false, code: 'refused', error: 'this worker may only look at the desktop, not act on it' };
  // What was said to Companion lets only Companion go on after a Stop, not the assistant's own work.
  if (stopAt && lastUserAt(false) <= stopAt && lastUserAt() > stopAt && !store.state.workers.some((w) => w.companion && `w-${w.id}` === session)) return { ok: false, code: 'user_control', error: 'not done: the user pressed Stop. Do nothing more on this computer until they ask you to carry on, then read the window again' };
  const { approval_id, approved: _never, ...rest } = args as Record<string, unknown> & { approval_id?: unknown; approved?: unknown };
  const approve = async (kind: string, what: string, app: string) => {
    if (typeof approval_id !== 'string' || !approval_id) throw new AdError('needs_approval', `${kind}|${what}`, { app });
    // It must say what it is for: an approval of something else, or of nothing in particular, covers no step here.
    const o = store.state.approvals.find((x) => x.id === approval_id)?.outward;
    if (!o?.action || !o.target) throw new AdError('needs_approval', `${kind}|${what}`, { app });
    guard.outwardCheck(session!, { approval_id, action: `desktop.${kind}`, tool: 'desktop', target: app });
  };
  const r = await theDriver().run(op, rest, { approve, roots: documentRoots(session) });
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => safe(cleanState, undefined), IDLE_CLEAN_MS);
  idle.unref();
  return r as Record<string, unknown>;
}

/** Stop, from the panel: at once, whatever runs. */
export function stop() {
  stopAt = Date.now();
  const wasDriving = driver?.stop() === true || quiet !== null;
  if (!driver) theDriver().stop(); // nothing ran yet: a step already on its way is refused too
  driving(false);
  safe(cleanState, undefined);
  return { ok: true, id: LOCAL_ID, wasDriving };
}

/** Tests only. */
export function _test(o: { bin?: Bin } & typeof deps = {}) {
  const { bin: b, ...d } = o;
  if (b) bin = b;
  deps = d;
  driver = null;
  stopAt = 0;
  if (quiet) clearTimeout(quiet);
  if (idle) clearTimeout(idle);
  quiet = idle = null;
}
