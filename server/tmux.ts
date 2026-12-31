import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { config, paths } from './config.ts';
import { cliPathShellSnippet } from './kriyatool.ts';
import { progToolsPathShellSnippet } from './progtools.ts';
import { FOLDER_LISTS, insideAppDirs, isNative, otherVersion, stableCwd, versionFolder } from './runtime.ts';
import { inheritable, scrubbedEnv } from './safeenv.ts';
import { getSessionHost, registerTmuxHostFactory, resolveTmux, type DirectLaunchSpec, type PaneInfo, type SessionHost } from './sessionhost.ts';
import { endForeignServer, FOREIGN_SERVER_RE } from './tmuxforeign.ts';

// All agent sessions live on one tmux server with its own socket: `tmux -L upa attach -t upa-master`.
// Every tmux client runs with a scrubbed environment (safeenv.ts), so a tmux server this module starts has no platform
// secret in its global environment, and sessions get only that allow-list plus what newSession passes explicitly.
// X1: On Windows or clean macOS/Linux without tmux, session operations transparently delegate to DirectSessionHost
// via server/sessionhost.ts (zero tmux/bash dependency).

const execFileP = promisify(execFile);

/** NAT-NOTMUX1: the app's bundled tmux, else the one on the PATH (sessionhost.ts resolveTmux). */
export const tmuxBin = () => resolveTmux()?.bin ?? 'tmux';

/** NAT-UPG1: the cwd of every tmux client, so of a server one starts: the agent's home, never the app bundle. */
const serverCwd = () => stableCwd([paths.home]);

export async function tmux(args: string[], timeoutMs = 10_000, socket = config.tmuxSocket): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    // SEC1: tmux runs a pane's command with SHELL: plain bash, never the jail's (agent's login shell in the image),
    // so the engines themselves are not jailed; their own commands are (session env SHELL, jail.ts).
    const c = { file: tmuxBin(), args: ['-L', socket, ...args], env: { ...scrubbedEnv() } };
    const r = await execFileP(c.file, c.args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env: c.env, cwd: serverCwd() });
    return { code: 0, stdout: r.stdout, stderr: r.stderr };
  } catch (e: any) {
    return { code: typeof e.code === 'number' ? e.code : 1, stdout: e.stdout ?? '', stderr: e.stderr ?? String(e.message) };
  }
}

async function tmuxHasSession(name: string) {
  return (await tmux(['has-session', '-t', `=${name}`])).code === 0;
}

async function tmuxCapturePane(name: string, lines = 300, ansi = false): Promise<string> {
  const r = await tmux(['capture-pane', '-p', '-J', ...(ansi ? ['-e'] : []), '-t', `=${name}:`, '-S', `-${lines}`]);
  return r.code === 0 ? r.stdout : '';
}

/** Pane pid and the command in the foreground of the session's pane. */
async function tmuxPaneInfo(name: string): Promise<PaneInfo | null> {
  const r = await tmux(['display-message', '-p', '-t', `=${name}:`, '#{pane_pid} #{pane_current_command}']);
  if (r.code !== 0) return null;
  const [pid, ...cmd] = r.stdout.trim().split(' ');
  return { pid: Number(pid), command: cmd.join(' ') };
}

/** Paste text as one bracketed paste (so newlines don't submit early), then press Enter. */
async function tmuxPasteAndSubmit(name: string, text: string) {
  const buf = `upa-${name}`;
  await tmux(['set-buffer', '-b', buf, '--', text]);
  await tmux(['paste-buffer', '-p', '-d', '-b', buf, '-t', `=${name}:`]);
  await new Promise((r) => setTimeout(r, 500));
  await tmux(['send-keys', '-t', `=${name}:`, 'Enter']);
}

async function tmuxSendKeys(name: string, ...keys: string[]) {
  await tmux(['send-keys', '-t', `=${name}:`, ...keys]);
}

/** Type literal text (no key-name interpretation). */
async function tmuxSendText(name: string, text: string) {
  await tmux(['send-keys', '-l', '-t', `=${name}:`, text]);
}

async function tmuxKillSession(name: string) {
  await tmux(['kill-session', '-t', `=${name}`]);
}

async function serverRunning() {
  return (await tmux(['list-sessions'])).code === 0;
}

// NAT-UPG1: a tmux server outlives the backend that started it (by design: sessions survive a restart), and with it
// its own cwd. A server started from the app bundle (until NAT-UPG1 the backend ran in the bundle) keeps the deleted
// bundle as its cwd after an in-place upgrade, and tmux on macOS then starts every new pane there whatever `-c` says:
// bash "getcwd" errors, Claude Code "The current directory no longer exists", the assistant never starts.

/** The pane text of a process started in a folder that is gone. */
export const STALE_CWD_RE = /current (?:working )?directory no longer exists|getcwd: cannot access parent directories|error retrieving current directory/i;

export type ServerCwd = { pid: number; cwd: string; deleted: boolean };

/** The cwd of `pid` (Linux /proc, macOS lsof), with whether that folder is gone: null when it can't be read. */
export async function processCwd(pid: number, platform: NodeJS.Platform = process.platform): Promise<ServerCwd | null> {
  // bigint: an APFS inode can be past 2^53.
  const sameDir = (p: string, ino: bigint) => {
    try {
      return fs.statSync(p, { bigint: true }).ino === ino;
    } catch {
      return false;
    }
  };
  if (platform === 'linux') {
    try {
      const link = fs.readlinkSync(`/proc/${pid}/cwd`);
      const cwd = link.replace(/ \(deleted\)$/, '');
      return { pid, cwd, deleted: link !== cwd || !sameDir(cwd, fs.statSync(`/proc/${pid}/cwd`, { bigint: true }).ino) };
    } catch {
      return null;
    }
  }
  if (platform === 'darwin') {
    try {
      const r = await execFileP(fs.existsSync('/usr/sbin/lsof') ? '/usr/sbin/lsof' : 'lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fin'], { timeout: 5000, env: { ...scrubbedEnv() } });
      return parseLsofCwd(pid, r.stdout, sameDir);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * `lsof -Fin` output (`p<pid>`, `fcwd`, `i<inode>`, `n<path>` lines). macOS may still name a deleted cwd by its old
 * path, which an upgrade puts a new folder at: gone means no folder there, or another one (a different inode).
 */
export function parseLsofCwd(pid: number, out: string, sameDir: (p: string, ino: bigint) => boolean): ServerCwd | null {
  const field = (k: string) => out.split('\n').find((l) => l.startsWith(k))?.slice(1).trim() ?? '';
  const cwd = field('n');
  if (!cwd) return null;
  const ino = field('i');
  return { pid, cwd, deleted: !/^\d+$/.test(ino) || !sameDir(cwd, BigInt(ino)) };
}

/** Why a server with this cwd must not be reused, or '' when it can be. */
export function staleReason(c: ServerCwd, appRoot = config.appRoot, native = isNative()): string {
  if (c.deleted) return 'its working folder was deleted';
  // A natively installed app: the next upgrade replaces this folder (a dev checkout is never replaced under it).
  if (native && insideAppDirs(c.cwd, appRoot)) return 'its working folder is in the app, which the next upgrade replaces';
  return '';
}

/**
 * End this backend's tmux server (and its sign-in one) when its own cwd is stale: only Kriya's own sockets, and only
 * when nothing else can fix it (tmux has no way to change a server's cwd). Its sessions end; the master and workers
 * start again (resuming their conversations) on their next turn.
 */
export async function reapStaleServers(sockets = [config.tmuxSocket, `kriya-signin-${config.tmuxSocket}`]): Promise<string[]> {
  const reaped: string[] = [];
  for (const socket of sockets) {
    const r = await tmux(['display-message', '-p', '#{pid}'], 10_000, socket);
    // NAT-TMUXV1: a server of another tmux (the system's, from before the bundled one) can't be asked: end it.
    if (r.code !== 0 && (await endForeignTmux(socket, r.stderr))) {
      reaped.push(socket);
      continue;
    }
    const pid = Number(r.stdout.trim());
    if (r.code !== 0 || !Number.isInteger(pid) || pid <= 0) continue;
    const c = await processCwd(pid);
    const why = c ? staleReason(c) : '';
    if (!why) continue;
    await tmux(['kill-server'], 10_000, socket);
    console.warn(`kriya-one: tmux server -L ${socket} (pid ${pid}, cwd ${c!.cwd}): ${why}; ended it so new sessions start cleanly (NAT-UPG1)`);
    reaped.push(socket);
  }
  return reaped;
}

/**
 * NAT-TMUXV1: when our tmux got `stderr` from Kriya's socket because another tmux binary or version runs the server
 * there (the system's tmux before an upgrade to the bundled one), end that server (tmuxforeign.ts). True when ended.
 */
export async function endForeignTmux(socket: string, stderr: string): Promise<boolean> {
  if (!FOREIGN_SERVER_RE.test(stderr)) return false;
  const r = await endForeignServer(socket, tmuxBin(), { env: scrubbedEnv() });
  console.warn(`kriya-one: tmux server -L ${socket} was started by another tmux (${r.exe ?? (r.pid ? `pid ${r.pid}` : 'unknown')}), which ${tmuxBin()} can't talk to: ${r.ended ? `${r.why} (NAT-TMUXV1)` : `could not end it: ${r.why}`}`);
  return r.ended;
}

let staleChecked = false;

/**
 * A pane died on a deleted cwd although the server looked fine at boot (the app was replaced while this backend ran):
 * end the server once so the next start begins a fresh one. A DirectSessionHost child always gets its own cwd.
 */
export async function recoverStaleCwd(): Promise<boolean> {
  if (getSessionHost().kind !== 'tmux') return false;
  const reaped = await reapStaleServers([config.tmuxSocket]);
  if (reaped.length) return true;
  // The server's cwd reads fine (or can't be read) but a pane still said so: end it anyway, once.
  const r = await tmux(['kill-server']);
  if (r.code === 0) console.warn(`kriya-one: tmux server -L ${config.tmuxSocket}: a pane started in a deleted folder; ended the server (NAT-UPG1)`);
  return r.code === 0;
}

/**
 * Start the tmux server in its own systemd user scope, holding a keep-alive session, so agent
 * sessions outlive this server and its service cgroup (e.g. a service manager restart). Real sessions are then
 * created in that server as usual, which keeps their command lines (and tokens) out of the scope's unit name.
 */
async function ensureServer() {
  if (!staleChecked) {
    staleChecked = true;
    await reapStaleServers();
  }
  if (await serverRunning()) return;
  try {
    await execFileP('systemd-run', ['--user', '--scope', '--quiet', '--collect', `--unit=upa-tmux-${Date.now()}`, tmuxBin(), '-L', config.tmuxSocket, 'new-session', '-d', '-s', 'upa-keepalive', 'tail -f /dev/null'], {
      timeout: 10_000,
      cwd: serverCwd(),
      env: { ...scrubbedEnv(), XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 1000}` },
    });
  } catch {
    /* no systemd user session: the first new-session starts the server directly */
  }
}

/** Inheritable names whose value belongs to the running Kriya version: a session gets this server's, or none. */
const VERSION_BOUND = ['KRIYA_APP_ROOT', 'UPA_NODE_MODULES', 'UPA_VERSION'];

/** `list` with each folder of another version exchanged, in its place, for this server's same one, or left out if it has none. */
function currentFolders(list: string, own: string): string {
  const ours = own.split(':');
  const out: string[] = [];
  for (const d of list.split(':')) {
    if (!otherVersion(d, config.appRoot)) out.push(d);
    else {
      const rel = versionFolder(d)!.rel;
      const now = ours.find((o) => o === path.join(config.appRoot, rel) || versionFolder(o)?.rel === rel);
      if (now && !out.includes(now)) out.push(now);
    }
  }
  return out.some(Boolean) ? out.join(':') : '';
}

/**
 * A tmux server started before (by an older server, or by hand from a full shell) may still carry other variables in
 * its global environment, which every new session would inherit: drop everything that isn't on the allow-list. It also
 * outlives an update, so what names the version that started it is set to this server's; the user's own values stay.
 */
export async function scrubServerEnv() {
  const r = await tmux(['show-environment', '-g']);
  if (r.code !== 0) return;
  const has = new Map<string, string>();
  for (const line of r.stdout.split('\n')) {
    const name = line.startsWith('-') ? '' : line.split('=')[0];
    if (name && !inheritable(name)) await tmux(['set-environment', '-g', '-u', name]);
    else if (name) has.set(name, line.slice(name.length + 1));
  }
  for (const name of [...VERSION_BOUND, ...FOLDER_LISTS]) {
    const old = has.get(name);
    const own = process.env[name];
    const now = old !== undefined && FOLDER_LISTS.includes(name) ? currentFolders(old, own ?? '') : own;
    if ((now || undefined) === old) continue;
    await tmux(now ? ['set-environment', '-g', name, now] : ['set-environment', '-g', '-u', name]);
  }
}

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The pane's bash -lc script: read and remove the env file, enter `cwd` or end, run `cmd`. */
export const paneCommand = (envFileQuoted: string, cwd: string, cmd: string) =>
  `. ${envFileQuoted}; rm -f ${envFileQuoted}; cd -- ${shQuote(cwd)} || exit 1; ${cmd}`;

/**
 * Start a session running `cmd`. Its `env` (user secrets, its token) goes in `envFile` (0640: the server writes it,
 * the session user in its group reads it), which the session's shell reads and removes before `cmd`: never on tmux's
 * command line (`-e K=V`), which `ps` shows to every process in the container.
 */
async function tmuxNewSession(name: string, cwd: string, env: Record<string, string>, cmd: string, envFile: string) {
  // In run/ (group agent may delete in it), not beside it: a Claude session's folder is sticky (SEC1: session.ts
  // writeClaudeConf), where the session's shell couldn't remove the server's file once it has read it.
  const run = path.join(path.dirname(envFile), 'run');
  fs.mkdirSync(run, { recursive: true });
  try {
    fs.chmodSync(run, 0o770);
  } catch {
    /* not ours (an older folder): it is group-writable already */
  }
  envFile = path.join(run, path.basename(envFile));
  const tmp = `${envFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, Object.entries(env).map(([k, v]) => `export ${k}=${shQuote(v)}\n`).join('') + progToolsPathShellSnippet() + cliPathShellSnippet(), { mode: 0o640 });
  fs.chmodSync(tmp, 0o640);
  fs.renameSync(tmp, envFile);
  const f = shQuote(envFile);
  await ensureServer();
  await scrubServerEnv();
  // NAT-UPG1: `cd` there before the command too, so a pane that started elsewhere (a stale server, `-c` ignored) still
  // runs in its folder, and one whose folder can't be entered ends at once instead of starting in the wrong place.
  const args = ['new-session', '-d', '-s', name, '-x', '200', '-y', '50', '-c', cwd, 'bash', '-lc', paneCommand(f, cwd, cmd)];
  let r = await tmux(args);
  // NAT-TMUXV1: an old server of another tmux took the socket after the start-up check: end it, try once more.
  if (r.code !== 0 && (await endForeignTmux(config.tmuxSocket, r.stderr))) r = await tmux(args);
  if (r.code !== 0) throw new Error(`could not start tmux session ${name}: ${r.stderr.trim()}`);
  // Keep plenty of scrollback for the Terminal view.
  await tmux(['set-option', '-t', `=${name}`, 'history-limit', '20000']);
}

export const tmuxSessionHost: SessionHost = {
  kind: 'tmux',
  hasSession: tmuxHasSession,
  capturePane: tmuxCapturePane,
  paneInfo: tmuxPaneInfo,
  pasteAndSubmit: tmuxPasteAndSubmit,
  sendKeys: tmuxSendKeys,
  sendText: tmuxSendText,
  killSession: tmuxKillSession,
  newSession: tmuxNewSession,
  async startDirect(name: string, spec: DirectLaunchSpec) {
    const argv = [spec.file, ...spec.args].map(shQuote).join(' ');
    const redir = [
      spec.stdinFile ? `< ${shQuote(spec.stdinFile)}` : '',
      spec.stdoutFile ? `> ${shQuote(spec.stdoutFile)}` : '',
      spec.stderrFile ? `2> ${shQuote(spec.stderrFile)}` : '',
    ].filter(Boolean).join(' ');
    const cmd = spec.exitFile
      ? `${argv} ${redir}; rc=$?; echo "$rc" > ${shQuote(`${spec.exitFile}.tmp`)} && mv -f ${shQuote(`${spec.exitFile}.tmp`)} ${shQuote(spec.exitFile)}`
      : `${argv} ${redir}`.trim();
    const envFile = path.join(path.dirname(spec.exitFile || spec.cwd), 'env');
    await tmuxNewSession(name, spec.cwd, spec.env, cmd, envFile);
  },
};

registerTmuxHostFactory(() => tmuxSessionHost);

export const hasSession = (name: string) => getSessionHost().hasSession(name);
export const capturePane = (name: string, lines = 300, ansi = false) => getSessionHost().capturePane(name, lines, ansi);
export const paneInfo = (name: string) => getSessionHost().paneInfo(name);
export const pasteAndSubmit = (name: string, text: string) => getSessionHost().pasteAndSubmit(name, text);
export const sendKeys = (name: string, ...keys: string[]) => getSessionHost().sendKeys(name, ...keys);
export const sendText = (name: string, text: string) => getSessionHost().sendText(name, text);
export const killSession = (name: string) => getSessionHost().killSession(name);
export const newSession = (name: string, cwd: string, env: Record<string, string>, cmd: string, envFile: string) =>
  getSessionHost().newSession(name, cwd, env, cmd, envFile);
